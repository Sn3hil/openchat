import { loadConfig } from "./config";
import { createServer } from "./server";

const cfg = loadConfig(); // throws on bad env -> process exits non-zero, systemd shows why
const app = createServer(cfg);

console.log(JSON.stringify({ msg: "listening", host: cfg.host, port: app.server.port, graceMs: cfg.graceMs }));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(JSON.stringify({ msg: "shutting down", sig }));
    app.stop();
    process.exit(0);
  });
}
