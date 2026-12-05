export type Clock = () => number;

/** Classic token bucket. `now` is injectable so tests control time. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private readonly ratePerSec: number;
  private readonly burst: number;
  private readonly now: Clock;

  constructor(ratePerSec: number, burst: number, now: Clock = () => performance.now()) {
    this.ratePerSec = ratePerSec;
    this.burst = burst;
    this.now = now;
    this.tokens = burst;
    this.last = now();
  }

  take(): boolean {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.ratePerSec);
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Sliding-window failure counter keyed by IP (or anything else). */
export class FailureTracker {
  private hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: Clock;

  constructor(max: number, windowMs: number, now: Clock = () => performance.now()) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (arr.length === 0) this.hits.delete(key);
    else this.hits.set(key, arr);
    return arr;
  }

  isBlocked(key: string): boolean {
    return this.recent(key).length >= this.max;
  }

  record(key: string): void {
    const arr = this.recent(key);
    arr.push(this.now());
    this.hits.set(key, arr);
  }

  /** Call from a timer so keys that never come back don't accumulate. */
  sweep(): void {
    for (const key of [...this.hits.keys()]) this.recent(key);
  }

  get size(): number {
    return this.hits.size;
  }
}
