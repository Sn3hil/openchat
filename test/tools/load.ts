// bun test/tools/load.ts ws://127.0.0.1:3000/ws --rooms 20 --per-room 10 --rate 1 --secs 30
// Start the server with a higher MSG_RATE_PER_SEC / MSG_BURST / MAX_ROOMS and ENABLE_STATS=1 for big runs.
const url = Bun.argv[2] ?? "ws://127.0.0.1:3000/ws";
const opt = (k: string, d: number) => {
  const i = Bun.argv.indexOf(`--${k}`);
  return i === -1 ? d : Number(Bun.argv[i + 1]);
};
const rooms = opt("rooms", 10), perRoom = opt("per-room", 5), rate = opt("rate", 1), secs = opt("secs", 20);

const latencies: number[] = [];
let errors = 0, rateLimited = 0, closed = 0;

function startClient(room: string, idx: number) {
  const name = `${room}-u${idx}`;
  let assignedName = name;
  const ws = new WebSocket(url);
  let timer: ReturnType<typeof setInterval>;
  ws.onopen = () => ws.send(JSON.stringify({ t: "join", v: 1, room, name, password: "pw", clientId: crypto.randomUUID() }));
  ws.onmessage = (e) => {
    const f = JSON.parse(String(e.data));
    if (f.t === "welcome") {
      assignedName = f.you;
      timer = setInterval(() => ws.send(JSON.stringify({ t: "msg", body: `${Date.now()}|${assignedName}` })), 1000 / rate);
    } else if (f.t === "event" && f.kind === "msg" && f.body.endsWith(`|${assignedName}`)) {
      latencies.push(Date.now() - Number(f.body.split("|")[0])); // round trip for our own message
    } else if (f.t === "error") f.code === "rate_limited" ? rateLimited++ : errors++;
  };
  ws.onclose = () => { clearInterval(timer); closed++; };
  return ws;
}

const sockets: WebSocket[] = [];
for (let r = 0; r < rooms; r++) for (let i = 0; i < perRoom; i++) sockets.push(startClient(`load-${r}`, i));

await Bun.sleep(secs * 1000);
sockets.forEach((s) => s.close());
await Bun.sleep(500);

latencies.sort((a, b) => a - b);
const q = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] ?? NaN;
console.log({ clients: sockets.length, echoes: latencies.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), errors, rateLimited, unexpectedCloses: closed - sockets.length });
