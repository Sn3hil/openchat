export interface Config {
  host: string;
  port: number;
  /** How long an empty room survives before it is destroyed. */
  graceMs: number;
  /** How long a disconnected clientId's leave/join announcements are held for instant reconnects. */
  leaveGraceMs: number;
  maxRooms: number;
  maxMembersPerRoom: number;
  /** Events (messages + join/leave) kept per room for scrollback. */
  maxLogEvents: number;
  maxBodyChars: number;
  maxNameChars: number;
  maxRoomChars: number;
  /** A socket must send its `join` frame within this long or it is closed. */
  joinTimeoutMs: number;
  /** App-level heartbeat interval (server -> client `{"t":"ping"}`). */
  pingIntervalMs: number;
  /** Bun idle timeout in seconds; Bun pings shortly before it expires. */
  idleTimeoutS: number;
  msgRatePerSec: number;
  msgBurst: number;
  authFailMax: number;
  authFailWindowMs: number;
  maxConnsPerIp: number;
  /** Trust the CF-Connecting-IP header. Only safe when bound to 127.0.0.1 behind cloudflared. */
  trustCfHeader: boolean;
  enableStats: boolean;
}

type Env = Record<string, string | undefined>;

function num(env: Env, key: string, fallback: number, min = 0, max = Infinity): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`${key} must be a number in [${min}, ${max}], got "${raw}"`);
  }
  return n;
}

function flag(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const v = raw.toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`${key} must be a boolean, got "${raw}"`);
}

export function loadConfig(env: Env = process.env): Config {
  return {
    host: env.HOST || "127.0.0.1",
    port: num(env, "PORT", 3000),
    graceMs: num(env, "GRACE_MS", 60_000),
    leaveGraceMs: num(env, "LEAVE_GRACE_MS", 5_000, 0),
    maxRooms: num(env, "MAX_ROOMS", 100, 1),
    maxMembersPerRoom: num(env, "MAX_MEMBERS_PER_ROOM", 50, 1),
    maxLogEvents: num(env, "MAX_LOG_EVENTS", 500, 1),
    maxBodyChars: num(env, "MAX_BODY_CHARS", 1000, 1),
    maxNameChars: num(env, "MAX_NAME_CHARS", 24, 8), // >= 8 so a "_9999" suffix always fits
    maxRoomChars: num(env, "MAX_ROOM_CHARS", 48, 1),
    joinTimeoutMs: num(env, "JOIN_TIMEOUT_MS", 5_000, 1),
    pingIntervalMs: num(env, "PING_INTERVAL_MS", 30_000, 1),
    idleTimeoutS: num(env, "IDLE_TIMEOUT_S", 60, 8, 960),
    msgRatePerSec: num(env, "MSG_RATE_PER_SEC", 2, 0.1),
    msgBurst: num(env, "MSG_BURST", 8, 1),
    authFailMax: num(env, "AUTH_FAIL_MAX", 8, 1),
    authFailWindowMs: num(env, "AUTH_FAIL_WINDOW_MS", 60_000, 1),
    maxConnsPerIp: num(env, "MAX_CONNS_PER_IP", 20, 1),
    trustCfHeader: flag(env, "TRUST_CF_HEADER", true),
    enableStats: flag(env, "ENABLE_STATS", false),
  };
}
