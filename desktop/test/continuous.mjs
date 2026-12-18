// Plays a recording with pauses and checks that one open session splits it into instructions.
// Usage: node scripts/build.mjs --test && node test/continuous.mjs file.aiff
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Endpoint } from "../dist/test/endpoint.mjs";
const p = spawn("dist/hark-helper", { stdio: ["pipe", "pipe", "inherit"] });
let id = 0, t0 = 0, ep, text = "", busy = false; const wait = new Map();
const call = (cmd, a = {}) => new Promise((r) => { wait.set(++id, r); p.stdin.write(JSON.stringify({ id, cmd, ...a }) + "\n"); });
createInterface({ input: p.stdout }).on("line", async (l) => {
  const m = JSON.parse(l), now = Date.now();
  if (m.id) return wait.get(m.id)?.(m);
  if (m.event === "transcript") { if (process.env.VERBOSE) console.log(now - t0, m.final, "|", m.live); text = (m.final + m.live).trim(); ep?.text(text, now); }
  if (m.event === "level" && ep?.level(m.value, now) === "done") { if (busy) return; busy = true; const r = await call("listen.cut"); ep.next(Date.now()); busy = false; console.log(`${now - t0}ms, cut took ${Date.now() - now}ms:`, r.result ?? r); }
  if (m.event === "file.end") setTimeout(() => p.stdin.end(), 500);
});
await call("listen.prepare", { locale: "en-US" });
t0 = Date.now(); ep = new Endpoint(800, t0);
await call("listen.start", { locale: "en-US", file: process.argv[2] });
