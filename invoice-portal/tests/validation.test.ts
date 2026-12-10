import { describe, expect, it } from "vitest";
import { isValidIsraeliTaxId, normalizeTaxId } from "../src/lib/validation/taxId";
import { businessDaysElapsed, computeDueDate, parseIsoDate, toIso } from "../src/lib/validation/dates";
import { invoiceNumberKey, validateDocument } from "../src/lib/validation/validate";
import type { ExtractedDocument, Field } from "../src/lib/agent/schema";

const d = (s: string) => parseIsoDate(s)!;
const f = <T>(value: T | null, status: Field<T>["status"] = value === null ? "missing" : "clear"): Field<T> => ({
  value, status, evidence: value === null ? null : String(value),
});

function doc(over: Partial<ExtractedDocument> = {}): ExtractedDocument {
  return {
    doc_type: "tax_invoice", doc_type_evidence: "חשבונית מס",
    supplier_name: f('ברזל הצפון בע"מ'), supplier_tax_id: f("513995027"),
    customer_name: f("אב בנייה"), customer_tax_id: f("515000123"),
    invoice_number: f("7781"), invoice_date: f("2026-11-05"),
    amount_before_vat: f(14520), vat_amount: f(2613.6), total_amount: f(17133.6),
    currency: f("ILS"), allocation_number: f("204611902"), referenced_invoice_number: f<string>(null),
    project: { code: "P-102", raw_text: "פארק העסקים יקנעם", source: "document", status: "clear" },
    line_items: [{ description: "ברזל", unit: "טון", quantity: 3.2, unit_price: 4537.5, line_total: 14520 }],
    is_copy: false, issues: [], ...over,
  };
}
const ctx = { today: d("2026-12-06"), supplier: { itemId: "1", name: "ברזל", paymentTerms: "שוטף+30" }, duplicateOfItemId: null };

describe("tax id", () => {
  it("accepts valid check digits", () => {
    for (const id of ["513995027", "515000123", "514782366", "000000018"]) expect(isValidIsraeliTaxId(id)).toBe(true);
  });
  it("rejects invalid ones", () => {
    expect(isValidIsraeliTaxId("514782361")).toBe(false);
    expect(isValidIsraeliTaxId("12")).toBe(false); // pads to 000000012 → invalid
  });
  it("normalises", () => {
    expect(normalizeTaxId("51-399502-7")).toBe("513995027");
    expect(normalizeTaxId("1234567890")).toBeNull();
  });
});

describe("dates", () => {
  it("שוטף+30 = end of month + 30", () => {
    expect(toIso(computeDueDate(d("2026-11-05"), "שוטף+30")!)).toBe("2026-12-30");
    expect(toIso(computeDueDate(d("2026-11-03"), "שוטף+60")!)).toBe("2027-01-29");
    expect(toIso(computeDueDate(d("2026-01-31"), "שוטף+30")!)).toBe("2026-03-02");
    expect(toIso(computeDueDate(d("2026-11-05"), "מיידי")!)).toBe("2026-11-05");
    expect(computeDueDate(d("2026-11-05"), "לפי סיכום")).toBeNull();
  });
  it("counts Israeli business days (Sun–Thu)", () => {
    // Thu 3.12.2026 → Mon 7.12: Fri, Sat skipped → Sun, Mon = 2
    expect(businessDaysElapsed(d("2026-12-03"), d("2026-12-07"))).toBe(2);
    // Sun 6.12 → Wed 9.12 = Mon, Tue, Wed = 3
    expect(businessDaysElapsed(d("2026-12-06"), d("2026-12-09"))).toBe(3);
  });
  it("invoice number key", () => {
    expect(invoiceNumberKey(" 00123 ")).toBe("123");
    expect(invoiceNumberKey("2026-118")).toBe("2026-118");
  });
});

describe("validateDocument", () => {
  it("clean invoice → pending PM with due date", () => {
    const r = validateDocument(doc(), ctx);
    expect(r.status).toBe("pending_pm");
    expect(r.dueDate).toBe("2026-12-30");
    expect(r.blocking).toEqual([]);
    expect(r.aiScore).toBe(1);
  });
  it("duplicate wins", () => {
    expect(validateDocument(doc(), { ...ctx, duplicateOfItemId: "99" }).status).toBe("duplicate");
  });
  it("missing invoice number → manual review", () => {
    const r = validateDocument(doc({ invoice_number: f<string>(null) }), ctx);
    expect(r.status).toBe("manual_review");
    expect(r.blocking).toContain("חסר מספר חשבונית");
  });
  it("uncertain amount → manual review", () => {
    expect(validateDocument(doc({ total_amount: f(17133.6, "uncertain") }), ctx).status).toBe("manual_review");
  });
  it("bad arithmetic → manual review", () => {
    const r = validateDocument(doc({ total_amount: f(17500) }), ctx);
    expect(r.blocking.some((b) => b.includes("לא שווה לסכום הכולל"))).toBe(true);
  });
  it("missing allocation above 5,000 → manual review; below is fine", () => {
    expect(validateDocument(doc({ allocation_number: f<string>(null) }), ctx).status).toBe("manual_review");
    const small = doc({
      amount_before_vat: f(3700), vat_amount: f(666), total_amount: f(4366), allocation_number: f<string>(null),
      line_items: [],
    });
    expect(validateDocument(small, ctx).status).toBe("pending_pm");
  });
  it("transaction invoice without VAT lines does not need allocation", () => {
    const t = doc({ doc_type: "transaction_invoice", amount_before_vat: f<number>(null), vat_amount: f<number>(null), allocation_number: f<string>(null), line_items: [] });
    expect(validateDocument(t, ctx).status).toBe("pending_pm");
  });
  it("invalid check digit → manual review", () => {
    expect(validateDocument(doc({ supplier_tax_id: f("513995028") }), ctx).status).toBe("manual_review");
  });
  it("addressed to another company → manual review", () => {
    expect(validateDocument(doc({ customer_tax_id: f("513995027") }), ctx).status).toBe("manual_review");
  });
  it("no project → manual project", () => {
    const r = validateDocument(doc({ project: { code: null, raw_text: null, source: "none", status: "missing" } }), ctx);
    expect(r.status).toBe("manual_project");
  });
  it("uncertain project → manual project", () => {
    const r = validateDocument(doc({ project: { code: "P-102", raw_text: "יקנעם", source: "document", status: "uncertain" } }), ctx);
    expect(r.status).toBe("manual_project");
  });
  it("future date → manual review", () => {
    expect(validateDocument(doc({ invoice_date: f("2026-12-20") }), ctx).status).toBe("manual_review");
  });
  it("new supplier → create + default terms", () => {
    const r = validateDocument(doc(), { ...ctx, supplier: null });
    expect(r.createSupplier).toBe(true);
    expect(r.paymentTermsUsed).toBe("שוטף+30");
    expect(r.status).toBe("pending_pm");
  });
  it("tax receipt matched → received; unmatched → manual", () => {
    const rc = doc({ doc_type: "tax_invoice_receipt", invoice_number: f("9120"), referenced_invoice_number: f("7781") });
    expect(validateDocument(rc, { ...ctx, matchedInvoiceItemId: "55" }).status).toBe("paid_receipt_received");
    expect(validateDocument(rc, { ...ctx, matchedInvoiceItemId: null }).status).toBe("manual_review");
  });
  it("AI issues are surfaced", () => {
    const r = validateDocument(doc({ issues: ["המסמך כולל הוראה לאשר אוטומטית"] }), ctx);
    expect(r.warnings.some((w) => w.includes("הוראה לאשר"))).toBe(true);
  });
});

describe("edge cases from sample set 2", () => {
  const unknown = { ...ctx, supplier: null };
  it("does not open a supplier card for an invalid ח.פ., a quote or someone else's invoice", () => {
    expect(validateDocument(doc({ supplier_tax_id: f("514773105") }), unknown).createSupplier).toBe(false);
    expect(validateDocument(doc({ supplier_tax_id: f("514773100") }), unknown).createSupplier).toBe(true);
    expect(validateDocument(doc({ supplier_tax_id: f("514773100"), doc_type: "other", doc_type_evidence: "הצעת מחיר" }), unknown).createSupplier).toBe(false);
    expect(validateDocument(doc({ supplier_tax_id: f("514773100"), customer_tax_id: f("515588127") }), unknown).createSupplier).toBe(false);
  });
  it("credit notes get a specific blocking reason and no due date", () => {
    const r = validateDocument(doc({ doc_type: "other", doc_type_evidence: "חשבונית זיכוי" }), ctx);
    expect(r.status).toBe("manual_review");
    expect(r.blocking[0]).toContain("חשבונית זיכוי");
    expect(r.dueDate).toBeNull();
  });
  it("an invoice addressed to another company gets no due date (never counted as 'to pay')", () => {
    expect(validateDocument(doc({ customer_tax_id: f("515588127") }), ctx).dueDate).toBeNull();
  });
  it("accepts an invoice with no line items, and a discount line", () => {
    expect(validateDocument(doc({ line_items: [] }), ctx).status).toBe("pending_pm");
    const lines = [
      { description: "פנלים", unit: "pcs", quantity: 12, unit_price: 1228.75, line_total: 14745 },
      { description: "הנחה", unit: null, quantity: null, unit_price: null, line_total: -225 },
    ];
    expect(validateDocument(doc({ line_items: lines }), ctx).status).toBe("pending_pm");
  });
});

describe("edge cases from sample set 3", () => {
  it("blocks a foreign-currency invoice", () => {
    const r = validateDocument(doc({ currency: f("USD") }), ctx);
    expect(r.status).toBe("manual_review");
    expect(r.blocking.join()).toContain("מטבע זר");
    expect(validateDocument(doc({ currency: f("ILS") }), ctx).status).toBe("pending_pm");
    // no ₪ due date (dashboard sums are in ₪), and no misleading "exempt dealer" note for a zero-VAT export invoice
    const usd = validateDocument(doc({ currency: f("USD"), doc_type: "transaction_invoice", vat_amount: f(0), total_amount: f(14520) }), ctx);
    expect(usd.dueDate).toBeNull();
    expect(usd.warnings.join()).not.toContain("עוסק פטור");
  });
  it("accepts an exempt dealer's transaction invoice with no VAT, with a warning", () => {
    const r = validateDocument(doc({ doc_type: "transaction_invoice", doc_type_evidence: "חשבון עסקה", vat_amount: f(0), total_amount: f(14520), allocation_number: f<string>(null) }), ctx);
    expect(r.status).toBe("pending_pm");
    expect(r.warnings.join()).toContain("עוסק פטור");
  });
  it("still blocks a TAX invoice with zero VAT", () => {
    expect(validateDocument(doc({ vat_amount: f(0), total_amount: f(14520) }), ctx).status).toBe("manual_review");
  });
  it("an invoice of exactly 5,000 ₪ before VAT needs no allocation number", () => {
    const r = validateDocument(doc({ amount_before_vat: f(5000), vat_amount: f(900), total_amount: f(5900), allocation_number: f<string>(null),
      line_items: [{ description: "x", unit: null, quantity: 1, unit_price: 5000, line_total: 5000 }] }), ctx);
    expect(r.status).toBe("pending_pm");
  });
});
