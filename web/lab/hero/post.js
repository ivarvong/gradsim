// After lighting: the camera. Temporal anti-aliasing with upsampling (render resolution -> output resolution), motion
// blur, depth of field when a lens is set (dof.js), metering, the lens's point spread function (bloom), sun diffraction
// and flare ghosts, sensor grain, and the display transform (hue-preserving AgX, a graded LUT, vignette, sRGB, dither).
// The camera's settings (aperture, shutter, ISO, what is on) are S.camera (camera.js cameraFromQuery: URL defaults);
// every effect reads its strength from them, so they agree with each other. Pass order:
//
//   taa -> [mb-vel, mb-tile, mb-neigh, mb] -> [dof-*] -> histogram (compute) -> bloom pyramid -> lens (1 x 2) -> final
//
// Sources, by part (each cited again where it is implemented):
//   exposure, metering, adaptation: camera.js (Lagarde & de Rousiers 2014 s.5.1; Pattanaik et al. 2000).
//   bloom = the lens PSF: camera.js psfWeights (Airy diffraction from Born & Wolf; veiling glare 1/theta^2 after
//     Spencer et al. 1995 and Vos 1984; ISO 9358 flat veil); the pyramid's widths measured, the weights by NNLS.
//   motion blur: McGuire, Hennessy, Bukowski & Osman 2012, "A reconstruction filter for plausible motion blur" (I3D).
//   flare: Hullin, Eisemann, Seidel & Lee 2011, "Physically-based real-time lens flare rendering" (SIGGRAPH) as the
//     reference; implemented here as screen-space ghosts (see FLARE below for what that approximates).
//   display: AgX (Sobotka) per channel, hue restored in OkLab (Ottosson 2020) after darktable's sigmoid "preserve hue"
//     and Fry 2017 ("High Dynamic Range color grading and display in Frostbite", GDC: tonemap, keep the hue,
//     desaturate toward the peak). Grades: ASC CDL in camera.js, applied as a 32^3 LUT.
//   grain: photon shot noise, Poisson ~ Normal(n, sqrt(n)) per output pixel, with the electron count from ISO.
import { fullscreenPipeline, tex, shader } from "./gpu.js";
import { FIT } from "./fit.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL } from "./shaders/common.js";
import { createDof, lensCoc } from "./dof.js";
import { cloudShadowWGSL } from "./clouds/index.js";
import { cameraFromQuery, psfWeights, meterHistogram, adapt, exposureOf, isoFor, cameraReadout, gradeLut, LUT_N, HIST_BINS, HIST_MIN, HIST_MAX, LTM_GREY } from "./camera.js";

const MB_TILE = 20;   // McGuire 2012: tile size k = the largest blur radius in pixels (half-vector clamp)
const GHOSTS = 8;

const TAA_FS = FRAME_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var hdrT: texture_2d<f32>;
@group(0) @binding(2) var histT: texture_2d<f32>;
@group(0) @binding(3) var motionT: texture_2d<f32>;
@group(0) @binding(4) var depthT: texture_depth_2d;
@group(0) @binding(5) var lin: sampler;

fn tm(c: vec3f) -> vec3f { return c / (1.0 + luma(c)); }
fn itm(c: vec3f) -> vec3f { return c / max(1.0 - luma(c), 1e-4); }
fn toYCoCg(c: vec3f) -> vec3f { return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b); }
fn fromYCoCg(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

const PANEL = 8.0;
/** Catmull-Rom history fetch in 5 bilinear taps (Jimenez / Karis). */
fn histCR(uv: vec2f) -> vec4f {   // a: the most any of them holds there (whose history it is, below)
  let size = F.outRes.xy;
  let p = uv * size; let c = floor(p - 0.5) + 0.5; let f = p - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (c - 1.0) / size; let t3 = (c + 2.0) / size; let t12 = (c + w2 / w12) / size;
  var r = vec4f(0.0);
  let up = textureSampleLevel(histT, lin, vec2f(t12.x, t0.y), 0.0); let left = textureSampleLevel(histT, lin, vec2f(t0.x, t12.y), 0.0);
  let mid = textureSampleLevel(histT, lin, vec2f(t12.x, t12.y), 0.0);
  let right = textureSampleLevel(histT, lin, vec2f(t3.x, t12.y), 0.0); let down = textureSampleLevel(histT, lin, vec2f(t12.x, t3.y), 0.0);
  r += vec4f(up.rgb, 1.0) * (w12.x * w0.y);
  r += vec4f(left.rgb, 1.0) * (w0.x * w12.y);
  r += vec4f(mid.rgb, 1.0) * (w12.x * w12.y);
  r += vec4f(right.rgb, 1.0) * (w3.x * w12.y);
  r += vec4f(down.rgb, 1.0) * (w12.x * w3.y);
  let most = max(max(max(up.a, down.a), max(left.a, right.a)), mid.a);
  return vec4f(max(r.rgb / r.a, vec3f(0.0)), select(mid.a, most, most > 1.0));
}

@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let rsize = vec2i(F.res.xy);
  // The render-resolution texel this output pixel falls in, with this frame's jitter removed.
  let uvJ = i.uv + F.jitter.xy;
  let rp = uvJ * F.res.xy;
  let c0 = clamp(vec2i(rp), vec2i(0), rsize - 1);
  // The nearby panel contains thin moving needles over high-contrast print.
  // Reconstruct it at the output pixel footprint. The general scene kernel
  // blends adjacent graduations together, especially under dynamic resolution.
  let panel = F.misc.z < 0.1 && textureLoad(depthT, c0, 0) > F.misc.z / 1.6;
  let kernel = select(2.29, 6.0 / max(F.proj.z, 0.6), panel);
  // Neighbourhood statistics and the closest depth's motion vector.
  var m1 = vec3f(0.0); var m2 = vec3f(0.0);
  var best = 0.0; var bestPx = c0;
  var cur = vec3f(0.0); var wsum = 0.0; var soft = vec3f(0.0); var ssum = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let q = clamp(c0 + vec2i(x, y), vec2i(0), rsize - 1);
    let s = tm(textureLoad(hdrT, q, 0).rgb);
    let yc = toYCoCg(s);
    m1 += yc; m2 += yc * yc;
    let d = textureLoad(depthT, q, 0);
    if (d > best) { best = d; bestPx = q; }
    // Reconstruction: weight each low-res sample by its distance to this output pixel (Gaussian fit of Blackman-Harris).
    let dv = (vec2f(q) + 0.5) - rp;
    let w = exp(-kernel * dot(dv, dv));
    cur += s * w; wsum += w;
    let ws = exp(-0.8 * dot(dv, dv)); soft += s * ws; ssum += ws;
  } }
  cur /= max(wsum, 1e-4);
  let mean = m1 / 9.0; let sd = sqrt(max(m2 / 9.0 - mean * mean, vec3f(0.0)));
  var mv = textureLoad(motionT, bestPx, 0).xy;
  if (best <= 0.0) {
    // Sky: nothing wrote a motion vector. It is infinitely far, so only the camera's rotation moves it.
    let ndc = vec2f(uvJ.x * 2.0 - 1.0, 1.0 - uvJ.y * 2.0);
    let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
    let pc = F.prevViewProj * vec4f(normalize(fp.xyz / fp.w), 0.0);
    mv = i.uv - (pc.xy / pc.w * vec2f(0.5, -0.5) + 0.5);
  }
  let huv = i.uv - mv;
  var blend = F.proj.w;
  if (any(huv < vec2f(0.0)) || any(huv > vec2f(1.0)) || F.misc.y < 1.0) { blend = 1.0; }
  let old = histCR(huv);
  // How many frames the world's history here holds, in the history's alpha (n / 64; the panel's own, and its rim's, is PANEL and up). What a turn brings in at
  // the screen's edge, or from behind the compass, starts at none: each frame then weighs as much as any before it, and the first few are
  // read softly, instead of one frame's own squares standing for the next twenty (they showed as a checkerboard along that edge).
  var seen = select(0.0, old.a * 64.0, old.a <= 1.0 && blend < 1.0);
  let rim = F.misc.z < 0.1 && best > F.misc.z / 1.6;
  if (rim) { seen = 64.0; }   // the panel and its rim keep their own count (below)
  blend = select(max(blend, 1.0 / (seen + 1.0)), 1.0, blend >= 1.0);
  cur = mix(soft / max(ssum, 1e-4), cur, sat(seen / 6.0));
  var hist = toYCoCg(tm(old.rgb));
  // Variance clip toward the neighbourhood mean.
  let g = 1.25 + 1.0 * sat(1.0 - length(mv * F.outRes.xy) * 0.5);
  let lo = mean - sd * g; let hi = mean + sd * g;
  let cc = 0.5 * (hi + lo); let ee = 0.5 * (hi - lo) + 1e-5;
  let v = hist - cc; let u = abs(v / ee); let ma = max(u.x, max(u.y, u.z));
  if (ma > 1.0) { hist = cc + v / ma; }
  let h = fromYCoCg(hist);
  // Less history where the centre sample is well covered this frame (keeps upsampled detail crisp).
  // In the seat at reduced scale, prefer a jitter phase that actually
  // sampled this output pixel. Keep moving needles responsive and cuts exact.
  var held = 1.0;
  let near = clamp(wsum * kernel / PI, 0.18, 2.5);
  let speed = length(mv * F.outRes.xy); let still = select(0.0, 1.0, panel) * (1.0 - smoothstep(0.05, 0.8, speed)); let slow = select(0.0, 1.0, panel) * (1.0 - smoothstep(2.0, 4.0, speed));
  // Below two thirds of the size (a phone) a pixel's own sample comes every fourth to eighth frame: blended by a fixed share, the last two
  // or three are all it holds, and an edge at rest comes out as a row of teeth. There the history's alpha counts the samples it holds, each
  // by how near it fell, up to one whole round of the jitter (renderer.js), and a new one is weighed against them. The pilot's head moves the panel by a
  // pixel or so a frame in a turn: there it counts half a round (16 at half size), since each move softens what is held a little. (A model of this filter on a
  // dial's rim: 0.18 to 0.20 pixels of stair-steps by a fixed share, as measured in Chrome, 0.06 to 0.12 counted.)
  // Where what moves meets what stands (the attitude's card at its pointer and its ring) the history came from the other one: counted in full, it stood there as
  // a ghost of the card's lines. There it counts four.
  let low = slow * (1.0 - smoothstep(0.55, 0.75, F.proj.z));
  if (blend < 1.0) {
    blend *= mix(1.0, near, still * (1.0 - smoothstep(0.6, 1.0, F.proj.z)));
    if (low > 0.0) {
      let fresh = clamp(wsum * kernel / PI, 0.02, 4.0);
      var before = min(max(textureSampleLevel(histT, lin, huv, 0.0).a - PANEL, 1.0), mix(min(64.0, 8.0 / (F.proj.z * F.proj.z)), 4.0 / (F.proj.z * F.proj.z), smoothstep(0.05, 0.8, speed)));
      let apart = smoothstep(0.03, 0.2, length((textureLoad(motionT, c0, 0).xy - mv) * F.outRes.xy)); before = min(before, mix(64.0, 4.0, apart));
      blend = mix(blend, fresh / (before + fresh), low);
      held = mix(1.0, before + fresh, low);
    }
  }
  let outc = mix(h, cur, blend);
  return vec4f(max(itm(outc), vec3f(0.0)), select(min(seen + 1.0, 60.0) / 64.0, PANEL + held, panel || rim));
}`;

// ---- the camera's own uniform (post.js writes it every frame from S.camera) ----
const CAM_WGSL = /* wgsl */`
struct Cam {
  a: vec4f,   // N, shutter t (s), ISO for the grain, blur fraction (shutter / frame interval)
  b: vec4f,   // grain on, chromatic aberration k, anamorphic k, hue preservation 0..1
  c: vec4f,   // grade on, flare on, sun diffraction on, PSF bloom on (0: the old mix)
  d: vec4f,   // sensor height (mm), PSF total (scattered share), flat veil weight, aperture blades
  e: vec4f,   // aperture rotation (rad), electrons at saturation per output pixel at ISO 100, read noise (e-), flare scale
  f: vec4f,   // blade roundness (0 polygon .. 1 circle), local tone mapping strength, its threshold (log2), its knee (EV)
  h: vec4f,   // the film over a city (world/city.js FILM): contrast and colour about middle grey, both 1 elsewhere; how much warmer and greener its white, 0 elsewhere
  g: array<vec4f, ${2 * GHOSTS}>,   // per ghost: (axis position, radius (frame heights), roundness, 0), (rgb energy share, 0)
}
`;

// ---- bloom pyramid: 13-tap downsample (Jimenez 2014, "Next generation post processing in Call of Duty: AW") ----
const DOWN_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var lin: sampler;
fn down13(uv: vec2f) -> vec3f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let a = textureSampleLevel(src, lin, uv + t * vec2f(-2, -2), 0.0).rgb; let b = textureSampleLevel(src, lin, uv + t * vec2f(0, -2), 0.0).rgb;
  let c = textureSampleLevel(src, lin, uv + t * vec2f(2, -2), 0.0).rgb; let d = textureSampleLevel(src, lin, uv + t * vec2f(-2, 0), 0.0).rgb;
  let e = textureSampleLevel(src, lin, uv, 0.0).rgb; let f = textureSampleLevel(src, lin, uv + t * vec2f(2, 0), 0.0).rgb;
  let g = textureSampleLevel(src, lin, uv + t * vec2f(-2, 2), 0.0).rgb; let h = textureSampleLevel(src, lin, uv + t * vec2f(0, 2), 0.0).rgb;
  let k = textureSampleLevel(src, lin, uv + t * vec2f(2, 2), 0.0).rgb; let j = textureSampleLevel(src, lin, uv + t * vec2f(-1, -1), 0.0).rgb;
  let l = textureSampleLevel(src, lin, uv + t * vec2f(1, -1), 0.0).rgb; let m = textureSampleLevel(src, lin, uv + t * vec2f(-1, 1), 0.0).rgb;
  let n = textureSampleLevel(src, lin, uv + t * vec2f(1, 1), 0.0).rgb;
  return e * 0.125 + (a + c + g + k) * 0.03125 + (b + d + f + h) * 0.0625 + (j + l + m + n) * 0.125;
}
/** Legacy (?psf=0): clamped at 64, which threw away every highlight's energy above it. */
@fragment fn fs(i: FsOut) -> @location(0) vec4f { return vec4f(min(down13(i.uv), vec3f(64.0)), 1.0); }
/** Energy conserving: no clamp (the PSF must carry a glint's whole energy; fp16 holds the 400 cap's sums). */
@fragment fn fsE(i: FsOut) -> @location(0) vec4f { return vec4f(down13(i.uv), 1.0); }
fn first(uv: vec2f, karis: bool) -> vec3f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var o = vec3f(0.0); var ws = 0.0;
  for (var y = 0; y < 2; y++) { for (var x = 0; x < 2; x++) {
    var s = textureSampleLevel(src, lin, uv + t * (vec2f(f32(x), f32(y)) * 2.0 - 1.0), 0.0).rgb;
    var w = 1.0;
    if (karis) { s = min(s, vec3f(64.0)); w = 1.0 / (1.0 + dot(s, vec3f(0.2126, 0.7152, 0.0722)) * 0.25); }
    o += s * w; ws += w;
  } }
  return o / ws;
}
/** Legacy first step: Karis average (down-weights hot texels: loses their energy). */
@fragment fn fsFirst(i: FsOut) -> @location(0) vec4f { return vec4f(first(i.uv, true), 1.0); }
/** Energy-conserving first step: a plain 4 x 4 box (the input is TAA-resolved, so no single-frame firefly flicker). */
@fragment fn fsFirstE(i: FsOut) -> @location(0) vec4f { return vec4f(first(i.uv, false), 1.0); }`;

const UP_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var o = textureSampleLevel(src, lin, i.uv, 0.0).rgb * 4.0;
  o += (textureSampleLevel(src, lin, i.uv + t * vec2f(-1, 0), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, 0), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(0, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(0, 1), 0.0).rgb) * 2.0;
  o += textureSampleLevel(src, lin, i.uv + t * vec2f(-1, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(-1, 1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, 1), 0.0).rgb;
  return vec4f(o / 16.0, 1.0);
}`;

// ---- metering: histogram of log2 pre-exposed luminance (camera.js meterHistogram reads it) ----
const HIST_CS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>, ${HIST_BINS}>;
var<workgroup> local: array<atomic<u32>, ${HIST_BINS}>;
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li < ${HIST_BINS}u) { atomicStore(&local[li], 0u); }
  workgroupBarrier();
  let size = textureDimensions(src);
  // Every second pixel each way (a quarter of the frame): the histogram's shape, not its noise, is what is read.
  let p = gid.xy * 2u;
  if (all(p < size)) {
    let c = textureLoad(src, vec2i(p), 0).rgb;
    let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
    let b = u32(clamp((log2(max(l, 1e-12)) - ${HIST_MIN}.0) / ${HIST_MAX - HIST_MIN}.0 * ${HIST_BINS}.0, 0.0, ${HIST_BINS - 1}.0));
    // Gentle centre weighting (as the old meter): 1 at the centre, e^-1 at the frame's half-height circle's edge.
    let q = (vec2f(p) + 0.5) / vec2f(size) - 0.5;
    atomicAdd(&local[b], u32(64.0 * exp(-dot(q, q) * 4.0) + 0.5));
  }
  workgroupBarrier();
  if (li < ${HIST_BINS}u) { let v = atomicLoad(&local[li]); if (v > 0u) { atomicAdd(&bins[li], v); } }
}`;

// ---- local tone mapping: a bilateral grid of log luminance (Chen, Paris & Durand 2007, "Real-time edge-aware image
// processing with the bilateral grid", SIGGRAPH; the base/detail split of Durand & Dorsey 2002, "Fast bilateral
// filtering for the display of high-dynamic-range images"). The grid's cells are LTM_CELL x LTM_CELL output pixels by
// LTM_Z bins of log2 luminance; each holds the sum of log2 luminance and the count of the pixels that fall in it.
// Blurred and sliced at a pixel's own luminance, it gives that pixel's base layer: the local mean of its own
// brightness level, which does not bleed across strong edges (an afterburner core and the dark sky beside it).
// The final pass compresses only the base above a threshold, so the detail (and the colour) of a bright emitter
// survives while the rest of the frame keeps the exposure the meter chose.
export const LTM_CELL = 32, LTM_Z = 16, LTM_MIN = -16, LTM_MAX = 12;
const LTM_BIN = (LTM_MAX - LTM_MIN) / LTM_Z;
const LTM_SPLAT_CS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> grid: array<vec2f>;
var<workgroup> sumL: array<atomic<u32>, ${LTM_Z}>;
var<workgroup> cnt: array<atomic<u32>, ${LTM_Z}>;
@compute @workgroup_size(16, 16) fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) l: vec3u,
    @builtin(local_invocation_index) li: u32, @builtin(num_workgroups) nw: vec3u) {
  if (li < ${LTM_Z}u) { atomicStore(&sumL[li], 0u); atomicStore(&cnt[li], 0u); }
  workgroupBarrier();
  let size = textureDimensions(src);
  // Each thread: a 2 x 2 block of the cell's 32 x 32 pixels (every pixel counts: a small emitter must reach the grid).
  for (var k = 0u; k < 4u; k++) {
    let p = wg.xy * ${LTM_CELL}u + l.xy * 2u + vec2u(k & 1u, k >> 1u);
    if (all(p < size)) {
      let c = textureLoad(src, vec2i(p), 0).rgb;
      let ll = clamp(log2(max(dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-12)), ${LTM_MIN}.0, ${LTM_MAX}.0 - 1e-3);
      let b = u32((ll - ${LTM_MIN}.0) / ${LTM_BIN});
      // Fixed point, 1/64 EV: at most 1024 pixels x 28 EV x 64 per bin, far inside u32.
      atomicAdd(&sumL[b], u32((ll - ${LTM_MIN}.0) * 64.0 + 0.5));
      atomicAdd(&cnt[b], 1u);
    }
  }
  workgroupBarrier();
  if (li < ${LTM_Z}u) {
    grid[(wg.y * nw.x + wg.x) * ${LTM_Z}u + li] = vec2f(f32(atomicLoad(&sumL[li])) / 64.0, f32(atomicLoad(&cnt[li])));
  }
}`;
// The grid blurred by [1 2 1] in x, y and z at once (a 3 x 3 x 3 binomial: sigma one cell, one bin): the spatial and
// range kernels of the bilateral filter. CHOSEN: wide enough that the base is smooth (no blocks), narrow enough that
// a 30 px emitter is its own base.
const LTM_BLUR_CS = /* wgsl */`
@group(0) @binding(0) var<storage, read> grid: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> blurred: array<vec2f>;
@group(0) @binding(2) var<uniform> dims: vec4u;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= dims.x || g.y >= dims.y || g.z >= ${LTM_Z}u) { return; }
  var acc = vec2f(0.0);
  for (var dz = -1; dz <= 1; dz++) { for (var dy = -1; dy <= 1; dy++) { for (var dx = -1; dx <= 1; dx++) {
    let q = vec3i(g) + vec3i(dx, dy, dz);
    if (any(q < vec3i(0)) || q.x >= i32(dims.x) || q.y >= i32(dims.y) || q.z >= ${LTM_Z}) { continue; }
    let w = f32((2 - abs(dx)) * (2 - abs(dy)) * (2 - abs(dz)));
    acc += w * grid[(u32(q.y) * dims.x + u32(q.x)) * ${LTM_Z}u + u32(q.z)];
  } } }
  blurred[(g.y * dims.x + g.x) * ${LTM_Z}u + g.z] = acc;
}`;

// ---- motion blur (McGuire, Hennessy, Bukowski & Osman 2012) ----
// The paper's three passes, in output pixels: velocity as a HALF vector over the exposure clamped to k = MB_TILE
// (eq. 1: q = V dt / 2, |q| <= k); TileMax over k x k tiles; NeighborMax over 3 x 3 tiles; then the reconstruction
// gather (Algorithm 1: S samples along the neighbourhood's dominant velocity, each weighted by the depth-aware cone
// and cylinder terms). Velocity: the G-buffer's motion vectors (uv per frame, README) times the shutter fraction
// (shutter t over the frame interval); the sky's from the camera's rotation, as TAA derives it.
// APPROXIMATIONS: the paper's single dominant direction per tile (crossing motions in one tile blur along the larger);
// motion comes from the render-resolution G-buffer nearest to the output pixel (no dilation); the forward pass's
// propeller disc, glass and sprites write no motion and take what is behind them (the aircraft: in the chase view the
// disc and the airframe stay sharp together, which is consistent: both move with the camera).
const MB_COMMON = FRAME_WGSL + CAM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
`;
const MB_VEL_FS = MB_COMMON + /* wgsl */`
@group(0) @binding(1) var<uniform> C: Cam;
@group(0) @binding(2) var motionT: texture_2d<f32>;
@group(0) @binding(3) var depthT: texture_depth_2d;
/** rg: the half velocity (output px), b: view depth (m; the sky 60000). */
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let rsize = vec2i(F.res.xy);
  let uvJ = i.uv + F.jitter.xy;
  let q = clamp(vec2i(uvJ * F.res.xy), vec2i(0), rsize - 1);
  let d = textureLoad(depthT, q, 0);
  var mv = textureLoad(motionT, q, 0).xy;
  if (d <= 0.0) {
    let ndc = vec2f(uvJ.x * 2.0 - 1.0, 1.0 - uvJ.y * 2.0);
    let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
    let pc = F.prevViewProj * vec4f(normalize(fp.xyz / fp.w), 0.0);
    mv = i.uv - (pc.xy / pc.w * vec2f(0.5, -0.5) + 0.5);
  }
  var v = mv * F.outRes.xy * C.a.w * 0.5;
  let len = length(v);
  if (len > ${MB_TILE}.0) { v *= ${MB_TILE}.0 / len; }
  let z = select(60000.0, min(F.misc.z / d, 60000.0), d > 0.0);
  return vec4f(v, z, 1.0);
}`;
const MB_TILE_FS = /* wgsl */`
@group(0) @binding(0) var velT: texture_2d<f32>;
/** TileMax: the largest half velocity in each ${MB_TILE} x ${MB_TILE} tile. */
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(velT));
  let base = vec2i(i.pos.xy) * ${MB_TILE};
  var m = vec2f(0.0); var ml = 0.0;
  for (var y = 0; y < ${MB_TILE}; y++) { for (var x = 0; x < ${MB_TILE}; x++) {
    let v = textureLoad(velT, min(base + vec2i(x, y), size - 1), 0).xy;
    let l = dot(v, v);
    if (l > ml) { ml = l; m = v; }
  } }
  return vec4f(m, 0.0, 1.0);
}
/** NeighborMax: the largest of the 3 x 3 tiles about this one. */
@fragment fn fsNeighbor(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(velT));
  let p = vec2i(i.pos.xy);
  var m = vec2f(0.0); var ml = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let v = textureLoad(velT, clamp(p + vec2i(x, y), vec2i(0), size - 1), 0).xy;
    let l = dot(v, v);
    if (l > ml) { ml = l; m = v; }
  } }
  return vec4f(m, 0.0, 1.0);
}`;
const MB_GATHER_FS = MB_COMMON + /* wgsl */`
@group(0) @binding(2) var colT: texture_2d<f32>;
@group(0) @binding(3) var velT: texture_2d<f32>;
@group(0) @binding(4) var nbT: texture_2d<f32>;
const S = 15;
// Eq. 4 and 5 of the paper: the cone (a pixel's blur reaching another) and the cylinder (both blurs overlapping).
fn cone(d: f32, v: f32) -> f32 { return sat(1.0 - d / max(v, 1e-4)); }
fn cylinder(d: f32, v: f32) -> f32 { return 1.0 - smoothstep(0.95 * v, 1.05 * v, d); }
// softDepthCompare: 1 when za is in front of zb. The paper uses a fixed extent in its depth units; ours span 1 m to
// 60 km, so the extent is relative (3 % of the nearer, at least 0.25 m). CHOSEN.
fn soft(za: f32, zb: f32) -> f32 { return sat(1.0 - (za - zb) / max(0.25, 0.03 * min(za, zb))); }
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(colT));
  let X = vec2i(i.pos.xy);
  let cX = textureLoad(colT, X, 0).rgb;
  let vN = textureLoad(nbT, X / ${MB_TILE}, 0).xy;
  let lN = length(vN);
  if (lN <= 0.5) { return vec4f(cX, 1.0); }
  let vx = textureLoad(velT, X, 0);
  let lX = max(length(vx.xy), 0.5);
  let zX = vx.z;
  // Algorithm 1: the centre's own weight 1 / |V_X|, then S samples along vN in [-1, 1] with a per-pixel jitter.
  var w = 1.0 / lX;
  var sum = cX * w;
  let j = hash21(vec2f(X) + F.misc.y * 0.618) - 0.5;
  for (var k = 0; k < S; k++) {
    if (k == (S - 1) / 2) { continue; }
    let t = mix(-1.0, 1.0, (f32(k) + j + 1.0) / f32(S + 1));
    let Y = clamp(vec2i(vec2f(X) + vN * t + 0.5), vec2i(0), size - 1);
    let vy = textureLoad(velT, Y, 0);
    let lY = max(length(vy.xy), 0.5);
    let zY = vy.z;
    let d = length(vec2f(Y - X));
    let f = soft(zX, zY);   // X in front of Y
    let b = soft(zY, zX);   // Y in front of X
    let a = f * cone(d, lY) + b * cone(d, lX) + cylinder(d, lY) * cylinder(d, lX) * 2.0;
    w += a;
    sum += a * textureLoad(colT, Y, 0).rgb;
  }
  return vec4f(sum / w, 1.0);
}`;

// ---- lens: two texels of state for the final pass ----
// texel 0: the flat veil's source, the frame's mean pre-exposed colour (from the pyramid's coarsest level).
// texel 1: the sun's pre-exposed illuminance at the lens, rgb, times its visibility; a = the visibility.
// Visibility: 32 taps over the sun's disc in the depth buffer (the sky has depth 0), times the clouds' transmittance
// toward the sun from the camera (clouds/index.js cloudShadow: the clouds' own sun-transmittance maps at the camera's
// position and height). On the frame, each sky tap also takes the least of that and the share of the disc's expected
// brightness the HDR frame holds there (the cloud pass composites into the HDR; its maps are coarse). Taps off the
// frame count as open to the depth test (nothing is known there). APPROXIMATION: the disc is taken at its centre's
// transmittance; the moon (by night the frame's light) is handled the same way.
const LENS_FS = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + cloudShadowWGSL({ uniform: 6, texture: 7, sampler: "lin" }) + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var coarseT: texture_2d<f32>;
@group(0) @binding(2) var depthT: texture_depth_2d;
@group(0) @binding(3) var hdrT: texture_2d<f32>;
@group(0) @binding(4) var transT: texture_2d<f32>;
@group(0) @binding(5) var lin: sampler;
@group(0) @binding(8) var irrT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  if (i.pos.x < 1.0) {
    let s = vec2i(textureDimensions(coarseT));
    var m = vec3f(0.0);
    for (var y = 0; y < s.y; y++) { for (var x = 0; x < s.x; x++) { m += textureLoad(coarseT, vec2i(x, y), 0).rgb; } }
    return vec4f(m / f32(s.x * s.y), 1.0);
  }
  let sun = F.sunDir.xyz;
  let altKm = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let cloudT = cloudShadow(F.camPos.xz, F.camPos.y - F.camPos.w);
  if (i.pos.x >= 2.0) {
    // The incident-light meter (camera.js incidentExposure): illuminance on a horizontal plane at the camera, lux, NOT
    // pre-exposed: the frame's one light through the air and the clouds at the camera, plus the sky's (the diffuse
    // irradiance table at the up direction, per unit of the light's illuminance). r: direct, g: sky, b: the cloud
    // transmittance used. APPROXIMATION: the sky's part ignores the clouds (the irradiance table has none).
    let Edir = luma(F.sunE.rgb * sunTrans(transT, lin, altKm, sun.y)) * max(sun.y, 0.0) * cloudT;
    let Esky = luma(textureSampleLevel(irrT, lin, envUv(vec3f(0.0, 1.0, 0.0)), 0.0).rgb * F.sunE.rgb);
    return vec4f(Edir, Esky, cloudT, 1.0);
  }
  if (F.sunDir.w > 1.5) { return vec4f(0.0); }   // the sky's glow: no disc
  let E = F.sunE.rgb * sunTrans(transT, lin, altKm, sun.y) * F.sunE.w;
  let sc = F.viewProj * vec4f(sun, 0.0);
  if (sc.w <= 0.0) { return vec4f(E * 0.0, 0.0); }
  let suv = vec2f(sc.x / sc.w * 0.5 + 0.5, 0.5 - sc.y / sc.w * 0.5);
  // The disc's radius in render pixels, and the pre-exposed luminance the HDR target should hold at its centre (capped
  // at the target's 400, lighting.js).
  let rad = acos(F.sunDir.w);
  let rPx = tan(rad) / F.proj.y * F.res.y * 0.5;
  let expect = min(dot(E, vec3f(0.2126, 0.7152, 0.0722)) / (2.0 * PI * (1.0 - F.sunDir.w)) * 0.85, 400.0);
  var open = 0.0;
  for (var k = 0; k < 32; k++) {
    let a = f32(k) * 2.399963; let r = sqrt((f32(k) + 0.5) / 32.0) * rPx * 0.9;
    let p = suv * F.res.xy + vec2f(cos(a), sin(a)) * r;
    if (any(p < vec2f(0.0)) || any(p >= F.res.xy)) { open += cloudT; continue; }
    let q = vec2i(p);
    if (textureLoad(depthT, q, 0) <= 0.0) {
      open += min(cloudT, sat(dot(textureLoad(hdrT, q, 0).rgb, vec3f(0.2126, 0.7152, 0.0722)) / max(expect, 1e-6) * 1.05));
    }
  }
  let vis = open / 32.0;
  return vec4f(E * vis, vis);
}`;

const FINAL_FS = FRAME_WGSL + CAM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var hdrT: texture_2d<f32>;
@group(0) @binding(2) var bloomT: texture_2d<f32>;
@group(0) @binding(3) var lin: sampler;
@group(0) @binding(4) var<uniform> C: Cam;
@group(0) @binding(5) var lensT: texture_2d<f32>;
@group(0) @binding(6) var lutT: texture_3d<f32>;
@group(0) @binding(7) var<storage, read> ltmG: array<vec2f>;
@group(0) @binding(8) var depthT: texture_depth_2d;

// The bilateral grid sliced at (pixel, own log2 luminance ll): the base layer in log2 luminance (ll where empty).
fn ltmBase(uv: vec2f, ll: f32, size: vec2f) -> f32 {
  let dims = vec2i((vec2u(size) + ${LTM_CELL - 1}u) / ${LTM_CELL}u);
  let gp = uv * size / ${LTM_CELL}.0 - 0.5;
  let gz = clamp((ll - ${LTM_MIN}.0) / ${LTM_BIN} - 0.5, 0.0, ${LTM_Z - 1}.0);
  let i0 = vec2i(floor(gp)); let f = gp - floor(gp);
  let z0 = i32(floor(gz)); let fz = gz - floor(gz);
  var acc = vec2f(0.0);
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, k >> 2);
    let q = clamp(i0 + o.xy, vec2i(0), dims - 1); let qz = min(z0 + o.z, ${LTM_Z - 1});
    let w = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1) * select(1.0 - fz, fz, o.z == 1);
    acc += w * ltmG[(q.y * dims.x + q.x) * ${LTM_Z} + qz];
  }
  return select(ll, ${LTM_MIN}.0 + acc.x / acc.y, acc.y > 0.05);
}

// AgX (Troy Sobotka), the minimal fit by Benjamin Wrensch, with the "punchy"-leaning look applied in log space.
fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x; let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let inM = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let outM = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let minEv = -12.47393; let maxEv = 4.026069;
  var v = inM * max(c, vec3f(0.0));
  v = clamp(log2(max(v, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv));
  v = (v - minEv) / (maxEv - minEv);
  v = agxContrast(v);
  // Look: a little more contrast and saturation than base AgX, short of "punchy".
  let l = luma(v);
  v = pow(max(v, vec3f(0.0)), vec3f(1.12));
  v = l + (v - l) * 1.22;
  v = outM * v;
  return pow(max(v, vec3f(0.0)), vec3f(2.2));   // back to linear display light
}
// OkLab (Bjorn Ottosson 2020, "A perceptual color space for image processing"): the published matrices.
fn toOklab(c: vec3f) -> vec3f {
  let l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  let m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  let s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  let q = pow(max(vec3f(l, m, s), vec3f(0.0)), vec3f(1.0 / 3.0));
  return vec3f(0.2104542553 * q.x + 0.7936177850 * q.y - 0.0040720468 * q.z,
               1.9779984951 * q.x - 2.4285922050 * q.y + 0.4505937099 * q.z,
               0.0259040371 * q.x + 0.7827717662 * q.y - 0.8086757660 * q.z);
}
fn fromOklab(L: vec3f) -> vec3f {
  let l = L.x + 0.3963377774 * L.y + 0.2158037573 * L.z;
  let m = L.x - 0.1055613458 * L.y - 0.0638541728 * L.z;
  let s = L.x - 0.0894841775 * L.y - 1.2914855480 * L.z;
  let q = vec3f(l * l * l, m * m * m, s * s * s);
  return vec3f(4.0767416621 * q.x - 3.3077115913 * q.y + 0.2309699292 * q.z,
              -1.2684380046 * q.x + 2.6097574011 * q.y - 0.3413193965 * q.z,
              -0.0041960863 * q.x - 0.7034186147 * q.y + 1.7076147010 * q.z);
}
/**
 * Hue-preserving AgX. Per-channel AgX bends hue as channels reach the shoulder one by one (an orange sun disc goes
 * yellow on its way to white: the "notorious six" skew toward the secondaries). Following darktable's sigmoid "preserve
 * hue" (the per-channel result, then its hue replaced by the input's) and Fry 2017 (hue kept, chroma reduced toward the
 * peak): the output keeps the per-channel curve's lightness and chroma (so the path to white is AgX's) and takes its
 * hue from the scene colour. The input's hue is measured on the colour normalised by its largest channel (hue is scale
 * free; OkLab's cube root is not). Out-of-gamut results are brought back by reducing chroma at constant hue and
 * lightness (bisection, 5 steps). Grey and near-grey inputs (OkLab chroma under 0.02) keep the per-channel result.
 * APPROXIMATION: OkLab hue lines are not perfectly constant-hue for very saturated blues (Ottosson's own caveat).
 */
fn agxHue(c: vec3f, k: f32) -> vec3f {
  let pc = agx(c);
  if (k <= 0.0) { return pc; }
  let cin = max(c, vec3f(0.0));
  let mx = max(cin.r, max(cin.g, cin.b));
  if (mx <= 1e-8) { return pc; }
  let li = toOklab(cin / mx);
  let lo = toOklab(pc);
  let ci = length(li.yz); let co = length(lo.yz);
  let w = k * smoothstep(0.0, 0.02, ci);
  if (w <= 0.0 || co <= 1e-6) { return pc; }
  let hi = li.yz / ci;
  let ab = normalize(mix(lo.yz / co, hi, w)) * co;
  var lo2 = vec3f(lo.x, ab);
  var rgb = fromOklab(lo2);
  if (any(rgb < vec3f(-1e-4)) || any(rgb > vec3f(1.0001))) {
    var a = 0.0; var b = 1.0;
    for (var s = 0; s < 5; s++) {
      let m = 0.5 * (a + b);
      let t = fromOklab(vec3f(lo.x, ab * m));
      if (any(t < vec3f(0.0)) || any(t > vec3f(1.0))) { b = m; } else { a = m; }
    }
    rgb = fromOklab(vec3f(lo.x, ab * a));
  }
  return clamp(rgb, vec3f(0.0), vec3f(1.0));
}
// ACES, Stephen Hill's fitted RRT+ODT.
fn aces(c: vec3f) -> vec3f {
  let inM = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let outM = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  var v = inM * c;
  let a = v * (v + 0.0245786) - 0.000090537; let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), vec3f(0.0), vec3f(1.0));
}
fn oetf(c: vec3f) -> vec3f { return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
fn tmr(c: vec3f) -> vec3f { return c / (1.0 + luma(c)); }

/** The aperture polygon's boundary radius in direction a (unit circumradius), rounded toward a circle by r. */
fn blade(a: f32, n: f32, rot: f32, r: f32) -> f32 {
  if (n < 3.0) { return 1.0; }
  let s = 2.0 * PI / n;
  let x = a - rot;
  let e = cos(PI / n) / cos(x - s * floor(x / s) - PI / n);
  return mix(e, 1.0, r);
}

@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy);
  let size = vec2i(textureDimensions(hdrT));
  var c = textureLoad(hdrT, px, 0).rgb;
  // Contrast-adaptive sharpen in a compressed space: restores what the temporal filter softens, clamps ringing.
  let n = tmr(textureLoad(hdrT, clamp(px + vec2i(0, -1), vec2i(0), size - 1), 0).rgb);
  let s = tmr(textureLoad(hdrT, clamp(px + vec2i(0, 1), vec2i(0), size - 1), 0).rgb);
  let w = tmr(textureLoad(hdrT, clamp(px + vec2i(-1, 0), vec2i(0), size - 1), 0).rgb);
  let e = tmr(textureLoad(hdrT, clamp(px + vec2i(1, 0), vec2i(0), size - 1), 0).rgb);
  let m = tmr(c);
  let mn = min(m, min(min(n, s), min(w, e))); let mx = max(m, max(max(n, s), max(w, e)));
  let amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
  let k = -amp * (0.125 * F.dbg.x);
  let sh = clamp((m + (n + s + w + e) * k) / (1.0 + 4.0 * k), mn, mx);
  c = sh / max(1.0 - luma(sh), 1e-4);
  // Lateral chromatic aberration (optional): red imaged slightly larger than green, blue slightly smaller, growing
  // linearly with the distance from the axis (the first-order transverse colour term). 1 = 1.5 px at the corner of a
  // 1280 px frame. CHOSEN magnitude.
  let q = (i.uv - 0.5) * vec2f(F.outRes.x / F.outRes.y, 1.0);
  var uvR = i.uv; var uvB = i.uv;
  if (C.b.y > 0.0) {
    let kk = C.b.y * 0.002;
    uvR = 0.5 + (i.uv - 0.5) * (1.0 + kk); uvB = 0.5 + (i.uv - 0.5) * (1.0 - kk);
    c.r = textureSampleLevel(hdrT, lin, uvR, 0.0).r; c.b = textureSampleLevel(hdrT, lin, uvB, 0.0).b;
  }
  var bloom = textureSampleLevel(bloomT, lin, i.uv, 0.0).rgb;
  if (C.b.y > 0.0) { bloom.r = textureSampleLevel(bloomT, lin, uvR, 0.0).r; bloom.b = textureSampleLevel(bloomT, lin, uvB, 0.0).b; }
  if (C.c.w > 0.5) {
    // The lens PSF (camera.js psfWeights): the pyramid already holds sum w_k G_k * image; the share it scattered leaves
    // the pixel; the flat veil spreads the frame's mean over everything.
    c = c * (1.0 - C.d.y) + bloom + C.d.z * textureLoad(lensT, vec2i(0, 0), 0).rgb;
  } else {
    c = mix(c, bloom, F.look.z);
  }
  // A lit city's own air by night (world/city.js SCATTER), in the shape the lens has, which is much the same.
  if (F.pad1.z > 0.0) {
    let away = F.misc.z / max(textureLoad(depthT, vec2i(i.uv * vec2f(textureDimensions(depthT))), 0), 1e-6);          // m; the sky is as far as the air goes
    c = mix(c, bloom / select(1.0, max(C.d.y, 1e-4), C.c.w > 0.5), F.pad1.z * (1.0 - exp(-away / 2500.0)));
  }

  // ---- the sun through the lens: what the HDR target's 400 cap removed, added analytically ----
  let sunL = textureLoad(lensT, vec2i(1, 0), 0);
  if (sunL.a > 0.0) {
    let ndc = vec2f(i.uv.x * 2.0 - 1.0, 1.0 - i.uv.y * 2.0);
    let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
    let dir = normalize(fp.xyz / fp.w);
    let th = acos(clamp(dot(dir, F.sunDir.xyz), -1.0, 1.0));
    let rad = acos(F.sunDir.w);
    // Focal length from the frame's vertical field and the sensor height; aperture diameter D = f / N.
    let fmm = C.d.x * 0.5 / F.proj.y;
    let D = fmm * 1e-3 / C.a.x;
    if (C.c.z > 0.5 && th > rad) {
      // Diffraction: the Airy pattern's far field of a circular pupil (Born & Wolf 8.5.2), per unit solid angle,
      // intensity = E (D / lambda)^2 / v^3, v = pi (D / lambda) theta: its asymptotic envelope (the rings averaged),
      // per channel at 610, 550, 465 nm, so the halo is a little wider in red. A point-source law for a disc of
      // radius 0.27 degrees: faded in over two disc radii, where the HDR frame's own disc takes over.
      let lam = vec3f(0.61e-6, 0.55e-6, 0.465e-6);
      let Dl = D / lam;
      let v = PI * Dl * th;
      let airy = sunL.rgb * Dl * Dl / (v * v * v);
      // Polygonal aperture: each straight blade edge diffracts into a streak across it (edge diffraction: along the
      // streak intensity ~ 1/v^2, against the round halo's 1/v^3), so a stopped-down sun shows 2n spikes for odd n
      // blades (n for even). A share f = 10 % of the far field (CHOSEN, restrained) is moved from the halo into the
      // spikes at every radius, the total kept: each spike is a line of constant width (1.2 output px, Gaussian) so its
      // share of a ring of radius r is ns w sqrt(pi) / (2 pi r), and along it the brightness relative to the halo
      // grows as r: the 1/v^2 law. Rounded blades open to a circle near full aperture: f falls with the roundness (C.f.x,
      // dof.js's rule from N).
      var spikes = 1.0;
      if (C.d.w >= 3.0) {
        let toSun = F.viewProj * vec4f(F.sunDir.xyz, 0.0);
        let px2 = 0.5 * F.outRes.y;
        let sp = vec2f(toSun.x / toSun.w, toSun.y / toSun.w) * vec2f(F.outRes.x / F.outRes.y, 1.0) * px2;
        let pp = ndc * vec2f(F.outRes.x / F.outRes.y, 1.0) * px2;
        let dv = pp - sp;
        let rr = max(length(dv), 1.0);
        let a = atan2(dv.y, dv.x);
        let nb = C.d.w;
        let ns = select(2.0 * nb, nb, (nb % 2.0) < 0.5);
        let per = 2.0 * PI / ns;
        let da = a - C.e.x - per * round((a - C.e.x) / per);
        let dperp = rr * sin(abs(da));
        let wpx = 1.2;
        let f = 0.1 * (1.0 - C.f.x);
        spikes = (1.0 - f) + f * exp(-dperp * dperp / (wpx * wpx)) * 2.0 * PI * rr / (ns * wpx * 1.7725);
      }
      c += airy * spikes * smoothstep(rad, rad * 2.5, th);
    }
    // Anamorphic streak (optional, off by default): a horizontal line through the sun, the look of a cylindrical
    // front element's elongated PSF. Energy share C.b.z x 0.3 %, falling as 1 / (1 + |dx| / 0.05) across the frame.
    // An effect for the sun only, CHOSEN: no anamorphic optics are modelled.
    if (C.b.z > 0.0) {
      let toSun = F.viewProj * vec4f(F.sunDir.xyz, 0.0);
      if (toSun.w > 0.0) {
        let sp = vec2f(toSun.x / toSun.w, toSun.y / toSun.w);
        let dy = (ndc.y - sp.y) * F.outRes.y * 0.5;
        let dx = abs(ndc.x - sp.x);
        let per = 0.003 * C.b.z / (F.proj.x * F.proj.y * 4.0 / (F.outRes.x * F.outRes.y)) / (F.outRes.x * 0.6);
        c += sunL.rgb * vec3f(0.55, 0.75, 1.0) * per * exp(-dy * dy / 2.0) / (1.0 + dx / 0.05);
      }
    }
    // ---- flare ghosts: images of the aperture from pairs of reflections (Hullin et al. 2011) ----
    // Each ghost is a copy of the aperture polygon centred on the line through the frame's centre and the sun, at a
    // position along it and a size given by its reflection pair (table in post.js lensGhosts), carrying the sun's
    // energy times the two surfaces' reflectances (thin-film quarter-wave MgF2 coating, per channel) over its area.
    if (C.c.y > 0.5) {
      let toSun = F.viewProj * vec4f(F.sunDir.xyz, 0.0);
      if (toSun.w > 0.0) {
        let asp = F.proj.x / F.proj.y;
        let sp = vec2f(toSun.x / toSun.w, toSun.y / toSun.w) * vec2f(asp, 1.0);
        let pp = ndc * vec2f(asp, 1.0);
        // Only with the sun itself in the frame: an off-frame sun's ghosts are cut by the hood and the lens barrel (and a
        // cockpit's or chase camera's ghosts at these angles are rarely seen at all). Fades over the last 5 % inside.
        let outside = max(abs(sp.x) - asp, abs(sp.y) - 1.0);
        let fade = 1.0 - smoothstep(-0.05, 0.0, outside);
        let sa = F.proj.y * F.proj.y;   // solid angle per unit area of the y-normalised image plane (near the axis)
        let nb = max(C.d.w, 5.0);
        let area1 = 0.5 * nb * sin(2.0 * PI / nb);   // the unit-circumradius polygon's area
        for (var g = 0; g < ${GHOSTS}; g++) {
          let A = C.g[2 * g]; let B = C.g[2 * g + 1];
          let ctr = sp * A.x;
          let d = pp - ctr;
          let r = length(d);
          let rho = A.y;
          if (r > rho * 1.2) { continue; }
          // A ghost on the far side of the axis is the aperture seen inverted.
          let flip = select(0.0, PI, A.x < 0.0);
          // Ghosts are well out of focus (soft edges, 35 % of the radius) and dispersive: the glass's dispersion gives
          // each channel its own ghost size (+-3 %), so a ghost's edge is colour-fringed rather than a hard polygon. CHOSEN.
          let edge = rho * blade(atan2(d.y, d.x), nb, C.e.x + flip, max(A.z, 0.6));
          let soft = rho * 0.35 + 0.004;
          let ins = vec3f(1.0) - smoothstep(edge * vec3f(1.03, 1.0, 0.97) - soft, edge * vec3f(1.03, 1.0, 0.97) + soft, vec3f(r));
          c += sunL.rgb * B.rgb * C.e.w * fade * ins / (area1 * rho * rho * sa);
        }
      }
    }
  }

  // Lens: natural cos^4-like falloff, gentle.
  let vig = 1.0 / pow(1.0 + dot(q, q) * F.look.w, 2.0);
  c *= pow(vig, 1.0 / C.h.x);          // (the film's contrast takes it to the same corners)

  // ---- sensor grain: photon shot noise (Poisson, as a Gaussian of variance n) and read noise ----
  // The HDR value 1.0 is the sensor's saturation (camera.js: saturation-based exposure). An output pixel gathers
  // C.e.y electrons at saturation at ISO 100 (full well x the sensor pixels it bins), 100 / ISO times that at the
  // camera's ISO. Noise per pixel per frame; 70 % luminance, 30 % independent per channel (demosaicked sensor noise
  // is mostly luminance after a camera's chroma denoise: CHOSEN split).
  if (C.b.x > 0.5) {
    let nsat = C.e.y * 100.0 / max(C.a.z, 1.0);
    let h1 = hash22(vec2f(px) + fract(F.misc.y * 0.1234) * 1000.0);
    let h2 = hash22(vec2f(px.yx) + fract(F.misc.y * 0.4321) * 1000.0 + 17.0);
    // Box-Muller: four normal deviates.
    let r1 = sqrt(-2.0 * log(max(h1.x, 1e-7))); let r2 = sqrt(-2.0 * log(max(h2.x, 1e-7)));
    let g0 = r1 * cos(2.0 * PI * h1.y); let g1 = r1 * sin(2.0 * PI * h1.y);
    let g2 = r2 * cos(2.0 * PI * h2.y); let g3 = r2 * sin(2.0 * PI * h2.y);
    let ne = max(c, vec3f(0.0)) * nsat;   // electrons
    let sd = sqrt(ne + C.e.z * C.e.z) / nsat;
    c = max(c + sd * (0.837 * g0 + 0.548 * vec3f(g1, g2, g3)), vec3f(0.0));
  }

  // ---- local tone mapping: the base layer above C.f.z (log2) is compressed toward C.f.z + C.f.w, C.f.y of the way;
  // the gain multiplies the pixel (detail and colour kept). Off: C.f.y = 0. ----
  if (C.f.y > 0.0) {
    let ll = log2(max(dot(c, vec3f(0.2126, 0.7152, 0.0722)), 1e-12));
    let B = ltmBase(i.uv, ll, vec2f(size));
    let d = max(B - C.f.z, 0.0);
    c *= exp2(C.f.y * (d / (1.0 + d / C.f.w) - d));
  }

  if (C.h.x != 1.0 || C.h.y != 1.0) { c *= vec3f(1.0 + max(C.h.z, 0.0), 1.0 + 0.333 * min(C.h.z, 0.0) + C.h.w, 1.0 - C.h.z); c = 0.18 * pow(max(c / 0.18, vec3f(1e-6)), vec3f(C.h.x)); let y = luma(c); c = max(y + (c - y) * C.h.y * mix(1.0, mix(0.5, 1.0, smoothstep(0.0, 0.2, y)), min(1.0, 4.0 * abs(C.h.x - 1.0))), vec3f(0.0)); }          // (and as every camera does, less colour in the shadows)
  var o: vec3f;
  if (F.look.x < 0.5) { o = agxHue(c, C.b.w); } else if (F.look.x < 1.5) { o = aces(c * 0.6); } else if (F.look.x < 2.5) { o = c / (1.0 + c); }
  else { return vec4f(clamp((log2(max(c, vec3f(1e-9))) + 12.0) / 16.0, vec3f(0.0), vec3f(1.0)), 1.0); }   // 3: what the lens hands the display transform, 16 stops from 2^-12, for tools/city/tone.py
  o = oetf(clamp(o, vec3f(0.0), vec3f(1.0)));
  if (C.c.x > 0.5) {
    // The grade (camera.js GRADES): a 32^3 LUT on the display-encoded value, texel centres at (i + 0.5) / 32.
    o = textureSampleLevel(lutT, lin, o * ${(LUT_N - 1) / LUT_N} + ${0.5 / LUT_N}, 0.0).rgb;
  }
  // Triangular dither, one 8-bit step wide.
  let r = hash22(vec2f(px) + F.misc.y * 7.13);
  o += (r.x + r.y - 1.0) / 255.0;
  return vec4f(o, 1.0);
}`;

export const WGSL = { taa: TAA_FS, down: DOWN_FS, up: UP_FS, final: FINAL_FS, hist: HIST_CS, "ltm.splat": LTM_SPLAT_CS, "ltm.blur": LTM_BLUR_CS, mbVel: MB_VEL_FS, mbTile: MB_TILE_FS, mbGather: MB_GATHER_FS, lens: LENS_FS };

/**
 * Thin-film reflectance of one quarter-wave MgF2 layer (n 1.38) on glass (n `glass`), designed for wavelength l0 (um),
 * at normal incidence, at wavelength l (um): the Airy summation of the two interfaces (Hullin et al. 2011, s.4.3, after
 * the standard thin-film formula: r = (r01 + r12 e^(i phi)) / (1 + r01 r12 e^(i phi)), phi = 4 pi n1 d / l).
 */
export function coatingR(l, l0, glass = 1.62) {
  const n0 = 1, n1 = 1.38, d = l0 / (4 * n1), r01 = (n0 - n1) / (n0 + n1), r12 = (n1 - glass) / (n1 + glass);
  const phi = 4 * Math.PI * n1 * d / l, c = Math.cos(phi), s = Math.sin(phi);
  const nr = r01 + r12 * c, ni = r12 * s, dr = 1 + r01 * r12 * c, di = r01 * r12 * s;
  return (nr * nr + ni * ni) / (dr * dr + di * di);
}
/**
 * The ghost table: a CHOSEN set of reflection pairs of a pretend 8-group lens (not a real prescription: Hullin traces one).
 * Each: position along the sun-centre axis (1 = at the sun, 0 the centre, negative across it), radius in frame heights,
 * roundness of its aperture image, the two surfaces' coating design wavelengths (um) and glasses. Energy share per
 * channel = R_a R_b (610, 550, 465 nm).
 */
export function lensGhosts() {
  const T = [
    [0.62, 0.035, 0.0, 0.52, 0.60, 1.52, 1.62], [0.33, 0.08, 0.1, 0.48, 0.55, 1.62, 1.72], [-0.18, 0.05, 0.0, 0.60, 0.50, 1.52, 1.52],
    [-0.42, 0.15, 0.2, 0.55, 0.55, 1.72, 1.62], [-0.70, 0.07, 0.0, 0.50, 0.58, 1.62, 1.52], [-1.05, 0.26, 0.3, 0.57, 0.46, 1.52, 1.72],
    [1.25, 0.11, 0.1, 0.53, 0.53, 1.62, 1.62], [-1.4, 0.40, 0.4, 0.49, 0.62, 1.72, 1.52],
  ];
  // A modern lens is multi-coated: about 0.3 % reflected per surface across the visible, against 1.3 % for the single
  // quarter-wave layer (its mean over 465-610 nm). The single layer's spectral shape (the ghosts' tints) is kept and
  // scaled to that level: MULTICOAT^2 per pair. CHOSEN (a typical multicoat figure, not a measured lens).
  // Restrained further to 0.15 % (current premium broadband coatings; the CG tell is ghosts brighter than real glass
  // makes them, world notebook g01): 0.15 / 1.3. CHOSEN.
  const MULTICOAT = 0.15 / 1.3;
  return T.map(([pos, rad, round, la, lb, ga, gb]) => ({ pos, rad, round, rgb: [0.61, 0.55, 0.465].map((l) => coatingR(l, la, ga) * coatingR(l, lb, gb) * MULTICOAT * MULTICOAT) }));
}

export async function createPost(gpu, frameBuffer, sizes) {
  const { device } = gpu;
  const { ow, oh, atmo, clouds } = sizes;
  const state = sizes.state ?? (() => null);
  const F16 = "rgba16float";
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
  const hist = [tex(gpu, "taa0", F16, ow, oh, "rs"), tex(gpu, "taa1", F16, ow, oh, "rs")];
  const levels = Math.max(3, Math.min(7, Math.floor(Math.log2(Math.min(ow, oh))) - 3));
  const dim = (k) => [Math.max(1, ow >> (k + 1)), Math.max(1, oh >> (k + 1))];
  const down = [], up = [];
  for (let k = 0; k < levels; k++) { const [w, h] = dim(k); down.push(tex(gpu, "bloomD" + k, F16, w, h, k === levels - 1 ? "rso" : "rs")); up.push(tex(gpu, "bloomU" + k, F16, w, h, "rs")); }
  const tw = Math.ceil(ow / MB_TILE), th = Math.ceil(oh / MB_TILE);
  const [bw, bh] = FIT.motionBlur ? [ow, oh] : [1, 1];   // no blur, no targets
  const mbT = { vel: tex(gpu, "mb vel", F16, bw, bh, "rs"), tile: tex(gpu, "mb tile", F16, tw, th, "rs"), nb: tex(gpu, "mb neighbour", F16, tw, th, "rs"), out: tex(gpu, "mb out", F16, bw, bh, "rs") };
  // The lens's state: 3 texels, f32 (texel 2 holds illuminance in lux, past fp16's range by day).
  const lensTex = tex(gpu, "lens", "rgba32float", 3, 1, "rso");
  const incBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let incBusy = false, incPending = false;
  const pTaa = await fullscreenPipeline(gpu, "taa", TAA_FS, [F16]);
  const pDown = await fullscreenPipeline(gpu, "bloom down", DOWN_FS, [F16]);
  const pDownE = await fullscreenPipeline(gpu, "bloom down E", DOWN_FS, [F16], { entry: "fsE" });
  const pDown0 = await fullscreenPipeline(gpu, "bloom down0", DOWN_FS, [F16], { entry: "fsFirst" });
  const pDown0E = await fullscreenPipeline(gpu, "bloom down0 E", DOWN_FS, [F16], { entry: "fsFirstE" });
  const pUp = await fullscreenPipeline(gpu, "bloom up", UP_FS, [{ format: F16, blend: { color: { srcFactor: "constant", dstFactor: "one-minus-constant" }, alpha: { srcFactor: "one", dstFactor: "zero" } } }]);
  const pCopy = await fullscreenPipeline(gpu, "bloom copy", UP_FS, [F16]);
  // PSF bloom: each level's tent-filtered downsample times its weight (blend constant), then the coarser sum added on.
  const pCopyW = await fullscreenPipeline(gpu, "bloom copy w", UP_FS, [{ format: F16, blend: { color: { srcFactor: "constant", dstFactor: "zero" }, alpha: { srcFactor: "one", dstFactor: "zero" } } }]);
  const pUpAdd = await fullscreenPipeline(gpu, "bloom up add", UP_FS, [{ format: F16, blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "one", dstFactor: "zero" } } }]);
  const pFinal = await fullscreenPipeline(gpu, "final", FINAL_FS, [gpu.format]);
  const pLens = await fullscreenPipeline(gpu, "lens", LENS_FS, ["rgba32float"]);
  const pMbVel = await fullscreenPipeline(gpu, "mb vel", MB_VEL_FS, [F16]);
  const pMbTile = await fullscreenPipeline(gpu, "mb tile", MB_TILE_FS, [F16]);
  const pMbNb = await fullscreenPipeline(gpu, "mb neighbour", MB_TILE_FS, [F16], { entry: "fsNeighbor" });
  const pMb = await fullscreenPipeline(gpu, "mb", MB_GATHER_FS, [F16]);
  const pLtmSplat = device.createComputePipeline({ label: "ltm splat", layout: "auto", compute: { module: await shader(gpu, "ltm splat", LTM_SPLAT_CS), entryPoint: "main" } });
  const pLtmBlur = device.createComputePipeline({ label: "ltm blur", layout: "auto", compute: { module: await shader(gpu, "ltm blur", LTM_BLUR_CS), entryPoint: "main" } });
  const LG = [Math.ceil(ow / LTM_CELL), Math.ceil(oh / LTM_CELL)], ltmBytes = LG[0] * LG[1] * LTM_Z * 8;
  const ltmRaw = device.createBuffer({ label: "ltm grid", size: ltmBytes, usage: GPUBufferUsage.STORAGE });
  const ltmBlur = device.createBuffer({ label: "ltm grid blurred", size: ltmBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const ltmDims = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ltmDims, 0, new Uint32Array([LG[0], LG[1], LTM_Z, 0]));
  const ltmBlurGroup = device.createBindGroup({ layout: pLtmBlur.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ltmRaw } }, { binding: 1, resource: { buffer: ltmBlur } }, { binding: 2, resource: { buffer: ltmDims } }] });
  const pHist = device.createComputePipeline({ label: "histogram", layout: "auto", compute: { module: await shader(gpu, "histogram", HIST_CS), entryPoint: "main" } });

  // The camera uniform.
  const CU = new Float32Array(28 + 8 * GHOSTS);
  const camBuf = device.createBuffer({ size: CU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const ghosts = lensGhosts();
  ghosts.forEach((g, k) => { CU.set([g.pos, g.rad, g.round, 0, ...g.rgb, 0], 28 + 8 * k); });
  // Grade LUT (3D, 32^3), built when a grade is first asked for; a 1^3 placeholder otherwise.
  const lutDummy = device.createTexture({ label: "lut dummy", size: [1, 1, 1], dimension: "3d", format: F16, usage: GPUTextureUsage.TEXTURE_BINDING });
  let lutName = "neutral", lutTex = null;
  const f16 = (x) => { const f = new Float32Array([x]), u = new Uint32Array(f.buffer)[0]; const s = (u >> 16) & 0x8000, e = ((u >> 23) & 255) - 112, m = u & 0x7fffff; if (e <= 0) return s; if (e >= 31) return s | 0x7c00; return s | (e << 10) | (m >> 13); };
  function setGrade(name) {
    const data = gradeLut(name);
    if (!data) { lutName = "neutral"; return; }
    lutTex ??= device.createTexture({ label: "grade lut", size: [LUT_N, LUT_N, LUT_N], dimension: "3d", format: F16, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const h = new Uint16Array(data.length); for (let i = 0; i < data.length; i++) h[i] = f16(data[i]);
    device.queue.writeTexture({ texture: lutTex }, h, { bytesPerRow: LUT_N * 8, rowsPerImage: LUT_N }, [LUT_N, LUT_N, LUT_N]);
    lutName = name; finalGroups = null; dofFinal = null;
  }

  const U = { binding: 0, resource: { buffer: frameBuffer } };
  const CB = { resource: { buffer: camBuf } };
  const views = { hist: hist.map((t) => t.createView()), down: down.map((t) => t.createView()), up: up.map((t) => t.createView()), mb: Object.fromEntries(Object.entries(mbT).map(([k, t]) => [k, t.createView()])), lens: lensTex.createView() };
  let taaGroups = null, inputs = null;
  const one = (p, view) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }] });
  const two = (p, view) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: lin }] });
  // Sources by index: 0, 1 the TAA histories; 2 the motion blur's output; 3 depth of field's output.
  const srcView = (i) => (i < 2 ? views.hist[i] : i === 2 ? views.mb.out : dof.outView);
  const g = { down0: new Map(), down0E: new Map() };
  const gDown0 = (p, i) => { const m = p === pDown0 ? g.down0 : g.down0E; if (!m.has(i)) m.set(i, two(p, srcView(i))); return m.get(i); };
  const gDownK = down.map((_, k) => (k === 0 ? null : two(pDown, views.down[k - 1])));
  const gDownKE = down.map((_, k) => (k === 0 ? null : two(pDownE, views.down[k - 1])));
  const gUpFromDown = two(pCopy, views.down[levels - 1]);
  const gUpK = up.map((_, k) => (k === levels - 1 ? null : two(pUp, views.up[k + 1])));
  const gCopyDown = down.map((_, k) => two(pCopy, views.down[k]));
  const gCopyW = down.map((_, k) => two(pCopyW, views.down[k]));
  const gUpAdd = up.map((_, k) => (k === levels - 1 ? null : two(pUpAdd, views.up[k + 1])));
  let finalGroups = null, dofFinal = null;
  const finalGroup = (i) => {
    finalGroups ??= new Map();
    if (!finalGroups.has(i)) finalGroups.set(i, device.createBindGroup({ layout: pFinal.getBindGroupLayout(0), entries: [U, { binding: 1, resource: srcView(i) }, { binding: 2, resource: views.up[0] }, { binding: 3, resource: lin }, { binding: 4, ...CB }, { binding: 5, resource: views.lens }, { binding: 6, resource: (lutName !== "neutral" && lutTex ? lutTex : lutDummy).createView({ dimension: "3d" }) }, { binding: 7, resource: { buffer: ltmBlur } }, { binding: 8, resource: inputs.depthView }] }));
    return finalGroups.get(i);
  };
  const histBuf = device.createBuffer({ size: HIST_BINS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const histRead = device.createBuffer({ size: HIST_BINS * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  // Splat bind groups by source view (depth of field's output can be rebuilt: keyed by the view object).
  const ltmSplatCache = new Map();
  const ltmSplatGroup = (i) => {
    const v = srcView(i);
    if (!ltmSplatCache.has(v)) ltmSplatCache.set(v, device.createBindGroup({ layout: pLtmSplat.getBindGroupLayout(0), entries: [{ binding: 0, resource: v }, { binding: 1, resource: { buffer: ltmRaw } }] }));
    return ltmSplatCache.get(v);
  };
  const histGroups = [0, 1].map((h) => device.createBindGroup({ layout: pHist.getBindGroupLayout(0), entries: [{ binding: 0, resource: views.hist[h] }, { binding: 1, resource: { buffer: histBuf } }] }));
  const [mw, mh] = dim(levels - 1);
  const rowBytes = Math.ceil(mw * 8 / 256) * 256;
  const meterBuf = device.createBuffer({ size: rowBytes * mh, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let meterBusy = false, meterPending = false, meterKind = "hist";
  const half = (h) => { const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 31, f = h & 1023; return s * (e === 0 ? f * 2 ** -24 : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * 2 ** (e - 15)); };
  let flip = 0;
  // Depth of field: off (null) unless setDof gave a lens. It reads the TAA history or the motion blur's output.
  const dof = await createDof(gpu, frameBuffer, { ow, oh, histViews: [...views.hist, views.mb.out] });
  let lens = null;
  let mbGroups = null, lensGroup = null;
  let psfKey = "", psf = null, lastTime = null, frameDt = 1 / 60, lastAdapt = null, readout = null;

  /** The incident meter's last reading { direct, sky, lux, cloudT } (lux on a horizontal plane at the camera), or null. */
  let incident = null;
  async function readIncident() {
    if (incBusy || !incPending) return incident;
    incBusy = true; incPending = false;
    try {
      await incBuf.mapAsync(GPUMapMode.READ, 0, 16);
      const v = new Float32Array(incBuf.getMappedRange(0, 16).slice(0));
      incBuf.unmap();
      const lux = v[0] + v[1];   // not a number: as good as none (camera.js lightLost)
      incident = Number.isFinite(lux) ? { direct: v[0], sky: v[1], lux, cloudT: v[2] } : { direct: 0, sky: 0, lux: 0, cloudT: 1 };
    } finally { incBusy = false; }
    return incident;
  }

  /** S.camera, made from the URL the first time it is asked for. */
  function camera() {
    const S = state();
    if (!S) return cameraFromQuery(new URLSearchParams(""));
    S.camera ??= cameraFromQuery(typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams(""));
    return S.camera;
  }

  function writeCamera() {
    const S = state(), cam = camera();
    // The lens in photo mode carries its own f-number; otherwise the camera's.
    let N = lens?.N ?? cam.N, t = cam.t;
    // Program line (auto exposure only, no lens set): when the ISO this exposure needs at the camera's N and t passes
    // isoAuto (6400), the camera first opens the aperture to Nmin (2) and then slows the shutter to tMax (1/30 s), the
    // order of a camera's program mode in low light; the ISO is what is left. Night frames therefore get a wider
    // aperture (more diffraction-free, fewer spikes), a longer shutter (more motion blur) and less grain than a fixed
    // f/5.6 1/120 would. CHOSEN limits.
    if (S && cam.iso == null && !lens) {
      const need = isoFor(S.exposure, N, t), isoAuto = cam.isoAuto ?? 6400;
      if (need > isoAuto) {
        const Nmin = Math.min(N, cam.Nmin ?? 2), stopsN = 2 * Math.log2(N / Nmin), stopsHave = Math.log2(need / isoAuto);
        N = N / 2 ** (Math.min(stopsN, stopsHave) / 2);
        const left = stopsHave - Math.min(stopsN, stopsHave), tMax = Math.max(t, cam.tMax ?? 1 / 30);
        t = Math.min(tMax, t * 2 ** left);
      }
    }
    const aspect = ow / oh, sensorH = aspect >= 1.5 ? 36 / aspect : 24, sensorW = sensorH * aspect;
    // Manual exposure: ISO, aperture and shutter set it (the meter is not used).
    if (S && cam.iso != null) { S.autoExposure = false; S.exposure = exposureOf(N, cam.t, cam.iso) * 2 ** (S.ev ?? 0); }
    readout = cameraReadout({ ...cam, N, t }, S?.exposure ?? 1e-4);
    // Frame interval: from the page's clock when it runs (stepCapture advances S.time), else the camera's frame rate.
    if (S) { if (lastTime !== null && S.time > lastTime) frameDt = Math.min(0.25, S.time - lastTime); lastTime = S.time; }
    const key = `${N}|${ow}|${sensorW.toFixed(3)}|${cam.veil}|${levels}`;
    if (key !== psfKey) { psfKey = key; psf = psfWeights({ N, outW: ow, sensorW, veil: cam.veil, levels }); }
    if (cam.grade !== lutName && !(cam.grade === "neutral" && lutName === "neutral")) setGrade(cam.grade);
    // ISO for the grain: base 100 at least (a brighter scene than ISO 100 allows is taken as an ND filter, the cinema
    // practice), at most isoMax (beyond it the camera would open the shutter or aperture; CHOSEN 51200).
    const iso = Math.min(cam.isoMax ?? 51200, Math.max(100, readout.iso));
    // Electrons at saturation per output pixel at ISO 100: a full-frame 24 MP sensor (6000 px wide, 50,000 e- full
    // well at base ISO, typical of the class; read noise 3 e- per photosite), binned to the output width. CHOSEN class.
    const bin = (6000 / ow) ** 2, fw = 50000 * bin, rn = 3 * Math.sqrt(bin);
    const blades = lens?.blades ?? cam.blades;
    CU.set([N, t, iso, cam.motionBlur ? t / frameDt : 0,
      cam.grain ? 1 : 0, cam.ca, cam.anamorphic, cam.huePreserve,
      lutName !== "neutral" ? 1 : 0, cam.flare ? 1 : 0, cam.sunPsf ? 1 : 0, cam.psf ? 1 : 0,
      sensorH, psf.total, psf.flat, blades,
      lens?.rotation ?? 0.3, fw, rn, cam.flareGain ?? 1,
      Math.min(1, Math.max(0, (3 - Math.log2(N)) / 2.5)), cam.ltm, Math.log2(LTM_GREY) + cam.ltmT, cam.ltmK,
      S?.film?.contrast ?? 1, S?.film?.colour ?? 1, S?.film?.warm ?? 0, S?.film?.green ?? 0], 0);
    device.queue.writeBuffer(camBuf, 0, CU);
    return cam;
  }

  return {
    hist, levels, dof,
    /**
     * The lens for depth of field, or null for none (the passes are then skipped: no cost). p: { focalMm, N, focus (m,
     * Infinity allowed), sensorH (mm), near (m, the frame's near plane), blades (0 round, else the count; hex: true = 6),
     * rotation, debug, maxFrac }: see dof.js.
     */
    setDof(p) {
      lens = p ? { ...p, blades: p.blades ?? (p.hex ? 6 : 0) } : null;
      if (p) dof.setLens(lensCoc(p, oh, p.near ?? 0.3), lens);
    },
    dofOn: () => !!lens,
    setInputs(hdrView, motionView, depthView) {
      dof.setDepth(depthView); finalGroups = null;
      inputs = { hdrView, motionView, depthView };
      taaGroups = [0, 1].map((h) => device.createBindGroup({ layout: pTaa.getBindGroupLayout(0), entries: [U, { binding: 1, resource: hdrView }, { binding: 2, resource: views.hist[1 - h] }, { binding: 3, resource: motionView }, { binding: 4, resource: depthView }, { binding: 5, resource: lin }] }));
      mbGroups = {
        vel: device.createBindGroup({ layout: pMbVel.getBindGroupLayout(0), entries: [U, { binding: 1, ...CB }, { binding: 2, resource: motionView }, { binding: 3, resource: depthView }] }),
        tile: one(pMbTile, views.mb.vel), nb: one(pMbNb, views.mb.tile),
        gather: [0, 1].map((h) => device.createBindGroup({ layout: pMb.getBindGroupLayout(0), entries: [U, { binding: 2, resource: views.hist[h] }, { binding: 3, resource: views.mb.vel }, { binding: 4, resource: views.mb.nb }] })),
      };
      lensGroup = atmo && clouds ? device.createBindGroup({ layout: pLens.getBindGroupLayout(0), entries: [U, { binding: 1, resource: views.down[levels - 1] }, { binding: 2, resource: depthView }, { binding: 3, resource: hdrView }, { binding: 4, resource: atmo.trans.createView() }, { binding: 5, resource: lin },
        { binding: 6, resource: { buffer: clouds.shadow.buffer } }, { binding: 7, resource: clouds.shadow.view }, { binding: 8, resource: atmo.irr.createView() }] }) : null;
    },
    /** TAA into the next history, motion blur, depth of field, metering, bloom, the lens, the display transform. */
    encode(enc, target, prof) {
      flip = 1 - flip;
      const cam = writeCamera();
      // "bloom<" starts the clock of a chain of passes and "bloom>" stops it, so that all of it is timed.
      const stamp = (n) => (!n ? undefined : n.endsWith("<") ? prof?.first(n.slice(0, -1)) : n.endsWith(">") ? prof?.last(n.slice(0, -1)) : prof?.writes(n));
      const run = (pipe, group, view, name, blendK = null, overlay = null) => {
        const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }], timestampWrites: stamp(name) });
        pass.setPipeline(pipe); pass.setBindGroup(0, group);
        if (blendK !== null) pass.setBlendConstant([blendK, blendK, blendK, 1]);
        pass.draw(3);
        // Both tent filters blend into the same attachment. Keep the first
        // result on the tile rather than storing it and loading it back.
        if (overlay) {
          pass.setPipeline(overlay.pipe); pass.setBindGroup(0, overlay.group);
          if (overlay.weight !== undefined) pass.setBlendConstant([overlay.weight, overlay.weight, overlay.weight, 1]);
          pass.draw(3);
        }
        pass.end();
      };
      run(pTaa, taaGroups[flip], views.hist[flip], "taa");
      let src = flip;
      if (cam.motionBlur && FIT.motionBlur) {
        run(pMbVel, mbGroups.vel, views.mb.vel, "mb<");
        run(pMbTile, mbGroups.tile, views.mb.tile);
        run(pMbNb, mbGroups.nb, views.mb.nb);
        run(pMb, mbGroups.gather[flip], views.mb.out, "mb>");
        src = 2;
      }
      if (lens) { dof.encode(enc, src, prof); src = 3; }
      // Metering: the histogram of the TAA-resolved frame (before blur and bloom), read back by meter().
      meterKind = cam.meter;
      if (!meterBusy && meterKind !== "legacy") {
        enc.clearBuffer(histBuf);
        const pass = enc.beginComputePass({ timestampWrites: stamp("meter") });
        pass.setPipeline(pHist); pass.setBindGroup(0, histGroups[flip]);
        pass.dispatchWorkgroups(Math.ceil(ow / 32), Math.ceil(oh / 32)); pass.end();
        enc.copyBufferToBuffer(histBuf, 0, histRead, 0, HIST_BINS * 4);
        meterPending = true;
      }
      if (cam.ltm > 0) {
        const pass = enc.beginComputePass({ timestampWrites: prof?.writes("ltm") });
        pass.setPipeline(pLtmSplat); pass.setBindGroup(0, ltmSplatGroup(src)); pass.dispatchWorkgroups(LG[0], LG[1]);
        pass.setPipeline(pLtmBlur); pass.setBindGroup(0, ltmBlurGroup); pass.dispatchWorkgroups(Math.ceil(LG[0] / 8), Math.ceil(LG[1] / 8), LTM_Z);
        pass.end();
      }
      if (cam.psf) {
        run(pDown0E, gDown0(pDown0E, src), views.down[0], "bloom<");
        for (let k = 1; k < levels; k++) run(pDownE, gDownKE[k], views.down[k]);
        // Explicit weights: up[k] = w_k tent(down[k]) + tent(up[k + 1]).
        run(pCopyW, gCopyW[levels - 1], views.up[levels - 1], null, psf.w[levels - 1]);
        for (let k = levels - 2; k >= 0; k--) { run(pCopyW, gCopyW[k], views.up[k], k ? null : "bloom>", psf.w[k], { pipe: pUpAdd, group: gUpAdd[k] }); }
      } else {
        run(pDown0, gDown0(pDown0, src), views.down[0], "bloom<");
        for (let k = 1; k < levels; k++) run(pDown, gDownK[k], views.down[k]);
        // Upsample: each level starts as its own downsample, then the blurred coarser level is blended over it.
        run(pCopy, gUpFromDown, views.up[levels - 1]);
        for (let k = levels - 2; k >= 0; k--) { run(pCopy, gCopyDown[k], views.up[k], k ? null : "bloom>", null, { pipe: pUp, group: gUpK[k], weight: 0.62 }); }
      }
      if (lensGroup) {
        run(pLens, lensGroup, views.lens, "lens");
        if (!incBusy) { enc.copyTextureToBuffer({ texture: lensTex, origin: [2, 0, 0] }, { buffer: incBuf, bytesPerRow: 256 }, [1, 1]); incPending = true; }
      }
      run(pFinal, finalGroup(src), target, "final");
      if (!meterBusy && meterKind === "legacy") { enc.copyTextureToBuffer({ texture: down[levels - 1] }, { buffer: meterBuf, bytesPerRow: rowBytes }, [mw, mh]); meterPending = true; }
    },
    /** Log-average luminance of the pre-exposed frame (the metered band, camera.js) and its maximum, or null while a read is in flight. */
    async meter() {
      if (meterBusy || !meterPending) return null;
      meterBusy = true; meterPending = false;
      try {
        if (meterKind !== "legacy") {
          await histRead.mapAsync(GPUMapMode.READ);
          const h = new Uint32Array(histRead.getMappedRange().slice(0));
          histRead.unmap();
          const m = meterHistogram(h);
          return m && (meterKind === "incident" ? { ...m, incident: await readIncident() } : m);
        }
        await meterBuf.mapAsync(GPUMapMode.READ);
        const d = new Uint16Array(meterBuf.getMappedRange().slice(0));
        meterBuf.unmap();
        let s = 0, ws = 0, mx = 0;
        for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
          const o = (y * rowBytes) / 2 + x * 4;
          const l = 0.2126 * half(d[o]) + 0.7152 * half(d[o + 1]) + 0.0722 * half(d[o + 2]);
          const cx = (x + 0.5) / mw - 0.5, cy = (y + 0.5) / mh - 0.5;
          const w = Math.exp(-(cx * cx + cy * cy) * 4);
          s += Math.log(Math.max(l, 1e-6)) * w; ws += w; mx = Math.max(mx, l);
        }
        return { logAvg: Math.exp(s / ws), max: mx };
      } finally { meterBusy = false; }
    },
    /** Which meter: "incident" (meter() then carries .incident), "hist" or "legacy". */
    meterKind: () => meterKind,
    /** One step of the exposure toward `target` (camera.js adapt: separate light and dark rates, wall-clock time). */
    adapt(cur, target) {
      const now = performance.now() / 1000, dt = lastAdapt === null ? 1 / 60 : Math.min(0.25, now - lastAdapt);
      lastAdapt = now;
      return adapt(cur, target, dt);
    },
    /** The camera's derived numbers: { ev100, iso, N, t } and the PSF fit. */
    readout: () => ({ ...readout, psf: psf && { w: psf.w, flat: psf.flat, total: psf.total, err: psf.err } }),
    current: () => hist[flip],
  };
}
