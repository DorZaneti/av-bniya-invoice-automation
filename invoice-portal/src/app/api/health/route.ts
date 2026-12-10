import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { AI, CLAUDE_MODEL, CLAUDE_MODEL_FAST } from "@/lib/config";

export const dynamic = "force-dynamic";

/** GET /api/health – shows which settings are present (never their values). */
export function GET() {
  const has = (k: string) => Boolean(process.env[k]);
  return NextResponse.json({
    ok: has("ANTHROPIC_API_KEY") && has("MONDAY_API_TOKEN") && has("INTAKE_SECRET"),
    model: CLAUDE_MODEL,
    modelFast: CLAUDE_MODEL_FAST,
    aiMode: AI.mode,
    aiSampleRate: AI.sampleRate,
    aiHighAmountIls: AI.highAmountIls,
    // First 8 hex chars of sha256(secret): lets you compare with your local copy without exposing it.
    intakeSecretFingerprint: process.env.INTAKE_SECRET
      ? createHash("sha256").update(process.env.INTAKE_SECRET.trim()).digest("hex").slice(0, 8)
      : null,
    env: { ANTHROPIC_API_KEY: has("ANTHROPIC_API_KEY"), MONDAY_API_TOKEN: has("MONDAY_API_TOKEN"), INTAKE_SECRET: has("INTAKE_SECRET") },
  });
}
