import { describe, expect, test } from "bun:test";
import { assignName, normalizeRoom, sanitizeName } from "../../src/names";

describe("sanitizeName", () => {
  test("keeps letters, digits, _ . -", () => {
    expect(sanitizeName("Alice_01.x-y", 24)).toBe("Alice_01.x-y");
  });
  test("whitespace becomes underscore, edges are trimmed", () => {
    expect(sanitizeName("  al  ice ", 24)).toBe("al_ice");
  });
  test("strips bidi overrides and zero-width characters", () => {
    expect(sanitizeName("al\u202Eice\u200B", 24)).toBe("alice");
  });
  test("drops emoji and newlines", () => {
    expect(sanitizeName("a😀b\nc", 24)).toBe("abc");
  });
  test("NFKC folds fullwidth letters", () => {
    expect(sanitizeName("Ａｌｉｃｅ", 24)).toBe("Alice");
  });
  test("truncates by code point, never splitting a surrogate pair", () => {
    expect(sanitizeName("𝒜𝒷𝒸", 2)).toBe("Ab"); // NFKC maps these to plain letters
    expect(Array.from(sanitizeName("日本語テキスト", 3))).toHaveLength(3);
  });
  test("can return an empty string", () => {
    expect(sanitizeName("😀😀", 24)).toBe("");
  });
});

describe("normalizeRoom", () => {
  test("lower-cases", () => expect(normalizeRoom("Movies", 48)).toBe("movies"));
  test("null when nothing survives", () => expect(normalizeRoom("!!!", 48)).toBeNull());
});

describe("assignName", () => {
  test("free name is returned untouched", () => {
    expect(assignName("alice", new Set(), 24)).toBe("alice");
  });
  test("suffixes _2, _3 ...", () => {
    expect(assignName("alice", new Set(["alice"]), 24)).toBe("alice_2");
    expect(assignName("alice", new Set(["alice", "alice_2"]), 24)).toBe("alice_3");
  });
  test("comparison is case-insensitive but casing is preserved", () => {
    expect(assignName("ALICE", new Set(["alice"]), 24)).toBe("ALICE_2");
  });
  test("base is shortened so the suffix fits", () => {
    const out = assignName("abcdefgh", new Set(["abcdefgh"]), 8);
    expect(out).toBe("abcdef_2");
    expect(Array.from(out).length).toBeLessThanOrEqual(8);
  });
});
