import type { StatusCode } from "../config";

export interface LineItemView {
  description: string;
  unit: string | null;
  quantity: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
}

/** Everything the approval / upload pages and the workflow need to know about one invoice. */
export interface InvoiceDetails {
  itemId: string;
  name: string;
  statusLabel: string;
  statusCode: StatusCode | null;
  supplierName: string | null;
  supplierEmail: string | null;
  projectName: string | null;
  pmEmail: string | null;
  pmUserId: number | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  beforeVat: number | null;
  vat: number | null;
  total: number | null;
  dueDate: string | null;
  allocationNumber: string | null;
  notes: string | null;
  lineItems: LineItemView[];
  invoiceAssetId: string | null;
  receiptAssetId: string | null;
  paymentDate: string | null;
  paymentReference: string | null;
  approvalReminders: number;
  supplierReminders: number;
  stageEnteredAt: string | null;
  receiptRequestedAt: string | null;
  uploadTokenExpires: string | null;
  hasUploadToken: boolean;
  /** Current dashboard columns (computed by code, see dashboard.ts). */
  payBucket?: string | null;
  stuckFlag?: string | null;
  /** the plain-text "שם ספק" column, kept equal to the linked supplier's name */
  supplierNameText?: string | null;
  /** Approval timestamps as monday shows them ("2026-12-09 10:03"). */
  pmDecisionAt?: string | null;
  mgmtDecisionAt?: string | null;
}

export type LogLevel = "מידע" | "אזהרה" | "שגיאה";
export type LogType = "מייל ללא קובץ" | "חילוץ AI נכשל" | "כשל API" | "כפילות" | "תזכורת נשלחה" | "קישור לא תקין" | "אחר";

export interface LogEntry {
  title: string;
  level: LogLevel;
  type: LogType;
  details?: string;
  relatedItemId?: string;
  sender?: string;
}

/** monday access used by the approval / payment / upload workflow. Injected → unit-testable. */
export interface WorkflowStore {
  getInvoice(itemId: string): Promise<InvoiceDetails | null>;
  findByTokenHash(kind: "approval" | "upload", hash: string): Promise<InvoiceDetails | null>;
  listOpen(): Promise<InvoiceDetails[]>;
  listAll(): Promise<InvoiceDetails[]>;
  update(itemId: string, columnValues: Record<string, unknown>): Promise<void>;
  addUpdate(itemId: string, body: string): Promise<void>;
  uploadFile(itemId: string, columnId: string, fileName: string, data: Buffer, mimeType: string): Promise<void>;
  assetUrl(assetId: string): Promise<string | null>;
  log(entry: LogEntry): Promise<void>;
}

export interface OutgoingEmail {
  type: "approval_request" | "approval_reminder" | "rejected" | "approved_for_payment" | "payment_notice" | "receipt_reminder" | "receipt_received";
  to: string;
  subject: string;
  html: string;
  itemId: string;
  itemName: string;
}

export interface Notifier {
  send(email: OutgoingEmail): Promise<{ sent: boolean; error?: string }>;
}
