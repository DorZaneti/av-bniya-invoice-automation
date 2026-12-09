import { UploadForm } from "@/components/UploadForm";
import { InvalidLink, Shell } from "@/components/Shell";
import { heDate, money } from "@/lib/workflow/emails";
import { invoiceForPage } from "@/lib/workflow/server";
import { parseIsoDate, todayInIsrael } from "@/lib/validation/dates";

export const dynamic = "force-dynamic";

export default async function UploadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { invoice: d, failed } = await invoiceForPage("upload", token);
  if (failed) return <InvalidLink text="המערכת אינה זמינה כרגע. נסו שוב בעוד כמה דקות." />;
  if (!d) return <InvalidLink />;
  if (d.statusCode !== "paid_awaiting_receipt") return <InvalidLink text="חשבונית המס קבלה עבור תשלום זה כבר התקבלה. תודה!" />;
  const exp = parseIsoDate(d.uploadTokenExpires);
  if (exp && exp < todayInIsrael()) return <InvalidLink text="תוקף הקישור פג. נא לפנות להנהלת החשבונות של אב בנייה לקבלת קישור חדש." />;

  const rows: [string, string][] = [
    ["ספק", d.supplierName ?? "—"],
    ["מספר חשבונית", d.invoiceNumber ?? "—"],
    ["סכום ששולם", money(d.total)],
    ["תאריך תשלום", heDate(d.paymentDate)],
    ["אסמכתת תשלום", d.paymentReference ?? "—"],
    ["פרויקט", d.projectName ?? "—"],
  ];
  return (
    <Shell>
      <div className="card">
        <span className="chip">התשלום בוצע</span>
        <h1>העלאת חשבונית מס קבלה</h1>
        <p className="sub">התשלום שלהלן בוצע. נבקש להעלות חשבונית מס קבלה עבורו. הקישור ייחודי לחשבונית זו בלבד.</p>
        <div className="grid">
          {rows.map(([k, v]) => (
            <div className="field" key={k}>
              <div className="k">{k}</div>
              <div className={`v ${k === "סכום ששולם" ? "total" : ""}`}>{v}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="card">
        <UploadForm token={token} />
      </div>
    </Shell>
  );
}
