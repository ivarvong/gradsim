// Shared Hi-Z: a max-distance pyramid of the frame's depth, for occlusion culling in the next frame (renderer.js
// builds it after the G-buffer; modules get it as ctx.hiz and test spheres with HIZ_WGSL's hizVisible).
//
// Depth is reversed-Z, infinite far (depth = near / view distance): the FARTHEST surface in a texel's footprint is the
// SMALLEST depth, so each level keeps the minimum of the level below (Greene, Kass and Miller 1993, "Hierarchical
// Z-buffer visibility"; the GPU form after Hill and Collin 2011, "Practical, dynamic visibility for games", GPU Pro 2:
// test a bounding sphere's screen rectangle at the mip where it spans at most 2x2 texels). The pyramid is of frame N
// and is used while culling for frame N+1 with frame N's own matrix (its uniform travels with it), so a camera that
// moved sees last frame's occluders: what just came into view behind a moving edge can be culled for one frame (the
// sphere is tested where it was relative to the last camera, and anything outside last frame's view is visible).
//
// Level 0 is half the render size (ceil); a texel of level k covers 2^(k+1) render pixels. Odd sizes take the extra
// row or column into the last texel, so every level is conservative (no surface's footprint is lost).
import { EARTH_R } from "./data/frame.js";
import { tex } from "./gpu.js";

/** Bind in a module's compute pass: hizT (texture_2d<f32>, every mip; r32float is unfilterable: textureLoad only) and
 *  hizU (uniform, 96 bytes). Then `hizVisible(centreW, radius)` with the sphere in W. */
export const HIZ_WGSL = (group, tBinding, uBinding) => /* wgsl */`
struct HiZU {
  vp: mat4x4f,     // the depth's frame: camera-relative curved -> clip, unjittered
  eye: vec4f,      // that frame's camera in W; w = near (m)
  size: vec4f,     // level-0 w, h; levels; 1 once a pyramid exists (0: everything is visible)
}
@group(${group}) @binding(${tBinding}) var hizT: texture_2d<f32>;
@group(${group}) @binding(${uBinding}) var<uniform> hizU: HiZU;
/** False only when the sphere (centre in W, radius m) lies wholly behind what the depth's frame saw. */
fn hizVisible(c: vec3f, r: f32) -> bool {
  if (hizU.size.w < 0.5) { return true; }
  var rel = c - hizU.eye.xyz;
  let d2 = dot(rel.xz, rel.xz);
  if (d2 > 4.0e8) { return true; }                      // past 20 km the curve is no longer the parabola: don't guess
  rel.y -= d2 / (2.0 * ${EARTH_R.toFixed(1)});
  let cp = hizU.vp * vec4f(rel, 1.0);
  let near = hizU.eye.w;
  if (cp.w - r < near * 2.0) { return true; }            // touches the near plane or behind: no rectangle
  let ndc = cp.xy / cp.w;
  // Conservative half extent in NDC: r / (w - r) times the projection's scale on each axis.
  let ext = vec2f(length(vec3f(hizU.vp[0][0], hizU.vp[1][0], hizU.vp[2][0])), length(vec3f(hizU.vp[0][1], hizU.vp[1][1], hizU.vp[2][1]))) * r / (cp.w - r);
  let lo = ndc - ext; let hi = ndc + ext;
  if (any(lo < vec2f(-1.0)) || any(hi > vec2f(1.0))) { return true; }   // not wholly inside that frame's view
  // NDC -> level-0 texels (y down).
  let s0 = hizU.size.xy;
  let a = vec2f(lo.x * 0.5 + 0.5, 0.5 - hi.y * 0.5) * s0;
  let b = vec2f(hi.x * 0.5 + 0.5, 0.5 - lo.y * 0.5) * s0;
  let span = max(b.x - a.x, b.y - a.y);
  let lvl = clamp(i32(ceil(log2(max(span, 1.0)))), 0, i32(hizU.size.z) - 1);
  let sc = 1.0 / f32(1 << u32(lvl));
  let dim = vec2i(textureDimensions(hizT, lvl)) - 1;
  let p0 = clamp(vec2i(floor(a * sc)), vec2i(0), dim);
  let p1 = clamp(vec2i(floor(b * sc)), vec2i(0), dim);
  var far = textureLoad(hizT, p0, lvl).r;
  far = min(far, textureLoad(hizT, vec2i(p1.x, p0.y), lvl).r);
  far = min(far, textureLoad(hizT, vec2i(p0.x, p1.y), lvl).r);
  far = min(far, textureLoad(hizT, p1, lvl).r);
  // The sphere's nearest point as reversed-Z depth; it is hidden when even that is farther than the farthest occluder.
  let nearest = near / (cp.w - r);
  return nearest >= far;
}`;

const REDUCE = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let d = textureDimensions(dst); if (id.x >= d.x || id.y >= d.y) { return; }
  let s = vec2i(textureDimensions(src)); let p = vec2i(id.xy) * 2;
  // The last texel takes the odd row / column too.
  let ex = select(1, 2, p.x + 2 == s.x - 1); let ey = select(1, 2, p.y + 2 == s.y - 1);
  var m = 1e30;
  for (var y = 0; y <= ey; y++) { for (var x = 0; x <= ex; x++) { m = min(m, textureLoad(src, min(p + vec2i(x, y), s - 1), 0).r); } }
  textureStore(dst, id.xy, vec4f(m, 0.0, 0.0, 0.0));
}`;
// Level 0 from the depth attachment itself.
const FIRST = REDUCE.replace("var src: texture_2d<f32>;", "var src: texture_depth_2d;").replace("textureLoad(src, min(p + vec2i(x, y), s - 1), 0).r", "textureLoad(src, min(p + vec2i(x, y), s - 1), 0)");
export const WGSL = { hizReduce: REDUCE, hizFirst: FIRST, hizTest: HIZ_WGSL(0, 0, 1) + "\n@compute @workgroup_size(1) fn main() { _ = hizVisible(vec3f(0.0), 1.0); }" };

export function createHiZ(gpu, { onDemand = false } = {}) {
  const { device } = gpu;
  const pFirst = device.createComputePipeline({ label: "hiz first", layout: "auto", compute: { module: device.createShaderModule({ code: FIRST }), entryPoint: "main" } });
  const pReduce = device.createComputePipeline({ label: "hiz reduce", layout: "auto", compute: { module: device.createShaderModule({ code: REDUCE }), entryPoint: "main" } });
  const ubuf = device.createBuffer({ label: "hiz u", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const U = new Float32Array(24);
  let t = null, view = null, groups = [], size = [1, 1], levels = 1, depthView = null;
  // The flight page builds a pyramid only if a module binds it. The lab
  // still measures the pyramid itself even with every consumer turned off.
  let requested = !onDemand;
  const out = {
    ubuf,
    /** The uniform as last written (vp, eye + near, size): for tests. */
    state: () => U.slice(),
    get view() { requested = true; return view; },
    get size() { return size; }, get levels() { return levels; },
    /** (Re)allocate for a render size and the depth view it reduces. */
    resize(w, h, depth) {
      t?.destroy();
      size = [Math.max(1, Math.ceil(w / 2)), Math.max(1, Math.ceil(h / 2))];
      levels = 1 + Math.floor(Math.log2(Math.max(size[0], size[1])));
      t = tex(gpu, "hiz", "r32float", size[0], size[1], "sw", { mips: levels });
      view = t.createView();
      depthView = depth;
      const mip = (k) => t.createView({ baseMipLevel: k, mipLevelCount: 1 });
      groups = [];
      for (let k = 0; k < levels; k++) {
        const p = k ? pReduce : pFirst;
        groups.push(device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: k ? mip(k - 1) : depthView }, { binding: 1, resource: mip(k) }] }));
      }
      U[23] = 0; device.queue.writeBuffer(ubuf, 0, U);   // no pyramid until the first build
    },
    /** After the G-buffer: reduce this frame's depth; vpNJ and eye are the frame's (camera-relative, unjittered). */
    encode(enc, vpNJ, eye, near, prof) {
      if (!requested || !t) return;
      const cp = enc.beginComputePass({ label: "hiz", timestampWrites: prof?.writes("hiz") });
      for (let k = 0; k < levels; k++) {
        const w = Math.max(1, size[0] >> k), h = Math.max(1, size[1] >> k);
        cp.setPipeline(k ? pReduce : pFirst); cp.setBindGroup(0, groups[k]);
        cp.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      }
      cp.end();
      U.set(vpNJ, 0); U.set([eye[0], eye[1], eye[2], near], 16); U.set([size[0], size[1], levels, 1], 20);
      device.queue.writeBuffer(ubuf, 0, U);
    },
  };
  return out;
}
