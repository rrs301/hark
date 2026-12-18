import Anthropic from "@anthropic-ai/sdk";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, screen, shell, Tray } from "electron";
import { join } from "node:path";
import { Agent, type AgentConfig, type Hooks } from "./agent.ts";
import { Endpoint, interrupts, isMicOff, isStop, isYes } from "./endpoint.ts";
import { Helper } from "./helper.ts";
import { log, logFile } from "./log.ts";
import type { Risk } from "./policy.ts";
import { allowAlways, BRAINS, forgetAllowed, getAllowed, getKey, getSettings, KEYS, setKey, setSettings, SPEAK, VISIONS, VOICES, type KeyName } from "./settings.ts";
import { macShell } from "./shell.ts";
import { CartesiaVoice, GeminiVoice, MacVoice, RATE, Speaker, type Engine } from "./speech.ts";
import { ClaudeVision, GeminiVision, isBadKey, VisionWithBackup } from "./vision.ts";

const HOTKEY = "Alt+Space";
/** Lets a test play a recording in place of the microphone. Never used in the packaged app. */
const testAudio = app.isPackaged ? undefined : process.env.HARK_TEST_AUDIO;
const WIDTH = 440, HEIGHT = 560;
/** What the task is doing. The microphone is separate: it stays on across tasks. */
type Mode = "idle" | "thinking" | "acting" | "asking";

if (!app.requestSingleInstanceLock()) app.quit();

let bubble: BrowserWindow;
let settingsWin: BrowserWindow | undefined;
let tray: Tray;
let helper: Helper;
let agent: Agent | undefined;
let mode: Mode = "idle";
let task: AbortController | undefined;
let endpoint: Endpoint | undefined;
let mic = false;
let cutting = false;
let lastWarm = 0;
/** These go up on every start and stop, so that late results of an old attempt are dropped. */
let session = 0;
let micSession = 0;
let answer: ((yes: boolean) => void) | undefined;
let asking: Risk | undefined;
/** Google rejected the saved key. Cleared when the user saves another one. */
let geminiBad = false;
/** Sound is playing. The microphone hears it, so words are not taken as instructions until it ends. */
let speaking = false;
let deaf = false;
let spokenText = "";
let lastWords = 0;
let voiceDone = 0;
let voiceEnd: NodeJS.Timeout | undefined;
let passthrough = true;
let lastUse = 0;
let inputDepth = 0;

const ui = (m: Record<string, unknown>) => { if (m.type === "error") log(`error: ${m.text}`); if (!bubble.isDestroyed()) bubble.webContents.send("ui", m); };
function setMode(m: Mode) {
  mode = m;
  ui({ type: "mode", mode: m });
  holdEscape();
}
/** Escape is taken only while Hark works or speaks, so it keeps working in other apps. */
function holdEscape() {
  const want = (mode !== "idle" || speaking) && !inputDepth;
  if (want && !globalShortcut.isRegistered("Escape")) globalShortcut.register("Escape", stopTask);
  if (!want) globalShortcut.unregister("Escape");
}
const message = (e: unknown): string => {
  if (e instanceof Anthropic.AuthenticationError) return "Claude did not accept the API key. Check it in Settings.";
  if (e instanceof Anthropic.PermissionDeniedError) return "This API key is not allowed to use the selected Claude model.";
  if (e instanceof Anthropic.RateLimitError) return "Claude is rate limited right now. Try again in a moment.";
  if (e instanceof Anthropic.APIConnectionError) return "Could not reach Claude. Check your internet connection.";
  if (e instanceof Anthropic.APIError) return `Claude returned an error: ${e.message.slice(0, 200)}`;
  const m = e instanceof Error ? e.message : String(e);
  return /could not resolve authentication/i.test(m) ? "Add your Anthropic API key in Settings to start." : m;
};

function config(): AgentConfig {
  const s = getSettings();
  const client = new Anthropic({ ...(getKey("anthropic") && { apiKey: getKey("anthropic") }), timeout: 60_000 });
  const gemini = getKey("gemini");
  const claudeEyes = new ClaudeVision(client, s.brain);
  return { client, model: s.brain, fast: s.fast, vision: gemini && !geminiBad ? new VisionWithBackup(new GeminiVision(gemini, s.vision), claudeEyes, badGemini) : claudeEyes, ownPids: [process.pid], askAlways: s.askAlways };
}
function badGemini() {
  if (geminiBad) return;
  geminiBad = true;
  log("Google rejected the Gemini key. Claude looks at the screen instead.");
  ui({ type: "action", text: "Google rejected the Gemini key, so Claude looks instead. Check it in Settings." });
  agent?.configure(config());
}

/** The voices to try, best first. The Mac's own voice always works. */
function voices(): Engine[] {
  const [kind, id = ""] = getSettings().voice.split(":");
  const cartesia = getKey("cartesia"), gemini = geminiBad ? undefined : getKey("gemini");
  const list: Engine[] = [];
  if (cartesia && (kind === "cartesia" || kind === "auto")) list.push(new CartesiaVoice(cartesia, kind === "cartesia" ? id : "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4"));
  if (gemini && (kind === "gemini" || kind === "auto")) list.push(new GeminiVoice(gemini, kind === "gemini" ? id : "Kore"));
  return [...list, new MacVoice()];
}
const speaker = new Speaker(voices, {
  audio(id, pcm) {
    if (!speaking) {
      // Never talk over the user.
      if (mic && Date.now() - lastWords < 900) { speaker.stop(); return; }
      speaking = true; voiceDone = Date.now();
      if (mic) deaf = true;
      holdEscape();
      ui({ type: "speaking", on: true });
    }
    voiceDone = Math.max(voiceDone, Date.now()) + (pcm.length / 2 / RATE) * 1000;
    ui({ type: "audio", id, pcm });
  },
  end(id) {
    if (!speaking) return;
    ui({ type: "audio-end", id });
    // In case the window never reports the end.
    clearTimeout(voiceEnd);
    voiceEnd = setTimeout(quietNow, Math.max(0, voiceDone - Date.now()) + 3000);
  },
  stop() { ui({ type: "audio-stop" }); quietNow(); },
  failed(name, reason) {
    log(`voice ${name} failed: ${reason}`);
    if (name === "Gemini" && isBadKey(reason)) badGemini();
  },
});
/** The sound ended. Drops what the microphone heard of it, then listens again. */
function quietNow() {
  clearTimeout(voiceEnd);
  if (!speaking) return;
  speaking = false;
  holdEscape();
  ui({ type: "speaking", on: false });
  if (!deaf) return;
  const mine = micSession;
  setTimeout(async () => {
    if (speaking) return;
    try { if (mic && mine === micSession) await helper.call("listen.cut"); } catch { /* The next cut reports it. */ }
    if (speaking) return;
    deaf = false;
    endpoint?.next(Date.now());
  }, 250);
}
function talk(text: string, final: boolean) { spokenText = text; speaker.feed(text, final); }

const hooks: Hooks = {
  log,
  plan: (steps) => ui({ type: "plan", steps }),
  step: (step) => ui({ type: "step", step }),
  action: (text) => { if (mode === "thinking") setMode("acting"); ui({ type: "action", text }); },
  say: (text) => {
    ui({ type: "say", text });
    if (getSettings().speak === "all" && text !== spokenText) talk(text, true);
  },
  answer: (text, final) => {
    ui({ type: "say", text });
    if (getSettings().speak !== "off") talk(text, final);
  },
  hush: () => speaker.stop(),
  ignored: () => ui({ type: "ignored" }),
  timing: (name, ms) => ui({ type: "timing", name, ms }),
  allowed: (key) => getAllowed().includes(key),
  approve: (risk, detail, signal) => new Promise((resolve) => {
    const end = (yes: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", no);
      answer = asking = undefined;
      ui({ type: "ask", question: null });
      if (!signal.aborted) setMode("acting");
      resolve(yes);
    };
    const no = () => end(false);
    const timer = setTimeout(no, 90_000);
    signal.addEventListener("abort", no, { once: true });
    answer = end;
    asking = risk;
    setMode("asking");
    ui({ type: "ask", question: risk.question, detail, always: risk.always?.place });
  }),
  async aroundInput(fn) {
    // The bubble must not catch Hark's own clicks, and Hark's own Escape must not stop the task.
    if (inputDepth++ === 0) { bubble.setIgnoreMouseEvents(true); globalShortcut.unregister("Escape"); globalShortcut.unregister(HOTKEY); }
    try { return await fn(); }
    finally {
      if (--inputDepth === 0) {
        await new Promise((r) => setTimeout(r, 30));
        bubble.setIgnoreMouseEvents(passthrough, { forward: true });
        globalShortcut.register(HOTKEY, toggle);
        holdEscape();
      }
    }
  },
};

function stopTask() {
  session++;
  speaker.stop();
  spokenText = "";
  task?.abort(new Error("Stopped."));
  task = undefined;
  setMode("idle");
}
function micOff() {
  micSession++;
  mic = cutting = deaf = false;
  endpoint = undefined;
  void helper.call("listen.cancel").catch(() => {});
  ui({ type: "mic", on: false });
}
function stopAll() { stopTask(); micOff(); }

function warm() {
  lastWarm = Date.now();
  agent ??= new Agent(config(), helper, macShell, hooks);
  agent.warm().catch(() => {}); // Real errors show up when the instruction is sent.
}

async function micOn() {
  const mine = ++micSession;
  mic = true;
  ui({ type: "reset" });
  ui({ type: "mic", on: true });
  warm();
  try {
    await helper.call("listen.start", { locale: getSettings().locale, ...(testAudio && { file: testAudio }) });
    if (mine === micSession) endpoint = new Endpoint(getSettings().silenceMs, Date.now());
  } catch (e) {
    if (mine === micSession) { micOff(); ui({ type: "error", text: message(e) }); }
  }
}

/** One press turns the microphone on until the next press. */
function toggle() {
  bubble.showInactive();
  if (speaking) { speaker.stop(); return; } // The first press only ends the answer.
  if (mic) stopAll();
  else void micOn();
}

/** Takes the instruction that just ended. The microphone stays on. */
async function cut() {
  if (cutting || deaf) return;
  cutting = true;
  const mine = micSession;
  try {
    const { text } = await helper.call<{ text: string }>("listen.cut");
    if (mine !== micSession) return;
    if (/[\p{L}\p{N}]/u.test(text)) instruct(text);
    else ui({ type: "unheard" });
  } catch (e) {
    if (mine === micSession) { micOff(); ui({ type: "error", text: message(e) }); }
  } finally {
    if (mine === micSession) { cutting = false; endpoint?.next(Date.now()); }
  }
}

function instruct(text: string) {
  if (isMicOff(text)) { stopAll(); ui({ type: "say", text: "The microphone is off." }); return; }
  if (isStop(text)) {
    if (mode === "idle") { ui({ type: "ignored" }); return; }
    stopTask();
    ui({ type: "say", text: "Stopped." });
    return;
  }
  if (answer && isYes(text)) {
    // A spoken yes is enough for ordinary actions. Money, accounts and commands need the button.
    if (asking && ["send", "delete", "file"].includes(asking.kind)) answer(true);
    else ui({ type: "steer", text: "Press Allow for this one." });
    return;
  }
  if (task && agent?.steer(text)) {
    speaker.stop();
    ui({ type: "steer", text });
    answer?.(false); // New words replace a question that is still open.
    return;
  }
  void perform(text);
}

async function perform(text: string) {
  stopTask();
  const mine = session;
  ui({ type: "reset" });
  ui({ type: "heard", text });
  setMode("thinking");
  const ctl = (task = new AbortController());
  if (agent && Date.now() - lastUse > 10 * 60_000) agent.reset();
  lastUse = Date.now();
  try {
    agent ??= new Agent(config(), helper, macShell, hooks);
    await agent.run(text, ctl.signal);
  } catch (e) {
    if (mine === session) ui({ type: "error", text: message(e) });
  } finally {
    lastUse = Date.now();
    if (mine === session) { task = undefined; setMode("idle"); }
  }
}

function wireHelper() {
  helper.on("transcript", (m) => {
    if (!mic) return;
    const text = `${m.final}${m.live}`.trim();
    if (deaf) { if (speaking && interrupts(text, spokenText)) speaker.stop(); return; }
    if (text) lastWords = Date.now();
    if (text && mode === "idle" && Date.now() - Math.max(lastWarm, lastUse) > 4 * 60_000) warm();
    endpoint?.text(text, Date.now());
    ui({ type: "transcript", final: m.final, live: m.live });
  });
  helper.on("level", (m) => {
    if (!mic) return;
    if (deaf) return;
    ui({ type: "level", value: m.value });
    if (!cutting && endpoint?.level(Number(m.value), Date.now()) === "done") void cut();
  });
  helper.on("speech.downloading", () => ui({ type: "action", text: "Downloading the speech model. This happens once." }));
  helper.on("speech.ready", () => ui({ type: "action", text: "" }));
  const lost = (text: string) => { if (mic) micOff(); ui({ type: "error", text }); };
  helper.on("speech.error", (m) => { if (mic) lost(`The microphone stopped: ${m.message}`); });
  helper.on("stopped", () => { if (mic) lost("The microphone stopped. Press Option+Space to turn it on again."); });
  helper.on("failure", (m) => lost(`The Mac helper could not start: ${m}`));
}

const webPreferences = { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false };
const page = (name: string) => join(app.getAppPath(), "ui", name);

function createBubble() {
  const area = screen.getPrimaryDisplay().workArea;
  bubble = new BrowserWindow({
    width: WIDTH, height: HEIGHT, x: Math.round(area.x + (area.width - WIDTH) / 2), y: area.y + area.height - HEIGHT - 8,
    type: "panel", frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, fullscreenable: false,
    minimizable: false, maximizable: false, focusable: false, alwaysOnTop: true, skipTaskbar: true, show: false,
    webPreferences: { ...webPreferences, backgroundThrottling: false, autoplayPolicy: "no-user-gesture-required" },
  });
  bubble.setAlwaysOnTop(true, "screen-saver");
  bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  bubble.setIgnoreMouseEvents(true, { forward: true });
  void bubble.loadFile(page("bubble.html"));
  bubble.once("ready-to-show", () => bubble.showInactive());
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { app.focus({ steal: true }); settingsWin.show(); return; }
  settingsWin = new BrowserWindow({
    width: 800, height: 670, minWidth: 680, minHeight: 440, show: false, title: "Hark Settings", titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 }, vibrancy: "sidebar", fullscreenable: false, webPreferences,
  });
  settingsWin.once("ready-to-show", () => settingsWin?.show());
  void settingsWin.loadFile(page("settings.html"));
  app.focus({ steal: true });
}

function wireIpc() {
  const on = (ch: string, fn: (v: never) => void) => ipcMain.on(ch, (e, v) => { if (e.sender === bubble.webContents) fn(v as never); });
  on("toggle", toggle);
  on("stop", stopTask);
  on("approve", (v: boolean | "always") => {
    if (v === "always" && asking?.always) allowAlways(asking.always.key);
    answer?.(v === true || v === "always");
  });
  on("spoken", quietNow);
  on("open-settings", openSettings);
  on("submit-text", (t: string) => {
    if (typeof t !== "string" || !t.trim()) return;
    bubble.setFocusable(false);
    instruct(t.trim().slice(0, 4000));
  });
  on("typing", (want: boolean) => { bubble.setFocusable(want); if (want) bubble.focus(); });
  on("passthrough", (v: boolean) => { passthrough = v; if (!inputDepth) bubble.setIgnoreMouseEvents(v, { forward: true }); });
  on("drag", (d: { dx: number; dy: number }) => {
    if (!Number.isFinite(d?.dx) || !Number.isFinite(d?.dy)) return;
    const [x = 0, y = 0] = bubble.getPosition();
    bubble.setPosition(Math.round(x + d.dx), Math.round(y + d.dy));
  });

  const handle = (ch: string, fn: (v: never) => unknown) => ipcMain.handle(ch, (e, v) => {
    if (e.sender !== settingsWin?.webContents) throw new Error("Not allowed");
    return fn(v as never);
  });
  handle("settings:get", async () => ({
    settings: getSettings(), brains: BRAINS, visions: VISIONS, voices: VOICES, speaks: SPEAK, allowed: getAllowed(), geminiBad, version: app.getVersion(),
    keys: Object.fromEntries(KEYS.map((k) => [k, !!getKey(k)])),
    permissions: await helper.call("permissions"),
    locales: (await helper.call<{ locales: string[] }>("locales")).locales,
  }));
  const changed = () => { agent?.configure(config()); };
  handle("settings:set", (p: object) => {
    const before = getSettings().brain;
    setSettings(p);
    if (getSettings().brain !== before) agent?.reset();
    changed();
    return getSettings();
  });
  handle("settings:key", ({ name, value }: { name: KeyName; value: string }) => {
    if (!KEYS.includes(name) || typeof value !== "string") throw new Error("Not allowed");
    setKey(name, value);
    if (name === "gemini") geminiBad = false;
    changed();
    return { saved: !!getKey(name) };
  });
  handle("settings:forget", (key: string) => forgetAllowed(key));
  handle("settings:log", () => { log("log opened"); shell.showItemInFolder(logFile()); });
  handle("settings:speak", () => { bubble.showInactive(); speaker.stop(); talk("Hi, this is how I sound. You have two meetings tomorrow, and the first one is at half past ten.", true); });
  handle("settings:test", async (name: string) => {
    try {
      const c = config();
      if (name === "anthropic") { const m = await c.client.models.retrieve(c.model); return { ok: true, text: `Connected to ${m.display_name}.` }; }
      if (name === "cartesia") {
        if (!getKey("cartesia")) return { ok: false, text: "Add a Cartesia key first." };
        const r = await fetch("https://api.cartesia.ai/voices?limit=1", { headers: { authorization: `Bearer ${getKey("cartesia")}`, "cartesia-version": "2026-08-14" }, signal: AbortSignal.timeout(15_000) });
        return r.ok ? { ok: true, text: "Connected to Cartesia." } : { ok: false, text: r.status === 401 || r.status === 403 ? "Cartesia did not accept this key." : `Cartesia returned an error (${r.status}).` };
      }
      if (!getKey("gemini")) return { ok: false, text: "Add a Gemini key first." };
      const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const { GoogleGenAI } = await import("@google/genai");
      const r = await new GoogleGenAI({ apiKey: getKey("gemini") }).models.generateContent({
        model: getSettings().vision, contents: [{ role: "user", parts: [{ inlineData: { data: dot, mimeType: "image/png" } }, { text: "Reply with OK." }] }],
      });
      if (geminiBad) { geminiBad = false; changed(); }
      return { ok: !!r.text, text: r.text ? `Connected to ${getSettings().vision}.` : "No answer came back." };
    } catch (e) { return { ok: false, text: message(e).slice(0, 240) }; }
  });
  handle("permission", async (kind: string) => {
    const now = await helper.call<Record<string, string>>("permissions");
    const pane = { microphone: "Privacy_Microphone", accessibility: "Privacy_Accessibility", screen: "Privacy_ScreenCapture", calendar: "Privacy_Calendars" }[kind];
    if (!pane) throw new Error("Not allowed");
    if (now[kind] === "denied") void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    return helper.call("request", { kind });
  });
}

function createTray() {
  const icon = nativeImage.createFromPath(page("trayTemplate.png"));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip("Hark");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Listen", accelerator: HOTKEY, registerAccelerator: false, click: toggle },
    { label: "Stop the task", click: stopTask },
    { label: "Stop everything and turn the microphone off", click: stopAll },
    { label: "New conversation", click: () => { stopAll(); agent?.reset(); ui({ type: "reset" }); ui({ type: "hide" }); } },
    { type: "separator" },
    { label: "Show or hide the bubble", click: () => (bubble.isVisible() ? bubble.hide() : bubble.showInactive()) },
    { label: "Settings…", click: openSettings },
    { label: "Show the error log", click: () => { log("log opened"); shell.showItemInFolder(logFile()); } },
    { type: "separator" },
    { label: "Quit Hark", role: "quit" },
  ]));
}

void app.whenReady().then(async () => {
  app.dock?.hide();
  // Edit menu, so that paste works in the settings window.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]));
  app.on("web-contents-created", (_e, c) => { c.setWindowOpenHandler(() => ({ action: "deny" })); c.on("will-navigate", (e) => e.preventDefault()); });
  helper = new Helper(app.isPackaged ? join(process.resourcesPath, "hark-helper") : join(app.getAppPath(), "dist/hark-helper"));
  createBubble();
  wireHelper();
  wireIpc();
  createTray();
  // Never keep listening while the Mac is locked or asleep.
  powerMonitor.on("lock-screen", stopAll);
  powerMonitor.on("suspend", stopAll);
  if (!globalShortcut.register(HOTKEY, toggle)) ui({ type: "error", text: "Option+Space is used by another app. Click the bubble to talk." });
  helper.call("listen.prepare", { locale: getSettings().locale }).catch(() => {});
  const p = await helper.call<Record<string, string>>("permissions");
  if (!getKey("anthropic") || Object.entries(p).some(([k, v]) => k !== "calendar" && v !== "granted")) openSettings();
});
app.on("second-instance", openSettings);
app.on("window-all-closed", () => {});
app.on("will-quit", () => { globalShortcut.unregisterAll(); helper?.close(); });
