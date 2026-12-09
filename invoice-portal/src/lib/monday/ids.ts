/** monday board & column IDs (mirror of /config/monday_ids.json). */
export const BOARDS = {
  suppliers: process.env.MONDAY_SUPPLIERS_BOARD ?? "5109459886",
  projects: process.env.MONDAY_PROJECTS_BOARD ?? "5109459888",
  invoices: process.env.MONDAY_INVOICES_BOARD ?? "5109459890",
  log: process.env.MONDAY_LOG_BOARD ?? "5109459891",
} as const;

export const INVOICES_GROUP = "topics";

export const SUPPLIER_COLS = {
  taxId: "tax_id",
  email: "supplier_email",
  contact: "contact_name",
  terms: "color_mm9sqjyc",
  status: "color_mm9sq698",
} as const;

export const PROJECT_COLS = { code: "project_code", manager: "project_manager", site: "site_address" } as const;

export const INVOICE_COLS = {
  status: "color_mm9snegz",
  docType: "color_mm9sj9ad",
  pmApproval: "color_mm9sbzg9",
  mgmtApproval: "color_mm9ser4",
  supplier: "supplier",
  project: "project",
  invoiceFile: "invoice_file",
  invoiceNumber: "invoice_number",
  invoiceDate: "invoice_date",
  beforeVat: "amount_before_vat",
  vat: "vat_amount",
  total: "total_amount",
  allocation: "allocation_number",
  dueDate: "due_date",
  aiConfidence: "ai_confidence",
  notes: "review_notes",
  extractedSupplier: "extracted_supplier",
  extractedTaxId: "extracted_tax_id",
  extractedProject: "extracted_project",
  taxReceiptFile: "tax_receipt_file",
  stageEnteredAt: "stage_entered_at",
  sourceMessageId: "source_message_id",
  sourceSender: "source_sender",
  receivedAt: "received_at",
  duplicateOf: "duplicate_of",
  dedupeKey: "dedupe_key",
  sourceRef: "source_ref",
  payBucket: "pay_bucket",
  stuckFlag: "stuck_flag",
} as const;

export const LINE_COLS = { qty: "qty", unit: "unit", unitPrice: "unit_price", lineTotal: "line_total" } as const;

export const DOC_TYPE_LABELS: Record<string, string> = {
  tax_invoice: "חשבונית מס",
  transaction_invoice: "חשבונית עסקה",
  tax_invoice_receipt: "חשבונית מס קבלה",
  receipt: "חשבונית מס קבלה",
  other: "לא מזוהה",
  unreadable: "לא מזוהה",
};

export const SUPPLIER_STATUS = { active: "פעיל", new: "ספק חדש – להשלמת פרטים" } as const;
