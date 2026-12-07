/**
 * Output contract of the extraction agent.
 * Claude is forced to call the `record_invoices` tool, so its answer always matches this schema
 * (strict mode = the API validates the input against the schema).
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

// ---------- JSON Schema for the tool (strict mode: every property required, no extras) ----------

const field = (valueType: "string" | "number", description: string) => ({
  type: "object",
  description,
  additionalProperties: false,
  required: ["value", "status", "evidence"],
  properties: {
    value: { type: [valueType, "null"] },
    status: { type: "string", enum: ["clear", "uncertain", "missing"] },
    evidence: { type: ["string", "null"], description: "Verbatim snippet (max ~80 chars) where the value appears. null if missing." },
  },
});

const nullable = (t: "string" | "number") => ({ type: [t, "null"] });

export const RECORD_INVOICES_TOOL = {
  name: "record_invoices",
  description:
    "Record every financial document found in the attached file. Call exactly once. " +
    "If the file holds several invoices, return one entry per invoice.",
  strict: true,
  input_schema: {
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
            doc_type_evidence: { type: ["string", "null"], description: "The document title as printed, e.g. 'חשבונית מס'." },
            supplier_name: field("string", "Issuer (the supplier) name."),
            supplier_tax_id: field("string", "Issuer ח.פ./ע.מ. Digits only, keep leading zeros."),
            customer_name: field("string", "The billed party ('לכבוד')."),
            customer_tax_id: field("string", "The billed party ח.פ. Digits only."),
            invoice_number: field("string", "Document number as printed (no 'מס'' prefix)."),
            invoice_date: field("string", "Issue date, ISO YYYY-MM-DD. Israeli documents are DD/MM/YYYY."),
            amount_before_vat: field("number", "סה\"כ לפני מע\"מ, as printed."),
            vat_amount: field("number", "Printed VAT amount. Never compute it."),
            total_amount: field("number", "Grand total including VAT, as printed."),
            currency: field("string", "ISO code, e.g. ILS."),
            allocation_number: field("string", "מספר הקצאה (Israel Invoices). Digits only."),
            referenced_invoice_number: field("string", "Only for receipts / tax-invoice-receipts: the original invoice number they settle."),
            project: {
              type: "object",
              additionalProperties: false,
              required: ["code", "raw_text", "source", "status"],
              properties: {
                code: { type: ["string", "null"], description: "A code from the provided project list, or null." },
                raw_text: { type: ["string", "null"], description: "The project/site text exactly as written." },
                source: { type: "string", enum: ["document", "email", "none"] },
                status: { type: "string", enum: ["clear", "uncertain", "missing"] },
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
                  unit: nullable("string"),
                  quantity: nullable("number"),
                  unit_price: nullable("number"),
                  line_total: nullable("number"),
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
  },
} as const;
