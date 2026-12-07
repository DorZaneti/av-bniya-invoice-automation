import { NextResponse } from "next/server";
import { CLAUDE_MODEL } from "@/lib/config";

export const dynamic = "force-dynamic";

/** GET /api/health – shows which settings are present (never their values). */
export function GET() {
  const has = (k: string) => Boolean(process.env[k]);
  return NextResponse.json({
    ok: has("ANTHROPIC_API_KEY") && has("MONDAY_API_TOKEN") && has("INTAKE_SECRET"),
    model: CLAUDE_MODEL,
    env: { ANTHROPIC_API_KEY: has("ANTHROPIC_API_KEY"), MONDAY_API_TOKEN: has("MONDAY_API_TOKEN"), INTAKE_SECRET: has("INTAKE_SECRET") },
  });
}
