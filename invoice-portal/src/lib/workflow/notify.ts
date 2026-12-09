import type { Notifier, OutgoingEmail } from "./types";
import { WORKFLOW } from "./settings";

/**
 * Emails are sent by Make (scenario 2: webhook → email → log), from the company mailbox.
 * Vercel only decides WHAT to send; Make owns the mailbox connection.
 */
export function createMakeNotifier(url = WORKFLOW.makeWebhookUrl(), fetchImpl: typeof fetch = fetch): Notifier {
  return {
    async send(email: OutgoingEmail) {
      if (!url) return { sent: false, error: "MAKE_EVENTS_WEBHOOK_URL is not set" };
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
        try {
          const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(email) });
          if (res.ok) return { sent: true };
          if (res.status < 500 && res.status !== 429) return { sent: false, error: `Make webhook HTTP ${res.status}` };
        } catch (err) {
          if (attempt === 2) return { sent: false, error: `Make webhook unreachable: ${(err as Error).message}` };
        }
      }
      return { sent: false, error: "Make webhook failed after retries" };
    },
  };
}
