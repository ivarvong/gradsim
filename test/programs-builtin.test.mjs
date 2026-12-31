// The built-in autopilots are programs, and the same law as before to the bit: at every call of a flight, the Tape autopilot
// they replaced is asked the same question, and what the program flew is its answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlight } from "../programs/flight.mjs";
import { tape } from "./support/tape.mjs";

const at = (name) => new URL(`../web/programs/${name}.wasm`, import.meta.url), WIRE = (v, scale = 1000) => Math.round(v * scale);
const snapshot = (flight, names) => Object.fromEntries(names.map((n) => [n, flight.get(n)]));

test("the Cessna's autopilot flies the Tape autopilot's integers, for a whole flight with the pilot's hand on it", async () => {
  const steer = tape("autopilot", "steer"), flight = await createFlight({ start: "runway", scenario: "wind surface 250 15\nwind 3000 270 22\ngusts 25 7\nturbulence 3 wind" });
  const { program: ap, error } = await flight.load(at("autopilot"));
  assert.ok(ap, error);
  flight.hand("throttle", 1);
  // Hand-flown off the runway, as tape/autopilot-flight.ts does.
  flight.run(60, () => { flight.hand("pitch", flight.get("indicated_airspeed") > 28.3 ? 0.35 : 0); return flight.get("contacts") === 0; });
  flight.hand("pitch", 0);
  assert.ok(flight.engage(ap).ok);
  const asked = [];
  let calls = ap.calls;
  for (let t = 0; t < 120 * 110; t++) {
    if (t === 1200) flight.programs.turn(ap, "heading", -40);
    if (t === 4000) flight.programs.turn(ap, "pitch", 2);
    if (t === 6000) flight.programs.turn(ap, "heading", 95);
    flight.hand("roll", t > 9000 && t < 9600 ? 0.6 : 0); flight.hand("yaw", t > 9300 && t < 9400 ? 0.2 : 0);
    const seen = snapshot(flight, ["roll", "pitch", "heading"]);
    flight.run(1 / 120);
    if (ap.calls === calls) continue;
    calls = ap.calls;
    const said = ap.next ?? ap.published;
    asked.push({ ...seen, target_heading: said.get("heading_bug"), target_pitch: said.get("pitch_bug"), held: [...ap.held], pedals: flight.wire[2] });
  }
  assert.equal(flight.get("status"), 0);
  assert.ok(ap.engaged, "still flying it at the end");
  let differ = 0;
  for (const { held, pedals, ...message } of asked) {
    const answer = await steer(message);
    assert.ok(answer.ok);
    const { pitch, roll } = answer.value;
    if (held[0] !== pitch || held[1] !== roll || Math.abs(held[2] - (Math.round(roll * 0.4) + pedals)) > (pedals ? 1 : 0) || held[3] !== 0) differ++;
  }
  assert.ok(asked.length > 3200, `${asked.length} calls compared`);
  assert.equal(differ, 0, `${differ} of ${asked.length} differ`);
  assert.equal(await flight.replay(), "match");
});

for (const start of ["cruise", "runway"]) test(`the SR-71's SAS and autopilot fly the Tape program's integers, from ${start}`, async () => {
  const fly = tape("sr71", "fly"), flight = await createFlight({ vehicle: "sr71", start: start === "cruise" ? "air" : "runway" });
  const { program: sas, error } = await flight.load(at("sr71"));
  assert.ok(sas, error);
  assert.ok(flight.engage(sas).ok);
  const fields = ["roll_rate", "pitch_rate", "yaw_rate", "specific_force_y", "roll", "pitch", "heading", "true_airspeed", "mach", "equivalent_airspeed"], asked = [];
  let calls = sas.calls;
  if (start === "runway") { flight.hand("power_left", 1); flight.hand("power_right", 1); }
  for (let t = 0; t < 120 * 80; t++) {
    if (start === "cruise") {
      flight.hand("roll", t > 240 && t < 400 ? 0.2 : 0);
      if (t === 1200) flight.programs.turn(sas, "autopilot", 1);
      if (t === 2400) flight.programs.turn(sas, "heading", 30);
      flight.hand("pitch", t > 6000 && t < 6300 ? 0.5 : 0);
      if (t === 8000) flight.hand("sas", 0);
    } else flight.hand("pitch", flight.get("indicated_airspeed") > 93 && flight.get("pitch") < 0.17 ? 0.6 : 0);
    const seen = snapshot(flight, fields);
    flight.run(1 / 120);
    if (sas.calls === calls) continue;
    calls = sas.calls;
    const said = sas.next ?? sas.published, on = sas.knobs.get("autopilot").value > 0.5 && Number.isFinite(said.get("heading_bug"));
    asked.push({ seen, on, heading: said.get("heading_bug"), mach: sas.knobs.get("mach")?.value ?? 0, held: [...sas.held], stick: [...flight.wire] });
  }
  assert.equal(flight.get("status"), 0);
  assert.ok(sas.engaged && sas.running, sas.why ?? "engaged");
  // The Mach number held after the stick has moved it is what the program passes to its knob at the next call.
  asked.forEach((a, k) => { a.mach = asked[k + 1]?.mach || a.mach; });
  let memory = { q_in: 0, q_washed: 0, q_lagged: 0, pitch_integral: 0, pitch_ref: 0, holding: false }, differ = 0, flown = 0;
  for (const { seen: s, on, heading, mach, held, stick } of asked) {
    const answer = await fly({
      p: s.roll_rate, q: s.pitch_rate, r: s.yaw_rate, ay: s.specific_force_y, roll: s.roll, pitch: s.pitch, heading: s.heading, tas: s.true_airspeed, mach: s.mach, keas: s.equivalent_airspeed,
      stick_pitch: on ? 0 : stick[0] / 1000, stick_roll: on ? 0 : stick[1] / 1000, pedal: stick[2] / 1000, sas: stick[11] === 1,
      mode: on ? "mach_hold" : "off", heading_hold: on, target_heading: on ? heading : 0, target_pitch: 0, target_mach: mach, memory,
    });
    assert.ok(answer.ok);
    memory = answer.value.memory;
    if (on) flown++;
    if (held[0] !== answer.value.pitch || held[1] !== answer.value.roll || held[2] !== answer.value.yaw) differ++;
  }
  assert.ok(asked.length > 2300, `${asked.length} calls compared`);
  if (start === "cruise") assert.ok(flown > 1900, `${flown} of them on the autopilot`);
  assert.equal(differ, 0, `${differ} of ${asked.length} differ`);
  assert.equal(await flight.replay(), "match");
});
