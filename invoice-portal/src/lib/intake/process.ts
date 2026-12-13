/**
 * Intake of ONE email attachment:
 *   extract (Claude) → per document: idempotency check → supplier lookup/create → duplicate / receipt match
 *   → validate (rules) → write to monday (item + line items, or update the original invoice for a tax receipt).
 *
 * Make calls this once per attachment, then uploads the file to the item ids returned here.
 */
import type { ExtractedDocument, ExtractionResult } from "../agent/schema";
import type { ExtractInput } from "../agent/extract";
import { describeMeta, type CascadeMeta } from "../agent/cascade";
import { STATUS_LABELS } from "../config";
import { toIso, todayInIsrael } from "../validation/dates";
import { invoiceNumberKey, reviewNotes, validateDocument, type Decision } from "../validation/validate";
import { normalizeTaxId } from "../validation/taxId";
import { DOC_TYPE_LABELS, INVOICE_COLS } from "../monday/ids";
import { lineColumnValues, type IntakeRepo, type ProjectRow, type SupplierRow } from "../monday/repo";

export interface IntakeRequest {
  messageId: string;
  from: string;
  subject?: string;
  body?: string;
  receivedAt?: string; // ISO
  attachmentIndex: number;
  fileName: string;
  mediaType: ExtractInput["mediaType"];
  fileBase64: string;
}

export type IntakeAction = "created" | "receipt_attached" | "receipt_before_payment" | "receipt_already_received" | "skipped_already_processed";

export interface IntakeDocResult {
  index: number;
  action: IntakeAction;
  itemId: string;
  itemName: string;
  /** Column where Make should upload the attachment ("invoice_file" or "tax_receipt_file"). */
  fileColumn: string;
  status: string;
  statusCode: Decision["status"];
  blocking: string[];
  warnings: string[];
  supplier: { itemId: string | null; created: boolean };
  /** Set for pending_pm: Make sends the approval request. */
  needsPmApproval: boolean;
  /** The attachment was stored on the item (fileColumn). false → Make logs it; a retry of the same email re-tries the upload. */
  fileUploaded: boolean;
  fileError?: string;
}

export interface IntakeResponse {
  ok: true;
  sourceRef: string;
  documents: IntakeDocResult[];
  usage?: { input_tokens: number; output_tokens: number };
}

export interface IntakeDeps {
  repo: IntakeRepo;
  extract: (input: ExtractInput) => Promise<{ result: ExtractionResult; usage?: { input_tokens: number; output_tokens: number }; meta?: CascadeMeta }>;
  today?: Date;
  /** Called for every new invoice that lands in "pending PM approval" (sends the approval email). Never throws. */
  onPendingApproval?: (itemId: string) => Promise<void>;
}

/** Upload the attachment; never throws – a failed upload must not lose the already-created item. */
async function storeFile(repo: IntakeRepo, req: IntakeRequest, itemId: string, column: string): Promise<{ fileUploaded: boolean; fileError?: string }> {
  try {
    await repo.attachFile(itemId, column, req.fileName, req.fileBase64, req.mediaType);
    return { fileUploaded: true };
  } catch (err) {
    const msg = (err as Error).message;
    await repo.addUpdate(itemId, `⚠️ העלאת הקובץ ${req.fileName} נכשלה: ${msg}. שליחה חוזרת של המייל תנסה שוב.`).catch(() => {});
    return { fileUploaded: false, fileError: msg };
  }
}

const docRef = (req: IntakeRequest, i: number) => `${req.messageId}#${req.attachmentIndex}#${i}`;

function itemName(doc: ExtractedDocument, supplierName: string | null): string {
  const who = supplierName ?? doc.supplier_name.value ?? "ספק לא מזוהה";
  const num = doc.invoice_number.value ?? "ללא מספר";
  return `${who} – ${num}`.slice(0, 255);
}

function projectRow(doc: ExtractedDocument, projects: ProjectRow[]): ProjectRow | null {
  if (!doc.project.code || doc.project.status !== "clear") return null;
  return projects.find((p) => p.code === doc.project.code) ?? null;
}

function invoiceColumns(
  req: IntakeRequest, doc: ExtractedDocument, d: Decision, i: number, supplier: SupplierRow | null,
  project: ProjectRow | null, duplicateOf: string | null, today: Date,
): Record<string, unknown> {
  const cv: Record<string, unknown> = {
    [INVOICE_COLS.status]: { label: d.statusLabel },
    [INVOICE_COLS.docType]: { label: DOC_TYPE_LABELS[doc.doc_type] },
    [INVOICE_COLS.aiConfidence]: String(Math.round(d.aiScore * 100)),
    [INVOICE_COLS.notes]: { text: reviewNotes(d) },
    [INVOICE_COLS.stageEnteredAt]: { date: toIso(today) },
    [INVOICE_COLS.sourceMessageId]: req.messageId,
    [INVOICE_COLS.sourceSender]: req.from,
    [INVOICE_COLS.sourceRef]: docRef(req, i),
  };
  const set = (k: string, v: unknown) => { if (v !== null && v !== undefined && v !== "") cv[k] = v; };
  if (req.receivedAt) set(INVOICE_COLS.receivedAt, { date: req.receivedAt.slice(0, 10) });
  if (supplier) {
    cv[INVOICE_COLS.supplier] = { item_ids: [Number(supplier.itemId)] };
    cv[INVOICE_COLS.supplierName] = supplier.name;
  }
  if (project) cv[INVOICE_COLS.project] = { item_ids: [Number(project.itemId)] };
  if (d.status === "pending_pm") cv[INVOICE_COLS.pmApproval] = { label: "ממתין" };
  set(INVOICE_COLS.invoiceNumber, doc.invoice_number.value);
  if (d.normalized.invoiceDate) set(INVOICE_COLS.invoiceDate, { date: d.normalized.invoiceDate });
  if (doc.amount_before_vat.value !== null) set(INVOICE_COLS.beforeVat, String(doc.amount_before_vat.value));
  if (doc.vat_amount.value !== null) set(INVOICE_COLS.vat, String(doc.vat_amount.value));
  if (doc.total_amount.value !== null) set(INVOICE_COLS.total, String(doc.total_amount.value));
  set(INVOICE_COLS.allocation, doc.allocation_number.value);
  if (d.dueDate) set(INVOICE_COLS.dueDate, { date: d.dueDate });
  set(INVOICE_COLS.extractedSupplier, doc.supplier_name.value);
  set(INVOICE_COLS.extractedTaxId, d.normalized.supplierTaxId);
  set(INVOICE_COLS.extractedProject, doc.project.raw_text);
  set(INVOICE_COLS.duplicateOf, duplicateOf);
  // Duplicates do not get a key, so receipts / later duplicates always match the ORIGINAL item.
  // No ח.פ. on the document but the supplier was matched by name → key on the supplier's known ID.
  const keyTaxId = d.normalized.supplierTaxId ?? (supplier?.taxId || null);
  if (keyTaxId && d.normalized.invoiceNumberKey && d.route === "invoice" && d.status !== "duplicate") {
    set(INVOICE_COLS.dedupeKey, `${keyTaxId}|${d.normalized.invoiceNumberKey}`);
  }
  return cv;
}

export async function processAttachment(req: IntakeRequest, deps: IntakeDeps): Promise<IntakeResponse> {
  const { repo } = deps;
  const today = deps.today ?? todayInIsrael();
  const sourceRefBase = `${req.messageId}#${req.attachmentIndex}`;

  // Idempotency: if document 0 of this attachment already exists, the attachment was processed before
  // (e.g. Make retried after a timeout). Do not call Claude again.
  const existing = await repo.findInvoiceBy("source_ref", docRef(req, 0));
  if (existing) {
    // Self-healing: a previous run created the item but the upload failed → try the upload again.
    const file = existing.hasFile ? { fileUploaded: true } : await storeFile(repo, req, existing.itemId, INVOICE_COLS.invoiceFile);
    return {
      ok: true, sourceRef: sourceRefBase,
      documents: [{
        index: 0, action: "skipped_already_processed", itemId: existing.itemId, itemName: existing.name,
        fileColumn: INVOICE_COLS.invoiceFile, status: existing.status ?? "", statusCode: statusCodeOf(existing.status),
        blocking: [], warnings: ["הקובץ כבר עובד בעבר – דילוג"], supplier: { itemId: null, created: false }, needsPmApproval: false,
        ...file,
      }],
    };
  }

  const projects = await repo.listProjects();
  const { result, usage, meta } = await deps.extract({
    fileBase64: req.fileBase64, mediaType: req.mediaType,
    email: { from: req.from, subject: req.subject, body: req.body, fileName: req.fileName },
    projects: projects.map(({ code, name, site }) => ({ code, name, site })),
  });

  // Empty result (model found nothing) → still one manual-review row, so the file is never lost.
  const docs: ExtractedDocument[] = result.documents.length ? result.documents : [emptyDoc()];
  const out: IntakeDocResult[] = [];

  for (const [i, doc] of docs.entries()) {
    const taxId = normalizeTaxId(doc.supplier_tax_id.value);
    const isReceipt = doc.doc_type === "tax_invoice_receipt" || doc.doc_type === "receipt";
    let supplier = taxId ? await repo.findSupplierByTaxId(taxId) : null;
    // No ח.פ. on the document: fall back to the supplier's name, so the item is still linked (spec: "by ח.פ. or name").
    const byName = !taxId && !supplier && doc.supplier_name.value ? await repo.findSupplierByName(doc.supplier_name.value) : null;
    if (byName) supplier = byName;
    const dedupeTaxId = taxId ?? byName?.taxId ?? null;

    // Duplicate (invoices) or original-invoice match (receipts) by "taxId|numberKey".
    const key = invoiceNumberKey(doc.invoice_number.value);
    const refKey = invoiceNumberKey(doc.referenced_invoice_number.value);
    const duplicate = !isReceipt && dedupeTaxId && key ? await repo.findInvoiceBy("dedupe_key", `${dedupeTaxId}|${key}`) : null;
    const original = isReceipt && dedupeTaxId && refKey ? await repo.findInvoiceBy("dedupe_key", `${dedupeTaxId}|${refKey}`) : null;

    const decision = validateDocument(doc, {
      today,
      supplier: supplier ? { itemId: supplier.itemId, name: supplier.name, paymentTerms: supplier.paymentTerms } : null,
      duplicateOfItemId: duplicate?.itemId ?? null,
      matchedInvoiceItemId: original?.itemId ?? null,
      supplierMatchedByName: !!byName,
    });

    // ---- Tax receipt matched to its invoice → update the original item, no new row ----
    if (decision.route === "tax_receipt" && decision.status === "paid_receipt_received" && original) {
      const receiptNo = doc.invoice_number.value ?? "";
      // Close the file only when accounts already marked it paid. A receipt that arrives before payment
      // is attached but must not skip the approvals; a second receipt for a closed file is just noted.
      const awaiting = original.status === STATUS_LABELS.paid_awaiting_receipt;
      const closed = original.status === STATUS_LABELS.paid_receipt_received;
      const warnings = [...decision.warnings];
      let file: { fileUploaded: boolean; fileError?: string } = { fileUploaded: false };
      if (awaiting) {
        await repo.updateInvoice(original.itemId, { [INVOICE_COLS.status]: { label: STATUS_LABELS.paid_receipt_received }, [INVOICE_COLS.stageEnteredAt]: { date: toIso(today) } });
        await repo.addUpdate(original.itemId, `📥 התקבלה במייל חשבונית מס קבלה ${receiptNo} מ-${req.from}. התיק נסגר.`);
        file = await storeFile(repo, req, original.itemId, INVOICE_COLS.taxReceiptFile);
      } else if (closed) {
        warnings.push("כבר התקבלה חשבונית מס קבלה לחשבונית זו – הקובץ לא צורף שוב");
        await repo.addUpdate(original.itemId, `ℹ️ התקבלה שוב חשבונית מס קבלה ${receiptNo} מ-${req.from}. התיק כבר סגור – לא בוצע שינוי.`);
      } else {
        warnings.push(`חשבונית מס קבלה התקבלה לפני סימון התשלום (סטטוס: ${original.status ?? "לא ידוע"}) – הסטטוס לא שונה`);
        await repo.addUpdate(
          original.itemId,
          `⚠️ התקבלה חשבונית מס קבלה ${receiptNo} מ-${req.from} לפני שהחשבונית סומנה "שולם" (סטטוס נוכחי: ${original.status ?? "לא ידוע"}).\n` +
            "הקובץ צורף, הסטטוס לא שונה – יש לבדוק מול הנהלת החשבונות אם בוצע תשלום מחוץ למערכת.",
        );
        file = await storeFile(repo, req, original.itemId, INVOICE_COLS.taxReceiptFile);
      }
      const outStatus = awaiting ? decision.statusLabel : original.status ?? decision.statusLabel;
      out.push({
        index: i, action: awaiting ? "receipt_attached" : closed ? "receipt_already_received" : "receipt_before_payment",
        itemId: original.itemId, itemName: original.name, fileColumn: INVOICE_COLS.taxReceiptFile,
        status: outStatus, statusCode: awaiting ? decision.status : statusCodeOf(original.status) ?? decision.status, blocking: [], warnings,
        supplier: { itemId: supplier?.itemId ?? null, created: false }, needsPmApproval: false, ...file,
      });
      continue;
    }

    // ---- New supplier (only for a real invoice we keep) ----
    let supplierCreated = false;
    if (decision.createSupplier && taxId && decision.status !== "duplicate") {
      supplier = await repo.createSupplier(doc.supplier_name.value ?? `ספק ${taxId}`, taxId);
      supplierCreated = true;
    }

    const project = projectRow(doc, projects);
    const name = itemName(doc, supplier?.name ?? null);
    const cv = invoiceColumns(req, doc, decision, i, supplier, project, duplicate?.itemId ?? null, today);
    if (meta) {
      // which model read the file, why it was escalated, and what it cost (split across the file's documents)
      cv[INVOICE_COLS.aiModel] = describeMeta(meta).slice(0, 2000);
      cv[INVOICE_COLS.aiCost] = String(Math.round((meta.costUsd / docs.length) * 1e6) / 1e6);
    }
    const itemId = await repo.createInvoice(name, cv);
    // The file first: once the item exists, the original must never be lost.
    const file = await storeFile(repo, req, itemId, INVOICE_COLS.invoiceFile);
    // Line items are detail – a failure here is noted on the item, it does not fail the whole intake.
    const warnings = [...decision.warnings];
    try {
      await repo.createLineItems(itemId, doc.line_items.map((l) => ({ name: l.description, columnValues: lineColumnValues(l) })));
    } catch (err) {
      warnings.push(`שורות הפירוט לא נשמרו (${doc.line_items.length}) – ${(err as Error).message}`);
      await repo.addUpdate(itemId, `⚠️ שמירת ${doc.line_items.length} שורות הפירוט נכשלה: ${(err as Error).message}\nהחשבונית עצמה והקובץ נשמרו.`).catch(() => {});
    }
    if (decision.status === "pending_pm" && deps.onPendingApproval) {
      await deps.onPendingApproval(itemId).catch(() => {}); // email failures are logged by the workflow itself
    }

    out.push({
      index: i, action: "created", itemId, itemName: name, fileColumn: INVOICE_COLS.invoiceFile,
      status: decision.statusLabel, statusCode: decision.status, blocking: decision.blocking, warnings,
      supplier: { itemId: supplier?.itemId ?? null, created: supplierCreated }, needsPmApproval: decision.status === "pending_pm",
      ...file,
    });
  }

  return { ok: true, sourceRef: sourceRefBase, documents: out, usage };
}

function statusCodeOf(label: string | null): IntakeDocResult["statusCode"] {
  const hit = (Object.entries(STATUS_LABELS) as [IntakeDocResult["statusCode"], string][]).find(([, l]) => l === label);
  return hit ? hit[0] : "processing";
}

function emptyDoc(): ExtractedDocument {
  const m = { value: null, status: "missing" as const, evidence: null };
  return {
    doc_type: "unreadable", doc_type_evidence: null, supplier_name: m, supplier_tax_id: m, customer_name: m, customer_tax_id: m,
    invoice_number: m, invoice_date: m, amount_before_vat: m, vat_amount: m, total_amount: m, currency: m, allocation_number: m,
    referenced_invoice_number: m, project: { code: null, raw_text: null, source: "none", status: "missing" }, line_items: [],
    is_copy: false, issues: ["ה-AI לא זיהה אף מסמך בקובץ"],
  };
}
