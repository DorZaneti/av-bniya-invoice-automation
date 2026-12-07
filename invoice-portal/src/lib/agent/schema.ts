/**
 * Output contract of the extraction agent.
 *
 * Two layers:
 *  - RAW (what Claude returns): sent as `output_config.format`. Structured outputs limits nullable/union
 *    parameters (max 16), so the raw schema has NO unions: every value is a string, "" = not printed.
 *  - Normalized (ExtractedDocument below): typed numbers and nulls, produced by normalize.ts.
 *    All downstream code (validation, monday mapping) works only with the normalized shape.
 */

export type FieldStatus = "clear" | "uncertain" | "missing";
export interface Field<T> {
  value: T | null;
  status: FieldStatus;
  /** Verbatim text from the document (or email) the value was read from. */
  evidence: string | null;
}

export type DocType =
  | "tax_invoice" // חשבונית מס
  | "transaction_invoice" // חשבונית עסקה / דרישת תשלום / "חשבונית" בלבד
  | "tax_invoice_receipt" // חשבונית מס קבלה
  | "receipt" // קבלה בלבד
  | "other"
  | "unreadable";

export interface LineItem {
  description: string;
  unit: string | null;
  quantity: number | null;
  unit_price: number | null;
  line_total: number | null;
}

export interface ExtractedDocument {
  doc_type: DocType;
  doc_type_evidence: string | null;
  supplier_name: Field<string>;
  supplier_tax_id: Field<string>;
  customer_name: Field<string>;
  customer_tax_id: Field<string>;
  invoice_number: Field<string>;
  invoice_date: Field<string>; // YYYY-MM-DD
  amount_before_vat: Field<number>;
  vat_amount: Field<number>;
  total_amount: Field<number>;
  currency: Field<string>;
  allocation_number: Field<string>;
  referenced_invoice_number: Field<string>;
  project: {
    code: string | null;
    raw_text: string | null;
    source: "document" | "email" | "none";
    status: FieldStatus;
  };
  line_items: LineItem[];
  is_copy: boolean;
  issues: string[];
}

export interface ExtractionResult {
  documents: ExtractedDocument[];
}

// ---------- RAW JSON Schema sent to Claude (no unions, every property required, no extras) ----------

const STATUS = { type: "string", enum: ["clear", "uncertain", "missing"] } as const;

const field = (description: string) => ({
  type: "object",
  description,
  additionalProperties: false,
  required: ["value", "status", "evidence"],
  properties: {
    value: { type: "string", description: 'The value as text. "" when not printed.' },
    status: STATUS,
    evidence: { type: "string", description: 'Verbatim snippet (max ~80 chars) where the value appears. "" when missing.' },
  },
});

const amount = (description: string) =>
  field(`${description} Plain number with a dot for decimals, no ₪ and no thousands separators (e.g. "12480.50").`);

export const INVOICE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["documents"],
  properties: {
    documents: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "doc_type", "doc_type_evidence", "supplier_name", "supplier_tax_id", "customer_name", "customer_tax_id",
          "invoice_number", "invoice_date", "amount_before_vat", "vat_amount", "total_amount", "currency",
          "allocation_number", "referenced_invoice_number", "project", "line_items", "is_copy", "issues",
        ],
        properties: {
          doc_type: {
            type: "string",
            enum: ["tax_invoice", "transaction_invoice", "tax_invoice_receipt", "receipt", "other", "unreadable"],
          },
          doc_type_evidence: { type: "string", description: "The document title as printed, e.g. 'חשבונית מס'." },
          supplier_name: field("Issuer (the supplier) name."),
          supplier_tax_id: field("Issuer ח.פ./ע.מ. Digits only, keep leading zeros."),
          customer_name: field("The billed party ('לכבוד')."),
          customer_tax_id: field("The billed party ח.פ. Digits only."),
          invoice_number: field("Document number as printed (no 'מס'' prefix)."),
          invoice_date: field("Issue date, ISO YYYY-MM-DD. Israeli documents are DD/MM/YYYY."),
          amount_before_vat: amount('סה"כ לפני מע"מ, as printed.'),
          vat_amount: amount("Printed VAT amount. Never compute it."),
          total_amount: amount("Grand total including VAT, as printed."),
          currency: field("ISO code, e.g. ILS."),
          allocation_number: field("מספר הקצאה (Israel Invoices). Digits only."),
          referenced_invoice_number: field("Only for receipts / tax-invoice-receipts: the original invoice number they settle."),
          project: {
            type: "object",
            additionalProperties: false,
            required: ["code", "raw_text", "source", "status"],
            properties: {
              code: { type: "string", description: 'A code from the provided project list, or "".' },
              raw_text: { type: "string", description: 'The project/site text exactly as written, or "".' },
              source: { type: "string", enum: ["document", "email", "none"] },
              status: STATUS,
            },
          },
          line_items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["description", "unit", "quantity", "unit_price", "line_total"],
              properties: {
                description: { type: "string" },
                unit: { type: "string", description: '"" if not printed' },
                quantity: { type: "string", description: 'Plain number, "" if not printed' },
                unit_price: { type: "string", description: 'Plain number, "" if not printed' },
                line_total: { type: "string", description: 'Plain number, "" if not printed' },
              },
            },
          },
          is_copy: { type: "boolean", description: "True if marked העתק / נאמן למקור / duplicate copy." },
          issues: {
            type: "array",
            items: { type: "string" },
            description: "Short Hebrew notes on anything missing, unclear, inconsistent or suspicious.",
          },
        },
      },
    },
  },
} as const;

// Raw types (mirror of the schema above)
export interface RawField { value: string; status: FieldStatus; evidence: string }
export interface RawDocument {
  doc_type: DocType;
  doc_type_evidence: string;
  supplier_name: RawField; supplier_tax_id: RawField; customer_name: RawField; customer_tax_id: RawField;
  invoice_number: RawField; invoice_date: RawField; amount_before_vat: RawField; vat_amount: RawField;
  total_amount: RawField; currency: RawField; allocation_number: RawField; referenced_invoice_number: RawField;
  project: { code: string; raw_text: string; source: "document" | "email" | "none"; status: FieldStatus };
  line_items: { description: string; unit: string; quantity: string; unit_price: string; line_total: string }[];
  is_copy: boolean;
  issues: string[];
}
export interface RawExtraction { documents: RawDocument[] }
