// The ground as materials (the world's `ground` part). The drawing is terrain.js's (the terrain is one draw); this part
// gives it what it needs and keeps it fed each frame:
//   the photograph's 0.6 m pyramid    data/ground.json -> { index, dir } (bake/ground.py's KTX2 tiles), streamed
//   the material map                  data/materials.json -> { index, dir } (bake/world_materials.py), streamed beside it
//   the material table                baked/ground-classes.json (ground-data.js), with the bake's measured colours
//   the generated detail tiles        ground-detail.js
//   parking lots and painted stalls   baked/parking.json (bake/world_parking.py), parking.js
//   the scenario                      shared.env: wet, puddles, season; shared.fields.water: the bed under the water
// Each is optional: with no baked data the terrain draws the old imagery with the generated materials chosen from the
// photograph's colour; with ?noworld=ground it draws as it did before the materials (photo and noise).
//
// What it gives the other parts: shared.ground = { classes, index, reader (createCoverReader: the material at a point,
// on the CPU), season() }.
import { loadClasses, materialTable, seasonOf, createCoverReader } from "./ground-data.js";
import { createDetail, DETAIL, WGSL as DETAIL_WGSL } from "./ground-detail.js";
import { ktx2Source, pngSource } from "./ground-tiles.js";
import { loadParking } from "./parking.js";

export const WGSL = { ...DETAIL_WGSL };

export default async function ground(ctx, shared) {
  const { terrain, gpu, mipper, Q } = ctx;
  if (!terrain?.attach) return null;
  const data = shared.data;
  const json = async (u) => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
  const classes = await loadClasses();
  const detail = await createDetail(gpu, mipper);
  const att = { detail, cracksLayer: DETAIL.indexOf("cracks"), tier: Q.get("q") === "high" ? 1 : 0 };
  const info = { photo: "webp (old imagery)", materials: "none" };
  let index = null, reader = null;
  const gp = Q.get("photo06") === "0" || !data ? null : await json(data + "ground.json");
  if (gp) { try { att.photo = await ktx2Source(gpu, data + gp.index, data + gp.dir); info.photo = gp.dir + " " + att.photo.format; } catch (e) { console.warn("world/ground: no 0.6 m pyramid:", e); } }
  // The material map describes the photograph it was baked from: without that photograph it would relight the wrong shadows.
  const mp = att.photo && Q.get("mats") !== "0" ? await json(data + "materials.json") : null;
  if (mp) { try { att.materials = await pngSource(data + mp.index, data + mp.dir); index = att.materials.index; info.materials = mp.dir; reader = createCoverReader(index, data + mp.dir, terrain.bounds, classes); } catch (e) { console.warn("world/ground: no material map:", e); } }
  att.table = materialTable(classes, index?.class_stats ?? null);
  // Painted parking stalls (parking.js; ?parking=0 leaves them out). They sit on the material map's asphalt.
  if (Q.get("parking") !== "0" && ctx.frame && ctx.world?.surveyed !== false) {
    try { att.parking = await loadParking(gpu, ctx.frame, terrain.bounds, undefined, ctx.turn); info.parking = att.parking?.stats ?? "none"; } catch (e) { console.warn("world/ground: no parking:", e); }
  }
  terrain.attach(att);
  let waterOn = false;
  shared.ground = { classes, index, reader, season: () => seasonOf(shared.env.season, shared.env.snow ?? 0) };
  return {
    update(st) {
      const env = shared.env, s = seasonOf(env.season, env.snow ?? 0);
      terrain.setEnv({ wet: env.wet, puddles: env.puddles, season: [s.lush, s.dormant, s.autumn, s.snow], time: env.time });
      const h = shared.targets?.h ?? 1600, tanY = st.cam.tanY ?? Math.tan((st.cam.fov ?? 0.7) / 2);
      // st.planes stand at the eye (renderer.js planesOf); the tiles are asked for in W. In a city 20 km from W's origin no tile finer than
      // level 2 ever passed, and every street and roof was drawn from 40 m texels. (At an airport the eye is near the origin and the mistake
      // drops only some of them: left as it is there until its pictures are looked at again.)
      const e = st.cam.eye, planes = ctx.world?.city ? st.planes.map((p) => [p[0], p[1], p[2], p[3] - (p[0] * e[0] + p[1] * e[1] + p[2] * e[2])]) : st.planes;
      terrain.setView({ eye: e, pixel: 2 * tanY / h, planes });
      // The bed: only when the water part is there to draw the surface over it.
      const want = !!(shared.parts.water && shared.fields.water?.view);
      if (want !== waterOn) { waterOn = want; terrain.setWaterField(want ? shared.fields.water : null); }
    },
    get stats() { return { ...info, ...terrain.stats(), water: waterOn }; },
  };
}
