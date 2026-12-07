import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "../config";
import { RECORD_INVOICES_TOOL, type ExtractionResult } from "./schema";
import { SYSTEM_PROMPT, buildUserText, type EmailContext, type ProjectRef } from "./systemPrompt";

export type SupportedMediaType = "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | "image/gif";

export interface ExtractInput {
  fileBase64: string;
  mediaType: SupportedMediaType;
  email: EmailContext;
  projects: ProjectRef[];
}

export interface ExtractOutput {
  result: ExtractionResult;
  usage: { input_tokens: number; output_tokens: number };
  model: string;
  latencyMs: number;
}

export class ExtractionError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

/** Builds the exact Messages API request body. Shared with the Make export script. */
export function buildRequest(input: ExtractInput) {
  const fileBlock =
    input.mediaType === "application/pdf"
      ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: input.fileBase64 } } as const)
      : ({ type: "image", source: { type: "base64", media_type: input.mediaType, data: input.fileBase64 } } as const);

  return {
    model: CLAUDE_MODEL,
    max_tokens: 4096,
    temperature: 0,
    system: SYSTEM_PROMPT,
    tools: [RECORD_INVOICES_TOOL],
    tool_choice: { type: "tool", name: RECORD_INVOICES_TOOL.name },
    messages: [{ role: "user", content: [fileBlock, { type: "text", text: buildUserText(input.email, input.projects) }] }],
  };
}

export async function extractInvoices(input: ExtractInput, client = new Anthropic()): Promise<ExtractOutput> {
  const started = Date.now();
  let msg: Anthropic.Message;
  try {
    // SDK retries 408/409/429/5xx (incl. 529 overloaded) with backoff.
    msg = await client.messages.create(buildRequest(input) as unknown as Anthropic.MessageCreateParamsNonStreaming, {
      maxRetries: 3,
      timeout: 120_000,
    });
  } catch (err) {
    const status = (err as { status?: number }).status;
    const isConnection = err instanceof Anthropic.APIConnectionError;
    const retryable = isConnection || status === 429 || (status !== undefined && status >= 500);
    const kind = status ?? (isConnection ? "network" : "client");
    throw new ExtractionError(`Claude API call failed (${kind}): ${(err as Error).message}`, retryable);
  }

  const toolUse = msg.content.find((b) => b.type === "tool_use" && b.name === RECORD_INVOICES_TOOL.name);
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new ExtractionError(`Model did not call ${RECORD_INVOICES_TOOL.name} (stop_reason=${msg.stop_reason})`, false);
  }
  if (msg.stop_reason === "max_tokens") {
    throw new ExtractionError("Output truncated (max_tokens) – file probably holds too many invoices", false);
  }
  const result = toolUse.input as ExtractionResult;
  if (!Array.isArray(result?.documents)) throw new ExtractionError("Malformed tool input: documents[] missing", false);

  return {
    result,
    usage: { input_tokens: msg.usage.input_tokens, output_tokens: msg.usage.output_tokens },
    model: msg.model,
    latencyMs: Date.now() - started,
  };
}

export function mediaTypeFromFileName(name: string): SupportedMediaType | null {
  const ext = name.toLowerCase().split(".").pop();
  return (
    ({ pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" } as const)[
      ext as "pdf"
    ] ?? null
  );
}
