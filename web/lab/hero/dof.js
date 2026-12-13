// Depth of field: a thin-lens circle of confusion from the scene depth, gathered at half resolution with separate
// far and near fields, composited at output resolution. It runs after TAA (on the resolved, output-resolution HDR)
// and before bloom and the display transform, so highlights spread into bokeh discs in linear HDR and then bloom.
//
// The lens. Focal length f, f-number N (aperture diameter A = f / N), focused at distance s; a point at distance d
// images as a disc of diameter c = A f / (s - f) * |d - s| / d on the sensor. With the depth buffer's reversed-Z,
// infinite far plane (depth = near / d, sky = 0) that is LINEAR in depth:
//     coc(depth) = cocInf - cocSlope * depth,   cocInf = K,  cocSlope = K s / near,  K = A f / (s - f) / 2 / sensorH * outH
// a signed radius in output pixels: positive behind the focus plane (the sky reads cocInf, with no special case),
// negative in front. photo.js supplies f, N, s and the sensor height the frame is cropped from (full frame, 36 x 24 mm).
//
// Passes (names as the profiler sees them):
//   dof-pre     half resolution: colour (2 x 2 box) and the signed CoC of the NEAREST depth in the 4 x 4 render texels
//               about the pixel. Taking the nearest depth keeps every half-res pixel that touches an in-focus
//               foreground out of the far field (weight 0 there), which is what stops the aircraft's colour haloing
//               into the blurred background. Then two tiny passes: the largest near CoC per 8 x 8 tile, dilated by its
//               own reach, so pixels outside a near object's silhouette know to gather it.
//   dof-gather  half resolution, two targets, 81 taps each on a disc (or hexagon) of the kernel's radius, point
//               sampled (bilinear taps would mix CoC across a silhouette). Scatter-as-gather: a tap contributes if its
//               own disc reaches the centre, weighted by 1 / its disc area (energy conserving: a bright point becomes
//               a disc of its own CoC). Far: kernel = the pixel's own far CoC; stored premultiplied by a validity (0 on
//               in-focus pixels). Near: kernel = the tile's dilated near CoC; stored premultiplied by coverage.
//   dof-fill    half resolution: a 3 x 3 tent at half the tap spacing, which closes the gaps between the gather's taps
//               (a small light becomes a filled disc instead of 81 dots).
//   dof-comp    output resolution: sharp where the (3 x 3 nearest-depth) CoC is under half a pixel, the far field by
//               validity-weighted bilinear elsewhere (so no in-focus colour is interpolated in), the near field over.
// Cost when off: nothing; post.js skips every pass and the textures are not allocated until first use.
//
// Known limits: the depth is this frame's jittered, un-resolved depth while the colour is TAA's, so a silhouette's CoC
// can move by a render texel frame to frame (the nearest-depth dilation hides most of it in stills); nothing is known
// behind a blurred near object (its edge is faded over the sharp image, the usual approximation); the forward pass's
// sprites, glass and propeller disc write no depth and take the CoC of what is behind them.
import { fullscreenPipeline, tex } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";

const RINGS = 4, TAPS = 1 + 4 * RINGS * (RINGS + 1);   // 81: rings of 8 k taps at radius k / RINGS, uniform in area
const TILE = 8;

/** The kernel on the unit disc, as a WGSL constant array; the aperture's polygon is applied per tap in the shader. */
function kernels() {
  const c = ["vec2f(0.0, 0.0)"];
  for (let k = 1; k <= RINGS; k++) {
    const n = 8 * k, r = k / RINGS;
    for (let j = 0; j < n; j++) {
      const a = (j + (k % 2) * 0.5) / n * 2 * Math.PI;
      c.push(`vec2f(${(Math.cos(a) * r).toFixed(5)}, ${(Math.sin(a) * r).toFixed(5)})`);
    }
  }
  return `const TAPS: i32 = ${TAPS};\nconst KC = array<vec2f, ${TAPS}>(${c.join(", ")});\n`;
}

const DOF_WGSL = /* wgsl */`
struct Dof {
  a: vec4f,   // cocInf, cocSlope (output pixels of radius), largest radius (output pixels), aperture blades (0 round)
  b: vec4f,   // cos and sin of the aperture's rotation, debug view (1 = the CoC, 2 = the far field, 3 = the near field), blade roundness
}
/** Signed CoC radius in output pixels at a depth-buffer value: positive behind focus, negative in front. */
fn cocOf(D: Dof, depth: f32) -> f32 { return clamp(D.a.x - D.a.y * depth, -D.a.z, D.a.z); }
`;

const PRE_FS = FRAME_WGSL + DOF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> D: Dof;
@group(0) @binding(2) var colT: texture_2d<f32>;
@group(0) @binding(3) var depthT: texture_depth_2d;
@group(0) @binding(4) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  // The nearest depth in the 4 x 4 render texels about this pixel's centre (this frame's jitter removed, as TAA does).
  let rsize = vec2i(F.res.xy);
  let base = vec2i(floor((i.uv + F.jitter.xy) * F.res.xy - 0.5)) - 1;
  var dmax = 0.0;
  for (var y = 0; y < 4; y++) { for (var x = 0; x < 4; x++) {
    dmax = max(dmax, textureLoad(depthT, clamp(base + vec2i(x, y), vec2i(0), rsize - 1), 0));
  } }
  // One bilinear tap at the centre of a 2 x 2 block of output pixels is their box average. CoC in half-res pixels.
  let c = max(textureSampleLevel(colT, lin, i.uv, 0.0).rgb, vec3f(0.0));
  return vec4f(c, cocOf(D, dmax) * 0.5);
}`;

const TILE_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
/** The largest near CoC (half-res pixels) in each ${TILE} x ${TILE} block of the prefiltered image. */
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(src));
  let base = vec2i(i.pos.xy) * ${TILE};
  var m = 0.0;
  for (var y = 0; y < ${TILE}; y++) { for (var x = 0; x < ${TILE}; x++) {
    m = max(m, -textureLoad(src, min(base + vec2i(x, y), size - 1), 0).a);
  } }
  return vec4f(m, 0.0, 0.0, 1.0);
}
/** Dilation: a tile takes a neighbour's near CoC if that CoC reaches it. */
@fragment fn fsDilate(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(src));
  let p = vec2i(i.pos.xy);
  var m = 0.0;
  for (var y = -3; y <= 3; y++) { for (var x = -3; x <= 3; x++) {
    let q = p + vec2i(x, y);
    if (any(q < vec2i(0)) || any(q >= size)) { continue; }
    let v = textureLoad(src, q, 0).r;
    // The least distance between the two tiles' pixels (conservative on the diagonals).
    let gap = f32(max(max(abs(x), abs(y)) - 1, 0)) * ${TILE}.0;
    if (v > gap) { m = max(m, v); }
  } }
  return vec4f(m, 0.0, 0.0, 1.0);
}`;

const GATHER_FS = FRAME_WGSL + DOF_WGSL + kernels() + /* wgsl */`
@group(0) @binding(0) var<uniform> D: Dof;
@group(0) @binding(1) var preT: texture_2d<f32>;
@group(0) @binding(2) var tileT: texture_2d<f32>;
@group(0) @binding(3) var lin: sampler;
struct Fields { @location(0) far: vec4f, @location(1) near: vec4f }
// The aperture: an n-bladed polygon (n = D.a.w, circumradius 1, a flat side down before rotation), its sides bowed
// toward the circle by the blades' curvature (D.b.w: 1 a circle). A bokeh disc is the aperture's image, so its shape
// is this polygon at every CoC. Its area is less than the circle's (a pentagon 0.76): the taps move in, and each tap's
// weight (1 / its own disc's area, below) is the circle's, a 5-24 % brightening of polygonal bokeh, as before with
// the hexagon. APPROXIMATION.
fn tap(k: i32) -> vec2f {
  var o = KC[k];
  let n = D.a.w;
  if (n >= 3.0 && k > 0) {
    let s = 2.0 * PI / n;
    let a = atan2(o.y, o.x) + PI * 0.5;
    let e = cos(PI / n) / cos(a - s * floor(a / s) - PI / n);
    o *= mix(e, 1.0, D.b.w);
  }
  return vec2f(o.x * D.b.x - o.y * D.b.y, o.x * D.b.y + o.y * D.b.x);
}
@fragment fn fs(i: FsOut) -> Fields {
  let size = vec2i(textureDimensions(preT));
  let px = vec2i(i.pos.xy);
  let c0 = textureLoad(preT, px, 0);
  var o: Fields;
  // ---- far field: the kernel is this pixel's own disc ----
  let farR = max(c0.a, 0.0);
  let valid = sat(farR * 2.0);
  if (farR > 0.5) {
    var acc = vec4f(0.0);
    for (var k = 0; k < TAPS; k++) {
      let off = tap(k) * farR;
      let s = textureLoad(preT, clamp(px + vec2i(round(off)), vec2i(0), size - 1), 0);
      // The tap's own disc must reach back to this pixel; energy over its area.
      let r = max(s.a, 0.0);
      let w = sat(r - length(off) + 1.0) / max(r * r, 0.25);
      acc += vec4f(s.rgb * w, w);
    }
    o.far = vec4f(acc.rgb / max(acc.w, 1e-6), 1.0) * valid;
  } else {
    o.far = vec4f(c0.rgb, 1.0) * valid;
  }
  // ---- near field: the kernel is the largest near disc that can reach this pixel ----
  let nearR = textureSampleLevel(tileT, lin, i.uv, 0.0).r;
  o.near = vec4f(0.0);
  if (nearR > 0.25) {
    let R = max(nearR, 1.0);
    var acc = vec4f(0.0);
    for (var k = 0; k < TAPS; k++) {
      let off = tap(k) * R;
      let s = textureLoad(preT, clamp(px + vec2i(round(off)), vec2i(0), size - 1), 0);
      let r = max(-s.a, 0.0);
      // Under half a (half-res) pixel of blur is left to the sharp image: this field cannot show it.
      let w = sat(r - length(off) + 1.0) * smoothstep(0.5, 1.5, r) / max(r * r, 0.25);
      acc += vec4f(s.rgb * w, w);
    }
    // Each tap stands for R^2 / TAPS of the kernel's area, in units of pi. Coverage is pushed past one half at the
    // silhouette (nothing is known behind the near object, so its blurred edge is drawn opaque up to it).
    let alpha = sat(acc.w * R * R / f32(TAPS) * 1.6);
    o.near = vec4f(acc.rgb / max(acc.w, 1e-6), 1.0) * alpha;
  }
  return o;
}`;

const FILL_FS = /* wgsl */`
@group(0) @binding(0) var preT: texture_2d<f32>;
@group(0) @binding(1) var tileT: texture_2d<f32>;
@group(0) @binding(2) var farT: texture_2d<f32>;
@group(0) @binding(3) var nearT: texture_2d<f32>;
@group(0) @binding(4) var lin: sampler;
struct Fields { @location(0) far: vec4f, @location(1) near: vec4f }
@fragment fn fs(i: FsOut) -> Fields {
  let t = 1.0 / vec2f(textureDimensions(preT));
  // Half the spacing of the gather's rings (radius / ${RINGS}), and nothing under a pixel.
  // An in-focus pixel (no far field of its own) takes its neighbours' at one texel, so the far field reaches under
  // the silhouette's edge and the composite never has to fall back to the sharp background beside it.
  let own = max(textureLoad(preT, vec2i(i.pos.xy), 0).a, 0.0);
  let fr = select(own / ${RINGS * 2}.0, 1.0, own < 0.5);
  let nr = textureSampleLevel(tileT, lin, i.uv, 0.0).r / ${RINGS * 2}.0;
  var o: Fields;
  o.far = vec4f(0.0); o.near = vec4f(0.0);
  var ws = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let d = vec2f(f32(x), f32(y));
    let w = (2.0 - abs(d.x)) * (2.0 - abs(d.y));
    o.far += textureSampleLevel(farT, lin, i.uv + d * t * fr, 0.0) * w;
    o.near += textureSampleLevel(nearT, lin, i.uv + d * t * nr, 0.0) * w;
    ws += w;
  } }
  o.far /= ws; o.near /= ws;
  return o;
}`;

const COMP_FS = FRAME_WGSL + DOF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> D: Dof;
@group(0) @binding(2) var colT: texture_2d<f32>;
@group(0) @binding(3) var depthT: texture_depth_2d;
@group(0) @binding(4) var farT: texture_2d<f32>;
@group(0) @binding(5) var nearT: texture_2d<f32>;
@group(0) @binding(6) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let sharp = textureLoad(colT, vec2i(i.pos.xy), 0).rgb;
  // The nearest depth in 3 x 3 render texels: an anti-aliased silhouette pixel belongs to the foreground and stays sharp.
  let rsize = vec2i(F.res.xy);
  let c0 = vec2i((i.uv + F.jitter.xy) * F.res.xy);
  var dmax = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    dmax = max(dmax, textureLoad(depthT, clamp(c0 + vec2i(x, y), vec2i(0), rsize - 1), 0));
  } }
  let coc = cocOf(D, dmax);
  let far = textureSampleLevel(farT, lin, i.uv, 0.0);
  let near = textureSampleLevel(nearT, lin, i.uv, 0.0);
  var c = sharp;
  // Far: premultiplied by validity, so dividing gives the average of the valid (out-of-focus) neighbours only.
  let fa = smoothstep(0.5, 2.0, coc) * sat(far.a * 50.0);
  c = mix(c, far.rgb / max(far.a, 1e-4), fa);
  c = c * (1.0 - near.a) + near.rgb;
  if (D.b.z > 0.5) {
    if (D.b.z < 1.5) { let v = coc / max(D.a.z, 1.0); c = mix(vec3f(luma(sharp)) * 0.5, select(vec3f(1.0, 0.25, 0.1), vec3f(0.1, 0.4, 1.0), v > 0.0), sat(abs(v))); }
    else if (D.b.z < 2.5) { c = far.rgb; }
    else { c = near.rgb; }
  }
  return vec4f(max(c, vec3f(0.0)), 1.0);
}`;

const PICK_FS = /* wgsl */`
@group(0) @binding(0) var<uniform> P: vec4f;   // uv, near plane (m), 0
@group(0) @binding(1) var depthT: texture_depth_2d;
/** The view distance (m, along the camera's axis) of the nearest of 3 x 3 depth texels at P.xy; -1 for the sky. */
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(depthT));
  let c = vec2i(P.xy * vec2f(size));
  var d = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { d = max(d, textureLoad(depthT, clamp(c + vec2i(x, y), vec2i(0), size - 1), 0)); } }
  return vec4f(select(-1.0, P.z / d, d > 0.0), 0.0, 0.0, 1.0);
}`;

export const WGSL = { pre: PRE_FS, tile: TILE_FS, gather: GATHER_FS, fill: FILL_FS, comp: COMP_FS, pick: PICK_FS };
export const DOF_PASSES = ["dof-pre", "dof-gather", "dof-fill", "dof-comp"];

/**
 * The lens as the shader wants it. p: { focalMm, N, focus (m; Infinity allowed), sensorH (mm, the height of the sensor
 * area the frame shows), maxFrac (largest CoC radius as a fraction of the frame's height, default 1/40) }, outH: output
 * height in pixels, near: the near plane (m). Returns { cocInf, cocSlope, maxR } in output pixels of radius.
 */
export function lensCoc(p, outH, near) {
  const f = p.focalMm / 1000, A = f / p.N, pxPerM = outH / (p.sensorH / 1000);
  const maxR = (p.maxFrac ?? 1 / 40) * outH;
  if (!Number.isFinite(p.focus) || p.focus > 1e5) return { cocInf: 0, cocSlope: A * f / 2 * pxPerM / near, maxR };   // focused at infinity: K -> 0, K s -> A f / 2
  const s = Math.max(p.focus, f * 1.5), K = A * f / (s - f) / 2 * pxPerM;
  return { cocInf: K, cocSlope: K * s / near, maxR };
}

/** `views`: the two TAA history views (output resolution, the pass's input by `flip`). Textures are made on first use. */
export async function createDof(gpu, frameBuffer, { ow, oh, histViews }) {
  const { device } = gpu;
  const F16 = "rgba16float";
  const hw = Math.ceil(ow / 2), hh = Math.ceil(oh / 2), tw = Math.ceil(hw / TILE), th = Math.ceil(hh / TILE);
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const pPre = await fullscreenPipeline(gpu, "dof pre", PRE_FS, [F16]);
  const pTile = await fullscreenPipeline(gpu, "dof tile", TILE_FS, ["r16float"]);
  const pDilate = await fullscreenPipeline(gpu, "dof dilate", TILE_FS, ["r16float"], { entry: "fsDilate" });
  const pGather = await fullscreenPipeline(gpu, "dof gather", GATHER_FS, [F16, F16]);
  const pFill = await fullscreenPipeline(gpu, "dof fill", FILL_FS, [F16, F16]);
  const pComp = await fullscreenPipeline(gpu, "dof comp", COMP_FS, [F16]);
  const pPick = await fullscreenPipeline(gpu, "dof pick", PICK_FS, ["r32float"]);
  const DU = new Float32Array(8), PU = new Float32Array(4);
  const dbuf = device.createBuffer({ size: DU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pbuf = device.createBuffer({ size: PU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const U = { binding: 0, resource: { buffer: frameBuffer } }, DB = { resource: { buffer: dbuf } };
  let depthView = null, R = null, pick = null;

  function build() {
    const t = { pre: tex(gpu, "dof pre", F16, hw, hh, "rs"), tile0: tex(gpu, "dof tile0", "r16float", tw, th, "rs"), tile1: tex(gpu, "dof tile1", "r16float", tw, th, "rs"),
      far0: tex(gpu, "dof far0", F16, hw, hh, "rs"), near0: tex(gpu, "dof near0", F16, hw, hh, "rs"), far1: tex(gpu, "dof far1", F16, hw, hh, "rs"), near1: tex(gpu, "dof near1", F16, hw, hh, "rs"),
      out: tex(gpu, "dof out", F16, ow, oh, "rs") };
    const v = Object.fromEntries(Object.entries(t).map(([k, x]) => [k, x.createView()]));
    const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map((e, k) => (e.binding !== undefined ? e : { binding: e.at ?? k, resource: e.resource ?? e })) });
    R = {
      t, v,
      pre: histViews.map((h) => bg(pPre, [U, { ...DB, at: 1 }, { at: 2, resource: h }, { at: 3, resource: depthView }, { at: 4, resource: lin }])),
      tile: bg(pTile, [{ at: 0, resource: v.pre }]), dilate: bg(pDilate, [{ at: 0, resource: v.tile0 }]),
      gather: bg(pGather, [{ ...DB, at: 0 }, { at: 1, resource: v.pre }, { at: 2, resource: v.tile1 }, { at: 3, resource: lin }]),
      fill: bg(pFill, [{ at: 0, resource: v.pre }, { at: 1, resource: v.tile1 }, { at: 2, resource: v.far0 }, { at: 3, resource: v.near0 }, { at: 4, resource: lin }]),
      comp: histViews.map((h) => bg(pComp, [U, { ...DB, at: 1 }, { at: 2, resource: h }, { at: 3, resource: depthView }, { at: 4, resource: v.far1 }, { at: 5, resource: v.near1 }, { at: 6, resource: lin }])),
    };
  }

  return {
    hw, hh, taps: TAPS,
    destroy() { if (R) for (const t of Object.values(R.t)) t.destroy(); pick?.t.destroy(); R = pick = null; },
    /** The scene depth (render resolution). Rebuilds the bind groups if they exist. */
    setDepth(view) { depthView = view; if (R) build(); pick = null; },
    /** The output view (output resolution HDR), allocated on first use. */
    get outView() { if (!R) build(); return R.v.out; },
    /**
     * `lens`: lensCoc's answer; `o`: { blades (0 round; else the count; hex: true = 6), N, rotation (rad), debug (0..3),
     * roundness (0..1; default from N: rounded blades open to a circle near full aperture and close to the polygon by
     * f/8, 1 at f/1.4-f/2, 0.4 at f/4, 0 from f/8: CHOSEN after the look of a modern rounded-blade lens) }.
     */
    setLens(lens, o = {}) {
      const rot = o.rotation ?? 0, blades = o.blades ?? (o.hex ? 6 : 0);
      const round = o.roundness ?? (o.N ? Math.min(1, Math.max(0, (3 - Math.log2(o.N)) / 2.5)) : 0);
      DU.set([lens.cocInf, lens.cocSlope, lens.maxR, blades, Math.cos(rot), Math.sin(rot), o.debug ?? 0, round]);
      device.queue.writeBuffer(dbuf, 0, DU);
    },
    /** Reads history `flip` (TAA's output this frame) and the depth; writes outView. */
    encode(enc, flip, prof) {
      if (!R) build();
      const run = (pipe, group, views, name) => {
        const pass = enc.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] })), timestampWrites: name ? prof?.writes(name) : undefined });
        pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.draw(3); pass.end();
      };
      run(pPre, R.pre[flip], [R.v.pre], "dof-pre");
      run(pTile, R.tile, [R.v.tile0]);
      run(pDilate, R.dilate, [R.v.tile1]);
      run(pGather, R.gather, [R.v.far0, R.v.near0], "dof-gather");
      run(pFill, R.fill, [R.v.far1, R.v.near1], "dof-fill");
      run(pComp, R.comp[flip], [R.v.out], "dof-comp");
    },
    /**
     * The view distance (metres along the camera's axis) under output uv (0..1, origin top left) in the LAST rendered
     * frame's depth, or Infinity for the sky. `near` is that frame's near plane. One 1 x 1 pass and a 4-byte read.
     */
    async pick(u, v, near) {
      if (!depthView) return null;
      pick ??= { t: tex(gpu, "dof pick", "r32float", 1, 1, "ro"), buf: device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false,
        bg: device.createBindGroup({ layout: pPick.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: pbuf } }, { binding: 1, resource: depthView }] }) };
      if (pick.busy) return null;
      pick.busy = true;
      PU.set([u, v, near, 0]); device.queue.writeBuffer(pbuf, 0, PU);
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: pick.t.createView(), loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pPick); pass.setBindGroup(0, pick.bg); pass.draw(3); pass.end();
      enc.copyTextureToBuffer({ texture: pick.t }, { buffer: pick.buf, bytesPerRow: 256 }, [1, 1]);
      device.queue.submit([enc.finish()]);
      await pick.buf.mapAsync(GPUMapMode.READ, 0, 4);
      const z = new Float32Array(pick.buf.getMappedRange(0, 4).slice(0))[0];
      pick.buf.unmap(); pick.busy = false;
      return z < 0 ? Infinity : z;
    },
  };
}
