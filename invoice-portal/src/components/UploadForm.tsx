"use client";
import { useState } from "react";

export function UploadForm({ token }: { token: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<{ kind: "idle" | "sending" | "done" | "error"; text?: string }>({ kind: "idle" });

  async function submit() {
    if (!file) return;
    setState({ kind: "sending" });
    const form = new FormData();
    form.append("token", token);
    form.append("file", file);
    try {
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const json = (await res.json()) as { ok: boolean; error?: string };
      setState(json.ok ? { kind: "done" } : { kind: "error", text: json.error ?? "ההעלאה נכשלה" });
    } catch {
      setState({ kind: "error", text: "אין חיבור לשרת. נסו שוב." });
    }
  }

  if (state.kind === "done") return <div className="msg ok">תודה! חשבונית המס קבלה התקבלה ותויקה. אין צורך בפעולה נוספת.</div>;

  return (
    <div>
      {state.kind === "error" && <div className="msg err" style={{ marginBottom: 12 }}>{state.text}</div>}
      <label className={`drop ${file ? "has" : ""}`}>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {file ? (
          <span><b>{file.name}</b> · {(file.size / 1024).toFixed(0)} KB<br /><span style={{ color: "var(--muted)" }}>לחצו להחלפת הקובץ</span></span>
        ) : (
          <span><b>לחצו לבחירת קובץ</b><br /><span style={{ color: "var(--muted)" }}>PDF או תמונה, עד 4MB</span></span>
        )}
      </label>
      <div className="actions">
        <button className="btn btn-ok" disabled={!file || state.kind === "sending"} onClick={submit}>
          {state.kind === "sending" ? "מעלה…" : "העלאת חשבונית מס קבלה"}
        </button>
      </div>
    </div>
  );
}
