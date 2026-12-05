import { describe, expect, test } from "bun:test";
import { FailureTracker, TokenBucket } from "../../src/ratelimit";

describe("TokenBucket", () => {
  test("allows a burst, then refuses, then refills with time", () => {
    let t = 0;
    const b = new TokenBucket(2, 3, () => t); // 2/s, burst 3
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
    t += 500; // +1 token
    expect(b.take()).toBe(true);
    expect(b.take()).toBe(false);
    t += 60_000; // refill is capped at burst
    expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
  });
});

describe("FailureTracker", () => {
  test("blocks after max failures inside the window, unblocks after it", () => {
    let t = 0;
    const f = new FailureTracker(3, 1000, () => t);
    f.record("ip");
    f.record("ip");
    expect(f.isBlocked("ip")).toBe(false);
    f.record("ip");
    expect(f.isBlocked("ip")).toBe(true);
    expect(f.isBlocked("other")).toBe(false);
    t += 1001;
    expect(f.isBlocked("ip")).toBe(false);
  });
  test("sweep drops stale keys", () => {
    let t = 0;
    const f = new FailureTracker(3, 1000, () => t);
    f.record("a");
    f.record("b");
    expect(f.size).toBe(2);
    t += 5000;
    f.sweep();
    expect(f.size).toBe(0);
  });
});
