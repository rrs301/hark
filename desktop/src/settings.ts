import { app, safeStorage } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const BRAINS = ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"] as const;
export const VISIONS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"] as const;

/** "auto" takes the most natural voice that has a key. */
export const VOICES = {
  auto: "Automatic (the most natural one available)",
  "cartesia:db6b0ed5-d5d3-463d-ae85-518a07d3c2b4": "Cartesia: Skylar, American, female",
  "cartesia:47c38ca4-5f35-497b-b1a3-415245fb35e1": "Cartesia: Daniel, American, male",
  "cartesia:62ae83ad-4f6a-430b-af41-a9bede9286ca": "Cartesia: Gemma, British, female",
  "cartesia:ef191366-f52f-447a-a398-ed8c0f2943a1": "Cartesia: Archie, British, male",
  "gemini:Kore": "Gemini: Kore, female",
  "gemini:Puck": "Gemini: Puck, male",
  mac: "This Mac's own voice (free, less natural)",
} as Record<string, string>;
export const SPEAK = ["answers", "all", "off"] as const;

export interface Settings {
  voice: string;
  speak: (typeof SPEAK)[number];
  /** Ask about sending and deleting even when the user asked for it. */
  askAlways: boolean;
  brain: (typeof BRAINS)[number];
  fast: boolean;
  vision: (typeof VISIONS)[number];
  locale: string;
  silenceMs: number;
}
const defaults: Settings = { voice: "auto", speak: "answers", askAlways: false, brain: "claude-sonnet-5-5", fast: true, vision: "gemini-3.8-flash", locale: "system", silenceMs: 800 };
export const KEYS = ["anthropic", "gemini", "cartesia"] as const;
export type KeyName = (typeof KEYS)[number];
type Stored = { settings: Partial<Settings>; keys: Partial<Record<KeyName, string>>; allowed?: string[] };

const file = () => join(app.getPath("userData"), "settings.json");
let cache: Stored | undefined;
function load(): Stored {
  if (!cache) {
    try { cache = { settings: {}, keys: {}, ...JSON.parse(readFileSync(file(), "utf8")) }; }
    catch { cache = { settings: {}, keys: {} }; }
  }
  return cache!;
}
const save = () => writeFileSync(file(), JSON.stringify(load(), null, 2), { mode: 0o600 });

export function getSettings(): Settings {
  const s = { ...defaults, ...load().settings };
  if (!BRAINS.includes(s.brain)) s.brain = defaults.brain;
  if (!VISIONS.includes(s.vision)) s.vision = defaults.vision;
  if (!/^(auto|mac|gemini:\w+|cartesia:[\w-]+)$/.test(s.voice)) s.voice = defaults.voice;
  if (!SPEAK.includes(s.speak)) s.speak = defaults.speak;
  s.silenceMs = Math.min(3000, Math.max(400, Number(s.silenceMs) || defaults.silenceMs));
  return s;
}
export function setSettings(p: Partial<Settings>) {
  for (const k of Object.keys(defaults) as (keyof Settings)[]) {
    if (k in p && typeof p[k] === typeof defaults[k]) (load().settings as Record<string, unknown>)[k] = p[k];
  }
  save();
}

/** What the user chose "Always allow" for, such as "send:net.whatsapp.WhatsApp". */
export const getAllowed = (): string[] => load().allowed ?? [];
export function allowAlways(key: string) { load().allowed = [...new Set([...getAllowed(), key])]; save(); }
export function forgetAllowed(key: string) { load().allowed = getAllowed().filter((k) => k !== key); save(); }

/** Keys are encrypted with the macOS Keychain. They never go to a window. */
export function setKey(name: KeyName, value: string) {
  const v = value.trim();
  if (!v) delete load().keys[name];
  else {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("The Mac Keychain is not available, so the key was not saved.");
    load().keys[name] = safeStorage.encryptString(v).toString("base64");
  }
  save();
}
export function getKey(name: KeyName): string | undefined {
  const enc = load().keys[name];
  if (enc) { try { return safeStorage.decryptString(Buffer.from(enc, "base64")); } catch { /* fall through */ } }
  if (name === "cartesia") return process.env.CARTESIA_API_KEY || undefined;
  return name === "anthropic" ? process.env.ANTHROPIC_API_KEY || undefined : process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || undefined;
}
