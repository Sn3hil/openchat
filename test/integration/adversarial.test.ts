import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { startTestServer, TestClient } from "./helpers";

let t: ReturnType<typeof startTestServer>;
beforeEach(() => {
  t = startTestServer();
});
afterEach(() => t.app.stop());

const goodJoin = { t: "join", v: 1, room: "r", name: "a", password: "p", clientId: "c" };

const MALFORMED: Array<[string, string | Uint8Array]> = [
  ["not json", "{nope"],
  ["json null", "null"],
  ["json array", "[]"],
  ["unknown frame type", '{"t":"hax"}'],
  ["join: numeric room", JSON.stringify({ ...goodJoin, room: 5 })],
  ["join: empty password", JSON.stringify({ ...goodJoin, password: "" })],
  ["join: 5k-char clientId", JSON.stringify({ ...goodJoin, clientId: "x".repeat(5000) })],
  ["binary frame", new Uint8Array([0, 1, 2, 3])],
  ["deeply nested json", "[".repeat(4000) + "]".repeat(4000)],
  ["msg before join", '{"t":"msg","body":"hi"}'],
];

describe("malformed input before join: close 4005, server stays healthy", () => {
  test.each(MALFORMED)("%s", async (_label, payload) => {
    const c = await TestClient.connect(t.url);
    c.sendRaw(payload);
    expect((await c.closed()).code).toBe(4005);
    expect(await (await fetch(`${t.httpUrl}/healthz`)).text()).toBe("ok");
    expect(t.rooms.stats()).toEqual({ rooms: 0, members: 0 });
  });
});

test("garbage after a successful join also closes the socket and frees the seat", async () => {
  const c = await TestClient.connect(t.url);
  await c.join("r", "alice");
  c.sendRaw("{nope");
  expect((await c.closed()).code).toBe(4005);
  expect(t.rooms.stats().members).toBe(0);
});

test("frame over maxPayloadLength closes the connection", async () => {
  const c = await TestClient.connect(t.url);
  await c.join("r", "alice");
  c.sendRaw("x".repeat(20_000));
  await c.closed(); // RFC 6455 says 1009; assert only that it closes
});

test("hostile display names are neutralised", async () => {
  const c = await TestClient.connect(t.url);
  const w = (await c.join("r", "\u202E\u200Bal\nice<script>")) as any;
  expect(w.you).toBe("alicescript"); // bidi, zero-width, newline, < and > all removed
});

test("connection churn: 200 join/leave cycles leave nothing behind", async () => {
  for (let i = 0; i < 200; i++) {
    const c = await TestClient.connect(t.url, { "cf-connecting-ip": `10.0.${i >> 8}.${i & 255}` }); // spread over fake IPs
    expect((await c.join("churn", `u${i}`)).t).toBe("welcome");
    c.close();
    await c.closed();
  }
  const { waitFor } = await import("./helpers");
  await waitFor(() => t.rooms.stats().members === 0, 3000);
});
