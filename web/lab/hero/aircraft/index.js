// The aircraft module's public face. renderer.js imports these three names (they were aircraft.js's and
// data/aircraft.js's); `?ac=old` on the page keeps the first procedural aircraft for comparison.
//
//   loadC172Ao()                      -> the old model's baked occlusion (old model only), else null
//   buildC172(opts)                   -> the model: { parts, materials, charts, lights, propDisc, eye, coreEye, pose(state), generation: 2 }
//   createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) -> { update, draw, drawShadow, drawForward, ... }
//
// The generated aircraft: c172/build.js (generators on geom/kernel.js), drawn by render.js. `?acd=0.5` builds at a
// lower tessellation (the LODs' own path).
import { build } from "./c172/build.js";
import { createAircraft as createNew } from "./render.js";
import { EYE_B, fromPage, PROP, wingAt, X, Y, Z, skin, TAIL_FS, COWL } from "./c172/lines.js";
import { CORE_EYE, LAMPS } from "../../../aircraft/c172-geometry.js";

const QS = typeof location !== "undefined" ? new URLSearchParams(location.search) : new Map();
const OLD = QS.get("ac") === "old", DETAIL = Number(QS.get("acd") ?? 1), ONLY = QS.get("aconly") ?? null;
const old = OLD ? { data: await import("../data/aircraft.js"), draw: await import("../aircraft.js") } : null;

export async function loadC172Ao() { return OLD ? old.data.loadC172Ao() : null; }

const ZONES = [[/^(wing|flap|aileron|strut|lens[LR])/, 1], [/^(tail|elevator|rudder|trimTab)/, 2], [/^(gear|wheel|nose(Wheel|Fork|Gear))/, 3]];
export function buildC172(opts = {}) {
  if (OLD) return old.data.buildC172(opts);
  const t0 = performance.now();
  const b = build({ detail: opts.detail ?? DETAIL, only: ONLY });
  for (const p of b.parts) p.liveryZone = ZONES.find(([re]) => re.test(p.name))?.[1] ?? 0;
  const tip = wingAt(Z(212)).le, tailEnd = skin(X(TAIL_FS), 0);
  // Lamps: the modules' own where they model them, else placed from the lines (the shape of data/aircraft.js lights()).
  const lights = {
    landing: { position: [COWL.faceX + 0.02, COWL.lamps[0].c[1], COWL.lamps[0].c[0]], direction: [Math.cos(0.07), -Math.sin(0.07), 0], candela: 100000, beamDeg: 14, lensRadius: 0.055 },
    taxi: { position: [COWL.faceX + 0.02, COWL.lamps[1].c[1], COWL.lamps[1].c[0]], direction: [Math.cos(0.21), -Math.sin(0.21), 0], candela: 20000, beamDeg: 40, lensRadius: 0.055 },
    navLeft: { position: [tip[0] - 0.1, tip[1], -Z(215)], color: [1, 0.05, 0.02], lensRadius: 0.05, luminance: 300 },
    navRight: { position: [tip[0] - 0.1, tip[1], Z(215)], color: [0.05, 1, 0.35], lensRadius: 0.05, luminance: 300 },
    navTail: { position: tailEnd, color: [1, 1, 1], lensRadius: 0.04, luminance: 300 },
    beacon: { position: [X(250), Y(67), 0], color: [1, 0.06, 0.02], candela: 400, period: 1.2, duration: 0.12, phase: 0.5 },
    strobes: [-1, 1].map((s) => ({ position: [tip[0] - 0.25, tip[1], s * Z(215.5)], color: [1, 1, 1], candela: 400, period: 1.2, duration: 0.03, phase: 0 })),
    panelFlood: LAMPS.flood.map((p) => ({ position: fromPage(p), candela: LAMPS.floodCd })),
    dome: { position: fromPage(LAMPS.dome), candela: LAMPS.domeCd },
    ...b.lights,
  };
  const model = {
    generation: 2, frame: "B: x forward, y up, z right; metres from the centre of gravity",
    parts: b.parts, materials: b.materials, charts: b.charts, lights, meta: b.meta, pose: b.pose,
    propDisc: b.meta.propDisc ?? { centre: PROP.hub, axis: [1, 0, 0], radius: PROP.radius, hubRadius: PROP.spinnerRadius, bladeCount: 2, bladeChordFraction: 0.16 },
    eye: EYE_B, coreEye: fromPage(CORE_EYE), stats: b.stats, triangles: b.stats.triangles, vertices: b.stats.vertices,
  };
  console.log(`[aircraft] built ${b.stats.parts} parts, ${b.stats.triangles} triangles in ${(performance.now() - t0).toFixed(0)} ms`, JSON.stringify(b.stats.timing));
  return model;
}

export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) {
  if (model.generation !== 2) return old.draw.createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo);
  const ac = await createNew(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo);
  // The cockpit's artwork, when the panel module has it.
  try { const art = model.meta.art?.(); if (art) ac.setArt(art.canvas ?? art); } catch (e) { console.warn("aircraft art:", e); }
  return ac;
}
