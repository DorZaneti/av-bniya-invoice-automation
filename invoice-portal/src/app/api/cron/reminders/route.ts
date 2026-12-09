import { NextResponse } from "next/server";
import { runReminders } from "@/lib/workflow/actions";
import { workflowDeps } from "@/lib/workflow/server";
import { refreshDashboard } from "@/lib/workflow/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** GET /api/cron/reminders – Vercel Cron, Sun–Thu 08:00 Israel. Protected by CRON_SECRET. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ ok: false }, { status: 401 });
  const deps = workflowDeps();
  const reminders = await runReminders(deps);
  // after reminders, so the dashboard reflects today's state (deadlines passed, month rolled over)
  const dashboard = await refreshDashboard(deps).catch((err: Error) => ({ error: err.message }));
  return NextResponse.json({ ok: true, ...reminders, dashboard });
}
