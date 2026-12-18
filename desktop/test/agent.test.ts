import Anthropic from "@anthropic-ai/sdk";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent, unfinishedMessage, type Hooks, type Shell } from "../src/agent.ts";

type Call = { name: string; input: unknown };
type Reply = { calls?: Call[]; text?: string; stop?: string; gap?: number; status?: number; cut?: boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The real SDK client with a fake network, so that stream parsing is tested too. */
function fake(replies: Reply[]) {
  const bodies: any[] = [];
  let n = 0;
  const fetch = async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init!.body)));
    const r = replies[n++]!;
    if (r.status) return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }), { status: r.status, headers: { "content-type": "application/json", "x-should-retry": "false" } });
    const enc = new TextEncoder();
    const body = new ReadableStream({
      async start(c) {
        const ev = (type: string, d: object = {}) => c.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`));
        ev("message_start", { message: { id: `m${n}`, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        let i = 0;
        for (const call of r.calls ?? []) {
          ev("content_block_start", { index: i, content_block: { type: "tool_use", id: `t${n}_${i}`, name: call.name, input: {} } });
          for (const part of JSON.stringify(call.input).match(/.{1,12}/gs)!) ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: part } });
          ev("content_block_stop", { index: i++ });
          if (r.gap) await sleep(r.gap);
        }
        if (r.cut) { c.error(new Error("socket closed")); return; }
        if (r.text) {
          if (r.gap) await sleep(r.gap);
          ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
          ev("content_block_delta", { index: i, delta: { type: "text_delta", text: r.text } });
          ev("content_block_stop", { index: i });
        }
        ev("message_delta", { delta: { stop_reason: r.stop ?? (r.calls ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: 5 } });
        ev("message_stop");
        c.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { client: new Anthropic({ apiKey: "test", fetch: fetch as typeof globalThis.fetch, maxRetries: 0 }), bodies };
}

function setup(replies: Reply[], o: { approve?: boolean; label?: string; locate?: { x: number; y: number; label: string } | null; named?: boolean; bundle?: string; allowed?: string[]; script?: string[] } = {}) {
  const { client, bodies } = fake(replies);
  const log: { t: number; what: string }[] = [], plans: string[][] = [], asked: string[] = [], spoken: string[] = [], t0 = Date.now();
  const note = (what: string) => log.push({ t: Date.now() - t0, what });
  let front = "Finder";
  const mac = { call: async (cmd: string, a: any = {}) => {
    if (cmd === "ui.snapshot") return { app: front, bundle: o.bundle ?? "x", title: "Win", running: [front], trusted: true, items: [{ ref: 1, role: "button", label: o.label ?? "New Note" }, ...(o.named === false ? [] : Array.from({ length: 8 }, (_, i) => ({ ref: i + 2, role: "button", label: `Other ${i}` })))] };
    if (cmd === "context") return { app: front, bundle: o.bundle ?? "x", title: "Win" };
    if (cmd === "calendar.events") { note(`calendar ${a.days}`); return { events: [{ title: "Standup", start: "Fri 18 Dec 2026 10:30" }], calendars: ["Work"] }; }
    if (cmd === "ui.frame") return { x: 10, y: 20, label: o.label ?? "New Note", role: "button" };
    if (cmd === "screenshot") return { jpeg: "AAAA", width: 100, height: 100, x: 0, y: 0, w: 200, h: 200 };
    note(`${cmd} ${a.text ?? a.keys ?? [a.x, a.y, a.x2, a.y2].filter((n) => n !== undefined).join(",")}`); return {};
  } } as any;
  const shell: Shell = { openApp: async (n) => { note(`open ${n}`); front = n; return n; }, open: async (u) => { note(`url ${u}`); }, findFiles: async () => [], applescript: async (s) => { note("script"); return s; } };
  const hooks: Hooks = { log() {}, plan: (s) => plans.push(s), step() {}, action() {}, say() {}, answer: (t, final) => { spoken.push(final ? `${t} (end)` : t); }, hush: () => spoken.push("(hush)"), allowed: (k) => !!o.allowed?.includes(k), ignored: () => note("ignored"), timing() {}, approve: async (q) => { asked.push(q.question); return o.approve ?? true; }, aroundInput: (f) => f() };
  const vision = { name: "v", locate: async () => o.locate ?? null, describe: async () => "seen" };
  return { agent: new Agent({ client, model: "claude-opus-5-5", fast: true, vision, ownPids: [] }, mac, shell, hooks), bodies, log, plans, asked, spoken };
}
const go = (s: ReturnType<typeof setup>, text = "do it") => s.agent.run(text, new AbortController().signal);

test("acts while the reply still streams, shows the plan early, and needs one request", async () => {
  const s = setup([{ gap: 250, calls: [
    { name: "set_plan", input: { steps: ["Open Notes", "Start a note", "Type it"] } }, { name: "open_app", input: { name: "Notes", step: 1 } },
    { name: "press_keys", input: { keys: "cmd+n", step: 2 } }, { name: "type_text", input: { text: "buy milk", step: 3 } }, { name: "finish", input: { message: "Added it." } },
  ] }]);
  assert.equal(await go(s), "Added it.");
  assert.deepEqual(s.log.map((l) => l.what), ["open Notes", "key cmd+n", "type buy milk"]);
  assert.ok(s.log[0]!.t < 900, `first action at ${s.log[0]!.t} ms, the reply took 1250 ms`);
  assert.ok(s.plans.some((p) => p.length < 3), "the plan appears step by step");
  assert.equal(s.bodies.length, 1);
  assert.equal(s.bodies[0].speed, "fast");
  assert.ok(s.bodies[0].tools.every((t: any) => t.eager_input_streaming));
});
test("a failed action stops the rest of the turn and voids finish", async () => {
  const s = setup([{ calls: [{ name: "click", input: { target: "Nope" } }, { name: "type_text", input: { text: "x" } }, { name: "finish", input: { message: "Done" } }] }, { text: "I could not find it." }]);
  assert.equal(await go(s), "I could not find it.");
  assert.deepEqual(s.log, []);
  const res = s.bodies[1].messages.at(-1).content;
  assert.equal(res.filter((b: any) => b.type === "tool_result").length, 3);
  assert.match(res[0].content, /Could not find/);
  assert.match(res[1].content, /Not executed/);
  assert.match(res.at(-1).text, /<screen>/);
});
test("a declined approval blocks the click", async () => {
  const s = setup([{ calls: [{ name: "click", input: { ref: 1 } }] }, { text: "Okay, I left it." }], { approve: false, label: "Send" });
  await go(s);
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.log, []);
});
test("a vision label that looks harmless does not hide a risky target", async () => {
  const s = setup([{ calls: [{ name: "click", input: { target: "Delete account" } }] }, { text: "ok" }], { approve: false, locate: { x: 1, y: 1, label: "OK" } });
  await go(s);
  assert.equal(s.asked.length, 1);
});
test("old refs are refused after the window changes", async () => {
  const s = setup([{ calls: [{ name: "open_app", input: { name: "Notes" } }, { name: "click", input: { ref: 1 } }] }, { text: "ok" }]);
  await go(s);
  assert.deepEqual(s.log.map((l) => l.what), ["open Notes"]);
});
test("a call cut off by the output limit never runs", async () => {
  const s = setup([{ calls: [{ name: "press_keys", input: { keys: "cmd+n" } }, { name: "type_text", input: { text: "half" } }], stop: "max_tokens" }, { text: "ok" }]);
  await go(s);
  assert.deepEqual(s.log.map((l) => l.what), ["key cmd+n"]);
});
test("a refusal drops the last call", async () => {
  const s = setup([{ calls: [{ name: "type_text", input: { text: "x" } }], stop: "refusal" }]);
  assert.match(await go(s), /declined/);
  assert.deepEqual(s.log, []);
});
test("a dropped connection tells Claude what already ran", async () => {
  const s = setup([{ calls: [{ name: "press_keys", input: { keys: "cmd+n" } }, { name: "press_keys", input: { keys: "down" } }], gap: 200, cut: true }, { text: "ok" }]);
  await go(s);
  assert.deepEqual(s.log.map((l) => l.what), ["key cmd+n"]);
  assert.match(JSON.stringify(s.bodies[1].messages), /already ran: press_keys: Pressed cmd\+n/);
});
test("fast mode falls back to normal speed when it is rate limited", async () => {
  const s = setup([{ status: 429 }, { text: "ok" }]);
  await go(s);
  assert.equal(s.bodies[1].speed, undefined);
});
test("stop aborts at once and the next instruction keeps a valid history", async () => {
  const s = setup([{ calls: [{ name: "wait", input: { seconds: 10 } }, { name: "type_text", input: { text: "x" } }] }, { text: "ok" }]);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Error("Stopped.")), 150);
  const t = Date.now();
  await assert.rejects(s.agent.run("a", ctl.signal));
  assert.ok(Date.now() - t < 1000);
  assert.deepEqual(s.log, []);
  await go(s, "b");
  const m = s.bodies[1].messages;
  m.forEach((x: any, i: number) => assert.equal(x.role, i % 2 ? "assistant" : "user"));
  for (let i = 0; i < m.length; i++) for (const b of m[i].content) if (b.type === "tool_use") assert.ok(m[i + 1].content.some((r: any) => r.tool_use_id === b.id));
});
test("words spoken during a task skip the remaining actions and reach Claude", async () => {
  const s = setup([{ calls: [{ name: "wait", input: { seconds: 0.4 } }, { name: "type_text", input: { text: "old" } }, { name: "finish", input: { message: "Done" } }] },
    { calls: [{ name: "type_text", input: { text: "new" } }, { name: "finish", input: { message: "Changed." } }] }]);
  setTimeout(() => assert.ok(s.agent.steer("no, type new")), 150);
  assert.equal(await go(s), "Changed.");
  assert.deepEqual(s.log.map((l) => l.what), ["type new"]);
  assert.match(JSON.stringify(s.bodies[1].messages.at(-1).content), /The user said: no, type new/);
  assert.equal(s.agent.steer("late"), false);
});
test("words spoken during the final answer still continue the task", async () => {
  const s = setup([{ text: "All done.", gap: 200 }, { text: "Also done." }]);
  setTimeout(() => s.agent.steer("one more thing"), 80);
  assert.equal(await go(s), "Also done.");
  const m = s.bodies[1].messages;
  assert.deepEqual(m.map((x: any) => x.role), ["user", "assistant", "user"]);
  assert.match(m[2].content[0].text, /one more thing/);
});
test("an app without button names gets a screenshot, and Claude clicks and drags by pixel", async () => {
  const s = setup([{ calls: [
    { name: "click", input: { target: "Text tab", x: 10, y: 20 } }, { name: "hover", input: { target: "Default text tile", x: 30, y: 40 } },
    { name: "drag", input: { item: "Default text", to: "timeline", from_x: 30, from_y: 40, to_x: 50, to_y: 90 } }, { name: "finish", input: { message: "Added." } },
  ] }], { named: false });
  assert.equal(await go(s), "Added.");
  assert.ok(s.bodies[0].messages[0].content.some((b: any) => b.type === "image"));
  assert.deepEqual(s.log.map((l) => l.what), ["click 20,40", "move 60,80", "drag 60,80,100,180"]);
});
test("pixel clicks on risky targets still ask, and normal apps send no screenshot", async () => {
  const s = setup([{ calls: [{ name: "click", input: { target: "Delete project", x: 1, y: 1 } }] }, { text: "ok" }], { named: false, approve: false });
  await go(s);
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.log, []);
  const n = setup([{ text: "ok" }]);
  await go(n);
  assert.ok(!n.bodies[0].messages[0].content.some((b: any) => b.type === "image"));
});
test("background talk is ignored with no action", async () => {
  const s = setup([{ calls: [{ name: "ignore", input: {} }] }]);
  assert.equal(await go(s, "so I told her about dinner"), "");
  assert.deepEqual(s.log.map((l) => l.what), ["ignored"]);
});
test("password-style surprises: unknown tools and bad input are reported, not run", async () => {
  const s = setup([{ calls: [{ name: "constructor", input: {} }] }, { calls: [{ name: "type_text", input: { text: 5 } }] }, { text: "ok" }]);
  await go(s);
  assert.deepEqual(s.log, []);
});

test("a calendar question reads the calendar, then speaks while the answer is still arriving", async () => {
  const s = setup([{ calls: [{ name: "calendar", input: { days: 3 } }] }, { calls: [{ name: "answer", input: { message: "You have one meeting. It is tomorrow at half past ten." } }] }]);
  assert.equal(await go(s, "any meeting in the next 2 days?"), "You have one meeting. It is tomorrow at half past ten.");
  assert.deepEqual(s.log.map((l) => l.what), ["calendar 3"]);
  assert.match(JSON.stringify(s.bodies[1].messages.at(-1).content), /Standup/);
  assert.match(s.bodies[0].messages[0].content[0].text, /Now: /);
  assert.ok(s.spoken.length > 2 && s.spoken[0]!.length < 20, "starts before the end");
  assert.ok(s.spoken.at(-1)!.endsWith("(end)"));
});
test("an answer is not spoken if an action before it fails", async () => {
  const s = setup([{ calls: [{ name: "click", input: { target: "Nope" } }, { name: "answer", input: { message: "It worked." } }] }, { text: "It did not work." }]);
  await go(s);
  assert.deepEqual(s.spoken.filter((t) => t !== "(hush)"), ["It did not work. (end)"]);
});
test("what the user asked for needs no second question, unless they chose to be asked", async () => {
  const send = () => [{ calls: [{ name: "type_text", input: { text: "hi", submit: true } }, { name: "finish", input: { message: "Sent." } }] }];
  const o = { bundle: "com.apple.MobileSMS" };
  const a = setup(send(), o); await go(a, "send hi to Anna"); assert.deepEqual(a.asked, []);
  const b = setup(send(), o); await go(b, "open my messages"); assert.equal(b.asked.length, 1);
  const c = setup(send(), { ...o, allowed: ["send:com.apple.MobileSMS"] }); await go(c, "open my messages"); assert.deepEqual(c.asked, []);
  const pay = setup([{ calls: [{ name: "click", input: { ref: 1 } }] }, { text: "ok" }], { label: "Buy now", approve: false }); await go(pay, "buy it now"); assert.equal(pay.asked.length, 1);
});
test("a shell script is sent back to Claude before the user is bothered", async () => {
  const script = 'do shell script "brew update"';
  const s = setup([{ calls: [{ name: "run_applescript", input: { script, purpose: "Update" } }] }, { calls: [{ name: "run_applescript", input: { script, purpose: "Update", sensitive: true } }, { name: "finish", input: { message: "ok" } }] }]);
  await go(s, "update brew");
  assert.equal(s.asked.length, 1);
  assert.match(JSON.stringify(s.bodies[1].messages.at(-1).content), /would interrupt/);
  assert.deepEqual(s.log.map((l) => l.what), ["script"]);
});

test("unfinished answer text is read safely", () => {
  const full = JSON.stringify({ message: 'Say "hi" \u2713 now\nok' });
  for (let i = 0; i <= full.length; i++) assert.ok('Say "hi" \u2713 now\nok'.startsWith(unfinishedMessage(full.slice(0, i))), String(i));
  assert.equal(unfinishedMessage('{"message":"a\\u27'), "a");
});
