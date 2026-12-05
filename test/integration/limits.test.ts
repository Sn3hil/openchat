import { afterEach, expect, test } from "bun:test";
import { startTestServer, TestClient } from "./helpers";

let t: ReturnType<typeof startTestServer>;
afterEach(() => t.app.stop());

test("repeated wrong passwords block that IP at upgrade time (429); other IPs are unaffected", async () => {
  t = startTestServer({ authFailMax: 3 });
  const owner = await TestClient.connect(t.url, { "cf-connecting-ip": "198.51.100.1" });
  await owner.join("r", "owner", { password: "right" });

  const attacker = { "cf-connecting-ip": "203.0.113.9" };
  for (let i = 0; i < 3; i++) {
    const c = await TestClient.connect(t.url, attacker);
    expect(await c.join("r", "x", { password: `guess${i}` })).toEqual({ t: "error", code: "bad_password" });
    await c.closed();
  }
  await expect(TestClient.connect(t.url, attacker)).rejects.toThrow(); // handshake refused with 429

  const friend = await TestClient.connect(t.url, { "cf-connecting-ip": "198.51.100.2" });
  expect(await friend.join("r", "friend", { password: "right" })).toMatchObject({ t: "welcome" });
});

test("maxRooms: the next new room is refused with server_full", async () => {
  t = startTestServer({ maxRooms: 1 });
  const a = await TestClient.connect(t.url);
  await a.join("one", "alice");
  const b = await TestClient.connect(t.url);
  expect(await b.join("two", "bob")).toEqual({ t: "error", code: "server_full" });
  expect((await b.closed()).code).toBe(4002);
});

test("maxMembersPerRoom: room_full", async () => {
  t = startTestServer({ maxMembersPerRoom: 1 });
  const a = await TestClient.connect(t.url);
  await a.join("r", "alice");
  const b = await TestClient.connect(t.url);
  expect(await b.join("r", "bob")).toEqual({ t: "error", code: "room_full" });
});

test("maxConnsPerIp: the 3rd concurrent socket from one IP is refused", async () => {
  t = startTestServer({ maxConnsPerIp: 2 });
  const h = { "cf-connecting-ip": "192.0.2.50" };
  const a = await TestClient.connect(t.url, h);
  await a.join("r", "a");
  const b = await TestClient.connect(t.url, h);
  await b.join("r", "b");
  await expect(TestClient.connect(t.url, h)).rejects.toThrow();
});
