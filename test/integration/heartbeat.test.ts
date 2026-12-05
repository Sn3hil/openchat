import { afterEach, expect, test } from "bun:test";
import { rawJoin, startTestServer, TestClient, waitFor } from "./helpers";

let t: ReturnType<typeof startTestServer>;
afterEach(() => t.app.stop());

test("server sends an app-level ping on the configured interval", async () => {
  t = startTestServer({ pingIntervalMs: 50 });
  const a = await TestClient.connect(t.url);
  await a.join("r", "alice");
  await waitFor(() => a.frames.filter((f) => f.t === "ping").length >= 3, 1500);
});

// Slow (~10 s): Bun's minimum idleTimeout is 8 s. Run with the rest, or skip locally with `-t` filters.
test(
  "a half-open peer that never answers pings is evicted and its room starts the grace timer",
  async () => {
    t = startTestServer({ idleTimeoutS: 8, pingIntervalMs: 60_000, graceMs: 100 });
    const zombie = await rawJoin(t.port, "r", "zombie");
    await waitFor(() => t.rooms.stats().members === 1);
    await waitFor(() => t.rooms.stats().members === 0, 12_000); // idleTimeout expires, no pong arrives
    await waitFor(() => t.rooms.stats().rooms === 0, 1000);
    zombie.destroy();
  },
  15_000,
);
