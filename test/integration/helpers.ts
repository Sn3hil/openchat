import { loadConfig, type Config } from "../../src/config";
import net from "node:net";
import { createServer } from "../../src/server";

type Frame = Record<string, any>;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor(pred: () => boolean, timeoutMs = 1000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await sleep(5);
  }
}

/** Real Bun.serve on a free port, in-process, so tests can also inspect `rooms`. */
export function startTestServer(overrides: Partial<Config> = {}) {
  const cfg: Config = { ...loadConfig({}), port: 0, ...overrides };
  const app = createServer(cfg);
  const port = app.server.port;
  if (port === undefined) throw new Error("server failed to bind a port");
  return { app, rooms: app.rooms, port, url: `ws://127.0.0.1:${port}/ws`, httpUrl: `http://127.0.0.1:${port}` };
}

export class TestClient {
  readonly frames: Frame[] = [];
  closeInfo: { code: number; reason: string } | null = null;
  private cursor = 0;
  private readonly ws: WebSocket;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (e) => this.frames.push(JSON.parse(String(e.data))));
    ws.addEventListener("close", (e) => (this.closeInfo = { code: e.code, reason: e.reason }));
  }

  /** `headers` is a Bun extension to the WebSocket constructor; used to fake CF-Connecting-IP. */
  static connect(url: string, headers?: Record<string, string>): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = headers ? new WebSocket(url, { headers } as any) : new WebSocket(url);
      const c = new TestClient(ws);
      ws.addEventListener("open", () => resolve(c), { once: true });
      ws.addEventListener("error", () => reject(new Error("connect failed")), { once: true });
    });
  }

  send(frame: object) {
    this.ws.send(JSON.stringify(frame));
  }
  sendRaw(data: string | Uint8Array) {
    this.ws.send(data);
  }

  /** Sends `join` and resolves with the `welcome` or `error` frame. */
  join(room: string, name: string, o: { password?: string; clientId?: string; v?: number } = {}) {
    this.send({
      t: "join",
      v: o.v ?? 1,
      room,
      name,
      password: o.password ?? "pw",
      clientId: o.clientId ?? crypto.randomUUID(),
    });
    return this.next((f) => f.t === "welcome" || f.t === "error");
  }

  /** Next unread frame matching `match` (default: any non-ping). Non-matching frames are consumed. */
  async next(match: (f: Frame) => boolean = (f) => f.t !== "ping", timeoutMs = 1000): Promise<Frame> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      while (this.cursor < this.frames.length) {
        const f = this.frames[this.cursor++]!;
        if (match(f)) return f;
      }
      if (Date.now() > end) {
        throw new Error(`timed out; unread frames: ${JSON.stringify(this.frames.slice(this.cursor))}`);
      }
      await sleep(5);
    }
  }

  async closed(timeoutMs = 1000) {
    await waitFor(() => this.closeInfo !== null, timeoutMs);
    return this.closeInfo!;
  }

  close() {
    this.ws.close();
  }
}

/**
 * A hand-rolled WebSocket peer over a raw TCP socket. It completes the handshake and sends a
 * (correctly masked) join frame, then never reads or answers anything, which lets tests simulate
 * a half-open connection (never replies to pings) or an abrupt drop (socket.destroy(), no close frame).
 */
export function rawJoin(port: number, room: string, name: string, clientId = "raw-1"): Promise<net.Socket> {
  const maskedText = (payload: string) => {
    const data = Buffer.from(payload);
    if (data.length > 125) throw new Error("rawJoin only supports short frames");
    const mask = crypto.getRandomValues(new Uint8Array(4));
    const body = Buffer.from(data.map((b, i) => b ^ mask[i % 4]!));
    return Buffer.concat([Buffer.from([0x81, 0x80 | data.length, ...mask]), body]);
  };
  return new Promise((resolve, reject) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(
        "GET /ws HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    s.once("error", reject);
    s.once("data", (d) => {
      if (!String(d).startsWith("HTTP/1.1 101")) return reject(new Error(String(d)));
      s.write(maskedText(JSON.stringify({ t: "join", v: 1, room, name, password: "pw", clientId })));
      resolve(s);
    });
  });
}
