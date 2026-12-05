// Interactive reference client. Doubles as living documentation of the protocol for the real client.
//   bun test/tools/fake-client.ts [url] [room] [name] [password]
// Type a line + Enter to send it. Ctrl-C to quit.
const [url = "ws://127.0.0.1:3000/ws", room = "test", name = "cli", password = "pw"] = Bun.argv.slice(2);
const clientId = crypto.randomUUID(); // one per process run: reconnects keep the name, other devices don't

let ws: WebSocket | undefined;
let attempt = 0;
const fatalCodes = new Set([4002, 4003, 4005]); // see "Client obligations" in SERVER_PLAN.md

const WATCHDOG_MS = 75_000;

function connect() {
  const sock = (ws = new WebSocket(url));
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const bumpWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      console.log("* watchdog timeout; reconnecting");
      sock.close();
    }, WATCHDOG_MS);
  };
  sock.onopen = () => {
    bumpWatchdog();
    sock.send(JSON.stringify({ t: "join", v: 1, room, name, password, clientId }));
  };
  sock.onmessage = (e) => {
    bumpWatchdog();
    const f = JSON.parse(String(e.data));
    if (f.t === "welcome") {
      attempt = 0;
      console.log(`* joined "${room}" as ${f.you}${f.created ? " (created)" : ""}; members: ${f.members.join(", ")}`);
      for (const ev of f.log) print(ev);
    } else if (f.t === "event") print(f);
    else if (f.t === "error") console.log(`! ${f.code}`);
  };
  sock.onclose = (e) => {
    clearTimeout(watchdog);
    console.log(`* closed ${e.code} ${e.reason}`);
    if (fatalCodes.has(e.code)) process.exit(1);
    const delay = Math.min(30_000, 1000 * 2 ** attempt++) * (0.5 + Math.random() / 2);
    console.log(`* reconnecting in ${Math.round(delay)} ms`);
    setTimeout(connect, delay);
  };
}

function print(ev: any) {
  const t = new Date(ev.ts).toLocaleTimeString();
  if (ev.kind === "msg") console.log(`[${t}] <${ev.from}> ${ev.body}`);
  else console.log(`[${t}] -- ${ev.from} ${ev.kind === "join" ? "joined" : "left"}`);
}

connect();
for await (const line of console) {
  if (line.trim() && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "msg", body: line }));
}
