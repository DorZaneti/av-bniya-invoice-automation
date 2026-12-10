/**
 * monday data access used by the intake. Everything the intake needs from monday goes through this interface,
 * so the processor can be unit-tested with an in-memory fake.
 */
import type { MondayClient } from "./client";
import { BOARDS, INVOICES_GROUP, INVOICE_COLS, LINE_COLS, PROJECT_COLS, SUPPLIER_COLS, SUPPLIER_STATUS } from "./ids";
import type { ProjectRef } from "../agent/systemPrompt";

export interface ProjectRow extends ProjectRef { itemId: string }
export interface SupplierRow { itemId: string; name: string; taxId: string; paymentTerms: string | null }
export interface InvoiceRef { itemId: string; name: string; status: string | null; hasFile: boolean }
export interface NewLineItem { name: string; columnValues: Record<string, unknown> }

export interface IntakeRepo {
  listProjects(): Promise<ProjectRow[]>;
  findSupplierByTaxId(taxId: string): Promise<SupplierRow | null>;
  /** Fallback when the document has no ח.פ.: exact match after normalising (בע"מ, quotes, dashes, spaces). */
  findSupplierByName(name: string): Promise<SupplierRow | null>;
  createSupplier(name: string, taxId: string): Promise<SupplierRow>;
  findInvoiceBy(column: "dedupe_key" | "source_ref", value: string): Promise<InvoiceRef | null>;
  createInvoice(name: string, columnValues: Record<string, unknown>): Promise<string>;
  createLineItems(parentId: string, lines: NewLineItem[]): Promise<number>;
  updateInvoice(itemId: string, columnValues: Record<string, unknown>): Promise<void>;
  addUpdate(itemId: string, body: string): Promise<void>;
  attachFile(itemId: string, columnId: string, fileName: string, base64: string, mimeType: string): Promise<void>;
}

type ItemsPage = { boards: { items_page: { items: { id: string; name: string; column_values: { id: string; text: string | null }[] }[] } }[] };

const col = (item: { column_values: { id: string; text: string | null }[] }, id: string) =>
  item.column_values.find((c) => c.id === id)?.text?.trim() || null;

/** "ברזל הצפון בע\"מ" / "ברזל-הצפון" / "ברזל הצפון בעמ" → "ברזלהצפון" */
export function normalizeSupplierName(name: string): string {
  return name
    .replace(/בע["״']?מ/g, "")
    .replace(/(ltd|inc|בעמ)\.?/gi, "")
    .replace(/["'״׳\-–—.,()\s]/g, "")
    .toLowerCase();
}

export function createMondayRepo(client: MondayClient): IntakeRepo {
  async function findOne(board: string, columnId: string, value: string, cols: string[]) {
    const data = await client.query<ItemsPage>(
      `query($board: [ID!], $col: ID!, $val: CompareValue!, $cols: [String!]) {
        boards(ids: $board) { items_page(limit: 5, query_params: { rules: [{ column_id: $col, compare_value: $val, operator: any_of }] }) {
          items { id name column_values(ids: $cols) { id text } } } } }`,
      { board: [board], col: columnId, val: [value], cols },
    );
    // any_of on text can be fuzzy – confirm exact match
    return data.boards[0]?.items_page.items.find((i) => col(i, columnId) === value) ?? null;
  }

  return {
    async listProjects() {
      const data = await client.query<ItemsPage>(
        `query($board: [ID!], $cols: [String!]) { boards(ids: $board) { items_page(limit: 200) { items { id name column_values(ids: $cols) { id text } } } } }`,
        { board: [BOARDS.projects], cols: [PROJECT_COLS.code, PROJECT_COLS.site] },
      );
      return (data.boards[0]?.items_page.items ?? [])
        .map((i) => ({ itemId: i.id, name: i.name, code: col(i, PROJECT_COLS.code) ?? "", site: col(i, PROJECT_COLS.site) ?? undefined }))
        .filter((p) => p.code);
    },

    async findSupplierByName(name) {
      const data = await client.query<ItemsPage>(
        `query($board: [ID!], $cols: [String!]) { boards(ids: $board) { items_page(limit: 500) { items { id name column_values(ids: $cols) { id text } } } } }`,
        { board: [BOARDS.suppliers], cols: [SUPPLIER_COLS.taxId, SUPPLIER_COLS.terms] },
      );
      const want = normalizeSupplierName(name);
      const hit = data.boards[0]?.items_page.items.find((i) => want && normalizeSupplierName(i.name) === want);
      return hit ? { itemId: hit.id, name: hit.name, taxId: col(hit, SUPPLIER_COLS.taxId) ?? "", paymentTerms: col(hit, SUPPLIER_COLS.terms) } : null;
    },

    async findSupplierByTaxId(taxId) {
      const i = await findOne(BOARDS.suppliers, SUPPLIER_COLS.taxId, taxId, [SUPPLIER_COLS.taxId, SUPPLIER_COLS.terms]);
      return i ? { itemId: i.id, name: i.name, taxId, paymentTerms: col(i, SUPPLIER_COLS.terms) } : null;
    },

    async createSupplier(name, taxId) {
      const data = await client.query<{ create_item: { id: string } }>(
        `mutation($board: ID!, $name: String!, $cv: JSON!) { create_item(board_id: $board, item_name: $name, column_values: $cv) { id } }`,
        {
          board: BOARDS.suppliers,
          name,
          cv: JSON.stringify({ [SUPPLIER_COLS.taxId]: taxId, [SUPPLIER_COLS.status]: { label: SUPPLIER_STATUS.new } }),
        },
      );
      return { itemId: data.create_item.id, name, taxId, paymentTerms: null };
    },

    async findInvoiceBy(column, value) {
      const i = await findOne(BOARDS.invoices, column, value, [column, INVOICE_COLS.status, INVOICE_COLS.invoiceFile]);
      return i ? { itemId: i.id, name: i.name, status: col(i, INVOICE_COLS.status), hasFile: !!col(i, INVOICE_COLS.invoiceFile) } : null;
    },

    async createInvoice(name, columnValues) {
      const data = await client.query<{ create_item: { id: string } }>(
        `mutation($board: ID!, $group: String!, $name: String!, $cv: JSON!) {
          create_item(board_id: $board, group_id: $group, item_name: $name, column_values: $cv) { id } }`,
        { board: BOARDS.invoices, group: INVOICES_GROUP, name, cv: JSON.stringify(columnValues) },
      );
      return data.create_item.id;
    },

    async createLineItems(parentId, lines) {
      if (!lines.length) return 0;
      // Aliased mutations save round-trips, but monday rejects very large ones (complexity budget),
      // so long invoices go in chunks.
      const CHUNK = 5;
      for (let start = 0; start < lines.length; start += CHUNK) {
        const chunk = lines.slice(start, start + CHUNK);
        const defs = chunk.map((_, i) => `$n${i}: String!, $c${i}: JSON!`).join(", ");
        const body = chunk.map((_, i) => `l${i}: create_subitem(parent_item_id: $parent, item_name: $n${i}, column_values: $c${i}) { id }`).join("\n");
        const vars: Record<string, unknown> = { parent: parentId };
        chunk.forEach((l, i) => {
          vars[`n${i}`] = l.name.slice(0, 255) || `שורה ${start + i + 1}`;
          vars[`c${i}`] = JSON.stringify(l.columnValues);
        });
        await client.query(`mutation($parent: ID!, ${defs}) { ${body} }`, vars);
      }
      return lines.length;
    },

    async updateInvoice(itemId, columnValues) {
      await client.query(
        `mutation($board: ID!, $item: ID!, $cv: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $cv) { id } }`,
        { board: BOARDS.invoices, item: itemId, cv: JSON.stringify(columnValues) },
      );
    },

    async attachFile(itemId, columnId, fileName, base64, mimeType) {
      await client.uploadFile(itemId, columnId, fileName, Buffer.from(base64, "base64"), mimeType);
    },

    async addUpdate(itemId, body) {
      await client.query(`mutation($item: ID!, $body: String!) { create_update(item_id: $item, body: $body) { id } }`, { item: itemId, body });
    },
  };
}

export const lineColumnValues = (l: { unit: string | null; quantity: number | null; unit_price: number | null; line_total: number | null }) => {
  const cv: Record<string, unknown> = {};
  if (l.quantity !== null) cv[LINE_COLS.qty] = String(l.quantity);
  if (l.unit) cv[LINE_COLS.unit] = l.unit;
  if (l.unit_price !== null) cv[LINE_COLS.unitPrice] = String(l.unit_price);
  if (l.line_total !== null) cv[LINE_COLS.lineTotal] = String(l.line_total);
  return cv;
};
