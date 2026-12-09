import { createHash, randomBytes } from "node:crypto";

/**
 * Secure links: the URL carries a random 256-bit token; monday stores only its SHA-256 hash.
 * Someone who can read monday (or a leaked board export) still cannot build a working link,
 * and there is no item id in the URL to tamper with.
 */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Reject obviously malformed tokens before touching monday. */
export function looksLikeToken(t: unknown): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{40,60}$/.test(t);
}
