import { describe, expect, it } from "vitest";
import { processAttachment, type IntakeRequest } from "../src/lib/intake/process";
import type { IntakeRepo, InvoiceRef, NewLineItem, SupplierRow } from "../src/lib/monday/repo";
import { normalizeSupplierName } from "../src/lib/monday/repo";
import type { ExtractedDocument, Field } from "../src/lib/agent/schema";
import { parseIsoDate } from "../src/lib/validation/dates";
import { INVOICE_COLS } from "../src/lib/monday/ids";
import { extractEmail, toIsoOrUndefined } from "../src/lib/intake/normalizeEmail";

const f = <T>(value: T | null): Field<T> => ({ value, status: value === null ? "missing" : "clear", evidence: value === null ? null : String(value) });

function doc(over: Partial<ExtractedDocument> = {}): ExtractedDocument {
  return {
    doc_type: "tax_invoice", doc_type_evidence: "חשבונית מס",
    supplier_name: f('ברזל הצפון בע"מ'), supplier_tax_id: f("513995027"), customer_name: f("אב בנייה"), customer_tax_id: f("515000123"),
    invoice_number: f("7781"), invoice_date: f("2026-11-05"),
    amount_before_vat: f(14520), vat_amount: f(2613.6), total_amount: f(17133.6), currency: f("ILS"),
    allocation_number: f("204611902"), referenced_invoice_number: f<string>(null),
    project: { code: "P-102", raw_text: "יקנעם", source: "document", status: "clear" },
    line_items: [
      { description: "ברזל", unit: "טון", quantity: 3.2, unit_price: 3900, line_total: 12480 },
      { description: "חיתוך", unit: "טון", quantity: 3.2, unit_price: 450, line_total: 1440 },
      { description: "הובלה", unit: "יח'", quantity: 1, unit_price: 600, line_total: 600 },
    ],
    is_copy: false, issues: [], ...over,
  };
}

/** In-memory monday. */
class FakeRepo implements IntakeRepo {
  suppliers: SupplierRow[] = [{ itemId: "11", name: 'ברזל הצפון בע"מ', taxId: "513995027", paymentTerms: "שוטף+30" }];
  invoices: { id: string; name: string; cv: Record<string, unknown> }[] = [];
  lines: Record<string, NewLineItem[]> = {};
  updates: { id: string; body: string }[] = [];
  extractCalls = 0;
  files: { id: string; column: string; name: string }[] = [];
  failUploads = 0;
  async attachFile(id: string, column: string, name: string) {
    if (this.failUploads > 0) { this.failUploads--; throw new Error("boom"); }
    this.files.push({ id, column, name });
    const inv = this.invoices.find((i) => i.id === id); if (inv) inv.cv.__file = name;
  }
  async listProjects() { return [{ itemId: "22", code: "P-102", name: "פארק העסקים יקנעם" }]; }
  async findSupplierByTaxId(t: string) { return this.suppliers.find((s) => s.taxId === t) ?? null; }
  async findSupplierByName(n: string) { return this.suppliers.find((s) => normalizeSupplierName(s.name) === normalizeSupplierName(n)) ?? null; }
  async createSupplier(name: string, taxId: string) { const s = { itemId: String(100 + this.suppliers.length), name, taxId, paymentTerms: null }; this.suppliers.push(s); return s; }
  async findInvoiceBy(column: string, value: string): Promise<InvoiceRef | null> {
    const i = this.invoices.find((x) => x.cv[column] === value);
    return i ? { itemId: i.id, name: i.name, status: (i.cv[INVOICE_COLS.status] as { label: string }).label, hasFile: !!i.cv.__file } : null;
  }
  async createInvoice(name: string, cv: Record<string, unknown>) { const id = String(1000 + this.invoices.length); this.invoices.push({ id, name, cv }); return id; }
  async createLineItems(p: string, l: NewLineItem[]) { this.lines[p] = l; return l.length; }
  async updateInvoice(id: string, cv: Record<string, unknown>) { Object.assign(this.invoices.find((i) => i.id === id)!.cv, cv); }
  async addUpdate(id: string, body: string) { this.updates.push({ id, body }); }
}

const req = (over: Partial<IntakeRequest> = {}): IntakeRequest => ({
  messageId: "m1@mail", from: "office@barzel.example", subject: "חשבונית", attachmentIndex: 0,
  fileName: "a.pdf", mediaType: "application/pdf", fileBase64: "AAAA", receivedAt: "2026-12-07T10:00:00Z", ...over,
});

function deps(repo: FakeRepo, docs: ExtractedDocument[]) {
  return {
    repo, today: parseIsoDate("2026-12-07")!,
    extract: async () => { repo.extractCalls++; return { result: { documents: docs } }; },
  };
}

describe("processAttachment – files", () => {
  it("uploads the attachment to invoice_file of the new item", async () => {
    const repo = new FakeRepo();
    const r = await processAttachment(req(), deps(repo, [doc()]));
    expect(r.documents[0].fileUploaded).toBe(true);
    expect(repo.files).toEqual([{ id: "1000", column: "invoice_file", name: "a.pdf" }]);
  });
  it("a failed upload keeps the item, reports it, and the retry of the same email heals it", async () => {
    const repo = new FakeRepo();
    repo.failUploads = 1;
    const r1 = await processAttachment(req(), deps(repo, [doc()]));
    expect(r1.documents[0]).toMatchObject({ action: "created", fileUploaded: false });
    expect(repo.updates[0].body).toContain("העלאת הקובץ");
    const r2 = await processAttachment(req(), deps(repo, [doc()]));
    expect(r2.documents[0]).toMatchObject({ action: "skipped_already_processed", fileUploaded: true, statusCode: "pending_pm" });
    expect(repo.files).toHaveLength(1);
    expect(repo.extractCalls).toBe(1);
  });
  it("a tax receipt is stored in tax_receipt_file of the original invoice", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()]));
    const receipt = doc({ doc_type: "tax_invoice_receipt", invoice_number: f("9120"), referenced_invoice_number: f("7781"), invoice_date: f("2026-12-06") });
    await processAttachment(req({ messageId: "m9@mail", fileName: "r.pdf" }), deps(repo, [receipt]));
    expect(repo.files.at(-1)).toEqual({ id: "1000", column: "tax_receipt_file", name: "r.pdf" });
  });
});

describe("processAttachment", () => {
  it("creates an invoice with supplier, project, due date, line items", async () => {
    const repo = new FakeRepo();
    const r = await processAttachment(req(), deps(repo, [doc()]));
    expect(r.documents[0]).toMatchObject({ action: "created", statusCode: "pending_pm", needsPmApproval: true, fileColumn: "invoice_file" });
    const cv = repo.invoices[0].cv;
    expect(cv[INVOICE_COLS.supplier]).toEqual({ item_ids: [11] });
    expect(cv[INVOICE_COLS.project]).toEqual({ item_ids: [22] });
    expect(cv[INVOICE_COLS.dueDate]).toEqual({ date: "2026-12-30" });
    expect(cv[INVOICE_COLS.dedupeKey]).toBe("513995027|7781");
    expect(cv[INVOICE_COLS.sourceRef]).toBe("m1@mail#0#0");
    expect(repo.lines[r.documents[0].itemId]).toHaveLength(3);
    expect(repo.invoices[0].name).toBe('ברזל הצפון בע"מ – 7781');
  });

  it("is idempotent: the same attachment twice does not call Claude again", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()]));
    const r2 = await processAttachment(req(), deps(repo, [doc()]));
    expect(r2.documents[0].action).toBe("skipped_already_processed");
    expect(repo.extractCalls).toBe(1);
    expect(repo.invoices).toHaveLength(1);
  });

  it("marks a re-sent invoice (new email) as duplicate, without a dedupe key", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()]));
    const r = await processAttachment(req({ messageId: "m2@mail" }), deps(repo, [doc({ is_copy: true })]));
    expect(r.documents[0].statusCode).toBe("duplicate");
    expect(repo.invoices[1].cv[INVOICE_COLS.duplicateOf]).toBe("1000");
    expect(repo.invoices[1].cv[INVOICE_COLS.dedupeKey]).toBeUndefined();
  });

  it("creates a new supplier for an unknown tax id", async () => {
    const repo = new FakeRepo();
    const r = await processAttachment(req(), deps(repo, [doc({ supplier_name: f('פיגומי ישיר בע"מ'), supplier_tax_id: f("517331906") })]));
    expect(r.documents[0].supplier.created).toBe(true);
    expect(repo.suppliers.at(-1)).toMatchObject({ name: 'פיגומי ישיר בע"מ', taxId: "517331906" });
  });

  it("several invoices in one file → several items", async () => {
    const repo = new FakeRepo();
    const r = await processAttachment(req(), deps(repo, [doc(), doc({ invoice_number: f("7782") })]));
    expect(r.documents.map((d) => d.action)).toEqual(["created", "created"]);
    expect(repo.invoices.map((i) => i.cv[INVOICE_COLS.sourceRef])).toEqual(["m1@mail#0#0", "m1@mail#0#1"]);
  });

  it("tax receipt by email updates the original invoice instead of creating a row", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()]));
    repo.invoices[0].cv[INVOICE_COLS.status] = { label: "שולם – ממתין לחשבונית מס קבלה" };
    const receipt = doc({ doc_type: "tax_invoice_receipt", invoice_number: f("9120"), referenced_invoice_number: f("7781"), invoice_date: f("2026-12-06") });
    const r = await processAttachment(req({ messageId: "m3@mail" }), deps(repo, [receipt]));
    expect(r.documents[0]).toMatchObject({ action: "receipt_attached", itemId: "1000", fileColumn: "tax_receipt_file" });
    expect(repo.invoices).toHaveLength(1);
    expect(repo.invoices[0].cv[INVOICE_COLS.status]).toEqual({ label: "שולם – התקבלה חשבונית מס קבלה" });
    expect(repo.updates[0].body).not.toContain("⚠️");
  });

  it("tax receipt that arrives before payment is attached but does not close the invoice", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()])); // pending_pm
    const receipt = doc({ doc_type: "tax_invoice_receipt", invoice_number: f("9120"), referenced_invoice_number: f("7781"), invoice_date: f("2026-12-06") });
    const r = await processAttachment(req({ messageId: "m4@mail", fileName: "r.pdf" }), deps(repo, [receipt]));
    expect(r.documents[0]).toMatchObject({ action: "receipt_before_payment", itemId: "1000", statusCode: "pending_pm" });
    expect(repo.invoices[0].cv[INVOICE_COLS.status]).toEqual({ label: "ממתין לאישור מנהל פרויקט" });
    expect(repo.files.at(-1)).toEqual({ id: "1000", column: "tax_receipt_file", name: "r.pdf" });
    expect(repo.updates.at(-1)!.body).toContain("לפני שהחשבונית סומנה");
  });

  it("a line-item failure keeps the invoice and its file, and is noted on the item", async () => {
    const repo = new FakeRepo();
    repo.createLineItems = async () => { throw new Error("complexity budget exhausted"); };
    const r = await processAttachment(req(), deps(repo, [doc()]));
    expect(r.documents[0]).toMatchObject({ action: "created", fileUploaded: true });
    expect(r.documents[0].warnings.join()).toContain("שורות הפירוט לא נשמרו");
    expect(repo.updates.at(-1)!.body).toContain("החשבונית עצמה והקובץ נשמרו");
  });

  it("no ח.פ. on the document: links the supplier by name, still blocks, and still catches duplicates", async () => {
    const repo = new FakeRepo();
    await processAttachment(req(), deps(repo, [doc()]));
    const noId = doc({ supplier_tax_id: f<string>(null), supplier_name: f('ברזל-הצפון בע"מ'), invoice_number: f("7790") });
    const r = await processAttachment(req({ messageId: "m5@mail" }), deps(repo, [noId]));
    expect(r.documents[0]).toMatchObject({ statusCode: "manual_review", supplier: { itemId: repo.suppliers[0].itemId, created: false } });
    expect(r.documents[0].blocking.join()).toContain("שויך לפי שם");
    // keyed on the supplier's known ID, so a resend of 7790 (with or without the ID) is a duplicate
    expect(repo.invoices.at(-1)!.cv[INVOICE_COLS.dedupeKey]).toBe(`${repo.suppliers[0].taxId}|7790`);
    const dupNoId = doc({ supplier_tax_id: f<string>(null), supplier_name: f('ברזל הצפון בע"מ') }); // same number as the first (7781)
    const r2 = await processAttachment(req({ messageId: "m6@mail" }), deps(repo, [dupNoId]));
    expect(r2.documents[0].statusCode).toBe("duplicate");
  });

  it("unmatched tax receipt → new item in manual review", async () => {
    const repo = new FakeRepo();
    const receipt = doc({ doc_type: "tax_invoice_receipt", invoice_number: f("9120"), referenced_invoice_number: f("9999"), invoice_date: f("2026-12-06") });
    const r = await processAttachment(req(), deps(repo, [receipt]));
    expect(r.documents[0]).toMatchObject({ action: "created", statusCode: "manual_review" });
  });

  it("nothing recognised → one manual-review row so the file is not lost", async () => {
    const repo = new FakeRepo();
    const r = await processAttachment(req(), deps(repo, []));
    expect(r.documents[0]).toMatchObject({ action: "created", statusCode: "manual_review" });
    expect(repo.invoices[0].name).toBe("ספק לא מזוהה – ללא מספר");
  });
});

describe("email normalisation (Make mailhook values)", () => {
  it.each([
    ["<dorzaneti@gmail.com>", "dorzaneti@gmail.com"],
    ['"Yossi" <yossi@beton.co.il>', "yossi@beton.co.il"],
    ["office@barzel.example", "office@barzel.example"],
  ])("%s → %s", (a, b) => expect(extractEmail(a)).toBe(b));
  it("parses RFC 2822 and ISO dates, drops junk", () => {
    expect(toIsoOrUndefined("Mon, 07 Dec 2026 14:15:43 GMT")).toBe("2026-12-07T14:15:43.000Z");
    expect(toIsoOrUndefined("2026-12-07T10:00:00Z")).toBe("2026-12-07T10:00:00.000Z");
    expect(toIsoOrUndefined("not a date")).toBeUndefined();
    expect(toIsoOrUndefined("")).toBeUndefined();
  });
});
