import { expect, test } from "bun:test";
import { RoomManager } from "../../src/rooms";
import { FakeClock, FakeConn, testConfig } from "./helpers";

/** Small seeded PRNG so a failure can be replayed from its seed. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runSeed(seed: number, steps = 600, leaveGraceMs = 0) {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const clock = new FakeClock();
  const cfg = testConfig({ maxMembersPerRoom: 4, maxRooms: 3, maxLogEvents: 20, graceMs: 5_000, leaveGraceMs, msgBurst: 3, msgRatePerSec: 1 });
  const mgr = new RoomManager(cfg, { now: () => clock.now, scheduler: clock });

  const conns = Array.from({ length: 10 }, (_, i) => ({ c: new FakeConn(), id: `client-${i}`, room: null as string | null }));
  const rooms = ["a", "b", "c", "d"]; // 4 names but maxRooms=3, so server_full happens
  const names = ["alice", "ALICE", "bob", "bob_2", "x"];

  for (let step = 0; step < steps; step++) {
    const e = pick(conns);
    const op = rnd();
    if (op < 0.35) {
      const room = pick(rooms);
      const res = mgr.join(e.c, { room, name: pick(names), password: rnd() < 0.8 ? "pw" : "bad", clientId: e.id });
      if (res.ok) e.room = room;
    } else if (op < 0.55) {
      mgr.leave(e.c);
      e.room = null;
    } else if (op < 0.85) {
      mgr.message(e.c, `m${step}`);
    } else {
      clock.advance(Math.floor(rnd() * 4_000));
    }

    // ---- invariants ----
    const snap = mgr.inspect();
    expect(snap.length).toBeLessThanOrEqual(cfg.maxRooms);
    let total = 0;
    for (const r of snap) {
      const lower = r.members.map((n) => n.toLowerCase());
      expect(new Set(lower).size).toBe(lower.length); // names unique, case-insensitively
      expect(r.members.length).toBeLessThanOrEqual(cfg.maxMembersPerRoom);
      expect(r.logIds.length).toBeLessThanOrEqual(cfg.maxLogEvents);
      for (let i = 1; i < r.logIds.length; i++) expect(r.logIds[i]!).toBeGreaterThan(r.logIds[i - 1]!);
      expect(r.hasTimer).toBe(r.members.length === 0); // timer <=> empty
      total += r.members.length;
    }
    expect(mgr.stats().members).toBe(total);
    expect(total).toBe(conns.filter((x) => x.room !== null).length); // matches the model's view
  }

  for (const e of conns) mgr.leave(e.c);
  clock.advance(cfg.graceMs + cfg.leaveGraceMs + 1);
  expect(mgr.inspect()).toEqual([]); // nothing leaks once everyone is gone
  expect(clock.pending).toBe(0);
}

test("model-based: random join/leave/message/time sequences keep all invariants", () => {
  for (let seed = 1; seed <= 200; seed++) runSeed(seed, 600, 0);
  for (let seed = 1; seed <= 100; seed++) runSeed(seed, 600, 2_000);
});
