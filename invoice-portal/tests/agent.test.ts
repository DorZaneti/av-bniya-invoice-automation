import { describe, expect, it } from "vitest";
import { INVOICE_OUTPUT_SCHEMA, type RawDocument } from "../src/lib/agent/schema";
import { normalizeDocument, parseAmount } from "../src/lib/agent/normalize";

/** Structured outputs rejects schemas with more than 16 union-typed parameters. Keep ours at 0. */
function countUnions(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const o = node as Record<string, unknown>;
  let n = Array.isArray(o.type) || "anyOf" in o || "oneOf" in o ? 1 : 0;
  for (const v of Object.values(o)) n += Array.isArray(v) ? v.reduce((a: number, x) => a + countUnions(x), 0) : countUnions(v);
  return n;
}

describe("output schema", () => {
  it("has no union / nullable types", () => {
    expect(countUnions(INVOICE_OUTPUT_SCHEMA)).toBe(0);
  });
});

describe("parseAmount", () => {
  it.each([
    ["12480.50", 12480.5], ["12,480.50", 12480.5], ["12,480.50 ₪", 12480.5], ["₪ 3,961.80", 3961.8],
    ["12.480,50", 12480.5], ["0", 0], ["-150", -150],
  ])("%s → %d", (s, n) => expect(parseAmount(s)).toBe(n));
  it.each(["", "  ", "abc", "12 480,5x"])("%s → null", (s) => expect(parseAmount(s)).toBeNull());
});

const rf = (value: string, status: "clear" | "uncertain" | "missing" = value ? "clear" : "missing") => ({ value, status, evidence: value });

function raw(over: Partial<RawDocument> = {}): RawDocument {
  return {
    doc_type: "tax_invoice", doc_type_evidence: "חשבונית מס",
    supplier_name: rf("ברזל"), supplier_tax_id: rf("513995027"), customer_name: rf("אב בנייה"), customer_tax_id: rf("515000123"),
    invoice_number: rf("7781"), invoice_date: rf("2026-11-05"),
    amount_before_vat: rf("14,520.00"), vat_amount: rf("2613.60"), total_amount: rf("17133.60"),
    currency: rf("ILS"), allocation_number: rf("204611902"), referenced_invoice_number: rf(""),
    project: { code: "P-102", raw_text: "יקנעם", source: "document", status: "clear" },
    line_items: [{ description: " ברזל ", unit: "טון", quantity: "3.2", unit_price: "3,900", line_total: "" }],
    is_copy: false, issues: ["", " הערה "], ...over,
  };
}

describe("normalizeDocument", () => {
  it("converts empty strings to null/missing and parses numbers", () => {
    const d = normalizeDocument(raw());
    expect(d.amount_before_vat.value).toBe(14520);
    expect(d.referenced_invoice_number).toEqual({ value: null, status: "missing", evidence: null });
    expect(d.line_items[0]).toEqual({ description: "ברזל", unit: "טון", quantity: 3.2, unit_price: 3900, line_total: null });
    expect(d.issues).toEqual(["הערה"]);
  });
  it("forces status=missing when the value is empty even if the model said clear", () => {
    const d = normalizeDocument(raw({ invoice_number: { value: "", status: "clear", evidence: "" } }));
    expect(d.invoice_number.status).toBe("missing");
  });
  it("printed but unparseable amount → uncertain, never guessed", () => {
    const d = normalizeDocument(raw({ total_amount: rf("17,1?3.60") }));
    expect(d.total_amount).toEqual({ value: null, status: "uncertain", evidence: "17,1?3.60" });
  });
  it("empty project code → null + missing", () => {
    const d = normalizeDocument(raw({ project: { code: "", raw_text: "", source: "none", status: "clear" } }));
    expect(d.project).toEqual({ code: null, raw_text: null, source: "none", status: "missing" });
  });
});
