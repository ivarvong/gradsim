// Build the Cessna 172P: run every generator into one Model and finish it. Pure and synchronous; runs in node (the
// bake, preview.mjs) and in the browser.
//
//   build({ detail = 1, only = null }) -> { parts, materials, charts, lights, pose(state) -> { partName: mat4 }, stats }
//     detail: tessellation multiplier (1 = ultra; LODs are the same generators re-run at < 1, where each may also
//             leave out its small parts: check `model.detail`).
//     only:   a regular expression over module names, to build a subset while working on one.
//     interior: "full" (default) | "shell" (the far and phone LODs: only what reads through the windows from outside,
//             the cabin's shell, seats, glareshield and the pilot) | "none".
//
// A generator module exports `generate(model)` and may export `MATERIALS` (more materials, unique names) and
// `lights(model)` (lamps: see fuselage.js). Parts are named draw nodes; the ones that move carry `anim` (geom/pose.js).
import { bakeContact } from "../geom/contact.js";
import { Model, finish } from "../geom/kernel.js";
import { poseMatrices } from "../geom/pose.js";
import { MATERIALS } from "./materials.js";
import * as fuselage from "./fuselage.js";
import * as wing from "./wing.js";
import * as tail from "./tail.js";
import * as gear from "./gear.js";
import * as prop from "./prop.js";
import * as engine from "./engine.js";
import * as fittings from "./fittings.js";
import * as panel from "./cockpit/panel.js";
import { forgetSections } from "./lines.js";
import * as controls from "./cockpit/controls.js";
import * as cabin from "./cockpit/cabin.js";

export const MODULES = { fuselage, wing, tail, gear, prop, engine, fittings, panel, controls, cabin };

export function build(o = {}) {
  return attachModel(buildData(o));
}

/** The generators as two halves that share nothing, for two workers: the airframe outside, and all that is seen of the cabin. */
export const HALVES = ["^(fuselage|wing|tail|gear|prop|engine|fittings)$", "^(panel|controls|cabin)$"];
/** The halves' data (buildData with `only`, in HALVES' order) as one build's: the same parts in the same order, to the last bit. */
export function joinHalves(halves) {
  const [a, b] = halves, n = a.parts.length + b.parts.length;
  if (b.charts.length !== 1) throw new Error("the cabin has made a skin chart of its own: joinHalves would have to renumber them");
  return { ...a, parts: [...a.parts, ...b.parts], lights: { ...a.lights, ...b.lights }, meta: { ...a.meta, ...b.meta }, hasArt: a.hasArt || b.hasArt,
    stats: { ...a.stats, vertices: a.stats.vertices + b.stats.vertices, triangles: a.stats.triangles + b.stats.triangles, parts: n, per: { ...a.stats.per, ...b.stats.per }, timing: { ...a.stats.timing, ...b.stats.timing } } };
}

// Only plain data crosses the worker boundary. Animation and the live panel
// atlas must run on the page, using the same parts as the synchronous builder.
export function attachModel(data) {
  if (data.hasArt) data.meta.art = panel.art;
  data.pose = (state = {}) => poseMatrices(data.parts, state.panel ? state : { ...state, panel: panel.panelInputs(state) });
  return data;
}

// Fixed fittings only. Doors carry their own illumination with them. Select the
// receivers by material so printed dials, lamps and moving controls stay clean.
function cabinContact(parts, model) {
  const select = (...names) => parts.filter(p => names.includes(p.name));
  const mats = (...names) => new Set(names.map(name => model.mat(name)));
  const trim = mats("cabWall", "cabHeadliner", "cabTrim", "cabPlastic", "cabVinyl");
  if (model.parts.has("panel")) {
    bakeContact(select("panel", "controlsFixed", "glareshield"), [2, 1, 0], -1,
      [-0.55, 0.55, -0.38, 0.31, 0.62, 0.91], mats("panelPaint", "panelPlate", "bezelBlack"), 0.001);
  }
  if (!model.parts.has("cabin")) return;
  const shell = select("cabin", "cabinTrim", "panel", "glareshield");
  bakeContact(shell, [0, 2, 1], -1, [-1.1, 0.55, -0.55, 0.55, 0.50, 0.76], trim);
  bakeContact(shell, [0, 2, 1], 1, [0.42, 1.1, -0.55, 0.55, 0.08, 0.34], mats("cabGlare"));
  for (const side of [-1, 1]) {
    const range = side < 0 ? [-0.56, -0.30] : [0.30, 0.56];
    bakeContact(shell, [0, 1, 2], -side, [-1.25, 1.08, -0.52, 0.73, ...range], trim);
    bakeContact(select(side < 0 ? "doorLTrim" : "doorRTrim"), [0, 1, 2], -side,
      [-0.48, 0.49, -0.52, 0.56, ...range], trim);
  }
}

export function buildData(o = {}) {
  const only = o.only ? new RegExp(o.only) : null;
  const materials = [...MATERIALS];
  for (const m of Object.values(MODULES)) for (const mat of m.MATERIALS ?? []) { if (materials.some((q) => q.name === mat.name)) throw new Error("duplicate material " + mat.name); materials.push(mat); }
  const model = new Model(materials);
  model.detail = o.detail ?? 1;
  const lights = {}, timing = {}, interior = o.interior ?? "full";
  for (const [name, m] of Object.entries(MODULES)) {
    if (only && !only.test(name)) continue;
    const t0 = Date.now();
    // The distant tier discards every cabin part. Keep its dome light.
    if (name !== "cabin" || interior !== "none") m.generate(model);
    if (m.lights) Object.assign(lights, m.lights(model));
    timing[name] = Date.now() - t0;
  }
  let parts = finish(model);
  if (interior === "full" && (model.parts.has("panel") || model.parts.has("cabin"))) {
    const t0 = Date.now();
    cabinContact(parts, model);
    timing.contact = Date.now() - t0;
  }
  if (interior !== "full") {
    const SHELL = /^(cabin|seat|glareshield|pilot)/;
    parts = parts.filter((p) => p.group !== "interior" || (interior === "shell" && SHELL.test(p.name)));
  }
  const { art, ...meta } = model.meta;
  forgetSections();
  return { parts, materials, charts: model.charts, lights, meta, hasArt: !!art, stats: { ...model.stats(), parts: parts.length, triangles: parts.reduce((n, p) => n + p.indices.length / 3, 0), interior, timing } };
}
