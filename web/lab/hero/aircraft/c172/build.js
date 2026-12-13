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
import * as controls from "./cockpit/controls.js";
import * as cabin from "./cockpit/cabin.js";

export const MODULES = { fuselage, wing, tail, gear, prop, engine, fittings, panel, controls, cabin };

export function build(o = {}) {
  const only = o.only ? new RegExp(o.only) : null;
  const materials = [...MATERIALS];
  for (const m of Object.values(MODULES)) for (const mat of m.MATERIALS ?? []) { if (materials.some((q) => q.name === mat.name)) throw new Error("duplicate material " + mat.name); materials.push(mat); }
  const model = new Model(materials);
  model.detail = o.detail ?? 1;
  const lights = {}, timing = {};
  for (const [name, m] of Object.entries(MODULES)) {
    if (only && !only.test(name)) continue;
    const t0 = Date.now();
    m.generate(model);
    if (m.lights) Object.assign(lights, m.lights(model));
    timing[name] = Date.now() - t0;
  }
  let parts = finish(model);
  const interior = o.interior ?? "full";
  if (interior !== "full") {
    const SHELL = /^(cabin|seat|glareshield|pilot)/;
    parts = parts.filter((p) => p.group !== "interior" || (interior === "shell" && SHELL.test(p.name)));
  }
  return { parts, materials, charts: model.charts, lights, meta: model.meta, pose: (state) => poseMatrices(parts, state), stats: { ...model.stats(), parts: parts.length, triangles: parts.reduce((n, p) => n + p.indices.length / 3, 0), interior, timing } };
}
