// WGSL of the vegetation lab (lab.html): a small forward renderer for a row of grown trees, in linear HDR with a
// filmic tonemap. It reuses the module's own shader code wherever the module has it:
//   PIGMENT_WGSL (species.js): the leaf pigment model, leafRefl, leafTrans; WIND_WGSL (shaders.js): windMove;
//   BARK_WGSL (shaders.js): barkHeight; FRAME_WGSL (../shaders/common.js): noise and helpers.
// What is the lab's own (and so approximate against the hero renderer): the sky (an analytic clear sky after the cloud
// lab's, not the atmosphere LUTs), the sky's irradiance (a three-colour dome: zenith, horizon, ground, not an SH
// projection of the sky), one sun shadow map over the row (not the cascades), Lambert diffuse plus a GGX lobe for the
// leaf cuticle (the hero's lighting pass has its own leaf BRDF in lighting.js), and no TAA (MSAA 4x with
// alpha-to-coverage instead).
import { FRAME_WGSL } from "../shaders/common.js";
import { PIGMENT_WGSL } from "./species.js";
import { WIND_WGSL, BARK_WGSL } from "./shaders.js";
import { LAD_MAX, DENSITY_GRID } from "./grow.js";

export const LAB_FLOATS = 80;

const LAB_WGSL = /* wgsl */`
struct Lab {
  viewProj: mat4x4f,
  shadowVP: mat4x4f,
  eye: vec4f,      // xyz; w time (s)
  sun: vec4f,      // unit vector toward the sun; w exposure (linear multiplier)
  opt: vec4f,      // stage (1-based), sun occluder (0 shadow map, 1 crown grid, 2 none), index list (0 L0, 1 L1), selected tree
  wind: vec4f,     // the direction the air moves toward (x, z), speed m/s, gustiness 0..1
  season: vec4f,   // day of year, painted tiles per species, trees, shadow map texel (uv)
  res: vec4f,      // viewport w, h, x, y (px)
  camR: vec4f,     // camera right; w tan(half fov y)
  camU: vec4f,     // camera up; w aspect
  camF: vec4f,     // camera forward; w ground grid on
  look: vec4f,     // ground albedo, sky brightness, spare, spare
}
// a: root x, root z, top of the density box (m), half-width of the density box
// b: species, first atlas layer, vigour, tendency to red;  c: lateness (days), index, random, height (m)
// d: crown radius, crown base, selected, spare
struct Tree { a: vec4f, b: vec4f, c: vec4f, d: vec4f }
@group(0) @binding(0) var<uniform> U: Lab;
@group(0) @binding(1) var<storage, read> TR: array<Tree>;
@group(0) @binding(2) var<storage, read> SP: array<Species>;
@group(0) @binding(3) var atlasA: texture_2d_array<f32>;
@group(0) @binding(4) var atlasN: texture_2d_array<f32>;
@group(0) @binding(5) var atlasS: sampler;
@group(0) @binding(6) var densT: texture_3d<f32>;
@group(0) @binding(7) var densS: sampler;
@group(0) @binding(8) var shadowT: texture_depth_2d;
@group(0) @binding(9) var shadowS: sampler_comparison;

// ---- sky and sun (the lab's own: after the cloud lab's analytic clear sky) ----
fn sunE() -> vec3f {
  let m = 1.0 / max(U.sun.y + 0.06, 0.03);
  return vec3f(20.0) * exp(-vec3f(0.05, 0.105, 0.24) * m) * smoothstep(-0.06, 0.02, U.sun.y);
}
fn skyL(d: vec3f) -> vec3f {
  let day = smoothstep(-0.12, 0.25, U.sun.y);
  let t = pow(1.0 - max(d.y, 0.0), 3.0);
  let zen = mix(vec3f(0.02, 0.035, 0.09), vec3f(0.16, 0.36, 0.9), day);
  let hor = mix(vec3f(0.5, 0.28, 0.16), vec3f(0.8, 0.9, 1.05), smoothstep(0.0, 0.5, U.sun.y)) * mix(0.25, 1.0, day);
  let c = dot(d, U.sun.xyz);
  let glow = sunE() * (0.012 * pow(max(c, 0.0), 6.0) + 0.08 * pow(max(c, 0.0), 180.0));
  return (mix(zen, hor, t) + glow) * U.look.y;
}
/** Irradiance on a surface of normal n from the sky dome and the lit ground below (CHOSEN three-colour dome). */
fn skyIrr(n: vec3f) -> vec3f {
  let up = skyL(vec3f(0.0, 1.0, 0.0));
  let hz = normalize(vec3f(U.sun.x, 0.0, U.sun.z) + vec3f(0.0, 0.2, 0.0));
  let hor = 0.5 * (skyL(hz) + skyL(normalize(vec3f(-hz.x, hz.y, -hz.z))));
  let dome = mix(hor, up, 0.45);
  let ground = U.look.x * (sunE() * max(U.sun.y, 0.0) + PI * dome) / PI;
  return PI * mix(ground, mix(dome, up, sat(n.y) * 0.4), smoothstep(-0.9, 0.6, n.y));
}
fn srgb(c: vec3f) -> vec3f {
  let x = clamp(c, vec3f(0.0), vec3f(1.0));
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}
/** Filmic tonemap (Narkowicz 2015, the ACES fit) after the exposure. */
fn tonemap(c: vec3f) -> vec3f {
  let x = c * U.sun.w;
  return srgb((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}
fn viewDir(pos: vec2f) -> vec3f {
  let ndc = vec2f((pos.x - U.res.z) / U.res.x * 2.0 - 1.0, 1.0 - (pos.y - U.res.w) / U.res.y * 2.0);
  return normalize(U.camF.xyz + U.camR.xyz * ndc.x * U.camR.w * U.camU.w + U.camU.xyz * ndc.y * U.camR.w);
}

// ---- the sun's shadow map over the row ----
fn shadowAt(world: vec3f, ng: vec3f) -> f32 {
  // Offsets toward the sun and off the surface: a leaf must not shadow itself (a backlit leaf is its own occluder).
  let p = U.shadowVP * vec4f(world + U.sun.xyz * 0.12 + ng * 0.03, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || p.z <= 0.0 || p.z >= 1.0) { return 1.0; }
  var s = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    s += textureSampleCompareLevel(shadowT, shadowS, uv + vec2f(f32(x), f32(y)) * U.season.w * 1.2, p.z + 0.00002);
  } }
  return s / 9.0;
}

// ---- the crown's leaf-area grid (grow.js), as CROWN_WGSL reads it in the module ----
fn ladAt(k: u32, pl: vec3f) -> f32 {
  let T = TR[k];
  let u = vec3f((pl.x + T.a.w) / (2.0 * T.a.w), pl.y / T.a.z, (pl.z + T.a.w) / (2.0 * T.a.w));
  if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return 0.0; }
  let G = ${DENSITY_GRID}.0;
  let w = (f32(k) + clamp(u.z, 0.5 / G, 1.0 - 0.5 / G)) / U.season.z;
  return textureSampleLevel(densT, densS, vec3f(u.x, u.y, w), 0.0).r * ${LAD_MAX.toFixed(1)};
}
/** The share of the sun's beam reaching pl (tree space) through the crown (the module's crownSun: 6 steps, G = 0.5). */
fn crownSun(k: u32, pl: vec3f, L: vec3f) -> f32 {
  let step = TR[k].a.w * 0.3;
  var tau = 0.0;
  for (var i = 0; i < 6; i++) { tau += ladAt(k, pl + L * (step * (f32(i) + 0.6))); }
  return exp(-tau * step * 0.5);
}

// ---- trees ----
struct VIn {
  @location(0) p: vec3f, @location(1) n: vec4f, @location(2) uv: vec2f, @location(3) m: vec4f, @location(4) w: vec4f,
  @builtin(instance_index) ii: u32,
}
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec4f,          // u, v, atlas layer, leaf (1) or bark (0)
  @location(3) misc: vec4f,        // the card's (stem's) random, sky visibility, sun through the crown grid, along
  @location(4) crown: vec3f,       // the crown's outward normal (an ellipsoid about its middle)
  @location(5) @interpolate(flat) tree: u32,
  @location(6) bark: vec2f,        // stem radius (m), branching order
}
fn posed(i: VIn) -> vec3f {
  let T = TR[i.ii];
  let root = vec3f(T.a.x, 0.0, T.a.y);
  let wv = vec4f(i.w.xyz, i.w.w * 255.0);
  return root + i.p + windMove(i.p, root, T.c.w, T.c.z, wv, normalize(i.n.xyz), U.eye.w, U.wind);
}
fn atlasUV(i: VIn, T: Tree) -> vec4f {
  let leaf = step(0.5, i.m.z);
  var u = i.uv.x - 2.0 * floor(i.uv.x * 0.5);
  let tile = i.m.x * 255.0;
  if (leaf > 0.5 && tile > U.season.y - 0.5) { u = 1.0 - u; }   // tiles beyond the painted ones are their mirror images
  return vec4f(u, i.uv.y, T.b.y + floor((tile + 0.5) % U.season.y), leaf);
}
@vertex fn vsTree(i: VIn) -> VOut {
  var o: VOut;
  let T = TR[i.ii];
  o.world = posed(i);
  o.pos = U.viewProj * vec4f(o.world, 1.0);
  o.normal = normalize(i.n.xyz);
  o.uv = atlasUV(i, T);
  let R = max(T.d.x, 0.5);
  let cy = (T.d.y + T.a.z) * 0.5; let ry = max((T.a.z - T.d.y) * 0.5, 0.5);
  o.crown = vec3f(i.p.x / R, (i.p.y - cy) / ry * (R / ry), i.p.z / R);
  let L = normalize(U.sun.xyz);
  o.misc = vec4f(i.m.y, max(i.n.w, 0.0), crownSun(i.ii, i.p + L * 0.35, L), i.m.w);
  o.tree = i.ii;
  o.bark = vec2f(floor(i.uv.x * 0.5) * 0.01, i.w.w * 255.0);
  return o;
}
fn leafRand(card: f32, texel: f32) -> f32 { return fract(card * 0.63 + texel * 0.37 + card * texel * 3.0); }
fn ggx(n: vec3f, v: vec3f, l: vec3f, rough: f32) -> f32 {
  let h = normalize(v + l); let a = rough * rough; let a2 = a * a;
  let nh = max(dot(n, h), 0.0); let nl = max(dot(n, l), 0.0); let nv = max(dot(n, v), 1e-3);
  let d = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  let k = a * 0.5; let g = 1.0 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k));
  let f = 0.04 + 0.96 * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  return d * g * f * 0.25 * nl;
}
fn hue(x: f32) -> vec3f { return clamp(abs(fract(vec3f(x) + vec3f(0.0, 0.667, 0.333)) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0)); }
fn heat(x: f32) -> vec3f { return mix(vec3f(0.03, 0.04, 0.12), mix(vec3f(0.75, 0.25, 0.1), vec3f(1.0, 0.95, 0.75), smoothstep(0.4, 1.0, x)), smoothstep(0.0, 0.5, x)); }

@fragment fn fsTree(i: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let T = TR[i.tree];
  let sp = SP[u32(T.b.x + 0.5)];
  let A = textureSample(atlasA, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  let Nt = textureSample(atlasN, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
  let aw = max(fwidth(A.a), 1e-4);
  let leafy = i.uv.w > 0.5;
  let stage = i32(U.opt.x + 0.5);
  let toEye = U.eye.xyz - i.world;
  let Vv = normalize(toEye);
  let px = length(toEye) * U.camR.w * 2.0 / U.res.y;   // metres per pixel here
  let dpx = dpdx(i.world); let dpy = dpdy(i.world);
  var ng = normalize(i.normal);

  // Stage 8: cards. Every leaf card as a flat-coloured quad with its rows outlined; no alpha test.
  if (stage == 8) {
    if (!leafy) { return vec4f(srgb(vec3f(0.12 + 0.3 * max(dot(ng, U.sun.xyz), 0.0))), 1.0); }
    let fw = fwidth(i.uv.xy) * 1.5;
    let e = min(min(i.uv.x, 1.0 - i.uv.x) / fw.x, min(abs(fract(i.uv.y * 2.0 + 0.5) - 0.5) * 2.0 / (fw.y * 2.0), 1e3));
    var c = mix(hue(i.misc.x), vec3f(1.0), 0.35) * (0.55 + 0.45 * abs(dot(ng, U.sun.xyz)));
    c = mix(vec3f(0.02), c, smoothstep(0.5, 1.5, e));
    c = mix(c, c * vec3f(0.6, 0.6, 1.0), select(0.0, 0.5, A.a < 0.5));
    return vec4f(srgb(c), 1.0);
  }

  var alb: vec3f; var trans = vec3f(0.0); var n = ng; var occ: f32; var rough: f32; var alpha = 1.0; var nForSun = ng;
  if (!leafy) {
    // Bark: the module's relief, as a bump from screen-space derivatives (Mikkelsen 2010).
    let r = max(i.bark.x, 0.01);
    let ang = i.uv.x * 6.2831853;
    let q = vec3f(cos(ang) * r, sin(ang) * r, i.uv.y);
    let kind = floor(sp.bark.w);
    let scale = select(0.045, 0.02, r < 0.05);
    let fade = 1.0 - smoothstep(0.25, 1.0, px / scale);
    let h = mix(0.6, barkHeight(q, kind, scale), fade);
    let dh = vec2f(dpdx(h), dpdy(h)) * scale * 0.9;
    let r1 = cross(dpy, n); let r2 = cross(n, dpx); let det = dot(dpx, r1);
    n = normalize(abs(det) * n - sign(det) * (dh.x * r1 + dh.y * r2));
    alb = sp.bark.rgb * (0.45 + 0.75 * h) * (0.85 + 0.3 * vnoise3(q * 2.0));
    occ = mix(0.25, 1.0, i.misc.y) * (0.55 + 0.45 * h);
    rough = 0.85;
    nForSun = n;
  } else {
    if (A.a < 0.5 - 0.5 * aw) { discard; }
    let blade = A.b > 0.5;
    let lr = leafRand(i.misc.x, A.g);
    let pg = leafPigments(sp, U.season.x, T.c.x, i.misc.y, lr, T.b.w, T.b.z);
    if (blade && pg.present < 0.5) { discard; }
    alb = sp.bark.rgb * 1.3;
    if (blade) { alb = leafRefl(pg.load) * (A.r * 1.9921875); trans = leafTrans(pg.load) * (Nt.b * 0.9) * (A.r * 1.9921875); }
    // Two-sided: the card's normal toward the eye, the atlas normal in the card's frame (from derivatives).
    if (dot(n, Vv) < 0.0) { n = -n; }
    let dux = dpdx(i.uv.xy); let duy = dpdy(i.uv.xy);
    let Tt = normalize(dpx * duy.y - dpy * dux.y + vec3f(1e-6)); let B = normalize(cross(n, Tt));
    let tn = (Nt.rg * 2.0 - 1.0) * (1.0 - smoothstep(0.02, 0.12, px / 0.1) * 0.6);
    var nl = normalize(n + Tt * tn.x - B * tn.y);
    if (dot(nl, Vv) < 0.0) { nl = normalize(nl - 2.0 * dot(nl, Vv) * Vv); }
    // A crown is lit as a mass as well as leaf by leaf: lean the leaf's normal toward the crown's (as the module does).
    n = normalize(mix(nl, normalize(i.crown + vec3f(1e-5)), 0.38));
    nForSun = n;
    occ = mix(0.3, 1.0, i.misc.y);
    rough = mix(mix(0.62, 0.36, sp.spring.w), 0.82, smoothstep(0.01, 0.12, px));
    alpha = clamp((A.a - 0.5) / aw + 0.5, 0.0, 1.0);
  }

  // The sun's visibility, by the chosen occluder.
  let mode = i32(U.opt.y + 0.5);
  var vis = 1.0;
  if (mode == 0) { vis = shadowAt(i.world, ng); } else if (mode == 1) { vis = i.misc.z; }
  vis *= smoothstep(-0.02, 0.03, U.sun.y);

  if (stage == 2) { return vec4f(srgb(alb), alpha); }
  if (stage == 3) { return vec4f(n * 0.5 + 0.5, alpha); }
  if (stage == 4) { return vec4f(srgb(vec3f(i.misc.y)), alpha); }
  if (stage == 5) { return vec4f(srgb(heat(vis)), alpha); }

  let L = U.sun.xyz;
  let Es = sunE() * vis;
  let ndl = dot(nForSun, L);
  var c = alb / PI * (Es * max(ndl, 0.0) + skyIrr(n) * occ);
  // Light through the blade: the sun behind the leaf (leafTrans), and the sky seen through it.
  c += trans / PI * (Es * max(-ndl, 0.0) + skyIrr(-n) * occ * 0.6);
  // Light carried through the crown by transmission from leaf to leaf: the occluders treat a leaf as opaque, but a
  // blade passes ~a third of the light (leafTrans), so a shadowed leaf with the sun behind still glows. CHOSEN
  // second-order term: one more transmission, through the share of the beam the occluder took, in the leaf's own
  // colour; the path-traced reference (several orders, measured leaf optics) would give more in dense crowns.
  if (leafy) { c += trans / PI * sunE() * smoothstep(-0.02, 0.03, U.sun.y) * (1.0 - vis) * max(-ndl, 0.0) * (trans * 2.2) * i.misc.y; }
  c += Es * ggx(n, Vv, L, rough) * select(0.3, 1.0, leafy);
  return vec4f(tonemap(c), alpha);
}

struct SOut { @builtin(position) pos: vec4f, @location(0) uv: vec4f, @location(1) misc: vec2f, @location(2) @interpolate(flat) tree: u32 }
@vertex fn vsShadow(i: VIn) -> SOut {
  var o: SOut;
  let T = TR[i.ii];
  o.pos = U.shadowVP * vec4f(posed(i), 1.0);
  o.uv = atlasUV(i, T);
  o.misc = vec2f(i.m.y, max(i.n.w, 0.0));
  o.tree = i.ii;
  return o;
}
@fragment fn fsShadow(i: SOut) {
  if (i.uv.w > 0.5) {
    let A = textureSample(atlasA, atlasS, i.uv.xy, i32(i.uv.z + 0.5));
    if (A.a < 0.5) { discard; }
    let T = TR[i.tree];
    let pg = leafPigments(SP[u32(T.b.x + 0.5)], U.season.x, T.c.x, 0.7, leafRand(i.misc.x, A.g), T.b.w, T.b.z);
    if (A.b > 0.5 && pg.present < 0.5) { discard; }
  }
}

// ---- sky, ground, atlas overlay ----
struct FOut { @builtin(position) pos: vec4f }
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> FOut {
  var o: FOut;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}
@fragment fn fsSky(i: FOut) -> @location(0) vec4f {
  let d = viewDir(i.pos.xy);
  let stage = i32(U.opt.x + 0.5);
  if (stage >= 2 && stage <= 5) { return vec4f(srgb(vec3f(0.05, 0.055, 0.065)), 1.0); }
  var c = skyL(d);
  // the sun's disc
  c += sunE() * 2000.0 * smoothstep(0.99996, 0.99999, dot(d, U.sun.xyz));
  return vec4f(tonemap(c), 1.0);
}
struct GOut { @builtin(position) pos: vec4f, @location(0) world: vec3f }
@vertex fn vsGround(@builtin(vertex_index) i: u32) -> GOut {
  var o: GOut;
  let c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
  o.world = vec3f(c[i].x * 3000.0, 0.0, c[i].y * 3000.0);
  o.pos = U.viewProj * vec4f(o.world, 1.0);
  return o;
}
@fragment fn fsGround(i: GOut) -> @location(0) vec4f {
  let stage = i32(U.opt.x + 0.5);
  let mode = i32(U.opt.y + 0.5);
  var vis = 1.0;
  if (mode != 2) { vis = shadowAt(i.world, vec3f(0.0, 1.0, 0.0)); }
  vis *= smoothstep(-0.02, 0.03, U.sun.y);
  // A neutral ground (grey, a faint 5 m grid for scale) that fades into the horizon.
  let g = abs(fract(i.world.xz / 5.0 + 0.5) - 0.5) * 5.0 / max(fwidth(i.world.xz), vec2f(1e-4));
  let line = (1.0 - smoothstep(0.5, 1.5, min(g.x, g.y))) * U.camF.w * (1.0 - smoothstep(60.0, 400.0, length(i.world - U.eye.xyz)));
  let alb = vec3f(U.look.x) * (1.0 - 0.12 * line);
  if (stage == 2) { return vec4f(srgb(alb), 1.0); }
  if (stage == 3) { return vec4f(0.5, 1.0, 0.5, 1.0); }
  if (stage == 4) { return vec4f(srgb(vec3f(1.0)), 1.0); }
  if (stage == 5) { return vec4f(srgb(heat(vis)), 1.0); }
  var c = alb / PI * (sunE() * vis * max(U.sun.y, 0.0) + skyIrr(vec3f(0.0, 1.0, 0.0)));
  let d = length(i.world - U.eye.xyz);
  c = mix(c, skyL(normalize(vec3f(i.world.x - U.eye.x, 0.02, i.world.z - U.eye.z))), smoothstep(400.0, 2800.0, d));
  return vec4f(tonemap(c), 1.0);
}
/** Stage 6: the painted atlas, each tile as the shader colours it on this date (left) and its normal layer (right). */
@fragment fn fsAtlas(i: FOut) -> @location(0) vec4f {
  let tiles = i32(U.season.y + 0.5);
  let nl = i32(U.season.z + 0.5) * tiles;
  let pairs = 4;
  let rows = (nl + pairs - 1) / pairs;
  let x0 = U.res.x * 0.0 + 300.0; let y0 = 16.0;
  let tw = min((U.res.x - x0 - 16.0) / f32(pairs * 2), (U.res.y - 2.0 * y0) / f32(rows));
  let q = (i.pos.xy - vec2f(x0, y0)) / tw;
  let bg = vec4f(srgb(vec3f(0.018, 0.02, 0.026)), 1.0);
  if (q.x < 0.0 || q.y < 0.0 || q.x >= f32(pairs * 2) || q.y >= f32(rows)) { return bg; }
  let cx = i32(floor(q.x)); let cy = i32(floor(q.y));
  let layer = cy * pairs + cx / 2;
  if (layer >= nl) { return bg; }
  let uv = fract(q);
  let f = fract(q) ; let edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * tw;
  let A = textureSample(atlasA, atlasS, uv, layer);
  let N = textureSample(atlasN, atlasS, uv, layer);
  let T = TR[layer / tiles];
  let sp = SP[u32(T.b.x + 0.5)];
  var c = vec3f(0.11, 0.115, 0.125);
  if (cx % 2 == 0) {
    if (A.a >= 0.5) {
      let pg = leafPigments(sp, U.season.x, T.c.x, 0.7, leafRand(0.5, A.g), T.b.w, T.b.z);
      var alb = sp.bark.rgb * 1.3;
      if (A.b > 0.5) { alb = leafRefl(pg.load) * (A.r * 1.9921875); if (pg.present < 0.5) { alb = vec3f(0.2, 0.2, 0.22); } }
      c = alb * 2.2;
    }
  } else {
    c = select(vec3f(0.11, 0.115, 0.125), N.rgb, A.a >= 0.5);
    return vec4f(select(srgb(c), c, A.a >= 0.5), 1.0);
  }
  if (edge < 1.0) { c = vec3f(0.3); }
  return vec4f(srgb(c), 1.0);
}
`;

/** Stage 9: the impostor bake shown as its texture grid; the cell nearest the camera's direction outlined. */
export const IMP_WGSL = /* wgsl */`
struct ImpU { rect: vec4f, cam: vec4f }   // rect: x, y, size (px), views per side; cam: hemi-octahedral uv of the camera, px scale
@group(0) @binding(0) var<uniform> I: ImpU;
@group(0) @binding(1) var impT: texture_2d<f32>;
@group(0) @binding(2) var impS: sampler;
struct FOut { @builtin(position) pos: vec4f }
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> FOut {
  var o: FOut;
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  return o;
}
@fragment fn fsImp(i: FOut) -> @location(0) vec4f {
  let q = (i.pos.xy - I.rect.xy) / I.rect.z;
  if (any(q < vec2f(0.0)) || any(q >= vec2f(1.0))) { return vec4f(0.075, 0.08, 0.09, 1.0); }
  let V = I.rect.w;
  let cell = q * V;
  let c = textureSampleLevel(impT, impS, q, 0.0);   // resolved MSAA over a clear of 0: premultiplied by coverage
  let ch = select(0.16, 0.2, (i32(floor(cell.x * 6.0)) + i32(floor(cell.y * 6.0))) % 2 == 0);
  var col = vec3f(ch) * (1.0 - c.a) + c.rgb;
  let f = fract(cell); let ppx = I.rect.z / V;
  let edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * ppx;
  if (edge < 0.75 * I.cam.z) { col = vec3f(0.32); }
  if (all(floor(cell) == floor(I.cam.xy * V)) && edge < 3.0 * I.cam.z) { col = vec3f(1.0, 0.72, 0.42); }
  return vec4f(col, 1.0);
}`;

export const labWGSL = () => "diagnostic(off, derivative_uniformity);\n" + FRAME_WGSL + PIGMENT_WGSL + WIND_WGSL + BARK_WGSL + LAB_WGSL;
