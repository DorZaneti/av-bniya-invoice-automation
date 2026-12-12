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

/** Strong model: escalations, spot checks, and everything when AI_MODE=strong. */
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";
/** Fast, ~20x cheaper model that reads every invoice first (cascade). */
export const CLAUDE_MODEL_FAST = process.env.CLAUDE_MODEL_FAST ?? "claude-haiku-5-5";

const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : d);
export const AI = {
  /** cascade (default – live eval 2026-12-10: 45/45 statuses, 229/229 fields on fast-only docs, $0.009/file) | strong (Sonnet only) | fast (Haiku only – eval use) */
  mode: (["cascade", "strong", "fast"].includes(process.env.AI_MODE ?? "") ? process.env.AI_MODE : "cascade") as "cascade" | "strong" | "fast",
  /** Share of clean fast readings that the strong model re-reads anyway (spot check). */
  sampleRate: num(process.env.AI_SAMPLE_RATE, 0.1),
  /** Invoices from this total (₪) always go to the strong model; 0 = off. */
  highAmountIls: num(process.env.AI_HIGH_AMOUNT_ILS, 50_000),
};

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
  /** the supplier uploaded something, but the AI check of it failed (wrong document / amount / check error) */
  paid_receipt_review: "שולם – קבלה לבדיקה",
} as const;
export type StatusCode = keyof typeof STATUS_LABELS;
