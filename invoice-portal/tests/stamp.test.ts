import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { stampDocument, visualPieces } from "../src/lib/stamp/stamp";
import { stampLines, watermarkApproved } from "../src/lib/workflow/watermark";
import type { InvoiceDetails, LogEntry, WorkflowStore } from "../src/lib/workflow/types";

const fakeFont = (name: string) => ({ name, widthOfTextAtSize: (t: string, s: number) => t.length * s * 0.5 }) as never;
const he = fakeFont("he"), la = fakeFont("latin");
const visual = (t: string) => visualPieces(t, he, la).map((p) => p.text).join("");

describe("RTL stamp layout", () => {
  it("orders Hebrew words right-to-left, leaving letter order to the font engine", () => {
    expect(visual("אושר לתשלום")).toBe("לתשלום אושר");
  });
  it("keeps numbers and dates in reading order, placed to the left of the Hebrew label", () => {
    expect(visual("אישור הנהלה: 09/12/2026 10:03")).toBe("09/12/2026 10:03 :הנהלה אישור");
  });
  it("uses the Latin font for digits and the Hebrew font for letters", () => {
    const pieces = visualPieces("הנהלה 10:03", he, la);
    expect(pieces.map((p) => (p.font as unknown as { name: string }).name)).toEqual(["latin", "he"]);
  });
});

describe("stampDocument", () => {
  it("stamps a PDF and keeps its pages", async () => {
    const src = readFileSync(new URL("../../sample-invoices/02_barzel-hatzafon_7781.pdf", import.meta.url));
    const out = await stampDocument(new Uint8Array(src), "application/pdf", stampLines({ pmAt: "2026-12-09 09:59", mgmtAt: "2026-12-09 10:03" }));
    const before = await PDFDocument.load(src), after = await PDFDocument.load(out);
    expect(after.getPageCount()).toBe(before.getPageCount());
    expect(Buffer.from(out).equals(src)).toBe(false);
  });
  it("turns an image invoice into a stamped one-page PDF", async () => {
    const src = readFileSync(new URL("../../sample-invoices/05_ortek_2026-118.jpg", import.meta.url));
    const out = await stampDocument(new Uint8Array(src), "image/jpeg", stampLines({}));
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
  });
});

describe("watermarkApproved", () => {
  function store(over: Partial<InvoiceDetails> = {}) {
    const s = {
      uploads: [] as { col: string; name: string; mime: string }[],
      logs: [] as LogEntry[],
      updates: [] as string[],
      async getInvoice() { return { itemId: "1", invoiceAssetId: "9", pmDecisionAt: "2026-12-09 09:59", mgmtDecisionAt: "2026-12-09 10:03", ...over } as InvoiceDetails; },
      async assetUrl() { return "https://s3.example/files/02_barzel-hatzafon_7781.pdf?sig=x"; },
      async uploadFile(_id: string, col: string, name: string, _d: Buffer, mime: string) { s.uploads.push({ col, name, mime }); },
      async addUpdate(_id: string, body: string) { s.updates.push(body); },
      async log(e: LogEntry) { s.logs.push(e); },
    };
    return s;
  }
  const pdf = readFileSync(new URL("../../sample-invoices/02_barzel-hatzafon_7781.pdf", import.meta.url));
  const okFetch = (async () => new Response(pdf)) as unknown as typeof fetch;
  const deps = (s: ReturnType<typeof store>) => ({ store: s as unknown as WorkflowStore, notifier: { send: async () => ({ sent: true }) } });

  it("uploads a stamped copy to its own column, leaving the original", async () => {
    const s = store();
    expect(await watermarkApproved(deps(s), "1", okFetch)).toEqual({ ok: true });
    expect(s.uploads).toEqual([{ col: "watermarked_file", name: "02_barzel-hatzafon_7781_approved.pdf", mime: "application/pdf" }]);
  });
  it("logs instead of throwing when the invoice has no file", async () => {
    const s = store({ invoiceAssetId: null });
    const r = await watermarkApproved(deps(s), "1", okFetch);
    expect(r.ok).toBe(false);
    expect(s.logs[0].title).toContain("החתמת");
    expect(s.uploads).toHaveLength(0);
  });
});
