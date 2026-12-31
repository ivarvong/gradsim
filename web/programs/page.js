// Programs in the page: the host (host.js) with the flight's own aircraft in it, the Programs part of the menu, and the
// pictures programs draw, each on a small canvas over the view. The page's own autopilots are loaded here as a visitor's
// program is, from a file; what the page still knows of them is their names, for the AP button.
import { createAirspace, createPrograms, runwayRows, LIMITS } from "./host.js";
import { paint } from "./paint.js";

/** The program each aircraft comes with. */
const SHIPPED = { c172: { name: "autopilot", url: "programs/autopilot.wasm" }, sr71: { name: "sas", url: "programs/sr71.wasm" } };
/** Programs to try, each in programs/ as source: name -> what it is, and its file. */
const EXAMPLES = {
  display: ["Flight display", "programs/pfd.wasm"],
  approach: ["Approach pilot", "programs/approach.wasm"],
  tower: ["Tower", "programs/tower.wasm"],
};
const CALLSIGN = "N172GS", FEW = 4;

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
 * `changed()`: something to draw has changed. `box`, `glass`: where the menu's part and the pictures go. `bytes(url)` fetches.
 */
export async function createProgramsPage({ core, vehicle, manifest, bearingAndDistance, wind, utc, set, lever, message, changed = () => {}, box, glass, bytes }) {
  const airspace = createAirspace({ runways: runwayRows(manifest, bearingAndDistance), wind, utc });
  const aircraft = airspace.join(CALLSIGN, core), shipped = SHIPPED[vehicle];
  const host = createPrograms({ airspace, aircraft, schema: core.schema, vehicle, set, event: ({ text }) => { if (text) message(text); stale = true; } });
  let stale = true, heard = airspace.end, live = true;
  const own = () => host.programs.find((p) => p.name === shipped.name) ?? null;

  const load = async (data, name) => { const r = await host.load(new Uint8Array(data), name); stale = true; changed(); return r; };
  try { const r = await load(await bytes(shipped.url), shipped.name); if (!r.ok) throw new Error(r.error); }
  catch (err) { console.warn("no autopilot: " + err); }

  // ---- The pilot's side -------------------------------------------------------------------------------------------
  /** What the shipped autopilot holds, for the readout, the heading bug and a link: { on, heading, pitch, mach }, radians true. */
  function autopilot() {
    const p = own(), said = p?.next ?? p?.published, heading = said?.get("heading_bug") ?? NaN, pitch = said?.get("pitch_bug") ?? NaN, mach = said?.get("mach_bug") ?? NaN;
    const on = !!p?.engaged && (vehicle === "sr71" ? (p.knobs.get("autopilot")?.value ?? 0) + (p.knobs.get("autopilot")?.clicks ?? 0) > 0.5 : true);
    return { on, heading, pitch, mach };
  }
  /** Whether a program that is engaged flies any of these controls. The SR-71's SAS always does, and leaves the stick to the pilot. */
  const flies = (...names) => host.programs.some((p) => p.engaged && (p.name !== shipped.name || vehicle !== "sr71" || autopilot().on) && names.some((n) => p.program.holds.includes(n)));
  function toggle() {
    const p = own();
    if (!p) return message("The autopilot isn't aboard. Reload the page to have it back.");
    if (!p.running) return message(`${p.name} is stopped: ${p.why}.`);
    if (vehicle === "sr71") { if (!p.engaged) host.engage(p); host.turn(p, "autopilot", autopilot().on ? -1 : 1); }
    else if (p.engaged) host.release(p); else host.engage(p);
    stale = true; changed();
  }
  function restart(tick) {
    airspace.clear(); heard = airspace.end; live = true;
    host.restart(tick);
    if (vehicle === "sr71" && own()) host.engage(own());   // the airplane flies with its SAS on
    stale = true;
  }
  /** From a link: the shipped autopilot on, holding these. */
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
    for (const [name, v] of host.levers) lever(name, v);
    if (airspace.end !== heard) {
      const lines = airspace.transcript().slice(heard - airspace.end).filter((m) => m.name !== "You");
      heard = airspace.end; stale = true;
      if (lines.length) message(lines.map((m) => `${m.name}: ${m.text}`).join("\n"));
    }
    return flown;
  }

  // ---- The menu's part --------------------------------------------------------------------------------------------
  const make = (tag, text = "", props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);
  const button = (text, act, label = text) => { const b = make("button", text); b.setAttribute("aria-label", label); b.addEventListener("click", (e) => { e.preventDefault(); act(); }); return b; };
  const row = (...of) => { const r = make("div", "", { className: "row" }); r.append(...of); return r; };
  const cards = make("div", "", { className: "programs" }), problem = make("p"), tries = row(), radio = make("div"), log = make("p", "", { className: "radio" });
  problem.setAttribute("role", "alert"); log.setAttribute("aria-live", "polite");
  const tell = (r) => { problem.textContent = r.ok ? "" : r.error; stale = true; };
  const file = make("input", "", { type: "file", accept: ".wasm,application/wasm", multiple: true, hidden: true });
  file.addEventListener("change", async () => { for (const f of file.files) tell(await load(await f.arrayBuffer(), f.name.replace(/\.wasm$/, ""))); file.value = ""; });
  for (const [name, [title, url]] of Object.entries(EXAMPLES)) if (vehicle === "c172") tries.append(button(title, async () => { try { tell(await load(await bytes(url), name)); } catch (err) { tell({ ok: false, error: `Could not fetch ${title}: ${err.message}` }); } }, `Load the example: ${title}`));
  const line = make("input", "", { type: "text", maxLength: LIMITS.text, placeholder: "Say something on the radio", autocomplete: "off" });
  line.setAttribute("aria-label", "Say something on the radio");
  const speak = () => { if (line.value.trim()) airspace.say({ name: "You" }, line.value); line.value = ""; stale = true; };
  line.addEventListener("keydown", (e) => { e.stopPropagation?.(); if (e.key === "Enter") speak(); });
  const field = make("div", "", { className: "field" }); field.append(line);
  radio.append(log, row(field, button("Say", speak)));
  const guide = make("a", "How to write one", { href: "https://github.com/ivarvong/gradsim/blob/main/docs/programs.md", target: "_blank", rel: "noopener" });
  box.replaceChildren(cards, problem, row(button("Load a program", () => file.click(), "Load a program: a WebAssembly file")), file, tries, radio, guide);

  const shows = new Map();   // program name -> its canvas over the view
  const hidden = new Set();
  function card(p) {
    const c = make("div", "", { className: "program" }), title = row(make("strong", p.name));
    if (p.running && (p.program.holds.length || p.program.sets.length)) title.append(button(p.engaged ? "Let go" : "Engage", () => { tell(p.engaged ? (host.release(p), { ok: true }) : host.engage(p)); changed(); }, `${p.engaged ? "Disengage" : "Engage"} ${p.name}`));
    if (p.picture) title.append(button(hidden.has(p.name) ? "Show" : "Hide", () => { if (!hidden.delete(p.name)) hidden.add(p.name); stale = true; changed(); }, `Show or hide what ${p.name} draws`));
    title.append(button("Remove", () => { host.remove(p); stale = true; changed(); }, `Remove ${p.name}`));
    c.append(title, make("p", permissions(p.program) + (p.why ? `. Stopped: ${p.why}.` : p.note ? `. ${p.note}` : "")));
    for (const [name, k] of p.running ? p.knobs : []) {
      const turn = (by) => () => { host.turn(p, name, by); stale = true; changed(); }, isSwitch = k.least === 0 && k.most === 1 && k.by === 1, on = k.value + k.clicks > 0.5;
      if (isSwitch) c.append(row(make("span", name, { className: "lab" }), button(on ? "On" : "Off", turn(on ? -1 : 1), `${name} on or off`)));
      else c.append(row(make("span", name, { className: "lab" }), button("\u2212", turn(-1), `${name} down`), make("span", String(+(k.value + k.clicks * k.by).toFixed(2)), { className: "val" }), button("+", turn(1), `${name} up`)));
    }
    return c;
  }
  let drawnAt = -1;
  /** The menu's part (while it is open) and the pictures: call it once a frame; it does nothing when nothing changed. */
  function show(menuOpen, now) {
    for (const p of host.programs) {
      const seen = shows.get(p.name), visible = p.picture && !hidden.has(p.name);
      if (!visible) { if (seen) { seen.canvas.remove(); shows.delete(p.name); } continue; }
      const s = seen ?? { canvas: make("canvas", "", { className: "picture" }), of: null };
      if (!seen) { s.canvas.setAttribute("aria-label", `Drawn by ${p.name}`); glass.append(s.canvas); shows.set(p.name, s); stale = true; }
      if (s.of === p.picture) continue;
      const w = s.canvas.clientWidth || 220, k = Math.min(3, globalThis.devicePixelRatio || 1), W = Math.round(w * k), H = Math.round(W * p.picture.height / p.picture.width);
      if (s.canvas.width !== W || s.canvas.height !== H) { s.canvas.width = W; s.canvas.height = H; s.canvas.style.aspectRatio = `${p.picture.width} / ${p.picture.height}`; }
      paint(s.canvas.getContext("2d"), p.picture, W, H); s.of = p.picture;
    }
    for (const [name, s] of shows) if (!host.programs.some((p) => p.name === name)) { s.canvas.remove(); shows.delete(name); }
    if (!menuOpen || (!stale && now - drawnAt < 1000)) return;
    stale = false; drawnAt = now;
    // A button under a finger stays: only what is not being used is made again.
    if (!cards.contains?.(document.activeElement) || !cards.matches?.(":active")) cards.replaceChildren(...host.programs.map(card));
    const lines = airspace.transcript().slice(-6);
    log.textContent = lines.map((m) => `${m.name}: ${m.text}`).join("\n");
  }

  return { host, airspace, load, remove: (p) => host.remove(p), autopilot, flies, toggle, restart, restore, fly, show, aboard: () => own() !== null, own, get ms() { return host.ms; } };
}
