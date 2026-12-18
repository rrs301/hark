import { shell as electronShell } from "electron";
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Shell } from "./agent.ts";

const run = (file: string, args: string[], opts: { signal?: AbortSignal; timeout?: number } = {}) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { timeout: 15000, maxBuffer: 4 << 20, ...opts }, (err, out, errOut) =>
      err ? reject(new Error(errOut.trim() || err.message)) : resolve(out.trim()));
  });

async function installedApps(): Promise<string[]> {
  const dirs = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")];
  const lists = await Promise.all(dirs.map((d) => readdir(d).catch(() => [] as string[])));
  return [...new Set(lists.flat().filter((f) => f.endsWith(".app")).map((f) => f.slice(0, -4)))];
}

export const macShell: Shell = {
  async openApp(name) {
    const apps = await installedApps();
    const want = name.toLowerCase().replace(/\.app$/, "").trim();
    const match = apps.find((a) => a.toLowerCase() === want)
      ?? apps.filter((a) => a.toLowerCase().includes(want)).sort((a, b) => a.length - b.length)[0]
      ?? apps.filter((a) => want.includes(a.toLowerCase())).sort((a, b) => b.length - a.length)[0];
    try { await run("/usr/bin/open", ["-a", match ?? name]); return match ?? name; }
    catch { throw new Error(`No app called "${name}" was found. Installed apps: ${apps.sort().join(", ")}`); }
  },
  async open(target) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) { await electronShell.openExternal(target); return; }
    const err = await electronShell.openPath(target.replace(/^~(?=\/|$)/, homedir()));
    if (err) throw new Error(err);
  },
  async findFiles(name) {
    const out = await run("/usr/bin/mdfind", ["-onlyin", homedir(), "-name", name]);
    return out.split("\n").filter((p) => p && !/\/(Library|node_modules|\.[^/]+)\//.test(p)).slice(0, 15);
  },
  applescript: (script, signal) => run("/usr/bin/osascript", ["-e", script], { signal, timeout: 60000 }),
};
