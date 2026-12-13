// WGSL for the aircraft lab page (lab.html / lab.js). No DOM, no GPU at import time: `WGSL = { name: code }` so a node
// script can hand each module to naga. The lab is its own small forward renderer on a neutral stage; it shares nothing
// with the hero renderer but the generated model's data layout (render.js: 44 bytes a vertex; the lab appends one
// float, the mean length of the edges at that vertex, for the triangle-density view).
export const MAX_MATERIALS = 256, MAX_CHARTS = 64;
export const VIEWS = ["material", "normals", "ao", "charts", "zebra", "uv", "parts", "density"];
export const LINE = { none: 0, butt: 1, lap: 2, rivets: 3, double: 4, screws: 5, hinge: 6 };

const COMMON = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,     // reversed-Z, infinite far
  lightVP: mat4x4f,      // the key light's orthographic shadow matrix (depth 0..1, nearer is smaller)
  eye: vec4f,            // xyz; w = near plane (m)
  light: vec4f,          // unit vector toward the key light; w = its strength
  p: vec4f,              // view mode, wireframe on, time, selected part index (-1 none)
  q: vec4f,              // ground y, exposure, shadow on, chart lines over the material view
  res: vec4f,            // width, height, 1/w, 1/h
}
struct Part { model: mat4x4f, color: vec4f, info: vec4f }      // color: rgb the part's flat colour, a highlight; info: index, transparent, interior, 0
struct Material { base: vec4f, surf: vec4f }                   // rgb + metallic; roughness, coat, kind, emissive
struct Materials { m: array<Material, ${MAX_MATERIALS}> }
struct Line { a: vec4f, b: vec4f }                             // pos, lo, hi, kind; pitch, off, side, strength
struct Chart { range: vec4u, feat: vec4u, bays: vec4f }
struct Charts { c: array<Chart, ${MAX_CHARTS}> }
struct Feature { a: vec4f, b: vec4f }
const PI: f32 = 3.14159265;
fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
// The stage's light: a neutral studio. A pale overcast dome, a grey floor, one long soft box overhead and a fill
// strip low on one side, so a curved skin carries highlights whose edges show any kink in curvature.
fn env(d: vec3f, rough: f32) -> vec3f {
  let up = sat(d.y);
  var c = mix(vec3f(0.62, 0.64, 0.68), vec3f(0.30, 0.35, 0.45), pow(up, 0.55));
  let g = mix(vec3f(0.20, 0.20, 0.20), vec3f(0.11, 0.11, 0.115), sat(-d.y * 3.0));
  let soft = 0.02 + rough * rough * 0.6;
  c = mix(g, c, smoothstep(-soft, soft, d.y));
  // Soft box: a strip along x overhead.
  let bx = smoothstep(0.30 + soft, 0.30 - soft, abs(d.z / max(d.y, 1e-3) - 0.25)) * smoothstep(1.6 + soft * 3.0, 1.6 - soft * 3.0, abs(d.x / max(d.y, 1e-3))) * step(0.0, d.y);
  c += vec3f(2.6, 2.55, 2.45) * bx * (1.0 - 0.7 * rough);
  // Fill strip, low on the -z side.
  let fx = smoothstep(0.10 + soft, 0.10 - soft, abs(d.y - 0.22)) * smoothstep(0.2, 0.6, -d.z);
  c += vec3f(0.9, 0.95, 1.05) * fx * (1.0 - 0.7 * rough);
  return mix(c, vec3f(0.38, 0.39, 0.41), sat(rough * rough * 1.2));
}
fn tone(c: vec3f) -> vec3f {
  let x = c * 0.9;
  let t = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return pow(clamp(t, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
}
`;

const SCENE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var shadowT: texture_depth_2d;
@group(0) @binding(2) var shadowS: sampler_comparison;
@group(1) @binding(0) var<uniform> P: Part;
@group(2) @binding(0) var<uniform> M: Materials;
@group(2) @binding(1) var<uniform> CH: Charts;
@group(2) @binding(2) var<storage, read> LN: array<Line>;
@group(2) @binding(3) var<storage, read> FT: array<Feature>;
@group(2) @binding(4) var artT: texture_2d<f32>;   // the cockpit's printed artwork (art.js), sampled by uv for kind 5
@group(2) @binding(5) var artS: sampler;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec4f,
  @location(3) @interpolate(flat) ids: vec4u,
  @location(4) ao: f32,
  @location(5) edge: f32,
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec4f, @location(3) k: vec4u, @location(4) edge: f32) -> VOut {
  var o: VOut;
  let w = (P.model * vec4f(p, 1.0)).xyz;
  o.pos = F.viewProj * vec4f(w, 1.0);
  o.world = w; o.normal = (P.model * vec4f(n, 0.0)).xyz; o.uv = uv; o.ids = k; o.ao = f32(k.y) / 255.0; o.edge = edge;
  return o;
}
// The wireframe's lines: the same vertices drawn a hair nearer the eye.
@vertex fn vsLine(@location(0) p: vec3f) -> @builtin(position) vec4f {
  let w = (P.model * vec4f(p, 1.0)).xyz;
  return F.viewProj * vec4f(F.eye.xyz + (w - F.eye.xyz) * 0.9985, 1.0);
}
@fragment fn fsLine() -> @location(0) vec4f { return vec4f(0.0, 0.0, 0.0, 0.45); }
@vertex fn vsShadow(@location(0) p: vec3f) -> @builtin(position) vec4f { return F.lightVP * (P.model * vec4f(p, 1.0)); }
fn shadowAt(world: vec3f, N: vec3f) -> f32 {
  if (F.q.z < 0.5) { return 1.0; }
  let q = F.lightVP * vec4f(world + N * 0.012, 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return 1.0; }
  var s = 0.0;
  let tx = 1.0 / 2048.0;
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) { s += textureSampleCompareLevel(shadowT, shadowS, uv + vec2f(f32(i), f32(j)) * tx * 1.3, q.z - 0.0012); } }
  return s / 9.0;
}
fn wrapd(c: f32, sp: f32) -> f32 { return (fract(c / sp + 0.5) - 0.5) * sp; }
fn palette(k: f32) -> vec3f { return 0.55 + 0.42 * cos(6.28318 * (k * 0.381966 + vec3f(0.0, 0.33, 0.67))); }
// A chart's layout drawn plainly: x seams (0..1), y fasteners (0..1). Every line of the chart is tried (the lab can
// afford it; render.js searches).
fn chartLines(chart: u32, uv: vec4f, fw: f32) -> vec2f {
  let C = CH.c[min(chart, ${MAX_CHARTS - 1}u)];
  let sc = max(uv.zw, vec2f(1e-4));
  var o = vec2f(0.0);
  let w = max(0.0012, fw * 1.1); let R = max(0.003, fw * 1.2);
  for (var ax = 0; ax < 2; ax++) {
    let start = select(C.range.x, C.range.z, ax == 1); let count = min(select(C.range.y, C.range.w, ax == 1), 600u);
    let cc = select(uv.x, uv.y, ax == 1); let oo = select(uv.y, uv.x, ax == 1);
    let m = select(sc.x, sc.y, ax == 1); let mo = select(sc.y, sc.x, ax == 1);
    for (var k = 0u; k < count; k++) {
      let L = LN[start + k];
      if (oo < L.a.y || oo > L.a.z) { continue; }
      let d = (cc - L.a.x) * m;
      if (abs(d) > 0.03) { continue; }
      let kind = i32(L.a.w + 0.5);
      if (kind == ${LINE.butt} || kind == ${LINE.lap} || kind == ${LINE.screws} || kind == ${LINE.hinge}) { o.x = max(o.x, smoothstep(w, w * 0.4, abs(d)) * select(1.0, 0.6, kind == ${LINE.lap})); }
      if (L.b.x > 0.0 && kind != ${LINE.butt} && kind != ${LINE.hinge}) {
        let sp = select(0.0, 0.0085, kind == ${LINE.double});
        let e = abs(d * L.b.z - L.b.y) - sp;
        let q = vec2f(e, wrapd(oo * mo, L.b.x));
        let rr = select(R, R * 1.4, kind == ${LINE.screws});
        o.y = max(o.y, smoothstep(rr, rr * 0.6, length(q)));
      } else if (kind == ${LINE.rivets} || kind == ${LINE.double}) { o.y = max(o.y, smoothstep(w, w * 0.4, abs(d)) * 0.5); }
    }
  }
  for (var k = 0u; k < min(C.feat.y, 64u); k++) {
    let f = FT[C.feat.x + k];
    let q = (uv.xy - f.a.xy) * sc;
    var sd: f32;
    if (f.b.y > 0.5) { sd = length(q) - f.a.z; } else { let e = abs(q) - (f.a.zw - f.b.x); sd = length(max(e, vec2f(0.0))) + min(max(e.x, e.y), 0.0) - f.b.x; }
    o.x = max(o.x, smoothstep(w, w * 0.4, abs(sd)));
  }
  return o;
}
fn heat(t: f32) -> vec3f {
  // red (sub-pixel triangles) -> yellow -> green -> cyan -> blue (large triangles)
  let x = sat(t) * 4.0;
  if (x < 1.0) { return mix(vec3f(0.9, 0.05, 0.05), vec3f(0.95, 0.85, 0.1), x); }
  if (x < 2.0) { return mix(vec3f(0.95, 0.85, 0.1), vec3f(0.15, 0.75, 0.2), x - 1.0); }
  if (x < 3.0) { return mix(vec3f(0.15, 0.75, 0.2), vec3f(0.1, 0.7, 0.8), x - 2.0); }
  return mix(vec3f(0.1, 0.7, 0.8), vec3f(0.12, 0.2, 0.8), x - 3.0);
}
// rgb, and in a the alpha a transparent part should be blended with.
fn surface(i: VOut, front: bool) -> vec4f {
  let duvx = dpdx(i.uv.xy); let duvy = dpdy(i.uv.xy);   // for the art's filtering (uniform control flow)
  // Derivatives first (uniform control flow).
  let fw = length(abs(dpdx(i.world)) + abs(dpdy(i.world))) * 0.7;
  let m = M.m[min(i.ids.x, ${MAX_MATERIALS - 1}u)];
  var N = normalize(i.normal);
  if (!front) { N = -N; }
  let V = normalize(F.eye.xyz - i.world);
  let L = F.light.xyz;
  let nl = sat(dot(N, L));
  let nv = max(dot(N, V), 1e-3);
  let view = i32(F.p.x + 0.5);
  let R = reflect(-V, N);
  let lam = 0.35 + 0.65 * (0.5 + 0.5 * dot(N, normalize(L + vec3f(0.0, 0.6, 0.0))));
  let kind = i32(m.surf.z + 0.5);
  let glass = kind == 3;
  var c = vec3f(0.0); var a = 1.0;
  if (view == 0) {
    var albedo = m.base.rgb; let metal = m.base.a; let rough = max(m.surf.x, 0.04);
    if (kind == 5) { albedo = textureSampleGrad(artT, artS, i.uv.xy, duvx, duvy).rgb; }
    if (F.q.w > 0.5 && i.ids.z > 0u) { let l = chartLines(i.ids.z, i.uv, fw); albedo *= 1.0 - 0.6 * max(l.x, l.y * 0.8); }
    let sh = shadowAt(i.world, N);
    let f0 = mix(vec3f(0.04), albedo, metal);
    let H = normalize(V + L); let nh = sat(dot(N, H)); let vh = sat(dot(V, H));
    let al = rough * rough; let a2 = al * al;
    let dd = nh * nh * (a2 - 1.0) + 1.0; let D = a2 / (PI * dd * dd + 1e-7);
    let vis = 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2) + 1e-5);
    let Fs = f0 + (vec3f(1.0) - f0) * pow(1.0 - vh, 5.0);
    let E = vec3f(1.0, 0.97, 0.92) * F.light.w * sh;
    let ao = i.ao;
    c = (albedo * (1.0 - metal) / PI + Fs * D * vis) * E * nl;
    c += albedo * (1.0 - metal) * mix(vec3f(0.16, 0.16, 0.16), vec3f(0.42, 0.44, 0.48), N.y * 0.5 + 0.5) * ao;
    let fr = f0 + (max(vec3f(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
    c += env(R, rough) * fr * mix(1.0, ao, 0.7);
    if (m.surf.y > 0.0) { let fc = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * m.surf.y; c = c * (1.0 - fc) + env(R, 0.05) * fc; }
    if (m.surf.w > 0.0) { c += albedo * 1.5; }
    if (kind == 6) { c = vec3f(0.002); }
    if (glass) {
      let fg = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
      let tint = m.base.rgb; let clear = min(tint.r, min(tint.g, tint.b));
      c = env(R, 0.03) * fg + Fs * D * vis * E * nl;
      a = sat(0.05 + fg);
      if (clear < 0.6) { c += tint * (0.25 + 0.5 * nl); a = 0.75; }
      c *= F.q.y;
      return vec4f(tone(c) * a, a);   // premultiplied (the highlight keeps its strength over what is behind)
    }
    c = tone(c * F.q.y);
  } else if (view == 1) { c = N * 0.5 + 0.5; a = 0.5; }
  else if (view == 2) { c = vec3f(i.ao); }
  else if (view == 3) {
    let l = chartLines(i.ids.z, i.uv, fw);
    c = select(vec3f(0.42), palette(f32(i.ids.z)), i.ids.z > 0u) * lam;
    c = mix(c, vec3f(0.02), l.x); c = mix(c, vec3f(1.0, 0.95, 0.8), l.y * 0.9);
  } else if (view == 4) {
    let z = dot(R, normalize(vec3f(0.25, 1.0, 0.18))) * 26.0;
    let s = smoothstep(-0.08, 0.08, sin(z * PI)) ;
    c = mix(vec3f(0.03), vec3f(0.95), s) * (0.75 + 0.25 * lam);
  } else if (view == 5) {
    let q = i.uv.xy * i.uv.zw / 0.1;
    let ck = abs(fract((floor(q.x) + floor(q.y)) * 0.5) * 2.0);
    let fine = step(0.94, fract(q.x * 10.0)) + step(0.94, fract(q.y * 10.0));
    c = mix(vec3f(0.78), vec3f(0.30, 0.34, 0.42), ck) * lam;
    c = mix(c, c * 0.7, sat(fine) * sat(1.5 - fw / 0.002));
    c = mix(c, palette(f32(i.ids.z)) * lam, select(0.0, 0.25, i.ids.z > 0u));
  } else if (view == 6) { c = P.color.rgb * lam; }
  else {
    // Edge length in pixels: 1 px and under is red, 64 px and over blue.
    let px = i.edge / max(fw, 1e-6);
    c = heat(log2(max(px, 1.0)) / 6.0) * (0.7 + 0.3 * lam);
  }
  if (view != 0) { a = 0.45; c = c * a; }
  return vec4f(c, a);
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  var s = surface(i, front);
  var c = s.rgb / max(s.a, 1e-3);
  c = mix(c, vec3f(1.0, 0.55, 0.1), P.color.a * 0.38);
  return vec4f(c, 1.0);
}
@fragment fn fsGlass(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  var s = surface(i, front);
  s = vec4f(mix(s.rgb, vec3f(1.0, 0.55, 0.1) * s.a, P.color.a * 0.38), s.a);
  return s;
}
// Picking: part index + 1, material index, distance from the eye (m), chart id.
@fragment fn fsPick(i: VOut) -> @location(0) vec4f { return vec4f(P.info.x + 1.0, f32(i.ids.x), distance(i.world, F.eye.xyz), f32(i.ids.z)); }
`;

const STAGE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var shadowT: texture_depth_2d;
@group(0) @binding(2) var shadowS: sampler_comparison;
struct BOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vsBack(@builtin(vertex_index) i: u32) -> BOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: BOut; o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = p; return o;   // depth 0 = the far plane (reversed)
}
@fragment fn fsBack(i: BOut) -> @location(0) vec4f {
  let v = i.uv.y;
  let c = mix(vec3f(0.30, 0.31, 0.33), vec3f(0.56, 0.57, 0.59), smoothstep(0.0, 1.0, v));
  return vec4f(c, 1.0);
}
struct GOut { @builtin(position) pos: vec4f, @location(0) world: vec3f }
@vertex fn vsGround(@builtin(vertex_index) i: u32) -> GOut {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(1.0, -1.0), vec2f(-1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let q = corners[i];
  let w = vec3f(q.x * 80.0, F.q.x, q.y * 80.0);
  var o: GOut; o.pos = F.viewProj * vec4f(w, 1.0); o.world = w; return o;
}
@fragment fn fsGround(i: GOut) -> @location(0) vec4f {
  let p = i.world.xz;
  let fwv = fwidth(p);
  let g1 = abs(fract(p - 0.5) - 0.5) / max(fwv, vec2f(1e-5));
  let g5 = abs(fract(p / 5.0 - 0.5) - 0.5) * 5.0 / max(fwv, vec2f(1e-5));
  let l1 = 1.0 - sat(min(g1.x, g1.y)); let l5 = 1.0 - sat(min(g5.x, g5.y) * 0.6);
  let dist = distance(i.world, F.eye.xyz);
  let fade = exp(-dist / 28.0);
  var c = vec3f(0.40, 0.405, 0.41);
  c = mix(c, vec3f(0.30), l1 * 0.35 * sat(1.5 - max(fwv.x, fwv.y) * 2.5));
  c = mix(c, vec3f(0.22), l5 * 0.5);
  // Axes: x (forward) red, z (right) blue, through the origin.
  c = mix(c, vec3f(0.65, 0.15, 0.12), (1.0 - sat(abs(p.y) / max(fwv.y, 1e-5) * 0.5)) * 0.8);
  c = mix(c, vec3f(0.12, 0.2, 0.65), (1.0 - sat(abs(p.x) / max(fwv.x, 1e-5) * 0.5)) * 0.8);
  var sh = 1.0;
  if (F.q.z > 0.5) {
    let q = F.lightVP * vec4f(i.world, 1.0);
    let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
    if (all(uv > vec2f(0.0)) && all(uv < vec2f(1.0))) {
      var s = 0.0;
      for (var j = -2; j <= 2; j++) { for (var k = -2; k <= 2; k++) { s += textureSampleCompareLevel(shadowT, shadowS, uv + vec2f(f32(k), f32(j)) * (2.2 / 2048.0), q.z - 0.0015); } }
      sh = s / 25.0;
    }
  }
  c *= mix(0.42, 1.0, sh);
  // Fade into the backdrop at distance so there is no horizon line.
  let a = fade;
  return vec4f(c * a, a);
}
`;
export const WGSL = { labScene: SCENE, labStage: STAGE };
