import type { ToolName } from "./tools.ts";

export interface Scene { bundle: string; app: string; title: string; focused?: string }

/** What an action risks. "pay", "account", "shell" and "other" always ask. */
export type Kind = "send" | "delete" | "file" | "pay" | "account" | "shell" | "other";
export interface Risk {
  kind: Kind;
  question: string;
  /** Where "Always allow" would apply, as a stored key and a name. Missing if it is not offered. */
  always?: { key: string; place: string };
}

const VERBS: [Kind, string][] = [
  ["pay", "pay|buy|purchase|place (?:your |my |the )?order|order now|check ?out|proceed to (?:pay|buy|check)|donate|transfer|book now|complete (?:order|purchase|booking)|start (?:free )?trial"],
  ["account", "uninstall|install|sign out|log ?out|authori[sz]e|allow|accept(?! (?:all |the )?cookies)|agree|grant|reset|format (?:disk|drive)|shut ?down|restart|turn off"],
  ["delete", "delete|remove|erase|discard|empty (?:trash|bin)|move to (?:trash|bin)|don.?t save"],
  ["send", "send|post|publish|tweet|submit|subscribe|confirm"],
];
const LEADS = VERBS.map(([k, v]) => [k, new RegExp(`^[^\\p{L}]*(?:${v})\\b`, "iu")] as const);
const ANYWHERE = VERBS.map(([k, v]) => [k, new RegExp(`\\b(?:${v})\\b`, "iu")] as const);
const find = (list: typeof LEADS, text: string) => list.find(([, r]) => r.test(text))?.[0];

/**
 * Judges what a click does from its name. Button names start with their verb ("Delete photo"),
 * while a long link such as "How to buy a house" only mentions one.
 */
export function labelKind(label: string, role = ""): Kind | undefined {
  if (/link|text|row|cell|item$/.test(role) && !/menu/.test(role) && label.trim().split(/\s+/).length > 5) return undefined;
  return find(LEADS, label);
}
/** For a description written by Claude, such as "the blue Send button". */
const describedKind = (text: string) => find(ANYWHERE, text);

const START = "(?:^|[.,;!?] *|\\b(?:and|then|please|just|also|now|to|you|can you|go ahead|kindly) )";
const SPOKEN: Partial<Record<Kind, RegExp>> = {
  send: new RegExp(`\\bsend\\b|\\bbhej\\w*|भेज|पाठव|${START}(?:(?:reply|post|publish|tweet|submit|forward|subscribe|confirm)\\b|(?:text|message|email|mail|whatsapp|dm|ping|tell)(?! (?:me|us)\\b) \\S)`, "i"),
  delete: new RegExp(`\\b(?:delete|erase|uninstall)\\b|\\bhata(?:o|do)\\b|डिलीट|हटा|${START}(?:remove|trash|discard|clear|empty|get rid of)\\b`, "i"),
};
/** The user said in their own words that they want this, so a second question is not needed. */
export function askedFor(kind: Kind, words: string): boolean {
  const r = SPOKEN[kind];
  if (!r || /\b(?:don.?t|do not|never|without|not|before you|before) (?:\w+ ){0,3}?(?:send|sending|post|posting|publish|submit|reply|delet\w*|remov\w*|eras\w*)\b/i.test(words)) return false;
  return r.test(words);
}

const CHAT_APP = /^(com\.apple\.(MobileSMS|mail)|com\.tinyspeck\.slackmacgap|net\.whatsapp\.WhatsApp|ru\.keepcoder\.Telegram|org\.telegram\.desktop|com\.hnc\.Discord|com\.microsoft\.(teams2?|Outlook)|org\.whispersystems\.signal-desktop|us\.zoom\.xos)$/i;
const CHAT_SITE = /\b(gmail|whatsapp|messenger|slack|discord|telegram|outlook|teams|linkedin|instagram|facebook|reddit)\b| \/ X\b/i;
const BROWSER = /^(com\.apple\.Safari|com\.google\.Chrome|org\.mozilla\.firefox|com\.microsoft\.edgemac|company\.thebrowser\.|com\.brave\.Browser|com\.operasoftware)/i;
const TERMINAL = /^(com\.apple\.Terminal|com\.googlecode\.iterm2|dev\.warp\.|net\.kovidgoyal\.kitty|com\.mitchellh\.ghostty|org\.alacritty|com\.github\.wez)/i;

/** "Always allow" works for one kind of action in one app. Browsers are left out, because any site can be open in them. */
const always = (kind: Kind, s: Scene) =>
  (kind === "send" || kind === "delete") && s.bundle && !BROWSER.test(s.bundle) ? { always: { key: `${kind}:${s.bundle}`, place: s.app } } : {};

const keysOf = (combo: string) => new Set(combo.toLowerCase().split("+").map((k) => k.trim()));

/** Pressing Return here would send a message or run a command. */
function returnIsRisky(s: Scene): Risk | undefined {
  if (TERMINAL.test(s.bundle)) return { kind: "shell", question: "Run this command" };
  const chat = CHAT_APP.test(s.bundle) || (BROWSER.test(s.bundle) && CHAT_SITE.test(s.title));
  if (chat && !/search|find|filter/i.test(s.focused ?? "")) return { kind: "send", question: `Send in ${s.app}`, ...always("send", s) };
}

/** Splits AppleScript into code, with each string replaced by ¤ and comments removed, and its strings. */
function parseScript(src: string): { code: string; strings: string[] } | undefined {
  let code = "", i = 0;
  const strings: string[] = [];
  while (i < src.length) {
    if (src[i] === '"') {
      let s = "";
      for (i++; src[i] !== '"'; i++) {
        if (i >= src.length) return undefined;
        if (src[i] === "\\") { i++; s += { n: "\n", r: "\r", t: "\t" }[src[i] ?? ""] ?? src[i] ?? ""; }
        else s += src[i];
      }
      i++; strings.push(s); code += "¤";
    } else if (src.startsWith("--", i) || src[i] === "#") {
      while (i < src.length && !/[\r\n]/.test(src[i]!)) i++;
    } else if (src.startsWith("(*", i)) {
      let depth = 1;
      for (i += 2; depth; ) {
        if (i >= src.length) return undefined;
        if (src.startsWith("(*", i)) { depth++; i += 2; } else if (src.startsWith("*)", i)) { depth--; i += 2; } else i++;
      }
      code += " ";
    } else code += src[i++];
  }
  return { code: code.replace(/¬\s*/g, " ").replace(/[ \t]+/g, " ").toLowerCase(), strings };
}

const EXECUTABLE = /\.(app|command|sh|pkg|dmg|scpt|workflow|terminal|tool|jar|py|mobileconfig)\/?$/i;
/** Shell commands that only read, with plain arguments. */
const READ_ONLY_SHELL = /^(date|uptime|whoami|sw_vers|df|ls|mdls|mdfind|pmset -g|defaults read|networksetup -get\w+|ipconfig getifaddr)( [\w./~+%:=-]+)*$/;

/**
 * Judges an AppleScript. Ordinary ones, such as adding a note or a reminder, run without a question.
 * "ask" needs the user. "refuse" sends Claude to a built-in tool that has its own checks.
 */
export function scriptRisk(script: string): { kind: Kind; ask: string } | { refuse: string } | undefined {
  const p = parseScript(script);
  if (!p) return { kind: "shell", ask: "Run a script that could not be checked" };
  const { code, strings } = p;
  const has = (r: RegExp) => r.test(code);

  if (has(/\b(keystroke|key code|key down|key up)\b/)) return { refuse: "Scripts cannot press keys. Use type_text or press_keys." };
  if (has(/\b(perform action|perform \w* ?action)\b/) || has(/\bclick\b(?! menu (bar )?item ¤)/)) return { refuse: "Scripts cannot click, except on menu items by name. Use click." };

  if (has(/\badministrator privileges\b/)) return { kind: "shell", ask: "Run a script as administrator" };
  const shells = code.match(/\bdo shell script\b/g)?.length ?? 0;
  if (shells) {
    // Every command must be one fixed, read-only string.
    const fixed = code.match(/\bdo shell script ¤(?=\s*($|[\n\r)]))/g)?.length ?? 0;
    const plain = strings.filter((s) => READ_ONLY_SHELL.test(s)).length;
    if (fixed !== shells || plain < shells || strings.length !== plain) return { kind: "shell", ask: "Run a shell command" };
  }
  if (has(/\b(run script|load script|store script|do script|do javascript|javascript|use framework|call method|current application)\b|[«»]/)) return { kind: "shell", ask: "Run a script that contains other code" };
  if (has(/\b(send|reply|forward|redirect)\b/)) return { kind: "send", ask: "Send something with a script" };
  if (has(/\b(delete|remove|erase|empty|trash)\b/)) return { kind: "delete", ask: "Delete something with a script" };
  if (has(/\b(shut down|restart|log out|sleep)\b/)) return { kind: "account", ask: "Shut down, restart, sleep or log out" };
  if (has(/\bsaving no\b|\bwithout saving\b/)) return { kind: "delete", ask: "Close without saving" };
  if (has(/\b(open for access|write|set eof)\b|\bsave\b.*\bin\b|\breplacing\b/)) return { kind: "file", ask: "Write to a file with a script" };
  if (has(/\b(password|passphrase|login items?|security preferences)\b/)) return { kind: "account", ask: "Change a security setting with a script" };
  // A web address built from other data could carry private text out of the Mac.
  if (has(/\b(url|open location)\b/) && (code.includes("&") || has(/\bopen location\b(?! ¤)/) || strings.some((s) => /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:/i.test(s))))
    return { kind: "shell", ask: "Open an address with a script" };
  if (has(/\b(open|launch|activate|run)\b/) && strings.some((s) => EXECUTABLE.test(s) && /[/:]/.test(s))) return { kind: "shell", ask: "Open a program with a script" };
  if (has(/\bclick\b/)) for (const s of strings) { const kind = labelKind(s); if (kind) return { kind, ask: `Click “${s}” in a menu` }; }
  return undefined;
}

/** "Always allow" for a script covers the one app it talks to. */
function scriptAlways(kind: Kind, script: string) {
  const apps = new Set([...script.matchAll(/\bapp(?:lication)?\s+"([^"]+)"/gi)].map((m) => m[1]!));
  const [app] = apps;
  return (kind === "send" || kind === "delete" || kind === "file") && app && apps.size === 1 && app !== "System Events" ? { always: { key: `${kind}:script:${app}`, place: app } } : {};
}

/**
 * Says if an action needs the user's approval. This runs in the app, so it holds even if
 * the model forgets to flag an action or is misled by a web page.
 */
export function needsApproval(tool: ToolName, input: Record<string, unknown>, scene: Scene, label = "", role = ""): Risk | undefined {
  const flagged = input.sensitive === true;
  const app = scene.app || "the front app";
  switch (tool) {
    case "run_applescript": {
      const script = String(input.script), r = scriptRisk(script);
      if (r && "ask" in r) return { kind: r.kind, question: r.ask, ...scriptAlways(r.kind, script) };
      if (!flagged) return undefined;
      const kind = describedKind(String(input.purpose ?? "")) ?? "other";
      return { kind, question: "Run this script", ...scriptAlways(kind, script) };
    }
    case "click": {
      const what = label || String(input.target ?? "this");
      const kind = labelKind(label, role) ?? (input.ref === undefined ? describedKind(`${label} ${input.target ?? ""}`) : undefined) ?? (flagged ? describedKind(what) ?? "other" : undefined);
      return kind && { kind, question: `Click “${what}” in ${app}`, ...always(kind, scene) };
    }
    case "drag": {
      const kind = /\b(trash|bin)\b/i.test(String(input.to)) ? "delete" : flagged ? "other" : undefined;
      return kind && { kind, question: `Drag “${input.item}” to “${input.to}”`, ...always(kind, scene) };
    }
    case "type_text": {
      // Typing alone changes nothing for anyone else. Sending it does.
      if (input.submit !== true && !/[\r\n]/.test(String(input.text))) return undefined;
      return returnIsRisky(scene) ?? (flagged ? { kind: "send", question: `Type and press Return in ${app}`, ...always("send", scene) } : undefined);
    }
    case "press_keys": {
      const k = keysOf(String(input.keys));
      const enter = k.has("return") || k.has("enter");
      if (enter) { const r = returnIsRisky(scene); if (r) return r; }
      if ((k.has("delete") || k.has("backspace")) && (k.has("cmd") || k.has("command") || scene.bundle === "com.apple.mail") && !/text|field/i.test(scene.focused ?? ""))
        return { kind: "delete", question: `Delete with ${input.keys} in ${app}`, ...always("delete", scene) };
      if (scene.bundle === "com.apple.mail" && k.has("cmd") && k.has("shift") && k.has("d")) return { kind: "send", question: "Send in Mail", ...always("send", scene) };
      return flagged ? { kind: "other", question: `Press ${input.keys} in ${app}` } : undefined;
    }
    case "open_path":
      return EXECUTABLE.test(String(input.path)) ? { kind: "shell", question: `Open ${input.path}` } : undefined;
    default: return undefined;
  }
}

export function allowedUrl(raw: string): string {
  const s = raw.trim();
  const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[\w.-]+:\d+(\/|$)/.test(s) ? s : `https://${s}`);
  if (!["http:", "https:", "mailto:", "x-apple.systempreferences:", "maps:", "facetime:", "tel:"].includes(u.protocol))
    throw new Error(`Addresses that start with ${u.protocol} are not allowed.`);
  if (u.username || u.password) throw new Error("Addresses that contain a password are not allowed.");
  return u.href;
}
