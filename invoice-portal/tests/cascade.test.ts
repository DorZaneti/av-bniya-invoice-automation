import { describe, expect, it } from "vitest";
import { costUsd, describeMeta, escalationReasons, extractWithCascade, readingDiff } from "../src/lib/agent/cascade";
import { parseIsoDate } from "../src/lib/validation/dates";
import type { ExtractedDocument, ExtractionResult, Field } from "../src/lib/agent/schema";
import type { ExtractInput, ExtractOutput } from "../src/lib/agent/extract";

const today = parseIsoDate("2026-12-06")!;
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
const res = (...docs: ExtractedDocument[]): ExtractionResult => ({ documents: docs });
const input = { projects: [{ code: "P-102", name: "פארק העסקים יקנעם" }] } as unknown as ExtractInput;

describe("escalation rules", () => {
  it("a clean reading stays with the fast model", () => {
    expect(escalationReasons(res(doc()), input, today)).toEqual([]);
  });
  it("escalates on anything that may be a misreading", () => {
    expect(escalationReasons(res(doc({ total_amount: f(17933.6) })), input, today).join()).toContain("לא שווה"); // arithmetic
    expect(escalationReasons(res(doc({ supplier_tax_id: f("513995028") })), input, today).join()).toContain("ח.פ."); // checksum
    expect(escalationReasons(res(doc({ invoice_number: f("7781", "uncertain") })), input, today).join()).toContain("invoice_number");
    expect(escalationReasons(res(doc({ project: { code: null, raw_text: "נתניה", source: "document", status: "uncertain" } })), input, today).length).toBeGreaterThan(0);
    expect(escalationReasons(res(doc({ project: { code: "P-999", raw_text: "x", source: "document", status: "clear" } })), input, today).join()).toContain("קוד פרויקט");
    expect(escalationReasons(res(doc(), doc({ invoice_number: f("7782") })), input, today).join()).toContain("2 מסמכים");
    expect(escalationReasons(res(), input, today).join()).toContain("לא זוהה מסמך");
  });
  it("photos always go to the strong model; a wrong-length allocation number escalates", () => {
    expect(escalationReasons(res(doc()), { ...input, mediaType: "image/jpeg" }, today).join()).toContain("צילום");
    expect(escalationReasons(res(doc()), { ...input, mediaType: "application/pdf" }, today)).toEqual([]);
    expect(escalationReasons(res(doc({ allocation_number: f("20461190") })), input, today).join()).toContain("9");
  });
  it("high amounts always go to the strong model", () => {
    const big = doc({ amount_before_vat: f(50000), vat_amount: f(9000), total_amount: f(59000),
      line_items: [{ description: "x", unit: null, quantity: 1, unit_price: 50000, line_total: 50000 }] });
    expect(escalationReasons(res(big), input, today).join()).toContain("סכום גבוה");
  });
  it("a tax receipt is judged on its own content, not on the missing original", () => {
    expect(escalationReasons(res(doc({ doc_type: "tax_invoice_receipt", referenced_invoice_number: f("7781") })), input, today)).toEqual([]);
  });
});

describe("cascade flow", () => {
  const fake = (byModel: Record<string, ExtractionResult>) => {
    const calls: string[] = [];
    const extract = async (_: ExtractInput, model: string): Promise<ExtractOutput> => {
      calls.push(model);
      return { result: byModel[model.includes("haiku") ? "fast" : "strong"], usage: { input_tokens: 8000, output_tokens: 900 }, model, latencyMs: 5 };
    };
    return { calls, extract };
  };

  it("clean → one cheap call", async () => {
    const { calls, extract } = fake({ fast: res(doc()), strong: res(doc()) });
    const r = await extractWithCascade(input, extract, { mode: "cascade", sampleRate: 0, today });
    expect(calls).toHaveLength(1);
    expect(r.meta).toMatchObject({ escalated: false, spotCheck: { done: false } });
    expect(r.meta.modelUsed).toContain("haiku");
    expect(r.meta.costUsd).toBeCloseTo(costUsd("claude-haiku-5-5", { input_tokens: 8000, output_tokens: 900 }));
  });
  it("doubtful → the strong model's reading is used", async () => {
    const good = doc();
    const { calls, extract } = fake({ fast: res(doc({ total_amount: f(17933.6) })), strong: res(good) });
    const r = await extractWithCascade(input, extract, { mode: "cascade", sampleRate: 0, today });
    expect(calls).toHaveLength(2);
    expect(r.result.documents[0].total_amount.value).toBe(17133.6);
    expect(r.meta.escalated).toBe(true);
    expect(describeMeta(r.meta)).toContain("הועבר למודל החזק");
  });
  it("spot check: a sampled clean reading is re-read and differences are reported", async () => {
    const { calls, extract } = fake({ fast: res(doc({ invoice_number: f("7787") })), strong: res(doc()) });
    const r = await extractWithCascade(input, extract, { mode: "cascade", sampleRate: 1, today, random: () => 0 });
    expect(calls).toHaveLength(2);
    expect(r.meta.spotCheck).toEqual({ done: true, diff: ["invoice_number"] });
    expect(r.result.documents[0].invoice_number.value).toBe("7781"); // the strong reading wins
  });
  it("strong mode keeps the previous behaviour", async () => {
    const { calls, extract } = fake({ fast: res(doc()), strong: res(doc()) });
    await extractWithCascade(input, extract, { mode: "strong", today });
    expect(calls).toEqual(["claude-sonnet-5-5"]);
  });
  it("cost: Haiku is ~20x cheaper than Sonnet for the same usage", () => {
    const u = { input_tokens: 8600, output_tokens: 920 };
    expect(costUsd("claude-sonnet-5-5", u) / costUsd("claude-haiku-5-5", u)).toBeCloseTo(20, 0);
  });
  it("readingDiff ignores tiny float noise", () => {
    expect(readingDiff(res(doc({ total_amount: f(17133.6) })), res(doc({ total_amount: f(17133.600001) })))).toEqual([]);
  });
});
