// The ground's close-range detail, generated in code at start-up: one periodic 512 x 512 tile per kind of surface,
// holding height, the height's slopes and an albedo modulation, with a full mip chain. No scanned texture, no stock
// image: every tile is a small procedural model of the surface (grass as thousands of individual blades, asphalt as
// aggregate stones in binder, leaf litter as overlapping leaves, ...), built from lattice noise (Perlin, "An Image
// Synthesizer", SIGGRAPH 1985) and cellular noise (Worley, "A Cellular Texture Basis Function", SIGGRAPH 1996), all
// evaluated on wrapped lattices so the tiles repeat without a seam. The terrain shader hides the repetition with
// hex tiling (ground-wgsl.js).
//
// Layer contents (rgba8unorm): R height 0..1; G, B the slope of the height, d h / d u and d h / d v, as
// 0.5 + 0.5 * slope / SLOPE_RANGE (u, v in tile units; multiply by the material's relief in metres over its tile
// size in metres for a true slope); A albedo modulation, 0.5 = the material's mean.
// The `cracks` layer is different: R crack depth (1 = open crack), G sealant, B stain (oil, rubber), A patch tone.
import { fullscreenPipeline } from "../gpu.js";

export const DETAIL = ["turf", "meadow", "asphalt", "concrete", "gravel", "soil", "litter", "sand", "rock", "furrow", "cracks"];
export const SLOPE_RANGE = 48;

/**
 * Grain as fine as the pixel can hold: what stones, tufts and litter leave when a pixel averages hundreds of them. Seen from a
 * seat a pixel of ground is a sliver ten to fifty times longer than wide, so a noise fine enough for its width aliases along
 * its length, and one coarse enough for its length is a smear across it (which is what the ground was). Here the lattice
 * is as anisotropic as the pixel: its axes are one of 40 fixed bearings (the two nearest cross-fade; with 16 a sliver 40 times longer than wide
 * lay up to 5.6 degrees off its lattice and the grain came out five times too wide), its cell a power of two of
 * `finest` along and across, at least 1.6 pixels each way, cross-faded between powers. Everything is anchored to the
 * world, so nothing swims as the eye moves; no texture is read. Rows are slid by a hash each, or a value noise's
 * lattice shows as a weave. Answers noise of mean 0 and standard deviation about 1, and how many `finest` cells it averages.
 */
export const GRAIN_WGSL = /* wgsl */`
fn slidRows(p: vec2f) -> f32 {
  let i = floor(p.y); let v = p.y - i; let w = v * v * (3.0 - 2.0 * v);
  let xa = p.x + 7.0 * hash21(vec2f(i, 3.7)); let xb = p.x + 7.0 * hash21(vec2f(i + 1.0, 3.7));
  let ia = floor(xa); let ib = floor(xb); let ua = xa - ia; let ub = xb - ib;
  return mix(mix(hash21(vec2f(ia, i)), hash21(vec2f(ia + 1.0, i)), ua * ua * (3.0 - 2.0 * ua)), mix(hash21(vec2f(ib, i + 1.0)), hash21(vec2f(ib + 1.0, i + 1.0)), ub * ub * (3.0 - 2.0 * ub)), w) - 0.5;
}
fn grainOn(xz: vec2f, gx: vec2f, gy: vec2f, k: f32, finest: f32) -> f32 {
  let a = k * 0.07853982; let d = vec2f(cos(a), sin(a)); let c = vec2f(-d.y, d.x);
  let la = max(log2(1.6 * (abs(dot(gx, d)) + abs(dot(gy, d))) / finest), 0.0); let lc = max(log2(1.6 * (abs(dot(gx, c)) + abs(dot(gy, c))) / finest), 0.0);
  let ia = floor(la); let ic = floor(lc); let ta = smoothstep(0.2, 0.8, la - ia); let tc = smoothstep(0.2, 0.8, lc - ic);
  let q = vec2f(dot(xz, d), dot(xz, c)) / finest + k * 37.0;
  // Each octave has an offset of its own, the same whether it is fading in or out: or the pattern would jump at every power of two.
  let sa = exp2(-ia); let sc = exp2(-ic); let o = vec2f(ia, ic) * vec2f(5.3, 9.1);
  var n = 0.0;   // (a cross-fade is under way over three fifths of each octave: elsewhere one lattice is all there is)
  if (ta < 1.0 && tc < 1.0) { n += slidRows(q * vec2f(sa, sc) + o) * (1.0 - ta) * (1.0 - tc); }
  if (ta > 0.0 && tc < 1.0) { n += slidRows(q * vec2f(sa * 0.5, sc) + o + vec2f(5.3, 0.0)) * ta * (1.0 - tc); }
  if (ta < 1.0 && tc > 0.0) { n += slidRows(q * vec2f(sa, sc * 0.5) + o + vec2f(0.0, 9.1)) * (1.0 - ta) * tc; }
  if (ta > 0.0 && tc > 0.0) { n += slidRows(q * vec2f(sa * 0.5, sc * 0.5) + o + vec2f(5.3, 9.1)) * ta * tc; }
  return n * 4.9 / sqrt(((1.0 - ta) * (1.0 - ta) + ta * ta) * ((1.0 - tc) * (1.0 - tc) + tc * tc));
}
/** rel: from the eye to the point, on the ground (m). x: the grain; y: the finest cells in a pixel (1 or more). */
fn viewGrain(xz: vec2f, rel: vec2f, gx: vec2f, gy: vec2f, finest: f32) -> vec2f {
  let area = max(abs(gx.x * gy.y - gx.y * gy.x), 1e-9); let long = max(length(gx), length(gy));
  // A pixel under three times longer than wide needs no bearing: one fixed lattice, which no movement of the eye changes (from the air, and
  // underfoot). A longer one takes its bearing's, faded over the whole step to the next, so that a tuft passed at speed changes slowly.
  let slant = smoothstep(2.5, 5.0, long * long / area);
  let b = fract(atan2(rel.y, rel.x) / 3.14159265 + 1.0) * 40.0; let k = floor(b); let t = smoothstep(0.1, 0.9, b - k);
  let w = vec3f(1.0 - slant, slant * (1.0 - t), slant * t); var n = 0.0;
  if (w.x > 0.0) { n += w.x * grainOn(xz, gx, gy, 7.0, finest); }
  if (w.y > 0.0) { n += w.y * grainOn(xz, gx, gy, k, finest); }
  if (w.z > 0.0) { n += w.z * grainOn(xz, gx, gy, (k + 1.0) % 40.0, finest); }
  return vec2f(n / length(w), max(1.0, area / (finest * finest)));
}
`;

const GEN_FS = /* wgsl */`
struct U { kind: f32, size: f32, pad0: f32, pad1: f32 }
@group(0) @binding(0) var<uniform> u: U;
const TAU: f32 = 6.2831853;
fn wrapi(c: vec2i, per: i32) -> vec2i { return ((c % per) + per) % per; }
fn h2(c: vec2i, per: i32, seed: f32) -> vec2f {
  let q = vec2f(wrapi(c, per)) + seed * 17.31;
  var p = fract(vec3f(q.xyx) * vec3f(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33);
  return fract((p.xx + p.yz) * p.zy);
}
fn h1(c: vec2i, per: i32, seed: f32) -> f32 { return h2(c, per, seed).x; }
/** Value noise on a lattice of per x per cells over the tile. */
fn vn(uv: vec2f, per: i32, seed: f32) -> f32 {
  let p = uv * f32(per); let i = vec2i(floor(p)); let f = fract(p); let s = f * f * (3.0 - 2.0 * f);
  return mix(mix(h1(i, per, seed), h1(i + vec2i(1, 0), per, seed), s.x), mix(h1(i + vec2i(0, 1), per, seed), h1(i + vec2i(1, 1), per, seed), s.x), s.y);
}
fn fbm(uv: vec2f, per: i32, oct: i32, seed: f32) -> f32 {
  var s = 0.0; var a = 0.5; var p = per; var n = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vn(uv, p, seed + f32(i) * 3.1); n += a; a *= 0.5; p *= 2; }
  return s / n;
}
struct Cell { f1: f32, f2: f32, id: vec2f, to: vec2f }
/** Worley: distances (in cells) to the nearest and second nearest feature point; the nearest's random id and the vector to it. */
fn worley(uv: vec2f, per: i32, seed: f32, jitter: f32) -> Cell {
  let p = uv * f32(per); let i = vec2i(floor(p)); let f = fract(p);
  var c: Cell; c.f1 = 9.0; c.f2 = 9.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = vec2i(x, y); let r = h2(i + o, per, seed);
    let d = vec2f(o) + 0.5 + (r - 0.5) * jitter - f; let l = length(d);
    if (l < c.f1) { c.f2 = c.f1; c.f1 = l; c.id = r; c.to = d; } else if (l < c.f2) { c.f2 = l; }
  } }
  return c;
}
fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> vec2f { let pa = p - a; let ba = b - a; let t = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return vec2f(length(pa - ba * t), t); }

/** Grass: blades as tapered strokes rising from base to tip, on a jittered lattice; the highest blade over a pixel wins. */
fn blades(uv: vec2f, per: i32, n: i32, len: f32, width: f32, seed: f32, clump: f32) -> vec2f {
  let p = uv * f32(per); let i = vec2i(floor(p));
  var h = 0.0; var tone = 0.35;
  let R = i32(ceil(len)) + 1;
  for (var y = -R; y <= R; y++) { for (var x = -R; x <= R; x++) {
    let c = i + vec2i(x, y);
    for (var k = 0; k < n; k++) {
      let r = h2(c, per, seed + f32(k) * 7.7); let r2 = h2(c, per, seed + 31.0 + f32(k) * 5.3);
      let keep = vn((vec2f(wrapi(c, per)) + 0.5) / f32(per), max(per / 12, 2), seed + 3.0);
      if (r2.y < clump * (1.0 - keep) * 1.6) { continue; }
      let base = vec2f(c) + r;
      let ang = r2.x * TAU; let l = len * (0.45 + 0.55 * r.y * r.y + 0.3 * r2.y);
      let tip = base + vec2f(cos(ang), sin(ang)) * l;
      let d = sdSeg(p, base, tip);
      let w = width * (1.0 - 0.75 * d.y);
      if (d.x < w) {
        let across = 1.0 - d.x / w;
        let bh = (0.18 + 0.82 * d.y) * (0.55 + 0.45 * r2.y) * (0.7 + 0.3 * across);
        if (bh > h) { h = bh; tone = 0.36 + 0.34 * d.y + 0.22 * (r.x - 0.5) + 0.10 * across; }
      }
    }
  } }
  return vec2f(h, tone);
}
/** Leaves: ellipses with a midrib, each at its own level; the topmost wins. */
fn leaves(uv: vec2f, per: i32, seed: f32) -> vec2f {
  let p = uv * f32(per); let i = vec2i(floor(p));
  var h = 0.0; var tone = 0.25;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let c = i + vec2i(x, y);
    for (var k = 0; k < 4; k++) {
      let r = h2(c, per, seed + f32(k) * 9.1); let r2 = h2(c, per, seed + 50.0 + f32(k) * 4.7);
      let ctr = vec2f(c) + r; let ang = r2.x * TAU;
      let d = p - ctr; let q = vec2f(d.x * cos(ang) + d.y * sin(ang), -d.x * sin(ang) + d.y * cos(ang));
      let a = 0.42 + 0.25 * r2.y; let b = a * (0.42 + 0.2 * r.x);
      let e = length(q / vec2f(a, b));
      if (e < 1.0) {
        let lvl = 0.25 + 0.75 * fract(r.x * 7.0 + r2.y * 3.0);
        let lh = lvl * (0.82 + 0.18 * (1.0 - e * e)) + 0.05 * abs(q.y) / b;
        if (lh > h) {
          h = lh;
          let rib = smoothstep(0.03, 0.0, abs(q.y)) * 0.12 + smoothstep(0.02, 0.0, abs(abs(q.y) - abs(fract(q.x * 5.0) - 0.5) * 0.5)) * 0.04;
          tone = 0.30 + 0.5 * r2.y * r2.y + 0.25 * (r.y - 0.5) - rib - 0.12 * smoothstep(0.7, 1.0, e);
        }
      }
    }
  } }
  return vec2f(h, tone);
}

@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let uv = i.uv; let kind = i32(u.kind + 0.5);
  var h = 0.5; var a = 0.5; var x = vec2f(0.0);
  if (kind == 0) {             // turf: mown lawn, about 0.9 m a tile: 46 blade cells a side, three blades a cell
    let b = blades(uv, 46, 3, 2.6, 0.26, 1.0, 0.25);
    let thatch = fbm(uv, 32, 3, 5.0);
    h = max(b.x, 0.10 * thatch); a = mix(0.22 + 0.2 * thatch, b.y, step(0.10 * thatch, b.x)) * (0.85 + 0.3 * fbm(uv, 4, 3, 9.0));
  } else if (kind == 1) {      // meadow: longer, leaning, clumped
    let b = blades(uv, 30, 3, 4.2, 0.22, 2.0, 0.6);
    let thatch = fbm(uv, 16, 4, 6.0);
    h = max(b.x, 0.16 * thatch); a = mix(0.20 + 0.22 * thatch, b.y + 0.06, step(0.16 * thatch, b.x)) * (0.75 + 0.5 * fbm(uv, 3, 3, 11.0));
  } else if (kind == 2) {      // asphalt: aggregate of 5-10 mm stones in binder, tops worn flat
    let c1 = worley(uv, 64, 3.0, 0.95); let c2 = worley(uv, 150, 4.0, 0.95);
    let s1 = smoothstep(0.52, 0.30, c1.f1) * step(0.25, c1.id.x); let s2 = smoothstep(0.5, 0.3, c2.f1) * step(0.45, c2.id.y);
    let stone = max(s1 * (0.75 + 0.25 * c1.id.y), s2 * 0.6);
    h = 0.25 + 0.6 * stone + 0.12 * fbm(uv, 8, 4, 2.0);
    a = 0.36 + stone * (0.16 + 0.34 * mix(c2.id.x, c1.id.y, step(s2 * 0.6, s1))) + 0.10 * (fbm(uv, 6, 4, 7.0) - 0.5);
  } else if (kind == 3) {      // concrete: sand grain, a broom finish, pores
    let g = fbm(uv, 128, 2, 1.0); let broom = fbm(vec2f(uv.x * 0.06 + 0.01 * fbm(uv, 4, 2, 3.0), uv.y), 160, 2, 2.0);
    let c = worley(uv, 56, 5.0, 1.0); let pore = smoothstep(0.16, 0.05, c.f1) * step(0.72, c.id.x);
    h = 0.55 + 0.2 * (g - 0.5) + 0.28 * (broom - 0.5) - 0.45 * pore;
    a = 0.5 + 0.16 * (fbm(uv, 5, 5, 8.0) - 0.5) + 0.10 * (g - 0.5) - 0.2 * pore;
  } else if (kind == 4) {      // gravel: two sizes of rounded stone
    let c1 = worley(uv, 34, 6.0, 0.9); let c2 = worley(uv, 80, 7.0, 0.95);
    let d1 = sqrt(max(0.0, 1.0 - c1.f1 * c1.f1 * 3.4)) * step(0.2, c1.id.y); let d2 = sqrt(max(0.0, 1.0 - c2.f1 * c2.f1 * 3.6)) * 0.45;
    h = max(d1 * (0.6 + 0.4 * c1.id.x), d2);
    let id = mix(c2.id.x, c1.id.x, step(d2, d1));
    a = (0.30 + 0.45 * id) * (0.55 + 0.45 * smoothstep(0.0, 0.5, h));
  } else if (kind == 5) {      // soil: clods, crumbs, a few pebbles
    let f = fbm(uv, 10, 6, 1.5); let c = worley(uv, 44, 8.0, 1.0);
    let peb = sqrt(max(0.0, 1.0 - c.f1 * c.f1 * 9.0)) * step(0.86, c.id.x);
    h = 0.15 + 0.6 * f + 0.25 * peb + 0.1 * (vn(uv, 256, 2.0) - 0.5);
    a = 0.30 + 0.38 * f + 0.2 * peb * c.id.y + 0.10 * (vn(uv, 200, 4.0) - 0.5);
  } else if (kind == 6) {      // leaf litter
    let l = leaves(uv, 13, 9.0);
    h = l.x; a = l.y + 0.06 * (vn(uv, 180, 6.0) - 0.5);
  } else if (kind == 7) {      // sand: grain and wind ripples
    let w = fbm(uv, 4, 3, 2.5);
    let rip = 0.5 + 0.5 * sin((uv.y * 22.0 + w * 2.4 + 0.5 * sin(uv.x * TAU)) * TAU);
    let g = vn(uv, 256, 3.0);
    h = 0.35 + 0.35 * rip * rip + 0.2 * (g - 0.5); a = 0.46 + 0.10 * rip + 0.16 * (g - 0.5) + 0.1 * (w - 0.5);
  } else if (kind == 8) {      // rock: ridged strata, joints
    var r = 0.0; var amp = 0.5; var per = 3;
    for (var o = 0; o < 6; o++) { r += amp * (1.0 - abs(2.0 * vn(uv + 0.07 * f32(o), per, 12.0 + f32(o)) - 1.0)); amp *= 0.5; per *= 2; }
    let c = worley(uv, 5, 13.0, 0.9); let joint = smoothstep(0.06, 0.0, c.f2 - c.f1);
    let strata = 0.5 + 0.5 * sin((uv.y * 9.0 + 1.5 * fbm(uv, 3, 3, 4.0)) * TAU);
    h = 0.75 * r + 0.12 * strata - 0.3 * joint; a = 0.36 + 0.3 * r + 0.08 * (strata - 0.5) - 0.2 * joint + 0.1 * (c.id.x - 0.5);
  } else if (kind == 9) {      // furrow: plough ridges across v, clods on them
    let f = fbm(uv, 12, 5, 3.3);
    let ridge = 0.5 + 0.5 * cos(uv.y * 4.0 * TAU + 0.6 * (fbm(uv, 3, 2, 1.0) - 0.5));
    h = 0.7 * ridge + 0.3 * f; a = 0.34 + 0.2 * ridge + 0.25 * (f - 0.5);
  } else {                     // cracks: aged asphalt's block cracking, sealed and open, alligator patches, saw-cut patches
    // (Distress types as the FHWA Distress Identification Manual (FHWA-RD-03-031) names them: block cracking, fatigue
    // (alligator) cracking, patches; crack sealant as the maintenance practice lays it, a 5-10 cm overband.) One tile is
    // 9 m (terrain.js); a texel 1.8 cm. Longitudinal joints and transverse cracks are the shader's (lot-scale, no tile).
    let wv = vec2f(fbm(uv, 6, 4, 1.0), fbm(uv, 6, 4, 2.0)) - 0.5;
    let jag = vec2f(fbm(uv, 48, 3, 3.0), fbm(uv, 48, 3, 4.0)) - 0.5;
    // Blocks: a cellular partition under a metric between Chebyshev and Euclidean, so the cells are blocks with
    // nearly straight, nearly perpendicular sides (shrinkage cracking), 0.6-2 m across; warped a little, jagged at the
    // aggregate's scale.
    let p = (uv + wv * 0.035 + jag * 0.004) * 5.0;
    let ip = vec2i(floor(p)); let fp = fract(p);
    var f1 = 9.0; var f2 = 9.0; var id1 = vec2f(0.0); var id2 = vec2f(0.0);
    for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
      let o = vec2i(x, y); let r = h2(ip + o, 5, 31.0);
      let d = vec2f(o) + 0.5 + (r - 0.5) * 0.85 - fp;
      let l = mix(max(abs(d.x), abs(d.y)), length(d), 0.3);
      if (l < f1) { f2 = f1; id2 = id1; f1 = l; id1 = r; } else if (l < f2) { f2 = l; id2 = r; }
    } }
    let edge = (f2 - f1) / 5.0;                       // tile units (a texel is 0.002)
    let eh = fract(dot(id1 + id2, vec2f(12.9898, 78.233)) * 43.7585);   // one value per side of a block
    let open = step(0.38, eh) * smoothstep(0.30, 0.45, fbm(uv + id1 * 0.3, 7, 2, 12.0) + 0.25 * eh);
    let wid = mix(0.0016, 0.0042, fbm(uv, 24, 2, 13.0));
    var crack = (1.0 - smoothstep(wid * 0.5, wid, edge)) * open + 0.25 * (1.0 - smoothstep(wid, wid * 3.5, edge)) * open;
    // Some blocks split again (secondary cracks, thinner).
    let c2 = worley(uv + wv * 0.03 + jag * 0.004, 13, 33.0, 0.9);
    let split = smoothstep(0.62, 0.72, fbm(uv, 4, 3, 14.0));
    crack = max(crack, (1.0 - smoothstep(0.0015, 0.003, (c2.f2 - c2.f1) / 13.0)) * split * 0.85);
    // Fatigue cracking: small polygons (20-30 cm) in a few patches (wheel paths, a heavy truck's turn).
    let gator = smoothstep(0.68, 0.78, fbm(uv, 3, 4, 15.0));
    let c3 = worley(uv + jag * 0.003, 36, 34.0, 1.0);
    crack = max(crack, (1.0 - smoothstep(0.0012, 0.0028, (c3.f2 - c3.f1) / 36.0)) * gator);
    // Sealant over the major cracks of some blocks: a band 5-9 cm, its edges uneven (squeegeed by hand), following
    // the crack loosely; on the sealed sides the crack itself is filled.
    let sealed = step(eh, 0.42) * step(0.4, fbm(uv, 3, 2, 16.0) + 0.3 * eh);
    let sw = 0.0045 + 0.0015 * (fbm(uv, 20, 2, 17.0) - 0.5) * 2.0;
    let seal = sealed * (1.0 - smoothstep(sw * 0.8, sw, edge + 0.0012 * (fbm(uv, 64, 2, 18.0) - 0.5)));
    crack *= 1.0 - seal * step(eh, 0.42);
    let sealAll = seal;   // (saw-cut patches are the shader's: lot-scale, in the paving's axes)
    let stain = smoothstep(0.55, 0.8, fbm(uv, 5, 5, 9.0));
    // A: tone. 0.5 the surface's mean, a little variation from block to block.
    let ptone = 0.5 + 0.06 * (id1.x - 0.5) + 0.12 * (fbm(uv, 3, 4, 10.0) - 0.5);
    return vec4f(clamp(crack, 0.0, 1.0), clamp(sealAll, 0.0, 1.0), stain, clamp(ptone, 0.0, 1.0));
  }
  return vec4f(clamp(h, 0.0, 1.0), clamp(a, 0.0, 1.0), 0.0, 1.0);
}`;

const SLOPE_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: vec4f;      // kind, size
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let n = i32(u.y); let p = vec2i(i.pos.xy);
  let c = textureLoad(src, p, 0);
  if (u.x > 9.5) { return c; }
  let w = vec2i(n, n);
  let hx = textureLoad(src, (p + vec2i(1, 0)) % w, 0).r - textureLoad(src, (p + vec2i(n - 1, 0)) % w, 0).r;
  let hy = textureLoad(src, (p + vec2i(0, 1)) % w, 0).r - textureLoad(src, (p + vec2i(0, n - 1)) % w, 0).r;
  let s = vec2f(hx, hy) * 0.5 * u.y / ${SLOPE_RANGE}.0;
  return vec4f(c.r, clamp(0.5 + 0.5 * s, vec2f(0.0), vec2f(1.0)), c.g);
}`;

export const WGSL = { detailGen: GEN_FS, detailSlope: SLOPE_FS };

/** Generate the detail array: { texture, view (2d-array), layers: DETAIL }. About 40 ms of GPU time, once. */
export async function createDetail(gpu, mipper, size = 512) {
  const { device } = gpu, n = DETAIL.length, mips = Math.log2(size) + 1;
  const texture = device.createTexture({ label: "ground detail", format: "rgba8unorm", size: [size, size, n], mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const tmp = device.createTexture({ label: "ground detail height", format: "rgba16float", size: [size, size], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const pGen = await fullscreenPipeline(gpu, "ground detail gen", GEN_FS, ["rgba16float"]);
  const pSlope = await fullscreenPipeline(gpu, "ground detail slope", SLOPE_FS, ["rgba8unorm"]);
  await mipper.prepare("rgba8unorm");
  for (let k = 0; k < n; k++) {
    const ub = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ub, 0, new Float32Array([k, size, 0, 0]));
    const enc = device.createCommandEncoder();
    let pass = enc.beginRenderPass({ colorAttachments: [{ view: tmp.createView(), loadOp: "clear", storeOp: "store" }] });
    pass.setPipeline(pGen); pass.setBindGroup(0, device.createBindGroup({ layout: pGen.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }] })); pass.draw(3); pass.end();
    pass = enc.beginRenderPass({ colorAttachments: [{ view: texture.createView({ dimension: "2d", baseArrayLayer: k, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }] });
    pass.setPipeline(pSlope); pass.setBindGroup(0, device.createBindGroup({ layout: pSlope.getBindGroupLayout(0), entries: [{ binding: 0, resource: tmp.createView() }, { binding: 1, resource: { buffer: ub } }] })); pass.draw(3); pass.end();
    mipper.encode(enc, texture, k);
    device.queue.submit([enc.finish()]);
  }
  return { texture, view: texture.createView({ dimension: "2d-array" }), layers: DETAIL, size };
}
