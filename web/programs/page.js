// Programs in the page: the host (host.js) with the flight's own aircraft in it, their part of the Programs sheet, and the
// pictures they draw, each on a small canvas over the view. The SR-71's stability system is loaded here as a visitor's program is,
// from a file. The Cessna comes with none: its autopilot is the airplane's own (cruise.js), and a visitor's program called
// "autopilot" takes its place, Q key and all. A visitor's programs stay aboard, on this device, until they are removed, and a flight
// put away in a link carries on here with them where it was.
import { createAirspace, createPrograms, runwayRows, LIMITS } from "./host.js";
import { paint } from "./paint.js";

/** The program an aircraft comes with. */
const SHIPPED = {
  sr71: { name: "sas", title: "Stability and autopilot", does: "Steadies the airplane; its autopilot holds heading, and Mach or pitch", url: "programs/sr71.wasm" },
};
/** The example that was the Cessna's "autopilot" until January 2027: a link or a flight of then, with it flying, goes on with it. */
const HOLD = "heading_hold", WAS = "autopilot", HOLDS = { title: "Heading hold", does: "Holds heading and pitch; the stick and its knobs change them" };
/** Programs to try, each in programs/ as source: its name, what it is called, and its file. */
const EXAMPLES = {
  display: ["Flight display", "programs/pfd.wasm"],
  [HOLD]: [HOLDS.title, "programs/autopilot.wasm"],
  approach: ["Approach pilot", "programs/approach.wasm"],
  tower: ["Tower", "programs/tower.wasm"],
};
const CALLSIGN = "N172GS", OTHER = "N52HP", FEW = 4, KEPT = "gradsim:programs";
/** The most of the window's height that a picture takes: index.html's max-height for it. */
const TALLEST = 0.6;

/** What a program may do, in one line, from its imports. */
export function permissions({ uses, holds, sets }) {
  const words = (names) => names.map((n) => n.replaceAll("_", " ")).join(", "), out = [];
  if (holds.length) out.push(`flies the ${words(holds)}`);
  if (sets.length) out.push(`sets ${sets.length > FEW ? `${sets.length} switches` : words(sets)}`);
  if (uses.functions.some((f) => f.startsWith("draw."))) out.push("draws");
  if (uses.functions.includes("radio.say")) out.push("talks on the radio");
  else if (uses.functions.includes("radio.hear")) out.push("listens to the radio");
  return out.length ? out.join("; ") : "only watches";
}

/**
 * `core`: the flight's. `wind()` { from, speed } and `utc(tick)`: the world's. `set(name, value)`: moves a panel item and records
 * it. `lever(name, wire)`: a program has moved a lever; the page's own goes with it. `message(text)`: tell the pilot.
 * `changed()`: something to draw has changed. `box`, `glass`: where the sheet's part and the pictures go. `bytes(url)` fetches.
 * `arrival()`: a second Cessna on final, not started: { core, wire, start() }. `store`: localStorage, or null. `hold`: the flight needs the heading hold.
 */
export async function createProgramsPage({ core, vehicle, manifest, bearingAndDistance, wind, utc, set, lever, message, changed = () => {}, box, glass, bytes, arrival = null, store = null, hold = false }) {
  const airspace = createAirspace({ runways: runwayRows(manifest, bearingAndDistance), wind, utc });
  const aircraft = airspace.join(CALLSIGN, core), shipped = SHIPPED[vehicle] ?? null;
  const host = createPrograms({ airspace, aircraft, schema: core.schema, vehicle, set, event: ({ text }) => { if (text) message(text); stale = true; } });
  /** What went wrong with the last thing asked for, in the sheet; nothing when it went right. */
  const problem = Object.assign(document.createElement("p"), { id: "programProblem" });
  problem.setAttribute("role", "alert");
  const tell = (r) => { problem.textContent = r.ok ? "" : r.error; stale = true; };
  let stale = true, heard = airspace.end, live = true;
  const named = (name) => host.programs.find((p) => p.name === name) ?? null;
  /** The autopilot among the programs: the SR-71's, a visitor's in the place of the Cessna's own, or else the heading hold. */
  const own = () => (shipped ? named(shipped.name) : named(WAS) ?? named(HOLD));
  /** The program that a flight kept under this name. */
  const keptAs = (name) => named(name) ?? (!shipped && name === WAS ? named(HOLD) : null);

  // ---- What stays on this device ----------------------------------------------------------------------------------
  const files = new Map();   // the visitor's own: name -> bytes
  let settled = false;       // the aircraft's own is aboard: what is loaded from now on is the visitor's
  const read = () => { try { return JSON.parse(store?.getItem(KEPT) ?? "null") ?? {}; } catch { return {}; } };
  /** Keep the visitor's programs, and with `at` (the flight's fingerprint) what each program aboard, and the page (`also`), remembers now. */
  function keep(at = null, also = null) {
    if (!store) return;
    const kept = { files: [...files].map(([name, b]) => [name, btoa(Array.from(b, (c) => String.fromCharCode(c)).join(""))]) };
    try {
      store.setItem(KEPT, JSON.stringify(at ? { ...kept, at, also, states: host.programs.map((p) => [p.name, host.save(p)]) } : kept));
    } catch { if (!at) message("This browser has no room to keep your programs. They stay until the page is closed."); }
  }
  /** Go on from where the flight with this fingerprint was put away here: what the page kept with it, or null if it wasn't. */
  function resume(at) {
    const { at: then, also, states = [] } = read();
    if (!at || then !== at) return null;
    for (const [name, state] of states) { const p = keptAs(name); if (p) host.resume(p, state); }
    stale = true;
    return also ?? {};
  }

  const load = async (data, name) => {
    const b = new Uint8Array(data).slice(), r = await host.load(b, name);
    if (r.ok && !(name === shipped?.name && !files.has(name) && !settled)) { files.set(name, b); keep(); }
    tell(r); changed();
    return r;
  };
  const remove = (p) => { host.remove(p); if (files.delete(p.name)) keep(); stale = true; changed(); };
  if (shipped) try { const r = await load(await bytes(shipped.url), shipped.name); if (!r.ok) throw new Error(r.error); }
  catch (err) { console.warn("no autopilot: " + err); }
  settled = true;
  for (const [name, text] of read().files ?? []) {
    try { const r = await host.load(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), name); if (r.ok) files.set(name, Uint8Array.from(atob(text), (c) => c.charCodeAt(0))); else console.warn(r.error); }
    catch (err) { console.warn(`${name} was not kept: ${err}`); }
  }
  if (hold && !own()) try { const r = await host.load(new Uint8Array(await bytes(EXAMPLES[HOLD][1])), HOLD); if (!r.ok) throw new Error(r.error); }
  catch (err) { message(`${HOLDS.title}, which flew here, is not aboard: ${err.message}`); }

  // ---- Another airplane ---------------------------------------------------------------------------------------------
  let joining = false, other = null;   // { core, wire, host, aircraft, stopped }: a second Cessna, flown by the approach pilot
  async function addAirplane() {
    if (!arrival || other || joining) return;
    joining = true;
    try { await joined(await arrival()); } catch (err) { tell({ ok: false, error: `The other airplane could not join: ${err.message}` }); } finally { joining = false; }
  }
  async function joined({ core: second, wire, start }) {
    start();
    const plane = airspace.join(OTHER, second), crew = createPrograms({ airspace, aircraft: plane, schema: second.schema, vehicle: "c172" });
    const r = await crew.load(new Uint8Array(await bytes(EXAMPLES.approach[1])), OTHER);
    if (!r.ok) { airspace.leave(plane); return tell(r); }
    crew.engage(r.program);
    other = { core: second, wire, crew, plane, pilot: r.program, stopped: 0 };
    stale = true; changed();
  }
  function away() { if (other) { airspace.leave(other.plane); other = null; stale = true; } }
  function flyOther(tick) {
    const { core: second, wire, crew, pilot } = other, flown = crew.fly(tick, wire);
    for (const [name, v] of crew.levers) wire[second.controls.indexOf(name)] = v;
    second.step(1, flown);
    // Down and stopped, or come to grief, it is off the runway ten seconds later. (There are no taxiways in this.)
    if (!pilot.engaged && second.get("contacts") > 0 || second.get("status") !== 0) { if (++other.stopped > 1200) away(); }
  }

  // ---- The pilot's side -------------------------------------------------------------------------------------------
  /** What that autopilot holds, for the readout, the heading bug and a link: { on, heading, pitch, mach }, radians true. */
  function autopilot() {
    const p = own(), said = p?.next ?? p?.published, heading = said?.get("heading_bug") ?? NaN, pitch = said?.get("pitch_bug") ?? NaN, mach = said?.get("mach_bug") ?? NaN;
    const on = !!p?.engaged && (vehicle === "sr71" ? (p.knobs.get("autopilot")?.value ?? 0) + (p.knobs.get("autopilot")?.clicks ?? 0) > 0.5 : true);
    return { on, heading, pitch, mach };
  }
  /** Whether a program that is engaged flies any of these controls. The SR-71's SAS always does, and leaves the stick to the pilot. */
  const flies = (...names) => host.programs.some((p) => p.engaged && (p.name !== shipped?.name || autopilot().on) && names.some((n) => p.program.holds.includes(n)));
  function toggle() {
    const p = own();
    if (!p) return message("The autopilot isn't aboard. Reload the page to have it back.");
    if (!p.running) return message(`${p.name} is stopped: ${p.why}.`);
    if (vehicle === "sr71") { if (!p.engaged) host.engage(p); host.turn(p, "autopilot", autopilot().on ? -1 : 1); }
    else if (p.engaged) host.release(p); else host.engage(p);
    stale = true; changed();
  }
  function restart(tick) {
    airspace.clear(); heard = airspace.end; live = true; away();
    host.restart(tick);
    if (vehicle === "sr71" && own()) host.engage(own());   // the airplane flies with its SAS on
    stale = true;
  }
  /** From a link: the autopilot among the programs on, holding these. */
  function restore({ on, heading, pitch }) {
    const p = own(), DEG = Math.PI / 180;
    if (!p || !on) return;
    const variation = core.schema.fields.includes("magnetic_variation") ? core.get("magnetic_variation") : 0;
    const from = (x) => ((x / DEG) % 360 + 360) % 360;
    if (vehicle === "sr71") { host.restore(p, "autopilot", 1); host.restore(p, "heading", from(heading)); }
    else { host.engage(p); host.restore(p, "heading", from(heading - variation)); }
    host.restore(p, "pitch", pitch / DEG);
    stale = true;
  }
  /** The controls to fly from `tick`, from the pilot's. In a replay (`watch`) programs see and draw, and fly nothing. */
  function fly(tick, wire, watch = false) {
    if (watch && live) { live = false; for (const p of host.programs) host.release(p); }
    const flown = host.fly(tick, wire);
    if (watch) return wire;
    if (other) flyOther(tick);
    for (const [name, v] of host.levers) lever(name, v);
    if (airspace.end !== heard) {
      const lines = airspace.transcript().slice(heard - airspace.end).filter((m) => m.name !== "You");
      heard = airspace.end; stale = true;
      if (lines.length) message(lines.map((m) => `${m.name}: ${m.text}`).join("\n"));
    }
    return flown;
  }

  // ---- The sheet's part --------------------------------------------------------------------------------------------
  const make = (tag, text = "", props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);
  const button = (id, text, act, label = text, className = "") => { const b = make("button", text, { id, className }); b.setAttribute("aria-label", label); b.addEventListener("click", (e) => { e.preventDefault(); act(); stale = true; changed(); }); return b; };
  const line = (words, ...of) => { const l = make("div", "", { className: "line" }); l.append(words, ...of); return l; };
  const words = (name, more) => { const w = make("span", name); if (more) w.append(make("small", more)); return w; };
  const cards = make("div", "", { className: "lines" }), radio = make("p", "", { className: "radio" });
  radio.setAttribute("aria-live", "polite");

  const file = make("input", "", { id: "programFile", type: "file", accept: ".wasm,application/wasm", multiple: true, hidden: true });
  file.addEventListener("change", async () => { for (const f of file.files) await load(await f.arrayBuffer(), f.name.replace(/\.wasm$/, "")); file.value = ""; });
  const guide = make("a", "How to write one", { id: "programGuide", className: "button", href: "https://github.com/ivarvong/gradsim/blob/main/docs/programs.md", target: "_blank", rel: "noopener" });
  const row = (...of) => { const l = make("div", "", { className: "row" }); l.append(...of); return l; };
  const examples = Object.entries(EXAMPLES).map(([name, [title, url]]) => button("example-" + name, title, async () => {
    try { await load(await bytes(url), name); } catch (err) { tell({ ok: false, error: `Could not fetch ${title}: ${err.message}` }); }
  }, `Load an example: ${title}`));
  const box1 = make("details"), summary = make("summary", "Examples"); box1.append(summary, row(...examples));

  const say = make("input", "", { id: "radioSay", className: "say", type: "text", maxLength: LIMITS.text, placeholder: "Say something on the radio", autocomplete: "off" });
  say.setAttribute("aria-label", "Say something on the radio, then Enter");
  say.addEventListener("keydown", (e) => { e.stopPropagation?.(); if (e.key === "Enter" && say.value.trim()) { airspace.say({ name: "You" }, say.value); say.value = ""; stale = true; changed(); } });
  const speak = line(say), traffic = button("addAirplane", "Add an airplane", () => (other ? away() : addAirplane()), "Another airplane on final, to talk to: it lands when it is cleared");
  box.replaceChildren(cards, problem, row(button("loadProgram", "Load a program", () => file.click(), "Load a program: a WebAssembly file"), guide), file, ...(vehicle === "c172" ? [box1] : []), radio, speak, ...(arrival ? [row(traffic)] : []));

  const shows = new Map();   // program name -> its canvas over the view
  const hidden = new Set();
  /** A program's lines: what it is and does, its one switch, its knobs, and the way out for a visitor's own. */
  function card(p) {
    const ship = p.name === shipped?.name && !files.has(p.name) ? shipped : null, known = ship ?? (p.name === HOLD ? HOLDS : null), title = known?.title ?? p.name, moves = p.program.holds.length + p.program.sets.length > 0;
    const state = !p.running ? `${title} stopped: ${p.why}` : p.engaged && !ship ? `${title} has the controls` : known?.does ?? permissions(p.program);
    const flip = (on, act, label) => { const b = button("program-" + p.name, on ? "On" : "Off", act, label, on ? "value" : "value off"); b.setAttribute("role", "switch"); b.setAttribute("aria-checked", String(on)); return b; };
    const out = [], first = line(words(title, state + (p.running && p.note ? `. ${p.note}` : "")));
    if (ship && p.running) first.append(flip(autopilot().on, toggle, title));
    else if (p.running && moves) first.append(flip(p.engaged, () => (p.engaged ? host.release(p) : tell(host.engage(p))), `${title}: give it the controls`));
    else if (p.running && p.picture) first.append(flip(!hidden.has(p.name), () => { if (!hidden.delete(p.name)) hidden.add(p.name); }, `${title}: show what it draws`));
    if (!ship) first.append(button("remove-" + p.name, "Remove", () => remove(p), `Remove ${title}`, "value off"));
    out.push(first);
    for (const [name, k] of p.running ? p.knobs : []) {
      if (known && !(ship ? name !== "autopilot" && autopilot().on : p.engaged)) continue;   // it takes the heading it finds when it engages
      const turn = (by) => () => host.turn(p, name, by), isSwitch = k.least === 0 && k.most === 1 && k.by === 1, on = k.value + k.clicks > 0.5, id = `knob-${p.name}-${name}`;
      const knob = make("span", "", { className: "knob" });
      if (isSwitch) knob.append(button(id, on ? "On" : "Off", turn(on ? -1 : 1), `${title}, ${name}: ${on ? "on" : "off"}`));
      else knob.append(button(id + "-down", "\u2212", turn(-1), `${title}, ${name} down`), make("span", String(+(k.value + k.clicks * k.by).toFixed(2))), button(id + "-up", "+", turn(1), `${title}, ${name} up`));
      const l = line(words(name), knob); l.className = "line sub"; out.push(l);
    }
    return out;
  }
  let drawnAt = -1, drawn = "";
  /** The sheet's part (while it is `open`) and the pictures: call it once a frame; it does nothing when nothing changed. */
  function show(open, now) {
    for (const p of host.programs) {
      const seen = shows.get(p.name), visible = p.picture && !hidden.has(p.name);
      if (!visible) { if (seen) { seen.canvas.remove(); shows.delete(p.name); } continue; }
      const s = seen ?? { canvas: make("canvas", "", { className: "picture" }), of: null };
      if (!seen) { s.ctx = s.canvas.getContext("2d"); s.canvas.setAttribute("role", "img"); glass.append(s.canvas); shows.set(p.name, s); stale = true; }
      if (s.of === p.picture) continue;
      // As wide as its place, or as tall as the window lets it be (index.html, #pictures), whichever comes first: a program chooses its picture's shape.
      const { width, height } = p.picture, k = Math.min(3, globalThis.devicePixelRatio || 1) * Math.min((s.canvas.clientWidth || 220) / width, TALLEST * globalThis.innerHeight / height);
      const W = Math.max(1, Math.round(width * k)), H = Math.max(1, Math.round(height * k));
      if (s.canvas.width !== W || s.canvas.height !== H) { s.canvas.width = W; s.canvas.height = H; s.canvas.style.aspectRatio = `${width} / ${height}`; }
      paint(s.ctx, p.picture, W, H); s.of = p.picture;
      // What it writes, for a screen reader, at most once a second.
      if (!(now - s.read < 1000)) { s.read = now; s.canvas.setAttribute("aria-label", `${p.name}: ${p.picture.ops.filter(([op]) => op === "text").map((o) => o[1]).join(" ")}`); }
    }
    for (const [name, s] of shows) if (!host.programs.some((p) => p.name === name)) { s.canvas.remove(); shows.delete(name); }
    // A program says which knobs it has when it runs: the list is made again for them, whatever has the keyboard's focus.
    const shape = host.programs.map((p) => `${p.name} ${p.running} ${p.engaged} ${[...p.knobs.keys()]}`).join("\n");
    if (shape !== drawn) { drawn = shape; stale = true; }
    if (!open || (!stale && now - drawnAt < 1000)) return;
    // A button under a finger, or with the keyboard's focus, stays: the list is made again when it is free, or something was pressed.
    if (!stale && cards.contains?.(document.activeElement)) return;
    const focus = cards.contains?.(document.activeElement) ? document.activeElement.id : null;
    stale = false; drawnAt = now;
    cards.replaceChildren(...host.programs.flatMap(card));
    if (focus) document.getElementById(focus)?.focus();
    radio.textContent = airspace.transcript().slice(-6).map((m) => `${m.name}: ${m.text}`).join("\n");
    traffic.textContent = other ? `Send ${OTHER} away` : "Add an airplane";
  }

  return { host, airspace, keptAs, replaces: () => !shipped && named(WAS) !== null, load, remove, keep, resume, autopilot, flies, toggle, restart, restore, fly, show, addAirplane, other: () => other, own, aboard: () => own() !== null, get ms() { return host.ms + (other?.crew.ms ?? 0); } };
}
