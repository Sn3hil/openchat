import { digest, verify } from "./auth";
import type { Config } from "./config";
import { assignName, DEFAULT_NAME, normalizeRoom, sanitizeName } from "./names";
import { CloseCode, type ChatEvent, type ErrorCode, type ServerFrame } from "./protocol";
import { TokenBucket } from "./ratelimit";

/** Anything we can push text to. server.ts wraps Bun's ServerWebSocket in this. */
export interface Conn {
  send(data: string): unknown;
  close(code?: number, reason?: string): unknown;
}

export interface Scheduler {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface Options {
  /** Wall clock in ms. Used for event timestamps and the per-member rate limiter. */
  now?: () => number;
  scheduler?: Scheduler;
}

interface Member {
  name: string;
  clientId: string;
  bucket: TokenBucket;
}

interface PendingLeave {
  name: string;
  timer: unknown;
}

interface Room {
  key: string;
  pwDigest: Buffer;
  members: Map<Conn, Member>;
  pendingLeaves: Map<string, PendingLeave>;
  log: ChatEvent[];
  nextId: number;
  destroyTimer: unknown | null;
}

export type JoinInput = { room: string; name: string; password: string; clientId: string };
export type JoinResult = { ok: true; you: string; created: boolean } | { ok: false; code: ErrorCode };
export type SendResult = { ok: true } | { ok: false; code: ErrorCode };

const PING = JSON.stringify({ t: "ping" } satisfies ServerFrame);

const defaultScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly byConn = new Map<Conn, Room>();
  private readonly cfg: Config;
  private readonly now: () => number;
  private readonly sched: Scheduler;

  constructor(cfg: Config, opts: Options = {}) {
    this.cfg = cfg;
    this.now = opts.now ?? Date.now;
    this.sched = opts.scheduler ?? defaultScheduler;
  }

  join(conn: Conn, input: JoinInput): JoinResult {
    if (this.byConn.has(conn)) return { ok: false, code: "already_joined" };

    const key = normalizeRoom(input.room, this.cfg.maxRoomChars);
    if (key === null) return { ok: false, code: "bad_room" };

    // NOTE: everything from here to `rooms.set` is synchronous on purpose. Two
    // simultaneous first-joiners cannot interleave, so the first one to run
    // sets the password.
    let room = this.rooms.get(key);
    let created = false;
    if (!room) {
      if (this.rooms.size >= this.cfg.maxRooms) return { ok: false, code: "server_full" };
      room = {
        key,
        pwDigest: digest(input.password),
        members: new Map(),
        pendingLeaves: new Map(),
        log: [],
        nextId: 1,
        destroyTimer: null,
      };
      this.rooms.set(key, room);
      created = true;
    } else if (!verify(room.pwDigest, input.password)) {
      // A failed attempt must NOT cancel the grace timer of an empty room.
      return { ok: false, code: "bad_password" };
    }

    if (room.destroyTimer !== null) {
      this.sched.clear(room.destroyTimer);
      room.destroyTimer = null;
    }

    // Reconnect takeover: same clientId already present -> evict the stale
    // socket and keep its name. clientId is never broadcast to other members.
    let name: string | null = null;
    let silentRejoin = false;
    for (const [oldConn, m] of room.members) {
      if (m.clientId === input.clientId) {
        room.members.delete(oldConn);
        this.byConn.delete(oldConn); // so oldConn's later `close` event is a no-op
        oldConn.close(CloseCode.Replaced, "replaced");
        name = m.name;
        silentRejoin = true;
        break;
      }
    }

    // Pending-leave reconnect: same clientId disconnected briefly (e.g. tunnel reset)
    // and rejoined within leaveGraceMs -> cancel the leave announcement and suppress join.
    if (name === null) {
      if (room.members.size >= this.cfg.maxMembersPerRoom) return { ok: false, code: "room_full" };
      const pending = room.pendingLeaves.get(input.clientId);
      if (pending) {
        this.sched.clear(pending.timer);
        room.pendingLeaves.delete(input.clientId);
        const taken = new Set<string>();
        for (const m of room.members.values()) taken.add(m.name.toLowerCase());
        if (!taken.has(pending.name.toLowerCase())) {
          name = pending.name;
          silentRejoin = true;
        }
      }
    }

    if (name === null) {
      const taken = new Set<string>();
      for (const m of room.members.values()) taken.add(m.name.toLowerCase());
      const base = sanitizeName(input.name, this.cfg.maxNameChars) || DEFAULT_NAME;
      name = assignName(base, taken, this.cfg.maxNameChars);
    }

    room.members.set(conn, {
      name,
      clientId: input.clientId,
      bucket: new TokenBucket(this.cfg.msgRatePerSec, this.cfg.msgBurst, this.now),
    });
    this.byConn.set(conn, room);

    if (!silentRejoin) {
      const ev: ChatEvent = { ...this.stamp(room), kind: "join", from: name };
      this.record(room, ev);
      this.broadcast(room, { t: "event", ...ev }, conn);
    }

    const welcome: ServerFrame = {
      t: "welcome",
      you: name,
      created,
      members: [...room.members.values()].map((m) => m.name),
      log: room.log,
    };
    conn.send(JSON.stringify(welcome));
    return { ok: true, you: name, created };
  }

  message(conn: Conn, rawBody: string): SendResult {
    const room = this.byConn.get(conn);
    const member = room?.members.get(conn);
    if (!room || !member) return { ok: false, code: "not_joined" };
    if (!member.bucket.take()) return { ok: false, code: "rate_limited" };

    const body = rawBody
      .replace(/[\t\r\n]+/g, " ")
      .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "") // controls + bidi overrides
      .trim();
    if (body.length === 0) return { ok: false, code: "empty_message" };
    if (Array.from(body).length > this.cfg.maxBodyChars) return { ok: false, code: "message_too_long" };

    const ev: ChatEvent = { ...this.stamp(room), kind: "msg", from: member.name, body };
    this.record(room, ev);
    this.broadcast(room, { t: "event", ...ev }); // includes the sender: server order is the truth
    return { ok: true };
  }

  leave(conn: Conn): void {
    const room = this.byConn.get(conn);
    const member = room?.members.get(conn);
    if (!room || !member) return;
    this.byConn.delete(conn);
    room.members.delete(conn);

    if (this.cfg.leaveGraceMs <= 0) {
      const ev: ChatEvent = { ...this.stamp(room), kind: "leave", from: member.name };
      this.record(room, ev);
      this.broadcast(room, { t: "event", ...ev });
    } else {
      const existing = room.pendingLeaves.get(member.clientId);
      if (existing) {
        this.sched.clear(existing.timer);
        room.pendingLeaves.delete(member.clientId);
      }
      const timer = this.sched.set(() => {
        if (this.rooms.get(room.key) !== room) return;
        const p = room.pendingLeaves.get(member.clientId);
        if (!p) return;
        room.pendingLeaves.delete(member.clientId);
        const ev: ChatEvent = { ...this.stamp(room), kind: "leave", from: p.name };
        this.record(room, ev);
        this.broadcast(room, { t: "event", ...ev });
      }, this.cfg.leaveGraceMs);
      room.pendingLeaves.set(member.clientId, { name: member.name, timer });
    }

    if (room.members.size === 0) {
      room.destroyTimer = this.sched.set(() => {
        if (room.members.size === 0 && this.rooms.get(room.key) === room) {
          this.clearPendingLeaves(room);
          this.rooms.delete(room.key);
        }
      }, this.cfg.graceMs);
    }
  }

  /** Sends the app-level heartbeat to every joined socket. */
  pingAll(): void {
    for (const room of this.rooms.values()) for (const c of room.members.keys()) c.send(PING);
  }

  closeAll(code: number, reason: string): void {
    for (const room of this.rooms.values()) for (const c of room.members.keys()) c.close(code, reason);
  }

  /** Closes all members and clears all rooms and grace timers on server shutdown. */
  shutdown(code: number, reason: string): void {
    for (const room of this.rooms.values()) {
      if (room.destroyTimer !== null) {
        this.sched.clear(room.destroyTimer);
        room.destroyTimer = null;
      }
      this.clearPendingLeaves(room);
      for (const c of room.members.keys()) c.close(code, reason);
    }
    this.rooms.clear();
    this.byConn.clear();
  }

  stats(): { rooms: number; members: number } {
    return { rooms: this.rooms.size, members: this.byConn.size };
  }

  /** Test/debug aid: a plain-data view of internal state. Never expose over the network. */
  inspect() {
    return [...this.rooms.values()].map((r) => ({
      key: r.key,
      members: [...r.members.values()].map((m) => m.name),
      logIds: r.log.map((e) => e.id),
      hasTimer: r.destroyTimer !== null,
      pendingLeaves: r.pendingLeaves.size,
    }));
  }

  private clearPendingLeaves(room: Room): void {
    for (const p of room.pendingLeaves.values()) this.sched.clear(p.timer);
    room.pendingLeaves.clear();
  }

  private stamp(room: Room): { id: number; ts: number } {
    return { id: room.nextId++, ts: this.now() };
  }

  private record(room: Room, ev: ChatEvent): void {
    room.log.push(ev);
    const excess = room.log.length - this.cfg.maxLogEvents;
    if (excess > 0) room.log.splice(0, excess);
  }

  private broadcast(room: Room, frame: ServerFrame, except?: Conn): void {
    const data = JSON.stringify(frame); // serialise once, not once per member
    for (const c of room.members.keys()) if (c !== except) c.send(data);
  }
}
