/** Normalises an Israeli ID / company number: digits only, left-padded to 9. */
export function normalizeTaxId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 0 || digits.length > 9) return null;
  return digits.padStart(9, "0");
}

/**
 * Check-digit validation used for ת.ז., ע.מ. and ח.פ. in Israel:
 * multiply digits by 1,2,1,2…; if a product > 9 subtract 9; the sum must divide by 10.
 */
export function isValidIsraeliTaxId(raw: string | null | undefined): boolean {
  const id = normalizeTaxId(raw);
  if (!id) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const p = Number(id[i]) * (i % 2 === 0 ? 1 : 2);
    sum += p > 9 ? p - 9 : p;
  }
  return sum % 10 === 0;
}
