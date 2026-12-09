import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { onPaid } from "@/lib/workflow/actions";
import { workflowDeps } from "@/lib/workflow/server";
import { syncDashboardItem } from "@/lib/workflow/dashboard";
import { INVOICE_COLS } from "@/lib/monday/ids";
import { STATUS_LABELS } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function keyOk(req: Request) {
  const expected = process.env.MONDAY_WEBHOOK_SECRET?.trim();
  const got = new URL(req.url).searchParams.get("key")?.trim();
  if (!expected || !got) return false;
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/monday/webhook?key=…  – monday "status column changed" webhook on the invoices board.
 * Every status change refreshes the item's dashboard columns. When accounts set the status to
 * "שולם – ממתין לחשבונית מס קבלה", the supplier gets the payment confirmation + a secure upload link.
 * Duplicate deliveries are ignored (onPaid is idempotent).
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    challenge?: string;
    event?: { pulseId?: number; columnId?: string; value?: { label?: { text?: string } } };
  };
  if (body.challenge) return NextResponse.json({ challenge: body.challenge }); // registration handshake
  if (!keyOk(req)) return NextResponse.json({ ok: false }, { status: 401 });

  const e = body.event;
  if (!e?.pulseId || e.columnId !== INVOICE_COLS.status) return NextResponse.json({ ok: true, ignored: "not a status change" });
  const deps = workflowDeps();
  if (e.value?.label?.text !== STATUS_LABELS.paid_awaiting_receipt) {
    const synced = await syncDashboardItem(deps, String(e.pulseId));
    return NextResponse.json({ ok: true, dashboardSynced: synced });
  }

  try {
    const r = await onPaid(deps, String(e.pulseId));
    await syncDashboardItem(deps, String(e.pulseId));
    return NextResponse.json({ ok: true, ...r });
  } catch (err) {
    await deps.store.log({ title: "כשל בטיפול בסימון שולם", level: "שגיאה", type: "כשל API", details: (err as Error).message, relatedItemId: String(e.pulseId) }).catch(() => {});
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 }); // monday retries
  }
}
