// The keyboard's virtual yoke and the auto-rudder (web/pilot.js), by themselves and flying the real core from HPN 16.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, quantise } from "../web/sim-host.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { YOKE, ASSIST, authority, createYoke, stepYoke, createAssist, stepAssist, groundLine, ballOf } from "../web/pilot.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const KT = 0.514444, DEG = Math.PI / 180, DT = 1 / 60;
const hold = (y, keys, seconds, q = 0, qRef = 1) => { for (let t = 0; t < seconds; t += DT) stepYoke(y, keys, DT, q, qRef); return y; };

test("a tap is a small input, a held key reaches the stop, and letting go centres the yoke", () => {
  const tap = hold(createYoke(), { pitch: 1 }, 0.1);
  assert.ok(tap.pitch > 0.02 && tap.pitch < 0.06, `a tenth of a second of pull is ${tap.pitch.toFixed(3)} of the throw`);
  const half = hold(createYoke(), { pitch: 1 }, 0.5);
  assert.ok(half.pitch < 0.5, `half a second is ${half.pitch.toFixed(2)}, not the stop`);
  const full = hold(createYoke(), { pitch: 1, roll: -1, rudder: 1 }, 3);
  assert.deepEqual([full.pitch, full.roll, full.rudder], [1, -1, 1]);
  hold(full, {}, 2);
  assert.deepEqual([full.pitch, full.roll, full.rudder], [0, 0, 0], "two seconds after release it is centred exactly");
  // Reversing: the key against the deflection brings the stick back faster than a release would.
  const a = hold(hold(createYoke(), { roll: 1 }, 2), { roll: -1 }, 0.1), b = hold(hold(createYoke(), { roll: 1 }, 2), {}, 0.1);
  assert.ok(a.roll < b.roll);
});

test("the throw and the rate fall with dynamic pressure above rotation speed, never below the floor", () => {
  assert.equal(authority(0.5, 1, 0.2), 1);
  assert.equal(authority(2, 1, 0.2), 0.5);
  assert.equal(authority(100, 1, 0.2), 0.2);
  const slow = hold(createYoke(), { pitch: 1 }, 5, 1, 1), fast = hold(createYoke(), { pitch: 1 }, 5, 4, 1);
  assert.equal(slow.pitch, 1);
  assert.ok(Math.abs(fast.pitch - Math.max(YOKE.pitch.floor, 0.25)) < 1e-9, "at twice the speed a held key commands a quarter of the throw");
  const tapSlow = hold(createYoke(), { pitch: 1 }, 0.2, 1, 1), tapFast = hold(createYoke(), { pitch: 1 }, 0.2, 4, 1);
  assert.ok(Math.abs(tapFast.pitch / tapSlow.pitch - 0.25) < 1e-9);
});

test("the ground line is the centreline of the runway under the aircraft, in the direction it is going", () => {
  const rw = [{ a: [0, 0], b: [1000, 0], width: 30 }, { a: [500, -400], b: [500, 400], width: 30 }];
  const north = groundLine(rw, [100, 3], 0.1);
  assert.ok(Math.abs(north.heading) < 1e-12 && Math.abs(north.offset - 3) < 1e-12, "three metres right of the line, going north");
  const south = groundLine(rw, [100, 3], Math.PI - 0.1);
  assert.ok(Math.abs(Math.abs(south.heading) - Math.PI) < 1e-12 && Math.abs(south.offset + 3) < 1e-12, "the same place going south is three metres left");
  assert.equal(groundLine(rw, [100, 3], Math.PI / 2), null, "across the runway is not along it");
  assert.equal(groundLine(rw, [100, 80], 0), null, "on the apron there is no line");
  assert.equal(groundLine(rw, [500, 2], Math.PI / 2).runway, rw[1], "on the crossing runway, along it");
});

test("the assist stands aside for the pilot's feet and steps on the ball", () => {
  const a = createAssist();
  const air = { onGround: false, heading: 0, yawRate: 0, groundSpeed: 40, ball: 0.05 };
  assert.ok(stepAssist(a, air, null, 0, DT) > 0, "ball to the right: right rudder");
  assert.ok(stepAssist(createAssist(), { ...air, ball: -0.05 }, null, 0, DT) < 0);
  const b = createAssist();
  assert.equal(stepAssist(b, air, null, -0.5, DT), -0.5, "the pilot's rudder is flown as given");
  assert.equal(b.integral, 0, "and the assist learns nothing meanwhile");
  assert.equal(ballOf(-4.9, 9.8), 0.5, "specific force to the left puts the ball to the right");
  // On the ground with no runway under it, it holds the heading it was left with.
  const g = createAssist(), ground = { onGround: true, heading: 1, yawRate: 0, groundSpeed: 5, ball: 0 };
  assert.equal(stepAssist(g, ground, null, 0, DT), 0);
  assert.ok(stepAssist(g, { ...ground, heading: 0.95 }, null, 0, DT) > 0, "swung left: right rudder");
  assert.ok(ASSIST.takeover > 0 && ASSIST.takeover < 0.1);
});

// ---- On the core: full power from the numbers of HPN 16, hands off the rudder ----
const world = await loadWorld(at("../web/world/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, "HPN", "16");
const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));

/** Forty seconds from brake release: the largest distance from the centreline on the ground (m) and the largest ball in the air. */
function takeOff(assistOn) {
  core.init({ lat: end.lat, lon: end.lon, heading: end.true_heading });
  const h0 = end.true_heading * DEG, n0 = core.get("north"), e0 = core.get("east");
  const line = { a: [0, 0], b: [1500 * Math.cos(h0), 1500 * Math.sin(h0)], width: 45 };
  const yoke = createYoke(), assist = createAssist(), VR = 55 * KT, qRef = 0.5 * 1.225 * VR * VR, ticks = core.schema.tick_hz / 60;
  const out = { deviation: 0, ball: 0, airborne: false, rudderOnRoll: 0 };
  let throttle = 0;
  for (let i = 0; i < 40 * 60; i++) {
    const onGround = core.get("contacts") > 0, pitch = core.get("pitch"), roll = core.get("roll"), heading = core.get("heading");
    throttle = Math.min(1, throttle + DT * 0.6);
    // The pilot: keys only. Pull at 55 kt towards 8 degrees; wings level.
    const keys = { pitch: core.get("indicated_airspeed") > VR ? (pitch < 7.5 * DEG ? 1 : pitch > 9.5 * DEG ? -1 : 0) : 0, roll: onGround ? 0 : roll > 1 * DEG ? -1 : roll < -1 * DEG ? 1 : 0 };
    stepYoke(yoke, keys, DT, core.get("impact_pressure"), qRef);
    const north = core.get("north") - n0, east = core.get("east") - e0;
    const s = { onGround, heading, yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) };
    const rudder = assistOn ? stepAssist(assist, s, onGround ? groundLine([line], [north, east], heading) : null, yoke.rudder, DT) : yoke.rudder;
    core.step(ticks, quantise(core, [yoke.pitch, yoke.roll, rudder, 0, throttle, 0, 0, 0, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]));
    if (core.get("status") !== 0) break;
    if (onGround) { out.deviation = Math.max(out.deviation, Math.abs(east * Math.cos(h0) - north * Math.sin(h0))); out.rudderOnRoll = Math.max(out.rudderOnRoll, rudder); }
    else { out.airborne = true; if (core.get("agl") > 3) out.ball = Math.max(out.ball, Math.abs(s.ball)); }
  }
  return out;
}

test("auto-rudder: the take-off roll stays within two metres of the centreline and the ball stays in the middle", () => {
  const on = takeOff(true);
  assert.ok(on.airborne, "it flies");
  assert.ok(on.deviation < 2, `largest distance from the centreline ${on.deviation.toFixed(2)} m`);
  assert.ok(on.ball < 0.03, `largest lateral specific force in the climb ${on.ball.toFixed(3)} g`);
  assert.ok(on.rudderOnRoll > 0.1, `the roll takes right rudder, as a propeller turning clockwise asks: largest ${on.rudderOnRoll.toFixed(3)}`);
});

test("without it and without feet the same take-off leaves the centreline: the assist is doing the work", () => {
  const off = takeOff(false);
  assert.ok(off.deviation > 5, `largest distance from the centreline ${off.deviation.toFixed(2)} m`);
});

test("a gust gets opposite pedal, a steady coordinated turn does not", () => {
  const assist = createAssist();
  const air = { onGround: false, yawRate: 0.15, ball: 0 };
  assert.ok(stepAssist(assist, air, null, 0, DT) < -0.1);
  for (let i = 0; i < 12 / DT; i++) stepAssist(assist, air, null, 0, DT);
  assert.ok(Math.abs(assist.rudder) < 0.001);
  assert.equal(stepAssist(assist, { ...air, yawRate: -0.4 }, null, -0.3, DT), -0.3);
});
