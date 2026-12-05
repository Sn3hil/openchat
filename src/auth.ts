import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The digest only ever lives in memory and rooms are short-lived, so a plain
 * SHA-256 is enough: there is no database to leak. Online guessing is stopped
 * by rate limiting (ratelimit.ts), not by a slow hash.
 */
export function digest(password: string): Buffer {
  return createHash("sha256").update(password, "utf8").digest();
}

export function verify(stored: Buffer, attempt: string): boolean {
  return timingSafeEqual(stored, digest(attempt)); // both 32 bytes, so no length throw
}
