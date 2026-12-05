import { expect, test } from "bun:test";
import { loadConfig } from "../../src/config";

test("defaults", () => {
  const c = loadConfig({});
  expect(c.host).toBe("127.0.0.1");
  expect(c.graceMs).toBe(60_000);
  expect(c.trustCfHeader).toBe(true);
});
test("overrides", () => {
  const c = loadConfig({ PORT: "0", GRACE_MS: "150", TRUST_CF_HEADER: "0" });
  expect([c.port, c.graceMs, c.trustCfHeader]).toEqual([0, 150, false]);
});
test("garbage fails loudly at startup", () => {
  expect(() => loadConfig({ PORT: "abc" })).toThrow();
  expect(() => loadConfig({ MAX_ROOMS: "0" })).toThrow();
  expect(() => loadConfig({ IDLE_TIMEOUT_S: "961" })).toThrow();
  expect(() => loadConfig({ TRUST_CF_HEADER: "maybe" })).toThrow();
});
