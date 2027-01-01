// The region about the aircraft (renderer.js opts.country): the baked one it began in, then squares made on the way (data/made.js). Fetched when the
// flight's first picture is long there. The renderer hands over what it holds; what it draws with is changed between two frames.
import { job, prepareAsset } from "../../gfx/jobs.js";
import { loadHeroWorld, madeWorld } from "./data/world.js";
import { squareAt, SIDE, STEP, HOUR } from "./data/region.js";
import { terrainMaps } from "./terrain-maps.js";
import { canopyBytes } from "./veg/place.js";
import { loadPlaced } from "./data/objects.js";
import { makeFrame, setOrigin } from "./data/frame.js";
import { WITHOUT } from "./fit.js";

const RAD = Math.PI / 180;
/** The square made on the way (data/made.js) is moved once the aircraft is this many blocks from its middle. */
const DRIFT = 11;
/** Whether the aircraft has gone far enough from the middle for another square. */
export const left = (q, lat, lon) => Math.abs(lat * HOUR - q.south - SIDE / 2) > DRIFT * STEP || Math.abs(lon * HOUR - q.west - SIDE / 2) > DRIFT * STEP;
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

/** The far field's textures with all their layers (`make`), the two a region holds copied over from the old ones, which are given back (globe.js grow). */
function moreLayers(device, old, make) {
  const enc = device.createCommandEncoder(), out = old.map((t) => {
    const n = make(t);
    for (let m = 0; m < t.mipLevelCount; m++) enc.copyTextureToTexture({ texture: t, mipLevel: m }, { texture: n, mipLevel: m }, [Math.max(1, t.width >> m), Math.max(1, t.height >> m), 2]);
    return n;
  });
  device.queue.submit([enc.finish()]); for (const t of old) t.destroy();
  return out;
}

/**
 * `slide(texture, from, to)`: a map over the region (x0, z0, 1/width, 1/depth in W) redrawn for where the region is now, what lies past the old one's edge as the edge
 * was. For what takes many frames to work out again and should not go missing meanwhile.
 */
function createSlide(device) {
  const pipes = new Map(), ub = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const code = "@group(0) @binding(0) var<uniform> m: vec4f; @group(0) @binding(1) var t: texture_2d<f32>; @group(0) @binding(2) var s: sampler;\n" +
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); }\n" +
    "@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { return textureSampleLevel(t, s, p.xy / vec2f(textureDimensions(t)) * m.zw + m.xy, 0.0); }";
  const module = device.createShaderModule({ label: "slide", code });
  return (texture, from, to) => {
    const { format, width, height } = texture;
    if (!pipes.has(format)) pipes.set(format, device.createRenderPipeline({ label: "slide", layout: "auto", vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list" } }));
    const pipe = pipes.get(format), copy = device.createTexture({ label: "slide", format, size: [width, height], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeBuffer(ub, 0, new Float32Array([(to[0] - from[0]) * from[2], (to[1] - from[1]) * from[3], from[2] / to[2], from[3] / to[3]]));
    const enc = device.createCommandEncoder({ label: "slide" });
    enc.copyTextureToTexture({ texture }, { texture: copy }, [width, height]);
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: "load", storeOp: "store" }] });
    pass.setPipeline(pipe); pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: copy.createView() }, { binding: 2, resource: lin }] }));
    pass.draw(3); pass.end(); device.queue.submit([enc.finish()]); copy.destroy();
  };
}

/** rebuilding(), eyeNow(): the renderer's, as they are; cut(): drop the picture's history; dropped(): the region's own parts are gone; arrived(fresh): other things stand, `fresh` if
 *  some of them have never been drawn. parts, caughtUp: what is coming in, for a report of a failure, and when the chip has drawn it (gpu.js). */
export function createFollow({ world, frame, opts, base, MODS, terrain, clouds, objects, objectOpts, jobs, join, device, Q, rebuilding, eyeNow, cut, dropped, arrived, parts, caughtUp }) {
  const HOME = { ...world.manifest.terrain }, KM = 1 / 111.32, START = { at: world.made ? [world.manifest.airports[0].lat, world.manifest.airports[0].lon] : [frame.lat0, frame.lon0] };
  /** How far (km) a place is inside the baked region's edge; negative outside. */
  const inside = (lat, lon) => Math.min(lat - HOME.south, HOME.north - lat, (lon - HOME.west) * Math.cos(lat * RAD), (HOME.east - lon) * Math.cos(lat * RAD)) / KM;
  /** `into`, an object others hold, becomes `from`. */
  const become = (into, from) => { for (const k of Object.keys(into)) if (!(k in from)) delete into[k]; return Object.assign(into, from); };
  const slide = createSlide(device); let coming = false, held = false, tryAgain = 0;
  /**
   * Per frame: the land the parts draw goes with the aircraft. A baked region is left 2 km before its edge, where its woods end in
   * front of the eye, and its roads, houses and photograph are let go of: a phone holds one place at a time. Coming back, they are brought again 5 km inside.
   */
  function follow(lat, lon, now) {
    if (coming || now < tryAgain) return;
    if ((held = rebuilding())) return;      // (looked at again with the next frame: a page that stands still has to draw one)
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
      parts.add("land"); land(next, maps, woods, to, swap);
      if (want.home) await comeHome();
      await caughtUp();
    })().catch((e) => { tryAgain = now + 10000; console.warn("the land ahead did not come:", e); }).finally(() => { coming = false; parts.delete("land"); });
  }
  /** Between two frames: the world is `next`, and W's origin that of `to`, if given (`swap`: then the country's airport goes with it). */
  function land(next, maps, woods, to, swap) {
    const was = world.made ? { i0: world.canopy.i0, j0: world.canopy.j0 } : null, surface = MODS.find((m) => m.leave), veg = MODS.find((m) => m.setRegion);
    for (const k of ["terrain", "fine", "canopy", "landcover", "water", "imagery"]) become(world[k], next[k]);
    world.made = next.made && { ...next.made, maps: null, woods: null }; world.surveyed = next.surveyed; world.city = next.city;
    if (next.made && !was) { surface?.leave(); dropped(); terrain.dropPhoto(); }
    let moved = null, fresh = !was || !next.made;
    if (to) {
      const eye = eyeNow() ?? [0, 0, 0]; moved = moveOrigin(frame, to.lat0, to.lon0);
      clouds.slide(moved.x(eye[0]) - eye[0], moved.z(eye[2]) - eye[2]); if (swap?.()) fresh = true; cut();
    }
    terrain.setRegion(maps, moved, { moreLayers, slide }); veg?.setRegion(woods, was, moved);
    arrived(fresh);      // the shadows' kept cascades are drawn again
  }
  async function comeHome() {
    await terrain.loadImagery();
    const surface = MODS.find((m) => m.enter), rest = () => new Promise((r) => setTimeout(r, 0)), o = WITHOUT.has("objects") ? {} : await loadPlaced(base, world, ["trees", "buildings", "roads"], objectOpts);
    objects.trees = o.trees; objects.buildings = o.buildings; objects.roads = o.roads;
    objects.airport = (await loadPlaced(base, world, ["airport"], { ...objectOpts, maxTexture: Math.min(8192, device.limits.maxTextureDimension2D) })).airport;
    const part = jobs.find((q) => q.name === "surface");
    if (!WITHOUT.has("surface")) await surface?.enter(part?.prepare({ world, frame, Q, wind: opts.page?.wind }), join, rest);
  }
  return Object.assign(follow, { /** Whether other land is on its way, or nobody could look yet. */ coming: () => coming || held });
}
