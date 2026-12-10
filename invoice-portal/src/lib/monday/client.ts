/** Minimal monday GraphQL client (server-side only – the token never reaches a browser). */

export class MondayError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly details?: unknown) {
    super(message);
  }
}

export interface MondayClient {
  query<T = unknown>(query: string, variables?: Record<string, unknown>): Promise<T>;
  /** Upload a file into a file column (monday /v2/file, GraphQL multipart). Returns the asset id. */
  uploadFile(itemId: string, columnId: string, fileName: string, data: Buffer, mimeType: string): Promise<string>;
}

export function createMondayClient(token = process.env.MONDAY_API_TOKEN, fetchImpl: typeof fetch = fetch): MondayClient {
  if (!token) throw new MondayError("MONDAY_API_TOKEN is not set", false);
  return {
    async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
      let lastErr: unknown;
      let waitMs = 0;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, waitMs || 1000 * 2 ** attempt));
        waitMs = 0;
        let res: Response;
        try {
          res = await fetchImpl("https://api.monday.com/v2", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: token },
            body: JSON.stringify({ query, variables }),
          });
        } catch (err) {
          lastErr = err;
          continue; // network error → retry
        }
        type GqlError = { message: string; extensions?: { code?: string; retry_in_seconds?: number } };
        const json = (await res.json().catch(() => ({}))) as { data?: T; errors?: GqlError[]; error_message?: string };
        // monday's per-minute complexity budget is shared by everything using the account (this app, Make…).
        // It tells us how long to wait – honour it instead of a short fixed back-off.
        const retryIn = Math.max(0, ...(json.errors ?? []).map((e) => e.extensions?.retry_in_seconds ?? 0));
        if (res.status === 429 || res.status >= 500) {
          lastErr = new MondayError(`monday HTTP ${res.status} (rate limit / unavailable)`, true);
          waitMs = retryIn ? Math.min(retryIn + 1, 30) * 1000 : 0;
          continue;
        }
        if (json.errors?.length || json.error_message) {
          const msg = json.errors?.map((e) => e.message).join("; ") ?? json.error_message ?? "unknown";
          const rateLimited = json.errors?.some((e) => /COMPLEXITY|RATE_LIMIT|BUDGET/i.test(e.extensions?.code ?? "") || /budget|rate limit/i.test(e.message));
          if (rateLimited) {
            lastErr = new MondayError(`monday rate limit (429): ${msg}`, true, json.errors);
            waitMs = Math.min((retryIn || 10) + 1, 30) * 1000;
            continue;
          }
          throw new MondayError(`monday API error: ${msg}`, false, json.errors);
        }
        if (!res.ok) throw new MondayError(`monday HTTP ${res.status}`, false);
        return json.data as T;
      }
      throw lastErr instanceof MondayError ? lastErr : new MondayError(`monday unreachable: ${(lastErr as Error)?.message}`, true);
    },

    async uploadFile(itemId, columnId, fileName, data, mimeType) {
      if (!/^\d+$/.test(itemId) || !/^[a-z0-9_]+$/i.test(columnId)) throw new MondayError("invalid item/column id for upload", false);
      const query = `mutation ($file: File!) { add_file_to_column(item_id: ${itemId}, column_id: "${columnId}", file: $file) { id } }`;
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        const form = new FormData();
        form.append("query", query);
        form.append("map", JSON.stringify({ file: "variables.file" }));
        form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), fileName);
        let res: Response;
        try {
          res = await fetchImpl("https://api.monday.com/v2/file", { method: "POST", headers: { Authorization: token }, body: form });
        } catch (err) {
          lastErr = err;
          continue;
        }
        if (res.status === 429 || res.status >= 500) {
          lastErr = new MondayError(`monday file upload HTTP ${res.status}`, true);
          continue;
        }
        const json = (await res.json().catch(() => ({}))) as { data?: { add_file_to_column?: { id: string } }; errors?: { message: string }[]; error_message?: string };
        const id = json.data?.add_file_to_column?.id;
        if (!id) throw new MondayError(`monday file upload failed: ${json.errors?.map((e) => e.message).join("; ") ?? json.error_message ?? res.status}`, false, json);
        return id;
      }
      throw lastErr instanceof MondayError ? lastErr : new MondayError(`monday file upload unreachable: ${(lastErr as Error)?.message}`, true);
    },
  };
}
