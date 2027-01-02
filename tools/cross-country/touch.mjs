// A leg flown on the page with nothing but fingers, at a phone's size: the airport chosen in its list, the lever, the stick, the flaps
// and the brake on the glass, the autopilot and faster time from the Systems sheet, the landing by hand, the engine cut, the tanks
// filled, the engine started and the airplane off again. What the pilot sees is the core's state (pilot.mjs); what it does is pointer
// events alone. Nothing is drawn. It can show that something can't be done by touch; that it is flown on a phone it can't show.
//   node tools/cross-country/touch.mjs [leg of route.json, where the whole route's ground is made]
import { readFileSync } from "node:fs";
import * as page from "../../test/support/page.mjs";
import { COUNTRY } from "../../web/files.js";
import { createPilot } from "./pilot.mjs";

/** The airports a leg goes by: the railway's way round Elk Mountain, the Humboldt, Donner Pass. */
const BY = { "SNY-RKS": ["LAR", "80V", "RWL"], "ENV-RNO": ["EKO", "BAM", "LOL"], "RNO-HAF": ["TRK", "AUN", "LVK"] };
const KT = 0.514444, FT = 0.3048, D = Math.PI / 180, clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const { $, frames } = page, AT = [150, 640], STICK = 1, LEVER = 5;
const finger = (id, x, y) => ({ pointerId: id, pointerType: "touch", button: 0, clientX: x, clientY: y });

/** Flies `leg` (route.json's form) and answers what happened: { chosen, liftoff, autopilot, fastest, touchdown, card, parked, cut, filled, running, again, ... }. */
export async function flyByTouch(leg, { to = leg.to, say = () => {}, address = "?mode=flight" } = {}) {
  const sim = await page.boot(address, { width: 400, height: 800, coarse: true }), { core } = sim, done = { start: [core.get("lat") / D, core.get("lon") / D] };
  const get = (n) => core.get(n), flown = () => sim.controls().flown;
  const tap = (id) => { $(id).fire("pointerdown", finger(9, 0, 0)); $(id).fire("pointerup", finger(9, 0, 0)); $(id).fire("click"); };
  const choose = (id, v) => $(id).querySelectorAll("button").find((b) => b.dataset.v === v).fire("click");
  // ---- where to
  // Over high country the way goes from airport to airport, as its pilot would fly it; each is chosen on the strip that shows the way.
  const list = [...(BY[leg.from + "-" + leg.to] ?? []), to], at = JSON.parse(readFileSync(new URL("../../web/" + COUNTRY.base + COUNTRY.airports, import.meta.url), "utf8"));
  const next = async (id) => {
    $("going").fire("pointerdown", finger(9, 0, 0)); await page.idle(50); $("airportSearch").value = id; $("airportSearch").fire("input"); await page.idle(50);
    $("airportList").children[0].fire("click"); say("next " + sim.going()?.id);
  };
  let to1 = list.shift();
  tap("toBtn"); await page.idle(50); $("airportSearch").value = to1; $("airportSearch").fire("input"); await page.idle(50);
  $("airportList").children[0].fire("click"); done.chosen = $("toBtn").textContent; say("going to " + done.chosen);
  $("fly").fire("click"); frames(2);
  // ---- the lever: taken where it is, and moved until the power is what was wanted
  let held = null;      // { y }: where on the glass
  const power = (want) => {
    const r = sim.layout().lever;
    if (!held) { held = { y: r.y + r.h / 2 }; const e = finger(LEVER, r.x + r.w / 2, held.y); page.windowEvent("pointerdown", e); $("c").fire("pointerdown", e); }
    held.y = clamp(held.y - clamp((want - flown().throttle) * 120, -40, 40), 2, 798); $("c").fire("pointermove", finger(LEVER, r.x + r.w / 2, held.y));
  };
  const letGo = () => { if (held) $("c").fire("pointerup", finger(LEVER, 380, held.y)); held = null; };
  // ---- the stick: a thumb that holds an attitude. Its whole circle is less of the elevator the faster the airplane goes, so the gains stay.
  const fast = () => get("indicated_airspeed") > 95 * KT;      // (the trim is then worth more than the whole circle: seldom and a little)
  let thumb = null, was = null, load = 0;
  const stick = (pitch, bank, k = 7) => {
    if (!thumb) { $("c").fire("pointerdown", finger(STICK, ...AT)); was = null; load = 0; }
    const p = get("pitch"), r = get("roll"), q = was ? (p - was[0]) * 60 : 0, w = was ? (r - was[1]) * 60 : 0, out = (v) => clamp(v + 0.06 * Math.sign(v), -1, 1); was = [p, r];
    thumb = [70 * out(3 * (bank - r) - 0.9 * w), 70 * out(k * (pitch - p) - 2.2 * q)]; load += (thumb[1] / 70 - load) / (fast() ? 90 : 40);
    $("c").fire("pointermove", finger(STICK, AT[0] + thumb[0], AT[1] + thumb[1]));
  };
  const lift = () => { if (thumb) $("c").fire("pointerup", finger(STICK, ...AT)); thumb = null; };
  // ---- the trim rocker, held while the thumb is holding something
  let rocker = null;
  const trim = (on = true) => {
    const b = !on || Math.abs(load) < (fast() ? rocker ? 0.15 : 0.3 : rocker ? 0.08 : 0.2) ? null : load > 0 ? "trimUp" : "trimDn"; if (b === rocker) return;
    if (rocker) $(rocker).fire("pointerup", finger(6, 0, 0)); rocker = b; if (b) $(b).fire("pointerdown", finger(6, 0, 0));
  };
  const pilot = createPilot(core, leg); let wire = null, hands = true, braking = false, phase = "", taken = false, down = false, told = "", climbed = -1e9, trace = "", lean = "1";
  /** The Systems sheet's mixture: full rich, or its one step of lean. */
  const mixture = () => { const v = wire.mixture < 0.92 ? "0.85" : "1"; if (v !== lean) choose("sMix", lean = v); };
  // Down at 500 ft a minute to the three degree line eight miles out.
  const bottom = () => 9 + Math.max(0, (get("altitude_msl") / FT - leg.arrival.elevation_ft - 2500) / 500 * get("ground_speed") / KT / 60);
  const nm = () => Math.hypot(leg.arrival.lat - get("lat") / D, (leg.arrival.lon - get("lon") / D) * Math.cos(get("lat"))) * 60;
  for (let i = 0; i < 400000 && !pilot.done && get("status") === 0; i++) {
    if (i % 6 === 0 && hands) { const w = pilot.fly(core.snapshot()), S = core.schema.control_scale; wire = { ...pilot.want, throttle: w[4] / S, brake: w[5] / S, flaps: w[7], mixture: w[8] / S }; if (phase !== pilot.phase) { phase = pilot.phase; say(`${phase}: ${Math.round(get("altitude_msl") / FT)} ft, ${Math.round(get("indicated_airspeed") / KT)} kt, ${nm().toFixed(1)} NM to go`); if (phase === "climb") done.liftoff = get("indicated_airspeed") / KT; } }
    // The long part is the autopilot's, at eight times the clock.
    if (hands && !taken && (phase === "cruise" || !BY[leg.from + "-" + leg.to] && phase === "climb" && get("agl") > 1200 * FT && flown().throttle > 0.99) && nm() > 14) {
      lift(); letGo(); trim(false); hands = false; taken = true; tap("sysBtn"); choose("sSteer", "course"); frames(60);
      for (let k = 0; k < 40 && sim.cruise().altitude < leg.cruise_ft; k++) tap("apAltitudeUp");
      choose("sRate", "8"); say(`the autopilot has it, to ${sim.cruise().altitude} ft, ${sim.rate()} times as fast`);
    }
    if (!hands && list.length) {
      const a = at.find((q) => q.id === to1).runways[0].ends[0];
      if (Math.hypot(a.lat - get("lat") / D, (a.lon - get("lon") / D) * Math.cos(get("lat"))) * 60 < 10.5) { await next(to1 = list.shift()); tap("sysBtn"); choose("sSteer", "course"); choose("sRate", "8"); }
    }
    if (!hands) {
      if (!list.length && !down && nm() < bottom()) { down = true; for (let k = 0; k < 40 && sim.cruise().altitude > leg.arrival.elevation_ft + 2400; k++) tap("apAltitudeDown"); choose("sRate", "1"); say(`down to ${sim.cruise().altitude} ft`); }
      if (i % 30 === 0) { done.lowest = Math.min(done.lowest ?? Infinity, Math.round(get("agl") / FT)); if (sim.rate() < 8 && !down) choose("sRate", "8"); mixture(); } done.autopilot = Math.max(done.autopilot ?? 0, get("autopilot_engaged")); done.fastest = Math.max(done.fastest ?? 1, sim.rate()); if (nm() < 9) { choose("sRate", "1"); choose("sSteer", "off"); tap("sysClose"); hands = true; pilot.take(core.snapshot(), "descent", flown()); say("my airplane again"); } }
    if (hands) {
      if (phase === "roll" || phase === "rollout") stick(get("pitch") + (phase === "roll" && get("indicated_airspeed") > 60 * KT ? 0.05 : 0), 0);
      // In thin air it leaves the runway before it can climb: the nose is held, and the speed comes.
      else if (phase === "climb" && get("agl") < 40) stick(Math.max(wire.pitch, 4 * D), 0); else stick(wire.sink === null ? wire.pitch : get("pitch") + clamp(1.2 * (wire.sink - get("vertical_speed")) / get("ground_speed"), -0.1, 0.1), wire.bank, phase === "flare" ? 12 : 7); if (Math.abs(wire.throttle - flown().throttle) > 0.01) power(wire.throttle); else letGo();
      trim(phase !== "flare"); if (i % 60 === 0) mixture(); if (i % 30 === 0 && wire.flaps * 10 !== flown().flaps) document.querySelectorAll("#flaps button")[wire.flaps].fire("pointerdown", finger(8, 0, 0));
      if (wire.brake > 0 && !braking) { braking = true; $("brake").fire("pointerdown", finger(7, 0, 0)); }
    }
    frames(1); if (i % 30 === 0) await page.idle(0);
    for (const a of sim.annunciationsShown()) if (/^GROUND AHEAD/.test(a.text) && a.text !== told) say(`${told = a.text} (${sim.rate()}x)`);
    // Told of ground ahead it climbs, as a pilot would: two stops of the altitude knob, and again in two minutes if it is still said.
    if (!hands && get("tick") > climbed + 120 * 120 && sim.annunciations().some((k) => k.startsWith("high:"))) { climbed = get("tick"); tap("apAltitudeUp"); tap("apAltitudeUp"); say(`climbing to ${sim.cruise().altitude} ft`); }
    if (process.env.TRACE && phase !== trace && hands && wire) { const f = flown(); if (i % 60 === 0) say(JSON.stringify({ phase, nm: +nm().toFixed(1), ft: Math.round(get("altitude_msl") / FT), kt: Math.round(get("indicated_airspeed") / KT), fpm: Math.round(get("vertical_speed") / FT * 60), pitch: +(get("pitch") / D).toFixed(1), want: wire, flown: f, thumb, rocker })); }
    done.card ??= phase === "flare" || phase === "rollout" ? sim.feel().card : undefined;
  }
  done.touchdown = pilot.touch ?? null; done.status = core.statusLabel(get("status")); lift(); letGo(); frames(150);
  $("brake").fire("pointerup", finger(7, 0, 0)); frames(5); done.parked = $("brake").textContent; say("stopped, the brake says " + done.parked);
  // ---- the ramp: engine cut, tanks filled, started again with the key, and off
  const wait = async (ok, seconds) => { for (let i = 0; i < seconds * 60 && !ok(); i++) { frames(1); if (i % 30 === 0) await page.idle(0); } return ok(); };
  const fuel = () => +(get("fuel_left") + get("fuel_right")).toFixed(1);
  tap("sysBtn"); choose("sMix", "0"); done.cut = await wait(() => get("engine_rpm") < 1, 30); done.used = fuel(); tap("fillTanks"); frames(5); done.filled = fuel();
  choose("sMix", "1"); choose("sMags", "both"); $("sStart").fire("pointerdown", finger(3, 0, 0)); done.running = await wait(() => get("engine_rpm") > 500, 15); $("sStart").fire("pointerup", finger(3, 0, 0)); frames(120); done.idles = Math.round(get("engine_rpm"));
  tap("sysClose"); $("brake").fire("pointerdown", finger(7, 0, 0)); $("brake").fire("pointerup", finger(7, 0, 0)); frames(5); done.released = $("brake").textContent;
  // The trim for take-off, as the checklist has it.
  const t = flown().trim < 0 ? "trimUp" : "trimDn"; $(t).fire("pointerdown", finger(6, 0, 0)); await wait(() => Math.abs(flown().trim) < 0.03, 10); $(t).fire("pointerup", finger(6, 0, 0));
  const away = () => get("contacts") === 0 && get("agl") > 15; document.querySelectorAll("#flaps button")[0].fire("pointerdown", finger(8, 0, 0));
  for (let i = 0; i < 90 * 60 && !away() && get("status") === 0; i++) {
    const kt = get("indicated_airspeed") / KT; power(1); stick(kt > 55 ? 8 * D : get("pitch"), 0); frames(1); if (i % 30 === 0) await page.idle(0);
  }
  done.again = away(); lift(); letGo(); done.ends = core.statusLabel(get("status")); say(`filled ${done.used} to ${done.filled} kg, off again: ${done.again}`);
  return { done, sim };
}
if (import.meta.url === "file://" + process.argv[1]) {
  const n = process.argv[2], leg = JSON.parse(readFileSync(new URL(n ? "./route.json" : "./hpn-dxr.json", import.meta.url), "utf8"))[n ?? 0], t0 = process.hrtime.bigint();
  const { done } = await flyByTouch(leg, { say: console.log, address: n > 0 ? "?mode=flight&airport=K" + leg.from : undefined }); console.log(JSON.stringify(done, null, 1), Number(process.hrtime.bigint() - t0) / 1e9 + " s"); process.exit(done.touchdown && done.again ? 0 : 1);
}
