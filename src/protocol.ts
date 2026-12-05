export const PROTOCOL_VERSION = 1;
export const MAX_PASSWORD_CHARS = 128;
export const MAX_CLIENT_ID_CHARS = 64;

export type ErrorCode =
  | "bad_frame"
  | "unsupported_version"
  | "bad_room"
  | "bad_password"
  | "room_full"
  | "server_full"
  | "rate_limited"
  | "join_timeout"
  | "already_joined"
  | "not_joined"
  | "empty_message"
  | "message_too_long";

/** Application WebSocket close codes (4000-4999 is the private-use range). */
export const CloseCode = {
  JoinTimeout: 4001, // retry is fine
  AuthFailed: 4002, // wrong password / bad room / full; do NOT auto-retry
  Replaced: 4003, // same clientId joined from a new socket; do NOT auto-retry
  ProtocolError: 4005, // client bug; do NOT auto-retry
} as const;

export type ChatEvent =
  | { id: number; ts: number; kind: "msg"; from: string; body: string }
  | { id: number; ts: number; kind: "join" | "leave"; from: string };

export type JoinFrame = {
  t: "join";
  v: number;
  room: string;
  name: string;
  password: string;
  clientId: string;
};
export type MsgFrame = { t: "msg"; body: string };
export type PongFrame = { t: "pong" };
export type ClientFrame = JoinFrame | MsgFrame | PongFrame;

export type ServerFrame =
  | { t: "welcome"; you: string; created: boolean; members: string[]; log: ChatEvent[] }
  | ({ t: "event" } & ChatEvent)
  | { t: "ping" }
  | { t: "error"; code: ErrorCode };

export type ParseResult = { ok: true; frame: ClientFrame } | { ok: false; code: ErrorCode };

const BAD: ParseResult = { ok: false, code: "bad_frame" };

/** Validates shape only. Content rules (name charset, body length) live in rooms.ts / names.ts. */
export function parseClientFrame(raw: unknown): ParseResult {
  if (typeof raw !== "string") return BAD; // binary frames are not part of the protocol
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return BAD;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return BAD;
  const o = v as Record<string, unknown>;

  switch (o.t) {
    case "join": {
      if (
        typeof o.v !== "number" ||
        typeof o.room !== "string" ||
        typeof o.name !== "string" ||
        typeof o.password !== "string" ||
        typeof o.clientId !== "string"
      ) return BAD;
      if (o.v !== PROTOCOL_VERSION) return { ok: false, code: "unsupported_version" };
      if (o.password.length < 1 || o.password.length > MAX_PASSWORD_CHARS) return BAD;
      if (o.clientId.length < 1 || o.clientId.length > MAX_CLIENT_ID_CHARS) return BAD;
      return {
        ok: true,
        frame: { t: "join", v: o.v, room: o.room, name: o.name, password: o.password, clientId: o.clientId },
      };
    }
    case "msg":
      if (typeof o.body !== "string") return BAD;
      return { ok: true, frame: { t: "msg", body: o.body } };
    case "pong":
      return { ok: true, frame: { t: "pong" } };
    default:
      return BAD;
  }
}
