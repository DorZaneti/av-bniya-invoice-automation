/**
 * Management dashboard support (spec §9).
 *
 * monday dashboard widgets cannot filter by "due this month" or "stuck for N days" on their own,
 * so the code keeps two status columns on every invoice and the widgets simply group by them:
 *   מצב תשלום – באיחור / לתשלום החודש / לתשלום בחודש הבא / מאוחר יותר / שולם – חסרה חשבונית מס קבלה / שולם – סגור / ...
 *   תקיעות    – תקוע / בזמן (empty once the invoice is closed)
 * They are recomputed when an invoice changes status (monday webhook), right after intake, and by the
 * daily cron (time moves on: month rollover, deadlines passing).
 */
import { INVOICE_COLS } from "../monday/ids";
import { businessDaysElapsed, daysBetween, parseIsoDate, todayInIsrael } from "../validation/dates";
import { WORKFLOW } from "./settings";
import type { InvoiceDetails } from "./types";
import type { WorkflowDeps } from "./actions";

export const PAY_BUCKET = {
  overdue: "באיחור",
  thisMonth: "לתשלום החודש",
  nextMonth: "לתשלום בחודש הבא",
  later: "מאוחר יותר",
  noDueDate: "ללא תאריך יעד",
  paidMissingReceipt: "שולם – חסרה חשבונית מס קבלה",
  closed: "שולם – סגור",
  notPayable: "לא לתשלום",
} as const;

export const STUCK = { stuck: "תקוע", onTime: "בזמן" } as const;

/**
 * Marker line written to "הערות לבדיקה" when the AI check of an uploaded tax receipt fails
 * (wrong document, wrong invoice, wrong amount). While it is there the invoice does not count as
 * closed: the dashboard shows it as "paid – receipt missing" so accounts follow up with the supplier.
 */
export const RECEIPT_FLAG = "⚠️ חשבונית המס קבלה לבדיקה";

export const receiptNeedsReview = (d: Pick<InvoiceDetails, "notes">) => !!d.notes?.includes(RECEIPT_FLAG);

/** Notes with any old receipt-check line removed and, when there are issues, a fresh one added. */
export function withReceiptFlag(notes: string | null, issues: string[] | null): string {
  const kept = (notes ?? "").split("\n").filter((l) => !l.startsWith(RECEIPT_FLAG)).join("\n").trim();
  if (!issues?.length) return kept;
  const line = `${RECEIPT_FLAG}: ${issues.join("; ")}`;
  return kept ? `${kept}\n${line}` : line;
}

/** How long an invoice may sit in each stage before it counts as stuck. */
export const STUCK_RULES = {
  /** Same threshold as the approver reminder. */
  approvalBusinessDays: WORKFLOW.approvalReminderBusinessDays,
  /** Manual review / manual project assignment / processing / rejected-back-to-handling. */
  handlingBusinessDays: 2,
  /** Same threshold as the supplier reminder. */
  receiptDays: WORKFLOW.receiptReminderDays,
} as const;

export interface DashboardState {
  payBucket: string;
  stuckFlag: string | null;
}

const monthIndex = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();

export function payBucketOf(d: InvoiceDetails, today: Date): string {
  switch (d.statusCode) {
    case "paid_receipt_received":
      return receiptNeedsReview(d) ? PAY_BUCKET.paidMissingReceipt : PAY_BUCKET.closed;
    case "paid_receipt_review":
      return PAY_BUCKET.paidMissingReceipt;
    case "paid_awaiting_receipt":
      return PAY_BUCKET.paidMissingReceipt;
    case "duplicate":
    case "rejected":
      return PAY_BUCKET.notPayable;
  }
  const due = parseIsoDate(d.dueDate);
  if (!due) return PAY_BUCKET.noDueDate;
  if (due < today) return PAY_BUCKET.overdue;
  const diff = monthIndex(due) - monthIndex(today);
  if (diff === 0) return PAY_BUCKET.thisMonth;
  if (diff === 1) return PAY_BUCKET.nextMonth;
  return PAY_BUCKET.later;
}

export function stuckFlagOf(d: InvoiceDetails, today: Date): string | null {
  const since = parseIsoDate(d.stageEnteredAt);
  const flag = (stuck: boolean) => (stuck ? STUCK.stuck : STUCK.onTime);
  switch (d.statusCode) {
    case "pending_pm":
    case "pending_mgmt":
      return flag(!!since && businessDaysElapsed(since, today) >= STUCK_RULES.approvalBusinessDays);
    case "processing":
    case "manual_review":
    case "manual_project":
    case "rejected":
      return flag(!!since && businessDaysElapsed(since, today) >= STUCK_RULES.handlingBusinessDays);
    case "pending_payment": {
      const due = parseIsoDate(d.dueDate);
      return flag(!!due && due < today);
    }
    case "paid_receipt_review":
      return flag(!!since && businessDaysElapsed(since, today) >= STUCK_RULES.handlingBusinessDays);
    case "paid_receipt_received":
      // closed – unless the uploaded receipt failed the check and is waiting for accounts
      return receiptNeedsReview(d) ? flag(!!since && businessDaysElapsed(since, today) >= STUCK_RULES.handlingBusinessDays) : null;
    case "paid_awaiting_receipt": {
      const asked = parseIsoDate(d.receiptRequestedAt) ?? since;
      return flag(!!asked && daysBetween(asked, today) >= STUCK_RULES.receiptDays);
    }
    default:
      return null; // closed / duplicate / unknown – not part of the stuck count
  }
}

export function dashboardState(d: InvoiceDetails, today: Date): DashboardState {
  return { payBucket: payBucketOf(d, today), stuckFlag: stuckFlagOf(d, today) };
}

/** Column values to write, or null when monday already shows the right values. */
export function dashboardChanges(d: InvoiceDetails, today: Date): Record<string, unknown> | null {
  const s = dashboardState(d, today);
  const cv: Record<string, unknown> = {};
  if ((d.payBucket ?? null) !== s.payBucket) cv[INVOICE_COLS.payBucket] = { label: s.payBucket };
  if ((d.stuckFlag ?? null) !== s.stuckFlag) cv[INVOICE_COLS.stuckFlag] = s.stuckFlag ? { label: s.stuckFlag } : {};
  // keep the plain-text supplier name in step with the linked supplier (also after a manual re-link)
  if (d.supplierName && d.supplierNameText !== undefined && d.supplierNameText !== d.supplierName) cv[INVOICE_COLS.supplierName] = d.supplierName;
  return Object.keys(cv).length ? cv : null;
}

/** Refresh one invoice (after intake / a status change). Never throws – the dashboard must not break the flow. */
export async function syncDashboardItem(deps: WorkflowDeps, itemId: string): Promise<boolean> {
  try {
    const d = await deps.store.getInvoice(itemId);
    if (!d) return false;
    const cv = dashboardChanges(d, todayInIsrael(deps.now ?? new Date()));
    if (cv) await deps.store.update(itemId, cv);
    return !!cv;
  } catch (err) {
    console.error("dashboard sync failed", itemId, err);
    return false;
  }
}

/** Daily: recompute every invoice (deadlines pass and months roll over without any status change). */
export async function refreshDashboard(deps: WorkflowDeps) {
  const today = todayInIsrael(deps.now ?? new Date());
  const all = await deps.store.listAll();
  let updated = 0;
  const failed: string[] = [];
  for (const d of all) {
    const cv = dashboardChanges(d, today);
    if (!cv) continue;
    try {
      await deps.store.update(d.itemId, cv);
      updated++;
    } catch (err) {
      failed.push(`${d.name}: ${(err as Error).message}`);
    }
  }
  return { checked: all.length, updated, failed };
}
