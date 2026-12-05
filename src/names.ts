export const DEFAULT_NAME = "anon";

/**
 * Display names: NFKC-normalised, no control/format characters (this removes
 * bidi overrides and zero-width characters), whitespace becomes "_", and only
 * letters, digits, "_", "." and "-" survive. Emoji are dropped on purpose.
 * Truncation is by code point so surrogate pairs are never split.
 */
export function sanitizeName(raw: string, maxChars: number): string {
  const cleaned = raw
    .normalize("NFKC")
    .trim()
    .replace(/\p{C}/gu, "")
    .replace(/\s+/gu, "_")
    .replace(/[^\p{L}\p{N}_.\-]/gu, "");
  return Array.from(cleaned).slice(0, maxChars).join("");
}

/** Room key: same rules as names, lower-cased. Returns null if nothing is left. */
export function normalizeRoom(raw: string, maxChars: number): string | null {
  const s = sanitizeName(raw, maxChars).toLowerCase();
  return s.length > 0 ? s : null;
}

/**
 * Picks `base`, or `base_2`, `base_3`, ... if taken. `taken` holds lower-cased
 * names. The base is shortened so the suffix always fits inside `maxChars`.
 */
export function assignName(base: string, taken: ReadonlySet<string>, maxChars: number): string {
  if (!taken.has(base.toLowerCase())) return base;
  const chars = Array.from(base);
  for (let n = 2; n < 100_000; n++) {
    const suffix = `_${n}`;
    const candidate = chars.slice(0, maxChars - suffix.length).join("") + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error("no free name"); // unreachable with MAX_MEMBERS_PER_ROOM <= 99_999
}
