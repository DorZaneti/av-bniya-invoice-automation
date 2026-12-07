/** Business constants for אב בנייה. Change here, not inside the logic. */
export const COMPANY = {
  name: 'אב בנייה וניהול פרויקטים בע"מ',
  taxId: "515000123",
} as const;

export const VAT_RATE = 0.18;
/** Israel Invoices model: allocation number required above this amount before VAT (from 1.6.2026). */
export const ALLOCATION_THRESHOLD = 5000;
/** Rounding tolerance for arithmetic checks, in ₪. */
export const MONEY_TOLERANCE = 1;
/** Invoices older than this are flagged. */
export const MAX_INVOICE_AGE_DAYS = 180;
/** Terms used when a supplier is new and has no payment terms yet. */
export const DEFAULT_PAYMENT_TERMS = "שוטף+30";

export const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";

/** Internal status codes → the exact monday status labels. */
export const STATUS_LABELS = {
  processing: "התקבלה – בעיבוד",
  manual_review: "לבדיקה ידנית",
  duplicate: "כפולה",
  manual_project: "לשיוך פרויקט ידני",
  pending_pm: "ממתין לאישור מנהל פרויקט",
  pending_mgmt: "ממתין לאישור הנהלה",
  rejected: "נדחה – חזר לטיפול",
  pending_payment: "ממתין לתשלום",
  paid_awaiting_receipt: "שולם – ממתין לחשבונית מס קבלה",
  paid_receipt_received: "שולם – התקבלה חשבונית מס קבלה",
} as const;
export type StatusCode = keyof typeof STATUS_LABELS;
