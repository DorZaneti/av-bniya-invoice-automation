/**
 * Bonus (spec §5): after management's final approval, store a stamped copy of the invoice
 * ("אושר לתשלום" + who/when of both approvals) in its own column. The original file stays untouched.
 * Runs after the approval response (never blocks or fails the approval); failures go to the log board.
 */
import { stampDocument, type StampLine } from "../stamp/stamp";
import type { WorkflowDeps } from "./actions";

export const WATERMARK_COLUMN = "watermarked_file";

function mimeOf(fileName: string): string | null {
  const ext = fileName.toLowerCase().split(".").pop();
  return ext === "pdf" ? "application/pdf" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : null;
}

/** "2026-12-09 10:03" (monday date+time text) → "09/12/2026 10:03" */
function heDateTime(s: string | null | undefined): string {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}:\d{2}))?/);
  return m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? ` ${m[4]}` : ""}` : "—";
}

export function stampLines(info: { pmAt?: string | null; mgmtAt?: string | null }): StampLine[] {
  return [
    { text: "אושר לתשלום", size: 20, color: "green" },
    { text: `אישור מנהל פרויקט: ${heDateTime(info.pmAt)}`, size: 10 },
    { text: `אישור הנהלה: ${heDateTime(info.mgmtAt)}`, size: 10 },
    { text: `אב בנייה וניהול פרויקטים בע"מ`, size: 9, color: "grey" },
  ];
}

export async function watermarkApproved(deps: WorkflowDeps, itemId: string, fetchFile: typeof fetch = fetch): Promise<{ ok: boolean; error?: string }> {
  try {
    const d = await deps.store.getInvoice(itemId);
    if (!d?.invoiceAssetId) throw new Error("אין קובץ חשבונית בפריט");
    const url = await deps.store.assetUrl(d.invoiceAssetId);
    if (!url) throw new Error("לא התקבל קישור לקובץ החשבונית");
    const fileName = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "invoice.pdf");
    const mime = mimeOf(fileName);
    if (!mime) throw new Error(`סוג קובץ לא נתמך להחתמה: ${fileName}`);
    const res = await fetchFile(url);
    if (!res.ok) throw new Error(`הורדת הקובץ נכשלה (${res.status})`);
    const stamped = await stampDocument(new Uint8Array(await res.arrayBuffer()), mime, stampLines({
      pmAt: d.pmDecisionAt, mgmtAt: d.mgmtDecisionAt,
    }));
    const outName = `${fileName.replace(/\.[^.]+$/, "")}_approved.pdf`;
    await deps.store.uploadFile(itemId, WATERMARK_COLUMN, outName, Buffer.from(stamped), "application/pdf");
    await deps.store.addUpdate(itemId, `🔏 נוצר עותק החשבונית עם חותמת "אושר לתשלום" (${outName}). הקובץ המקורי נשמר ללא שינוי.`);
    return { ok: true };
  } catch (err) {
    const msg = (err as Error).message;
    console.error("watermark failed", itemId, err);
    await deps.store
      .log({ title: "החתמת חשבונית מאושרת נכשלה", level: "אזהרה", type: "אחר", details: msg, relatedItemId: itemId })
      .catch(() => {});
    return { ok: false, error: msg };
  }
}
