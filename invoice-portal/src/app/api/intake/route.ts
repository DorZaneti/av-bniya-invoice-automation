import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ExtractionError, extractInvoices, mediaTypeFromFileName } from "@/lib/agent/extract";
import { extractWithCascade } from "@/lib/agent/cascade";
import { todayInIsrael } from "@/lib/validation/dates";
import { createMondayClient, MondayError } from "@/lib/monday/client";
import { createMondayRepo } from "@/lib/monday/repo";
import { processAttachment, type IntakeRequest } from "@/lib/intake/process";
import { extractEmail, toIsoOrUndefined } from "@/lib/intake/normalizeEmail";
import { requestApproval } from "@/lib/workflow/actions";
import { workflowDeps } from "@/lib/workflow/server";
import { syncDashboardItem } from "@/lib/workflow/dashboard";

export const runtime = "nodejs";
const SIGNATURE_IMAGE_MAX_BYTES = 15_000;

export const maxDuration = 300; // Claude on a multi-page PDF can take a while
export const dynamic = "force-dynamic";

const MAX_FILE_BYTES = 3.5 * 1024 * 1024; // Vercel request body limit is 4.5 MB incl. base64 overhead

function fail(status: number, stage: string, error: string, retryable: boolean) {
  return NextResponse.json({ ok: false, stage, error, retryable }, { status });
}

function authorized(req: Request): boolean {
  // trim(): a secret pasted into the Vercel UI or a .env file often carries a trailing space/newline
  const expected = process.env.INTAKE_SECRET?.trim();
  const got = req.headers.get("x-intake-secret")?.trim();
  if (!expected || !got) return false;
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/intake  (called by Make, once per email attachment)
 * Header: x-intake-secret
 * Body:   { messageId, from, subject?, body?, receivedAt?, attachmentIndex, fileName, mimeType?, fileBase64 }
 *
 * 200 → { ok: true, documents: [...] }       Make uploads the file to each documents[].itemId / fileColumn
 * 4xx → { ok: false, retryable: false }      bad input – Make logs it, no retry
 * 503 → { ok: false, retryable: true }       Claude / monday temporarily unavailable – Make retries
 */
export async function POST(req: Request) {
  if (!authorized(req)) return fail(401, "auth", "unauthorized", false);

  let body: Partial<IntakeRequest> & { mimeType?: string };
  try {
    body = await req.json();
  } catch {
    return fail(400, "input", "body is not valid JSON", false);
  }

  const missing = (["messageId", "from", "fileName", "fileBase64"] as const).filter((k) => !body[k]);
  if (missing.length) return fail(400, "input", `missing fields: ${missing.join(", ")}`, false);

  const mediaType = mediaTypeFromFileName(body.fileName!) ?? (body.mimeType && mediaTypeFromFileName(`x.${body.mimeType.split("/")[1]}`));
  if (!mediaType) return fail(415, "input", `unsupported file type: ${body.fileName}`, false);

  const fileBase64 = body.fileBase64!.replace(/^data:[^;]+;base64,/, "");
  if ((fileBase64.length * 3) / 4 > MAX_FILE_BYTES) return fail(413, "input", "file larger than 3.5 MB", false);

  // A tiny image is almost always an email-signature logo or icon, not an invoice – skip it quietly.
  if (mediaType.startsWith("image/") && (fileBase64.length * 3) / 4 < SIGNATURE_IMAGE_MAX_BYTES) {
    return NextResponse.json({ ok: true, ignored: "small image – probably an email signature or logo", documents: [] });
  }

  const request: IntakeRequest = {
    // monday text columns strip anything that looks like an HTML tag, so "<id@host>" would be stored as "".
    messageId: String(body.messageId).trim().replace(/^<|>$/g, "").replace(/[<>]/g, ""),
    from: extractEmail(String(body.from)),
    subject: body.subject ?? "",
    body: body.body ?? "",
    receivedAt: toIsoOrUndefined(body.receivedAt),
    attachmentIndex: Number(body.attachmentIndex ?? 0),
    fileName: body.fileName!,
    mediaType,
    fileBase64,
  };

  try {
    const repo = createMondayRepo(createMondayClient());
    const wf = workflowDeps();
    const result = await processAttachment(request, {
      repo,
      extract: (input) => extractWithCascade(input, extractInvoices, { today: todayInIsrael() }),
      onPendingApproval: async (itemId) => {
        await requestApproval(wf, itemId);
      },
    });
    // fill the management-dashboard columns for the new items (never fails the intake)
    for (const itemId of new Set(result.documents.map((d) => d.itemId).filter(Boolean))) await syncDashboardItem(wf, itemId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ExtractionError) return fail(err.retryable ? 503 : 422, "extraction", err.message, err.retryable);
    if (err instanceof MondayError) return fail(err.retryable ? 503 : 502, "monday", err.message, err.retryable);
    console.error("intake failed", err);
    return fail(500, "unknown", (err as Error).message, true);
  }
}
