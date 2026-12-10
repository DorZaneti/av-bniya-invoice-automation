"use client";
import { useState } from "react";

export function UploadForm({ token }: { token: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);

  // Same rules as the server, so a wrong file is caught before upload.
  function pick(f: File | null | undefined) {
    if (!f) return;
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name)) {
      setState({ kind: "error", text: "ניתן להעלות קובץ PDF או תמונה (JPG/PNG) בלבד." });
      return;
    }
    if (f.size > 4 * 1024 * 1024) {
      setState({ kind: "error", text: "הקובץ גדול מ-4MB." });
      return;
    }
    setState({ kind: "idle" });
    setFile(f);
  }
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
      <label
        className={`drop ${file ? "has" : ""} ${dragging ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files?.[0]); }}
      >
        <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => pick(e.target.files?.[0])} />
        {file ? (
          <span><b>{file.name}</b> · {(file.size / 1024).toFixed(0)} KB<br /><span style={{ color: "var(--muted)" }}>גררו קובץ אחר או לחצו להחלפה</span></span>
        ) : (
          <span><b>גררו את הקובץ לכאן או לחצו לבחירה</b><br /><span style={{ color: "var(--muted)" }}>PDF או תמונה, עד 4MB</span></span>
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
