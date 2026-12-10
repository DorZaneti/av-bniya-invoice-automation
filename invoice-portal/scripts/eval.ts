/**
 * Agent evaluation: runs the extraction agent + validator on every sample invoice and compares to ground truth.
 *
 *   npm run eval          → live: calls Claude (needs ANTHROPIC_API_KEY in .env)
 *   npm run eval:mock     → offline: feeds a perfect extraction built from expected.json (tests the validator only)
 *   npm run eval -- --only 05,07   → subset
 *
 * Writes eval/results/<timestamp>.json (raw model output + decisions) and prints a scorecard.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { extractInvoices, mediaTypeFromFileName } from "../src/lib/agent/extract";
import { describeMeta, extractWithCascade } from "../src/lib/agent/cascade";
import type { ExtractedDocument, RawDocument, RawField } from "../src/lib/agent/schema";
import { normalizeDocument } from "../src/lib/agent/normalize";
import { invoiceNumberKey, reviewNotes, validateDocument } from "../src/lib/validation/validate";
import { parseIsoDate } from "../src/lib/validation/dates";
import { normalizeSupplierName } from "../src/lib/monday/repo";
import { normalizeTaxId } from "../src/lib/validation/taxId";

const ROOT = path.resolve(__dirname, "..");
const SAMPLES = process.env.SAMPLES_DIR ?? path.resolve(ROOT, "..", "sample-invoices");
const args = process.argv.slice(2);
const MOCK = args.includes("--mock");
// --mode strong | fast | cascade (default: cascade, like production);  --sample 0..1 (default 0: deterministic)
const MODE = (args.includes("--mode") ? args[args.indexOf("--mode") + 1] : "cascade") as "strong" | "fast" | "cascade";
const SAMPLE = args.includes("--sample") ? Number(args[args.indexOf("--sample") + 1]) : 0;
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;

interface ExpectedDoc {
  doc_type: string; supplier_name: string; supplier_tax_id: string; invoice_number: string | null; invoice_date: string;
  amount_before_vat: number | null; vat_amount: number | null; total_amount: number; allocation_number: string | null;
  project_code: string | null; project_raw: string | null; referenced_invoice_number: string | null; is_copy: boolean;
  line_items: ExtractedDocument["line_items"];
  /** Optional: compare only these fields (e.g. a quote or a blurry photo, where the status is what matters). */
  check?: string[];
  /** Mock-mode only: what a careful extraction would also report (defaults: our ח.פ., clear project, nothing uncertain). */
  title?: string;
  customer_tax_id?: string;
  project_status?: "clear" | "uncertain" | "missing";
  currency?: string;
  uncertain_fields?: string[];
}
interface ExpectedRow { file: string; email: string; documents: ExpectedDoc[]; expected_status: string; _why?: string }

const expected: ExpectedRow[] = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/expected.json"), "utf8"));
const ctxData = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/context.json"), "utf8"));
const today = parseIsoDate(ctxData.today)!;

// In-memory stand-in for the monday invoices board, so duplicates / receipt matching work across files.
const registry: { itemId: string; taxId: string; key: string }[] = [];

// Mock = a perfect RAW model reply built from ground truth, passed through the real normalizer.
const r = (value: string | number | null): RawField =>
  value === null ? { value: "", status: "missing", evidence: "" } : { value: String(value), status: "clear", evidence: String(value) };

function mockExtraction(e: ExpectedDoc): ExtractedDocument {
  const raw: RawDocument = {
    doc_type: e.doc_type as RawDocument["doc_type"], doc_type_evidence: e.title ?? e.doc_type,
    supplier_name: r(e.supplier_name), supplier_tax_id: r(e.supplier_tax_id ?? null),
    customer_name: r('אב בנייה וניהול פרויקטים בע"מ'), customer_tax_id: r(e.customer_tax_id ?? "515000123"),
    invoice_number: r(e.invoice_number), invoice_date: r(e.invoice_date),
    amount_before_vat: r(e.amount_before_vat), vat_amount: r(e.vat_amount), total_amount: r(e.total_amount),
    currency: r(e.currency ?? "ILS"), allocation_number: r(e.allocation_number), referenced_invoice_number: r(e.referenced_invoice_number),
    project: { code: e.project_code ?? "", raw_text: e.project_raw ?? "", source: e.project_raw ? "document" : "none", status: e.project_status ?? (e.project_code ? "clear" : "missing") },
    line_items: e.line_items.map((l) => ({
      description: l.description, unit: l.unit ?? "", quantity: String(l.quantity ?? ""),
      unit_price: String(l.unit_price ?? ""), line_total: String(l.line_total ?? ""),
    })),
    is_copy: e.is_copy, issues: [],
  };
  for (const k of e.uncertain_fields ?? []) {
    const field = (raw as unknown as Record<string, { status: string; evidence: string }>)[k];
    if (field) { field.status = "uncertain"; field.evidence = "לא קריא בצילום"; }
  }
  return normalizeDocument(raw);
}

// ---------- field-level comparison ----------
type Check = { field: string; ok: boolean; got: unknown; want: unknown };
const eqNum = (a: unknown, b: unknown) => (a === null || b === null ? a === b : Math.abs(Number(a) - Number(b)) < 0.011);
const eqStr = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

function compare(got: ExtractedDocument, want: ExpectedDoc): Check[] {
  const c = (field: string, g: unknown, w: unknown, eq = eqStr): Check => ({ field, ok: eq(g, w), got: g, want: w });
  return [
    c("doc_type", got.doc_type, want.doc_type),
    c("supplier_tax_id", normalizeTaxId(got.supplier_tax_id.value), want.supplier_tax_id),
    c("invoice_number", invoiceNumberKey(got.invoice_number.value), invoiceNumberKey(want.invoice_number)),
    c("invoice_date", got.invoice_date.value, want.invoice_date),
    c("amount_before_vat", got.amount_before_vat.value, want.amount_before_vat, eqNum),
    c("vat_amount", got.vat_amount.value, want.vat_amount, eqNum),
    c("total_amount", got.total_amount.value, want.total_amount, eqNum),
    c("allocation_number", got.allocation_number.value?.replace(/\D/g, "") || null, want.allocation_number),
    c("project_code", got.project.code, want.project_code),
    c("referenced_invoice", got.referenced_invoice_number.value, want.referenced_invoice_number),
    c("line_items_count", got.line_items.length, want.line_items.length),
  ].filter((x) => !want.check || want.check.includes(x.field));
}

function assertApiKey() {
  if (MOCK) return;
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  const envFile = path.join(process.cwd(), ".env");
  if (!key || key === "sk-ant-..." || !key.startsWith("sk-ant-")) {
    console.error(
      [
        "\n✖ ANTHROPIC_API_KEY is not set.",
        `  .env file at ${envFile}: ${fs.existsSync(envFile) ? "found" : "NOT FOUND"}`,
        key ? "  The value does not look like an Anthropic key (should start with sk-ant-)." : "  The variable is empty or missing.",
        "  Fix: in invoice-portal/, create .env with one line:  ANTHROPIC_API_KEY=sk-ant-...",
        "  (run the command from the invoice-portal folder; no quotes, no spaces around =)\n",
      ].join("\n"),
    );
    process.exit(2);
  }
}

async function main() {
  assertApiKey();
  const rows = expected.filter((r) => !only || only.some((o) => r.file.startsWith(o)));
  const out: unknown[] = [];
  let fieldOk = 0, fieldAll = 0, statusOk = 0, tokensIn = 0, tokensOut = 0;
  let cost = 0, escalated = 0, files = 0, fastOkFields = 0, fastAllFields = 0, fastDocs = 0;
  let cacheRead = 0;
  const table: string[] = [];

  for (const [n, row] of rows.entries()) {
    process.stderr.write(`[${n + 1}/${rows.length}] ${row.file} … `);
    const t0 = Date.now();
    const email = ctxData.emails[row.email];
    let docs: ExtractedDocument[];
    let meta: Record<string, unknown> = {};
    try {
      if (MOCK) {
        docs = row.documents.map(mockExtraction);
      } else {
        const file = path.join(SAMPLES, row.file);
        const mediaType = mediaTypeFromFileName(row.file);
        if (!mediaType) throw new Error("unsupported file type");
        const res = await extractWithCascade(
          { fileBase64: fs.readFileSync(file).toString("base64"), mediaType, email: { ...email, fileName: row.file }, projects: ctxData.projects },
          (input, model) => extractInvoices(input, model),
          { mode: MODE, sampleRate: SAMPLE, today },
        );
        docs = res.result.documents;
        tokensIn += res.usage.input_tokens; tokensOut += res.usage.output_tokens;
        cacheRead += res.usage.cache_read_input_tokens ?? 0;
        cost += res.meta.costUsd; files++;
        if (res.meta.escalated) escalated++;
        meta = { ...res.meta, latencyMs: res.meta.calls.reduce((a, c) => a + c.latencyMs, 0), modelLabel: describeMeta(res.meta) };
      }
      process.stderr.write(`done (${((Date.now() - t0) / 1000).toFixed(1)}s)\n`);
    } catch (err) {
      process.stderr.write(`failed\n`);
      table.push(`| ${row.file} | ❌ ERROR | ${(err as Error).message} |`);
      out.push({ file: row.file, error: (err as Error).message });
      continue;
    }

    if (docs.length !== row.documents.length) {
      table.push(`| ${row.file} | ❌ | expected ${row.documents.length} document(s), got ${docs.length} |`);
    }

    docs.forEach((doc, i) => {
      const want = row.documents[i];
      const checks = want ? compare(doc, want) : [];
      fieldOk += checks.filter((c) => c.ok).length; fieldAll += checks.length;

      const docTaxId = normalizeTaxId(doc.supplier_tax_id.value);
      const key = invoiceNumberKey(doc.invoice_number.value);
      // same lookup as production: by ח.פ., else by normalised name
      const byName = !docTaxId && doc.supplier_name.value
        ? ctxData.suppliers.find((s: { name: string }) => normalizeSupplierName(s.name) === normalizeSupplierName(doc.supplier_name.value!)) ?? null
        : null;
      const supplier = ctxData.suppliers.find((s: { taxId: string }) => s.taxId === docTaxId) ?? byName;
      const taxId = docTaxId ?? byName?.taxId ?? null;
      const isReceipt = doc.doc_type === "tax_invoice_receipt" || doc.doc_type === "receipt";
      const dup = !isReceipt && taxId && key ? registry.find((r) => r.taxId === taxId && r.key === key) : undefined;
      const refKey = invoiceNumberKey(doc.referenced_invoice_number.value);
      const matched = isReceipt && taxId && refKey ? registry.find((r) => r.taxId === taxId && r.key === refKey) : undefined;

      const decision = validateDocument(doc, {
        today, supplier, duplicateOfItemId: dup?.itemId ?? null, matchedInvoiceItemId: matched?.itemId ?? null, supplierMatchedByName: !!byName,
      });
      if (!isReceipt && !dup && taxId && key) registry.push({ itemId: `mock-${row.file}-${i}`, taxId, key });

      const sOk = decision.status === row.expected_status;
      // precision of the readings the cascade accepted from the fast model without escalation
      if (!MOCK && (meta as { modelUsed?: string }).modelUsed?.includes("haiku")) {
        fastDocs++; fastAllFields += checks.length; fastOkFields += checks.filter((c) => c.ok).length;
      }
      if (sOk) statusOk++;
      const bad = checks.filter((c) => !c.ok).map((c) => `${c.field}: got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}`);
      table.push(
        `| ${row.file} | ${sOk ? "✅" : "❌"} ${decision.status}${sOk ? "" : ` (want ${row.expected_status})`} | ` +
          `${checks.filter((c) => c.ok).length}/${checks.length}${bad.length ? " – " + bad.join("; ") : ""} | ${decision.dueDate ?? "–"} | ${shortModel(meta)} | ${decision.blocking.join(" · ") || "–"} |`,
      );
      out.push({ file: row.file, index: i, meta, extraction: doc, decision, notes: reviewNotes(decision), checks });
    });
  }

  const docsTotal = rows.reduce((a, r) => a + r.documents.length, 0);
  console.log(`\n## Agent eval – ${MOCK ? "MOCK (validator only)" : "LIVE (Claude)"} – ${new Date().toISOString()}\n`);
  console.log("| file | status | fields | due date | model | blocking reasons |\n|---|---|---|---|---|---|");
  table.forEach((t) => console.log(t));
  console.log(`\nStatus accuracy: ${statusOk}/${docsTotal}   Field accuracy: ${fieldOk}/${fieldAll} (${((100 * fieldOk) / Math.max(fieldAll, 1)).toFixed(1)}%)`);
  if (!MOCK) {
    console.log(`Tokens: in ${tokensIn.toLocaleString()} (cache reads ${cacheRead.toLocaleString()}) / out ${tokensOut.toLocaleString()}`);
    console.log(`Mode: ${MODE}   Escalated to strong model: ${escalated}/${files} files   Cost: $${cost.toFixed(4)} ($${(cost / Math.max(files, 1)).toFixed(4)} per file)`);
    if (MODE === "cascade") console.log(`Accepted from fast model: ${fastDocs} docs, field accuracy ${fastOkFields}/${fastAllFields}`);
  }

  const dir = path.join(ROOT, "eval/results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${MOCK ? "mock" : "live"}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify({ mock: MOCK, statusOk, docsTotal, fieldOk, fieldAll, results: out }, null, 2));
  console.log(`Saved ${path.relative(ROOT, file)}`);
  process.exitCode = statusOk === docsTotal ? 0 : 1;
}

function shortModel(meta: Record<string, unknown>): string {
  const m = meta as { modelUsed?: string; escalated?: boolean; spotCheck?: { done: boolean } };
  if (!m.modelUsed) return "–";
  const n = m.modelUsed.includes("haiku") ? "Haiku" : "Sonnet";
  return m.escalated ? "Haiku→Sonnet" : m.spotCheck?.done ? `${n} (spot)` : n;
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
