// The far field: the Earth from the edge of the baked region to the horizon, as part of the terrain's clipmap.
//
// Why the clipmap and not a second mesh (README "Far field"): the clipmap's last ring already reaches 524 km (12
// levels, 4 km posts), past the horizon from 45,000 ft over the sea; one mesh evaluated by one height function has no
// seam to hide (no gap, no overlap, no double draw) and its levels already meet without cracks. What it lacked was
// data (ETOPO at 1.25 km over +-160 km, Blue Marble at 5 km) and geometry (W is flat and the renderer curves it by
// d^2/2R about the camera, with W's affine chart's scale error, 4 % 300 km north). This file supplies both:
//   - data (data/farfield.js): two lat-lon tiers about the region, 3DEP heights at 164 m / 655 m posts with mips
//     (each vertex samples the mip its clipmap spacing needs: distance-based, so two levels sharing an edge sample the
//     same heights), Blue Marble October 500 m with the MODIS water fraction, and a detail texture taken from the
//     region's own photograph (hex-tiled), so the 500 m colour has field-and-wood structure below its pixels;
//   - geometry (geoRel): each vertex's true place on the WGS-84 ellipsoid relative to the camera, in the camera's
//     east-up-south axes, computed in differences (no 6,378 km numbers in f32: centimetres at 1,000 km), blended in
//     from W's parabola between gGeo.w and gMisc.z of horizontal distance (20 -> 80 km), where the two agree to the
//     chart's scale error (0 at the region, 0.4 % 30 km off it): the near scene, its trees, buildings and shadows,
//     stays in W exactly as before; the ground beyond is the ellipsoid. Normals are turned by the same rotation (the
//     local vertical at 300 km is 2.7 degrees from the camera's).
// Depth: the projection is reversed-Z with an infinite far plane (renderer.js updateUniforms: proj [.., 0, -1, 0, 0,
// near, 0]) into depth32float: depth = near / z, relative precision 2^-24 at any distance (5 cm at 500 km).
import { tex, mipCount } from "./gpu.js";
import { FIT } from "./fit.js";
import { boxAbout, covers, fewerPosts, HOME_FADE } from "./data/fartravel.js";
import { nearBox, outgrown } from "./data/near.js";
import { job } from "../../gfx/jobs.js";
import { SPECIES, BIOMES, SPECIES_INDEX, seasonDay } from "./veg/species.js";

/** The sim's day of year as veg/ reads it (?day=, ?date=, default 2026-10-18), so the far field and the trees agree. */
export function seasonDayOf(Q) {
  return Q.has("day") ? Number(Q.get("day")) : seasonDay(Q.get("date") ?? (Q.get("sun") === "evening" ? "2026-07-15" : "2026-10-18"), 41);
}
/**
 * The canopy's mean leaf reflectance (linear rgb) on a day: veg/species.js's pigment model (PIGMENT_WGSL leafPigments,
 * the same constants) averaged over the upland canopy's species shares and over leaves (sun exposure and per-leaf
 * spread), bare where the leaves are down (branches and litter seen through, CHOSEN (0.10, 0.085, 0.07)).
 */
export function canopyReflectance(day, biome = "ne-oak-hardwood") {
  const K_CHL = [2.10, 1.10, 0.90], K_CAR = [0.02, 0.30, 2.20], K_ANTH = [0.25, 2.60, 1.60], K_BROWN = [0.90, 1.60, 2.20], R0 = [0.46, 0.46, 0.40];
  const BARE = [0.10, 0.085, 0.07];
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const mix = BIOMES[biome]?.canopy?.upland ?? {};
  const out = [0, 0, 0]; let wsum = 0;
  for (const [id, w] of Object.entries(mix)) {
    const sp = SPECIES[SPECIES_INDEX[id]]; if (!sp) continue;
    const p = sp.pig;
    for (let n = 0; n < 24; n++) {
      const lr = (n + 0.5) / 24, sunny = (n % 3) / 2, gene = 0.5;
      let load, present = 1;
      if (sp.evergreen) load = [p.chl, p.car, 0, 0.12 * p.brown];
      else {
        const d = day + (lr - 0.5) * 11 + sunny * 5;
        const spring = ss(sp.out[0], sp.out[1], day - (lr - 0.5) * 5), sen = ss(sp.fall[0], sp.fall[1], d), dead = ss(sp.fall[1] - 1, sp.fall[1] + 15, d);
        load = [p.chl * spring * Math.sqrt(spring) * (1 - sen) * (1 - dead), p.car * (0.55 + 0.45 * spring) * (1 - 0.75 * dead), p.anth * (gene * sen * (0.3 + 0.7 * sunny) * (1 - 0.6 * dead)), dead * p.brown];
        const fallen = ss(sp.fall[1], sp.fall[2], d + ((lr * 7.31) % 1 - 0.5) * 12);
        present = (spring > 0.02 ? 1 : 0) * (fallen < ((lr * 3.17 + 0.37) % 1) ? 1 : 0);
      }
      for (let c = 0; c < 3; c++) {
        const a = K_CHL[c] * load[0] + K_CAR[c] * load[1] + K_ANTH[c] * load[2] + K_BROWN[c] * load[3];
        out[c] += w * (present ? R0[c] * Math.exp(-a) : BARE[c]);
      }
      wsum += w;
    }
  }
  return out.map((v) => v / Math.max(wsum, 1e-9));
}
/** The far field's three season vec4s at lateness -24, 0, +24 days: the canopy's chroma on day + lateness (rgb over its luminance) and its luminance over the mean across Blue Marble's month. */
export function farSeason(day, month) {
  const start = [0, 1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335][month], len = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
  return [-24, 0, 24].map((late, k) => {
    const now = canopyReflectance(day + late), mean = [0, 0, 0];
    for (let d = 0; d < len; d += 2) canopyReflectance(start + d + late).forEach((v, c) => (mean[c] += v / Math.ceil(len / 2)));
    const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    return [...now.map((v) => v / lum(now)), Math.min(3, Math.max(0.33, lum(now) / lum(mean)))];
  });
}

export const GEO_BLEND = [20000, 80000];   // true-ellipsoid blend over this horizontal distance (m), CHOSEN
// MEASURED at the seam (README "Far field": nadir over the region's west edge from 4,500 m, ?veg=0, fixed exposure,
// rounds E12-E15 after the world materials' merge, which runs its season re-tint and material detail (x1.5 where there is
// no photo) over the far field too). The photo's log2-luma spread over a forest-and-suburb window is 0.349; the far
// field's 0.54 at detail x2 (E12), 0.353 at x1.1. Colour (photo / far, display-linear): (1.21, 1.05, 1.01) with the
// earlier factor (1.06, 0.80, 1.0) -> (1.010, 1.015, 1.014) with this one. Red needs the most: the re-tint pulls the
// far field's "live" cover toward its class colour, so red moves at about half the factor's rate.
export const DETAIL_STRENGTH = 1.1;        // the detail's log2 contrast multiplier
export const SEAM_MATCH = [1.56, 0.88, 1.07];   // a factor on the bake's albedo gain
export const DETAIL_CELL = 1800;           // hex lattice cell (m): each cell takes the detail from its own place, CHOSEN
// The canopy's share of a land pixel of the far field (CHOSEN: the region's lidar canopy cover is ~0.6 over its land); ?fseas= overrides
export const FAR_FOREST = typeof location !== "undefined" && new URLSearchParams(location.search).has("fseas") ? Number(new URLSearchParams(location.search).get("fseas")) : 0.6;

/** Fields appended to terrain.js's Terrain uniform struct. */
export const GLOBE_UNIFORM_FIELDS = /* wgsl */`
  gIn: vec4f,         // far tier inner: west x (W), south z (W), 1/width (m), 1/height (m); uv.y grows north
  gOut: vec4f,        // far tier outer, the same
  gGeo: vec4f,        // lat0 (rad), W metres per radian north, per radian east, true-geometry blend start (m)
  gGain: vec4f,       // Blue Marble linear -> the renderer's albedo: gain rgb; detail tile (m)
  gMisc: vec4f,       // inner texel (m), outer texel (m), true-geometry blend end (m), detail strength
  gSeasA: vec4f,      // the canopy on the sim day (farSeason), lateness -24 d: chroma rgb (colour / its luminance), luminance over the month's mean
  gSeasB: vec4f,      // the same at lateness 0
  gSeasC: vec4f,      // the same at lateness +24 d
  gMove: vec4f,       // the outer tier's next box (fartravel.js), a rectangle as gOut
  gMoveP: vec4f,      // its share in the picture (0: none; 0..1 while it takes over), the layers of gOut and of gMove, 1: gOut + 2: gMove is a travelled box
  gMoveQ: vec4f,      // gMove's texel (m); HOME_FADE (m); the near boxes' texel (m)
  gNearA: vec4f,      // the ground about the aircraft between airports (data/near.js), two boxes as gIn: the one there, and
  gNearB: vec4f,      // the one taking over from it, drawn above it
  gNearP: vec4f,      // their shares (0: none; B's below 0: nearFirst) and layers: A's, A's layer, B's, B's layer`;

/** Height side (vertex stage and the height-field passes): tiers, their mips, and the far height at a W point. */
export const farHeightWGSL = (clipN) => /* wgsl */`
fn tierUv(xz: vec2f, g: vec4f) -> vec2f { return vec2f((xz.x - g.x) * g.z, (g.y - xz.y) * g.w); }
/** The inner tier's weight: 1 inside, 0 within 2 km of its edge, a 23 km blend between. */
fn innerW(xz: vec2f) -> f32 {
  let uv = tierUv(xz, T.gIn);
  let e = min(min(uv.x, 1.0 - uv.x) / T.gIn.z, min(uv.y, 1.0 - uv.y) / T.gIn.w);
  return smoothstep(2000.0, 25000.0, e);
}
/** A near box's weight: its share, 0 at its edge, a 6 km blend. */
fn nearW(xz: vec2f, g: vec4f, share: f32) -> f32 {
  if (share <= 0.0) { return 0.0; }
  let uv = tierUv(xz, g);
  return share * smoothstep(300.0, 6000.0, min(min(uv.x, 1.0 - uv.x) / g.z, min(uv.y, 1.0 - uv.y) / g.w));
}
/** The first box's weight. Where one layer is all there is (fit.js nearLayers), a box is written over the last, the same ground at the same posts
 *  where both reach, and B's share is what is left, negated, of the last box's bounds: the ground only the new one has comes in slowly. */
fn nearFirst(xz: vec2f) -> f32 {
  let w = nearW(xz, T.gNearA, T.gNearP.x);
  return select(w, w * mix(1.0, nearW(xz, T.gNearB, 1.0), -T.gNearP.z), T.gNearP.z < 0.0);
}
/** log2 of the clipmap's vertex spacing about xz (m), from its distance to the clip centre: the same at a shared
 *  edge of two levels, so they sample the same heights there. */
fn farLog2Spacing(xz: vec2f) -> f32 {
  let d = max(abs(xz.x - T.clip[0].x), abs(xz.y - T.clip[0].y));
  return log2(max(d * 1.4 / f32(${clipN}), 1.0));
}
fn farH(xz: vec2f, ls: f32) -> f32 {
  let wi = innerW(xz);
  var h = 0.0;
  if (wi < 1.0) {
    h = textureSampleLevel(farT, linC, tierUv(xz, T.gOut), i32(T.gMoveP.y), max(ls - log2(T.gMisc.y), 0.0)).r;
    if (T.gMoveP.x > 0.0) { h = mix(h, textureSampleLevel(farT, linC, tierUv(xz, T.gMove), i32(T.gMoveP.z), max(ls - log2(T.gMoveQ.x), 0.0)).r, T.gMoveP.x); }
  }
  if (wi > 0.0) { h = mix(h, textureSampleLevel(farT, linC, tierUv(xz, T.gIn), 0, max(ls - log2(T.gMisc.x), 0.0)).r, wi); }
  let na = nearFirst(xz); let nb = nearW(xz, T.gNearB, T.gNearP.z);
  if (na > 0.0) { h = mix(h, textureSampleLevel(farT, linC, tierUv(xz, T.gNearA), i32(T.gNearP.y), max(ls - log2(T.gMoveQ.w), 0.0)).r, na); }
  if (nb > 0.0) { h = mix(h, textureSampleLevel(farT, linC, tierUv(xz, T.gNearB), i32(T.gNearP.w), max(ls - log2(T.gMoveQ.w), 0.0)).r, nb); }
  return h;
}
`;

/** Geometry: true positions on the ellipsoid relative to the camera, and the local frame there. Needs T. */
export const GEO_WGSL = /* wgsl */`
const WGS_A: f32 = 6378137.0;
const WGS_E2: f32 = 0.0066943799901413165;
/** Camera-relative position of the W point p on the WGS-84 ellipsoid, in the camera's east-up-south axes (W's axes
 *  there), seen from the camera at W point c. All in differences: f32-safe at any range. */
fn ellRel(p: vec3f, c: vec3f) -> vec3f {
  let dphi = -(p.z - c.z) / T.gGeo.y;
  let dlam = (p.x - c.x) / T.gGeo.z;
  let phic = T.gGeo.x - c.z / T.gGeo.y;
  let phi = phic + dphi;
  let sc = sin(phic); let cc = cos(phic); let s = sin(phi); let co = cos(phi);
  let wc = sqrt(1.0 - WGS_E2 * sc * sc); let w = sqrt(1.0 - WGS_E2 * s * s);
  let Nc = WGS_A / wc; let N = WGS_A / w;
  // N - Nc = a (wc - w) / (w wc), wc^2 - w^2 = e2 sin(phi - phic) sin(phi + phic)
  let dN = WGS_A * (WGS_E2 * sin(dphi) * sin(phi + phic) / (w + wc)) / (w * wc);
  let dh = p.y - c.y;
  let sh = sin(0.5 * dphi);
  let dcos = -2.0 * sin(phic + 0.5 * dphi) * sh;     // cos(phi) - cos(phic)
  let dsin = 2.0 * cos(phic + 0.5 * dphi) * sh;      // sin(phi) - sin(phic)
  let hl = sin(0.5 * dlam); let hav = 2.0 * hl * hl; // 1 - cos(dlam)
  // Earth-centred, turned so the camera is at longitude 0: X toward it, Y east, Z north.
  let dX = dN * co + (Nc + c.y) * dcos + dh * co - (N + p.y) * co * hav;
  let Y = (N + p.y) * co * sin(dlam);
  let dZ = (1.0 - WGS_E2) * (dN * s + Nc * dsin) + dh * s + c.y * dsin;
  let n = -sc * dX + cc * dZ; let u = cc * dX + sc * dZ;
  return vec3f(Y, u, -n);
}
fn geoBlend(p: vec3f, c: vec3f) -> f32 { return smoothstep(T.gGeo.w, T.gMisc.z, length(p.xz - c.xz)); }
/** The camera-relative position drawn for W point p: W's parabola (curve) near, the ellipsoid far. */
fn geoRel(p: vec3f, c: vec3f) -> vec3f {
  let k = geoBlend(p, c);
  let r = curve(p - c);
  if (k <= 0.0) { return r; }
  return mix(r, ellRel(p, c), k);
}
/** The local east and up at W point p as camera-axis vectors (blended with geoRel's weight); south = cross(e, u). */
fn geoFrame(p: vec3f, c: vec3f) -> mat2x3f {
  let k = geoBlend(p, c);
  if (k <= 0.0) { return mat2x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0)); }
  let dphi = -(p.z - c.z) / T.gGeo.y;
  let dlam = (p.x - c.x) / T.gGeo.z;
  let phic = T.gGeo.x - c.z / T.gGeo.y;
  let phi = phic + dphi;
  let sc = sin(phic); let cc = cos(phic); let s = sin(phi); let co = cos(phi);
  let sl = sin(dlam); let cl = cos(dlam);
  let U = vec3f(co * sl, cc * co * cl + sc * s, sc * co * cl - cc * s);
  let E = vec3f(cl, -cc * sl, -sc * sl);
  return mat2x3f(normalize(mix(vec3f(1.0, 0.0, 0.0), E, k)), normalize(mix(vec3f(0.0, 1.0, 0.0), U, k)));
}
`;

/** Fragment side: far albedo (Blue Marble x gain x the photo's detail), water fraction and slope. Needs the terrain
 *  fragment bindings derFarT (2d-array rg16float), farColorT (2d-array rgba8 sRGB), detailT, aniso, wrapS. */
export const FAR_FRAG_WGSL = /* wgsl */`
struct FarS { albedo: vec3f, water: f32, slope: vec2f, near: f32 }   // near: how much of it is a near box's (its own woods and towns, as they were seen)
/** The detail's log2 ratio at xz: a hex-tiled sampling of the photo's high-pass, each lattice vertex taking its own
 *  random offset and rotation, blended so the variance is kept (the sum of weights squared is normalised). */
fn farDetail(xz: vec2f, gx: vec2f, gy: vec2f) -> vec3f {
  let p = xz / ${DETAIL_CELL}.0;
  let F2 = 0.3660254; let G2 = 0.2113249;
  let i = floor(p + (p.x + p.y) * F2);
  let x0 = p - (i - (i.x + i.y) * G2);
  let o = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), x0.x > x0.y);
  let x1 = x0 - o + G2; let x2 = x0 - 1.0 + 2.0 * G2;
  var w = max(vec3f(0.5) - vec3f(dot(x0, x0), dot(x1, x1), dot(x2, x2)), vec3f(0.0));
  w = w * w * w; w /= max(w.x + w.y + w.z, 1e-6);
  var vs = array<vec2f, 3>(i, i + o, i + 1.0);
  var acc = vec3f(0.0);
  for (var k = 0; k < 3; k++) {
    let r = hash22(vs[k] * vec2f(1.31, 0.77) + vec2f(19.1, 7.3));
    let a = r.x * 6.2831853; let cs = cos(a); let sn = sin(a);
    let m = mat2x2f(cs, sn, -sn, cs);
    let q = (m * xz) / T.gGain.w + hash22(vs[k] + vec2f(3.7, 11.9)) * 8.0;
    let d = textureSampleGrad(detailT, wrapS, q, (m * gx) / T.gGain.w, (m * gy) / T.gGain.w).rgb * 4.0 - 2.0;
    acc += d * w[k];
  }
  return acc / max(length(w), 1e-4);
}
fn farTier(xz: vec2f, g: vec4f, layer: i32, gx: vec2f, gy: vec2f, s: ptr<function, vec2f>) -> vec4f {
  let uv = tierUv(xz, g);
  // Past the box's edge (a jump across the country, until its own box is in place) the clamped edge would draw as stripes
  // to the horizon: the box's mean colour there, by its smallest mip.
  let past = max(max(-uv.x, uv.x - 1.0), max(-uv.y, uv.y - 1.0)); let soft = 1.0 + 4000.0 * smoothstep(0.0, 0.02, past);
  let ux = vec2f(gx.x * g.z, -gx.y * g.w) * soft; let uy = vec2f(gy.x * g.z, -gy.y * g.w) * soft;
  *s = textureSampleGrad(derFarT, aniso, uv, layer, ux, uy).rg;
  return textureSampleGrad(farColorT, aniso, uv, layer, ux, uy);
}
fn farSurface(xz: vec2f, gx: vec2f, gy: vec2f, hgt: f32) -> FarS {
  let wi = innerW(xz);
  // c.rgb: albedo (the baked tiers' Blue Marble x its gain; a travelled box holds albedo). home: how much of this place the
  // region's own calibrations (the photo's detail, the canopy on the day) speak for: all of the baked tiers, a travelled
  // box as its colour does (fartravel.js HOME_FADE).
  var c = vec4f(0.0); var sl = vec2f(0.0); var home = 1.0;
  if (wi < 1.0) {
    let kinds = u32(T.gMoveP.w + 0.5); var hm = 1.0;
    if (kinds > 0u) { hm = 1.0 - smoothstep(T.gMoveQ.y, T.gMoveQ.z, length(xz - T.gIn.xy - 0.5 * vec2f(1.0 / T.gIn.z, -1.0 / T.gIn.w))); }   // (from the region's own tier: W's origin moves)
    c = farTier(xz, T.gOut, i32(T.gMoveP.y), gx, gy, &sl);
    if ((kinds & 1u) == 0u) { c = vec4f(c.rgb * T.gGain.rgb, c.a); } else { home = hm; }
    if (T.gMoveP.x > 0.0) {
      var sn = vec2f(0.0); var n = farTier(xz, T.gMove, i32(T.gMoveP.z), gx, gy, &sn);
      if ((kinds & 2u) == 0u) { n = vec4f(n.rgb * T.gGain.rgb, n.a); }
      c = mix(c, n, T.gMoveP.x); sl = mix(sl, sn, T.gMoveP.x); home = mix(home, select(1.0, hm, (kinds & 2u) != 0u), T.gMoveP.x);
    }
  }
  if (wi > 0.0) {
    var si = vec2f(0.0); let n = farTier(xz, T.gIn, 0, gx, gy, &si);
    c = mix(c, vec4f(n.rgb * T.gGain.rgb, n.a), wi); sl = mix(sl, si, wi); home = mix(home, 1.0, wi);
  }
  let na = nearFirst(xz); let nb = nearW(xz, T.gNearB, T.gNearP.z);
  if (na > 0.0) { var sn = vec2f(0.0); let n = farTier(xz, T.gNearA, i32(T.gNearP.y), gx, gy, &sn); c = mix(c, n, na); sl = mix(sl, sn, na); }
  if (nb > 0.0) { var sn = vec2f(0.0); let n = farTier(xz, T.gNearB, i32(T.gNearP.w), gx, gy, &sn); c = mix(c, n, nb); sl = mix(sl, sn, nb); }
  var o: FarS;
  o.near = 1.0 - (1.0 - na) * (1.0 - nb); home *= 1.0 - o.near;
  o.water = smoothstep(0.35, 0.65, c.a);
  // The contrast is raised in luminance only: the photo's chroma detail (red roofs, a purple cast in shade) is kept
  // at its own strength, or it speckles.
  let d0 = farDetail(xz, gx, gy);
  let dl = dot(d0, vec3f(0.2126, 0.7152, 0.0722));
  let det = (d0 + vec3f(dl * (T.gMisc.w - 1.0))) * (1.0 - o.water) * mix(0.5, 1.0, home);
  // Season: Blue Marble is a month's mean; the region's trees are on the sim day (veg/ pigment model). The canopy's
  // share of a land pixel is scaled by the canopy's colour on that day over its month mean, with Hopkins' bioclimatic
  // lateness at the pixel's latitude and height (4 days a degree north, 1 a 30 m up: autumn comes earlier there).
  let latDeg = degrees(T.gGeo.x) - xz.y / T.gGeo.y * 57.29578;
  let late = clamp(4.0 * (latDeg - 41.0) + (hgt - 150.0) / 30.0, -24.0, 24.0) / 24.0;
  let sea = select(mix(T.gSeasB, T.gSeasC, late), mix(T.gSeasB, T.gSeasA, -late), late < 0.0);
  // The canopy's part of the pixel takes the canopy's chroma on the day (Blue Marble's month mean mixes green and
  // turned leaves into a brown-grey) and its luminance scaled by the day over the month; the rest keeps its colour.
  let a0 = c.rgb * exp2(det);
  let l0 = dot(a0, vec3f(0.2126, 0.7152, 0.0722));
  let forest = ${FAR_FOREST.toFixed(3)} * (1.0 - o.water) * smoothstep(0.004, 0.02, l0) * home;
  o.albedo = mix(a0, sea.rgb * l0 * sea.w, forest);
  o.slope = sl;
  return o;
}
`;


/**
 * GPU side of the far field: the textures (heights r16float, slopes rg16float, colour rgba8 sRGB: 2-layer arrays, inner
 * and outer, with mips; the detail rgba8 with mips) and the uniform fields (GLOBE_UNIFORM_FIELDS).
 * travel: for an aircraft that leaves the outer tier (the SR-71 does in ten minutes): a third layer and update(),
 * which has the next box built in a worker (data/fartravel.js) before the horizon reaches this one's edge, writes it to the
 * layer not in use a few rows a frame, and cross-fades to it.
 * near: files.js COUNTRY, the country's files (web/world/country/), for an aircraft that flies low from one airport to another:
 * two layers more, for the box about it (data/near.js) and the next, or on a phone one (fit.js nearLayers). fit.js farTravel: what a phone keeps of the three.
 */
export async function createFarField(gpu, mipper, far, frame, { travel = false, near: country = null, later = false } = {}) {
  // `later`: the layers of a flight across the country only when it leaves its region (grow): till then a phone holds the photograph.
  const all = (travel ? 3 : 2) + (country ? FIT.nearLayers : 0), held = later && country ? 2 : all; let grown = held === all;
  const { device } = gpu;
  // W rectangle of a lat-lon box as [west x, south z, 1/width, 1/height] (the world's frame: README "World interface").
  const { lat0, lon0, mNorth } = frame;      // where the page began; the origin itself can move (rebase)
  const tierW = (b) => [(b.west - frame.lon0) * frame.mEast, -(b.south - frame.lat0) * frame.mNorth, 1 / ((b.east - b.west) * frame.mEast), 1 / ((b.north - b.south) * frame.mNorth)];
  const { inner, outer } = far.tiers, F = travel ? FIT.farTravel : { heights: FIT.far, slopes: FIT.far, colour: FIT.far }, S = inner.size / F.heights, SS = inner.size / F.slopes, C = { width: inner.colour.width / F.colour, height: inner.colour.height / F.colour };
  const f16 = (src) => { const o = new Float16Array(src.length); o.set(src); return o; };
  const arr = (label, format, w, h, layers, bpp) => {
    const t = tex(gpu, label, format, w, h, "scro", { layers: layers.length ? held : all, mips: mipCount(w, h) });   // travel: one more, for the outer tier's next box
    layers.forEach((data, z) => device.queue.writeTexture({ texture: t, origin: [0, 0, z] }, data, { bytesPerRow: w * bpp }, [w, h, 1]));
    return t;
  };
  const near = fewerPosts(inner, F), wide = fewerPosts(outer, F);   // (the page keeps `wide` for the way home, no longer the tiers as baked)
  let heights = arr("far heights", "r16float", S, S, [f16(near.heights), f16(wide.heights)], 2);
  let slopes = arr("far slopes", "rg16float", SS, SS, [f16(near.slopes), f16(wide.slopes)], 4);
  let colour = arr("far colour", "rgba8unorm-srgb", C.width, C.height, [near.colour.data, wide.colour.data], 4);
  const D = far.detail;
  const detail = tex(gpu, "far detail", "rgba8unorm", D.size, D.size, "scr", { mips: mipCount(D.size, D.size) });
  device.queue.writeTexture({ texture: detail }, D.data, { bytesPerRow: D.size * 4 }, [D.size, D.size]);
  for (const t of [heights, slopes, colour]) { await mipper.prepare(t.format); for (const z of [0, 1]) await mipper.generate(t, z); }
  await mipper.prepare(detail.format); await mipper.generate(detail);
  const al = far.manifest.albedo;
  // Look-dev knobs (lab page): ?fds= detail strength, ?fg=r,g,b a factor on the albedo gain.
  const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams("");
  const fg = Q.has("fg") ? Q.get("fg").split(",").map(Number) : far.manifest.photo ? [1, 1, 1] : SEAM_MATCH;   // (a region whose photograph is matched to Blue Marble in the bake has its seam closed there)
  const gain = al.ratio_rgb.map((v, k) => v * (fg[k] ?? 1));
  const strength = Q.has("fds") ? Number(Q.get("fds")) : DETAIL_STRENGTH;
  const texel = (t) => ((t.box.north - t.box.south) * mNorth / S);
  const uniforms = [
    tierW(inner.box), tierW(outer.box),
    [lat0 * Math.PI / 180, frame.mNorth * 180 / Math.PI, frame.mEast * 180 / Math.PI, GEO_BLEND[0]],
    [...gain, D.mpp * D.size],
    [texel(inner), texel(outer), GEO_BLEND[1], strength],
    ...farSeason(seasonDayOf(Q), far.month ?? 10),
    [0, 0, 0, 0], [0, 1, 1, 0], [1, ...HOME_FADE, 1],
    [0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 0, 0],
  ];
  const home = { lat: lat0, lon: lon0 };
  const FADE_MS = 3000, ROWS = 128;
  let cur = { box: outer.box, moved: false, layer: 1 }, next = null, writing = null, mix = 0, t0 = null, lastAt = null, asked = 0;
  /** The next box's data, from the baked tier when that covers the view again, else built by a worker. */
  const fetchBox = async (lat, lon, reach) => {
    if (covers(outer.box, lat, lon, reach, 30e3)) return { box: outer.box, moved: false, data: wide };
    const data = await job("farbox", [{ base: new URL("../../world/", import.meta.url).href, box: boxAbout(lat, lon), month: far.month ?? 10, home, every: F }]);
    return { box: data.box, moved: true, data };
  };
  /** Per frame: the eye's latitude, longitude and the distance (m) to its horizon. Returns whether the uniforms changed. */
  const update = (lat, lon, reach, now = performance.now()) => {
    let changed = false;
    const jumped = lastAt && Math.hypot(lat - lastAt[0], lon - lastAt[1]) > 1;
    const v = lastAt && !jumped && now > lastAt[2] ? [(lat - lastAt[0]), (lon - lastAt[1])] : [0, 0]; lastAt = [lat, lon, now];
    if (next && !writing) {   // in place: take over
      t0 ??= now; mix = covers(cur.box, lat, lon, 0.5 * reach) ? Math.min(1, (now - t0) / FADE_MS) : 1; changed = true;
      if (mix >= 1) { cur = next; next = null; mix = 0; t0 = null; }
    } else if (!next && !asked && !covers(cur.box, lat, lon, reach, 60e3)) {
      // Centred 150 km ahead on the track, so that a straight flight asks for as few boxes as it can.
      const l = Math.hypot(v[0], v[1] * Math.cos(lat * Math.PI / 180)), k = l > 1e-9 ? 1.35 / l : 0, at = [lat + v[0] * k, lon + v[1] * k], id = asked = now || 1;
      fetchBox(...at, reach).then((n) => { if (asked === id) { next = { ...n, layer: 3 - cur.layer }; writing = { row: 0, part: 0 }; } }, (e) => { console.warn("far field: the next box did not load:", e); setTimeout(() => (asked = 0), 20000); });
    }
    // A jump: nothing right is in the picture, so the box goes in whole. In flight, a few rows a frame.
    const jump = writing && !covers(cur.box, lat, lon, 0.5 * reach);
    do if (writing) {
      const d = next.data, z = next.layer, maps = [[heights, d.heights, S, S, 1, 2], [slopes, d.slopes, SS, SS, 2, 4], [colour, d.colour.data, C.width, C.height, 4, 4]];
      const [t, src, w, h, items, bpp] = maps[writing.part], n = jump ? h - writing.row : Math.min(ROWS, h - writing.row), rows = src.subarray(writing.row * w * items, (writing.row + n) * w * items);
      device.queue.writeTexture({ texture: t, origin: [0, writing.row, z] }, rows instanceof Float32Array ? f16(rows) : rows, { bytesPerRow: w * bpp }, [w, n, 1]);
      writing.row += n;
      if (writing.row >= h) { mipper.generate(t, z); writing.row = 0; if (++writing.part === 3) { writing = null; asked = 0; next.data = null; } }
    } while (jump && writing);
    if (changed || uniforms[8][2] === 0) {
      uniforms[1] = tierW(cur.box); uniforms[4][1] = texelOf(cur.box); uniforms[8] = tierW((next ?? cur).box);
      uniforms[9] = [mix, cur.layer, (next ?? cur).layer, (cur.moved ? 1 : 0) + (next?.moved ? 2 : 0)]; uniforms[10][0] = texelOf((next ?? cur).box); changed = true;
    }
    return changed;
  };
  // ---- the near boxes: the same way of moving, on two layers of their own
  const NL = travel ? 3 : 2, over = FIT.nearLayers === 1, near2 = { a: null, b: null, t0: 0, writing: null, asking: false, none: new Set(), again: 0 };
  const nearUpdate = (lat, lon, now = performance.now()) => {
    const S2 = near2, top = S2.b ?? S2.a;
    let changed = false;
    if (S2.b && !S2.writing) {
      const f = Math.min(1, (now - S2.t0) / FADE_MS); changed = true;
      if (over && S2.a) { uniforms[11] = tierW(S2.b.box); uniforms[12] = tierW(S2.a.box); uniforms[13] = [1, NL, f - 1, NL]; }
      if (f >= 1) { S2.a = S2.b; S2.b = null; uniforms[11] = tierW(S2.a.box); uniforms[13] = [1, S2.a.layer, 0, S2.a.layer]; }
      else if (!(over && S2.a)) { uniforms[12] = tierW(S2.b.box); uniforms[13] = [S2.a ? 1 : 0, S2.a?.layer ?? 0, f, S2.b.layer]; }
    }
    if (!S2.b && !S2.asking && !S2.writing && now > S2.again && (!top || outgrown(top.box, lat, lon))) {
      const box = nearBox(lat, lon), key = box.south + "," + box.west;
      if (!S2.none.has(key) && !(top && top.key === key)) {
        S2.asking = true;
        job("nearbox", [{ country, box, every: F }]).then((d) => { S2.asking = false; if (d) S2.writing = { d, key, layer: NL + (S2.a && !over ? 1 - (S2.a.layer - NL) : 0), part: 0, row: 0 }; else S2.none.add(key); },
          (e) => { S2.asking = false; S2.again = performance.now() + 5000; console.warn("near ground:", e.message); });
      }
    }
    if (S2.writing) {
      const w = S2.writing, d = w.d, maps = [[heights, d.heights, S, S, 1, 2], [slopes, d.slopes, SS, SS, 2, 4], [colour, d.colour.data, C.width, C.height, 4, 4]], first = !S2.a, whole = first || over;   // over the layer that is in the picture: all of it before the next frame
      do {
        const [t, src, W, H, items, bpp] = maps[w.part], n = whole ? H - w.row : Math.min(ROWS, H - w.row);
        device.queue.writeTexture({ texture: t, origin: [0, w.row, w.layer] }, src.subarray(w.row * W * items, (w.row + n) * W * items), { bytesPerRow: W * bpp }, [W, n, 1]);
        w.row += n;
        if (w.row >= H) { mipper.generate(t, w.layer); w.row = 0; w.part++; }
      } while (whole && w.part < 3);
      if (w.part === 3) { S2.b = { box: d.box, key: w.key, layer: w.layer }; S2.writing = null; S2.t0 = first ? now - FADE_MS : now; uniforms[10][3] = texelOf(d.box); if (over && !first) { uniforms[11] = tierW(d.box); uniforms[12] = tierW(S2.a.box); uniforms[13] = [1, NL, -1, NL]; changed = true; } }
    }
    return changed;
  };
  const texelOf = (b) => (b.north - b.south) * mNorth / S;
  /** The layers left for later (`more`: follow.js moreLayers); whoever bound the textures binds them again. */
  function grow(more) {
    if (grown) return false;
    [heights, slopes, colour] = more(device, [heights, slopes, colour], (t) => arr(t.label, t.format, t.width, t.height, [], 0));
    return grown = true;
  }
  /** The world's origin moved (follow.js): every box is where it was on the globe. */
  function rebase() {
    uniforms[0] = tierW(inner.box); uniforms[1] = tierW(cur.box); uniforms[8] = tierW((next ?? cur).box);
    uniforms[2].splice(0, 3, frame.lat0 * Math.PI / 180, frame.mNorth * 180 / Math.PI, frame.mEast * 180 / Math.PI);
    const S2 = near2, over1 = over && S2.a && S2.b;
    if (S2.a) uniforms[11] = tierW((over1 ? S2.b : S2.a).box);
    if (S2.b) uniforms[12] = tierW((over1 ? S2.a : S2.b).box);
  }
  const wrapS = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 16, addressModeU: "repeat", addressModeV: "repeat" });
  return { get heights() { return heights; }, get slopes() { return slopes; }, get colour() { return colour; }, grow, detail, wrapS, uniforms, boxes: { inner: inner.box, outer: outer.box }, get travels() { return travel && grown; }, rebase,
    update: travel || country ? (lat, lon, reach) => { if (!grown) return false; const a = travel ? update(lat, lon, reach) : false, b = country ? nearUpdate(lat, lon) : false; return a || b; } : null,
    /** The box about the aircraft that is in the picture ({ south, west, north, east }), or null; whether another is on its way. */
    near: () => (near2.b ?? near2.a)?.box ?? null, nearComing: () => near2.asking || !!near2.writing || !!near2.b,
    /** Whether the drawn boxes cover the view (a still waits for it). */
    settled: () => !next && !asked && !near2.asking && !near2.writing && !near2.b, box: () => cur.box };
}
