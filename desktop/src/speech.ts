import { GoogleGenAI } from "@google/genai";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** All engines give mono 16-bit little-endian samples at this rate. */
export const RATE = 24000;
export interface Engine { name: string; stream(text: string, signal: AbortSignal): AsyncIterable<Uint8Array> }

const language = (t: string) => (/[ऀ-ॿ]/.test(t) ? "hi" : "en");

export class CartesiaVoice implements Engine {
  name = "Cartesia";
  constructor(private key: string, private voice: string, private fetcher: typeof fetch = fetch) {}
  async *stream(text: string, signal: AbortSignal) {
    const r = await this.fetcher("https://api.cartesia.ai/tts/bytes", {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      headers: { authorization: `Bearer ${this.key}`, "cartesia-version": "2026-08-14", "content-type": "application/json" },
      body: JSON.stringify({
        model_id: "sonic-3.6", transcript: text, voice: { id: this.voice }, language: language(text),
        output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: RATE },
      }),
    });
    if (!r.ok || !r.body) throw new Error(r.status === 401 || r.status === 403 ? "Cartesia did not accept the API key." : `Cartesia returned an error (${r.status}): ${(await r.text()).slice(0, 200)}`);
    yield* r.body as unknown as AsyncIterable<Uint8Array>;
  }
}

export class GeminiVoice implements Engine {
  name = "Gemini";
  private ai: GoogleGenAI;
  constructor(key: string, private voice: string) { this.ai = new GoogleGenAI({ apiKey: key, httpOptions: { apiVersion: "v1beta" } }); }
  async *stream(text: string, signal: AbortSignal) {
    const events = await this.ai.interactions.create({
      model: "gemini-3.8-flash-lite-tts", input: text, stream: true,
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: RATE },
      generation_config: { speech_config: [{ voice: this.voice }] },
    }, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    for await (const e of events) {
      if (e.event_type === "step.delta" && e.delta.type === "audio" && e.delta.data) yield new Uint8Array(Buffer.from(e.delta.data, "base64"));
    }
  }
}

/** The voice chosen in System Settings. Works offline and needs no key. */
export class MacVoice implements Engine {
  name = "Mac";
  async *stream(text: string, signal: AbortSignal) {
    const dir = await mkdtemp(join(tmpdir(), "hark-"));
    try {
      const file = join(dir, "a.wav");
      await new Promise<void>((done, fail) => {
        const args = ["-o", file, "--file-format=WAVE", `--data-format=LEI16@${RATE}`, ...(language(text) === "hi" ? ["-v", "Lekha"] : []), "-f", "-"];
        const p = execFile("/usr/bin/say", args, { signal, timeout: 30_000 }, (e) => (e ? fail(e) : done()));
        p.stdin?.on("error", () => {});
        p.stdin?.end(text);
      });
      const b = await readFile(file);
      const at = b.indexOf("data", 12, "latin1");
      if (at < 0) throw new Error("The Mac voice gave no sound.");
      yield new Uint8Array(b.subarray(at + 8));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

const SHORT = /(?:\b(?:a\.m|p\.m|mr|mrs|ms|dr|st|vs|e\.g|i\.e|no|approx)|\b\p{L}|\d)\.$/iu;
/** Cuts the first whole sentences from text that is still arriving. Returns "" if none is complete. */
export function nextPiece(text: string, final: boolean): string {
  for (const m of text.matchAll(/[.!?।…]+["”’')\]]*(?=\s)|\n+/g)) {
    const piece = text.slice(0, m.index + m[0].length);
    if (piece.trim().length >= 24 && !SHORT.test(piece)) return piece;
  }
  return final ? text : "";
}
/** Removes what should not be read aloud. */
export const speakable = (t: string) => t.replace(/https?:\/\/\S+/g, "the link").replace(/[*_`#>|]+/g, " ").replace(/\s+/g, " ").trim();

export interface Output {
  audio(id: number, pcm: Uint8Array): void;
  /** No more sound follows for this id. */
  end(id: number): void;
  stop(): void;
  /** A voice failed and the next one took over. */
  failed(engine: string, reason: string): void;
}

/** Speaks text while it is still being written, one sentence at a time. */
export class Speaker {
  private id = 0;
  private taken = 0;
  private engine = 0;
  private open = false;
  private list: Engine[] = [];
  private ctl = new AbortController();
  private chain: Promise<void> = Promise.resolve();

  constructor(private engines: () => Engine[], private out: Output) {}

  /** Give all the text so far each time. `final` ends the answer. */
  feed(text: string, final: boolean) {
    if (!this.open) {
      this.stop();
      this.open = true; this.taken = 0; this.engine = 0; this.list = this.engines();
      this.ctl = new AbortController(); this.chain = Promise.resolve();
    }
    const id = this.id, { signal } = this.ctl;
    for (;;) {
      const piece = nextPiece(text.slice(this.taken), final);
      if (!piece) break;
      this.taken += piece.length;
      const say = speakable(piece);
      if (/[\p{L}\p{N}]/u.test(say)) this.chain = this.chain.then(() => this.piece(id, say, signal));
    }
    if (final) { this.open = false; this.chain = this.chain.then(() => { if (!signal.aborted) this.out.end(id); }); }
  }

  stop() {
    this.open = false;
    this.id++;
    this.ctl.abort();
    this.out.stop();
  }

  private async piece(id: number, text: string, signal: AbortSignal) {
    while (!signal.aborted && this.engine < this.list.length) {
      const e = this.list[this.engine]!;
      let heard = false, odd: number | undefined;
      try {
        for await (const chunk of e.stream(text, signal)) {
          if (signal.aborted) return;
          // Samples are two bytes, but the network can split one.
          const all = odd === undefined ? chunk : Uint8Array.from([odd, ...chunk]);
          odd = all.length % 2 ? all.at(-1) : undefined;
          const pcm = all.slice(0, all.length - (all.length % 2));
          if (pcm.length) { heard = true; this.out.audio(id, pcm); }
        }
        if (heard) return;
        throw new Error("No sound came back.");
      } catch (err) {
        if (signal.aborted) return;
        this.engine++;
        this.out.failed(e.name, err instanceof Error ? err.message : String(err));
        if (heard) return; // Saying the sentence again would repeat its start.
      }
    }
  }
}
