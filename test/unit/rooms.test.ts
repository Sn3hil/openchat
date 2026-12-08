import { beforeEach, describe, expect, test } from "bun:test";
import { RoomManager } from "../../src/rooms";
import { FakeClock, FakeConn, J, testConfig } from "./helpers";

let clock: FakeClock;
let mgr: RoomManager;
const make = (o = {}) => {
  clock = new FakeClock();
  mgr = new RoomManager(testConfig({ graceMs: 60_000, ...o }), { now: () => clock.now, scheduler: clock });
};
beforeEach(() => make());

describe("join", () => {
  test("first joiner creates the room", () => {
    const a = new FakeConn();
    expect(mgr.join(a, J("Movies", "alice"))).toEqual({ ok: true, you: "alice", created: true });
    expect(a.welcome).toMatchObject({ you: "alice", created: true, members: ["alice"] });
  });

  test("second joiner joins it; first is told", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("movies", "alice"));
    expect(mgr.join(b, J("MOVIES", "bob"))).toEqual({ ok: true, you: "bob", created: false });
    expect(b.welcome!.members).toEqual(["alice", "bob"]);
    expect(a.events.map((e) => [e.kind, e.from])).toEqual([["join", "bob"]]);
  });

  test("wrong password: rejected, nobody notified, room untouched", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r", "alice", "right"));
    expect(mgr.join(b, J("r", "mallory", "wrong"))).toEqual({ ok: false, code: "bad_password" });
    expect(a.events).toHaveLength(0);
    expect(mgr.stats()).toEqual({ rooms: 1, members: 1 });
  });

  test("duplicate names get _2, _3 (case-insensitive); freed names are reused", () => {
    const [a, b, c, d] = [new FakeConn(), new FakeConn(), new FakeConn(), new FakeConn()];
    expect(mgr.join(a, J("r", "alice"))).toMatchObject({ you: "alice" });
    expect(mgr.join(b, J("r", "ALICE"))).toMatchObject({ you: "ALICE_2" });
    expect(mgr.join(c, J("r", "alice"))).toMatchObject({ you: "alice_3" });
    mgr.leave(a);
    expect(mgr.join(d, J("r", "alice"))).toMatchObject({ you: "alice" });
  });

  test("empty/garbage name falls back to anon", () => {
    const a = new FakeConn();
    expect(mgr.join(a, J("r", "😀"))).toMatchObject({ you: "anon" });
  });

  test("bad_room, already_joined, room_full, server_full", () => {
    make({ maxMembersPerRoom: 2, maxRooms: 2 });
    const [a, b, c] = [new FakeConn(), new FakeConn(), new FakeConn()];
    expect(mgr.join(a, J("!!!", "x"))).toEqual({ ok: false, code: "bad_room" });
    mgr.join(a, J("r1", "a"));
    expect(mgr.join(a, J("r1", "a"))).toEqual({ ok: false, code: "already_joined" });
    mgr.join(b, J("r1", "b"));
    expect(mgr.join(c, J("r1", "c"))).toEqual({ ok: false, code: "room_full" });
    mgr.join(c, J("r2", "c"));
    expect(mgr.join(new FakeConn(), J("r3", "d"))).toEqual({ ok: false, code: "server_full" });
  });

  test("reconnect takeover: same clientId keeps the name, evicts the old socket, no leave/join noise", () => {
    const watcher = new FakeConn(), old = new FakeConn(), fresh = new FakeConn();
    mgr.join(watcher, J("r", "watcher"));
    mgr.join(old, J("r", "alice", "pw", "device-1"));
    const before = watcher.events.length;
    expect(mgr.join(fresh, J("r", "alice", "pw", "device-1"))).toMatchObject({ ok: true, you: "alice" });
    expect(old.closed).toEqual({ code: 4003, reason: "replaced" });
    expect(watcher.events.length).toBe(before); // nothing broadcast
    mgr.leave(old); // the stale socket's close event arrives later: must be a no-op
    expect(watcher.events.length).toBe(before);
    expect(mgr.stats().members).toBe(2);
    expect(mgr.message(old, "ghost")).toEqual({ ok: false, code: "not_joined" });
  });
});

describe("messages", () => {
  test("broadcast to everyone including the sender, ids strictly increase", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r", "alice"));
    mgr.join(b, J("r", "bob"));
    expect(mgr.message(a, "hello")).toEqual({ ok: true });
    expect(mgr.message(b, "hi")).toEqual({ ok: true });
    for (const c of [a, b]) {
      const msgs = c.events.filter((e) => e.kind === "msg");
      expect(msgs.map((m) => [m.from, m.body])).toEqual([["alice", "hello"], ["bob", "hi"]]);
    }
    const ids = a.events.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("late joiner receives the whole session log, including join/leave events", () => {
    const a = new FakeConn(), b = new FakeConn(), late = new FakeConn();
    mgr.join(a, J("r", "alice"));
    mgr.join(b, J("r", "bob"));
    mgr.message(a, "one");
    mgr.leave(b);
    mgr.join(late, J("r", "carol"));
    expect(late.welcome!.log.map((e: any) => [e.kind, e.from, e.body])).toEqual([
      ["join", "alice", undefined],
      ["join", "bob", undefined],
      ["msg", "alice", "one"],
      ["leave", "bob", undefined],
      ["join", "carol", undefined],
    ]);
  });

  test("log is capped at maxLogEvents, oldest dropped", () => {
    make({ maxLogEvents: 5, msgBurst: 1000, msgRatePerSec: 1000 });
    const a = new FakeConn();
    mgr.join(a, J("r", "alice"));
    for (let i = 0; i < 20; i++) mgr.message(a, `m${i}`);
    expect(mgr.inspect()[0]!.logIds).toHaveLength(5);
    expect(mgr.inspect()[0]!.logIds.at(-1)).toBe(21); // 1 join + 20 msgs
  });

  test("validation: empty, too long, control chars and bidi stripped", () => {
    make({ maxBodyChars: 10 });
    const a = new FakeConn();
    mgr.join(a, J("r", "alice"));
    expect(mgr.message(a, "   \n\t ")).toEqual({ ok: false, code: "empty_message" });
    expect(mgr.message(a, "x".repeat(11))).toEqual({ ok: false, code: "message_too_long" });
    expect(mgr.message(a, "😀".repeat(10))).toEqual({ ok: true }); // 10 code points, 20 UTF-16 units
    expect(mgr.message(a, "a\u0000b\u202Ec\nd")).toEqual({ ok: true });
    expect(a.events.at(-1)!.body).toBe("abc d");
  });

  test("rate limit: burst passes, then rate_limited, then refills with time", () => {
    make({ msgBurst: 3, msgRatePerSec: 1 });
    const a = new FakeConn();
    mgr.join(a, J("r", "alice"));
    expect([1, 2, 3, 4].map(() => mgr.message(a, "x").ok)).toEqual([true, true, true, false]);
    expect(mgr.message(a, "x")).toEqual({ ok: false, code: "rate_limited" });
    clock.advance(1000);
    expect(mgr.message(a, "x")).toEqual({ ok: true });
  });

  test("not_joined before join", () => {
    expect(mgr.message(new FakeConn(), "hi")).toEqual({ ok: false, code: "not_joined" });
  });
});

describe("room lifecycle", () => {
  test("room survives the grace period, history intact, then is destroyed", () => {
    const a = new FakeConn(), b = new FakeConn(), c = new FakeConn();
    mgr.join(a, J("r", "alice"));
    mgr.message(a, "before");
    mgr.leave(a);
    expect(mgr.stats().rooms).toBe(1);
    clock.advance(59_000);
    expect(mgr.stats().rooms).toBe(1);

    expect(mgr.join(b, J("r", "bob"))).toMatchObject({ ok: true, created: false });
    expect(b.welcome!.log.some((e: any) => e.body === "before")).toBe(true);
    expect(clock.pending).toBe(0); // timer cancelled by the rejoin

    mgr.leave(b);
    clock.advance(60_001);
    expect(mgr.stats().rooms).toBe(0);
    expect(mgr.join(c, J("r", "carol", "a-new-password"))).toMatchObject({ ok: true, created: true });
    expect(c.welcome!.log).toHaveLength(1); // only carol's own join
  });

  test("a wrong-password attempt during grace does not cancel or extend the timer", () => {
    const a = new FakeConn();
    mgr.join(a, J("r", "alice", "right"));
    mgr.leave(a);
    clock.advance(30_000);
    expect(mgr.join(new FakeConn(), J("r", "mallory", "wrong"))).toEqual({ ok: false, code: "bad_password" });
    expect(clock.pending).toBe(1);
    clock.advance(30_001);
    expect(mgr.stats().rooms).toBe(0);
  });

  test("room with members never has a destroy timer; leaving one of two does not start it", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r", "a"));
    mgr.join(b, J("r", "b"));
    mgr.leave(a);
    expect(mgr.inspect()[0]!.hasTimer).toBe(false);
  });

  test("pingAll reaches every joined socket", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r1", "a"));
    mgr.join(b, J("r2", "b"));
    mgr.pingAll();
    expect(a.sent.at(-1)).toEqual({ t: "ping" });
    expect(b.sent.at(-1)).toEqual({ t: "ping" });
  });

  test("shutdown closes all members and clears grace timers", () => {
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r1", "a"));
    mgr.join(b, J("r2", "b"));
    mgr.leave(b); // r2 now has a pending grace timer
    expect(clock.pending).toBe(1);

    mgr.shutdown(1001, "server_shutdown");
    expect(a.closed).toEqual({ code: 1001, reason: "server_shutdown" });
    expect(clock.pending).toBe(0);
    expect(mgr.stats()).toEqual({ rooms: 0, members: 0 });
    mgr.leave(a); // late close callback is a no-op and creates no new timer
    expect(clock.pending).toBe(0);
  });
});

describe("leave grace (pending leave)", () => {
  test("instant disconnect and rejoin within leaveGraceMs suppresses leave/join noise and preserves names", () => {
    make({ leaveGraceMs: 5_000 });
    const a1 = new FakeConn(), a2 = new FakeConn();
    mgr.join(a1, J("r", "alice", "pw", "dev-1"));
    mgr.join(a2, J("r", "alice", "pw", "dev-2")); // alice_2
    expect(a2.welcome!.you).toBe("alice_2");

    // Simulate simultaneous tunnel reset: both drop, and alice_2 reconnects before alice
    mgr.leave(a1);
    mgr.leave(a2);
    expect(mgr.inspect()[0]!.pendingLeaves).toBe(2);

    clock.advance(1_000);
    const b2 = new FakeConn(), b1 = new FakeConn();
    expect(mgr.join(b2, J("r", "alice", "pw", "dev-2"))).toMatchObject({ ok: true, you: "alice_2", created: false });
    expect(mgr.join(b1, J("r", "alice", "pw", "dev-1"))).toMatchObject({ ok: true, you: "alice", created: false });

    // No leave or extra join events should exist in room.log or broadcast to peers
    expect(b1.events).toHaveLength(0);
    expect(b2.events).toHaveLength(0);
    expect(b1.welcome!.log.map((e: any) => [e.kind, e.from])).toEqual([
      ["join", "alice"],
      ["join", "alice_2"],
    ]);

    clock.advance(5_000);
    expect(b1.events).toHaveLength(0);
    expect(mgr.inspect()[0]!.pendingLeaves).toBe(0);
  });

  test("leaving permanently emits leave once leaveGraceMs expires", () => {
    make({ leaveGraceMs: 5_000 });
    const a = new FakeConn(), b = new FakeConn();
    mgr.join(a, J("r", "alice", "pw", "dev-a"));
    mgr.join(b, J("r", "bob", "pw", "dev-b"));

    mgr.leave(b);
    clock.advance(4_999);
    expect(a.events.filter((e) => e.kind === "leave")).toHaveLength(0);

    clock.advance(1);
    expect(a.events.filter((e) => e.kind === "leave").map((e) => e.from)).toEqual(["bob"]);
  });

  test("destroying an empty room clears pending-leave timers cleanly", () => {
    make({ graceMs: 1_000, leaveGraceMs: 5_000 });
    const a = new FakeConn();
    mgr.join(a, J("r", "alice", "pw", "dev-a"));
    mgr.leave(a);
    expect(clock.pending).toBe(2);
    clock.advance(1_000);
    expect(mgr.stats().rooms).toBe(0);
    expect(clock.pending).toBe(0);
  });
});
