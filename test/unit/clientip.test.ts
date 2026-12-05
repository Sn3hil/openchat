import { expect, test } from "bun:test";
import { getClientIp } from "../../src/clientip";

const server = { requestIP: () => ({ address: "127.0.0.1" }) };
const req = (h: Record<string, string> = {}) => new Request("http://x/ws", { headers: h });

test("uses CF-Connecting-IP when trusted", () => {
  expect(getClientIp(req({ "cf-connecting-ip": "203.0.113.7" }), server, true)).toBe("203.0.113.7");
});
test("ignores the header when not trusted", () => {
  expect(getClientIp(req({ "cf-connecting-ip": "203.0.113.7" }), server, false)).toBe("127.0.0.1");
});
test("falls back to the socket address, then 'unknown'", () => {
  expect(getClientIp(req(), server, true)).toBe("127.0.0.1");
  expect(getClientIp(req(), { requestIP: () => null }, true)).toBe("unknown");
});
