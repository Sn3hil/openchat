import { loadConfig, type Config } from "../../src/config";
import type { Conn, Scheduler } from "../../src/rooms";

export class FakeConn implements Conn {
  sent: Array<Record<string, any>> = [];
  closed: { code?: number; reason?: string } | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  /** Events (not welcome/ping) received so far. */
  get events() {
    return this.sent.filter((f) => f.t === "event");
  }
  get welcome() {
    return this.sent.find((f) => f.t === "welcome");
  }
}

/** Manual clock + timers: advance() fires due timers synchronously. */
export class FakeClock implements Scheduler {
  now = 1_000_000;
  private id = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  set(fn: () => void, ms: number) {
    const id = ++this.id;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  }
  clear(h: unknown) {
    this.timers.delete(h as number);
  }
  advance(ms: number) {
    this.now += ms;
    for (const [id, t] of [...this.timers]) {
      if (t.at <= this.now) {
        this.timers.delete(id);
        t.fn();
      }
    }
  }
  get pending() {
    return this.timers.size;
  }
}

export const testConfig = (o: Partial<Config> = {}): Config => ({
  ...loadConfig({}),
  leaveGraceMs: 0,
  ...o,
});
export const J = (room: string, name: string, password = "pw", clientId: string = crypto.randomUUID()) => ({
  room,
  name,
  password,
  clientId,
});
