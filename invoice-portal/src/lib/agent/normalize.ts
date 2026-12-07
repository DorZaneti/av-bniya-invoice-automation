import type { ExtractedDocument, ExtractionResult, Field, RawDocument, RawExtraction, RawField } from "./schema";

/** "12,480.00 ₪" → 12480. Returns null for empty or unparseable text. */
export function parseAmount(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  let t = text.replace(/[₪\s‎‏]|ש"ח|ILS|NIS/gi, "");
  if (t === "") return null;
  // "12.480,50" (European) → "12480.50"; "12,480.50" → "12480.50"
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

const clean = (s: string | null | undefined) => {
  const v = (s ?? "").trim();
  return v === "" ? null : v;
};

function strField(f: RawField): Field<string> {
  const value = clean(f.value);
  return { value, status: value === null ? "missing" : f.status, evidence: clean(f.evidence) };
}

function numField(f: RawField): Field<number> {
  const raw = clean(f.value);
  if (raw === null) return { value: null, status: "missing", evidence: clean(f.evidence) };
  const n = parseAmount(raw);
  // Printed but not a number → keep it visible as uncertain, never guess.
  if (n === null) return { value: null, status: "uncertain", evidence: clean(f.evidence) ?? raw };
  return { value: n, status: f.status, evidence: clean(f.evidence) };
}

export function normalizeDocument(d: RawDocument): ExtractedDocument {
  const code = clean(d.project.code);
  return {
    doc_type: d.doc_type,
    doc_type_evidence: clean(d.doc_type_evidence),
    supplier_name: strField(d.supplier_name),
    supplier_tax_id: strField(d.supplier_tax_id),
    customer_name: strField(d.customer_name),
    customer_tax_id: strField(d.customer_tax_id),
    invoice_number: strField(d.invoice_number),
    invoice_date: strField(d.invoice_date),
    amount_before_vat: numField(d.amount_before_vat),
    vat_amount: numField(d.vat_amount),
    total_amount: numField(d.total_amount),
    currency: strField(d.currency),
    allocation_number: strField(d.allocation_number),
    referenced_invoice_number: strField(d.referenced_invoice_number),
    project: {
      code,
      raw_text: clean(d.project.raw_text),
      source: d.project.source,
      status: code === null && d.project.status === "clear" ? "missing" : d.project.status,
    },
    line_items: d.line_items.map((l) => ({
      description: l.description.trim(),
      unit: clean(l.unit),
      quantity: parseAmount(l.quantity),
      unit_price: parseAmount(l.unit_price),
      line_total: parseAmount(l.line_total),
    })),
    is_copy: d.is_copy,
    issues: d.issues.map((i) => i.trim()).filter(Boolean),
  };
}

export function normalizeExtraction(raw: RawExtraction): ExtractionResult {
  return { documents: raw.documents.map(normalizeDocument) };
}
