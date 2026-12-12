import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { workflowDeps } from "@/lib/workflow/server";
import { watermarkApproved } from "@/lib/workflow/watermark";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request) {
  const expected = process.env.INTAKE_SECRET?.trim();
  const got = req.headers.get("x-intake-secret")?.trim();
  if (!expected || !got) return false;
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

const APPROVED = new Set(["pending_payment", "paid_awaiting_receipt", "paid_receipt_received", "paid_receipt_review"]);

/**
 * POST /api/watermark { itemId } (header x-intake-secret)
 * Re-creates the stamped "approved" copy (normally made automatically after management approval) –
 * e.g. if the automatic run failed and was logged.
 */
export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const { itemId } = (await req.json().catch(() => ({}))) as { itemId?: string | number };
  if (!itemId || !/^\d+$/.test(String(itemId))) return NextResponse.json({ ok: false, error: "itemId required" }, { status: 400 });
  const deps = workflowDeps();
  const d = await deps.store.getInvoice(String(itemId));
  if (!d) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
  if (!d.statusCode || !APPROVED.has(d.statusCode)) return NextResponse.json({ ok: false, error: `not approved by management (${d.statusLabel})` }, { status: 409 });
  const r = await watermarkApproved(deps, String(itemId));
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
