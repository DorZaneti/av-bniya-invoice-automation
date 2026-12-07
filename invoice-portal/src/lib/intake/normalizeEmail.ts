/** "Yossi <a@b.com>" / "<a@b.com>" → "a@b.com". monday text columns drop anything inside <>. */
export function extractEmail(raw: string): string {
  const m = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(raw);
  return (m ? m[0] : raw.replace(/[<>]/g, "")).trim();
}

/** Accepts ISO, RFC 2822 ("Mon, 07 Dec 2026 14:15:43 GMT") or epoch ms; anything else is dropped. */
export function toIsoOrUndefined(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const d = new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
