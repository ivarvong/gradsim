// The SR-71's surface shading in the aircraft lab, spliced into lab-shaders.js's scene WGSL (the lab's own material
// view is a plain base colour; this adds what makes the Blackbird's skin read as the real thing). All analytic, per
// pixel, filtered by the pixel's footprint:
//   - the black paint [SRC: Merlin p. 16: high-emissivity black] as a satin with a broad, slightly warm sheen at grazing
//     angles; each skin panel a shade apart in tone, gloss and sheen (batches, touch-ups), a slow mottle over that, and
//     the panels' seams as fine dark lines;
//   - the radar-absorbing edge panels [SRC: Merlin p. 16, 19: saw-tooth plastic panels on the leading and trailing
//     edges and the chines] as a duller band along the planform's edges with a saw-tooth inner boundary;
//   - the wing's chordwise beads [SRC: Merlin p. 17, 19-20] as analytic normals (their 2 mm relief does not change a
//     silhouette; it changes every reflection), ending at the panels' seams;
//   - the ejectors' heat tint, the inlet's bare titanium, the spike's porous bleed band;
//   - the markings (livery.js atlas) by projection.
// Pitches, widths and tones are [E] from public-domain NASA photographs (lines.js SOURCES, [E]).
import { MATERIALS } from "./materials.js";
import { MODULES } from "./build.js";
import { S_CG, TIP, DELTA, NAC, ELEVONS, FIN, edgeZ, hingeS, teS } from "./lines.js";
import { VENTS } from "../../../../aircraft/sr71-marks.js";
import { spline1 } from "../geom/kernel.js";
import { ATLAS, PLACE } from "./livery.js";

const CANT = Math.atan2(FIN.LB[2] - FIN.LT[2], FIN.LT[1] - FIN.LB[1]);
const DEG = Math.PI / 180;
const MAXM = 32;   // the hosts' material tables hold at most this many (render.js MAX_MATERIALS is larger)
const f = (v) => { const s = Number(v).toFixed(5); return s.includes(".") ? s : s + ".0"; };
const arr = (name, a) => `var<private> ${name}: array<f32, ${a.length}> = array<f32, ${a.length}>(${a.map(f).join(", ")});`;
const v3 = (a) => `vec3f(${a.map(f).join(", ")})`;
// Deterministic jitter for the seam layout (no Math.random).
const jit = (k) => { const x = Math.sin(k * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };

// The long seams' half-breadths every half metre; 9 where a seam is not.
const longSeams = PLACE.seams.map((q) => { const at = spline1(q.map((r) => r[0]), q.map((r) => r[1]), "mono"); return Array.from({ length: 65 }, (_, k) => (k / 2 < q[0][0] || k / 2 > q[q.length - 1][0] ? 9 : at(k / 2))); });

/** The SR-71's surface function as WGSL: fn sr71(ids, p (body), uv, N0 (body normal), fw) -> SR. It reads the host's
 *  material table `M.m` and the markings' atlas `artT` through the host's sampler `sampler`. The aircraft lab
 *  (patch below) and the hero renderer (hero-shade.js) both use it. */
export function sr71Wgsl({ sampler = "artS" } = {}) {
  const names = [...MATERIALS, ...Object.values(MODULES).flatMap((m) => m.MATERIALS ?? [])].map((m) => m.name);
  const MI = (n) => { const k = names.indexOf(n); if (k < 0) throw new Error("sr71 lab: no material " + n); return `${k}u`; };
  // The planform's edge sampled for the shader (0 .. the tip's leading edge).
  const NE = 160, dsE = TIP.le / NE, edge = Array.from({ length: NE + 1 }, (_, k) => edgeZ(k * dsE));
  // Panel seams: stations every 0.55..1.0 m along the airframe; ribs every 0.5..0.8 m across the wing [E: at 2 cm a pixel the
  // photographs of 61-7976 show no seam ACROSS the skins strongly enough to place; the long ones below are measured].
  const st = []; for (let s = 0.9, k = 0; s < 32; k++) { st.push(s); s += 0.55 + 0.45 * jit(k); }
  const rb = []; for (let z = 1.15, k = 0; z < 8.6; k++) { rb.push(z); z += 0.5 + 0.3 * jit(k + 100); }
  const walkS = PLACE.walk.map((r) => r[0]), walkZ = PLACE.walk.map((r) => r[1]);
  const el = ELEVONS.map((e) => [hingeS(e, e.z0), hingeS(e, e.z1), e.z0, e.z1]);
  const wgsl = /* wgsl */`
// ---- SR-71 (sr71/lab-shade.js) ----------------------------------------------------------------------------------------
${arr("SR_EDGE", edge)}
${arr("SR_ST", st)}
${arr("SR_RB", rb)}
${arr("SR_L0", longSeams[0])}
${arr("SR_L1", longSeams[1])}
${arr("SR_WS", walkS)}
${arr("SR_WZ", walkZ)}
const SR_SCG: f32 = ${f(S_CG)};
const SR_EDS: f32 = ${f(dsE)};
const SR_TIPLE: f32 = ${f(TIP.le)};
const SR_HS: f32 = ${f(TIP.z)};
const SR_TER: f32 = ${f(DELTA.teRoot)};
const SR_TES: f32 = ${f(DELTA.tanTE)};
const SR_NACZ: f32 = ${f(NAC.z)};
const SR_NACH: f32 = ${f(NAC.h)};
const SR_EXIT: f32 = ${f(NAC.exit)};
struct SR { n: vec3f, albedo: vec3f, metal: f32, rough: f32, coat: f32, sheen: f32, occ: f32, on: f32 }
fn srHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn srNoise(p: vec2f) -> f32 {
  let i = floor(p); let u = fract(p); let w = u * u * (3.0 - 2.0 * u);
  return mix(mix(srHash(i), srHash(i + vec2f(1.0, 0.0)), w.x), mix(srHash(i + vec2f(0.0, 1.0)), srHash(i + vec2f(1.0, 1.0)), w.x), w.y);
}
fn srFbm(p: vec2f) -> f32 { var a = 0.5; var q = p; var s = 0.0; for (var k = 0; k < 3; k++) { s += a * srNoise(q); q = q * 2.03 + vec2f(1.7, 9.2); a *= 0.5; } return s; }
fn srEdge(s: f32) -> f32 { if (s >= SR_TIPLE) { return SR_HS; } let x = clamp(s / SR_EDS, 0.0, ${NE - 1}.999); let k = u32(x); return mix(SR_EDGE[k], SR_EDGE[k + 1u], fract(x)); }
fn srTeS(az: f32) -> f32 { return SR_TER + az * SR_TES; }
// Distance (m) to the nearest seam of a sorted list, and the interval's index.
fn srSeams(which: i32, x: f32) -> vec2f {
  // Binary search (the lists are sorted): idx = how many seams lie below x; the nearest is idx - 1 or idx.
  let n = select(${rb.length}, ${st.length}, which == 0);
  var lo = 0; var hi = n;
  for (var it = 0; it < 7; it++) { if (lo < hi) { let mid = (lo + hi) / 2; let v = select(SR_RB[min(mid, ${rb.length - 1})], SR_ST[mid], which == 0); if (v < x) { lo = mid + 1; } else { hi = mid; } } }
  var d = 1e3;
  if (lo > 0) { d = min(d, abs(x - select(SR_RB[min(lo - 1, ${rb.length - 1})], SR_ST[lo - 1], which == 0))); }
  if (lo < n) { d = min(d, abs(x - select(SR_RB[min(lo, ${rb.length - 1})], SR_ST[lo], which == 0))); }
  return vec2f(d, f32(lo));
}
// A seam's darkness at distance d (m): a 1.2 mm line, its strength fading as the pixel outgrows it.
fn srLine(d: f32, fw: f32, w: f32) -> f32 { let ww = max(w, fw * 0.75); return smoothstep(ww, ww * 0.3, d) * min(1.0, w / ww * 1.6); }
// How much of a pixel of footprint fw a box covers: b = (x0, x1, y0, y1).
fn srBox(q: vec2f, b: vec4f, fw: f32) -> f32 { let c = clamp((min(q - b.xz, b.yw - q)) / max(fw, 1e-5) + 0.5, vec2f(0.0), vec2f(1.0)); return c.x * c.y; }
fn srTri(x: f32) -> f32 { return abs(fract(x) - 0.5) * 2.0; }
// The SR-71's surfaces: what this pixel is, given the material, the zone (ids.w: build.js ZONE) and the body position.
fn sr71(ids: vec4u, p: vec3f, uv: vec2f, N0: vec3f, fw: f32) -> SR {
  var r: SR; r.n = N0; r.on = 0.0; r.occ = 1.0; r.sheen = 0.0; r.metal = 0.0; r.coat = 0.0;
  let mi = ids.x; let zone = ids.w; let m = M.m[min(mi, ${MAXM - 1}u)];
  r.albedo = m.base.rgb; r.rough = m.surf.x; let s = SR_SCG - p.x; let az = abs(p.z);
  let paint = mi == ${MI("ironBall")} || mi == ${MI("ironBallCorr")} || mi == ${MI("ramEdge")} || mi == ${MI("frame")};
  if (paint) {
    r.on = 1.0; r.metal = 0.0; r.coat = m.surf.y; r.sheen = 0.10;
    // ---- Panels: stations along the airframe; ribs across the wing (outboard of the body's sides); upper and lower
    // skins are different panels; each a shade apart.
    // Rows first (wing ribs outboard; on the body, longitudinal seams at the crown, the shoulders and the chine's
    // root), then the station seams staggered row by row so they never ring the airframe like hoops [E: PHOTO].
    var rq = vec2f(1e3, 0.0);
    let onWing = (zone == 0u || zone == 1u) && az > 1.05;
    if (onWing) { rq = srSeams(1, az); }
    else if (zone == 0u) {
      let ls = clamp(s * 2.0, 0.0, 63.99); let li = u32(ls); let lt = fract(ls);
      let bands = array<f32, 3>(0.0, mix(SR_L0[li], SR_L0[li + 1u], lt), mix(SR_L1[li], SR_L1[li + 1u], lt));
      var d = 1e3; var k2 = 0.0;
      for (var k = 0; k < 3; k++) { let e = az - bands[k]; d = min(d, abs(e)); if (e > 0.0) { k2 = f32(k + 1); } }
      rq = vec2f(d, k2 + 10.0);
    }
    let rowKey = rq.y + select(0.0, 37.0, p.z < 0.0) + f32(zone) * 7.0;
    var sq = srSeams(0, s + 0.42 * (srHash(vec2f(rowKey, 3.3)) - 0.5));
    // The nacelle's aft rings and the ejector's twelve flaps [P976]: uv is (station, angle up from outboard) there.
    let barrel = zone == 2u && uv.x > 17.0; var rivets = 0.0;
    if (barrel && s > ${f(NAC.blowIn.s0 - 0.4)}) {
      let d0 = abs(s - ${f(NAC.blowIn.s0)}); let d1 = abs(s - ${f(NAC.blowIn.s1)}); let d2 = abs(s - ${f(NAC.seam)}); let d3 = abs(s - ${f(NAC.exit - 0.07)});
      sq = vec2f(min(min(d0, d1), min(d2, d3)), select(select(40.0, 41.0, s > ${f(NAC.blowIn.s0)}), 42.0, s > ${f(NAC.seam)}));
      if (s > ${f(NAC.seam)}) { let q = uv.y / 0.5235988; let k = floor(q + 0.5); rq = vec2f(abs(q - k) * 0.5235988 * 0.8, floor(q) + 20.0); }
      // Rivets, 3 cm apart, along the rings and the flaps' edges.
      let ar = uv.y * 0.8 / 0.03; let sr = s / 0.03; let e2 = abs(rq.x - 0.022);
      let dr = vec2f((fract(ar) - 0.5) * 0.03, min(abs(d2 - 0.02), abs(d3 - 0.0))); let dq = vec2f((fract(sr) - 0.5) * 0.03, select(1.0, e2, s > ${f(NAC.seam)}));
      rivets = smoothstep(0.004, 0.0025, min(length(dr), length(dq))) * clamp(1.5 - fw / 0.004, 0.0, 1.0);
    }
    let under = select(0.0, 1.0, N0.y < -0.2);
    let cell = vec2f(sq.y + f32(zone) * 61.0 + under * 131.0, rowKey);
    let h1 = srHash(cell); let h2 = srHash(cell + 17.3); let h3 = srHash(cell + 41.9);
    let mott = srFbm(vec2f(p.x, p.z) * 0.45 + under * 7.0) - 0.5;
    // On 61-7976 the panels are all but one shade, over a soft mottle [P976: the skin projected flat from three photographs shows
    // no patchwork; it was drawn 13 % from panel to panel, with odd bluer ones].
    let tone = 1.0 + 0.03 * (h1 - 0.5) + 0.10 * mott;
    r.albedo = m.base.rgb * tone;
    r.rough = clamp(m.surf.x + 0.02 * (h3 - 0.5) + 0.05 * mott, 0.25, 0.85);
    r.coat = m.surf.y * (0.95 + 0.10 * h2);
    r.sheen = 0.10 + 0.02 * h3;
    // Each panel's skin is not flat: a slow waviness breaks the reflections (thermal; [E: PHOTO]).
    let wv = vec2f(srNoise(vec2f(p.x, p.z) * 1.7 + cell * 3.1), srNoise(vec2f(p.z, p.x) * 1.7 + cell * 5.7)) - 0.5;
    r.n = normalize(r.n + (vec3f(wv.x, 0.0, wv.y) - N0 * dot(vec3f(wv.x, 0.0, wv.y), N0)) * 0.035);
    // ---- Seams.
    let seam = max(max(srLine(sq.x, fw, 0.0012), srLine(rq.x, fw, 0.0012)), rivets * 0.6);
    // ---- The radar-absorbing edge panels: a band along the chines and the leading edges (0.30 m deep, saw-toothed
    // 0.10 m on a 0.32 m pitch), and the trailing edges (0.14 m) [SRC: Merlin p. 16, 19; E: widths].
    var ram = 0.0; var rseam = 0.0;
    if (zone == 0u || zone == 1u) {
      let e = srEdge(s); let sl = (srEdge(s + 0.05) - srEdge(s - 0.05)) / 0.1;
      let dE = (e - az) / sqrt(1.0 + sl * sl);
      let saw = 0.30 + 0.10 * srTri(s / 0.32 + 0.25);
      let dT = (srTeS(az) - s) * ${f(Math.cos(Math.atan(DELTA.tanTE)))};
      let b1 = dE - saw; let b2 = dT - (0.14 + 0.05 * srTri(az / 0.24));
      let bd = min(b1, b2);
      ram = smoothstep(fw * 0.7, -fw * 0.7, bd) * step(az, SR_HS - 0.02);
      rseam = srLine(abs(bd), fw, 0.0010);
    }
    if (mi == ${MI("ramEdge")}) { ram = 1.0; }
    // The plastic panels: browner, flatter, without the clear sheen [E: PHOTO], but only just: under 61-7976's paint no
    // photograph shows a step in tone along the edges.
    ram = ram * 0.2; rseam = rseam * 0.5;
    r.albedo = mix(r.albedo, vec3f(0.031, 0.027, 0.025) * (0.9 + 0.2 * h3), ram);
    r.rough = mix(r.rough, 0.58, ram); r.coat = r.coat * (1.0 - 0.6 * ram); r.sheen = mix(r.sheen, 0.06, ram);
    let lines = max(seam, rseam);
    r.albedo = r.albedo * (1.0 - 0.6 * lines); r.occ = r.occ * (1.0 - 0.5 * lines); r.rough = mix(r.rough, 0.8, lines); r.coat = r.coat * (1.0 - lines);
    // ---- The beads: chordwise ridges on a 74 mm pitch [P976: eleven patches in three photographs, 73 to 76], 40 mm wide,
    // 1.6 mm high [E: PHOTO; SRC: Merlin p. 17], fading
    // out 60 mm short of each panel's station seams.
    if (mi == ${MI("ironBallCorr")}) {
      let P = ${f(PLACE.beads)}; let u = az / P; let q = fract(u) - 0.5;
      let w = 0.27; let k = clamp(q / w, -1.0, 1.0);
      let A = 0.0016 * smoothstep(0.015, 0.06, sq.x) * clamp(1.5 - fw * 3.0 / P, 0.0, 1.0);
      // h = A cos^2(pi k / 2) inside the bead, 0 between: dh/dz = -A pi/(2 w P) sin(pi k).
      let inb = step(abs(q), w);
      let dh = -A * 3.14159 / (w * P) * 0.5 * sin(3.14159 * k) * inb * sign(p.z);
      let tz = normalize(vec3f(0.0, 0.0, 1.0) - N0 * N0.z);
      r.n = normalize(r.n - tz * dh * sign(N0.y + 1e-3));
      r.occ = r.occ * (1.0 - 0.18 * (1.0 - inb) * smoothstep(0.015, 0.06, sq.x) * clamp(1.5 - fw * 3.0 / P, 0.0, 1.0));
    }
    // ---- Under the airframe: fuel and grime streaked aft (it leaked JP-7 on the ground) [E: PHOTO].
    if (N0.y < -0.25) {
      let st = srNoise(vec2f(p.z * 7.0, p.x * 0.22)) * srNoise(vec2f(p.z * 2.3 + 4.0, p.x * 0.09));
      r.albedo = r.albedo * (1.0 + 0.35 * (st - 0.25)); r.rough = clamp(r.rough + 0.15 * (st - 0.25), 0.2, 0.9);
    }
    // ---- Heat: the nacelles' aft ends and the area round the ejectors greyed and dulled [E: PHOTO].
    if (zone == 2u) { let hs = smoothstep(SR_EXIT - 3.2, SR_EXIT - 0.9, s) * (0.6 + 0.4 * srFbm(vec2f(s * 1.3, atan2(p.y, az - SR_NACZ) * 2.0))); r.albedo = mix(r.albedo, vec3f(0.060, 0.052, 0.046), hs * 0.8); r.rough = mix(r.rough, 0.7, hs); r.coat = r.coat * (1.0 - hs); }
  } else if (mi == ${MI("ejector")} || mi == ${MI("nozzle")}) {
    // Metal that has been at red heat: straw, bronze, purple-blue in bands round and along, sooted towards the exit.
    r.on = 1.0; r.metal = 1.0; r.coat = 0.0;
    let ang = atan2(p.y, az - SR_NACZ);
    let t = clamp((s - (SR_EXIT - 1.0)) / 1.0, 0.0, 1.0);
    let h = t * 1.4 + 0.35 * srFbm(vec2f(ang * 3.0, s * 2.0)) + 0.15 * srNoise(vec2f(ang * 24.0 / 6.283, s * 6.0));
    var c = mix(vec3f(0.30, 0.30, 0.31), vec3f(0.48, 0.40, 0.29), smoothstep(0.1, 0.45, h));
    c = mix(c, vec3f(0.36, 0.26, 0.19), smoothstep(0.45, 0.8, h));
    c = mix(c, vec3f(0.22, 0.21, 0.29), smoothstep(0.8, 1.15, h));
    c = mix(c, vec3f(0.10, 0.09, 0.09), smoothstep(1.2, 1.6, h));
    if (mi == ${MI("nozzle")}) { c = c * 0.55; }
    r.albedo = c; r.rough = 0.42 + 0.2 * srNoise(vec2f(ang * 9.0, s * 9.0));
    // The flaps' inner faces (normal towards the axis): soot over the heat colours, darker and duller with depth,
    // so the exit reads as a deep sooted throat, not a polished funnel [E: PHOTO, NASA Dryden ramp photographs].
    let rad = normalize(vec2f(p.y - SR_NACH, az - SR_NACZ));
    let inward = smoothstep(0.1, -0.3, dot(vec2f(N0.y, N0.z * sign(p.z)), rad));
    let depth = clamp((SR_EXIT - s) / 1.2, 0.0, 1.0);
    let soot = inward * (0.55 + 0.45 * smoothstep(0.02, 0.25, SR_EXIT - s)) * (0.8 + 0.2 * srFbm(vec2f(ang * 5.0, s * 3.0)));
    r.albedo = mix(r.albedo, vec3f(0.035, 0.030, 0.027) * (1.0 - 0.6 * depth), soot);
    r.rough = mix(r.rough, 0.78, soot); r.metal = mix(1.0, 0.3, soot); r.occ = 1.0 - 0.7 * inward * depth;
  } else if (mi == ${MI("titanium")}) {
    r.on = 1.0; r.metal = 1.0; r.albedo = m.base.rgb * (0.9 + 0.2 * srNoise(vec2f(p.x * 30.0, atan2(p.y, az - SR_NACZ) * 40.0))); r.rough = 0.34;
  } else if (mi == ${MI("spikeBleed")}) {
    // The porous band: rows of small holes.
    r.on = 1.0; r.metal = 1.0;
    let ang = atan2(p.y, az - SR_NACZ);
    let q = vec2f(fract(ang * 40.0 / 6.283) - 0.5, fract(s / 0.018) - 0.5);
    let hole = smoothstep(0.32, 0.22, length(q)) * clamp(1.5 - fw / 0.008, 0.0, 1.0);
    r.albedo = mix(vec3f(0.10, 0.10, 0.105), vec3f(0.005), hole); r.rough = 0.5; r.occ = 1.0 - 0.6 * hole - 0.25 * clamp(fw / 0.008 - 0.5, 0.0, 1.0);
  }
  // ---- Markings (livery.js): red, on the paint, by projection [E: PHOTO for placement].
  if (paint) {
    var cov = 0.0; let drawn = f32(textureDimensions(artT).x) / ${f(ATLAS.W)};   // the atlas as drawn against its layout (livery.js): a phone's is smaller
    let red = ${v3(PLACE.red)};
    if (zone == 3u) {
      // The serial on the rudders' outer faces: the fin surfaces' uv is (chord fraction, span along the fin).
      let ob = dot(N0, normalize(vec3f(0.0, ${f(Math.sin(CANT))}, sign(p.z) * ${f(Math.cos(CANT))})));
      let t = (uv.x - ${f(PLACE.serial.xi[0])}) / ${f(PLACE.serial.xi[1] - PLACE.serial.xi[0])};
      let v = (${f(PLACE.serial.eta[1])} - uv.y) / ${f(PLACE.serial.eta[1] - PLACE.serial.eta[0])};
      if (ob > 0.3 && t > 0.0 && t < 1.0 && v > 0.0 && v < 1.0) {
        let u = select(t, 1.0 - t, p.z > 0.0);
        let a = vec4f(${ATLAS.serial.map(f).join(", ")});
        cov = textureSampleLevel(artT, artS, a.xy + (a.zw - a.xy) * vec2f(u, v), log2(max(1.0, fw / (${f((PLACE.serial.eta[1] - PLACE.serial.eta[0]) / ((ATLAS.serial[3] - ATLAS.serial[1]) * ATLAS.H))}) * drawn))).a;
      }
    } else if (zone == 2u && uv.x > 17.0 && s < 21.4) {
      // The nacelle's openings, louvred and dark [P976, nacelle.js VENTS].
      let d = uv.y * 0.81; var v = 0.0;   // along the barrel (m)
${VENTS.flatMap(({ s, at }) => s.flatMap(([a, b]) => at.map(([c, d]) => `      v = max(v, srBox(vec2f(s, d), vec4f(${[a, b, c * DEG * 0.81, d * DEG * 0.81].map(f).join(", ")}), fw));`))).join("\n")}
      r.albedo = r.albedo * (1.0 - 0.72 * v); r.rough = mix(r.rough, 0.8, v); r.coat = r.coat * (1.0 - v); r.occ = r.occ * (1.0 - 0.45 * v);
    } else if ((zone == 0u || zone == 1u) && N0.y > 0.05 && s > 1.2 && s < 28.6) {
      if (s < 2.0) { cov = srLine(abs(max(abs(s - ${f((PLACE.nose.s[0] + PLACE.nose.s[1]) / 2)}) - ${f((PLACE.nose.s[1] - PLACE.nose.s[0]) / 2)}, az - ${f(PLACE.nose.z)})), fw, 0.004); }
      else if (s < 5.4 && p.z < 0.0) {
        // The rescue arrow, on the left: its box points forward, its letters read from outside.
        let t = (s - ${f(PLACE.rescue.s[0])}) / ${f(PLACE.rescue.s[1] - PLACE.rescue.s[0])}; let v = (az - ${f(PLACE.rescue.z[0])}) / ${f(PLACE.rescue.z[1] - PLACE.rescue.z[0])};
        if (t > 0.0 && t < 1.0 && v > 0.0 && v < 1.0) {
          let a = vec4f(${ATLAS.arrow.map(f).join(", ")}); let b = vec4f(${ATLAS.rescue.map(f).join(", ")}); let l = log2(max(1.0, fw / ${f((PLACE.rescue.s[1] - PLACE.rescue.s[0]) / 1024)} * drawn));
          cov = max(textureSampleLevel(artT, artS, a.xy + (a.zw - a.xy) * vec2f(t, v), l).a, textureSampleLevel(artT, artS, b.xy + (b.zw - b.xy) * vec2f(t, v), l).a);
        }
      } else if (s < 6.05) {
        if (p.z < 0.0) {
          let q = vec2f(s - ${f(PLACE.disc.s)}, p.z - ${f(PLACE.disc.z)}); let e = smoothstep(fw, -fw, length(q) - ${f(PLACE.disc.r)});
          r.albedo = mix(r.albedo, ${v3(PLACE.yellow)}, e);
        } else {
          // On the right: the framed warning, read from outside (nose to the right), and the ejection seats' triangle.
          let t = (${f(PLACE.warning.s[1])} - s) / ${f(PLACE.warning.s[1] - PLACE.warning.s[0])}; let v = (az - ${f(PLACE.warning.z[0])}) / ${f(PLACE.warning.z[1] - PLACE.warning.z[0])};
          if (t > 0.0 && t < 1.0 && v > 0.0 && v < 1.0) { let a = vec4f(${ATLAS.warning.map(f).join(", ")}); cov = textureSampleLevel(artT, artS, a.xy + (a.zw - a.xy) * vec2f(t, v), log2(max(1.0, fw / ${f((PLACE.warning.s[1] - PLACE.warning.s[0]) / 1024)} * drawn))).a; }
          let T = array<vec2f, 3>(${PLACE.triangle.map((q) => `vec2f(${q.map(f).join(", ")})`).join(", ")}); var e = 1e3;
          for (var k = 0; k < 3; k++) { let a = T[k]; let g = T[(k + 1) % 3] - a; e = min(e, (g.x * (az - a.y) - g.y * (s - a.x)) / length(g)); }   // inside the triangle's edges
          cov = max(cov, smoothstep(-fw * 0.5, fw * 0.5, e) * smoothstep(fw * 0.5, -fw * 0.5, e - 0.022));
        }
      } else if (s > ${f(PLACE.receptacle.s[0] - 0.1)} && s < ${f(PLACE.receptacle.s[1] + 0.1)} && az < 0.3) {
        // The refuelling receptacle: a red bar with pale edges either side of its door, which is drawn shut.
        let R = vec4f(${[...PLACE.receptacle.s, ...PLACE.receptacle.z].map(f).join(", ")});
        let whole = srBox(vec2f(s, az), R, fw); cov = srBox(vec2f(s, az), R + vec4f(0.0, 0.0, 0.009, -0.009), fw);
        r.albedo = mix(r.albedo, vec3f(0.42, 0.37, 0.34), whole - cov);
        let dd = max(abs(s - ${f((PLACE.receptacle.door[0] + PLACE.receptacle.door[1]) / 2)}) - ${f((PLACE.receptacle.door[1] - PLACE.receptacle.door[0]) / 2)}, az - ${f(PLACE.receptacle.door[2])});
        let ln = srLine(abs(dd), fw, 0.002); r.albedo = r.albedo * (1.0 - 0.7 * ln); r.occ = r.occ * (1.0 - 0.5 * ln);
      } else if (s > SR_WS[0] && az > 0.9) {
        if (az < 1.8) {
          var d = 1e3;
          for (var k = 0; k < ${PLACE.walk.length - 1}; k++) {
            if (s < SR_WS[k] - 0.1 || s > SR_WS[k + 1] + 0.1) { continue; }
            let a = vec2f(SR_WS[k], SR_WZ[k]); let e = vec2f(SR_WS[k + 1], SR_WZ[k + 1]) - a; let q = vec2f(s, az) - a;
            d = min(d, length(q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0)));
          }
          let w = select(0.025, 0.010, s < ${f(PLACE.thin)}); cov = smoothstep(fw * 0.5, -fw * 0.5, d - w) * min(1.0, 2.0 * w / fw);
        } else if (az < 4.0) { cov = srBox(vec2f(s, az), vec4f(${[...PLACE.root.s, PLACE.root.z - 0.025, PLACE.root.z + 0.025].map(f).join(", ")}), fw) * step(0.8, N0.y); }
        else { cov = srBox(vec2f(s, az), vec4f(${[PLACE.cross.s - 0.02, PLACE.cross.s + 0.02, ...PLACE.cross.z].map(f).join(", ")}), fw); }
      }
    }
    r.albedo = mix(r.albedo, red * (0.85 + 0.3 * srNoise(p.xy * 3.0)), cov);
    r.rough = mix(r.rough, 0.55, cov); r.coat = r.coat * (1.0 - 0.5 * cov);
  }
  return r;
}
`;
  return wgsl.replaceAll("artS", sampler);
}

export function patch(code) {
  const wgsl = sr71Wgsl();
  let out = code;
  const rep = (a, b) => { if (!out.includes(a)) throw new Error("sr71 lab: the lab's WGSL changed; cannot find: " + a.slice(0, 80)); out = out.replace(a, b); };
  rep("// rgb, and in a the alpha a transparent part should be blended with.\nfn surface(", wgsl + "\n// rgb, and in a the alpha a transparent part should be blended with.\nfn surface(");
  rep("  if (!front) { N = -N; }\n  let V = normalize(F.eye.xyz - i.world);", "  if (!front) { N = -N; }\n  let sr = sr71(i.ids, i.world, i.uv.xy, N, fw);\n  N = sr.n;\n  let V = normalize(F.eye.xyz - i.world);");
  rep("var albedo = m.base.rgb; let metal = m.base.a; let rough = max(m.surf.x, 0.04);", "var albedo = m.base.rgb; var metal = m.base.a; var rough = max(m.surf.x, 0.04);\n    if (sr.on > 0.5) { albedo = sr.albedo; metal = sr.metal; rough = max(sr.rough, 0.04); }");
  rep("    let ao = i.ao;", "    let ao = i.ao * sr.occ;");
  rep("    if (m.surf.y > 0.0) { let fc = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * m.surf.y; c = c * (1.0 - fc) + env(R, 0.05) * fc; }",
    "    let coatK = select(m.surf.y, sr.coat, sr.on > 0.5);\n    if (coatK > 0.0) { let fc = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * coatK; c = c * (1.0 - fc) + env(R, 0.05) * fc * mix(1.0, ao, 0.5); }\n" +
    "    // The black's warm satin sheen at grazing angles (sr71).\n    c += vec3f(1.0, 0.86, 0.70) * sr.sheen * env(R, 0.55) * pow(1.0 - nv, 3.0) * mix(1.0, ao, 0.7);");
  return out;
}
void TIP; void teS; void FIN;
