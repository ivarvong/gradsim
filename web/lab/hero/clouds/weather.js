// The weather: a small authored state, and from it a "weather map" the march reads instead of evaluating the field
// per sample. The map is a camera-centred clipmap (three square levels, each 8x coarser than the last, snapped to
// their texel grids in the wind-advected frame, so they are redrawn only when the camera has moved 16 texels).
// Nothing tiles: every cloud is placed by integer hashes of its world cell, so a field seen from 75,000 ft has no
// repeat. Texel (rgba16float): r = cumulus core (0 rim .. 1 centre), g = thickness of the cumulus here (its dome's
// height at the centre) as a fraction of the shell's thickness, b = stratocumulus deck amount, a = horizontal distance to the nearest
// cumulus column in units of SDF_M metres (for empty-space skipping).
import { fullscreenPipeline } from "../gpu.js";

export const SDF_M = 8192;
export const WX_N = [1024, 1024, 512];

/** Authored states. cover: cumulus sky fraction asked for; growth: vertical development (thickness / radius);
 *  towers: how much of the field is towering cumulus; deck: stratocumulus amount; cirrus: high thin cloud amount;
 *  base, deckBase: metres above sea level; wind: from-direction degrees true and m/s at the cloud base. */
export const PRESETS = {
  clear:     { cover: 0.00, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.00 },
  cirrus:    { cover: 0.00, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.55 },
  few:       { cover: 0.12, growth: 0.8, towers: 0.00, deck: 0.00, cirrus: 0.20 },
  scattered: { cover: 0.34, growth: 1.0, towers: 0.05, deck: 0.00, cirrus: 0.25 },
  broken:    { cover: 0.62, growth: 1.0, towers: 0.08, deck: 0.25, cirrus: 0.15 },
  overcast:  { cover: 0.30, growth: 0.8, towers: 0.00, deck: 1.00, cirrus: 0.00 },
  deck:      { cover: 0.10, growth: 0.9, towers: 0.03, deck: 0.72, cirrus: 0.20 },
  towers:    { cover: 0.30, growth: 1.3, towers: 0.55, deck: 0.00, cirrus: 0.30 },
  building:  { cover: 0.45, growth: 1.5, towers: 0.30, deck: 0.10, cirrus: 0.20 },
};
export const DEFAULT_STATE = {
  ...PRESETS.scattered, preset: "scattered",
  base: 1500, deckBase: 1700, deckThick: 450, cirrusAlt: 9800, seed: 7, variability: 0.6,
  wind: [250, 9], shear: 0.25,           // shear: extra metres of downwind drift per metre of height (dimensionless)
  density: 1.0,                         // multiplies the extinction (0.05 /m in a core)
  offset: [0, 0],                       // slides the whole field (m east, m south): pick the sky over a shot
};

/** Thickness of the marched shell above the cumulus base, from what the state can grow. */
export function shellThickness(s) {
  const hum = 1650 * 0.62 * 1.35 * 1.6 * s.growth;
  const t = s.towers > 0.001 ? 6800 : Math.min(hum, 6800);
  return Math.max(t, s.deck > 0.001 ? s.deckBase + s.deckThick + 250 - s.base : 0, 700);
}

const GEN_FS = /* wgsl */`
struct Gen { rect: vec4f, a: vec4f, b: vec4f, c: vec4f }   // rect: x0, z0 (advected m), texel m, supersamples
@group(0) @binding(0) var<uniform> G: Gen;                // a: cover, growth, towers, deck; b: shell thickness m, seed, variability, sdf scale
const SDF_M: f32 = ${SDF_M}.0;
fn hashU(x0: u32) -> u32 { var x = x0; x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
fn h2(c: vec2i, seed: u32) -> vec4f {
  let h = hashU(u32(c.x) + hashU(u32(c.y) + seed * 0x9e3779b9u));
  let a = hashU(h ^ 0x68bc21ebu); let b = hashU(a ^ 0x02e5be93u); let d = hashU(b ^ 0x5f356495u);
  return vec4f(f32(h >> 8u), f32(a >> 8u), f32(b >> 8u), f32(d >> 8u)) / 16777216.0;
}
fn vn(p: vec2f, seed: u32) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i, seed).x, h2(i + vec2i(1, 0), seed).x, u.x), mix(h2(i + vec2i(0, 1), seed).x, h2(i + vec2i(1, 1), seed).x, u.x), u.y);
}
fn fbm2(p: vec2f, seed: u32) -> f32 { return vn(p, seed) * 0.5 + vn(p * 2.03 + 11.3, seed + 1u) * 0.27 + vn(p * 4.11 + 5.9, seed + 2u) * 0.15 + vn(p * 8.3 + 2.1, seed + 3u) * 0.08; }
/** 2D Worley, 1 at a point. */
fn wor2(p: vec2f, seed: u32) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); var d = 9.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec2i(x, y); let q = vec2f(o) + h2(i + o, seed).xy - f; d = min(d, dot(q, q)); } }
  return 1.0 - clamp(sqrt(d), 0.0, 1.0);
}
/** Regional (mesoscale) modulation of how much grows where, 0..2 with mean about 1. */
fn regional(c: vec2f, seed: u32) -> f32 {
  let r = fbm2(c / 55000.0 + 3.7, seed + 900u) * 0.7 + fbm2(c / 17000.0 + 9.1, seed + 950u) * 0.3;
  return clamp((r - 0.5) * 3.4 + 1.0, 0.0, 2.0);
}
fn field(q0: vec2f) -> vec4f {
  let seed = u32(G.b.y);
  let cover = G.a.x; let growth = G.a.y; let towers = G.a.z; let shell = G.b.x;
  // The outlines are warped so no cloud is a disc.
  let warp = (vec2f(fbm2(q0 / 1900.0, seed + 40u), fbm2(q0 / 1900.0 + 31.7, seed + 41u)) - 0.5) * 620.0
           + (vec2f(vn(q0 / 430.0, seed + 42u), vn(q0 / 430.0 + 7.7, seed + 43u)) - 0.5) * 170.0;
  let q = q0 + warp;
  var free = 1.0; var tsum = 0.0; var wsum = 0.0; var sdf = SDF_M;
  for (var s = 0; s < 3; s++) {
    let cell = select(select(7600.0, 760.0, s == 1), 1650.0, s == 0);
    let amount = select(cover, towers, s == 2);
    if (amount <= 0.001) { continue; }
    let gi = vec2i(floor(q / cell));
    for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
      let id = gi + vec2i(x, y);
      let r = h2(id, seed + u32(s) * 977u); let r2 = h2(id, seed + u32(s) * 977u + 331u);
      let c = (vec2f(id) + 0.5 + (r.xy - 0.5) * 0.6) * cell;
      let local = amount * mix(1.0, regional(c, seed + u32(s) * 13u), G.b.z);
      // Towers are few; fair-weather cumulus fill in with the cover asked for.
      let p = select(local * 1.9 + 0.02, local * 0.75, s == 2);
      if (r.z >= p) { continue; }
      let R = cell * mix(0.30, 0.62, r.w) * select(0.75 + 0.6 * min(local, 1.0), 0.62, s == 2);
      let d = length(q - c);
      sdf = min(sdf, d - R);
      if (d < R) {
        // Humilis and mediocris are as thick as they are wide times the growth; towers take most of the shell.
        var thick = R * (0.7 + 0.9 * r2.x) * growth;
        if (s == 2) { thick = shell * (0.42 + 0.55 * r2.x) * min(0.8 + 0.25 * growth, 1.0); }
        thick = min(thick, shell * 0.97);
        // Smooth fields only (the march builds the dome from them): the core falls linearly to the rim and
        // overlapping clouds merge as a product; the thickness is each cloud's own, blended where they overlap.
        let k = 1.0 - d / R;
        free *= 1.0 - k;
        tsum += k * k * thick; wsum += k * k;
      }
    } }
    // Columns outside the 5 x 5 neighbourhood are at least this far away.
    sdf = min(sdf, cell * select(1.36, 1.8, s == 2));
  }
  let core = 1.0 - free;
  var top = tsum / max(wsum, 1e-6);
  // Turrets: neighbouring parts of one cloud stop at different heights.
  let tw = wor2(q0 / 900.0, seed + 60u);
  top *= 0.76 + 0.24 * tw * (2.0 - tw);
  // Stratocumulus: a sheet broken along closed cells, thick in the cells and thin or open between them.
  var deck = 0.0;
  if (G.a.w > 0.001) {
    let cells = wor2(q0 / 3400.0 + warp / 5200.0, seed + 70u);
    let f = fbm2(q0 / 21000.0, seed + 71u) * 0.55 + fbm2(q0 / 5200.0, seed + 72u) * 0.25 + cells * 0.33;
    let a = G.a.w;
    deck = smoothstep(1.02 - a * 1.05, 1.22 - a * 0.9, f + 0.42) * (0.45 + 0.55 * smoothstep(0.05, 0.5, cells));
  }
  // The distance was measured in the warped plane, whose metric differs from the world's by the warp's slope (up
  // to ~1.2): scale it to stay conservative, and leave a texel and a half for the filtering of the map.
  return vec4f(core, top / shell, deck, clamp((sdf * 0.45 - 1.5 * G.rect.z) / SDF_M, 0.0, 1.0));
}
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let n = i32(G.rect.w);
  var s = vec4f(0.0); var sd = 1.0;
  for (var y = 0; y < n; y++) { for (var x = 0; x < n; x++) {
    let o = (vec2f(f32(x), f32(y)) + 0.5) / f32(n);
    let v = field(G.rect.xy + (floor(i.pos.xy) + o) * G.rect.z);
    s += v; sd = min(sd, v.a);
  } }
  s /= f32(n * n);
  return vec4f(s.rgb, sd);
}`;

/** Sampling side, shared by the march and the shadow pass. Needs CloudU (index.js) as CU, wxT, linC. q is in the
 *  advected frame: world xz minus the wind's accumulated drift. */
export const WX_SAMPLE_WGSL = /* wgsl */`
const SDF_M: f32 = ${SDF_M}.0;
fn wxLevel(q: vec2f, k: i32) -> vec4f {
  let r = CU.wx[k];
  return textureSampleLevel(wxT, linC, (q - r.xy) * r.z, k, 0.0);
}
/** Weather at q. The levels are nested squares about the camera; they cross-fade over the outer 12 % of each. */
fn wxAt(q: vec2f) -> vec4f {
  let c0 = CU.wx[0]; let c1 = CU.wx[1];
  let m0 = max(abs((q.x - c0.x) * c0.z - 0.5), abs((q.y - c0.y) * c0.z - 0.5)) * 2.0;
  if (m0 < 0.88) { return wxLevel(q, 0); }
  let m1 = max(abs((q.x - c1.x) * c1.z - 0.5), abs((q.y - c1.y) * c1.z - 0.5)) * 2.0;
  if (m0 < 1.0) { return mix(wxLevel(q, 0), wxLevel(q, 1), (m0 - 0.88) / 0.12); }
  if (m1 < 0.88) { return wxLevel(q, 1); }
  if (m1 < 1.0) { return mix(wxLevel(q, 1), wxLevel(q, 2), (m1 - 0.88) / 0.12); }
  return wxLevel(q, 2);
}
`;

export const WGSL = { gen: GEN_FS };

/** The clipmap. update(camAdvXZ, altitude, state) redraws what moved; rects() gives each level's x0, z0, 1/extent. */
export async function createWeatherMap(gpu) {
  const { device } = gpu;
  const N = Math.max(...WX_N);
  const texture = device.createTexture({ label: "cloud weather", format: "rgba16float", size: [N, N, 3], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const layerViews = [0, 1, 2].map((k) => texture.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1 }));
  const pipe = await fullscreenPipeline(gpu, "cloud weather", GEN_FS, ["rgba16float"]);
  const bufs = [0, 1, 2].map(() => device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
  const groups = bufs.map((b) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }] }));
  const rect = [null, null, null], key = [null, null, null];
  let redraws = 0;
  return {
    texture, view: texture.createView({ dimension: "2d-array" }),
    /** Every level covers N texels of the full texture; a level with fewer texels of its own uses a larger texel. */
    update(cam, alt, s, shell) {
      const k0 = alt < 6000 ? 0 : alt < 14000 ? 1 : 2;
      const stateKey = [s.cover, s.growth, s.towers, s.deck, s.seed, s.variability, shell, k0].join();
      let enc = null;
      for (let k = 0; k < 3; k++) {
        const texel = 32 * 2 ** k0 * 8 ** k * (N / WX_N[k]), n = WX_N[k], snap = texel * 16;
        const cx = Math.round(cam[0] / snap) * snap, cz = Math.round(cam[1] / snap) * snap;
        const kk = stateKey + "," + cx + "," + cz;
        rect[k] = [cx - n * texel / 2, cz - n * texel / 2, 1 / (N * texel), texel];
        if (key[k] === kk) continue;
        key[k] = kk; redraws++;
        device.queue.writeBuffer(bufs[k], 0, new Float32Array([rect[k][0], rect[k][1], texel, k === 0 ? 1 : k === 1 ? 2 : 3,
          s.cover, s.growth, s.towers, s.deck, shell, s.seed, s.variability, 0, 0, 0, 0, 0]));
        enc ??= device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: layerViews[k], loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
        pass.setViewport(0, 0, n, n, 0, 1); pass.setScissorRect(0, 0, n, n);
        pass.setPipeline(pipe); pass.setBindGroup(0, groups[k]); pass.draw(3); pass.end();
      }
      if (enc) device.queue.submit([enc.finish()]);
    },
    rects: () => rect, redraws: () => redraws,
  };
}
