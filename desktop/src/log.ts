import { app } from "electron";
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export const logFile = () => `${app.getPath("logs")}/hark.log`;

/** A small local log of actions and errors. It leaves out what the user said or typed, and keys. */
export function log(line: string) {
  try {
    const f = logFile();
    mkdirSync(dirname(f), { recursive: true });
    try { if (statSync(f).size > 1_000_000) renameSync(f, `${f}.old`); } catch { /* no log yet */ }
    const safe = line.replace(/sk-ant-[\w-]+|AIza[\w-]+|AQ\.[\w-]+/g, "<key>").replace(/\s+/g, " ").slice(0, 500);
    appendFileSync(f, `${new Date().toISOString()} ${safe}\n`, { mode: 0o600 });
  } catch { /* logging must never break a task */ }
}
