// The SR-71A in the page (index.html?vehicle=sr71): its starts, its controls from the page's input, its SAS and
// autopilot (tape/sr71.tape, compiled by tape/build.sh to ext/sr71.wasm and run by Tape's own host), and its
// indications (instruments.js readSr71) drawn as text over the scene. The C172 page is unchanged without the
// parameter. What is flown is recorded as wire integers, so a flight replays without the extension.
import { instantiate, listed } from "./vendor/tape-host.js";
import { readSr71, FT, LB } from "./instruments.js";
import { quantise } from "./sim-host.js";

const NO_DATABASE = { exec: () => ({ toArray: () => [] }) };
const inline = (f) => f();
const enc = new TextEncoder(), dec = new TextDecoder();
// The law's filters assume a call every 1/30 s: it is asked every 4 ticks of the 120 Hz core, by simulated time,
// whatever the frame rate.
const CALL_TICKS = 4;
// Mach 3.0 at 75 000 ft: the 1976 atmosphere gives 219.4 K there, a speed of sound of 296.9 m/s.
const CRUISE = { altitude: 75000 * FT, speed: 3.0 * 296.9, power: 0.71 };
// Fuel for the starts, pounds, spread over the tanks in proportion to their capacity. From the runway: 45 000 lb
// (about 106 000 lb gross, a light take-off before tanking; the manual's full load is 80 280 lb). Cruising: 40 000 lb.
const FUEL_LB = { runway: 45000, final: 40000, cruise: 40000 };
const ZERO = { q_in: 0, q_washed: 0, q_lagged: 0, pitch_integral: 0, pitch_ref: 0, holding: false };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const turn = (from, to) => { const d = (to - from) % (2 * Math.PI); return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d; };

export const KEYS = "SR-71: W/S power (past 70 %: afterburner) · G gear · K chute (again: jettison) · H SAS · U unstart test (left inlet) · N inlet restart · Q autopilot (heading, and Mach hold when supersonic)";

/**
 * Set the core up for the SR-71A and return the page's hooks. `places` is the page's { runway, final }: the runway
 * start stays parked on it; "final" (and "cruise") become cruise at Mach 3.0 and 75 000 ft along the runway heading.
 * `bytes(url)` fetches; `ground(lat, lon)` is the terrain height above the ellipsoid.
 */
export async function createSr71Page(core, { bytes, end, ground, places }) {
  core.setVehicle("sr71");
  // The world tile is small: outside it the ground is level at the runway's height (the chain: tile, else level).
  core.setTerrainOutside(ground(end.lat, end.lon));
  const caps = core.schema.sr71_tank_capacity_kg, total = caps.reduce((a, b) => a + b, 0);
  const load = (lb) => caps.map((c) => c * lb * LB / total);
  // "final" (the F key) and "cruise" (for checks: sim.start("cruise")) are the same start.
  places.final = places.cruise = { lat: end.lat, lon: end.lon, heading: end.true_heading,
    spawn: { kind: "airborne", height: CRUISE.altitude - ground(end.lat, end.lon), speed: CRUISE.speed } };
  let program = null;
  try {
    const module = new WebAssembly.Module(await bytes("ext/sr71.wasm"));
    const app = instantiate(module, { sql: NO_DATABASE, name: "sr71" });
    const method = listed(module, "methods").find((m) => m.name === "fly");
    if (method) program = { app, method };
  } catch (err) { console.warn("no SR-71 SAS program: " + err); }

  const st = { gear: 0, chute: 0, sas: 1, restart: 0, unstartUntil: -1, memory: ZERO, answer: null, asked: false, lastCall: -Infinity,
    target: { heading: 0, mach: 3, pitch: 0, mode: "off" }, calls: 0, why: null };

  /** Ask the law, from the snapshot, as tape/sr71-flight.ts does; the answer arrives as a microtask. */
  const shown = {};   // what visual() last drew (the gear's eased position)
  function ask(s, analog, apOn) {
    st.asked = true; st.lastCall = s.tick;
    const message = {
      p: s.roll_rate, q: s.pitch_rate, r: s.yaw_rate, ay: s.specific_force_y, roll: s.roll, pitch: s.pitch, heading: s.heading,
      tas: s.true_airspeed, mach: s.mach, keas: s.equivalent_airspeed,
      stick_pitch: apOn ? 0 : analog[0], stick_roll: apOn ? 0 : analog[1], pedal: analog[2],
      sas: st.sas === 1, mode: apOn ? st.target.mode : "off", heading_hold: apOn,
      target_heading: st.target.heading, target_pitch: st.target.pitch, target_mach: st.target.mach, memory: st.memory,
    };
    st.pending = program.app.serve({ method: program.method.name, fingerprint: program.method.fingerprint }, enc.encode(JSON.stringify(message)), { transaction: inline })
      .then((served) => {
        st.asked = false; st.calls++;
        if (served.status === "ok") { const a = JSON.parse(dec.decode(served.body)); st.answer = a; st.memory = a.memory; st.why = null; }
        else { st.answer = null; st.memory = ZERO; st.why = "The SAS let go: banked past 69 degrees."; }
      })
      // A call that fails is a call with no answer: the pilot's own controls are flown, and the law is asked again.
      .catch((err) => { st.asked = false; st.answer = null; st.memory = ZERO; console.warn("SR-71 SAS: " + err); });
  }

  return {
    keys: KEYS,
    /**
     * The briefing's lines for the device in hand (fly.js deviceOf). The nose comes up at 180 kt, as in the airplane (its pilots
     * lifted off at 210: T.O. SR-71A-1 fig 2-6). Here, 6 000 lb heavier than that and a little late, the wheels leave at 235.
     */
    brief: (device, assist) => (device === "touch" ? [
      `Runway ${end.id}. Drag anywhere to fly: down pulls. The throttle is on the right edge: push it to the top. Past 70 % is afterburner.`,
      "At 180 kt pull down and hold; when the wheels leave, near 235 kt, ease off and climb. Tap Gear before 300 kt.",
      `${assist ? "The rudder holds the centreline for you. " : ""}Gear, SAS and the drag chute are at the bottom. Put me on final, in the menu, starts at Mach 3 and 75 000 ft. The flight waits until you tap Fly.`,
    ] : [
      `Runway ${end.id}. Hold W for full power; past 70 % is afterburner. ${device === "gamepad" ? "The stick flies (back is pull)." : "Arrows: stick (down is pull)."}`,
      "At 180 kt pull and hold; when the wheels leave, near 235 kt, ease off and climb. G: gear up, before 300 kt.",
      "F: start cruising at Mach 3, 75 000 ft. Q: autopilot. U: inlet unstart test. H: SAS.",
      `? or F1 lists every key. ${assist ? "The rudder holds the centreline for you on the ground (\\ turns that off)." : "The rudder is yours: A and D."}`,
    ]),
    /** A new flight: switches to their starting positions, and the levers for the start. */
    reset(input, airborne) {
      shown.gear = undefined;   // drawn where this flight has it, not on its way from the last one's
      Object.assign(st, { gear: airborne ? 0 : 1, chute: 0, sas: 1, restart: 0, unstartUntil: -1, memory: ZERO, answer: null, asked: false, lastCall: -Infinity });
      input.throttle = airborne ? CRUISE.power : 0;
      // The core trims an airborne start (pitch and trim for level flight): start the trim wheel where it put it.
      input.trim = airborne ? core.get("trim") : 0;
    },
    /** Before each init: the fuel for the start. */
    start(kind) {
      // "view" is a lat/lon link (the eclipse from above). It is the same cruise as "final".
      const cruise = kind === "final" || kind === "cruise" || kind === "view";
      core.setSr71Start({ fuel: load(FUEL_LB[kind] ?? (cruise ? FUEL_LB.cruise : FUEL_LB.runway)), power: cruise ? CRUISE.power : 0 });
    },
    /** A key the SR-71 takes (true), or one for the page (false). */
    key(code, repeat) {
      if (repeat && /^Key[GKHUN]$/.test(code)) return true;
      if (code === "KeyG") st.gear = 1 - st.gear;
      else if (code === "KeyK") st.chute = st.chute === 0 ? 1 : 2;
      else if (code === "KeyH") st.sas = 1 - st.sas;
      else if (code === "KeyU") st.unstartUntil = core.get("tick") + 30;
      else if (code === "KeyN") st.restart = 1 - st.restart;
      else return false;
      return true;
    },
    /** The autopilot engages on what the aircraft is doing: heading, and Mach (supersonic) or pitch attitude. */
    engage() {
      if (!program) return "No SR-71 autopilot program (ext/sr71.wasm).";
      if (core.get("contacts") > 0) return "The autopilot engages once you are airborne.";
      const s = core.snapshot();
      st.target = { heading: s.heading, mach: s.mach, pitch: clamp(s.pitch, -0.05, 0.2), mode: s.mach > 1.2 ? "mach_hold" : "attitude" };
      return null;
    },
    /**
     * The wire controls for this step from the page's analogue input [pitch, roll, yaw, trim, throttle, brake]: the law's
     * surfaces when it has answered, the pilot's otherwise. With the autopilot on (`ap.on`, the page's switch) the stick
     * moves its targets, which are mirrored into `ap.heading` and `ap.pitch` (the attitude it holds) for the page's HUD.
     * `off(why)` is called when the autopilot must let go.
     */
    flown(analog, ap, dt, off) {
      const s = core.snapshot();
      let apOn = ap.on;
      if (apOn && s.contacts > 0) { off("Autopilot off: on the ground."); apOn = false; }
      if (apOn) {
        st.target.heading = (st.target.heading + analog[1] * dt * 0.1 + 2 * Math.PI) % (2 * Math.PI);
        if (st.target.mode === "mach_hold") st.target.mach = clamp(st.target.mach + analog[0] * dt * 0.05, 1.3, 3.2);
        else st.target.pitch = clamp(st.target.pitch + analog[0] * dt * 0.05, -0.1, 0.25);
      }
      if (program && !st.asked && s.tick - st.lastCall >= CALL_TICKS) ask(s, analog, apOn);
      if (st.why) { off(st.why); st.why = null; }
      if (apOn) { ap.heading = st.target.heading; ap.pitch = st.target.mode === "attitude" ? st.target.pitch : st.memory.pitch_ref; }
      const unstart = s.tick < st.unstartUntil ? 1 : 0;
      const controls = quantise(core, [analog[0], analog[1], analog[2], analog[3], analog[4], analog[4], analog[5], st.gear, st.chute, unstart, st.restart, st.sas]);
      if (st.answer) { controls[0] = st.answer.pitch; controls[1] = st.answer.roll; controls[2] = st.answer.yaw; }
      return controls;
    },
    /**
     * While the law has been asked at this tick and has not answered: a promise that settles when it has; otherwise
     * null. The page holds the tick the law was asked for until then (flight-page.js flyRun), so its answer is flown
     * for the four ticks it was computed for, at any frame rate. (An older call still out is not waited for.)
     */
    answering: () => (st.asked && st.lastCall === core.get("tick") ? st.pending : null),
    /** For a state link (state-url.js): the SAS law's filter memory. The switches ride in the core's held controls. */
    saved() {
      const m = st.memory, out = [m.q_in, m.q_washed, m.q_lagged, m.pitch_integral, m.pitch_ref, m.holding ? 1 : 0];
      return out.every(Number.isFinite) ? out : [];
    },
    /** A flight restored from a state link: the switches as the held controls had them, and the law's memory. */
    restore(sw, memory) {
      shown.gear = undefined;
      Object.assign(st, { gear: sw.gear, chute: sw.chute, sas: sw.sas, restart: sw.restart, unstartUntil: -1, answer: null, asked: false, lastCall: -Infinity });
      st.memory = memory.length === 6 ? { q_in: memory[0], q_washed: memory[1], q_lagged: memory[2], pitch_integral: memory[3], pitch_ref: memory[4], holding: memory[5] === 1 } : ZERO;
    },
    /** For checks: what the SAS is doing. */
    state: () => ({ loaded: program !== null, calls: st.calls, target: { ...st.target }, sas: st.sas, gear: st.gear, answer: st.answer }),
    /**
     * What the drawn aircraft and its 3D panel read (web/aircraft/sr71.js SR71_FIELDS), from the core's own indications,
     * in that module's units: knots, degrees Celsius, pounds, per cent of chord, inches, 0..1 positions. The gear's drawn
     * position eases over 6 s while the core reports it moving (CHOSEN: the core has the state, not the travel).
     */
    visual(s) {
      const r = readSr71(s, core.schema), [l, rt] = r.engines;
      const target = r.gear === "down" ? 1 : r.gear === "up" ? 0 : (r.gear.includes("up") ? 0 : 1);
      const dt = Math.max(0, (s.tick - (shown.tick ?? s.tick)) / core.schema.tick_hz);
      shown.tick = s.tick;
      shown.gear = shown.gear === undefined || dt > 2 ? target : shown.gear + Math.max(-dt / 6, Math.min(dt / 6, target - shown.gear));
      const out = { mach: r.tdi.mach, keas: r.tdi.keas, cit: Math.max(l.cit, rt.cit), fuel: r.fuel.total, cg: r.cg,
        gear: shown.gear, chute: r.chute === "deployed" ? 1 : 0, throttle: Math.max(l.power, rt.power) };
      for (const [e, side] of [[l, "left"], [rt, "right"]]) {
        out["afterburner_" + side] = e.afterburner ? 1 : 0;
        out["spike_" + side] = e.spike;
        out["forward_bypass_" + side] = e.bypass;
        out["unstart_" + side] = e.inlet === "started" ? 0 : 1;
        out["fuel_flow_" + side] = r.fuel.flow / 2;
      }
      return out;
    },
    /** The indications as text, top left; `mark(x, y, w, h)` records what was drawn so the page clears it next frame. */
    draw(ctx, s, mark, apOn, x = 14, y = 160) {
      const r = readSr71(s, core.schema);
      const e = r.engines;
      // Short lines: the readout must fit a phone held upright (about 46 characters at this size).
      const lines = [
        `M ${r.tdi.mach.toFixed(2)}  ${r.tdi.keas.toFixed(0)} KEAS  ${(r.tdi.altitude / 1000).toFixed(1)}k ft  ${r.g.toFixed(2)} g`,
        `PWR ${(e[0].power * 100).toFixed(0)}/${(e[1].power * 100).toFixed(0)}${e[0].afterburner || e[1].afterburner ? " A/B" : ""}  CIT ${e[0].cit.toFixed(0)}/${e[1].cit.toFixed(0)} C  ${r.kias.toFixed(0)} KIAS`,
        `CIP ${e[0].cip.toFixed(1)}/${e[1].cip.toFixed(1)} psi  spike ${e[0].spike.toFixed(1)}/${e[1].spike.toFixed(1)} in`,
        `inlets ${e[0].inlet}/${e[1].inlet}  SAS ${st.sas ? "on" : "off"}`,
        `fuel ${(r.fuel.total / 1000).toFixed(1)}k lb  ${(r.fuel.flow / 1000).toFixed(1)}k lb/h`,
        `c.g. ${r.cg.toFixed(1)}% (${r.cgTarget.toFixed(1)})  gear ${r.gear}  chute ${r.chute}`,
        ...(apOn ? [`AP: heading ${String(Math.round(st.target.heading * 180 / Math.PI) % 360).padStart(3, "0")}, ` +
          (st.target.mode === "mach_hold" ? `Mach hold ${st.target.mach.toFixed(2)}` : `pitch ${(st.target.pitch * 180 / Math.PI).toFixed(1)} deg`)] : []),
        ...r.warnings.map((w) => "LIMIT: " + w),
      ];
      ctx.font = "600 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.textBaseline = "top";
      lines.forEach((text, i) => {
        const w = ctx.measureText(text).width, ly = y + i * 18;
        ctx.fillStyle = "rgba(0,0,0,.5)"; ctx.fillRect(x - 6, ly - 3, w + 12, 18);
        ctx.fillStyle = text.startsWith("LIMIT") ? "#ffb347" : text.startsWith("AP") ? "#ffc65a" : "#eef4f7"; ctx.fillText(text, x, ly);
        mark(x - 6, ly - 3, w + 12, 18);
      });
      return r;
    },
  };
}
