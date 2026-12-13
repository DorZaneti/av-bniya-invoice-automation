import { beforeEach, describe, expect, it } from "vitest";
import { decide, onPaid, reminderDue, requestApproval, runReminders, submitReceipt, WorkflowError } from "../src/lib/workflow/actions";
import { dashboardChanges, PAY_BUCKET, payBucketOf, RECEIPT_FLAG, refreshDashboard, STUCK, stuckFlagOf, withReceiptFlag } from "../src/lib/workflow/dashboard";
import { hashToken, looksLikeToken, newToken } from "../src/lib/workflow/tokens";
import { statusCodeOfLabel } from "../src/lib/workflow/store";
import { STATUS_LABELS } from "../src/lib/config";
import { parseIsoDate } from "../src/lib/validation/dates";
import type { InvoiceDetails, LogEntry, Notifier, OutgoingEmail, WorkflowStore } from "../src/lib/workflow/types";

function inv(over: Partial<InvoiceDetails> = {}): InvoiceDetails {
  return {
    itemId: "1", name: "ברזל – 7781", statusLabel: STATUS_LABELS.pending_pm, statusCode: "pending_pm",
    supplierName: "ברזל הצפון", supplierEmail: "sup@x.example", projectName: "יקנעם", pmEmail: "pm@x.example", pmUserId: 7,
    invoiceNumber: "7781", invoiceDate: "2026-11-05", beforeVat: 14520, vat: 2613.6, total: 17133.6, dueDate: "2026-12-30",
    allocationNumber: "204611902", notes: null, lineItems: [], invoiceAssetId: "9", receiptAssetId: null, paymentDate: null,
    paymentReference: null, approvalReminders: 0, supplierReminders: 0, stageEnteredAt: "2026-12-07", receiptRequestedAt: null,
    uploadTokenExpires: null, hasUploadToken: false, ...over,
  };
}

/** In-memory monday: applies column writes back onto the InvoiceDetails view. */
class FakeStore implements WorkflowStore {
  items = new Map<string, InvoiceDetails>();
  hashes = new Map<string, { kind: "approval" | "upload"; id: string }>();
  writes: { id: string; cv: Record<string, unknown> }[] = [];
  updates: string[] = [];
  logs: LogEntry[] = [];
  files: string[] = [];
  async getInvoice(id: string) { return this.items.get(id) ?? null; }
  async findByTokenHash(kind: "approval" | "upload", h: string) { const x = this.hashes.get(h); return x && x.kind === kind ? this.items.get(x.id) ?? null : null; }
  async listOpen() { return [...this.items.values()]; }
  async listAll() { return [...this.items.values()]; }
  async update(id: string, cv: Record<string, unknown>) {
    this.writes.push({ id, cv });
    const d = this.items.get(id)!;
    const label = (cv.inv_status as { label?: string } | undefined)?.label;
    if (label) Object.assign(d, { statusLabel: label, statusCode: statusCodeOfLabel(label) });
    for (const kind of ["approval", "upload"] as const) {
      const v = cv[`${kind}_token_hash`];
      if (typeof v === "string") {
        for (const [h, x] of this.hashes) if (x.id === id && x.kind === kind) this.hashes.delete(h);
        if (v) this.hashes.set(v, { kind, id });
        if (kind === "upload") d.hasUploadToken = !!v;
      }
    }
    if (cv.receipt_requested_at) d.receiptRequestedAt = (cv.receipt_requested_at as { date: string }).date;
    if (cv.pm_reminders !== undefined) d.approvalReminders = Number(cv.pm_reminders);
    if (cv.supplier_reminders !== undefined) d.supplierReminders = Number(cv.supplier_reminders);
  }
  async addUpdate(_id: string, body: string) { this.updates.push(body); }
  async uploadFile(id: string, col: string, name: string) { this.files.push(`${id}:${col}:${name}`); }
  async assetUrl() { return "https://s3/x"; }
  async log(e: LogEntry) { this.logs.push(e); }
}

class FakeNotifier implements Notifier {
  sent: OutgoingEmail[] = [];
  fail = false;
  /** fail only the next N attempts (transient outage) */
  failNext = 0;
  attempts = 0;
  async send(e: OutgoingEmail) {
    this.attempts++;
    if (this.fail) return { sent: false, error: "down" };
    if (this.failNext > 0) { this.failNext--; return { sent: false, error: "timeout" }; }
    this.sent.push(e);
    return { sent: true };
  }
}

const linkToken = (html: string) => /\/(approve|upload)\/([A-Za-z0-9_-]+)/.exec(html)![2];
let store: FakeStore, notifier: FakeNotifier;
const deps = () => ({ store, notifier, now: new Date("2026-12-09T08:00:00Z"), retryDelayMs: 0 });

beforeEach(() => {
  store = new FakeStore();
  notifier = new FakeNotifier();
  store.items.set("1", inv());
});

describe("tokens", () => {
  it("are random, url-safe and stored only as a hash", () => {
    const a = newToken(), b = newToken();
    expect(a.token).not.toBe(b.token);
    expect(looksLikeToken(a.token)).toBe(true);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).not.toContain(a.token);
    expect(looksLikeToken("../../etc")).toBe(false);
  });
});

describe("approval flow", () => {
  it("PM request: emails the project manager a link whose hash is stored", async () => {
    await requestApproval(deps(), "1");
    expect(notifier.sent[0]).toMatchObject({ type: "approval_request", to: "pm@x.example" });
    const token = linkToken(notifier.sent[0].html);
    expect(await store.findByTokenHash("approval", hashToken(token))).toBeTruthy();
  });

  it("PM approve → pending management, management gets a NEW link, PM link dies", async () => {
    await requestApproval(deps(), "1");
    const pmToken = linkToken(notifier.sent[0].html);
    const d = (await store.findByTokenHash("approval", hashToken(pmToken)))!;
    await decide(deps(), d, "approve");
    expect(store.items.get("1")!.statusCode).toBe("pending_mgmt");
    expect(notifier.sent[1]).toMatchObject({ type: "approval_request", to: "dorzaneti+ceo@gmail.com" });
    expect(await store.findByTokenHash("approval", hashToken(pmToken))).toBeNull();
    const w = store.writes.find((x) => x.cv.pm_approval)!.cv;
    expect(w.pm_approved_by).toEqual({ personsAndTeams: [{ id: 7, kind: "person" }] });
    expect(w.pm_decision_at).toEqual({ date: "2026-12-09", time: "08:00:00" });
    expect(store.updates[0]).toContain("אושר ע\"י מנהל הפרויקט");
  });

  it("management approve → pending payment + notice to accounts", async () => {
    store.items.set("1", inv({ statusLabel: STATUS_LABELS.pending_mgmt, statusCode: "pending_mgmt" }));
    await decide(deps(), store.items.get("1")!, "approve");
    expect(store.items.get("1")!.statusCode).toBe("pending_payment");
    expect(notifier.sent[0]).toMatchObject({ type: "approved_for_payment", to: "avbniyainvoices@gmail.com" });
  });

  it("reject requires a reason and stores it", async () => {
    await expect(decide(deps(), store.items.get("1")!, "reject", " ")).rejects.toBeInstanceOf(WorkflowError);
    await decide(deps(), store.items.get("1")!, "reject", "כמות הבטון לא תואמת לתעודת משלוח");
    expect(store.items.get("1")!.statusCode).toBe("rejected");
    const w = store.writes.at(-1)!.cv;
    expect(w.rejection_reason).toEqual({ text: "מנהל הפרויקט: כמות הבטון לא תואמת לתעודת משלוח" });
    expect(notifier.sent[0].type).toBe("rejected");
  });

  it("a decision on an already-decided invoice is refused", async () => {
    store.items.set("1", inv({ statusLabel: STATUS_LABELS.pending_payment, statusCode: "pending_payment" }));
    await expect(decide(deps(), store.items.get("1")!, "approve")).rejects.toMatchObject({ status: 409 });
  });

  it("a failed email is logged and does not undo the decision", async () => {
    notifier.fail = true;
    store.items.set("1", inv({ statusLabel: STATUS_LABELS.pending_mgmt, statusCode: "pending_mgmt" }));
    await decide(deps(), store.items.get("1")!, "approve");
    expect(store.items.get("1")!.statusCode).toBe("pending_payment");
    expect(store.logs[0]).toMatchObject({ level: "שגיאה", type: "כשל API" });
  });
});

describe("payment → tax receipt", () => {
  beforeEach(() => store.items.set("1", inv({ statusLabel: STATUS_LABELS.paid_awaiting_receipt, statusCode: "paid_awaiting_receipt", paymentReference: "העברה 5521" })));

  it("paid: supplier gets payment confirmation + upload link; webhook retry does not resend", async () => {
    await onPaid(deps(), "1");
    expect(notifier.sent[0]).toMatchObject({ type: "payment_notice", to: "sup@x.example" });
    expect(notifier.sent[0].html).toContain("העברה 5521");
    expect(await onPaid(deps(), "1")).toEqual({ skipped: "already requested" });
    expect(notifier.sent).toHaveLength(1);
  });

  it("a transient email failure is retried once and succeeds", async () => {
    notifier.failNext = 1;
    expect(await onPaid(deps(), "1")).toEqual({ sent: true });
    expect(notifier.attempts).toBe(2);
    expect(store.logs).toHaveLength(0);
    expect(store.updates.some((u) => u.startsWith("💸"))).toBe(true);
  });

  it("a failed payment email is not recorded as sent", async () => {
    notifier.fail = true;
    expect(await onPaid(deps(), "1")).toEqual({ sent: false });
    expect(notifier.attempts).toBe(2);
    expect(store.logs[0]).toMatchObject({ level: "שגיאה", type: "כשל API" });
    expect(store.updates.some((u) => u.startsWith("💸"))).toBe(false);
    expect(store.updates.some((u) => u.includes("לא נשלח"))).toBe(true);
  });

  it("missing payment reference: warns accounts but still emails the supplier", async () => {
    store.items.set("1", inv({ statusLabel: STATUS_LABELS.paid_awaiting_receipt, statusCode: "paid_awaiting_receipt", paymentReference: null }));
    await onPaid(deps(), "1");
    expect(notifier.sent[0]).toMatchObject({ type: "payment_notice" });
    expect(store.updates.some((u) => u.includes("חסרה אסמכתת תשלום"))).toBe(true);
  });

  it("upload closes the item and kills the link", async () => {
    await onPaid(deps(), "1");
    const token = linkToken(notifier.sent[0].html);
    const d = (await store.findByTokenHash("upload", hashToken(token)))!;
    await submitReceipt(deps(), d, { name: "r.pdf", data: Buffer.from("x"), mimeType: "application/pdf" });
    expect(store.items.get("1")!.statusCode).toBe("paid_receipt_received");
    expect(store.files).toEqual(["1:tax_receipt_file:r.pdf"]);
    expect(await store.findByTokenHash("upload", hashToken(token))).toBeNull();
  });

  it("expired link is refused", async () => {
    const d = inv({ statusLabel: STATUS_LABELS.paid_awaiting_receipt, statusCode: "paid_awaiting_receipt", uploadTokenExpires: "2026-12-01" });
    await expect(submitReceipt(deps(), d, { name: "r.pdf", data: Buffer.from("x"), mimeType: "application/pdf" })).rejects.toMatchObject({ status: 410 });
  });
});

describe("reminders", () => {
  const day = (s: string) => parseIsoDate(s)!;
  it("approval: after 3 business days, then every 3 more", () => {
    const d = inv({ stageEnteredAt: "2026-12-06" }); // Sunday
    expect(reminderDue(d, day("2026-12-08"))).toBeNull(); // 2 business days
    expect(reminderDue(d, day("2026-12-09"))).toEqual({ kind: "approval", n: 1 });
    expect(reminderDue({ ...d, approvalReminders: 1 }, day("2026-12-10"))).toBeNull();
    // Thu 10 → next Sun 13, Mon 14 = 6 business days since Sun 6
    expect(reminderDue({ ...d, approvalReminders: 1 }, day("2026-12-14"))).toEqual({ kind: "approval", n: 2 });
  });
  it("weekends do not count", () => {
    const d = inv({ stageEnteredAt: "2026-12-10" }); // Thursday
    expect(reminderDue(d, day("2026-12-13"))).toBeNull(); // Fri+Sat skipped → 1 business day
  });
  it("receipt: after 7 calendar days, then every 7", () => {
    const d = inv({ statusCode: "paid_awaiting_receipt", receiptRequestedAt: "2026-12-01" });
    expect(reminderDue(d, day("2026-12-07"))).toBeNull();
    expect(reminderDue(d, day("2026-12-08"))).toEqual({ kind: "receipt", n: 1 });
    expect(reminderDue({ ...d, supplierReminders: 1 }, day("2026-12-15"))).toEqual({ kind: "receipt", n: 2 });
  });
  it("runReminders sends, counts and logs", async () => {
    store.items.set("1", inv({ stageEnteredAt: "2026-12-01" }));
    const r = await runReminders(deps());
    expect(r.sent).toHaveLength(1);
    expect(notifier.sent[0]).toMatchObject({ type: "approval_reminder", to: "pm@x.example" });
    expect(notifier.sent[0].subject).toContain("תזכורת 1");
    expect(store.items.get("1")!.approvalReminders).toBe(1);
    expect(store.logs.some((l) => l.type === "תזכורת נשלחה")).toBe(true);
  });
  it("a reminder that fails to send is logged as an error, not as 'reminder sent'", async () => {
    notifier.fail = true;
    store.items.set("1", inv({ stageEnteredAt: "2026-12-01" }));
    const r = await runReminders(deps());
    expect(r.sent).toHaveLength(0);
    expect(r.failed).toHaveLength(1);
    expect(store.logs.some((l) => l.type === "תזכורת נשלחה")).toBe(false);
    expect(store.logs.some((l) => l.level === "שגיאה" && l.type === "כשל API")).toBe(true);
  });
});

describe("management dashboard columns", () => {
  const today = parseIsoDate("2026-12-09")!;
  it("buckets unpaid invoices by due date", () => {
    expect(payBucketOf(inv({ statusCode: "pending_payment", dueDate: "2026-12-08" }), today)).toBe(PAY_BUCKET.overdue);
    expect(payBucketOf(inv({ statusCode: "pending_payment", dueDate: "2026-12-09" }), today)).toBe(PAY_BUCKET.thisMonth);
    expect(payBucketOf(inv({ statusCode: "pending_pm", dueDate: "2026-12-31" }), today)).toBe(PAY_BUCKET.thisMonth);
    expect(payBucketOf(inv({ statusCode: "pending_mgmt", dueDate: "2027-01-31" }), today)).toBe(PAY_BUCKET.nextMonth);
    expect(payBucketOf(inv({ statusCode: "pending_pm", dueDate: "2027-02-28" }), today)).toBe(PAY_BUCKET.later);
    expect(payBucketOf(inv({ statusCode: "manual_review", dueDate: null }), today)).toBe(PAY_BUCKET.noDueDate);
  });
  it("separates paid-without-receipt, closed and non-payable", () => {
    expect(payBucketOf(inv({ statusCode: "paid_awaiting_receipt", dueDate: "2026-11-01" }), today)).toBe(PAY_BUCKET.paidMissingReceipt);
    expect(payBucketOf(inv({ statusCode: "paid_receipt_received" }), today)).toBe(PAY_BUCKET.closed);
    expect(payBucketOf(inv({ statusCode: "duplicate" }), today)).toBe(PAY_BUCKET.notPayable);
    expect(payBucketOf(inv({ statusCode: "rejected" }), today)).toBe(PAY_BUCKET.notPayable);
  });
  it("keeps a receipt that failed the AI check out of 'closed'", () => {
    const notes = withReceiptFlag("הערה קודמת", ["סוג המסמך שזוהה: חשבונית מס (ולא חשבונית מס קבלה)"]);
    expect(notes).toContain("הערה קודמת");
    expect(notes).toContain(RECEIPT_FLAG);
    const flagged = inv({ statusCode: "paid_receipt_received", notes, stageEnteredAt: "2026-12-03" });
    expect(payBucketOf(flagged, today)).toBe(PAY_BUCKET.paidMissingReceipt);
    expect(stuckFlagOf(flagged, today)).toBe(STUCK.stuck);
    // a later receipt that passes clears the flag and closes the file
    const cleared = withReceiptFlag(notes, null);
    expect(cleared).toBe("הערה קודמת");
    expect(payBucketOf(inv({ statusCode: "paid_receipt_received", notes: cleared }), today)).toBe(PAY_BUCKET.closed);
    expect(stuckFlagOf(inv({ statusCode: "paid_receipt_received", notes: cleared }), today)).toBeNull();
    expect(withReceiptFlag(null, ["x"])).toBe(`${RECEIPT_FLAG}: x`);
  });
  it("a receipt under review is paid but not closed, and goes stuck if nobody handles it", () => {
    const d = inv({ statusLabel: STATUS_LABELS.paid_receipt_review, statusCode: "paid_receipt_review", stageEnteredAt: "2026-12-03" });
    expect(payBucketOf(d, today)).toBe(PAY_BUCKET.paidMissingReceipt);
    expect(stuckFlagOf(d, today)).toBe(STUCK.stuck);
    expect(stuckFlagOf({ ...d, stageEnteredAt: "2026-12-09" }, today)).toBe(STUCK.onTime);
  });
  it("keeps the plain-text supplier name in step with the linked supplier", () => {
    const d = inv({ supplierName: "ברזל הצפון בע\"מ", supplierNameText: null, payBucket: PAY_BUCKET.nextMonth });
    expect(dashboardChanges(d, today)?.supplier_name).toBe("ברזל הצפון בע\"מ");
    expect(dashboardChanges({ ...d, supplierNameText: "ברזל הצפון בע\"מ" }, today)?.supplier_name).toBeUndefined();
  });
  it("flags stuck invoices per stage", () => {
    // 2026-12-03 (Thu) → 12-09 (Wed): Sun, Mon, Tue, Wed = 4 business days
    expect(stuckFlagOf(inv({ statusCode: "pending_pm", stageEnteredAt: "2026-12-03" }), today)).toBe(STUCK.stuck);
    expect(stuckFlagOf(inv({ statusCode: "pending_mgmt", stageEnteredAt: "2026-12-08" }), today)).toBe(STUCK.onTime);
    expect(stuckFlagOf(inv({ statusCode: "manual_review", stageEnteredAt: "2026-12-06" }), today)).toBe(STUCK.stuck);
    expect(stuckFlagOf(inv({ statusCode: "pending_payment", dueDate: "2026-12-01" }), today)).toBe(STUCK.stuck);
    expect(stuckFlagOf(inv({ statusCode: "paid_awaiting_receipt", receiptRequestedAt: "2026-12-01" }), today)).toBe(STUCK.stuck);
    expect(stuckFlagOf(inv({ statusCode: "paid_awaiting_receipt", receiptRequestedAt: "2026-12-05" }), today)).toBe(STUCK.onTime);
    expect(stuckFlagOf(inv({ statusCode: "paid_receipt_received" }), today)).toBeNull();
  });
  it("writes only what changed, and the daily refresh updates every stale item", async () => {
    expect(dashboardChanges(inv({ statusCode: "paid_receipt_received", payBucket: PAY_BUCKET.closed, stuckFlag: null }), today)).toBeNull();
    expect(dashboardChanges(inv({ statusCode: "paid_receipt_received", payBucket: PAY_BUCKET.paidMissingReceipt, stuckFlag: STUCK.onTime }), today))
      .toEqual({ pay_bucket: { label: PAY_BUCKET.closed }, stuck_flag: {} });
    const store = new FakeStore();
    store.items.set("1", inv({ itemId: "1", statusCode: "pending_payment", dueDate: "2026-12-01" }));
    store.items.set("2", inv({ itemId: "2", statusCode: "paid_receipt_received", payBucket: PAY_BUCKET.closed, stuckFlag: null }));
    const r = await refreshDashboard({ store, notifier: { send: async () => ({ sent: true }) }, now: new Date("2026-12-09T08:00:00Z") });
    expect(r).toEqual({ checked: 2, updated: 1, failed: [] });
    expect(store.writes.at(-1)).toEqual({ id: "1", cv: { pay_bucket: { label: PAY_BUCKET.overdue }, stuck_flag: { label: STUCK.stuck } } });
  });
});
