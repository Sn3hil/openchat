import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { startTestServer, TestClient, waitFor } from "./helpers";

let t: ReturnType<typeof startTestServer>;
let opened: TestClient[] = [];
const connect = async (headers?: Record<string, string>) => {
  const c = await TestClient.connect(t.url, headers);
  opened.push(c);
  return c;
};

beforeEach(() => {
  t = startTestServer({ joinTimeoutMs: 150 });
});
afterEach(() => {
  opened.forEach((c) => c.close());
  opened = [];
  t.app.stop();
});

describe("join over a real socket", () => {
  test("first joiner creates the room and gets a welcome", async () => {
    const a = await connect();
    expect(await a.join("movies", "alice")).toMatchObject({ t: "welcome", you: "alice", created: true, members: ["alice"] });
  });

  test("second joiner sees the first; the first is notified", async () => {
    const a = await connect(), b = await connect();
    await a.join("movies", "alice");
    expect(await b.join("movies", "bob")).toMatchObject({ created: false, members: ["alice", "bob"] });
    expect(await a.next()).toMatchObject({ t: "event", kind: "join", from: "bob" });
  });

  test("duplicate name becomes alice_2 for this connection", async () => {
    const a = await connect(), b = await connect();
    await a.join("r", "alice");
    expect(await b.join("r", "alice")).toMatchObject({ you: "alice_2" });
  });

  test("wrong password: error frame, close 4002, room untouched", async () => {
    const a = await connect(), m = await connect();
    await a.join("r", "alice", { password: "right" });
    expect(await m.join("r", "mallory", { password: "wrong" })).toEqual({ t: "error", code: "bad_password" });
    expect((await m.closed()).code).toBe(4002);
    expect(t.rooms.stats()).toEqual({ rooms: 1, members: 1 });
  });

  test("no join frame in time: close 4001", async () => {
    const a = await connect();
    expect((await a.closed()).code).toBe(4001);
  });

  test("a non-join frame before joining: not_joined + close 4005", async () => {
    const a = await connect();
    a.send({ t: "msg", body: "hi" });
    expect(await a.next()).toEqual({ t: "error", code: "not_joined" });
    expect((await a.closed()).code).toBe(4005);
  });

  test("unsupported protocol version is reported as such", async () => {
    const a = await connect();
    expect(await a.join("r", "alice", { v: 99 })).toEqual({ t: "error", code: "unsupported_version" });
    expect((await a.closed()).code).toBe(4005);
  });

  test("same clientId from a new socket: old one gets 4003, name is kept, nobody sees noise", async () => {
    const watcher = await connect(), oldSock = await connect(), newSock = await connect();
    await watcher.join("r", "watcher");
    await oldSock.join("r", "alice", { clientId: "device-1" });
    await watcher.next((f) => f.kind === "join" && f.from === "alice");

    expect(await newSock.join("r", "alice", { clientId: "device-1" })).toMatchObject({ you: "alice", created: false });
    expect((await oldSock.closed()).code).toBe(4003);

    await Bun.sleep(50);
    expect(watcher.frames.filter((f) => f.kind === "leave")).toHaveLength(0);
    await waitFor(() => t.rooms.stats().members === 2);
  });

  test("plain GET /ws without an upgrade is rejected; /healthz works", async () => {
    expect((await fetch(`${t.httpUrl}/ws`)).status).toBe(426);
    expect(await (await fetch(`${t.httpUrl}/healthz`)).text()).toBe("ok");
    expect((await fetch(`${t.httpUrl}/nope`)).status).toBe(404);
  });
});
