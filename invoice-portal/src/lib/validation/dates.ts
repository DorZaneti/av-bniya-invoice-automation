/** Date helpers. All dates are plain calendar dates (YYYY-MM-DD) in Israel time. */

export function parseIsoDate(s: string | null | undefined): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
}

export const toIso = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

export function daysBetween(a: Date, b: Date): number {
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/** Today in Asia/Jerusalem as a UTC-midnight Date. */
export function todayInIsrael(now = new Date()): Date {
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(now);
  return parseIsoDate(iso)!;
}

/**
 * Payment terms → due date.
 * "שוטף+N" = end of the invoice's month + N days. "מיידי" = invoice date.
 * Returns null for terms we cannot parse.
 */
export function computeDueDate(invoiceDate: Date, terms: string): Date | null {
  const t = terms.replace(/\s/g, "");
  if (t === "מיידי") return invoiceDate;
  const m = /^שוטף\+(\d{1,3})$/.exec(t);
  if (!m) return null;
  const endOfMonth = new Date(Date.UTC(invoiceDate.getUTCFullYear(), invoiceDate.getUTCMonth() + 1, 0));
  return addDays(endOfMonth, Number(m[1]));
}

/** Israeli work week: Sunday–Thursday. Friday (5) and Saturday (6) are off. Holidays can be passed in. */
export function isBusinessDay(d: Date, holidays: Set<string> = new Set()): boolean {
  const dow = d.getUTCDay();
  return dow !== 5 && dow !== 6 && !holidays.has(toIso(d));
}

/** Number of full business days that passed after `from` up to and including `to`. */
export function businessDaysElapsed(from: Date, to: Date, holidays?: Set<string>): number {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isBusinessDay(d, holidays)) n++;
  return n;
}
