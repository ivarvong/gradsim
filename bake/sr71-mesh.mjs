// The measured SR-71 (web/lab/hero/aircraft/sr71/, the WebGPU renderer's) as one plain mesh for bake/aircraft.py, which thins it
// for WebGL2: node bake/sr71-mesh.mjs <out.bin> [detail]. Body axes: x forward, y right, z down, metres from FS 900.
// Out: u32 header bytes, a JSON header { vertices, triangles, materials, parts, hinges, nozzles, gear }, then f32 positions,
// u8 materials, u8 parts (padded to 4), u32 indices.
import { writeFileSync } from "node:fs";
const D = "../web/lab/hero/aircraft/sr71/";
const { buildData } = await import(D + "build.js"), { hung, turned } = await import(D + "rig.js");
const { B, NAC, nacCentre, GEAR } = await import(D + "lines.js");

const [out, detail = "0.05"] = process.argv.slice(2);
export const MATERIALS = ["paint", "titanium", "glass", "tyre", "gear", "nozzle", "chute", "well", "metal"];
export const PARTS = ["body", "elevonLO", "elevonLI", "elevonRI", "elevonRO", "finL", "finR", "spikeL", "spikeR", "noseGear", "mainGearL", "mainGearR", "gearUp", "gearDown", "chute"];
const MAT = { ironBall: 0, ironBallCorr: 0, ramEdge: 0, frame: 0, seal: 0, ejector: 1, titanium: 1, glass: 2, tyreSilver: 3, gearMetal: 4, wheelHub: 4, nozzle: 5, soot: 5, chuteNylon: 6, cavity: 7, wellDark: 7, cockpitDark: 7, chromeOleo: 8, steelDark: 8 };
const PART = { elevonOutL: 1, elevonInL: 2, elevonInR: 3, elevonOutR: 4, rudderL: 5, rudderR: 6, spikeL: 7, spikeR: 8, gearNose: 9, gearMainL: 10, gearMainR: 11, gearDoorsUp: 12, gearNoseWell: 13, gearMainWellL: 13, gearMainWellR: 13, dragChute: 14 };
// The small round things (wheels, legs, the nose probe) come finer, or their few sides would show; the thinning sorts out the rest.
const b = buildData({ detail: Number(detail) }), fine = Object.fromEntries(buildData({ detail: Math.max(0.35, Number(detail)) }).parts.map((p) => [p.name, p])), pos = [], mat = [], part = [], idx = [], hinges = {};
const body = ([x, y, z]) => [x, z, -y], r5 = (v) => v.map((q) => +q.toFixed(5)), line = (p, a) => ({ point: r5(body(hung(p))), axis: r5(body(turned(a))) });
for (const q of b.parts) {
  const p = /^gear(Nose|Main[LR])$|^noseBoom$/.test(q.name) ? fine[q.name] : q;
  if (p.only) continue;   // the cockpit's inside is web/aircraft/cockpit.js's
  const at = pos.length / 3, P = p.positions, k0 = PART[p.name] ?? 0;
  for (let k = 0; k < P.length; k += 3) { pos.push(...body(hung([P[k], P[k + 1], P[k + 2]]))); const m = MAT[b.materials[p.ids[k / 3 * 4]].name]; if (m === undefined) throw new Error("no WebGL material for " + b.materials[p.ids[k / 3 * 4]].name); mat.push(m); part.push(k0); }
  for (const i of p.indices) idx.push(at + i);
  const h = [].concat(p.anim ?? [])[0]?.hinge; if (h && k0) hinges[PARTS[k0]] = line(h.point, h.axis);
  // A leg turns about its trunnion, its highest point (aircraft/index.js): the nose's forward, the mains' inboard.
  if (/^gear(Nose|Main[LR])$/.test(p.name)) {
    let top = -1e9; for (let k = 1; k < P.length; k += 3) top = Math.max(top, P[k]);
    let x = 0, z = 0, n = 0; for (let k = 0; k < P.length; k += 3) if (P[k + 1] > top - 0.08) { x += P[k]; z += P[k + 2]; n++; }
    hinges[PARTS[k0]] = { point: r5(body(hung([x / n, top, z / n]))), axis: p.name === "gearNose" ? [0, 1, 0] : [1, 0, 0] };
  }
  if (p.name === "dragChute") hinges.chute = { point: r5(body(hung([].concat(p.anim)[0].scale.point))), axis: [0, 1, 0] };
}
const e = NAC.exit, c = nacCentre(e);
const head = Buffer.from(JSON.stringify({ vertices: mat.length, triangles: idx.length / 3, materials: MATERIALS, parts: PARTS, hinges,
  nozzles: [-1, 1].map((s) => r5(body(hung(B(e, c.h, s * c.z))))), nozzle_radius: NAC.rExit, spike_travel_m: NAC.spikeTravel,
  gear: { nose: r5(body(hung(B(GEAR.nose.s, GEAR.ground(GEAR.nose.s), 0)))), main: r5(body(hung(B(GEAR.main.s, GEAR.ground(GEAR.main.s), GEAR.main.z)))) } }));
const pad = (n) => Buffer.alloc((4 - n % 4) % 4), n4 = Buffer.alloc(4), hp = Buffer.concat([head, Buffer.alloc((4 - head.length % 4) % 4, 32)]);
n4.writeUInt32LE(hp.length);
writeFileSync(out, Buffer.concat([n4, hp, Buffer.from(Float32Array.from(pos).buffer), Buffer.from(mat), Buffer.from(part), pad(2 * mat.length), Buffer.from(Uint32Array.from(idx).buffer)]));
