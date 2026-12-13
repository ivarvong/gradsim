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
import { fingerprint } from "./geom/pack.js";
import { createAircraft as createNew } from "./render.js";
import { EYE_B, fromPage, PROP, wingAt, X, Y, Z, skin, TAIL_FS, COWL } from "./c172/lines.js";
import { CORE_EYE, LAMPS } from "../../../aircraft/c172-geometry.js";

const QS = typeof location !== "undefined" ? new URLSearchParams(location.search) : new Map();
const PHONE = QS.get("acphone") === "1";
const OLD = QS.get("ac") === "old", DETAIL = Number(QS.get("acd") ?? (PHONE ? 0.1 : 1)), ONLY = QS.get("aconly") ?? null;
const INTERIOR = QS.get("acint") ?? (PHONE ? "shell" : "full");
/** The LOD chain below the top tier (desktop), and the phone's whole chain. */
export const LOD_DESKTOP = [{ detail: 0.25, interior: "shell" }, { detail: 0.03, interior: "none" }];
export const LOD_PHONE = [{ detail: 0.1, interior: "shell" }, { detail: 0.03, interior: "none" }];   // "shell" | "none": the far / phone LODs (build.js)
const old = OLD ? { data: await import("../data/aircraft.js"), draw: await import("../aircraft.js") } : null;

/** The baked occlusion (bake/ao.mjs), if one is published for this tessellation: { meta, bytes } or null. */
export async function loadC172Ao() {
  if (OLD) return old.data.loadC172Ao();
  if (QS.get("acao") === "0" || ONLY) return null;
  try {
    const r = await fetch(new URL(`./data/c172p-ao-d${DETAIL}.bin`, import.meta.url)); if (!r.ok) return null;
    const buf = await r.arrayBuffer(), n = new DataView(buf).getUint32(0, true);
    return { meta: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), bytes: new Uint8Array(buf, 4 + n) };
  } catch { return null; }
}

const ZONES = [[/^(wing|flap|aileron|strut|lens[LR])/, 1], [/^(tail|elevator|rudder|trimTab)/, 2], [/^(gear|wheel|nose(Wheel|Fork|Gear))/, 3]];
export function buildC172(opts = {}) {
  if (OLD) return old.data.buildC172(opts);
  const t0 = performance.now();
  const b = build({ detail: opts.detail ?? DETAIL, only: ONLY, interior: opts.interior ?? INTERIOR });
  for (const p of b.parts) p.liveryZone = ZONES.find(([re]) => re.test(p.name))?.[1] ?? 0;
  // The baked occlusion, if it is this geometry's (same parts, same vertex counts: the generators are deterministic).
  let baked = null;
  const ao = opts.ao?.meta ? opts.ao : null;
  if (ao && ao.meta.parts.length === b.parts.length && ao.meta.parts.every((q, k) => q.name === b.parts[k].name && q.count === b.parts[k].positions.length / 3)) {
    let o = 0; for (const p of b.parts) { const n = p.positions.length / 3; for (let k = 0; k < n; k++) p.ids[k * 4 + 1] = ao.bytes[o + k]; o += n; }
    baked = { ao: true };
  } else if (ao) console.warn("[aircraft] the baked occlusion is not this geometry's (re-run bake/ao.mjs); drawing without it");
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
    panelFlood: LAMPS.flood.map((p) => ({ position: fromPage(p), candela: LAMPS.floodCd })),   // replaced by panel.js lights()
    dome: { position: fromPage(LAMPS.dome), candela: LAMPS.domeCd },
    ...b.lights,
  };
  const model = {
    generation: 2, baked, frame: "B: x forward, y up, z right; metres from the centre of gravity",
    parts: b.parts, materials: b.materials, charts: b.charts, lights, meta: b.meta, pose: b.pose,
    propDisc: b.meta.propDisc ?? { centre: PROP.hub, axis: [1, 0, 0], radius: PROP.radius, hubRadius: PROP.spinnerRadius, bladeCount: 2, bladeChordFraction: 0.16 },
    eye: EYE_B, coreEye: fromPage(CORE_EYE), stats: b.stats, triangles: b.stats.triangles, vertices: b.stats.vertices,
  };
  console.log(`[aircraft] built ${b.stats.parts} parts, ${b.stats.triangles} triangles in ${(performance.now() - t0).toFixed(0)} ms`, JSON.stringify(b.stats.timing));
  return model;
}

export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) {
  if (model.generation !== 2) return old.draw.createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo);
  // LOD tiers (render.js picks one per frame by the aircraft's projected size and cross-fades between them): the same
  // generators at lower tessellation, the interior reduced to what reads through the windows, then left out.
  // ?aclod=0: the top tier only. ?acphone=1: the phone chain (the top tier itself is then built at PHONE[0]).
  if (!model.lods && QS.get("aclod") !== "0" && QS.get("acbin") !== "0") model.lods = await loadLods(model, PHONE ? "phone" : "desktop");
  if (!model.lods && QS.get("aclod") !== "0") {
    const t0 = performance.now();
    model.lods = (QS.get("acphone") === "1" ? LOD_PHONE.slice(1) : LOD_DESKTOP).map((t) => buildC172({ detail: t.detail, interior: t.interior }));
    console.log(`[aircraft] LOD tiers built in ${(performance.now() - t0).toFixed(0)} ms: ${model.lods.map((m) => m.stats.triangles).join(", ")} triangles`);
  }
  const ac = await createNew(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo);
  // The cockpit's artwork, when the panel module has it.
  try { const art = model.meta.art?.(); if (art) ac.setArt(art.canvas ?? art); } catch (e) { console.warn("aircraft art:", e); }
  return ac;
}

/** The prebuilt LOD tiers (bake/pack.mjs), if the file is there and was made from this top tier's geometry; else null. */
async function loadLods(model, chain) {
  try {
    const t0 = performance.now();
    const r = await fetch(new URL(`./data/c172-lods-${chain}.bin`, import.meta.url)); if (!r.ok) return null;
    const buf = await r.arrayBuffer(), jl = new DataView(buf).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, jl)));
    const fp = fingerprint(model.parts);
    if (head.fingerprint !== fp) { console.warn(`[aircraft] prebuilt LODs are not this geometry's (${head.fingerprint} vs ${fp}): building them`); return null; }
    let o = 4 + Math.ceil(jl / 4) * 4;
    const tiers = head.tiers.map((t) => ({ parts: t.parts.map((q) => {
      const packed = buf.slice(o, o + q.verts * 32); o += q.verts * 32;
      const ib = q.u16 ? Uint32Array.from(new Uint16Array(buf, o, q.indices)) : new Uint32Array(buf.slice(o, o + q.indices * 4));
      o += Math.ceil(q.indices * (q.u16 ? 2 : 4) / 4) * 4;
      return { ...q, packed, indices: ib, liveryZone: ZONES.find(([re]) => re.test(q.name))?.[1] ?? 0 };
    }) }));
    console.log(`[aircraft] LOD tiers from ${chain} file in ${(performance.now() - t0).toFixed(0)} ms (${(buf.byteLength / 1e6).toFixed(1)} MB)`);
    return tiers;
  } catch (e) { console.warn("[aircraft] prebuilt LODs:", e); return null; }
}
