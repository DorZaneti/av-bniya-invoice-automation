import { createMondayClient } from "../monday/client";
import { createWorkflowStore } from "./store";
import { createMakeNotifier } from "./notify";
import { hashToken, looksLikeToken } from "./tokens";
import type { WorkflowDeps } from "./actions";
import type { InvoiceDetails } from "./types";

/** Production wiring: monday + Make. */
export function workflowDeps(): WorkflowDeps {
  return { store: createWorkflowStore(createMondayClient()), notifier: createMakeNotifier() };
}

export async function invoiceByToken(deps: WorkflowDeps, kind: "approval" | "upload", token: unknown): Promise<InvoiceDetails | null> {
  if (!looksLikeToken(token)) return null;
  return deps.store.findByTokenHash(kind, hashToken(token));
}

/** For pages: a monday outage must show a friendly message (and be logged), not a blank 500. */
export async function invoiceForPage(kind: "approval" | "upload", token: string): Promise<{ invoice: InvoiceDetails | null; failed: boolean }> {
  const deps = workflowDeps();
  try {
    return { invoice: await invoiceByToken(deps, kind, token), failed: false };
  } catch (err) {
    console.error(`${kind} page lookup failed`, err);
    await deps.store
      .log({ title: `דף ${kind === "approval" ? "אישור" : "העלאה"} לא נטען`, level: "שגיאה", type: "כשל API", details: (err as Error).message })
      .catch(() => {});
    return { invoice: null, failed: true };
  }
}
