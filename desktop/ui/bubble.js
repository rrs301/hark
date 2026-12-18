const $ = (id) => document.getElementById(id);
const main = document.querySelector("main");
let mode = "idle", mic = false, fresh = true, level = 0, shown = 0, steps = [], current = 0, speaking = false, hideTimer = 0, stamps = {};

const show = () => { clearTimeout(hideTimer); $("card").hidden = false; };
const hide = () => { clearTimeout(hideTimer); $("card").hidden = true; };
const put = (id, text) => { $(id).textContent = text ?? ""; $(id).hidden = !text; };

function words(final, live) {
  $("final").textContent = final.trimStart();
  $("live").textContent = live;
  $("words").classList.toggle("has", !!(final + live).trim());
}
const labels = () => {
  $("orb").setAttribute("aria-label", mic ? "Turn the microphone off" : "Turn the microphone on");
  $("hint").textContent = speaking ? "Click, say “stop” or press Esc to end the answer" : mic ? "Listening. Click or press ⌥ Space to turn off" : "Click or press ⌥ Space to start listening";
};
const later = (ms) => { clearTimeout(hideTimer); hideTimer = setTimeout(() => { if (speaking) later(4000); else if (mode === "idle" && !main.classList.contains("hover")) hide(); }, ms); };
function drawPlan(finished = false) {
  $("plan").hidden = !steps.length;
  while ($("plan").children.length > steps.length) $("plan").lastChild.remove();
  steps.forEach((s, i) => {
    const li = $("plan").children[i] ?? $("plan").appendChild(document.createElement("li"));
    if (li.textContent !== s) li.textContent = s;
    li.className = finished || i + 1 < current ? "done" : i + 1 === current ? "now" : "";
  });
}
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

// Plays the spoken answer as it arrives, without gaps between the pieces.
const voice = { ctx: null, meter: null, id: 0, at: 0, live: new Set(), ended: false };
function play({ id, pcm }) {
  voice.ctx ??= new AudioContext({ sampleRate: 24000 });
  if (!voice.meter) { voice.meter = voice.ctx.createAnalyser(); voice.meter.fftSize = 512; voice.meter.connect(voice.ctx.destination); }
  if (voice.ctx.state === "suspended") void voice.ctx.resume();
  if (id !== voice.id) { hushVoice(); voice.id = id; }
  const ints = new Int16Array(pcm.slice().buffer), buf = voice.ctx.createBuffer(1, ints.length, 24000), out = buf.getChannelData(0);
  for (let i = 0; i < ints.length; i++) out[i] = ints[i] / 32768;
  const s = voice.ctx.createBufferSource();
  s.buffer = buf; s.connect(voice.meter);
  voice.at = Math.max(voice.at, voice.ctx.currentTime + 0.08);
  s.start(voice.at); voice.at += buf.duration;
  voice.live.add(s);
  s.onended = () => { voice.live.delete(s); spoken(); };
}
function hushVoice() { for (const s of voice.live) { s.onended = null; s.stop(); } voice.live.clear(); voice.at = 0; voice.ended = false; }
function spoken() { if (voice.ended && !voice.live.size) { voice.ended = false; hark.send("spoken"); } }
const samples = new Uint8Array(512);
function voiceLevel() {
  if (!speaking || !voice.meter) return 0;
  voice.meter.getByteTimeDomainData(samples);
  let sum = 0; for (const v of samples) sum += (v - 128) ** 2;
  return Math.min(1, Math.sqrt(sum / samples.length) / 32);
}

const on = {
  audio: play,
  "audio-end"(m) { if (m.id === voice.id) { voice.ended = true; spoken(); } },
  "audio-stop": hushVoice,
  speaking(m) { speaking = m.on; level = 0; labels(); if (speaking) show(); else later(8000); },
  mode(m) {
    mode = m.mode;
    document.body.dataset.mode = mode;
    if (mode !== "idle") show();
    else put("action", "");
  },
  mic(m) {
    mic = m.on; document.body.dataset.mic = mic ? "on" : "off"; labels();
    if (mic) { show(); later(4000); } else { level = 0; if (fresh) hide(); }
  },
  reset() { steps = []; current = 0; stamps = {}; words("", ""); drawPlan(); for (const i of ["action", "say", "extra"]) put(i, ""); fresh = true; $("ask").hidden = true; $("timing").textContent = ""; },
  // While a task runs, new words go on their own line below its instruction.
  transcript(m) {
    const text = (m.final + m.live).trim();
    if (!text) return;
    show();
    if (mode !== "idle") { put("extra", text); return; }
    if (!fresh) on.reset();
    words(m.final, m.live);
    later(12000);
  },
  heard(m) { words(m.text, ""); fresh = false; },
  steer(m) { put("extra", m.text); },
  unheard() { if (mode === "idle" && fresh) words("", ""); else put("extra", ""); },
  ignored() { words("", ""); drawPlan(); fresh = true; hide(); },
  level(m) { level = m.value; },
  plan(m) { steps = m.steps; current ||= 1; drawPlan(); },
  step(m) { current = m.step; drawPlan(); },
  action(m) { put("action", m.text); },
  say(m) {
    $("say").className = ""; put("say", m.text); drawPlan(current >= steps.length); show(); fresh = false; later(12000);
  },
  error(m) { $("say").className = "error"; put("say", m.text); show(); fresh = false; },
  timing(m) {
    stamps[m.name] = m.ms;
    $("timing").textContent = [["first_action", "First action"], ["done", "Total"]].filter(([k]) => stamps[k] != null).map(([k, l]) => `${l} ${seconds(stamps[k])}`).join("  ·  ");
  },
  ask(m) {
    $("ask").hidden = !m.question;
    if (m.question) { $("question").textContent = `${m.question}?`; $("detail").textContent = m.detail ?? ""; $("always").hidden = !m.always; $("always").textContent = `Always in ${m.always}`; show(); $("ask").scrollIntoView({ block: "nearest" }); }
  },
  hide,
};
window.hark?.on((m) => on[m.type]?.(m));

$("yes").onclick = () => hark.send("approve", true);
$("always").onclick = () => hark.send("approve", "always");
$("no").onclick = () => hark.send("approve", false);
$("close").onclick = hide;
$("gear").onclick = () => hark.send("open-settings");
function typing(open) { $("typing").hidden = !open; hark.send("typing", open); if (open) setTimeout(() => $("text").focus(), 60); }
$("keys").onclick = () => typing($("typing").hidden);
$("text").onkeydown = (e) => { if (e.key === "Escape") typing(false); };
$("typing").onsubmit = (e) => {
  e.preventDefault();
  const t = $("text").value; $("text").value = "";
  if (t.trim()) { typing(false); hark.send("submit-text", t); }
};

// Drag the bubble, or click it.
let grab = null;
$("orb").onpointerdown = (e) => { grab = { x: e.screenX, y: e.screenY, moved: false }; $("orb").setPointerCapture(e.pointerId); };
$("orb").onpointermove = (e) => {
  if (!grab) return;
  const dx = e.screenX - grab.x, dy = e.screenY - grab.y;
  if (!grab.moved && Math.hypot(dx, dy) < 5) return;
  hark.send("drag", { dx, dy });
  grab = { x: e.screenX, y: e.screenY, moved: true };
};
$("orb").onclick = () => {
  const moved = grab?.moved; grab = null;
  if (!moved) hark.send("toggle");
};

labels();

// Let clicks through wherever nothing is drawn.
let through = true;
window.addEventListener("mousemove", (e) => {
  const solid = !!document.elementFromPoint(e.clientX, e.clientY)?.closest(".solid") || !!grab;
  if (solid === through) { through = !solid; hark.send("passthrough", through); }
  main.classList.toggle("hover", solid);
});
document.addEventListener("mouseleave", () => { main.classList.remove("hover"); if (!through && !grab) { through = true; hark.send("passthrough", true); } });

// The bubble: a soft glass drop whose edge follows the voice.
const c = $("blob").getContext("2d");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const looks = { idle: ["#e3e6ec", "#7d8798", 0.35], listening: ["#fff0c9", "#ff8a3d", 1], thinking: ["#e6dcff", "#7a62e8", 1.6], acting: ["#d2fff0", "#1fa889", 1.3], asking: ["#fff0c9", "#ffb35c", 0.6], speaking: ["#ffe0ea", "#e0527f", 1.2] };
let last = 0, phase = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (mode === "idle" && !mic && !speaking && t - last < 60) return; // Idle runs slowly to save power.
  const dt = Math.min(0.1, (t - last) / 1000); last = t;
  const [light, deep, speed] = looks[speaking ? "speaking" : mode === "idle" && mic ? "listening" : mode];
  if (!calm.matches) phase += dt * speed * 1.8;
  if (speaking) level = voiceLevel();
  shown += (level - shown) * (level > shown ? 0.5 : 0.12);
  const R = 62 + shown * 26, wob = 2.5 + shown * 13 + (mode === "thinking" ? 4 : 0);
  c.clearRect(0, 0, 288, 288);
  c.beginPath();
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const r = R + wob * (Math.sin(a * 3 + phase * 1.3) * 0.5 + Math.sin(a * 2 - phase) * 0.35 + Math.sin(a * 5 + phase * 2.1) * 0.15);
    c.lineTo(144 + Math.cos(a) * r, 144 + Math.sin(a) * r);
  }
  c.closePath();
  const g = c.createRadialGradient(120, 112, 6, 144, 144, R + 18);
  g.addColorStop(0, light); g.addColorStop(1, deep);
  c.shadowColor = deep; c.shadowBlur = 18 + shown * 26; c.fillStyle = g; c.fill();
  c.shadowBlur = 0;
  c.save(); c.clip();
  const s = c.createRadialGradient(118, 100, 0, 118, 100, 46);
  s.addColorStop(0, "#ffffffb0"); s.addColorStop(1, "#ffffff00");
  c.fillStyle = s; c.fillRect(0, 0, 288, 288);
  c.restore();
}
requestAnimationFrame(frame);
