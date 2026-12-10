/**
 * Model cascade: read every invoice with the cheap model first, and call the strong model only when needed.
 *
 *   fast model (Haiku) reads the file
 *     → the same rules the system applies anyway (sums, VAT, ח.פ. checksum, dates, project, uncertainty)
 *       are run on its reading, without any monday lookup
 *     → clean  : accept (and in SAMPLE_RATE of the cases, still ask the strong model as a spot check)
 *     → else   : the strong model (Sonnet) reads the file again and its reading is the one used.
 *
 * Why the rules can act as the judge: a misread digit in an amount breaks the arithmetic, a misread
 * ח.פ. breaks the check digit. A reading that passes every cross-check is very likely a correct one.
 * The fields no rule can cross-check (invoice number, date, allocation number) are covered by the
 * spot check and by the high-amount rule.
 */
import { AI, CLAUDE_MODEL, CLAUDE_MODEL_FAST } from "../config";
import { validateDocument } from "../validation/validate";
import type { ExtractedDocument, ExtractionResult } from "./schema";
import type { ExtractInput, ExtractOutput } from "./extract";

export interface ModelUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** USD per million tokens (platform.claude.com/docs/en/about-claude/pricing, Dec 2026). */
const PRICES: Record<string, { in: number; out: number; cacheWrite: number; cacheRead: number }> = {
  haiku: { in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  sonnet: { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  opus: { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2 },
};

export function costUsd(model: string, u: ModelUsage): number {
  const p = PRICES[Object.keys(PRICES).find((k) => model.includes(k)) ?? "sonnet"];
  return (
    (u.input_tokens * p.in + u.output_tokens * p.out + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) /
    1_000_000
  );
}

/** Why the fast reading cannot be trusted as is (Hebrew, shown on the item). Empty = clean. */
export function escalationReasons(result: ExtractionResult, input: Pick<ExtractInput, "projects"> & Partial<Pick<ExtractInput, "mediaType">>, today: Date): string[] {
  const reasons: string[] = [];
  const docs = result.documents;
  // Photos and scans have no text layer and misread digits slip into fields no rule can check
  // (eval: a rotated scan lost one digit of the allocation number) → always the strong model.
  if (input.mediaType && input.mediaType !== "application/pdf") reasons.push("צילום / סריקה (לא PDF)");
  if (docs.length !== 1) reasons.push(docs.length ? `${docs.length} מסמכים בקובץ אחד` : "לא זוהה מסמך");
  for (const doc of docs) {
    const isReceipt = doc.doc_type === "tax_invoice_receipt" || doc.doc_type === "receipt";
    // Neutral context: a known supplier, no duplicate, a matching original for receipts –
    // what is left are the document's own problems (or misreadings).
    const d = validateDocument(doc, {
      today,
      supplier: { itemId: "precheck", name: doc.supplier_name.value ?? "", paymentTerms: "שוטף+30" },
      duplicateOfItemId: null,
      matchedInvoiceItemId: isReceipt ? "precheck" : null,
    });
    if (d.blocking.length) reasons.push(...d.blocking);
    if (d.status === "manual_project") reasons.push("פרויקט לא זוהה בוודאות");
    const uncertain = uncertainFields(doc);
    if (uncertain.length) reasons.push(`ערכים לא ודאיים: ${uncertain.join(", ")}`);
    if (doc.project.code && !input.projects.some((p) => p.code === doc.project.code)) reasons.push("קוד פרויקט לא מוכר");
    const total = doc.total_amount.value ?? 0;
    if (AI.highAmountIls > 0 && total >= AI.highAmountIls) reasons.push(`סכום גבוה (${Math.round(total).toLocaleString("he-IL")} ₪)`);
  }
  return [...new Set(reasons)];
}

const CHECKED_FIELDS = [
  "supplier_tax_id", "invoice_number", "invoice_date", "amount_before_vat", "vat_amount", "total_amount", "allocation_number",
] as const;

function uncertainFields(doc: ExtractedDocument): string[] {
  return CHECKED_FIELDS.filter((f) => doc[f].status === "uncertain");
}

/** For the spot check: which key fields the two readings disagree on. */
export function readingDiff(a: ExtractionResult, b: ExtractionResult): string[] {
  if (a.documents.length !== b.documents.length) return ["מספר מסמכים"];
  const diff = new Set<string>();
  a.documents.forEach((da, i) => {
    const db = b.documents[i];
    for (const f of [...CHECKED_FIELDS, "supplier_name"] as const) {
      const va = da[f].value, vb = db[f].value;
      const same = typeof va === "number" && typeof vb === "number" ? Math.abs(va - vb) < 0.01 : String(va ?? "") === String(vb ?? "");
      if (!same) diff.add(f);
    }
    if (da.doc_type !== db.doc_type) diff.add("doc_type");
    if ((da.project.code ?? "") !== (db.project.code ?? "")) diff.add("project");
  });
  return [...diff];
}

export interface CascadeMeta {
  mode: "strong" | "fast" | "cascade";
  /** Model whose reading was used. */
  modelUsed: string;
  escalated: boolean;
  reasons: string[];
  /** Spot check of a clean fast reading by the strong model. */
  spotCheck: { done: boolean; diff: string[] };
  costUsd: number;
  calls: { model: string; usage: ModelUsage; latencyMs: number }[];
}

export type ExtractFn = (input: ExtractInput, model: string) => Promise<ExtractOutput>;

export async function extractWithCascade(
  input: ExtractInput,
  extract: ExtractFn,
  opts: { mode?: CascadeMeta["mode"]; sampleRate?: number; today: Date; random?: () => number } ,
): Promise<ExtractOutput & { meta: CascadeMeta }> {
  const mode = opts.mode ?? AI.mode;
  const calls: CascadeMeta["calls"] = [];
  const call = async (model: string) => {
    const r = await extract(input, model);
    calls.push({ model: r.model, usage: r.usage, latencyMs: r.latencyMs });
    return r;
  };
  const finish = (r: ExtractOutput, m: Omit<CascadeMeta, "calls" | "costUsd" | "mode">) => ({
    ...r,
    usage: sumUsage(calls),
    meta: { ...m, mode, calls, costUsd: calls.reduce((s, c) => s + costUsd(c.model, c.usage), 0) },
  });

  if (mode === "strong") {
    const r = await call(CLAUDE_MODEL);
    return finish(r, { modelUsed: r.model, escalated: false, reasons: [], spotCheck: { done: false, diff: [] } });
  }

  const fast = await call(CLAUDE_MODEL_FAST);
  const reasons = mode === "fast" ? [] : escalationReasons(fast.result, input, opts.today);
  if (reasons.length) {
    const strong = await call(CLAUDE_MODEL);
    return finish(strong, { modelUsed: strong.model, escalated: true, reasons, spotCheck: { done: false, diff: [] } });
  }
  const sampled = mode === "cascade" && (opts.random ?? Math.random)() < (opts.sampleRate ?? AI.sampleRate);
  if (sampled) {
    // The strong reading is the one used: the spot check never makes a result worse.
    const strong = await call(CLAUDE_MODEL);
    return finish(strong, { modelUsed: strong.model, escalated: false, reasons: [], spotCheck: { done: true, diff: readingDiff(fast.result, strong.result) } });
  }
  return finish(fast, { modelUsed: fast.model, escalated: false, reasons: [], spotCheck: { done: false, diff: [] } });
}

function sumUsage(calls: CascadeMeta["calls"]): ModelUsage {
  return calls.reduce<ModelUsage>(
    (s, c) => ({
      input_tokens: s.input_tokens + c.usage.input_tokens,
      output_tokens: s.output_tokens + c.usage.output_tokens,
      cache_creation_input_tokens: (s.cache_creation_input_tokens ?? 0) + (c.usage.cache_creation_input_tokens ?? 0),
      cache_read_input_tokens: (s.cache_read_input_tokens ?? 0) + (c.usage.cache_read_input_tokens ?? 0),
    }),
    { input_tokens: 0, output_tokens: 0 },
  );
}

/** One Hebrew line for the item: which model read it and why. */
export function describeMeta(m: CascadeMeta): string {
  const short = (id: string) => (id.includes("haiku") ? "Haiku" : id.includes("opus") ? "Opus" : "Sonnet");
  const cost = `$${m.costUsd.toFixed(4)}`;
  if (m.escalated) return `🤖 Haiku ← ${short(m.modelUsed)} (${cost}) – הועבר למודל החזק: ${m.reasons.join("; ")}`;
  if (m.spotCheck.done)
    return `🤖 Haiku + בדיקה מדגמית ב-${short(m.modelUsed)} (${cost}) – ${m.spotCheck.diff.length ? `פער בשדות: ${m.spotCheck.diff.join(", ")}` : "התאמה מלאה"}`;
  return `🤖 ${short(m.modelUsed)} (${cost})`;
}
