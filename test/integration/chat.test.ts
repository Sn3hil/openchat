import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { startTestServer, TestClient } from "./helpers";

let t: ReturnType<typeof startTestServer>;
let opened: TestClient[] = [];
const connect = async () => {
  const c = await TestClient.connect(t.url);
  opened.push(c);
  return c;
};
const start = (o = {}) => (t = startTestServer(o));
afterEach(() => {
  opened.forEach((c) => c.close());
  opened = [];
  t.app.stop();
});

describe("chat", () => {
  beforeEach(() => start({ msgBurst: 200, msgRatePerSec: 1000 }));

  test("a message reaches everyone, sender included, with a server id and timestamp", async () => {
    const a = await connect(), b = await connect();
    await a.join("r", "alice");
    await b.join("r", "bob");
    a.send({ t: "msg", body: "hello" });
    const [ea, eb] = await Promise.all([a.next((f) => f.kind === "msg"), b.next((f) => f.kind === "msg")]);
    expect(ea).toMatchObject({ t: "event", kind: "msg", from: "alice", body: "hello" });
    expect(eb).toEqual(ea);
    expect(typeof ea.ts).toBe("number");
  });

  test("leave is announced", async () => {
    start({ leaveGraceMs: 0 });
    const a = await connect(), b = await connect();
    await a.join("r", "alice");
    await b.join("r", "bob");
    b.close();
    expect(await a.next((f) => f.kind === "leave")).toMatchObject({ from: "bob" });
  });

  test("rooms are isolated from each other", async () => {
    const a = await connect(), b = await connect();
    await a.join("one", "alice");
    await b.join("two", "bob");
    a.send({ t: "msg", body: "private to one" });
    await a.next((f) => f.kind === "msg");
    await Bun.sleep(50);
    expect(b.frames.some((f) => f.body === "private to one")).toBe(false);
  });

  test("ordering: two clients sending concurrently see the exact same sequence", async () => {
    const a = await connect(), b = await connect();
    await a.join("r", "alice");
    await b.join("r", "bob");
    for (let i = 0; i < 30; i++) {
      a.send({ t: "msg", body: `a${i}` });
      b.send({ t: "msg", body: `b${i}` });
    }
    const seen = async (c: TestClient) => {
      const out: string[] = [];
      while (out.length < 60) out.push((await c.next((f) => f.kind === "msg", 2000)).body);
      return out;
    };
    const [sa, sb] = await Promise.all([seen(a), seen(b)]);
    expect(sa).toEqual(sb);
    for (const who of ["a", "b"]) {
      const mine = sa.filter((x) => x.startsWith(who));
      expect(mine).toEqual(Array.from({ length: 30 }, (_, i) => `${who}${i}`)); // per-sender order preserved
    }
  });

  test("late joiner gets the session log in one welcome frame", async () => {
    const a = await connect(), late = await connect();
    await a.join("r", "alice");
    a.send({ t: "msg", body: "one" });
    a.send({ t: "msg", body: "two" });
    await a.next((f) => f.body === "two");
    const w = (await late.join("r", "carol")) as any;
    expect(w.log.filter((e: any) => e.kind === "msg").map((e: any) => e.body)).toEqual(["one", "two"]);
  });
});

describe("soft errors keep the connection open", () => {
  test("message_too_long and empty_message", async () => {
    start({ maxBodyChars: 5 });
    const a = await connect();
    await a.join("r", "alice");
    a.send({ t: "msg", body: "123456" });
    expect(await a.next()).toEqual({ t: "error", code: "message_too_long" });
    a.send({ t: "msg", body: "   " });
    expect(await a.next()).toEqual({ t: "error", code: "empty_message" });
    a.send({ t: "msg", body: "ok" });
    expect(await a.next()).toMatchObject({ kind: "msg", body: "ok" });
  });

  test("rate_limited after the burst", async () => {
    start({ msgBurst: 2, msgRatePerSec: 0.1 });
    const a = await connect();
    await a.join("r", "alice");
    for (let i = 0; i < 3; i++) a.send({ t: "msg", body: `m${i}` });
    expect(await a.next((f) => f.t === "error")).toEqual({ t: "error", code: "rate_limited" });
  });
});
