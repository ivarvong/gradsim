// Build the SR-71A: run every generator into one Model and finish it. Pure and synchronous (node and browser), the
// same contract as c172/build.js (`seat`: with the cockpit, which is always whole):
//   build({ detail = 1, seat = detail >= 1, only = null }) -> { parts, materials, charts, lights, meta, pose(state) -> { part: mat4 }, stats }
//
// Every part's vertices carry a ZONE in their spare id byte (ids[k * 4 + 3]): what the shading treats as one surface
// family (the lab's sr71 shader and, through `liveryZone`, the hero renderer): see ZONE.
import { Model, finish } from "../geom/kernel.js";
import { poseMatrices } from "../geom/pose.js";
import { MATERIALS } from "./materials.js";
import * as body from "./body.js";
import * as nacelle from "./nacelle.js";
import * as tail from "./tail.js";
import * as gear from "./gear.js";
import * as canopy from "./canopy.js";
import * as cockpit from "./cockpit.js";
import * as chute from "./chute.js";
import { drawMarkings } from "./livery.js";
import { FIT } from "../../fit.js";

export const MODULES = { body, nacelle, tail, gear, canopy, cockpit, chute };
export const ZONE = { body: 0, wing: 1, nacelle: 2, fin: 3, gear: 4, canopy: 5, spike: 6 };
const zoneOf = (name) => (/^(elevon)/.test(name) ? ZONE.wing : /^nacelle/.test(name) ? ZONE.nacelle : /^spike/.test(name) ? ZONE.spike : /^(finStub|rudder)/.test(name) ? ZONE.fin : /^gear/.test(name) ? ZONE.gear : /^(canopy|windscreen)/.test(name) ? ZONE.canopy : ZONE.body);

export function build(o = {}) { return attachModel(buildData(o)); }

/** Only plain data crosses the worker boundary (gfx/jobkinds.js "sr71"): the pose and the markings' atlas are the page's. */
export function attachModel(data) {
  // The atlas: the markings (livery.js) and the cockpit's faces (cockpit.js), drawn on first use. The lab binds it as its
  // art texture; the hero renderer's index.js hands meta.art() to setArt(), whose `update` redraws the live cell.
  let atlas = null;
  data.meta.art = () => ({ canvas: atlas ??= cockpit.drawArt(drawMarkings(FIT.artSr71)), update: cockpit.liveArt(FIT.artSr71) });
  // state.dials: the instruments' readings, in the cockpit view only (renderer.js sr71State).
  data.pose = (state) => poseMatrices(data.parts, state.dials ? { ...state, dial: cockpit.dialAngles(state.dials) } : state);
  return data;
}

export function buildData(o = {}) {
  const only = o.only ? new RegExp(o.only) : null;
  const materials = [...MATERIALS];
  for (const m of Object.values(MODULES)) for (const mat of m.MATERIALS ?? []) { if (materials.some((q) => q.name === mat.name)) throw new Error("duplicate material " + mat.name); materials.push(mat); }
  const model = new Model(materials);
  model.detail = o.detail ?? 1; model.seat = o.seat ?? model.detail >= 1;
  const lights = {}, timing = {};
  for (const [name, m] of Object.entries(MODULES)) {
    if (only && !only.test(name)) continue;
    const t0 = Date.now();
    // The cockpit is an arm's length away on any screen: whole, whatever the airframe's detail.
    const D = model.detail; if (m === cockpit) model.detail = 1;
    m.generate(model);
    model.detail = D;
    if (m.lights) Object.assign(lights, m.lights(model));
    timing[name] = Date.now() - t0;
  }
  const parts = finish(model);
  for (const p of parts) { const z = zoneOf(p.name); p.liveryZone = z; for (let k = 3; k < p.ids.length; k += 4) p.ids[k] = z; }
  return { parts, materials, charts: model.charts, lights, meta: model.meta, stats: { ...model.stats(), parts: parts.length, triangles: parts.reduce((n, p) => n + p.indices.length / 3, 0), timing } };
}
