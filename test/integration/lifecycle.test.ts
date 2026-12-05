import { afterEach, beforeEach, expect, test } from "bun:test";
import { rawJoin, startTestServer, TestClient, waitFor } from "./helpers";

let t: ReturnType<typeof startTestServer>;
beforeEach(() => {
  t = startTestServer({ graceMs: 200 }); // 60s in production; 200ms keeps the test fast
});
afterEach(() => t.app.stop());

test("empty room survives the grace period with its history, then is destroyed", async () => {
  const a = await TestClient.connect(t.url);
  await a.join("r", "alice");
  a.send({ t: "msg", body: "remember me" });
  await a.next((f) => f.body === "remember me");
  a.close();
  await waitFor(() => t.rooms.stats().members === 0);
  expect(t.rooms.stats().rooms).toBe(1); // still there during grace

  // 1) rejoin inside the grace period: history is preserved, created=false
  const b = await TestClient.connect(t.url);
  const w = (await b.join("r", "bob")) as any;
  expect(w.created).toBe(false);
  expect(w.log.some((e: any) => e.body === "remember me")).toBe(true);
  b.close();
  await waitFor(() => t.rooms.stats().members === 0);

  // 2) leave it alone past the grace period: room is gone; name and password are free again
  await waitFor(() => t.rooms.stats().rooms === 0, 1000);
  const c = await TestClient.connect(t.url);
  const w2 = (await c.join("r", "carol", { password: "brand-new" })) as any;
  expect(w2.created).toBe(true);
  expect(w2.log).toHaveLength(1); // just carol's own join
  c.close();
});

test("abrupt TCP drop (no close frame) still removes the member and starts the grace timer", async () => {
  const sock = await rawJoin(t.port, "r", "zombie");
  await waitFor(() => t.rooms.stats().members === 1);
  sock.destroy();
  await waitFor(() => t.rooms.stats().members === 0);
  await waitFor(() => t.rooms.stats().rooms === 0, 1000); // grace (200ms) then destroyed
});
