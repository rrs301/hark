import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";

export type Json = Record<string, unknown>;
export interface Mac {
  call<T = Json>(cmd: string, args?: Json): Promise<T>;
}

/** Talks to the native helper over line-delimited JSON. Restarts it if it dies. */
export class Helper extends EventEmitter implements Mac {
  private child?: ChildProcessWithoutNullStreams;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private nextId = 0;
  private closed = false;

  constructor(private path: string) {
    super();
    this.start();
  }

  private start() {
    const child = spawn(this.path, [], { stdio: "pipe" });
    this.child = child;
    child.stdin.on("error", () => {});
    child.on("error", (e) => this.emit("failure", e.message));
    child.on("exit", () => {
      if (this.child !== child) return;
      for (const w of this.waiting.values()) w.reject(new Error("The Mac helper stopped."));
      this.waiting.clear();
      if (this.closed) return;
      this.emit("stopped");
      setTimeout(() => this.start(), 500);
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let m: Json;
      try { m = JSON.parse(line); } catch { return; }
      if (typeof m.event === "string") { this.emit(m.event, m); return; }
      const w = this.waiting.get(m.id as number);
      if (!w) return;
      this.waiting.delete(m.id as number);
      if (m.ok) w.resolve(m.result as never);
      else w.reject(new Error(String(m.error)));
    });
  }

  call<T = Json>(cmd: string, args: Json = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child?.stdin.write(JSON.stringify({ ...args, id, cmd }) + "\n");
    });
  }

  close() {
    this.closed = true;
    this.child?.stdin.end();
  }
}
