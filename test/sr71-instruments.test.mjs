// The SR-71A's indications against independent references: the 1976 standard's printed table, the Rayleigh pitot
// formula written out in full, and the flight core's own air data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  KT, FT, LB, PSI, ISA, pressure76, pressureAltitude76, geopotential76, machFromPressures, equivalentAirspeed, cgTarget, readSr71, SR71A,
} from "../web/instruments.js";
import { loadCore, quantise } from "../web/sim-host.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);

test("pressure altitude inverts the 1976 standard's printed pressures (NOAA-S/T 76-1562 Table I)", () => {
  // (geopotential m, printed Pa): H rows as printed; Z rows converted with the standard's Earth radius.
  const rows = [[0, 101325], [19000, 6410.0], [20000, 5474.8], [geopotential76(27000), 1879.9], [geopotential76(30000), 1197.0],
    [geopotential76(31000), 1031.2], [32000, 868.02]];
  for (const [h, p] of rows) {
    // Five printed figures: 1e-4 of pressure is about 0.7 m of height in the stratosphere.
    near(pressureAltitude76(p), h, 2, `pressure altitude for ${p} Pa`);
    near(pressure76(h) / p, 1, 1e-4, `pressure at ${h.toFixed(0)} m`);
  }
  for (const h of [500, 11000, 15000, 25000, 40000]) near(pressureAltitude76(pressure76(h)), h, 1e-6, `round trip ${h}`);
  assert.ok(Number.isNaN(pressureAltitude76(0)));
});

test("Mach from pitot and static pressure: isentropic below Mach 1, Rayleigh's normal-shock pitot above", () => {
  const g = ISA.gamma;
  // [AND] the Rayleigh pitot formula in its general form, independent of the rearranged one in the model.
  const rayleigh = (m) => Math.pow((g + 1) ** 2 * m * m / (4 * g * m * m - 2 * (g - 1)), g / (g - 1)) * (1 - g + 2 * g * m * m) / (g + 1);
  const isentropic = (m) => Math.pow(1 + (g - 1) / 2 * m * m, g / (g - 1));
  for (const m of [0.3, 0.8, 0.99]) near(machFromPressures(isentropic(m) - 1, 1), m, 1e-12, `subsonic M ${m}`);
  for (const m of [1.01, 1.5, 2.0, 2.5, 3.0, 3.2, 3.5]) near(machFromPressures(rayleigh(m) - 1, 1), m, 1e-9, `supersonic M ${m}`);
  // The two branches meet at Mach 1 (a normal shock at Mach 1 has no strength).
  near(rayleigh(1), isentropic(1), 1e-12, "the branches at Mach 1");
  assert.equal(machFromPressures(0, 1000), 0);
  assert.equal(machFromPressures(100, 0), 0);
});

test("KEAS is Mach times the sea-level speed of sound times the square root of the pressure ratio", () => {
  // At sea level EAS is TAS; at 75 000 ft and Mach 3.2 it is about 390 knots.
  near(equivalentAirspeed(0.5, ISA.p0), 0.5 * ISA.a0, 1e-9, "sea level");
  const p = pressure76(geopotential76(75000 * FT));
  const keas = equivalentAirspeed(3.2, p) / KT;
  assert.ok(keas > 370 && keas < 410, `KEAS at Mach 3.2 and 75 000 ft: ${keas}`);
});

test("the c.g. target runs from 20 % subsonic to 24.5 % supersonic, inside the manual's bounds", () => {
  assert.equal(cgTarget(0.5), 20);
  assert.equal(cgTarget(2.0), 24.5);
  for (let m = 0; m <= 3.4; m += 0.05) assert.ok(cgTarget(m) >= 20 && cgTarget(m) <= 24.5 && cgTarget(m + 0.05) >= cgTarget(m));
});

const wasm = readFileSync(new URL("../web/sim.wasm", import.meta.url));
const core = await loadCore(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
core.setTerrainLevel(0);
core.setVehicle("sr71");
const caps = core.schema.sr71_tank_capacity_kg;
const total = caps.reduce((a, b) => a + b, 0);
// 100 000 lb: the zero-fuel weight (60 728 lb) plus 39 272 lb of fuel in proportion to the tanks.
const fuel = caps.map((c) => c * 39272 * LB / total);
const cruise = (power) => {
  core.setSr71Start({ fuel, power });
  core.init({ lat: 34.9, lon: -117.9, heading: 0, spawn: { kind: "airborne", height: 75000 * FT, speed: 3.0 * 298.4 } });
};
const lever = (x) => quantise(core, [0, 0, 0, 0, x, x, 0, 0, 0, 0, 0, 1]) // gear lever up (0), SAS on;

test("in cruise at Mach 3 the triple display reads the core's Mach and KEAS from the pressures alone", () => {
  cruise(0.71);
  core.step(120, lever(0.71));
  const s = core.snapshot();
  const r = readSr71(s, core.schema);
  near(r.tdi.mach, s.mach, 1e-6, "Mach from the probe");
  near(r.tdi.keas, s.equivalent_airspeed / KT, 0.05, "KEAS");
  // The standard's pressure altitude is geopotential; the core's height is geometric above the level ground.
  near(r.tdi.altitude, geopotential76(s.altitude_msl) / FT, 15, "pressure altitude");
  assert.ok(r.tdi.mach > 2.9 && r.tdi.mach < 3.1, `Mach ${r.tdi.mach}`);
  // The compressor face sees the total temperature less the inlet's losses: near 400 C at Mach 3, under the limit.
  const tt = s.total_temperature - 273.15;
  for (const e of r.engines) {
    assert.ok(e.cit < tt && e.cit > tt - 30 && e.cit < SR71A.citLimit, `CIT ${e.cit} C against total ${tt} C`);
    assert.ok(e.cip > 5 && e.cip < 25, `CIP ${e.cip} psi`);
    assert.equal(e.inlet, "started");
    assert.equal(e.afterburner, true);
  }
  near(r.fuel.tanks.reduce((a, t) => a + t.lb, 0), r.fuel.total, 1e-6, "tanks add to the total");
  assert.ok(r.fuel.flow > 25000 && r.fuel.flow < 55000, `fuel flow ${r.fuel.flow} lb/h`);
  // Fuel spread in proportion to the tanks puts the c.g. near 20 %, forward of the 24.5 % supersonic target that
  // sequencing from take-off would have reached; inside the manual's 17-25 % either way.
  assert.ok(r.cg > 17 && r.cg < 25, `c.g. ${r.cg} % MAC`);
  assert.equal(r.cgTarget, 24.5);
  assert.equal(r.gear, "up");
  assert.equal(r.chute, "stowed");
  assert.deepEqual(r.warnings, []);
});

test("a commanded unstart shows on the inlet and the compressor inlet pressure falls", () => {
  cruise(0.71);
  core.step(60, lever(0.71));
  const before = readSr71(core.snapshot(), core.schema);
  const test = quantise(core, [0, 0, 0, 0, 0.71, 0.71, 0, 0, 0, 1, 0, 1]); // unstart test: left
  core.step(12, test);
  const after = readSr71(core.snapshot(), core.schema);
  assert.equal(after.engines[0].inlet, "unstarted");
  assert.ok(after.engines[0].cip < 0.7 * before.engines[0].cip, `CIP ${before.engines[0].cip} -> ${after.engines[0].cip} psi`);
});

test("parked: gear down, nothing indicated, no warnings", () => {
  core.setSr71Start({ fuel, power: 0 });
  core.init({ lat: 34.9, lon: -117.9, heading: 0 });
  const r = readSr71(core.snapshot(), core.schema);
  assert.equal(r.gear, "down");
  assert.equal(r.tdi.mach, 0);
  assert.equal(r.tdi.keas, 0);
  near(r.tdi.altitude, 0, 30, "field pressure altitude");
  assert.deepEqual(r.warnings, []);
  near(r.fuel.total, 39272, 1, "fuel");
});

test("PSI and LB are the exact definitions", () => {
  near(PSI, LB * ISA.g0 / (0.0254 * 0.0254), 1e-9, "psi");
});

test("no gauge's caption runs into its numerals or its counter, no numeral into another, and all stay on the face", async () => {
  const { GAUGES } = await import("../web/aircraft/sr71-faces.js");
  // Half extents in radii: 0.68 em a letter in Helvetica or DejaVu bold at most, 0.56 a figure, 0.28 a point, 0.36 em half
  // the capitals' height. The places are read off the photographs, where some legends all but touch: 0.015 of slack.
  const half = (t, size) => [...t].reduce((q, c) => q + (c === "." ? 0.14 : /[A-Z]/.test(c) ? 0.34 : 0.28), 0) * size, SLACK = 0.015;
  for (const [id, { layout, window }] of Object.entries(GAUGES)) if (layout) {
    const boxes = [...layout.numerals, ...layout.words].map((n) => ({ t: n.text, x: n.x, y: n.y, w: half(n.text, n.size), h: 0.36 * n.size }));
    if (window) boxes.push({ t: "the counter", x: window.x, y: window.y, w: window.w / 2, h: window.h / 2 });
    for (const [k, a] of boxes.entries()) {
      for (const cx of [a.x - a.w, a.x + a.w]) for (const cy of [a.y - a.h, a.y + a.h]) assert.ok(Math.hypot(cx, cy) < 0.96, `${id}: ${a.t} runs off the face`);
      for (const b of boxes.slice(k + 1)) assert.ok(Math.abs(a.x - b.x) > a.w + b.w - SLACK || Math.abs(a.y - b.y) > a.h + b.h - SLACK, `${id}: ${a.t} over ${b.t}`);
    }
  }
});
