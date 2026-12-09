import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { requestApproval, WorkflowError } from "@/lib/workflow/actions";
import { workflowDeps } from "@/lib/workflow/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(req: Request) {
  const expected = process.env.INTAKE_SECRET?.trim();
  const got = req.headers.get("x-intake-secret")?.trim();
  if (!expected || !got) return false;
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/approvals/request { itemId } (header x-intake-secret)
 * (Re)sends the approval link for an invoice that is waiting for PM / management approval –
 * e.g. after a manual project assignment, or when an approver lost the email.
 */
export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const { itemId } = (await req.json().catch(() => ({}))) as { itemId?: string | number };
  if (!itemId || !/^\d+$/.test(String(itemId))) return NextResponse.json({ ok: false, error: "itemId required" }, { status: 400 });
  try {
    const r = await requestApproval(workflowDeps(), String(itemId));
    return NextResponse.json({ ok: true, ...r });
  } catch (err) {
    if (err instanceof WorkflowError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
