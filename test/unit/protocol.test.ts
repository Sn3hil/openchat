import { describe, expect, test } from "bun:test";
import { parseClientFrame } from "../../src/protocol";

const join = { t: "join", v: 1, room: "r", name: "n", password: "p", clientId: "c" };

describe("parseClientFrame", () => {
  test("accepts a valid join", () => {
    const r = parseClientFrame(JSON.stringify(join));
    expect(r.ok).toBe(true);
  });
  test("rejects wrong protocol version with its own code", () => {
    expect(parseClientFrame(JSON.stringify({ ...join, v: 2 }))).toEqual({ ok: false, code: "unsupported_version" });
  });
  test("rejects binary / non-string input", () => {
    expect(parseClientFrame(new Uint8Array([1, 2, 3])).ok).toBe(false);
    expect(parseClientFrame(undefined).ok).toBe(false);
  });
  test.each([
    ["not json", "{nope"],
    ["json null", "null"],
    ["json array", "[]"],
    ["json number", "42"],
    ["unknown type", '{"t":"hax"}'],
    ["missing t", "{}"],
    ["msg without body", '{"t":"msg"}'],
    ["msg with non-string body", '{"t":"msg","body":5}'],
    ["join missing clientId", JSON.stringify({ ...join, clientId: undefined })],
    ["join empty password", JSON.stringify({ ...join, password: "" })],
    ["join huge password", JSON.stringify({ ...join, password: "x".repeat(129) })],
    ["join huge clientId", JSON.stringify({ ...join, clientId: "x".repeat(65) })],
  ])("rejects %s", (_label, raw) => {
    expect(parseClientFrame(raw).ok).toBe(false);
  });
  test("ignores unknown extra fields and __proto__ tricks", () => {
    const r = parseClientFrame('{"t":"msg","body":"hi","__proto__":{"admin":true},"x":1}');
    expect(r).toEqual({ ok: true, frame: { t: "msg", body: "hi" } });
  });
});
