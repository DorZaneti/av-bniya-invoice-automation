import type { MondayClient } from "../monday/client";
import { BOARDS, INVOICE_COLS, LINE_COLS, PROJECT_COLS, SUPPLIER_COLS } from "../monday/ids";
import { STATUS_LABELS, type StatusCode } from "../config";
import type { InvoiceDetails, LogEntry, WorkflowStore } from "./types";

const LOG_COLS = {
  time: "log_time",
  scenario: "scenario",
  details: "details",
  related: "related_item",
  sender: "sender_email",
  level: "status_level",
  type: "status_event",
  handling: "status_handling",
} as const;

const C = INVOICE_COLS;
const ITEM_COLS = [
  C.status, C.supplier, C.project, C.invoiceNumber, C.invoiceDate, C.beforeVat, C.vat, C.total, C.dueDate,
  C.allocation, C.notes, C.invoiceFile, C.taxReceiptFile, "payment_date", "payment_reference", "pm_reminders",
  "supplier_reminders", C.stageEnteredAt, "receipt_requested_at", "upload_token_expires", "upload_token_hash",
  C.payBucket, C.stuckFlag, "pm_decision_at", "mgmt_decision_at", C.supplierName,
];

const ITEM_FIELDS = `
  id name
  column_values(ids: $cols) {
    id text value
    ... on BoardRelationValue {
      linked_items { id name column_values(ids: ["${PROJECT_COLS.manager}", "pm_email", "${SUPPLIER_COLS.email}"]) { id text value } }
    }
  }
  subitems { name column_values(ids: ["${LINE_COLS.qty}", "${LINE_COLS.unit}", "${LINE_COLS.unitPrice}", "${LINE_COLS.lineTotal}"]) { id text } }
`;

type CV = { id: string; text: string | null; value: string | null; linked_items?: { id: string; name: string; column_values: CV[] }[] };
type RawItem = { id: string; name: string; column_values: CV[]; subitems: { name: string; column_values: { id: string; text: string | null }[] }[] };

const txt = (cvs: { id: string; text: string | null }[], id: string) => cvs.find((c) => c.id === id)?.text?.trim() || null;
const num = (s: string | null) => (s === null || s === "" || Number.isNaN(Number(s)) ? null : Number(s));
const firstAsset = (cv: CV | undefined): string | null => {
  try {
    const v = cv?.value ? (JSON.parse(cv.value) as { files?: { assetId?: number }[] }) : null;
    const id = v?.files?.[0]?.assetId;
    return id ? String(id) : null;
  } catch {
    return null;
  }
};
const firstPerson = (cv: CV | undefined): number | null => {
  try {
    const v = cv?.value ? (JSON.parse(cv.value) as { personsAndTeams?: { id: number; kind: string }[] }) : null;
    return v?.personsAndTeams?.find((p) => p.kind === "person")?.id ?? null;
  } catch {
    return null;
  }
};

export function statusCodeOfLabel(label: string | null): StatusCode | null {
  const hit = (Object.entries(STATUS_LABELS) as [StatusCode, string][]).find(([, l]) => l === label);
  return hit ? hit[0] : null;
}

export function toDetails(i: RawItem): InvoiceDetails {
  const cv = (id: string) => i.column_values.find((c) => c.id === id);
  const supplier = cv(C.supplier)?.linked_items?.[0];
  const project = cv(C.project)?.linked_items?.[0];
  const statusLabel = txt(i.column_values, C.status) ?? "";
  return {
    itemId: i.id,
    name: i.name,
    statusLabel,
    statusCode: statusCodeOfLabel(statusLabel),
    supplierName: supplier?.name ?? null,
    supplierEmail: supplier ? txt(supplier.column_values, SUPPLIER_COLS.email) : null,
    projectName: project?.name ?? null,
    pmEmail: project ? txt(project.column_values, "pm_email") : null,
    pmUserId: project ? firstPerson(project.column_values.find((c) => c.id === PROJECT_COLS.manager)) : null,
    invoiceNumber: txt(i.column_values, C.invoiceNumber),
    invoiceDate: txt(i.column_values, C.invoiceDate),
    beforeVat: num(txt(i.column_values, C.beforeVat)),
    vat: num(txt(i.column_values, C.vat)),
    total: num(txt(i.column_values, C.total)),
    dueDate: txt(i.column_values, C.dueDate),
    allocationNumber: txt(i.column_values, C.allocation),
    notes: txt(i.column_values, C.notes),
    lineItems: (i.subitems ?? []).map((s) => ({
      description: s.name,
      unit: txt(s.column_values, LINE_COLS.unit),
      quantity: num(txt(s.column_values, LINE_COLS.qty)),
      unitPrice: num(txt(s.column_values, LINE_COLS.unitPrice)),
      lineTotal: num(txt(s.column_values, LINE_COLS.lineTotal)),
    })),
    invoiceAssetId: firstAsset(cv(C.invoiceFile)),
    receiptAssetId: firstAsset(cv(C.taxReceiptFile)),
    paymentDate: txt(i.column_values, "payment_date"),
    paymentReference: txt(i.column_values, "payment_reference"),
    approvalReminders: num(txt(i.column_values, "pm_reminders")) ?? 0,
    supplierReminders: num(txt(i.column_values, "supplier_reminders")) ?? 0,
    stageEnteredAt: txt(i.column_values, C.stageEnteredAt)?.slice(0, 10) ?? null,
    receiptRequestedAt: txt(i.column_values, "receipt_requested_at")?.slice(0, 10) ?? null,
    uploadTokenExpires: txt(i.column_values, "upload_token_expires")?.slice(0, 10) ?? null,
    hasUploadToken: !!txt(i.column_values, "upload_token_hash"),
    payBucket: txt(i.column_values, C.payBucket),
    stuckFlag: txt(i.column_values, C.stuckFlag),
    supplierNameText: txt(i.column_values, C.supplierName),
    pmDecisionAt: txt(i.column_values, "pm_decision_at"),
    mgmtDecisionAt: txt(i.column_values, "mgmt_decision_at"),
  };
}

export function createWorkflowStore(client: MondayClient): WorkflowStore {
  async function getInvoice(itemId: string) {
    const data = await client.query<{ items: RawItem[] }>(
      `query($ids: [ID!], $cols: [String!]) { items(ids: $ids) { ${ITEM_FIELDS} } }`,
      { ids: [itemId], cols: ITEM_COLS },
    );
    return data.items[0] ? toDetails(data.items[0]) : null;
  }

  /** All invoices (demo scale: one page of 500 is plenty; paginate with cursor beyond that). */
  async function listAll(): Promise<InvoiceDetails[]> {
    const data = await client.query<{ boards: { items_page: { items: RawItem[] } }[] }>(
      `query($board: [ID!], $cols: [String!]) { boards(ids: $board) { items_page(limit: 500) { items { ${ITEM_FIELDS} } } } }`,
      { board: [BOARDS.invoices], cols: ITEM_COLS },
    );
    return (data.boards[0]?.items_page.items ?? []).map(toDetails);
  }

  return {
    getInvoice,

    async findByTokenHash(kind, hash) {
      const column = kind === "approval" ? "approval_token_hash" : "upload_token_hash";
      const data = await client.query<{ boards: { items_page: { items: { id: string; column_values: { id: string; text: string | null }[] }[] } }[] }>(
        `query($board: [ID!], $col: ID!, $cols: [String!], $val: CompareValue!) {
          boards(ids: $board) { items_page(limit: 2, query_params: { rules: [{ column_id: $col, compare_value: $val, operator: any_of }] }) {
            items { id column_values(ids: $cols) { id text } } } } }`,
        { board: [BOARDS.invoices], col: column, cols: [column], val: [hash] },
      );
      const hit = data.boards[0]?.items_page.items.find((i) => i.column_values[0]?.text === hash);
      return hit ? getInvoice(hit.id) : null;
    },

    async listOpen() {
      return (await listAll()).filter((d) => d.statusCode === "pending_pm" || d.statusCode === "pending_mgmt" || d.statusCode === "paid_awaiting_receipt");
    },

    listAll,

    async update(itemId, columnValues) {
      await client.query(
        `mutation($board: ID!, $item: ID!, $cv: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $cv) { id } }`,
        { board: BOARDS.invoices, item: itemId, cv: JSON.stringify(columnValues) },
      );
    },

    async addUpdate(itemId, body) {
      await client.query(`mutation($item: ID!, $body: String!) { create_update(item_id: $item, body: $body) { id } }`, { item: itemId, body });
    },

    async uploadFile(itemId, columnId, fileName, data, mimeType) {
      await client.uploadFile(itemId, columnId, fileName, data, mimeType);
    },

    async assetUrl(assetId) {
      const data = await client.query<{ assets: { public_url: string | null }[] }>(`query($ids: [ID!]!) { assets(ids: $ids) { public_url } }`, {
        ids: [assetId],
      });
      return data.assets[0]?.public_url ?? null;
    },

    async log(e: LogEntry) {
      const now = new Date();
      const cv: Record<string, unknown> = {
        [LOG_COLS.time]: { date: now.toISOString().slice(0, 10), time: now.toISOString().slice(11, 19) },
        [LOG_COLS.scenario]: "Vercel – workflow",
        [LOG_COLS.details]: { text: (e.details ?? "").slice(0, 2000) },
        [LOG_COLS.level]: { label: e.level },
        [LOG_COLS.type]: { label: e.type },
        [LOG_COLS.handling]: { label: e.level === "מידע" ? "לא נדרש" : "פתוח" },
      };
      if (e.relatedItemId) cv[LOG_COLS.related] = e.relatedItemId;
      if (e.sender) cv[LOG_COLS.sender] = e.sender;
      await client.query(
        `mutation($board: ID!, $name: String!, $cv: JSON!) { create_item(board_id: $board, item_name: $name, column_values: $cv) { id } }`,
        { board: BOARDS.log, name: e.title.slice(0, 255), cv: JSON.stringify(cv) },
      );
    },
  };
}
