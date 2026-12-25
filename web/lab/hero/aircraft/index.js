// The aircraft module's public face. renderer.js imports these three names (they were aircraft.js's and
// data/aircraft.js's); `?ac=old` on the page keeps the first procedural aircraft for comparison.
//
//   loadC172Ao()                      -> the old model's baked occlusion (old model only), else null
//   buildC172(opts)                   -> the model: { parts, materials, charts, lights, propDisc, eye, coreEye, pose(state), generation: 2 }
//   createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) -> { update, draw, drawShadow, drawForward, ... }
//
// The generated aircraft: c172/build.js (generators on geom/kernel.js), drawn by render.js. `?acd=0.5` builds at a
// lower tessellation (the LODs' own path).
import { prepareAsset } from "../../../gfx/jobs.js";
import { build, attachModel, HALVES, joinHalves } from "./c172/build.js";
import { build as buildSr71Parts, attachModel as attachSr71 } from "./sr71/build.js";
import { SHADING as SR71_SHADING } from "./sr71/hero-shade.js";
import { EYE as SR71_EYE, BOX as SR71_BOX } from "./sr71/cockpit.js";
import { NAC as SR71_NAC, nacCentre, S_CG as SR71_SCG, LAMP as SR71_LAMP } from "./sr71/lines.js";
import { hangPart, hangPose, hung, turned } from "./sr71/rig.js";
import { fingerprint } from "./geom/pack.js";
import { createAircraft as createNew } from "./render.js";
import { EYE_B, fromPage, PROP, wingAt, X, Y, Z, skin, TAIL, COWL, noseLean } from "./c172/lines.js";
import { CORE_EYE, LAMPS } from "../../../aircraft/c172-geometry.js";
import { SR71_HERO_EYE } from "../../../camera.js";
import { FIT, FIT_NAME } from "../fit.js";

const QS = typeof location !== "undefined" ? new URLSearchParams(location.search) : new Map();
const PHONE = QS.get("acphone") === "1";
const OLD = QS.get("ac") === "old", DETAIL = Number(QS.get("acd") ?? (PHONE ? 0.1 : FIT.airframe)), ONLY = QS.get("aconly") ?? null;
const INTERIOR = QS.get("acint") ?? (PHONE ? "shell" : "full");
/** The LOD chain below the top tier (desktop), and the phone's whole chain. */
/** Set when the deploy runs bake/pack.mjs and serves data/c172-lods-*.bin (not committed). */
export const LODS_SHIPPED = false;
export const LOD_DESKTOP = [{ detail: 0.25, interior: "shell" }, { detail: 0.03, interior: "none" }];
export const LOD_PHONE = [{ detail: 0.1, interior: "shell" }, { detail: 0.03, interior: "none" }];   // "shell" | "none": the far / phone LODs (build.js)
const old = OLD ? { data: await import("../data/aircraft.js"), draw: await import("../aircraft.js") } : null;

/** The baked occlusion (bake/ao.mjs), if one is published for this tessellation: { meta, bytes } or null. */
export async function loadC172Ao() {
  if (OLD) return old.data.loadC172Ao();
  // The file bake (bake/ao.mjs) is not shipped: render.js bakes on the GPU at load (gpu-ao.js). ?acaofile=1 reads a file.
  if (QS.get("acao") === "0" || QS.get("acaofile") !== "1" || ONLY) return null;
  try {
    const r = await fetch(new URL(`./data/c172p-ao-d${DETAIL}.bin`, import.meta.url)); if (!r.ok) return null;
    const buf = await r.arrayBuffer(), n = new DataView(buf).getUint32(0, true);
    return { meta: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), bytes: new Uint8Array(buf, 4 + n) };
  } catch { return null; }
}

const ZONES = [[/^(wing|flap|aileron|strut|lens[LR])/, 1], [/^(tail|elevator|rudder|trimTab)/, 2], [/^(gear|wheel|nose(Wheel|Fork|Gear))/, 3]];
const lowerTiers = PHONE ? LOD_PHONE.slice(1) : FIT_NAME === "phone" ? LOD_PHONE : LOD_DESKTOP;

/** The airplane you sit in, by two workers side by side: it is the longest wait for a first picture (a few seconds in one). */
async function prepareTop() {
  const tier = { detail: DETAIL, interior: INTERIOR };
  if (ONLY || INTERIOR !== "full") return prepareAsset("c172", [{ ...tier, only: ONLY }], "aircraft");
  const halves = await Promise.all(HALVES.map((only, k) => prepareAsset("c172", [{ ...tier, only }], k ? "cabin" : "airframe")));
  return halves.every(Boolean) ? [joinHalves(halves.map((h) => h[0]))] : null;   // null: made here, whole (buildC172)
}

// Prepare the full aircraft and the smaller meshes alongside the world. Keep
// the file-baked and legacy paths intact, including their geometry checks.
// `lateLods`: the smaller meshes are not waited for but left as a promise, model.lodsLater, for render.js's finish(): from the seat and
// from behind it is the full one that is seen, and they take a worker for seconds.
export async function prepareC172({ lateLods = false } = {}) {
  const generate = !OLD && QS.get("acbin") !== "1" && !LODS_SHIPPED;
  const tiers = generate && QS.get("aclod") !== "0";
  const airplane = generate && prepareTop(), smaller = tiers && prepareAsset("c172", lowerTiers.map(t => ({ ...t, only: ONLY })), "lods", { patient: true });
  const [ao, top, lower] = await Promise.all([
    loadC172Ao().catch(e => { console.warn("aircraft AO:", e); return null; }),
    airplane,
    lateLods ? null : smaller,
  ]);
  const model = buildC172({ ao }, top?.[0]);
  if (lower) model.lods = lower.map(data => buildC172({}, data));
  if (lateLods && smaller) model.lodsLater = smaller.then((data) => (data ? data.map((d) => buildC172({}, d)) : makeLods()));
  return model;
}

/** The SR-71 and its smaller meshes, made in a worker while the world loads (as prepareC172). */
export async function prepareSR71() {
  const [top, lower] = await Promise.all([
    prepareAsset("sr71", [DETAIL], "aircraft"),
    QS.get("aclod") === "0" ? null : prepareAsset("sr71", SR71_LODS, "lods", { patient: true }),
  ]);
  const model = buildSR71({}, top?.[0]);
  if (QS.get("aclod") !== "0") model.lods = SR71_LODS.map((detail, k) => buildSR71({ detail }, lower?.[k]));
  return model;
}

export function buildC172(opts = {}, prepared = null) {
  if (OLD) return old.data.buildC172(opts);
  const t0 = performance.now();
  const b = prepared ? attachModel(prepared) : build({ detail: opts.detail ?? DETAIL, only: ONLY, interior: opts.interior ?? INTERIOR });
  for (const p of b.parts) p.liveryZone = ZONES.find(([re]) => re.test(p.name))?.[1] ?? 0;
  // The baked occlusion, if it is this geometry's (same parts, same vertex counts: the generators are deterministic).
  let baked = null;
  const ao = opts.ao?.meta ? opts.ao : null;
  if (ao && ao.meta.parts.length === b.parts.length && ao.meta.parts.every((q, k) => q.name === b.parts[k].name && q.count === b.parts[k].positions.length / 3)) {
    let o = 0; for (const p of b.parts) { const n = p.positions.length / 3; for (let k = 0; k < n; k++) p.ids[k * 4 + 1] = ao.bytes[o + k]; o += n; }
    baked = { ao: true };
  } else if (ao) console.warn("[aircraft] the baked occlusion is not this geometry's (re-run bake/ao.mjs); drawing without it");
  const tip = wingAt(Z(212)).le, tailEnd = [X(TAIL.rudderTe[1]), Y(72), 0], lampX = COWL.faceX + 0.02 - noseLean(COWL.faceX, COWL.lamps[0].c[1]);
  // Lamps: the modules' own where they model them, else placed from the lines (the shape of data/aircraft.js lights()).
  const lights = {
    landing: { position: [lampX, COWL.lamps[0].c[1], COWL.lamps[0].c[0]], direction: [Math.cos(0.07), -Math.sin(0.07), 0], candela: 100000, beamDeg: 14, lensRadius: 0.055 },
    taxi: { position: [lampX, COWL.lamps[1].c[1], COWL.lamps[1].c[0]], direction: [Math.cos(0.21), -Math.sin(0.21), 0], candela: 20000, beamDeg: 40, lensRadius: 0.055 },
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
  console.log(`[aircraft] ${prepared ? "attached" : "built"} ${b.stats.parts} parts, ${b.stats.triangles} triangles in ${(performance.now() - t0).toFixed(0)} ms`, JSON.stringify(b.stats.timing));
  return model;
}

/** The SR-71A (sr71/build.js) in the hero renderer's model shape. Its lines put the origin at F.S. 900 on the wing
 *  plane; sr71/rig.js hangs the whole on the physics, its wheels level on the ground the core stands on. No propeller; two jets
 *  (render.js plumes), the gear shown or stowed by state.gear, its own surfaces (sr71/hero-shade.js). */
const SR71_LODS = [0.25, 0.05];   // 0.34 M and 0.09 M triangles under the top tier's 1.24 M
export function buildSR71(opts = {}, prepared = null) {
  const t0 = performance.now();
  const b = prepared ? attachSr71(prepared) : buildSr71Parts({ detail: opts.detail ?? DETAIL });
  // Retraction [E: PHOTO, TMX2880: the mains fold inboard into the body, the nose leg forward]: each leg hinges at its
  // trunnion (its highest point, where it meets the well's roof), driven by state.gear (1 down, 0 up; renderer.js runs
  // it over 8 s). The ease keeps the start and the end gentle; past 92 deg a leg is inside the skin.
  const ease = [[0, 1], [0.1, 0.97], [0.5, 0.5], [0.9, 0.03], [1, 0]];
  for (const p of b.parts) {
    const m = /^gear(Main([LR])|Nose)$/.exec(p.name); if (!m) continue;
    const P = p.positions; let top = -Infinity; for (let k = 1; k < P.length; k += 3) top = Math.max(top, P[k]);
    let sx = 0, sz = 0, n = 0; for (let k = 0; k < P.length; k += 3) if (P[k + 1] > top - 0.08) { sx += P[k]; sz += P[k + 2]; n++; }
    const point = [sx / n, top, sz / n], side = m[2] === "L" ? -1 : 1;
    // The nose: about the lateral axis, the wheels swinging forward (+x); a main: about the fore-aft axis, inboard.
    p.anim = m[1] === "Nose" ? { hinge: { point, axis: [0, 0, -1] }, input: "gear", map: ease.map(([g, u]) => [g, -u * 1.6]) }
      : { hinge: { point, axis: [1, 0, 0] }, input: "gear", map: ease.map(([g, u]) => [g, side * u * 1.6]) };
  }
  for (const p of b.parts) hangPart(p);
  // Stowed gear: the legs and the open wells hidden, the closed doors shown (and the reverse with the gear down).
  for (const p of b.parts) {
    if (/^gear(Main[LR]|Nose)$|Well/.test(p.name)) p.showIf = (s) => (s.gear ?? 1) > 0.01;
    else if (p.name === "dragChute") p.showIf = (s) => (s.chute ?? 0) > 0.001;
    else if (p.name === "gearDoorsUp") p.showIf = (s) => (s.gear ?? 1) <= 0.01;
  }
  const at = (s, h, z) => hung([SR71_SCG - s, h, z]), nav = ([s, h, z], side) => at(s, h, side * z);
  const model = {
    generation: 2, type: "sr71", baked: null, frame: "B: x forward, y up, z right; metres from the centre of gravity",
    parts: b.parts, materials: b.materials, charts: b.charts, meta: b.meta, shading: QS.get("acms") === "0" ? null : SR71_SHADING,   // ?acms=0: the plain materials (cost)
    pose: (state) => { const m = b.pose(state); for (const k of Object.keys(m)) m[k] = hangPose(m[k]); return m; },
    // Nav lights at the tips and on the tail cone [E: PHOTO]; no landing lamp drawn as a beam (the SR-71's are in the
    // gear doors: not modelled).
    lights: { navLeft: { position: nav(SR71_LAMP.tip, -1), color: [1, 0.05, 0.02], lensRadius: 0.04, luminance: 300 },
      navRight: { position: nav(SR71_LAMP.tip, 1), color: [0.05, 1, 0.35], lensRadius: 0.04, luminance: 300 },
      navTail: { position: nav(SR71_LAMP.tail, 1), color: [1, 1, 1], lensRadius: 0.04, luminance: 300 },
      panelFlood: (b.lights.panelFlood ?? []).map((l) => ({ ...l, position: hung(l.position) })) },
    propDisc: null,
    // The jets: the primary nozzle's exit inside each ejector (J58 afterburner nozzle about 1.1 m across at full
    // afterburner [E]), pointing aft.
    jets: [-1, 1].map((side) => {
      const e = SR71_NAC.exit, a = nacCentre(e - 1.5), c = nacCentre(e - 0.5), n = Math.hypot(1, c.h - a.h, c.z - a.z);
      return { exit: at(e - 0.5, c.h, side * c.z), axis: turned([-1 / n, (c.h - a.h) / n, side * (c.z - a.z) / n]), radius: 0.55 };
    }),
    // The drawn pilot's eye (sr71/cockpit.js EYE) and the core's (web/camera.js SR71_HERO_EYE): renderer.js moves the
    // cockpit view's camera by the difference, so the core's own eye, and every replay, stays where it was.
    eye: hung(SR71_EYE), coreEye: [SR71_HERO_EYE[0], -SR71_HERO_EYE[2], 0], cabinBox: SR71_BOX.map((q, k) => hung(SR71_BOX[0].map((a, i) => (a + SR71_BOX[1][i]) / 2)).map((c, i) => c + q[i] - (SR71_BOX[0][i] + SR71_BOX[1][i]) / 2)),
    stats: b.stats, triangles: b.stats.triangles, vertices: b.stats.vertices,
  };
  console.log(`[aircraft] SR-71 built ${b.stats.parts} parts, ${b.stats.triangles} triangles in ${(performance.now() - t0).toFixed(0)} ms`);
  return model;
}

/** The Cessna's smaller meshes made here, where there is no worker for them. */
function makeLods() {
  const t0 = performance.now(), lods = lowerTiers.map((t) => buildC172({ detail: t.detail, interior: t.interior }));
  console.log(`[aircraft] LOD tiers built in ${(performance.now() - t0).toFixed(0)} ms: ${lods.map((m) => m.stats.triangles).join(", ")} triangles`);
  return lods;
}

export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo, opts) {
  if (model.generation !== 2) return old.draw.createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo);
  // LOD tiers (render.js picks one per frame by the aircraft's projected size and cross-fades between them): the same
  // generators at lower tessellation, the interior reduced to what reads through the windows, then left out.
  // ?aclod=0: the top tier only. ?acphone=1: the phone chain (the top tier itself is then built at PHONE[0]).
  if (model.type === "sr71" && !model.lods && QS.get("aclod") !== "0") model.lods = SR71_LODS.map((detail) => buildSR71({ detail }));
  // The prebuilt tiers (bake/pack.mjs) only when the deploy ships them (LODS_SHIPPED) or ?acbin=1: a missing file is a
  // 404 in the console.
  if (!model.lods && !model.lodsLater && QS.get("aclod") !== "0" && (LODS_SHIPPED || QS.get("acbin") === "1")) model.lods = await loadLods(model, PHONE ? "phone" : "desktop");
  if (!opts?.late && model.lodsLater) model.lods = await model.lodsLater;
  if (!model.lods && !model.lodsLater && QS.get("aclod") !== "0") model.lods = makeLods();
  const ac = await createNew(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo, opts);
  // The cockpit's artwork, when the panel module has it.
  try { const art = model.meta.art?.(); if (art) ac.setArt(art.canvas ?? art, art.update); } catch (e) { console.warn("aircraft art:", e); }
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
