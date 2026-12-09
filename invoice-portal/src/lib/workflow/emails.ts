import { COMPANY } from "../config";
import type { InvoiceDetails } from "./types";

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const money = (n: number | null) =>
  n === null ? "—" : n.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₪";

export const heDate = (iso: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");

function layout(title: string, intro: string, rows: [string, string][], cta?: { href: string; label: string }, footer?: string) {
  const table = rows
    .map(([k, v]) => `<tr><td style="padding:6px 10px;color:#5b6475;white-space:nowrap">${esc(k)}</td><td style="padding:6px 10px;font-weight:600">${esc(v)}</td></tr>`)
    .join("");
  const button = cta
    ? `<p style="margin:24px 0"><a href="${cta.href}" style="background:#1f4e79;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:700;display:inline-block">${esc(cta.label)}</a></p>`
    : "";
  return `<!doctype html><html lang="he" dir="rtl"><body style="margin:0;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;padding:28px;border:1px solid #e6e8ee">
<div style="font-size:13px;color:#5b6475;margin-bottom:6px">${esc(COMPANY.name)}</div>
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
<p style="line-height:1.6;margin:0 0 14px">${intro}</p>
<table style="border-collapse:collapse;background:#f6f7f9;border-radius:8px;width:100%">${table}</table>
${button}
${footer ? `<p style="font-size:12px;color:#8a92a3;line-height:1.5">${footer}</p>` : ""}
</div></body></html>`;
}

const invoiceRows = (d: InvoiceDetails): [string, string][] => [
  ["ספק", d.supplierName ?? "—"],
  ["מספר חשבונית", d.invoiceNumber ?? "—"],
  ["פרויקט", d.projectName ?? "—"],
  ["תאריך חשבונית", heDate(d.invoiceDate)],
  ["סכום כולל", money(d.total)],
  ["לתשלום עד", heDate(d.dueDate)],
];

export function approvalRequestEmail(d: InvoiceDetails, stage: "pm" | "mgmt", link: string, reminder = 0) {
  const who = stage === "pm" ? "מנהל הפרויקט" : "ההנהלה";
  const prefix = reminder ? `תזכורת ${reminder}: ` : "";
  return {
    subject: `${prefix}אישור חשבונית – ${d.supplierName ?? ""} ${d.invoiceNumber ?? ""} (${money(d.total)})`,
    html: layout(
      `${prefix}חשבונית ממתינה לאישור ${who}`,
      reminder
        ? `החשבונית ממתינה לאישורך כבר כמה ימי עבודה. הקישור הקודם בוטל – יש להשתמש בקישור החדש.`
        : stage === "pm"
          ? `התקבלה חשבונית ספק עבור פרויקט שבאחריותך. נא לבדוק ולאשר או לדחות (בדחייה יש לציין סיבה).`
          : `מנהל הפרויקט אישר את החשבונית. נדרש אישור הנהלה סופי לפני תשלום.`,
      invoiceRows(d),
      { href: link, label: "לצפייה ואישור" },
      "הקישור אישי ומיועד לך בלבד. אין להעבירו.",
    ),
  };
}

export function rejectedEmail(d: InvoiceDetails, by: string, reason: string) {
  return {
    subject: `נדחתה: ${d.supplierName ?? ""} ${d.invoiceNumber ?? ""}`,
    html: layout(`חשבונית נדחתה על ידי ${by}`, `סיבת הדחייה: <b>${esc(reason)}</b>`, invoiceRows(d), undefined, "החשבונית חזרה לטיפול בסטטוס \"נדחה – חזר לטיפול\" בלוח החשבוניות."),
  };
}

export function approvedForPaymentEmail(d: InvoiceDetails) {
  return {
    subject: `מאושר לתשלום: ${d.supplierName ?? ""} ${d.invoiceNumber ?? ""} (${money(d.total)})`,
    html: layout("חשבונית אושרה סופית ומוכנה לתשלום", "החשבונית אושרה על ידי מנהל הפרויקט וההנהלה.", invoiceRows(d)),
  };
}

export function paymentNoticeEmail(d: InvoiceDetails, link: string, reminder = 0) {
  const prefix = reminder ? `תזכורת ${reminder}: ` : "";
  return {
    subject: `${prefix}אישור תשלום ובקשה לחשבונית מס קבלה – חשבונית ${d.invoiceNumber ?? ""}`,
    html: layout(
      `${prefix}אישור תשלום`,
      `שלום ${esc(d.supplierName)},<br>${
        reminder ? "טרם התקבלה חשבונית מס קבלה עבור התשלום שלהלן." : "התשלום עבור החשבונית שלהלן בוצע."
      } נבקש להעלות חשבונית מס קבלה דרך הקישור המאובטח.`,
      [
        ["מספר חשבונית", d.invoiceNumber ?? "—"],
        ["סכום ששולם", money(d.total)],
        ["תאריך תשלום", heDate(d.paymentDate)],
        ["אסמכתא", d.paymentReference ?? "—"],
      ],
      { href: link, label: "העלאת חשבונית מס קבלה" },
      "הקישור ייחודי לחשבונית זו ותקף ל-30 יום.",
    ),
  };
}

export function receiptReceivedEmail(d: InvoiceDetails) {
  return {
    subject: `התקבלה חשבונית מס קבלה – ${d.supplierName ?? ""} ${d.invoiceNumber ?? ""}`,
    html: layout("התקבלה חשבונית מס קבלה – התיק נסגר", "הספק העלה חשבונית מס קבלה והיא תויקה בפריט החשבונית.", invoiceRows(d)),
  };
}
