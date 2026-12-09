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
