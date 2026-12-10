import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "../config";
import { INVOICE_OUTPUT_SCHEMA, type ExtractionResult, type RawExtraction } from "./schema";
import { normalizeExtraction } from "./normalize";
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
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
  model: string;
  latencyMs: number;
}

export class ExtractionError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

/** Builds the exact Messages API request body. Shared with the Make export script. */
export function buildRequest(input: ExtractInput, model: string = CLAUDE_MODEL): Anthropic.MessageCreateParamsNonStreaming {
  const fileBlock =
    input.mediaType === "application/pdf"
      ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: input.fileBase64 } } as const)
      : ({ type: "image", source: { type: "base64", media_type: input.mediaType, data: input.fileBase64 } } as const);

  return {
    model,
    // Room for adaptive thinking + JSON for several invoices in one file.
    max_tokens: 16000,
    // The instructions are identical in every call (~half of the input) → prompt cache.
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    // Structured outputs: the API guarantees the text reply is JSON matching the schema.
    output_config: { format: { type: "json_schema", schema: INVOICE_OUTPUT_SCHEMA } },
    messages: [{ role: "user", content: [fileBlock, { type: "text", text: buildUserText(input.email, input.projects) }] }],
  };
}

export async function extractInvoices(input: ExtractInput, model: string = CLAUDE_MODEL, client = new Anthropic()): Promise<ExtractOutput> {
  const started = Date.now();
  let msg: Anthropic.Message;
  try {
    // SDK retries 408/409/429/5xx (incl. 529 overloaded) with backoff.
    msg = await client.messages.create(buildRequest(input, model), {
      maxRetries: 3,
      timeout: 300_000,
    });
  } catch (err) {
    const status = (err as { status?: number }).status;
    const isConnection = err instanceof Anthropic.APIConnectionError;
    const retryable = isConnection || status === 429 || (status !== undefined && status >= 500);
    const kind = status ?? (isConnection ? "network" : "client");
    throw new ExtractionError(`Claude API call failed (${kind}): ${(err as Error).message}`, retryable);
  }

  if (msg.stop_reason === "max_tokens") {
    throw new ExtractionError("Output truncated (max_tokens) – file probably holds too many invoices", false);
  }
  if (msg.stop_reason === "refusal") throw new ExtractionError("Model refused to process the document", false);
  const text = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let raw: RawExtraction;
  try {
    raw = JSON.parse(text) as RawExtraction;
  } catch {
    throw new ExtractionError(`Reply is not valid JSON (stop_reason=${msg.stop_reason}): ${text.slice(0, 200)}`, false);
  }
  if (!Array.isArray(raw?.documents)) throw new ExtractionError("Malformed output: documents[] missing", false);
  const result: ExtractionResult = normalizeExtraction(raw);

  return {
    result,
    usage: {
      input_tokens: msg.usage.input_tokens,
      output_tokens: msg.usage.output_tokens,
      cache_creation_input_tokens: msg.usage.cache_creation_input_tokens,
      cache_read_input_tokens: msg.usage.cache_read_input_tokens,
    },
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
