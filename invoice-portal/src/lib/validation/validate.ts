import {
  ALLOCATION_THRESHOLD, COMPANY, DEFAULT_PAYMENT_TERMS, MAX_INVOICE_AGE_DAYS, MONEY_TOLERANCE,
  STATUS_LABELS, VAT_RATE, type StatusCode,
} from "../config";
import type { ExtractedDocument, Field } from "../agent/schema";
import { isValidIsraeliTaxId, normalizeTaxId } from "./taxId";
import { computeDueDate, daysBetween, parseIsoDate, toIso, todayInIsrael } from "./dates";

/** What the validator needs to know about the outside world (monday). Injected, so it is testable. */
export interface ValidationContext {
  today?: Date;
  /** Supplier found in monday by tax ID (or name), or null if unknown. */
  supplier: { itemId: string; name: string; paymentTerms: string | null } | null;
  /** Item ID of an existing invoice with the same supplier tax ID + number, or null. */
  duplicateOfItemId: string | null;
  /** Item ID of the original invoice a tax-invoice-receipt settles (receipt route only). */
  matchedInvoiceItemId?: string | null;
  /** The supplier was matched by name because the document has no ח.פ. */
  supplierMatchedByName?: boolean;
}

export type Route = "invoice" | "tax_receipt";

export interface Decision {
  route: Route;
  status: StatusCode;
  statusLabel: string;
  /** Problems that forced manual review (Hebrew). */
  blocking: string[];
  /** Things worth knowing that do not stop the flow (Hebrew). */
  warnings: string[];
  createSupplier: boolean;
  dueDate: string | null;
  paymentTermsUsed: string | null;
  aiScore: number;
  normalized: {
    supplierTaxId: string | null;
    invoiceNumber: string | null;
    invoiceNumberKey: string | null;
    invoiceDate: string | null;
  };
}

const near = (a: number, b: number) => Math.abs(a - b) <= MONEY_TOLERANCE;
const fmt = (n: number) => n.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₪";

/** Key used for duplicate detection: trimmed, no spaces, upper-case, leading zeros removed. */
export function invoiceNumberKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const k = raw.replace(/\s/g, "").toUpperCase().replace(/^0+(?=.)/, "");
  return k || null;
}

const SCORE = { clear: 1, uncertain: 0.5, missing: 0 } as const;

/** 0–1 score over the fields that matter for payment. Stored in monday as "ביטחון AI". */
export function aiScore(doc: ExtractedDocument): number {
  const fields: Field<unknown>[] = [
    doc.supplier_tax_id, doc.invoice_number, doc.invoice_date, doc.total_amount, doc.amount_before_vat, doc.vat_amount,
  ];
  const s = fields.reduce((acc, f) => acc + SCORE[f.status], 0) / fields.length;
  return Math.round(s * 100) / 100;
}

/** True when the value is usable: printed and readable. */
const ok = <T>(f: Field<T>): f is Field<T> & { value: T } => f.status === "clear" && f.value !== null;

export function validateDocument(doc: ExtractedDocument, ctx: ValidationContext): Decision {
  const today = ctx.today ?? todayInIsrael();
  const blocking: string[] = [];
  const warnings: string[] = [];
  const route: Route = doc.doc_type === "tax_invoice_receipt" || doc.doc_type === "receipt" ? "tax_receipt" : "invoice";

  const supplierTaxId = normalizeTaxId(doc.supplier_tax_id.value);
  const invoiceDate = parseIsoDate(doc.invoice_date.value);

  // ---------- 1. Document type ----------
  if (doc.doc_type === "other") {
    const title = doc.doc_type_evidence ?? "סוג לא ידוע";
    blocking.push(/זיכוי/.test(title)
      ? "חשבונית זיכוי – לא עוברת אישור לתשלום; יש לקזז ידנית מול החשבונית המקורית"
      : `המסמך אינו חשבונית ספק (${title})`);
  }
  if (doc.doc_type === "unreadable") blocking.push("המסמך לא קריא");
  if (doc.is_copy) warnings.push("המסמך מסומן כהעתק");

  // ---------- 2. Required fields: missing or uncertain ----------
  const required: [string, Field<unknown>][] = [
    ["מספר חשבונית", doc.invoice_number],
    ["תאריך חשבונית", doc.invoice_date],
    ["סכום כולל", doc.total_amount],
  ];
  if (doc.doc_type === "tax_invoice" || doc.doc_type === "tax_invoice_receipt") {
    required.push(["סכום לפני מע\"מ", doc.amount_before_vat], ["סכום מע\"מ", doc.vat_amount]);
  }
  if (route === "tax_receipt") required.push(["מספר החשבונית המקורית", doc.referenced_invoice_number]);

  for (const [label, f] of required) {
    if (f.status === "missing" || f.value === null) blocking.push(`חסר ${label}`);
    else if (f.status === "uncertain") blocking.push(`${label} לא ודאי (${f.evidence ?? "?"})`);
  }

  // Supplier: tax ID is the matching key; a name alone is not enough.
  if (!supplierTaxId) {
    // A tax document without the supplier's ID is not valid, even when we recognise the name.
    blocking.push(
      ctx.supplierMatchedByName && ctx.supplier
        ? `חסר ח.פ. ספק בחשבונית – שויך לפי שם ל"${ctx.supplier.name}"; יש לבקש מהספק חשבונית תקינה`
        : doc.supplier_name.value ? `חסר ח.פ. ספק (שם: ${doc.supplier_name.value})` : "לא זוהה ספק",
    );
  } else if (doc.supplier_tax_id.status === "uncertain") {
    blocking.push(`ח.פ. ספק לא ודאי (${doc.supplier_tax_id.evidence ?? supplierTaxId})`);
  } else if (!isValidIsraeliTaxId(supplierTaxId)) {
    blocking.push(`ח.פ. ספק לא תקין – ספרת ביקורת שגויה (${supplierTaxId})`);
  }

  // ---------- 3. Addressed to us ----------
  const customerId = normalizeTaxId(doc.customer_tax_id.value);
  if (customerId && customerId !== COMPANY.taxId) blocking.push(`החשבונית ממוענת לח.פ. אחר (${customerId})`);
  else if (!customerId) warnings.push("לא מופיע ח.פ. של אב בנייה בחשבונית");

  // ---------- 4. Arithmetic (only on values that were printed) ----------
  const before = ok(doc.amount_before_vat) ? doc.amount_before_vat.value : null;
  const vat = ok(doc.vat_amount) ? doc.vat_amount.value : null;
  const total = ok(doc.total_amount) ? doc.total_amount.value : null;
  if (before !== null && vat !== null && total !== null && !near(before + vat, total)) {
    blocking.push(`סכום לפני מע"מ + מע"מ (${fmt(before + vat)}) לא שווה לסכום הכולל (${fmt(total)})`);
  }
  // Foreign currency: amounts, VAT and the allocation rules are all ILS-based – a person must handle it.
  const currency = (doc.currency.value ?? "").trim().toUpperCase();
  const foreign = !!currency && !/^(ILS|NIS|₪|ש"ח|ש״ח|שח)$/.test(currency);
  if (foreign) blocking.push(`החשבונית במטבע זר (${doc.currency.value}) – נדרש טיפול ידני`);
  // No VAT on a transaction invoice / receipt = typically an exempt dealer (עוסק פטור), who may not charge VAT.
  const exemptDealer = !foreign && vat === 0 && (doc.doc_type === "transaction_invoice" || doc.doc_type === "receipt");
  if (exemptDealer) warnings.push('ללא מע"מ – כנראה עוסק פטור; לוודא את סטטוס הספק');
  if (before !== null && vat !== null && !exemptDealer && !near(before * VAT_RATE, vat)) {
    blocking.push(`המע"מ (${fmt(vat)}) אינו ${VAT_RATE * 100}% מהסכום לפני מע"מ (צפוי ${fmt(before * VAT_RATE)})`);
  }
  const lineTotals = doc.line_items.map((l) => l.line_total).filter((x): x is number => typeof x === "number");
  if (before !== null && lineTotals.length === doc.line_items.length && lineTotals.length > 0) {
    const sum = lineTotals.reduce((a, b) => a + b, 0);
    if (!near(sum, before)) blocking.push(`סכום שורות הפירוט (${fmt(sum)}) לא שווה לסכום לפני מע"מ (${fmt(before)})`);
  }
  for (const [i, l] of doc.line_items.entries()) {
    if (l.quantity !== null && l.unit_price !== null && l.line_total !== null && !near(l.quantity * l.unit_price, l.line_total)) {
      warnings.push(`שורה ${i + 1}: כמות × מחיר לא שווה לסה"כ השורה`);
    }
  }

  // ---------- 5. Allocation number (Israel Invoices) ----------
  // Required on tax invoices (and tax-invoice-receipts) above the threshold. A transaction invoice is not
  // a tax document, so its allocation number is checked when the tax-invoice-receipt arrives.
  const needsAllocation = (doc.doc_type === "tax_invoice" || doc.doc_type === "tax_invoice_receipt") && before !== null && before > ALLOCATION_THRESHOLD;
  const alloc = doc.allocation_number.value?.replace(/\D/g, "") ?? "";
  if (needsAllocation && !alloc) {
    blocking.push(`חסר מספר הקצאה – חובה מעל ${ALLOCATION_THRESHOLD.toLocaleString("he-IL")} ₪ לפני מע"מ (ללא מספר אין קיזוז מע"מ)`);
  } else if (needsAllocation && doc.allocation_number.status === "uncertain") {
    blocking.push(`מספר הקצאה לא ודאי (${doc.allocation_number.evidence ?? alloc})`);
  } else if (alloc && alloc.length !== 9) {
    // allocation numbers are 9 digits: any other length is a misprint or a misreading – no VAT offset with it
    (needsAllocation ? blocking : warnings).push(`מספר הקצאה לא תקין – ${alloc.length} ספרות במקום 9 (${alloc})`);
  }
  if (doc.doc_type === "transaction_invoice" && !foreign) warnings.push("חשבונית עסקה – יש לקבל חשבונית מס קבלה לאחר התשלום");

  // ---------- 6. Dates ----------
  if (invoiceDate) {
    if (invoiceDate > today) blocking.push(`תאריך החשבונית עתידי (${toIso(invoiceDate)})`);
    else if (daysBetween(invoiceDate, today) > MAX_INVOICE_AGE_DAYS) blocking.push(`החשבונית ישנה מ-${MAX_INVOICE_AGE_DAYS} יום (${toIso(invoiceDate)})`);
  } else if (doc.invoice_date.value) {
    blocking.push(`תאריך לא תקין (${doc.invoice_date.value})`);
  }

  // ---------- 7. Supplier & due date ----------
  // Open a supplier card only for a genuine supplier invoice addressed to us with a valid ח.פ. –
  // a quote, a wrong-recipient invoice or a mistyped ID must not pollute the suppliers board.
  const createSupplier =
    route === "invoice" && !ctx.supplier && !!supplierTaxId && isValidIsraeliTaxId(supplierTaxId) &&
    doc.doc_type !== "other" && doc.doc_type !== "unreadable" && !(customerId && customerId !== COMPANY.taxId);
  if (createSupplier) warnings.push(`ספק חדש: ${doc.supplier_name.value ?? supplierTaxId} – נפתח בלוח הספקים להשלמת פרטים`);
  let paymentTermsUsed: string | null = ctx.supplier?.paymentTerms ?? null;
  if (route === "invoice" && !paymentTermsUsed && !ctx.supplier && !createSupplier) {
    // unknown supplier we are not creating (blocked): still compute a provisional due date
    paymentTermsUsed = DEFAULT_PAYMENT_TERMS;
  } else if (route === "invoice" && !paymentTermsUsed) {
    paymentTermsUsed = DEFAULT_PAYMENT_TERMS;
    warnings.push(`לספק אין תנאי תשלום – חושב לפי ברירת מחדל ${DEFAULT_PAYMENT_TERMS}`);
  }
  let dueDate: string | null = null;
  // no due date for documents we will never pay as-is (quote, credit note, someone else's invoice) –
  // otherwise they would inflate the "to pay" figures on the management dashboard
  // (a foreign-currency amount would also corrupt the ₪ totals on the dashboard)
  const payable = doc.doc_type !== "other" && doc.doc_type !== "unreadable" && !(customerId && customerId !== COMPANY.taxId) && !foreign;
  if (route === "invoice" && invoiceDate && paymentTermsUsed && payable) {
    const d = computeDueDate(invoiceDate, paymentTermsUsed);
    if (d) dueDate = toIso(d);
    else warnings.push(`תנאי תשלום לא מוכרים: "${paymentTermsUsed}" – יש להזין תאריך יעד ידנית`);
  }

  // ---------- 8. Status decision ----------
  let status: StatusCode;
  if (route === "tax_receipt") {
    if (!ctx.matchedInvoiceItemId) blocking.push("לא נמצאה חשבונית מקורית תואמת לחשבונית המס קבלה");
    status = blocking.length ? "manual_review" : "paid_receipt_received";
  } else if (ctx.duplicateOfItemId) {
    status = "duplicate";
  } else if (blocking.length) {
    status = "manual_review";
  } else if (!doc.project.code || doc.project.status !== "clear") {
    status = "manual_project";
    warnings.push(doc.project.raw_text ? `פרויקט לא זוהה בוודאות: "${doc.project.raw_text}"` : "לא מופיע פרויקט בחשבונית");
  } else {
    status = "pending_pm";
  }
  if (status === "manual_review" && !doc.project.code) warnings.push("בנוסף: לא זוהה פרויקט");
  if (doc.project.source === "email" && doc.project.code) warnings.push(`הפרויקט זוהה מתוך המייל ולא מהחשבונית ("${doc.project.raw_text}")`);
  for (const issue of doc.issues) warnings.push(`AI: ${issue}`);

  return {
    route,
    status,
    statusLabel: STATUS_LABELS[status],
    blocking,
    warnings,
    createSupplier,
    dueDate,
    paymentTermsUsed: route === "invoice" ? paymentTermsUsed : null,
    aiScore: aiScore(doc),
    normalized: {
      supplierTaxId,
      invoiceNumber: doc.invoice_number.value?.trim() ?? null,
      invoiceNumberKey: invoiceNumberKey(doc.invoice_number.value),
      invoiceDate: invoiceDate ? toIso(invoiceDate) : null,
    },
  };
}

/** Text for the monday "הערות וחריגות" column. */
export function reviewNotes(d: Decision): string {
  const parts: string[] = [];
  if (d.blocking.length) parts.push("⛔ חוסם:\n" + d.blocking.map((b) => `• ${b}`).join("\n"));
  if (d.warnings.length) parts.push("ℹ️ לידיעה:\n" + d.warnings.map((w) => `• ${w}`).join("\n"));
  return parts.join("\n\n");
}
