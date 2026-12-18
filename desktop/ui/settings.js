const all = (s, at = document) => [...at.querySelectorAll(s)];
const one = (s, at = document) => at.querySelector(s);
/** Makes an element. Text is always set as text, never as HTML. */
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
const info = (title, note) => el("div", {}, el("b", { textContent: title }), note && el("small", { textContent: note }));
const names = new Intl.DisplayNames(["en"], { type: "language" });

const SERVICES = {
  anthropic: { title: "Anthropic API key", short: "Claude", page: "claude", note: "Required. Create one at console.anthropic.com, or sign in with “ant auth login” in Terminal." },
  gemini: { title: "Gemini API key", short: "Gemini", page: "screen", note: "Optional. Without it, Claude looks at the screen. It can also give Hark a natural voice." },
  cartesia: { title: "Cartesia API key", short: "Cartesia", page: "voice", note: "Optional. Adds four natural voices to the list above." },
};
const MODELS = {
  "claude-sonnet-5-5": ["Claude Sonnet 5.5", "Fast and capable. Recommended."], "claude-haiku-5-5": ["Claude Haiku 5.5", "Lowest cost. Best for simple tasks."], "claude-opus-5-5": ["Claude Opus 5.5", "Most capable. Costs more."],
  "gemini-3.8-flash": ["Gemini 3.8 Flash", "More accurate. Recommended."], "gemini-3.5-flash-lite": ["Gemini 3.5 Flash-Lite", "Lighter."],
};
const SPEAK = { answers: "Answers to my questions", all: "Answers and task results", off: "Nothing" };
const KINDS = { send: "Send", delete: "Delete", file: "Write files" };
const APPS = { MobileSMS: "Messages", mail: "Mail", finder: "Finder", slackmacgap: "Slack" };

let data;
/** Results of the key tests in this window: undefined, "busy", or { ok, text }. */
const tested = {};
const bad = (name) => (tested[name] && tested[name] !== "busy" && !tested[name].ok) || (name === "gemini" && data.geminiBad);
const usable = (name) => data.keys[name] && !bad(name);

function open(page, focus) {
  for (const b of all("[data-page]")) { if (b.dataset.page === page) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
  for (const s of all("main > section")) s.hidden = s.id !== page;
  one("main").scrollTop = 0;
  if (focus) one("main").focus();
}
const set = async (key, value) => { data.settings = await hark.invoke("settings:set", { [key]: value }); draw(); };

function state(name) {
  if (tested[name] === "busy") return el("span", { className: "state", textContent: "Checking…" });
  if (data.keys[name] && bad(name)) return el("span", { className: "state bad", textContent: "Key problem" });
  if (tested[name]?.ok) return el("span", { className: "state ok", textContent: "Connected" });
  return el("span", { className: "state", textContent: data.keys[name] ? "Key saved" : "Not added" });
}
async function check(name) {
  tested[name] = "busy"; draw();
  try { tested[name] = await hark.invoke("settings:test", name); } catch (e) { tested[name] = { ok: false, text: e.message }; }
  data = await hark.invoke("settings:get"); draw();
}
/** One card for one key. It shows the field only when there is something to type. */
function service(box) {
  const name = box.dataset.service, s = SERVICES[name], saved = data.keys[name], t = tested[name];
  const editing = !saved || box.dataset.edit === "1";
  if (box.contains(document.activeElement) && one("input", box)?.value) return; // Do not wipe a key that is being typed.
  const input = el("input", { type: "password", placeholder: "Paste your key", autocomplete: "off", spellcheck: false });
  input.setAttribute("aria-label", s.title);
  const save = async () => {
    if (!input.value.trim()) { input.focus(); return; }
    try {
      await hark.invoke("settings:key", { name, value: input.value });
      input.value = ""; delete box.dataset.edit; data.keys[name] = true; if (name === "gemini") data.geminiBad = false;
      await check(name);
    } catch (e) { one(".note", box).className = "note bad"; one(".note", box).textContent = e.message; }
  };
  input.onkeydown = (e) => { if (e.key === "Enter") void save(); };
  const edit = (v) => { box.dataset.edit = v; draw(); if (v) one("input", box).focus(); };
  const remove = async () => { await hark.invoke("settings:key", { name, value: "" }); delete tested[name]; delete box.dataset.edit; data = await hark.invoke("settings:get"); draw(); };
  const note = name === "gemini" && data.geminiBad && !t ? "Google rejected this key, so Claude looks at the screen instead. Replace it with a new one."
    : t && t !== "busy" && !t.ok ? t.text : t?.ok ? t.text : s.note;
  box.replaceChildren(
    el("div", { className: "row" }, info(s.title), state(name), saved && !editing && el("span", { className: "actions" },
      el("button", { textContent: "Test", disabled: t === "busy", onclick: () => check(name) }), el("button", { textContent: "Replace", onclick: () => edit("1") }))),
    editing ? el("div", { className: "entry" }, input, el("button", { className: "main", textContent: "Save", onclick: save }),
      saved && el("button", { textContent: "Remove", onclick: remove }), saved && el("button", { textContent: "Cancel", onclick: () => edit("") })) : "",
    el("p", { className: `note${saved && bad(name) ? " bad" : ""}`, textContent: note }));
  box.setAttribute("aria-live", "polite");
}

function radios(key, options) {
  const box = one(`[data-radio=${key}]`), focused = box.contains(document.activeElement) && document.activeElement.type === "radio";
  box.replaceChildren(...options.map(({ value, title, note, play }) => {
    const input = el("input", { type: "radio", name: key, checked: data.settings[key] === value, onchange: () => set(key, value) });
    const button = play && el("button", { className: "play", title: "Play a sample", onclick: async (e) => { e.preventDefault(); if (data.settings[key] !== value) await set(key, value); await hark.invoke("settings:speak"); } });
    if (button) { button.innerHTML = '<svg aria-hidden="true"><use href="#i-play"/></svg>'; button.setAttribute("aria-label", `Use ${title} and play a sample`); }
    return el("label", { className: "row" }, input, info(title, note), button);
  }));
  if (focused) one("input:checked", box)?.focus();
}

function draw() {
  const s = data.settings, p = data.permissions;
  one("#version").textContent = `Version ${data.version}`;
  for (const at of all("[data-perm]")) {
    const ok = p[at.dataset.perm] === "granted";
    if (at.dataset.was === String(ok)) continue;
    at.dataset.was = ok;
    at.replaceChildren(ok ? el("span", { className: "state ok", textContent: "Allowed" })
      : el("button", { className: at.dataset.perm === "calendar" ? "" : "main", textContent: "Allow…", onclick: async () => { data.permissions = await hark.invoke("permission", at.dataset.perm); draw(); } }));
  }
  const missing = ["microphone", "accessibility", "screen"].filter((k) => p[k] !== "granted").length;
  const claude = usable("anthropic") || tested.anthropic?.ok;
  const left = missing + (claude ? 0 : 1);
  one("#ready").textContent = left ? `${left} ${left > 1 ? "things" : "thing"} left before Hark can do everything.` : "Everything is ready. Press ⌥ Space and talk.";
  const todo = { setup: missing, claude: !claude, screen: data.keys.gemini && bad("gemini"), voice: data.keys.cartesia && bad("cartesia") };
  for (const b of all("[data-page]")) b.classList.toggle("todo", !!todo[b.dataset.page]);

  const used = { anthropic: "Understands you and acts. Required.", gemini: "Reads the screen. Optional.", cartesia: "Natural voice. Optional." };
  one("#services").replaceChildren(...Object.entries(SERVICES).map(([k, v]) =>
    el("div", { className: "row" }, info(v.short, used[k]), state(k), el("button", { textContent: data.keys[k] ? "Open" : "Add key…", onclick: () => open(v.page, true) }))));
  all("[data-service]").forEach(service);

  radios("brain", data.brains.map((v) => ({ value: v, title: MODELS[v]?.[0] ?? v, note: MODELS[v]?.[1] })));
  radios("vision", data.visions.map((v) => ({ value: v, title: MODELS[v]?.[0] ?? v, note: MODELS[v]?.[1] })));
  one("#fastrow").hidden = s.brain !== "claude-opus-5-5";
  const auto = usable("cartesia") ? "Cartesia" : usable("gemini") ? "Gemini" : "Mac voice";
  // Voices that need a missing key stay out of the list, unless one is already chosen.
  const ready = ([v]) => v === s.voice || !SERVICES[v.split(":")[0]] || usable(v.split(":")[0]);
  radios("voice", Object.entries(data.voices).filter(ready).map(([value, label]) => {
    const kind = value.split(":")[0], need = SERVICES[kind];
    if (kind === "auto") return { value, title: "Automatic", note: `The most natural voice available. Now: ${auto}.`, play: true };
    if (kind === "mac") return { value, title: "Mac voice", note: "Free and offline, but less natural.", play: true };
    const [title, ...rest] = label.replace(/^\w+: /, "").split(", ");
    const ok = usable(kind);
    return { value, title, note: ok ? `${need.short}. ${rest.join(", ").replace(/^\w/, (c) => c.toUpperCase())}.` : `Needs a ${bad(kind) ? "working " : ""}${need.short} key. Until then the Mac voice speaks.`, play: ok };
  }));
  one("#geminivoice").replaceChildren(info("Gemini voices", "Adds two natural voices. Uses the same key as screen reading."), state("gemini"), el("button", { textContent: data.keys.gemini ? "Open" : "Add key…", onclick: () => open("screen", true) }));

  for (const e of all("[data-set]")) {
    const v = s[e.dataset.set];
    if (e.type === "checkbox") e.checked = v; else e.value = v;
  }
  slide(s.silenceMs);

  one("#allowed").replaceChildren(...(data.allowed.length ? data.allowed.map((key) => {
    const [kind, ...rest] = key.split(":"), id = rest.join(":");
    const script = id.startsWith("script:"), last = script ? id.slice(7) : id.split(".").at(-1), app = APPS[last] ?? last;
    const b = el("button", { textContent: "Remove", onclick: async () => { await hark.invoke("settings:forget", key); data.allowed = data.allowed.filter((k) => k !== key); draw(); } });
    b.setAttribute("aria-label", `Remove ${KINDS[kind] ?? kind} in ${app}`);
    return el("div", { className: "row" }, info(`${KINDS[kind] ?? kind} in ${app}`, script && "With scripts"), b);
  }) : [el("div", { className: "row" }, info("Nothing yet", "When Hark asks before sending or deleting, choose “Always in…” to add that app here."))]));

  one("#eyes").textContent = usable("gemini") ? "Google" : "Anthropic";
  const kind = s.voice.split(":")[0];
  one("#mouth").textContent = s.speak === "off" ? "Not used" : kind === "mac" ? "This Mac"
    : usable("cartesia") && kind !== "gemini" ? "Cartesia" : usable("gemini") && kind !== "cartesia" ? "Google" : "This Mac";
}
function slide(ms) {
  const r = one("[data-set=silenceMs]");
  one("#pause").textContent = `${(ms / 1000).toFixed(1)} seconds`;
  r.style.setProperty("--at", `${((ms - r.min) / (r.max - r.min)) * 100}%`);
}

async function start() {
  data = await hark.invoke("settings:get");
  one("[data-set=speak]").replaceChildren(...data.speaks.map((v) => new Option(SPEAK[v], v)));
  one("[data-set=locale]").replaceChildren(...["system", ...data.locales].map((v) => new Option(v === "system" ? "Same as this Mac" : v === "mul-IN" ? "Indian languages, mixed" : names.of(v), v)));
  for (const e of all("[data-set]")) e.onchange = () => set(e.dataset.set, e.type === "checkbox" ? e.checked : e.type === "range" ? Number(e.value) : e.value);
  one("[data-set=silenceMs]").oninput = (e) => slide(Number(e.target.value));
  for (const b of all("[data-page]")) b.onclick = () => open(b.dataset.page);
  one("nav").onkeydown = (e) => {
    const list = all("[data-page]"), i = list.indexOf(document.activeElement), to = list[i + { ArrowDown: 1, ArrowUp: -1 }[e.key]];
    if (i >= 0 && to) { e.preventDefault(); to.focus(); to.click(); }
  };
  one("#log").onclick = () => hark.invoke("settings:log");
  draw();
  // Permissions change in System Settings, so look again when the user comes back.
  window.addEventListener("focus", async () => { const d = await hark.invoke("settings:get"); data.permissions = d.permissions; data.geminiBad = d.geminiBad; data.allowed = d.allowed; draw(); });
}
open("setup");
start().catch((e) => { one("#ready").textContent = `Settings could not load: ${e.message}`; });
