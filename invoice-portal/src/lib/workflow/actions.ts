/**
 * The approval → payment → tax-receipt workflow. Every transition:
 *   1. checks the invoice is in the stage the action belongs to (so stale / reused links do nothing),
 *   2. writes the new state + audit fields to monday,
 *   3. adds an update to the item (who / when / what),
 *   4. sends the next email through Make; a failed email never rolls back the decision – it is logged.
 */
import { STATUS_LABELS } from "../config";
import { INVOICE_COLS } from "../monday/ids";
import { addDays, businessDaysElapsed, daysBetween, parseIsoDate, toIso, todayInIsrael } from "../validation/dates";
import { approvalRequestEmail, approvedForPaymentEmail, heDate, money, paymentNoticeEmail, receiptReceivedEmail, rejectedEmail } from "./emails";
import { newToken } from "./tokens";
import { WORKFLOW } from "./settings";
import type { InvoiceDetails, Notifier, OutgoingEmail, WorkflowStore } from "./types";

export interface WorkflowDeps {
  store: WorkflowStore;
  notifier: Notifier;
  now?: Date;
  /** pause before the single email retry (tests pass 0) */
  retryDelayMs?: number;
}

export type Stage = "pm" | "mgmt";
export class WorkflowError extends Error {
  constructor(message: string, readonly userMessage: string, readonly status = 400) {
    super(message);
  }
}

const S = STATUS_LABELS;
const nowParts = (d: Date) => ({ date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 19) });

export const stageOf = (d: InvoiceDetails): Stage | null =>
  d.statusCode === "pending_pm" ? "pm" : d.statusCode === "pending_mgmt" ? "mgmt" : null;

async function send(deps: WorkflowDeps, d: InvoiceDetails, email: Omit<OutgoingEmail, "itemId" | "itemName">) {
  const msg = { ...email, itemId: d.itemId, itemName: d.name };
  let res = await deps.notifier.send(msg);
  if (!res.sent) {
    // one retry for a transient failure (Make / Gmail hiccup) before we record it as failed
    await new Promise((r) => setTimeout(r, deps.retryDelayMs ?? 2000));
    res = await deps.notifier.send(msg);
  }
  if (!res.sent) {
    await deps.store
      .log({ title: `שליחת מייל נכשלה: ${d.name}`, level: "שגיאה", type: "כשל API", details: `${email.type} → ${email.to}: ${res.error}`, relatedItemId: d.itemId })
      .catch(() => {});
    await deps.store.addUpdate(d.itemId, `⚠️ המייל "${email.subject}" ל-${email.to} לא נשלח: ${res.error}`).catch(() => {});
  }
  return res.sent;
}

function approverEmail(d: InvoiceDetails, stage: Stage): string | null {
  return stage === "pm" ? d.pmEmail : WORKFLOW.managementEmail();
}

// ---------------------------------------------------------------- approval request

/** Issue a fresh approval link for the current stage and email it. Old links stop working. */
export async function requestApproval(deps: WorkflowDeps, itemId: string, reminder = 0): Promise<{ sent: boolean; to: string | null }> {
  const d = await deps.store.getInvoice(itemId);
  if (!d) throw new WorkflowError(`item ${itemId} not found`, "החשבונית לא נמצאה", 404);
  const stage = stageOf(d);
  if (!stage) throw new WorkflowError(`item ${itemId} is not awaiting approval (${d.statusLabel})`, "החשבונית אינה ממתינה לאישור");
  const to = approverEmail(d, stage);
  const { token, hash } = newToken();
  await deps.store.update(itemId, { approval_token_hash: hash, ...(reminder ? { pm_reminders: String(reminder) } : {}) });
  if (!to) {
    await deps.store.log({ title: `אין מייל למאשר: ${d.name}`, level: "שגיאה", type: "אחר", details: `לפרויקט "${d.projectName ?? "—"}" לא הוגדר מייל מנהל פרויקט`, relatedItemId: itemId });
    return { sent: false, to: null };
  }
  const link = `${WORKFLOW.appUrl()}/approve/${token}`;
  const { subject, html } = approvalRequestEmail(d, stage, link, reminder);
  const sent = await send(deps, d, { type: reminder ? "approval_reminder" : "approval_request", to, subject, html });
  return { sent, to };
}

// ---------------------------------------------------------------- decision

export async function decide(deps: WorkflowDeps, d: InvoiceDetails, decision: "approve" | "reject", reason?: string) {
  const stage = stageOf(d);
  if (!stage) throw new WorkflowError(`not awaiting approval (${d.statusLabel})`, `ההחלטה על חשבונית זו כבר התקבלה (סטטוס: ${d.statusLabel})`, 409);
  const now = deps.now ?? new Date();
  const who = stage === "pm" ? "מנהל הפרויקט" : "ההנהלה";
  const whoEmail = approverEmail(d, stage) ?? "—";
  const approvalCol = stage === "pm" ? INVOICE_COLS.pmApproval : INVOICE_COLS.mgmtApproval;
  const byCol = stage === "pm" ? "pm_approved_by" : "mgmt_approved_by";
  const atCol = stage === "pm" ? "pm_decision_at" : "mgmt_decision_at";
  const userId = stage === "pm" ? d.pmUserId : WORKFLOW.managementUserId();
  const person = userId ? { [byCol]: { personsAndTeams: [{ id: userId, kind: "person" }] } } : {};
  const when = `${heDate(toIso(now))} ${now.toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" })}`;

  if (decision === "reject") {
    const r = (reason ?? "").trim();
    if (r.length < 3) throw new WorkflowError("reason required", "בדחייה חובה לציין סיבה");
    await deps.store.update(d.itemId, {
      [approvalCol]: { label: "נדחה" },
      [atCol]: nowParts(now),
      ...person,
      [INVOICE_COLS.status]: { label: S.rejected },
      rejection_reason: { text: `${who}: ${r}` },
      [INVOICE_COLS.stageEnteredAt]: { date: toIso(todayInIsrael(now)) },
      approval_token_hash: "",
      pm_reminders: "0",
    });
    await deps.store.addUpdate(d.itemId, `❌ נדחה ע"י ${who} (${whoEmail}) ב-${when}\nסיבה: ${r}`);
    const { subject, html } = rejectedEmail(d, who, r);
    await send(deps, d, { type: "rejected", to: WORKFLOW.accountsEmail(), subject, html });
    return { status: S.rejected };
  }

  if (stage === "pm") {
    await deps.store.update(d.itemId, {
      [approvalCol]: { label: "אושר" },
      [atCol]: nowParts(now),
      ...person,
      [INVOICE_COLS.mgmtApproval]: { label: "ממתין" },
      [INVOICE_COLS.status]: { label: S.pending_mgmt },
      [INVOICE_COLS.stageEnteredAt]: { date: toIso(todayInIsrael(now)) },
      approval_token_hash: "",
      pm_reminders: "0",
    });
    await deps.store.addUpdate(d.itemId, `✅ אושר ע"י ${who} (${whoEmail}) ב-${when}. הועבר לאישור הנהלה.`);
    await requestApproval(deps, d.itemId); // next stage: management
    return { status: S.pending_mgmt };
  }

  await deps.store.update(d.itemId, {
    [approvalCol]: { label: "אושר" },
    [atCol]: nowParts(now),
    ...person,
    [INVOICE_COLS.status]: { label: S.pending_payment },
    [INVOICE_COLS.stageEnteredAt]: { date: toIso(todayInIsrael(now)) },
    approval_token_hash: "",
    pm_reminders: "0",
  });
  await deps.store.addUpdate(d.itemId, `✅ אושר סופית ע"י ${who} (${whoEmail}) ב-${when}. ממתין לתשלום עד ${heDate(d.dueDate)}.`);
  const { subject, html } = approvedForPaymentEmail(d);
  await send(deps, d, { type: "approved_for_payment", to: WORKFLOW.accountsEmail(), subject, html });
  return { status: S.pending_payment };
}

// ---------------------------------------------------------------- paid → ask supplier for tax receipt

export async function onPaid(deps: WorkflowDeps, itemId: string, reminder = 0) {
  const d = await deps.store.getInvoice(itemId);
  if (!d) throw new WorkflowError(`item ${itemId} not found`, "החשבונית לא נמצאה", 404);
  if (d.statusCode !== "paid_awaiting_receipt") return { skipped: `status is ${d.statusLabel}` };
  if (!reminder && d.hasUploadToken && d.receiptRequestedAt) return { skipped: "already requested" }; // webhook retry
  const today = todayInIsrael(deps.now ?? new Date());
  const { token, hash } = newToken();
  const cv: Record<string, unknown> = {
    upload_token_hash: hash,
    upload_token_expires: { date: toIso(addDays(today, WORKFLOW.uploadLinkValidityDays)) },
  };
  if (!reminder) {
    cv.receipt_requested_at = { date: toIso(today) };
    cv.supplier_reminders = "0";
    cv[INVOICE_COLS.stageEnteredAt] = { date: toIso(today) };
    if (!d.paymentDate) cv.payment_date = { date: toIso(today) };
  } else {
    cv.supplier_reminders = String(reminder);
  }
  await deps.store.update(itemId, cv);
  const view = { ...d, paymentDate: d.paymentDate ?? toIso(today) };
  if (!d.supplierEmail) {
    await deps.store.log({ title: `אין מייל לספק: ${d.name}`, level: "שגיאה", type: "אחר", details: "יש להשלים מייל בלוח הספקים", relatedItemId: itemId });
    await deps.store.addUpdate(itemId, "⚠️ לא נשלחה בקשה לחשבונית מס קבלה – לספק אין כתובת מייל בלוח הספקים.");
    return { sent: false };
  }
  const link = `${WORKFLOW.appUrl()}/upload/${token}`;
  const { subject, html } = paymentNoticeEmail(view, link, reminder);
  if (!reminder && !d.paymentReference) {
    // never block the supplier email on this, but make the gap visible to accounts
    await deps.store.addUpdate(itemId, "⚠️ חסרה אסמכתת תשלום – יש להשלים בעמודה \"אסמכתת תשלום\" (המייל לספק נשלח בכל זאת).");
  }
  const sent = await send(deps, d, { type: reminder ? "receipt_reminder" : "payment_notice", to: d.supplierEmail, subject, html });
  // record success only when the email really went out; a failure is already logged by send()
  if (!reminder && sent) await deps.store.addUpdate(itemId, `💸 סומן "שולם". נשלח לספק (${d.supplierEmail}) אישור תשלום וקישור להעלאת חשבונית מס קבלה.`);
  return { sent };
}

// ---------------------------------------------------------------- supplier uploads the tax receipt

export async function submitReceipt(deps: WorkflowDeps, d: InvoiceDetails, file: { name: string; data: Buffer; mimeType: string }) {
  if (d.statusCode !== "paid_awaiting_receipt") throw new WorkflowError(`status ${d.statusLabel}`, "כבר התקבלה חשבונית מס קבלה עבור תשלום זה", 409);
  const today = todayInIsrael(deps.now ?? new Date());
  if (d.uploadTokenExpires && parseIsoDate(d.uploadTokenExpires)! < today) throw new WorkflowError("expired", "תוקף הקישור פג. נא לפנות להנהלת החשבונות.", 410);
  await deps.store.uploadFile(d.itemId, INVOICE_COLS.taxReceiptFile, file.name, file.data, file.mimeType);
  await deps.store.update(d.itemId, {
    [INVOICE_COLS.status]: { label: S.paid_receipt_received },
    [INVOICE_COLS.stageEnteredAt]: { date: toIso(today) },
    upload_token_hash: "",
  });
  await deps.store.addUpdate(d.itemId, `📥 הספק העלה חשבונית מס קבלה (${file.name}) דרך דף ההעלאה. התיק נסגר.`);
  const { subject, html } = receiptReceivedEmail(d);
  await send(deps, d, { type: "receipt_received", to: WORKFLOW.accountsEmail(), subject, html });
  return { status: S.paid_receipt_received };
}

// ---------------------------------------------------------------- daily reminders

/** Pure rule, unit-tested: is a reminder due today? */
export function reminderDue(d: InvoiceDetails, today: Date): { kind: "approval" | "receipt"; n: number } | null {
  if (d.statusCode === "pending_pm" || d.statusCode === "pending_mgmt") {
    const since = parseIsoDate(d.stageEnteredAt);
    if (!since) return null;
    const n = d.approvalReminders + 1;
    return businessDaysElapsed(since, today) >= WORKFLOW.approvalReminderBusinessDays * n ? { kind: "approval", n } : null;
  }
  if (d.statusCode === "paid_awaiting_receipt") {
    const since = parseIsoDate(d.receiptRequestedAt);
    if (!since) return null;
    const n = d.supplierReminders + 1;
    return daysBetween(since, today) >= WORKFLOW.receiptReminderDays * n ? { kind: "receipt", n } : null;
  }
  return null;
}

export async function runReminders(deps: WorkflowDeps) {
  const today = todayInIsrael(deps.now ?? new Date());
  const open = await deps.store.listOpen();
  const sent: string[] = [];
  const failed: string[] = [];
  for (const d of open) {
    const due = reminderDue(d, today);
    if (!due) continue;
    try {
      const r = due.kind === "approval" ? await requestApproval(deps, d.itemId, due.n) : await onPaid(deps, d.itemId, due.n);
      if (!("sent" in r && r.sent)) {
        // send() already logged the failure as an error – don't also log "reminder sent"
        failed.push(d.name);
        continue;
      }
      sent.push(`${d.name} (${due.kind} #${due.n})`);
      await deps.store.log({
        title: `תזכורת ${due.n} – ${d.name}`,
        level: "מידע",
        type: "תזכורת נשלחה",
        details: due.kind === "approval" ? `ממתין ל${d.statusCode === "pending_pm" ? "מנהל פרויקט" : "הנהלה"} מאז ${heDate(d.stageEnteredAt)}` : `ממתין לחשבונית מס קבלה מאז ${heDate(d.receiptRequestedAt)} (${money(d.total)})`,
        relatedItemId: d.itemId,
      });
    } catch (err) {
      failed.push(`${d.name}: ${(err as Error).message}`);
    }
  }
  return { checked: open.length, sent, failed };
}
