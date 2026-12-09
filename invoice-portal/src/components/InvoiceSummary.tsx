import { heDate, money } from "@/lib/workflow/emails";
import type { InvoiceDetails } from "@/lib/workflow/types";

export function InvoiceSummary({ d }: { d: InvoiceDetails }) {
  const fields: [string, string, string?][] = [
    ["ספק", d.supplierName ?? "—"],
    ["מספר חשבונית", d.invoiceNumber ?? "—"],
    ["פרויקט", d.projectName ?? "—"],
    ["תאריך חשבונית", heDate(d.invoiceDate)],
    ["לפני מע\"מ", money(d.beforeVat)],
    ["מע\"מ", money(d.vat)],
    ["סכום כולל", money(d.total), "total"],
    ["לתשלום עד", heDate(d.dueDate)],
    ["מספר הקצאה", d.allocationNumber ?? "—"],
  ];
  return (
    <div className="grid">
      {fields.map(([k, v, cls]) => (
        <div className="field" key={k}>
          <div className="k">{k}</div>
          <div className={`v ${cls ?? ""}`}>{v}</div>
        </div>
      ))}
    </div>
  );
}

export function LineItems({ d }: { d: InvoiceDetails }) {
  if (!d.lineItems.length) return null;
  return (
    <table className="lines">
      <thead>
        <tr><th>תיאור</th><th className="n">כמות</th><th className="n">מחיר יחידה</th><th className="n">סה&quot;כ</th></tr>
      </thead>
      <tbody>
        {d.lineItems.map((l, i) => (
          <tr key={i}>
            <td>{l.description}</td>
            <td className="n">{l.quantity ?? "—"} {l.unit ?? ""}</td>
            <td className="n">{money(l.unitPrice)}</td>
            <td className="n">{money(l.lineTotal)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
