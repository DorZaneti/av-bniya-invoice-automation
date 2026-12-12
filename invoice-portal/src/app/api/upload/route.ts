import { NextResponse, after } from "next/server";
import { submitReceipt, WorkflowError } from "@/lib/workflow/actions";
import { syncDashboardItem, withReceiptFlag } from "@/lib/workflow/dashboard";
import { INVOICE_COLS } from "@/lib/monday/ids";
import { STATUS_LABELS } from "@/lib/config";
import { toIso, todayInIsrael } from "@/lib/validation/dates";
import { invoiceByToken, workflowDeps } from "@/lib/workflow/server";
import { CLAUDE_MODEL_FAST } from "@/lib/config";
import { extractInvoices, mediaTypeFromFileName } from "@/lib/agent/extract";
import { invoiceNumberKey } from "@/lib/validation/validate";
import { money } from "@/lib/workflow/emails";
import type { InvoiceDetails } from "@/lib/workflow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_BYTES = 4 * 1024 * 1024;

/** POST /api/upload (multipart: token, file) – supplier uploads the tax-invoice-receipt. */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = form?.get("token");
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ ok: false, error: "לא נבחר קובץ" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, error: "הקובץ גדול מ-4MB" }, { status: 413 });
  const mediaType = mediaTypeFromFileName(file.name);
  if (!mediaType) return NextResponse.json({ ok: false, error: "ניתן להעלות PDF או תמונה (JPG/PNG)" }, { status: 415 });

  const deps = workflowDeps();
  const invoice = await invoiceByToken(deps, "upload", token);
  if (!invoice) return NextResponse.json({ ok: false, error: "הקישור אינו תקף או שכבר נעשה בו שימוש" }, { status: 404 });

  const data = Buffer.from(await file.arrayBuffer());
  try {
    await submitReceipt(deps, invoice, { name: file.name, data, mimeType: mediaType });
    await syncDashboardItem(deps, invoice.itemId);
  } catch (err) {
    if (err instanceof WorkflowError) return NextResponse.json({ ok: false, error: err.userMessage }, { status: err.status });
    console.error("upload failed", err);
    await deps.store.log({ title: `כשל בהעלאת חשבונית מס קבלה: ${invoice.name}`, level: "שגיאה", type: "כשל API", details: (err as Error).message, relatedItemId: invoice.itemId }).catch(() => {});
    return NextResponse.json({ ok: false, error: "ההעלאה נכשלה. נסו שוב בעוד דקה." }, { status: 500 });
  }

  // After the response: the AI agent checks the document really is the tax receipt for THIS payment.
  // It never blocks the supplier: it adds a ✅ / ⚠️ note, and a failed check puts the invoice back
  // on the dashboard as "paid – receipt missing" (with the reason in הערות לבדיקה) for accounts to follow up.
  after(() => verifyReceipt(invoice, data.toString("base64"), mediaType, file.name).catch((err) => receiptCheckFailed(invoice, err)));
  return NextResponse.json({ ok: true });
}

async function verifyReceipt(inv: InvoiceDetails, base64: string, mediaType: NonNullable<ReturnType<typeof mediaTypeFromFileName>>, fileName: string) {
  const deps = workflowDeps();
  // a sanity check of an uploaded receipt – the fast model is enough
  const { result } = await extractInvoices({ fileBase64: base64, mediaType, email: { fileName, subject: "חשבונית מס קבלה (העלאת ספק)" }, projects: [] }, CLAUDE_MODEL_FAST);
  const doc = result.documents[0];
  const issues: string[] = [];
  if (!doc) issues.push("לא זוהה מסמך בקובץ");
  else {
    if (doc.doc_type !== "tax_invoice_receipt" && doc.doc_type !== "receipt") issues.push(`סוג המסמך שזוהה: ${doc.doc_type_evidence ?? doc.doc_type} (ולא חשבונית מס קבלה)`);
    const ref = invoiceNumberKey(doc.referenced_invoice_number.value);
    const totalOk = doc.total_amount.value !== null && inv.total !== null && Math.abs(doc.total_amount.value - inv.total) <= 1;
    if (ref && ref !== invoiceNumberKey(inv.invoiceNumber)) issues.push(`המסמך מתייחס לחשבונית ${ref} ולא ל-${inv.invoiceNumber}`);
    if (!totalOk) issues.push(`הסכום במסמך (${money(doc.total_amount.value)}) שונה מהסכום ששולם (${money(inv.total)})`);
  }
  await deps.store.addUpdate(
    inv.itemId,
    issues.length ? `⚠️ בדיקת AI של חשבונית המס קבלה:\n• ${issues.join("\n• ")}\n\nלשליחת קישור חדש לספק: לשנות את הסטטוס ל"שולם – ממתין לחשבונית מס קבלה".` : `✅ בדיקת AI: חשבונית המס קבלה תואמת לחשבונית ${inv.invoiceNumber} ולסכום ששולם.`,
  );
  const notes = withReceiptFlag(inv.notes, issues.length ? issues : null);
  const cv: Record<string, unknown> = {};
  if (notes !== (inv.notes ?? "").trim()) cv[INVOICE_COLS.notes] = { text: notes };
  if (issues.length) Object.assign(cv, reviewStatus());
  if (Object.keys(cv).length) await deps.store.update(inv.itemId, cv);
  await syncDashboardItem(deps, inv.itemId);
}

/** The AI check itself failed (API down, timeout…): never pretend it passed – log it and send the receipt to manual review. */
async function receiptCheckFailed(inv: InvoiceDetails, err: unknown) {
  const deps = workflowDeps();
  const reason = "בדיקת ה-AI של הקבלה לא הושלמה (תקלה טכנית) – יש לבדוק ידנית";
  await deps.store
    .log({ title: `בדיקת קבלה נכשלה: ${inv.name}`, level: "אזהרה", type: "כשל API", details: (err as Error)?.message ?? String(err), relatedItemId: inv.itemId })
    .catch(() => {});
  await deps.store.addUpdate(inv.itemId, `⚠️ ${reason}.`).catch(() => {});
  await deps.store.update(inv.itemId, { [INVOICE_COLS.notes]: { text: withReceiptFlag(inv.notes, [reason]) }, ...reviewStatus() }).catch(() => {});
  await syncDashboardItem(deps, inv.itemId).catch(() => {});
}

/** The file is not closed: status "שולם – קבלה לבדיקה" until accounts handle it (a new link = set back to "שולם – ממתין…"). */
function reviewStatus() {
  return {
    [INVOICE_COLS.status]: { label: STATUS_LABELS.paid_receipt_review },
    [INVOICE_COLS.stageEnteredAt]: { date: toIso(todayInIsrael()) },
  };
}
