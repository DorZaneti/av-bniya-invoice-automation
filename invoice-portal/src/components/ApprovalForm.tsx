"use client";
import { useState } from "react";

type State = { kind: "idle" } | { kind: "rejecting" } | { kind: "sending" } | { kind: "done"; text: string } | { kind: "error"; text: string };

export function ApprovalForm({ token, stageLabel }: { token: string; stageLabel: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [reason, setReason] = useState("");

  async function submit(decision: "approve" | "reject") {
    setState({ kind: "sending" });
    try {
      const res = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, decision, reason: decision === "reject" ? reason : undefined }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string; status?: string };
      if (!json.ok) return setState({ kind: "error", text: json.error ?? "אירעה שגיאה" });
      // the token is now spent, so the file link on this page would no longer work
      document.querySelectorAll("[data-file-link]").forEach((el) => el.remove());
      setState({
        kind: "done",
        text: decision === "approve" ? `החשבונית אושרה ✔ הסטטוס עודכן ל"${json.status}".` : "החשבונית נדחתה והוחזרה לטיפול עם הסיבה שציינת.",
      });
    } catch {
      setState({ kind: "error", text: "אין חיבור לשרת. נסה שוב." });
    }
  }

  if (state.kind === "done") return <div className="msg ok">{state.text}</div>;
  const busy = state.kind === "sending";

  return (
    <div>
      {state.kind === "error" && <div className="msg err" style={{ marginBottom: 12 }}>{state.text}</div>}
      {state.kind === "rejecting" || (busy && reason) ? (
        <div>
          <label htmlFor="reason" style={{ fontWeight: 700, display: "block", marginBottom: 6 }}>סיבת הדחייה (חובה)</label>
          <textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="למשל: הכמות לא תואמת לתעודת המשלוח" autoFocus />
          <div className="actions">
            <button className="btn btn-bad solid" disabled={busy || reason.trim().length < 3} onClick={() => submit("reject")}>
              {busy ? "שולח…" : "אישור הדחייה"}
            </button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => setState({ kind: "idle" })}>ביטול</button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <button className="btn btn-ok" disabled={busy} onClick={() => submit("approve")}>{busy ? "שולח…" : `אישור ${stageLabel}`}</button>
          <button className="btn btn-bad" disabled={busy} onClick={() => setState({ kind: "rejecting" })}>דחייה</button>
        </div>
      )}
    </div>
  );
}
