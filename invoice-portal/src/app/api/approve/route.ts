import { after, NextResponse } from "next/server";
import { decide, WorkflowError } from "@/lib/workflow/actions";
import { invoiceByToken, workflowDeps } from "@/lib/workflow/server";
import { syncDashboardItem } from "@/lib/workflow/dashboard";
import { watermarkApproved } from "@/lib/workflow/watermark";
import { STATUS_LABELS } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/approve  { token, decision: "approve" | "reject", reason? } – called by the approval page. */
export async function POST(req: Request) {
  let body: { token?: string; decision?: string; reason?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "בקשה לא תקינה" }, { status: 400 });
  }
  if (body.decision !== "approve" && body.decision !== "reject") return NextResponse.json({ ok: false, error: "החלטה לא תקינה" }, { status: 400 });
  const deps = workflowDeps();
  const invoice = await invoiceByToken(deps, "approval", body.token);
  if (!invoice) return NextResponse.json({ ok: false, error: "הקישור אינו תקף, פג תוקפו או שכבר נעשה בו שימוש" }, { status: 404 });
  try {
    const r = await decide(deps, invoice, body.decision, body.reason);
    await syncDashboardItem(deps, invoice.itemId);
    // bonus: stamped "approved" copy after management's final approval – in the background, never blocks the answer
    if (r.status === STATUS_LABELS.pending_payment) after(() => watermarkApproved(deps, invoice.itemId).then(() => undefined));
    return NextResponse.json({ ok: true, status: r.status });
  } catch (err) {
    if (err instanceof WorkflowError) return NextResponse.json({ ok: false, error: err.userMessage }, { status: err.status });
    console.error("approve failed", err);
    await deps.store.log({ title: `כשל בשמירת החלטה: ${invoice.name}`, level: "שגיאה", type: "כשל API", details: (err as Error).message, relatedItemId: invoice.itemId }).catch(() => {});
    return NextResponse.json({ ok: false, error: "אירעה שגיאה בשמירה. נסה שוב בעוד דקה." }, { status: 500 });
  }
}
