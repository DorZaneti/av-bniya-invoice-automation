import { ApprovalForm } from "@/components/ApprovalForm";
import { InvoiceSummary, LineItems } from "@/components/InvoiceSummary";
import { InvalidLink, Shell } from "@/components/Shell";
import { stageOf } from "@/lib/workflow/actions";
import { invoiceForPage } from "@/lib/workflow/server";

export const dynamic = "force-dynamic";

export default async function ApprovePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { invoice: d, failed } = await invoiceForPage("approval", token);
  if (failed) return <InvalidLink text="המערכת אינה זמינה כרגע. נסו שוב בעוד כמה דקות." />;
  if (!d) return <InvalidLink />;
  const stage = stageOf(d);
  if (!stage) return <InvalidLink text={`ההחלטה על חשבונית זו כבר התקבלה. הסטטוס הנוכחי: ${d.statusLabel}.`} />;
  const stageLabel = stage === "pm" ? "מנהל פרויקט" : "הנהלה";

  return (
    <Shell>
      <div className="card">
        <span className="chip">ממתין לאישור {stageLabel}</span>
        <h1>{d.supplierName ?? "ספק"} – חשבונית {d.invoiceNumber ?? ""}</h1>
        <p className="sub">
          {stage === "pm" ? "נא לוודא שהחשבונית תואמת לעבודה שבוצעה בפרויקט." : "מנהל הפרויקט אישר. נדרש אישור הנהלה סופי לפני תשלום."}{" "}
          {d.invoiceAssetId && <a className="link" data-file-link href={`/api/file/${token}`} target="_blank" rel="noreferrer">צפייה בקובץ החשבונית ↗</a>}
        </p>
        <InvoiceSummary d={d} />
      </div>
      {d.lineItems.length > 0 && (
        <div className="card">
          <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>שורות פירוט</h2>
          <LineItems d={d} />
        </div>
      )}
      {d.notes && (
        <div className="card">
          <h2 style={{ fontSize: 16, margin: "0 0 10px" }}>הערות מערכת</h2>
          <div className="notes">{d.notes}</div>
        </div>
      )}
      <div className="card">
        <ApprovalForm token={token} stageLabel={stageLabel} />
      </div>
    </Shell>
  );
}
