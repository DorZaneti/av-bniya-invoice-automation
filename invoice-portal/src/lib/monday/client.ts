/** Minimal monday GraphQL client (server-side only – the token never reaches a browser). */

export class MondayError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly details?: unknown) {
    super(message);
  }
}

export interface MondayClient {
  query<T = unknown>(query: string, variables?: Record<string, unknown>): Promise<T>;
}

export function createMondayClient(token = process.env.MONDAY_API_TOKEN, fetchImpl: typeof fetch = fetch): MondayClient {
  if (!token) throw new MondayError("MONDAY_API_TOKEN is not set", false);
  return {
    async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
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
        if (res.status === 429 || res.status >= 500) {
          lastErr = new MondayError(`monday HTTP ${res.status}`, true);
          continue;
        }
        const json = (await res.json()) as { data?: T; errors?: { message: string; extensions?: { code?: string } }[]; error_message?: string };
        if (json.errors?.length || json.error_message) {
          const msg = json.errors?.map((e) => e.message).join("; ") ?? json.error_message ?? "unknown";
          const rateLimited = json.errors?.some((e) => /COMPLEXITY|RATE_LIMIT/i.test(e.extensions?.code ?? ""));
          if (rateLimited) {
            lastErr = new MondayError(`monday rate limit: ${msg}`, true, json.errors);
            continue;
          }
          throw new MondayError(`monday API error: ${msg}`, false, json.errors);
        }
        if (!res.ok) throw new MondayError(`monday HTTP ${res.status}`, false);
        return json.data as T;
      }
      throw lastErr instanceof MondayError ? lastErr : new MondayError(`monday unreachable: ${(lastErr as Error)?.message}`, true);
    },
  };
}
