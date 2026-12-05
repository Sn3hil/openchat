import { expect, test } from "bun:test";
import { digest, verify } from "../../src/auth";

test("verify accepts the right password and rejects others", () => {
  const d = digest("hunter2");
  expect(verify(d, "hunter2")).toBe(true);
  expect(verify(d, "hunter3")).toBe(false);
  expect(verify(d, "")).toBe(false);
});

test("digest is 32 bytes whatever the input length", () => {
  expect(digest("a").length).toBe(32);
  expect(digest("x".repeat(10_000)).length).toBe(32);
});
