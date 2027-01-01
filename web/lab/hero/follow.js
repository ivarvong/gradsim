// The region about the aircraft (renderer.js opts.country): the baked one it began in, then squares made on the way (data/made.js). Fetched when the
// flight's first picture is long there. The renderer hands over what it holds; what it draws with is changed between two frames.
import { job, prepareAsset } from "../../gfx/jobs.js";
import { loadHeroWorld, madeWorld } from "./data/world.js";
import { squareAt, left, SIDE } from "./data/region.js";
import { terrainMaps } from "./terrain-maps.js";
import { canopyBytes } from "./veg/place.js";
import { loadPlaced } from "./data/objects.js";
import { makeFrame, setOrigin } from "./data/frame.js";

const RAD = Math.PI / 180;
/**
 * The world's origin goes to (lat0, lon0): `frame`, which the modules share, becomes that place's. What is drawn lies on a flat chart that is true at its
 * origin: two degrees of latitude away a mile east is two per cent too long on it, and a runway points half a degree wrong. Answers how a place in the old
 * W is written in the new one: x' = x * kx + dx, z' = z * kz + dz.
 */
export function moveOrigin(frame, lat0, lon0) {
  const was = { ...frame }; Object.assign(frame, setOrigin(makeFrame(lat0, lon0)));
  const kx = frame.mEast / was.mEast, kz = frame.mNorth / was.mNorth, dx = (was.lon0 - lon0) * frame.mEast, dz = -(was.lat0 - lat0) * frame.mNorth;
  return { kx, kz, dx, dz, x: (v) => v * kx + dx, z: (v) => v * kz + dz, /** A map's place, [x0, z0, 1 / width, 1 / depth]. */ rect: (r) => [r[0] * kx + dx, r[1] * kz + dz, r[2] / kx, r[3] / kz] };
}
/** rebuilding(), eyeNow(): the renderer's, as they are; cut(): drop the picture's history; dropped(): the region's own parts are gone; arrived(): other things stand. */
export function createFollow({ world, frame, opts, base, MODS, terrain, clouds, objects, objectOpts, jobs, join, device, Q, rebuilding, eyeNow, cut, dropped, arrived }) {
  const HOME = { ...world.manifest.terrain }, KM = 1 / 111.32, START = { at: world.made ? [world.manifest.airports[0].lat, world.manifest.airports[0].lon] : [frame.lat0, frame.lon0] };
  /** How far (km) a place is inside the baked region's edge; negative outside. */
  const inside = (lat, lon) => Math.min(lat - HOME.south, HOME.north - lat, (lon - HOME.west) * Math.cos(lat * RAD), (HOME.east - lon) * Math.cos(lat * RAD)) / KM;
  /** `into`, an object others hold, becomes `from`. */
  const become = (into, from) => { for (const k of Object.keys(into)) if (!(k in from)) delete into[k]; return Object.assign(into, from); };
  let coming = false, tryAgain = 0;
  /**
   * Per frame: the land the parts draw goes with the aircraft. A baked region is left 2 km before its edge, where its woods end in
   * front of the eye, and its roads, houses and photograph are let go of: a phone holds one place at a time. Coming back, they are brought again 5 km inside.
   */
  function follow(lat, lon, now) {
    if (coming || rebuilding() || now < tryAgain) return;
    const deep = inside(lat, lon), home = deep > 5, square = world.made;
    if (square ? !home && !left(square, lat, lon) : deep > 2) return;
    coming = true;
    const astray = frame.lat0 !== START.at[0] || frame.lon0 !== START.at[1], want = home && square && !astray ? { home } : squareAt(lat, lon);
    // W's origin goes along, every 40 km, so that what is drawn stays true on its flat chart. The region has its own, taken up in one square before it.
    const off = Math.hypot(lat - frame.lat0, (lon - frame.lon0) * Math.cos(lat * RAD)) / KM, at = home && square ? astray && START.at : square && off > 40 ? [(want.south + SIDE / 2) / 3600, (want.west + SIDE / 2) / 3600] : null;
    const to = at && (at[0] !== frame.lat0 || at[1] !== frame.lon0) ? makeFrame(...at) : null;
    (async () => {
      const next = want.home ? await loadHeroWorld(base, { month: opts.month, root: opts.root, frame, far: false, photo: world.farfield.manifest.photo })
        : await job("made", [{ country: opts.country, ...want, origin: at || [frame.lat0, frame.lon0] }]).then((q) => q && madeWorld(q, frame));
      if (!next) { tryAgain = now + 20000; return; }      // not made yet, there: the far field alone, as before
      const maps = next.made?.maps ?? await prepareAsset("terrain", (({ geoidAt, ...terrain }) => ({ terrain, fine: next.fine, canopy: next.canopy }))(next.terrain)) ?? terrainMaps(next), woods = next.made?.woods ?? await canopyBytes(next.canopy);
      const swap = to && await MODS.find((m) => m.leave)?.shared.parts.country?.ahead(to);
      while (rebuilding()) await new Promise((r) => setTimeout(r, 4));
      land(next, maps, woods, to, swap);
      if (want.home) await comeHome();
    })().catch((e) => { tryAgain = now + 10000; console.warn("the land ahead did not come:", e); }).finally(() => { coming = false; });
  }
  /** Between two frames: the world is `next`, and W's origin that of `to`, if given (`swap`: then the country's airport goes with it). */
  function land(next, maps, woods, to, swap) {
    const was = world.made ? { i0: world.canopy.i0, j0: world.canopy.j0 } : null, surface = MODS.find((m) => m.leave), veg = MODS.find((m) => m.setRegion);
    for (const k of ["terrain", "fine", "canopy", "landcover", "water", "imagery"]) become(world[k], next[k]);
    world.made = next.made && { ...next.made, maps: null, woods: null }; world.surveyed = next.surveyed; world.city = next.city;
    if (next.made && !was) { surface?.leave(); dropped(); terrain.dropPhoto(); }
    let moved = null;
    if (to) {
      const eye = eyeNow() ?? [0, 0, 0]; moved = moveOrigin(frame, to.lat0, to.lon0);
      clouds.slide(moved.x(eye[0]) - eye[0], moved.z(eye[2]) - eye[2]); swap?.(); cut();
    }
    terrain.setRegion(maps, moved); veg?.setRegion(woods, was, moved);
    arrived();      // the shadows' kept cascades are drawn again
  }
  async function comeHome() {
    await terrain.loadImagery();
    const surface = MODS.find((m) => m.enter), rest = () => new Promise((r) => setTimeout(r, 0)), o = await loadPlaced(base, world, ["trees", "buildings", "roads"], objectOpts);
    objects.trees = o.trees; objects.buildings = o.buildings; objects.roads = o.roads;
    objects.airport = (await loadPlaced(base, world, ["airport"], { ...objectOpts, maxTexture: Math.min(8192, device.limits.maxTextureDimension2D) })).airport;
    const part = jobs.find((q) => q.name === "surface");
    await surface?.enter(part?.prepare({ world, frame, Q, wind: opts.page?.wind }), join, rest);
  }
  return follow;
}
