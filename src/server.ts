import type { ServerWebSocket } from "bun";
import { getClientIp } from "./clientip";
import type { Config } from "./config";
import { CloseCode, parseClientFrame, type ErrorCode, type ServerFrame } from "./protocol";
import { FailureTracker } from "./ratelimit";
import { RoomManager, type Conn } from "./rooms";

interface WSData {
  ip: string;
  /** Wrapper we create in open(), so room state never depends on Bun's socket object identity. */
  conn: Conn | null;
  joined: boolean;
  joinTimer: ReturnType<typeof setTimeout> | null;
}

export function createServer(cfg: Config) {
  const rooms = new RoomManager(cfg);
  const failures = new FailureTracker(cfg.authFailMax, cfg.authFailWindowMs);
  const connsPerIp = new Map<string, number>();
  const startedAt = Date.now();

  const sendError = (ws: ServerWebSocket<WSData>, code: ErrorCode): void => {
    ws.send(JSON.stringify({ t: "error", code } satisfies ServerFrame));
  };

  const reject = (ws: ServerWebSocket<WSData>, code: ErrorCode, closeCode: number) => {
    if (ws.data.joinTimer) {
      clearTimeout(ws.data.joinTimer);
      ws.data.joinTimer = null;
    }
    sendError(ws, code);
    ws.close(closeCode, code);
  };

  const server = Bun.serve({
    hostname: cfg.host, // keep 127.0.0.1: cloudflared connects locally, nothing else should reach us
    port: cfg.port, // 0 = pick a free port (tests)

    fetch(req, server) {
      const { pathname } = new URL(req.url);

      if (pathname === "/ws") {
        const ip = getClientIp(req, server, cfg.trustCfHeader);
        if (failures.isBlocked(ip)) return new Response("too many attempts", { status: 429 });
        if ((connsPerIp.get(ip) ?? 0) >= cfg.maxConnsPerIp) {
          return new Response("too many connections", { status: 429 });
        }
        const upgraded = server.upgrade(req, {
          data: { ip, conn: null, joined: false, joinTimer: null },
        });
        return upgraded ? undefined : new Response("expected a WebSocket upgrade", { status: 426 });
      }

      if (pathname === "/healthz") return new Response("ok");

      if (pathname === "/stats" && cfg.enableStats) {
        return Response.json({
          ...rooms.stats(),
          rssMb: Math.round(process.memoryUsage().rss / 1048576),
          uptimeS: Math.round((Date.now() - startedAt) / 1000),
          trackedIps: connsPerIp.size,
        });
      }

      return new Response("not found", { status: 404 });
    },

    websocket: {
      data: {} as WSData,
      maxPayloadLength: 8 * 1024, // frames are tiny; anything bigger is abuse
      idleTimeout: cfg.idleTimeoutS, // Bun pings shortly before this expires (sendPings defaults to on)
      sendPings: true,
      backpressureLimit: 256 * 1024, // kick slow consumers instead of buffering forever
      closeOnBackpressureLimit: true,

      open(ws) {
        ws.data.conn = {
          send: (d) => ws.send(d),
          close: (code, reason) => ws.close(code, reason),
        };
        connsPerIp.set(ws.data.ip, (connsPerIp.get(ws.data.ip) ?? 0) + 1);
        ws.data.joinTimer = setTimeout(() => {
          if (!ws.data.joined) reject(ws, "join_timeout", CloseCode.JoinTimeout);
        }, cfg.joinTimeoutMs);
      },

      message(ws, raw) {
        const parsed = parseClientFrame(raw); // non-string (binary) frames fail here
        if (!parsed.ok) return reject(ws, parsed.code, CloseCode.ProtocolError);
        const frame = parsed.frame;
        const conn = ws.data.conn!;

        if (!ws.data.joined) {
          if (frame.t !== "join") return reject(ws, "not_joined", CloseCode.ProtocolError);
          const res = rooms.join(conn, frame); // sends `welcome` itself on success
          if (!res.ok) {
            if (res.code === "bad_password") failures.record(ws.data.ip);
            return reject(ws, res.code, CloseCode.AuthFailed);
          }
          ws.data.joined = true;
          if (ws.data.joinTimer) {
            clearTimeout(ws.data.joinTimer);
            ws.data.joinTimer = null;
          }
          return;
        }

        switch (frame.t) {
          case "msg": {
            const res = rooms.message(conn, frame.body);
            if (!res.ok) sendError(ws, res.code); // soft error: connection stays open
            return;
          }
          case "pong":
            return; // idleTimeout already counts any inbound frame as activity
          case "join":
            return sendError(ws, "already_joined");
        }
      },

      close(ws) {
        if (ws.data.joinTimer) {
          clearTimeout(ws.data.joinTimer);
          ws.data.joinTimer = null;
        }
        if (ws.data.conn) rooms.leave(ws.data.conn);
        const n = (connsPerIp.get(ws.data.ip) ?? 1) - 1;
        if (n <= 0) connsPerIp.delete(ws.data.ip);
        else connsPerIp.set(ws.data.ip, n);
      },
    },
  });

  const pingTimer = setInterval(() => rooms.pingAll(), cfg.pingIntervalMs);
  const sweepTimer = setInterval(() => failures.sweep(), 60_000);

  return {
    server,
    rooms,
    failures,
    stop() {
      clearInterval(pingTimer);
      clearInterval(sweepTimer);
      rooms.shutdown(1001, "server_shutdown");
      server.stop(true);
    },
  };
}
