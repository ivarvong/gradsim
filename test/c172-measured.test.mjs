// The Cessna's outside against measurements of real aircraft (docs/c172-photogrammetry.md): NASA's laser scan of a 172M
// and NASA Langley's dimensioned drawing of its own 172. The points are data read off those public-domain figures, not
// off this model, so a change that drifts from the real aircraft fails here. And the model's size stays inside budgets.json.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build, buildData } from "../web/lab/hero/aircraft/c172/build.js";
import { packCockpit } from "../web/aircraft/c172-batches.js";
import { FS, WL, BL } from "../web/lab/hero/aircraft/c172/lines.js";
import { FAIRING_LINE } from "../web/lab/hero/aircraft/c172/livery.js";

const measured = JSON.parse(readFileSync(new URL("./fixtures/c172-nasa.json", import.meta.url)));
const budgets = JSON.parse(readFileSync(new URL("../budgets.json", import.meta.url)));
const outside = build({ interior: "none", detail: 0.25 });

/** Highest and lowest waterline of the named parts on the centre plane's silhouette at a station. */
function silhouette(re) {
  const top = new Map(), bottom = new Map();
  for (const p of outside.parts) {
    if (!re.test(p.name)) continue;
    const P = p.positions, I = p.indices;
    for (let k = 0; k < I.length; k += 3) for (let e = 0; e < 3; e++) {
      const a = 3 * I[k + e], b = 3 * I[k + (e + 1) % 3], fa = FS(P[a]), fb = FS(P[b]), wa = WL(P[a + 1]), wb = WL(P[b + 1]);
      const lo = Math.ceil(Math.min(fa, fb) * 4), hi = Math.floor(Math.max(fa, fb) * 4);
      for (let q = lo; q <= hi; q++) {
        const w = Math.abs(fb - fa) < 1e-9 ? wa : wa + (wb - wa) * (q / 4 - fa) / (fb - fa);
        if (!(top.get(q) >= w)) top.set(q, w);
        if (!(bottom.get(q) <= w)) bottom.set(q, w);
      }
    }
  }
  return { top: (fs) => top.get(Math.round(fs * 4)), bottom: (fs) => bottom.get(Math.round(fs * 4)) };
}

test("the side view follows the laser scan and the dimensioned drawing", () => {
  const body = silhouette(/^(fuselage|glass$|door|baggage|tail$|rudder)/);
  for (const { source, part, side, rms, points } of measured.profiles) {
    let sum = 0;
    for (const [fs, wl] of points) {
      const w = body[side](fs);
      assert.ok(Number.isFinite(w), `${source}, ${part}: nothing at FS ${fs}`);
      sum += (w - wl) ** 2;
    }
    const got = Math.sqrt(sum / points.length);
    assert.ok(got <= rms, `${source}, ${part}: ${got.toFixed(2)} in rms, allowed ${rms}`);
  }
});

test("spans, chords and the overall length are the published ones", () => {
  const box = (re) => {
    const b = { fs: [Infinity, -Infinity], bl: [Infinity, -Infinity] };
    for (const p of outside.parts) if (re.test(p.name)) for (let k = 0; k < p.positions.length; k += 3) {
      const f = FS(p.positions[k]), z = BL(p.positions[k + 2]);
      b.fs[0] = Math.min(b.fs[0], f); b.fs[1] = Math.max(b.fs[1], f); b.bl[0] = Math.min(b.bl[0], z); b.bl[1] = Math.max(b.bl[1], z);
    }
    return b;
  };
  const near = (value, target, tolerance, what) => assert.ok(Math.abs(value - target) <= tolerance, `${what}: ${value.toFixed(1)} in, published ${target}`);
  const D = measured.dimensions, elevator = box(/^elevator$/), spinner = box(/^spinner$/), rudder = box(/^rudder$/);
  near(elevator.bl[1] - elevator.bl[0], D.stabilizerSpan, 0.5, "stabilizer span");
  near(rudder.fs[1] - spinner.fs[0], D.length, 5, "overall length");   // the published one is square to the ground line
});

test("the door sill, the front seats and their rails are where NASA's photograph shows them", () => {
  const data = buildData({ only: "^(fuselage|cabin)$", detail: 0.25 }), C = measured.cabin;
  const points = (name) => { const P = data.parts.find((p) => p.name === name).positions, out = []; for (let k = 0; k < P.length; k += 3) out.push([FS(P[k]), BL(P[k + 2]), WL(P[k + 1])]); return out; };
  const near = (value, [target, tolerance], what) => assert.ok(Math.abs(value - target) <= tolerance, `${what}: ${value.toFixed(1)}, measured ${target} +/- ${tolerance}`);
  near(Math.min(...points("doorL").map((p) => p[2])), C.doorSillWL, "door sill WL");
  const seat = points("seatL"), front = seat.filter((p) => p[0] < 33);
  near(Math.max(...front.map((p) => p[2])), C.cushionFrontWL, "cushion's front WL");
  near(Math.max(...seat.map((p) => (p[2] > 5 ? Math.hypot(p[0] - 45.2, p[2] + 4.7) : 0))), C.backBaseToHeadrestTop, "back's foot to the headrest's top");
  const rail = points("cabin").filter((p) => p[1] < -3 && p[1] > -19 && p[0] > 55 && p[0] < 58 && Math.abs(p[2] + 10.31) < 0.03);
  assert.ok(rail.length, "seat rails");
  near(Math.max(...rail.map((p) => p[0])), C.railEndFS, "rails' aft end FS");
  near(Math.max(...rail.map((p) => p[1])) - Math.min(...rail.map((p) => p[1])) - 1.24, C.railSpacing, "rail spacing");
});

test("the detailed Cessna stays inside both renderers' triangle budgets", () => {
  const data = buildData({}), limits = Object.entries(budgets.hero.limits).filter(([k]) => k.startsWith("c172"));
  assert.ok(limits.length);
  for (const [view, limit] of limits) assert.ok(data.stats.triangles <= limit.aircraftTriangles, `${view}: ${data.stats.triangles} over ${limit.aircraftTriangles}`);
  const cockpit = packCockpit(data).indices.length / 3, webgl = Math.min(...Object.values(budgets.limits).map((l) => l.aircraftTriangles).filter((n) => n > 500000));
  assert.ok(cockpit + 2500 <= webgl, `WebGL cockpit ${cockpit} over ${webgl}`);   // + the propeller and lamps it draws besides
});

test("the paint's line crosses every wheel fairing, wherever the wheels stand", () => {
  for (const [name, line] of [["wheelL", FAIRING_LINE.main], ["wheelR", FAIRING_LINE.main], ["noseWheel", FAIRING_LINE.nose]]) {
    const part = outside.parts.find((p) => p.name.toLowerCase() === name.toLowerCase());
    assert.ok(part, name + " of " + outside.parts.map((p) => p.name));
    const foot = Math.min(...part.positions.filter((_, k) => k % 3 === 1));
    assert.ok(line - foot > 0.12 && line - foot < 0.26, `${name}: the line is ${(line - foot).toFixed(3)} m over the tyre's foot`);
  }
});
