// What a visitor's page sends (web/telemetry.js), every way it can be off, and that /privacy lists what is sent, no more
// and no less. The real script runs in a stub browser with its own clock; the real sink (worker/telemetry.js) takes its
// bodies. The notice and the switch (web/usage.js) run on the same stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { LAYOUT, COMMON, sink } from "../worker/telemetry.js";
import { EUROPE, startsOff } from "../worker/usage-region.js";
import { due, createSlo } from "../web/gfx/slo.js";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const SCRIPT = read("web/telemetry.js"), PRIVACY = read("web/privacy.html"), CONFIG = read("cloudflare.config.ts");
const KEY = "gradsim.telemetry.v1";

/** A promise that settles in the same breath, so that the stub needs no waiting: enough for fetch().then().then(). */
const now = (value, bad = false) => ({ then(ok, fail) { const f = bad ? fail : ok; if (!f) return this; const v = f(value); return v?.then ? v : now(v); }, catch(f) { return this.then(undefined, f); } });
/** A tab: the script loaded in it, a clock moved by hand, and every body it sent. `disk` is the browser's localStorage.
 *  `country` is what the server sees; "held" keeps its answer until t.answer(country); "down" is a server that fails. */
function tab({ search = "?mode=flight", host = "gradsim.com", dnt = null, gpc = false, disk = new Map(), storage = "ok", sim = {}, country = "US" } = {}) {
  let clock = 1000, id = 0, raf = null;
  const timers = new Map(), bag = {}, sent = [], marks = [], observers = [], asked = [];
  let waiting = null;
  const reply = (c) => now({ ok: true, json: () => now({ off: startsOff(c) }) });
  const on = (type, f) => (bag[type] ??= []).push(f);
  const fire = (type, e = {}) => { for (const f of bag[type] ?? []) f({ type, ...e }); };
  const store = { getItem: (k) => { if (storage === "none") throw new Error("SecurityError"); return disk.get(k) ?? null; },
    setItem: (k, v) => { if (storage === "none") throw new Error("SecurityError"); if (storage === "ok") disk.set(k, String(v)); } };
  const document = { visibilityState: "visible", hidden: false, addEventListener: on, getElementById: () => ({ getContext: () => null }) };
  const g = {
    navigator: { doNotTrack: dnt, globalPrivacyControl: gpc, sendBeacon: (url, body) => { sent.push({ url, body: JSON.parse(body), raw: body }); return true; }, getGamepads: () => [], hardwareConcurrency: 16, maxTouchPoints: 0 },
    fetch: (url, o = {}) => { assert.equal(url, "/t"); assert.ok(!o.method && !o.body, "the question carries nothing"); asked.push(o); return country === "down" ? now(new Error("down"), true) : country === "held" ? { then(ok) { let next; waiting = (c) => next(ok({ ok: true, json: () => now({ off: startsOff(c) }) })); return { then(f) { next = (r) => r.then(f); } }; } } : reply(country); },
    AbortSignal: {}, performance: { now: () => clock, getEntriesByName: (n) => marks.filter((m) => m.name === n), getEntriesByType: () => [], setResourceTimingBufferSize() {} },
    location: { search, hostname: host, protocol: "https:" }, document, localStorage: store, crypto, URLSearchParams, JSON, Math, Uint8Array, Uint32Array, String, Set, Array,
    addEventListener: on, dispatchEvent: (e) => { fire(e.type, e); return true; }, CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o?.detail; } }, ErrorEvent: class {},
    matchMedia: () => ({ matches: false }), innerWidth: 1433, innerHeight: 871, devicePixelRatio: 2, console,
    PerformanceObserver: class { constructor(f) { observers.push(f); } observe() { if (marks.length) observers.at(-1)({ getEntries: () => marks }); } },
    setTimeout: (f, ms) => { timers.set(++id, { f, at: clock + ms }); return id; }, setInterval: (f, ms) => { timers.set(++id, { f, at: clock + ms, every: ms }); return id; },
    clearTimeout: (i) => timers.delete(i), clearInterval: (i) => timers.delete(i),
    requestAnimationFrame: (f) => { raf = f; return ++id; }, cancelAnimationFrame: () => { raf = null; },
    sim: { device: () => "desktop", tier: () => "high", renderer: () => "hero", adapter: () => ({ vendor: "apple", architecture: "metal-3", maxTexture: 16384, max3d: 2048 }), camera: () => ({ mode: "chase" }), mode: () => "live", paused: () => false, core: { get: () => 0 }, ...sim },
  };
  g.window = g; g.globalThis = g;
  vm.runInNewContext(SCRIPT, g);
  const t = {
    g, sent, asked, answer: (c) => waiting(c), disk, fire, timers, get raf() { return raf; },
    events: () => sent.flatMap((s) => s.body.e), of: (type) => sent.flatMap((s) => s.body.e).filter((e) => e.t === type),
    mark(name) { const m = { name, startTime: clock }; marks.push(m); for (const f of observers) f({ getEntries: () => [m] }); },
    /** Let `ms` pass: a frame every `step` ms, and the timers as they come due. */
    run(ms, step = 1000 / 60) {
      const end = clock + ms;
      while (clock < end) {
        clock = Math.min(end, clock + step);
        for (const [i, x] of [...timers]) if (timers.has(i) && x.at <= clock) { if (x.every) x.at += x.every; else timers.delete(i); x.f(); }
        const f = raf; raf = null; f?.(clock);
      }
    },
    hide() { document.visibilityState = "hidden"; document.hidden = true; fire("visibilitychange"); fire("pagehide"); },
    show() { document.visibilityState = "visible"; document.hidden = false; fire("visibilitychange"); },
  };
  return t;
}
/** A flight's recorder as the page has it: its slo counts, fed by the test. */
const recorder = (hz = 60) => { const slo = createSlo(); return { hz, slo, frame(dt) { const n = due(dt, 1000 / hz); slo.add(dt, n.due, n.late); } }; };
const fly = (o = {}) => { const t = tab(o); t.mark("sim:frame1"); t.mark("sim:ready"); t.mark("sim:world"); return t; };

test("on by default: a flight sends its load, its device, a window of frames every 30 s, and the visit at the end", () => {
  const t = fly();
  t.run(31000); t.fire("error"); t.hide();
  assert.deepEqual([...new Set(t.events().map((e) => e.t))].sort(), ["env", "load", "perf", "session"]);
  assert.ok(t.sent.every((s) => s.url === "/t"));
  assert.equal(t.g.gradsimUsage.state().on, true);
});

for (const [name, o, why] of [["Do Not Track", { dnt: "1" }, "browser"], ["Global Privacy Control", { gpc: true }, "browser"], ["?telemetry=off", { search: "?mode=flight&telemetry=off" }, "address"],
  ["a local copy", { host: "127.0.0.1" }, "local"], ["a choice made on an earlier visit", { disk: new Map([[KEY, "off"]]) }, "choice"]]) {
  test(`nothing is sent or measured: ${name}`, () => {
    const t = fly(o);
    t.run(95000); t.hide(); t.show(); t.run(5000); t.hide();
    assert.equal(t.sent.length, 0);
    assert.equal(t.raf, null, "no frame observer runs"); assert.equal(t.timers.size, 0, "no timer runs");
    const s = t.g.gradsimUsage.state();
    assert.equal(s.on, false); assert.equal(s.why, why);
    // Only the visitor's own choice can be taken back with the switch; the browser's and the address's stand.
    t.g.gradsimUsage.set(true); t.run(31000);
    assert.equal(t.sent.length > 0, why === "choice");
  });
}

for (const [name, country, why] of [["Germany", "DE", "europe"], ["the UK", "GB", "europe"], ["Tor", "T1", "unknown"], ["no country", null, "unknown"], ["a server that does not answer", "down", "unknown"]]) {
  test(`it starts off, and nothing is sent or measured: ${name}`, () => {
    const t = fly({ country }); t.fire("unhandledrejection", { reason: new Error("while it waits") });
    t.run(95000); t.hide(); t.show(); t.run(5000); t.hide();
    assert.equal(t.sent.length, 0); assert.equal(t.raf, null); assert.equal(t.timers.size, 0);
    assert.equal(t.g.gradsimUsage.state().why, why); assert.equal(t.disk.size, 0);
  });
}

test("turned on in Europe: only what happens from then on, marked as chosen; the next visit is on without asking", () => {
  const m = recorder(), t = fly({ country: "FR", sim: { meter: m } });
  t.fire("unhandledrejection", { reason: new Error("before") }); for (let i = 0; i < 3600; i++) m.frame(1000 / 30); t.run(60000);
  t.show(); t.g.gradsimUsage.set(true); for (let i = 0; i < 600; i++) m.frame(1000 / 60); t.run(10000); t.hide();
  assert.ok(t.sent.length && t.sent.every((s) => s.body.o === 1));
  assert.equal(t.of("error").length, 0); assert.ok(t.of("session")[0].dur <= 11); assert.equal(t.of("perf")[0].due, 600); assert.equal(t.of("perf")[0].late, 0);
  const next = fly({ country: "FR", disk: t.disk }); next.run(31000); next.hide();
  assert.equal(next.asked.length, 0); assert.ok(next.sent.length > 0 && next.sent.every((s) => s.body.o === 1));
  next.show(); const n = next.sent.length; next.g.gradsimUsage.set(false); next.run(65000); next.hide(); assert.equal(next.sent.length, n);
});

test("nothing goes before the server has said which country's rule holds; what waited goes then, or is dropped", () => {
  for (const [country, sends] of [["US", true], ["DE", false]]) {
    const t = fly({ country: "held" }); t.fire("unhandledrejection", { reason: new Error("at boot") });
    t.run(5000); assert.equal(t.sent.length, 0); assert.equal(t.g.gradsimUsage.state().why, "pending"); assert.equal(t.raf, null);
    t.answer(country); t.run(1200);
    assert.equal(t.sent.length > 0, sends); t.hide();
    assert.equal(t.of("error").length, sends ? 1 : 0); assert.equal(t.of("load").length, sends ? 1 : 0); assert.equal(t.of("env").length, sends ? 1 : 0);
    assert.ok(t.sent.every((s) => !("o" in s.body)), "nobody chose anything");
  }
  const left = fly({ country: "held" }); left.run(500); left.hide(); assert.equal(left.sent.length, 0);
});

test("a visitor who had already chosen is not asked about, wherever they are", () => {
  for (const country of ["US", "DE", null]) for (const c of ["on", "off"]) {
    const t = fly({ country, disk: new Map([[KEY, c]]) }); t.run(31000); t.hide();
    assert.equal(t.asked.length, 0); assert.equal(t.sent.length > 0, c === "on", `${country} ${c}`);
  }
});

test("switched off mid-flight: it stops at once, what was not sent is thrown away, and the next visit is off too", () => {
  const t = fly();
  t.run(45000);
  const before = t.sent.length;
  t.fire("sim:fatal", { detail: new Error("a failure waiting for its second") });
  t.g.gradsimUsage.set(false);
  assert.equal(t.raf, null); assert.equal(t.timers.size, 0);
  t.fire("unhandledrejection", { reason: new Error("later") });
  t.run(95000); t.hide(); t.show(); t.hide();
  assert.equal(t.sent.length, before, "not even a last beacon as the tab goes");
  assert.equal(t.disk.get(KEY), "off");
  const next = fly({ disk: t.disk }); next.run(65000); next.hide();
  assert.equal(next.sent.length, 0);
});

test("switched off in one tab, off in the others: by the event, and by the next send where the event is lost", () => {
  const disk = new Map(), a = fly({ disk }), b = fly({ disk }), c = fly({ disk });
  for (const t of [a, b, c]) t.run(10000);
  a.g.gradsimUsage.set(false);
  b.fire("storage", { key: KEY, newValue: "off" });
  assert.equal(b.g.gradsimUsage.state().on, false); assert.equal(b.timers.size, 0);
  const n = c.sent.length;
  c.run(65000); c.hide();
  assert.equal(c.sent.length, n, "no event came, and still nothing went");
});

test("switched on again: only what happens from then on is counted", () => {
  const t = fly();
  t.run(20000); t.g.gradsimUsage.set(false); t.run(600000);
  const n = t.sent.length;
  t.g.gradsimUsage.set(true); t.run(12000); t.hide();
  const late = t.sent.slice(n).flatMap((s) => s.body.e), session = late.find((e) => e.t === "session"), perf = late.find((e) => e.t === "perf");
  assert.ok(session.dur <= 13 && session.visible <= 13, JSON.stringify(session));
  assert.ok(perf.secs <= 13 && perf.due <= 13 * 60, JSON.stringify(perf));
});

test("a browser that refuses storage: off holds for the page, and the page says it is not remembered", () => {
  for (const storage of ["none", "forgets"]) {
    const t = fly({ storage });
    t.run(5000);
    const n = t.sent.length, s = t.g.gradsimUsage.set(false);
    assert.equal(s.on, false); assert.equal(s.kept, false);
    t.run(65000); t.hide();
    assert.equal(t.sent.length, n);
  }
});

test("pictures due and late add up: windows to a flight, and flights to a release", () => {
  const m = recorder(), t = fly({ sim: { meter: m } });
  let want = { due: 0, late: 0 };
  const draw = (seconds, dt) => { for (let s = 0; s < seconds * 1000; s += dt) { m.frame(dt); const n = due(dt, 1000 / 60); want.due += n.due; want.late += n.late; } t.run(seconds * 1000); };
  draw(31, 1000 / 60); draw(30, 1000 / 30); draw(30, 1000 / 60); m.frame(700); { const n = due(700, 1000 / 60); want.due += n.due; want.late += n.late; } t.hide();
  const w = t.of("perf"), sum = (k) => w.reduce((a, e) => a + e[k], 0);
  assert.ok(w.length >= 3);
  assert.equal(sum("due"), want.due); assert.equal(sum("late"), want.late);
  assert.ok(w.every((e) => e.hz === 60));
  assert.equal(sum("minutes"), m.slo.state().minutes.counted); assert.equal(sum("goodMin"), m.slo.state().minutes.good);
  // The mean of the windows' p95 is nobody's p95: that is why the counts are there.
  assert.ok(Math.abs(sum("late") / sum("due") - want.late / want.due) < 1e-12);
});

test("the sky has no recorder: its counts come from the animation frames, by the same rule", () => {
  const t = tab({ search: "?place=nyc", sim: { meter: undefined } });
  t.mark("sim:frame1"); t.fire("load"); t.run(10); t.run(20000, 1000 / 30); t.hide();
  const e = t.of("perf")[0];
  assert.equal(e.renderer, "hero");
  assert.ok(e.due > 1100 && Math.abs(e.late / e.due - 0.5) < 0.02, JSON.stringify(e));
});

test("a page that drew nothing sends no frames: turned away for want of WebGPU, or a sky link while the sky is away", () => {
  for (const [search, why] of [["?place=nyc", "sky"], ["?mode=flight", "none"], ["", "none"]]) {
    const t = tab({ search, sim: { meter: undefined, renderer: undefined, adapter: undefined } });
    t.fire("sim:fatal", { detail: new Error("Turned away: " + why) }); t.fire("load"); t.run(40000); t.hide();
    assert.equal(t.of("perf").length, 0); assert.equal(t.raf, null);
    assert.equal(t.of("error")[0].msg, "Turned away: " + why); assert.equal(t.of("load").length, 1); assert.equal(t.of("session").length, 1);
  }
});

test("a stall of 250 ms or more is counted, not dropped; a tab put away is neither", () => {
  const t = fly();
  t.run(5000); t.run(800, 800); t.run(5000); t.run(60 * 60000, 60 * 60000);
  t.hide();
  assert.equal(t.of("perf").reduce((a, e) => a + e.gaps250, 0), 1);
});

test("a flight names its GPU's family", () => {
  const t = fly(); t.run(100);
  const s = t.sent.find((x) => x.body.e[0].t === "env");
  assert.equal(s.body.c.gpu, "WebGPU apple metal-3"); assert.equal(s.body.e[0].gpuVendor, "apple");
});

test("an error's message loses the query and fragment of any address in it", () => {
  const t = fly();
  t.fire("unhandledrejection", { reason: new Error("Failed to fetch https://gradsim.com/?lat=40.7&lon=-74#s=R1MB: gone") }); t.run(1100);
  assert.equal(t.of("error")[0].msg, "Failed to fetch https://gradsim.com/ gone");
});

// ---- the notice against what is sent ------------------------------------------------------------------------------------

const listed = [...PRIVACY.matchAll(/data-f="([^"]+)"/g)].flatMap((m) => m[1].split(" "));
const stored = [...COMMON, "gpu"].map((k) => "c." + k).concat("s", Object.entries(LAYOUT).flatMap(([type, l]) => [...l.b, ...l.d].filter(Boolean).map((k) => type + "." + k)));

test("/privacy lists every field the server stores, once, and nothing it does not", () => {
  assert.equal(new Set(listed).size, listed.length);
  assert.deepEqual([...listed].sort(), [...stored].sort());
});

test("the page sends the fields /privacy lists and no other", () => {
  const got = new Set();
  {
    const t = fly({ sim: { meter: recorder() } });
    t.fire("unhandledrejection", { reason: new Error("x") }); t.run(31000); t.hide();
    for (const { body } of t.sent) {
      assert.deepEqual(Object.keys(body).sort(), ["c", "e", "s", "v"]);
      got.add("s"); for (const k of Object.keys(body.c)) got.add("c." + k);
      for (const e of body.e) for (const k of Object.keys(e)) if (k !== "t") got.add(e.t + "." + k);
    }
  }
  assert.deepEqual([...got].sort(), [...listed].sort());
});

test("the sink keeps no address, no header, no more than /privacy says the server adds", async () => {
  const t = fly({ sim: { meter: recorder() } }); t.fire("unhandledrejection", { reason: new Error("boom") }); t.run(31000); t.hide();
  const points = [], env = { VERSION: { id: "0123456789abcdef" }, TELEMETRY: { writeDataPoint: (p) => points.push(p) } };
  for (const s of t.sent) {
    const request = new Request("https://gradsim.com/t", { method: "POST", body: s.raw, headers: { origin: "https://gradsim.com", "cf-connecting-ip": "203.0.113.7", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Version/19.0 Safari/604.1", "accept-language": "tlh" } });
    Object.defineProperty(request, "cf", { value: { country: "US", colo: "EWR", httpProtocol: "HTTP/3", city: "Brooklyn", postalCode: "11201", latitude: "40.70" } });
    assert.equal((await sink(request, env)).status, 204);
  }
  assert.equal(points.length, t.events().length);
  const text = JSON.stringify(points);
  for (const secret of ["203.0.113.7", "Mozilla", "iPhone OS", "Brooklyn", "11201", "40.70", "tlh"]) assert.ok(!text.includes(secret), secret);
  for (const p of points) { assert.ok(p.blobs.length <= 20 && p.doubles.length <= 20, "Analytics Engine's limits"); assert.equal(p.indexes.length, 1); }
  assert.deepEqual(points[0].blobs.slice(2, 7), ["US", "EWR", "HTTP/3", "safari", "ios"]);
  assert.equal(/data-server="([^"]+)"/.exec(PRIVACY)[1], "country colo proto browser os version");
  // The Worker's own request logs would keep all of the above for days.
  assert.match(CONFIG, /invocationLogs: false/);
});

test("the sink: the page's question answered by country, and nothing kept from Europe unless it was switched on", async () => {
  const points = [], env = { VERSION: { id: "0123456789" }, TELEMETRY: { writeDataPoint: (p) => points.push(p) } };
  const ask = async (country, body = null) => {
    const request = new Request("https://gradsim.com/t", body ? { method: "POST", body: JSON.stringify(body) } : {});
    if (country !== undefined) Object.defineProperty(request, "cf", { value: { country } });
    points.length = 0; return sink(request, env);
  };
  const batch = { v: 1, s: "abcdefghijkl", c: {}, e: [{ t: "session", dur: 3 }] };
  for (const [country, off] of [["US", null], ["CA", null], ["BR", null], ...[...EUROPE].map((c) => [c, "europe"]), ["XX", "unknown"], ["T1", "unknown"], [undefined, "unknown"]]) {
    const a = await ask(country);
    assert.equal(a.status, 200); assert.equal(a.headers.get("cache-control"), "no-store"); assert.deepEqual(await a.json(), { off }, country); assert.equal(points.length, 0);
    assert.equal((await ask(country, batch)).status, 204); assert.equal(points.length, off ? 0 : 1, `${country}, not chosen`);
    for (const o of [0, true, "1"]) { await ask(country, { ...batch, o }); assert.equal(points.length, off ? 0 : 1, `${country}, ${JSON.stringify(o)} is no choice`); }
    assert.equal((await ask(country, { ...batch, o: 1 })).status, 204); assert.equal(points.length, 1, `${country}, switched on`);
  }
  assert.equal(EUROPE.size, 27 + 7 + 3 + 2);
});

test("/privacy says where it starts off, in the terms of the list", () => {
  for (const say of ["European Union", "Iceland", "Liechtenstein", "Norway", "Switzerland", "United Kingdom", "can't tell which country", "before you have answered the notice", "off unless you switch it on"]) assert.ok(PRIVACY.includes(say), say);
});

test("/privacy loads no telemetry and says what stops it and what does not", () => {
  assert.ok(!/telemetry\.js"/.test(PRIVACY));
  for (const say of ["three months", "Do Not Track", "Global Privacy Control", "?telemetry=off", "Web Analytics", "does not stop it", "IP address"]) assert.ok(PRIVACY.includes(say), say);
});
