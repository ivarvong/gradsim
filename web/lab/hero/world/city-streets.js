// A city's streets by night (world.json `streetkind`, bake/nyc_ground.py; the lines are the region's `streets` and `roads`): what an avenue is
// from a tower at night, a string of small white, amber and red points with dark between them, over pavement that glows faintly.
//
//   PAVEMENT  Street lamps give a street 8 to 25 lux (IES RP-8 classes; New York's 3000 to 4000 K LED heads since 2017). That goes to the
//             terrain as light on the ground (terrain.js setCityLight: no lamp volumes: there are 300,000 lamps), so that street and square read as
//             lit surfaces at every distance.
//   LAMPS     The rest is drawn as the pool under each lamp, seen from above as one point: a full-cutoff head sends nothing up, but what it
//             lays on the pavement comes back up: 9,000 lm x 0.1 / pi is 290 cd.
//   TRAFFIC   Each car is a pair of white points towards you or a pair of red ones going away. Headlamps above their cut-off are held to 125 cd each
//             beyond 10 degrees up and glare several times that near the road's own line (49 CFR 571.108, table XIX); tail lamps are 2 to 18 cd, stop
//             lamps 80 to 300 each. Cars bunch and brake before the crossings of an avenue (every 80 m on Manhattan's grid) and are spaced between.
// How many there are of each and which way they go: CHOSEN densities by the street's width (bake), New York's own one-way avenues.
//
// BY DAY, within CAR_FAR of the eye, the same cars are bodies on the street (the photograph shows the ones of the day the lidar flew; farther off
// those do), and ferries and a tow cross the harbour on their real routes, with their wakes (water.js shared.wakes).
//
// Every point is drawn over at least 0.7 pixel (sigma) with its candela spread over that footprint, so it keeps its light however small it is and
// does not sparkle. Points stand in cells of 2 km, sorted by a rank; far cells draw a prefix of their list and each of those points stands for
// the ones left out (its light goes up by the same share).
import { shader } from "../gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { MAT } from "../lighting.js";
import { parseVectors } from "../../../surroundings.js";

const CELL = 2000, STRIDE = 28, KEEP_AT = 2600, PIXEL0 = 0.0009;      // every point out to KEEP_AT m at a pixel of PIXEL0 radians
const inflate = async (b) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());

/** { kinds, heights } of a SIMSTK1 file: a byte a part (traffic, width, structure, tunnel, avenue), a byte a point (0.5 m from NAVD88 -10 m, 255 unknown). */
export async function parseStreetKinds(buffer) {
  const b = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(b.subarray(0, 8)) !== "SIMSTK1\0") throw new Error("not a street kind product");
  const parts = dv.getUint32(8, true), points = dv.getUint32(12, true), body = await inflate(b.subarray(20, 20 + dv.getUint32(16, true)));
  if (body.length !== parts + points) throw new Error("street kind product has the wrong length");
  return { kinds: body.subarray(0, parts), heights: body.subarray(parts) };
}
/** What a kind byte says: { one (0 both ways, 1 along, -1 against), width (m between buildings), deck, tunnel, avenue }. */
export const kindOf = (k) => ({ one: [0, 1, -1, 0][k & 3], width: 9.5 + 5 * (k >> 2 & 7), deck: !!(k & 32), tunnel: !!(k & 64), avenue: !!(k & 128) });
/** The share of a cell's points drawn at a distance: as many as there are pixels for. */
export const keepAt = (d, pixel) => Math.min(1, Math.max(0.05, (KEEP_AT * PIXEL0 / (Math.max(d, 1) * pixel)) ** 1.5));

// Linear light of unit luminance.
const WHITE3 = [1.33, 0.95, 0.56], WHITE4 = [0.98, 1.03, 0.80], SODIUM = [1.74, 0.87, 0.12], HALOGEN = [1.26, 0.95, 0.64], LEDCAR = [0.96, 1.0, 1.1];
const mulberry = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/**
 * The points of one street part. pts: [[x, y, z], ...] in W, y the roadway; k: kindOf; major: a highway of the `roads` product.
 * out(P, dir, L, type, colour, cd, rank, phase, speed): type 0 lamp, 1 car, 2 car braking. Exported for its test.
 */
export function pointsOf(pts, k, major, rnd, out) {
  const seg = [0]; for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
  const L = seg[seg.length - 1]; if (L < 8) return;
  const at = (s, off, up) => { let i = 1; while (i < pts.length - 1 && seg[i] < s) i++; const a = pts[i - 1], b = pts[i], l = seg[i] - seg[i - 1] || 1, f = Math.min(1, Math.max(0, (s - seg[i - 1]) / l)), dx = (b[0] - a[0]) / l, dz = (b[2] - a[2]) / l;
    return { p: [a[0] + (b[0] - a[0]) * f - dz * off, a[1] + (b[1] - a[1]) * f + up, a[2] + (b[2] - a[2]) * f + dx * off], dir: [dx, (b[1] - a[1]) / l, dz], l }; };
  const wide = major || k.avenue, road = major ? 22 : Math.max(8, k.width * 0.62), half = road / 2;
  if (!k.tunnel) {
    // Lamps: both kerbs in turn on a wide street, one side on a narrow one.
    const step = wide ? 15 : 38;
    for (let s = step * (0.3 + 0.4 * rnd()), n = 0; s < L; s += step, n++) {
      const q = at(s, (n & 1 && wide ? -1 : 1) * (half + 0.5), 0.6), c = rnd(), col = c < 0.3 ? WHITE4 : c < 0.66 ? WHITE3 : SODIUM;
      out(q.p, q.dir, 0, 0, col, (wide ? 130 : 80) * (0.35 + 1.3 * rnd() ** 2 + (rnd() < 0.08 ? 1.5 : 0)), rnd(), 0, 0);
    }
    // Traffic, cars a kilometre: CHOSEN after New York City DOT's counts being highest on the avenues.
    const perKm = major ? 65 : k.avenue ? 190 : k.width >= 20 ? 55 : 16, n = L * perKm / 1000, count = Math.floor(n) + (rnd() < n % 1 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      let s = rnd() * L; const queue = !major && wide && rnd() < 0.55; const way = k.one || (rnd() < 0.5 ? 1 : -1);
      if (queue) { const b = Math.floor(s / 80) * 80, back = 4 + 7 * Math.floor(rnd() * 5); s = way > 0 ? b + 78 - back : b + 2 + back; if (s < 0 || s > L) continue; }
      const lanes = Math.max(1, Math.round((k.one ? road - 5 : half - 2.5) / 3.3)), lane = Math.floor(rnd() * lanes);
      const off = k.one ? (lane - (lanes - 1) / 2) * 3.3 : way * (1.8 + 3.3 * lane);               // two ways: keep to the right
      const q = at(s, off, 0.75), dir = way > 0 ? q.dir : q.dir.map((v) => -v);
      out(q.p, dir, queue ? 0 : Math.min(90, q.l), queue || rnd() < 0.12 ? 2 : 1, rnd() < 0.45 ? LEDCAR : HALOGEN, 0.7 + 0.6 * rnd(), rnd(), rnd(), major ? 20 : 9);
    }
  }
}

const WGSL_ = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
struct SU { a: vec4f, b: vec4f }   // a: how lit the streets are 0..1, share of the traffic about, gain, time s; b: KEEP_AT x PIXEL0, least share, -, -
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> U: SU;
@group(0) @binding(2) var apT: texture_3d<f32>;
@group(0) @binding(3) var lin: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) color: vec3f, @location(2) @interpolate(flat) k: vec2f }
struct In { @builtin(vertex_index) vi: u32, @location(0) p: vec3f, @location(1) dir: vec4f, @location(2) k: vec4f, @location(3) col: vec4f, @location(4) span: f32 }
const OFF = vec4f(0.0, 0.0, -1.0, 1.0);
@vertex fn vs(i: In) -> VOut {
  var CORNER = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let corner = CORNER[i.vi % 6u]; let which = f32(i.vi / 6u);
  var o: VOut; o.pos = OFF; o.q = vec2f(0.0); o.color = vec3f(0.0); o.k = vec2f(1.0);
  let kind = i32(i.k.y * 255.0 + 0.5); let rank = i.k.x;
  var P = i.p; let pxA = 2.0 * F.proj.y / F.res.y; let d0 = max(distance(P, F.camPos.xyz), 1.0);
  // Fewer points far off, each for more: the last to go fade.
  let keep = clamp(pow(U.b.x / (d0 * pxA), 1.5), U.b.y, 1.0); let gate = select(1.0, U.a.y, kind > 0);
  let there = 1.0 - smoothstep(keep * 0.85, keep, rank); if (there <= 0.0 || fract(rank * 37.0) > gate) { return o; }
  var I = 0.0; var c = i.col.rgb * 2.0; let share = there / (keep * 0.925);
  if (kind == 0) { I = i.col.a * 255.0 * U.a.x * 2.4 * mix(0.3, 1.0, smoothstep(500.0, 2500.0, d0)) * mix(1.0, 1.2 + 10.0 * pow(fract(rank * 91.7), 4.0), smoothstep(1500.0, 5000.0, d0)); }       // from afar a few unshielded lamps outshine the rest          // close by the pavement shows the pool itself
  else {
    var life = 1.0;
    if (i.span > 0.0) { let f = fract(i.k.z + U.a.w * i.k.w * 25.5 / i.span); P += i.dir.xyz * (f - 0.5) * i.span; life = smoothstep(0.0, 0.08, f) * smoothstep(0.0, 0.08, 1.0 - f); }
    let to = normalize(F.camPos.xyz - P); let flat = normalize(to.xz + vec2f(1e-6)); let ca = dot(flat, normalize(i.dir.xz + vec2f(1e-6))); let el = degrees(asin(clamp(to.y, -1.0, 1.0)));
    let v = i.col.a * U.a.x * life; let side = vec3f(-i.dir.z, 0.0, i.dir.x);
    P += side * (which - 0.5) * 1.3 * select(0.0, 1.0, d0 * pxA < 0.4);      // two lamps while a pixel can tell them apart
    if (ca > 0.0) { I = v * (80.0 + 400.0 * exp(-max(el - 1.0, 0.0) / 3.5)) * smoothstep(0.05, 0.6, ca); P += i.dir.xyz * 2.2; }
    else { I = v * select(24.0, 150.0, kind == 2) * (0.35 + 0.65 * exp(-max(el, 0.0) / 14.0)) * smoothstep(0.0, 0.45, -ca); c = vec3f(4.55, 0.035, 0.01); P -= i.dir.xyz * 2.2; P.y += 0.25; }
    I += v * 6.0; I *= mix(0.30, 0.45, smoothstep(600.0, 3000.0, d0));                                                           // the lit road before it
  }
  // Far off the low buildings are not drawn that would hide a street: seen at a slope of tan(e), one 18 m wide between 9 m houses shows
  // about 1.6 tan(e) of itself across the line of sight, all of itself along it.
  let slope = max(F.camPos.y - P.y, 0.0) / d0; I *= mix(1.0, min(1.0, 0.03 + 1.6 * slope), smoothstep(3500.0, 9000.0, d0));
  I *= share * U.a.z;
  let rel = curve(P - F.camPos.xyz); let d = max(length(rel), 1.0);
  let sigma = clamp(0.06 / d / pxA, 0.7, 12.0);
  let Lc = I / (d * d) / (pxA * pxA * 2.0 * PI * sigma * sigma);            // cd/m^2 at the footprint's centre
  if (Lc * F.sunE.w < 0.0008) { return o; }
  var clip = F.viewProj * vec4f(rel, 1.0);
  clip.z *= 1.0 + min(3.0 + 0.0015 * d, 0.3 * d) / d;                       // towards the lens: the drawn ground stands a little above or under the road's own
  let r = 3.0 * sigma;
  o.pos = vec4f(clip.xy + corner * r * 2.0 * F.res.zw * clip.w, clip.z, clip.w); o.q = corner * r; o.color = c; o.k = vec2f(Lc, sigma);
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let L = i.k.x * exp(-dot(i.q, i.q) / (2.0 * i.k.y * i.k.y));
  let ap = apLut(apT, lin, i.pos.xy * F.res.zw, F.misc.z / max(i.pos.z, 1e-9));
  return vec4f(min(i.color * L * ap.a * F.sunE.w, vec3f(400.0)), 0.0);
}`;
// The lights along the water and on the bridges, in it: a point light over a sea of facets (Cox & Munk 1954's slopes; the glitter's radiance is E F p(slope) / (4 cos^4 b cos v)) is a streak
// from under the lamp towards the eye. One quad on the water for a stretch of waterfront; what screen space reflects (water.js) is the lit walls, not the points drawn over them.
const GLINT_WGSL = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
struct SU { a: vec4f, b: vec4f }
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> U: SU;
@group(0) @binding(2) var apT: texture_3d<f32>;
@group(0) @binding(3) var lin: sampler;
const S2 = 0.012;                                        // slope variance each way at 4 m/s
struct VOut { @builtin(position) pos: vec4f, @location(0) q: vec3f, @location(1) @interpolate(flat) lamp: vec3f, @location(2) @interpolate(flat) c: vec4f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) p: vec4f, @location(1) c: vec4f) -> VOut {      // place, water level | colour, cd
  var X = array<f32, 6>(0.0, 1.0, 1.0, 0.0, 1.0, 0.0); var Y = array<f32, 6>(-1.0, -1.0, 1.0, -1.0, 1.0, 1.0);
  var o: VOut; o.pos = vec4f(0.0, 0.0, -1.0, 1.0); let eye = F.camPos.xyz; let H = eye.y - p.w; let hl = p.y - p.w; let to = eye.xz - p.xz; let D = length(to);
  if (H < 2.0 || D < 5.0 || D > 14000.0) { return o; }
  let d = to / D; let x = mix(0.02, 1.0, X[vi]) * min(D * 0.95, 9.0 * sqrt(c.a)); let W = 0.33 * (H / (D - x) + hl / x) * x * (D - x) / D + 0.8;
  let at = p.xz + d * x + vec2f(-d.y, d.x) * W * Y[vi]; let q = vec3f(at.x, p.w, at.y); let rel = curve(q - eye);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.pos.z *= 1.0 + min(1.0 + 0.0012 * D, 0.2 * D) / D; o.q = q; o.lamp = p.xyz; o.c = c; return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let v = normalize(F.camPos.xyz - i.q); let tl = i.lamp - i.q; let d2 = dot(tl, tl); let l = tl / sqrt(d2); let h = normalize(v + l); let s = h.xz / h.y;
  let p = exp(-dot(s, s) / (2.0 * S2)) / (2.0 * PI * S2); let fr = 0.02 + 0.98 * pow(1.0 - sat(dot(v, h)), 5.0); let hy = h.y * h.y;
  let L = i.c.a / d2 * fr * p / (4.0 * hy * hy * max(v.y, 0.02)); let ap = apLut(apT, lin, i.pos.xy * F.res.zw, F.misc.z / max(i.pos.z, 1e-9));
  let broken = 0.35 + 1.3 * vnoise(vec2f(dot(i.q.xz, normalize(v.xz)) * 0.22, dot(i.q.xz, normalize(vec2f(-v.z, v.x))) * 0.05 + U.a.w * 0.7));       // swell and wakes cut it across
  return vec4f(min(i.c.rgb * L * broken * ap.a * F.sunE.w * U.a.x, vec3f(60.0)), 0.0);
}`;
/** Lights along the water's edge and on the decks over it: [x, y, z, level, r, g, b, cd] each, from the street parts. shore(x, z): metres from the shore, positive on the water. */
export function shoreLights(parts, shore, level, rnd = mulberry(7)) {
  const out = [];
  for (const { pts, k } of parts) { if (k.tunnel) continue; for (let i = 1, s = 0; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], L = Math.hypot(b[0] - a[0], b[2] - a[2]);
    for (; s < L; s += 45) {
      const f = s / L, x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f, z = a[2] + (b[2] - a[2]) * f, d = shore(x, z); if (!(d > (k.deck ? -20 : -110))) continue;
      const w = level(x, z); if (!Number.isFinite(w) || y < w) continue;
      const c = rnd(), col = c < 0.03 ? [3.6, 0.2, 0.1] : c < 0.4 ? WHITE4 : c < 0.7 ? WHITE3 : SODIUM; out.push(x, y + (k.deck ? 7 : 6), z, w, ...col, (k.deck ? 700 : 350) + 3500 * rnd() ** 5);
    }
    s -= L;
  } }
  return new Float32Array(out);
}
// Bodies: the same instances as boxes, a dark band of glass round a car, a white house on a ferry.
const CAR_FAR = 1500;
const BODY_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
struct SU { a: vec4f, b: vec4f }
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> U: SU;
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) n: vec3f, @location(3) q: vec3f, @location(4) @interpolate(flat) col: vec4f }
struct In { @builtin(vertex_index) vi: u32, @location(0) p: vec3f, @location(1) dir: vec4f, @location(2) k: vec4f, @location(3) col: vec4f, @location(4) span: f32 }
fn paint(h: f32) -> vec3f {   // bake/nyc_ground.py CAR_PAINT
  if (h < 0.26) { return vec3f(0.02, 0.02, 0.022); } if (h < 0.50) { return vec3f(0.50, 0.50, 0.485); } if (h < 0.66) { return vec3f(0.13, 0.135, 0.14); }
  if (h < 0.80) { return vec3f(0.36, 0.37, 0.38); } if (h < 0.883) { return vec3f(0.55, 0.33, 0.03); } if (h < 0.933) { return vec3f(0.03, 0.06, 0.16); }
  if (h < 0.97) { return vec3f(0.28, 0.03, 0.025); } return vec3f(0.10, 0.16, 0.11);
}
@vertex fn vs(i: In) -> VOut {
  var o: VOut; o.pos = vec4f(0.0, 0.0, -1.0, 1.0);
  let kind = i32(i.k.y * 255.0 + 0.5); var P = i.p; let d0 = distance(P, F.camPos.xyz); let boat = kind >= 3;
  if (!boat && (d0 > ${CAR_FAR}.0 || i.k.x > U.a.y * smoothstep(${CAR_FAR}.0, ${CAR_FAR * 0.6}, d0))) { return o; }
  if (i.span > 0.0) { let f = fract(i.k.z + U.a.w * i.k.w * 25.5 / i.span); P += i.dir.xyz * (f - 0.5) * i.span; }
  var size = vec3f(4.7, 1.55, 1.85); let h = fract(i.k.x * 71.3 + i.k.z * 13.7);
  if (!boat && h > 0.93) { size = vec3f(8.5, 3.1, 2.4); }                    // a van or a truck; buses are few
  if (kind == 3) { size = vec3f(94.0, 15.0, 21.0); } if (kind == 4) { size = vec3f(27.0, 6.5, 8.0); } if (kind == 5) { size = vec3f(85.0, 3.5, 15.0); }
  let f = i.vi / 6u; let c = i.vi % 6u; let ax = f / 2u; let s = f32(f % 2u) * 2.0 - 1.0;
  var UV = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  var q = vec3f(0.0); q[ax] = s; q[(ax + 1u) % 3u] = UV[c].x; q[(ax + 2u) % 3u] = UV[c].y; var n = vec3f(0.0); n[ax] = s;
  // A car narrows over its waist, a boat towards its bow.
  if (q.y > 0.0 && !boat && h <= 0.93) { q.x *= 0.62; q.z *= 0.82; } if (boat && kind != 5) { q.z *= 1.0 - 0.7 * smoothstep(0.0, 1.0, q.x) * step(q.y, 0.0); q.x *= mix(1.0, 0.86, step(0.0, q.y)); }
  let fw = normalize(vec3f(i.dir.x, 0.0, i.dir.z)); let rt = vec3f(-fw.z, 0.0, fw.x);
  let base = P.y - select(0.75, 0.5, boat); let l = q * size * 0.5; let world = vec3f(P.x, base + size.y * 0.5 * (1.0 + q.y), P.z) + fw * l.x + rt * l.z;
  let rel = curve(world - F.camPos.xyz); o.pos = F.viewProj * vec4f(rel, 1.0); if (!boat) { o.pos.z *= 1.0 + 0.25 / max(d0, 1.0); }
  o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.n = fw * n.x + vec3f(0.0, n.y, 0.0) + rt * n.z; o.q = q; o.col = vec4f(paint(h), f32(kind));
  if (kind == 3) { o.col = vec4f(0.62, 0.20, 0.02, 3.0); } if (kind == 4) { o.col = vec4f(0.10, 0.16, 0.26, 4.0); } if (kind == 5) { o.col = vec4f(0.10, 0.045, 0.03, 5.0); }
  return o;
}
@fragment fn fs(i: VOut) -> GOut {
  var c = i.col.rgb; var rough = 0.35; let kind = i32(i.col.a + 0.5); let up = step(0.7, abs(i.n.y));
  if (kind < 3) { let glass = (1.0 - up) * smoothstep(0.05, 0.15, i.q.y) * (1.0 - smoothstep(0.8, 0.9, i.q.y)); c = mix(c, vec3f(0.015), glass); c *= mix(1.0, 0.25, smoothstep(-0.6, -0.9, i.q.y)); }
  else if (kind < 5) { c = mix(c, vec3f(0.55, 0.55, 0.53), max(up, smoothstep(-0.1, 0.0, i.q.y))); c = mix(c, vec3f(0.03), (1.0 - up) * step(0.35, i.q.y) * step(i.q.y, 0.6)); }
  var o: GOut; o.albedo = vec4f(c, rough); o.normal = vec4f(normalize(i.n), ${MAT.city}.0); o.mat = vec4f(0.0, 1.0, 0.0, select(0.55, 1.0, kind >= 3)); o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;
export const WGSL = { cityStreets: WGSL_, cityBodies: BODY_WGSL, cityGlints: GLINT_WGSL };

// Ferries on their landings' own lines (NYC DOT's Staten Island Ferry; NY Waterway, NYC Ferry and the Liberty Island boats as they publish them) and a
// tow on the Hudson: [kind, from lat, lon, to lat, lon, m/s, beam, where on the way at t = 0]. The landings are read off the maps; the times CHOSEN.
const BOATS = [[3, 40.6995, -74.0145, 40.6460, -74.0700, 8, 21, 0.18], [3, 40.6460, -74.0690, 40.6995, -74.0135, 8, 21, 0.45], [4, 40.7142, -74.0315, 40.7146, -74.0192, 9, 8, 0.5], [4, 40.7160, -74.0195, 40.7345, -74.0265, 12, 8, 0.4],
  [4, 40.7605, -74.0060, 40.7690, -74.0145, 11, 8, 0.6], [4, 40.7030, -74.0045, 40.7075, -73.9925, 9, 8, 0.55], [4, 40.7005, -74.0185, 40.6915, -74.0430, 6, 9, 0.6], [5, 40.6950, -74.0290, 40.7560, -74.0130, 4, 15, 0.35]];

/** Lux on the pavement by street (IES RP-8 collectors and locals; CHOSEN within): a wide avenue, a street, a narrow one. */
const LUX = (k, major) => (major ? 16 : k.avenue ? 22 : k.width >= 17 ? 12 : 9);

// Lit ground that no street map has: Liberty Island's walk round the water, its mall and the fort's terrace, floodlit all night. The lines off the 2017 lidar, the lux CHOSEN.
const WALKS = [{ width: 8, lux: 5, line: [[40.6890, -74.0434], [40.6884, -74.0445], [40.6889, -74.0457], [40.6899, -74.0467], [40.6908, -74.0475], [40.6913, -74.0467], [40.6903, -74.0452], [40.6896, -74.0440], [40.6890, -74.0434]] },
  { width: 10, lux: 5, line: [[40.6906, -74.0470], [40.6893, -74.0449]] }, { width: 84, lux: 3, line: [[40.68925, -74.0446], [40.68921, -74.04445]] }];
/** The street light on the ground over the city's sky grid (data/world.js `city`), a byte a node, a fifth of a lux a step: a band along each line. */
export function lightGrid(city, parts) {
  const { rows, cols, x0, z0, dx, dz } = city, out = new Uint8Array(rows * cols), R = 26;
  for (const { pts, k, major } of parts) {
    if (k.tunnel || k.deck) continue;
    const v = (k.lux ?? LUX(k, major)) * 5, half = Math.max(6, k.width / 2);
    for (let i = 1; i < pts.length; i++) {
      const [ax, , az] = pts[i - 1], [bx, , bz] = pts[i], l2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const c0 = Math.max(0, Math.ceil((Math.min(ax, bx) - R - x0) / dx)), c1 = Math.min(cols - 1, Math.floor((Math.max(ax, bx) + R - x0) / dx)), r0 = Math.max(0, Math.ceil((Math.max(az, bz) + R - z0) / dz)), r1 = Math.min(rows - 1, Math.floor((Math.min(az, bz) - R - z0) / dz));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const x = x0 + c * dx, z = z0 + r * dz, t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l2)), d = Math.hypot(x - ax - t * (bx - ax), z - az - t * (bz - az));
        const w = Math.min(1, Math.max(0, (half + 12 - d) / 12)); if (w > 0) out[r * cols + c] = Math.max(out[r * cols + c], v * w);
      }
    }
  }
  return out;
}

const u8 = (v) => Math.min(255, Math.max(0, Math.round(v * 255)));
/** Records that grow: `at` bytes of them so far. */
class Records {
  constructor() { this.dv = new DataView(new ArrayBuffer(64 * STRIDE)); this.at = 0; }
  next() { if (this.at + STRIDE > this.dv.byteLength) { const b = new Uint8Array(2 * this.dv.byteLength); b.set(new Uint8Array(this.dv.buffer)); this.dv = new DataView(b.buffer); } const o = this.at; this.at += STRIDE; return o; }
}
/**
 * All the parts' points as the pass reads them, cell by cell, a cell's lamps before its cars and each of those lists in an order drawn at random (a rank, kept
 * in the record), so that any prefix is a fair sample: { cells: [{ x, z (middle), at (first record), nl, nc }], data, total, nLamps }.
 */
export function packPoints(parts, rnd = mulberry(88)) {
  const cells = new Map();
  for (const { pts, k, major } of parts) pointsOf(pts, k, major, rnd, (p, dir, span, type, col, cd, rank, phase, speed) => {
    const cx = Math.floor(p[0] / CELL), cz = Math.floor(p[2] / CELL), key = cx * 65536 + cz; let c = cells.get(key); if (!c) cells.set(key, c = { x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, lists: [new Records(), new Records()] });
    const l = c.lists[type ? 1 : 0], o = l.next(), dv = l.dv;
    for (let i = 0; i < 3; i++) { dv.setFloat32(o + 4 * i, p[i], true); dv.setInt8(o + 12 + i, Math.round(Math.max(-1, Math.min(1, dir[i])) * 127)); dv.setUint8(o + 20 + i, u8(col[i] / 2)); }
    dv.setUint8(o + 17, type); dv.setUint8(o + 18, u8(phase)); dv.setUint8(o + 19, u8(speed / 25.5)); dv.setUint8(o + 23, type ? u8(cd / 1.4) : Math.min(255, Math.round(cd))); dv.setFloat32(o + 24, span, true);
  });
  let total = 0, nLamps = 0; for (const c of cells.values()) { c.at = total; c.nl = c.lists[0].at / STRIDE; c.nc = c.lists[1].at / STRIDE; total += c.nl + c.nc; nLamps += c.nl; }
  const data = new ArrayBuffer(Math.max(1, total) * STRIDE), words = new Uint32Array(data), bytes = new Uint8Array(data), W = STRIDE / 4;
  for (const c of cells.values()) {
    let first = c.at;
    for (const l of c.lists) {
      const n = l.at / STRIDE, from = new Uint32Array(l.dv.buffer), order = new Uint32Array(n); for (let i = 0; i < n; i++) order[i] = i;
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
      for (let i = 0; i < n; i++) { const a = order[i] * W, b = (first + i) * W; for (let q = 0; q < W; q++) words[b + q] = from[a + q]; bytes[(first + i) * STRIDE + 16] = Math.floor((i + 0.5) / n * 256); }
      first += n;
    }
    c.lists = null;
  }
  return { cells: [...cells.values()], data, total, nLamps };
}

/** A line cut where it runs under a river (the Lincoln, Holland and Battery tunnels are roads like any other in TIGER): the runs of it, looked at every 25 m, that stand on land or well over the water. */
export function aboveWater(pts, wet) {
  const runs = []; let run = [];
  const end = () => { if (run.length > 1) runs.push(run); run = []; };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = i ? Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 25)) : 1;
    for (let j = 1; j <= n; j++) { const f = j / n, p = j === n ? b : a.map((v, q) => v + (b[q] - v) * f), under = wet(...p); if (under) end(); else if (j === n || !run.length || wet(...a.map((v, q) => v + (b[q] - v) * Math.min(1, (j + 1) / n)))) run.push(p); }
  }
  end(); return runs;
}

export default async function cityStreets(ctx, shared) {
  const { gpu, frame, groundAt, atmo, terrain } = ctx, { device } = gpu, M = ctx.world.manifest, city = ctx.world.city;
  if (!M.streetkind || !M.streets || !city) return null;
  const get = async (e) => { const r = await fetch(ctx.base + e.file); if (!r.ok) throw new Error(`${e.file}: HTTP ${r.status}`); return r.arrayBuffer(); };
  const [kb, sb, rb] = await Promise.all([M.streetkind, M.streets, M.roads].map(get)), { kinds, heights } = await parseStreetKinds(kb);
  // ---- the lines in W, with what each is ----
  const W1 = shared.fields.water, wet = W1?.sampleShore ? (x, y, z) => W1.sampleShore(x, z) > 25 && y < W1.sampleLevel(x, z) + 4 : null;
  const parts = [], geoid = ctx.world.terrain.geoid; let pi = 0, hi = 0;
  for (const [vec, major] of [[parseVectors(sb), false], [parseVectors(rb), true]]) for (const f of vec.features) for (const [s, n] of f.parts) {
    const k = kindOf(kinds[pi++]), pts = [];
    for (let i = 0; i < n; i++) {
      const [la, lo] = vec.latLon(s + i), [x, , z] = frame.toW(la, lo), h = heights[hi + i], g = groundAt(x, z);
      pts.push([x, k.deck && h !== 255 ? Math.max(g, h * 0.5 - 10 + geoid) : g, z]);
    }
    hi += n; for (const run of wet ? aboveWater(pts, wet) : [pts]) parts.push({ pts: run, k, major });
  }
  // ---- the points, by cell and rank ----
  const { cells, data, total, nLamps } = packPoints(parts); for (const c of cells) c.y = groundAt(c.x, c.z);
  // The boats: the same record in a buffer of their own.
  const boatData = new ArrayBuffer(BOATS.length * STRIDE), bv = new DataView(boatData), level0 = (x, z) => shared.fields.water?.sampleLevel?.(x, z) ?? geoid;
  const boats = BOATS.map(([kind, a0, o0, a1, o1, v, beam, phase], i) => {
    const a = frame.toW(a0, o0), b = frame.toW(a1, o1), L = Math.hypot(b[0] - a[0], b[2] - a[2]), d = [(b[0] - a[0]) / L, 0, (b[2] - a[2]) / L], P = [(a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2], at = i * STRIDE; P[1] = level0(P[0], P[2]);
    for (let k = 0; k < 3; k++) { bv.setFloat32(at + 4 * k, P[k], true); bv.setInt8(at + 12 + k, Math.round(d[k] * 127)); }
    bv.setUint8(at + 16, 10 * i); bv.setUint8(at + 17, kind); bv.setUint8(at + 18, u8(phase)); bv.setUint8(at + 19, u8(v / 25.5)); bv.setFloat32(at + 24, L, true);
    const wake = shared.wakes?.add({ x: P[0], z: P[2], heading: Math.atan2(d[0], -d[2]) * 180 / Math.PI, speed: v, beam, age: 400 });
    return { P, d, L, v: u8(v / 25.5) / 10, phase: u8(phase) / 255, half: [47, 13.5, 42][kind - 3], wake };
  });
  const boatVb = device.createBuffer({ label: "city boats", size: boatData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(boatVb, 0, boatData);
  const vb = device.createBuffer({ label: "city streets", size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(vb, 0, data);
  terrain.setCityLight?.(lightGrid(city, [...parts, ...WALKS.map(({ width, lux, line }) => ({ k: { width, lux }, pts: line.map(([a, o]) => frame.toW(a, o)) }))]));

  // ---- the pass ----
  const UB = new Float32Array(8), ub = device.createBuffer({ label: "city streets", size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, buffer: {} }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "3d" } }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const group = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }, { binding: 1, resource: { buffer: ub } }, { binding: 2, resource: atmo.ap.createView() }, { binding: 3, resource: atmo.lin }] });
  const module = await shader(gpu, "city streets", WGSL_), one = { srcFactor: "one", dstFactor: "one" };
  const buffers = [{ arrayStride: STRIDE, stepMode: "instance", attributes: [[0, 0, "float32x3"], [1, 12, "snorm8x4"], [2, 16, "unorm8x4"], [3, 20, "unorm8x4"], [4, 24, "float32"]].map(([shaderLocation, offset, format]) => ({ shaderLocation, offset, format })) }], layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
  const bodyModule = await shader(gpu, "city bodies", BODY_WGSL), bodies = await device.createRenderPipelineAsync({ label: "city bodies", layout, vertex: { module: bodyModule, entryPoint: "vs", buffers }, fragment: { module: bodyModule, entryPoint: "fs", targets: ctx.GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" } });
  const pipe = await device.createRenderPipelineAsync({ label: "city streets", layout,
    vertex: { module, entryPoint: "vs", buffers },
    fragment: { module, entryPoint: "fs", targets: [{ format: "rgba16float", blend: { color: one, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" } });
  const W2 = shared.fields.water, glints = W2?.sampleShore ? shoreLights(parts, W2.sampleShore, W2.sampleLevel) : new Float32Array(0), nGlints = glints.length / 8;
  const glintVb = device.createBuffer({ label: "city glints", size: Math.max(32, glints.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(glintVb, 0, glints);
  const glintModule = await shader(gpu, "city glints", GLINT_WGSL), glintPipe = await device.createRenderPipelineAsync({ label: "city glints", layout,
    vertex: { module: glintModule, entryPoint: "vs", buffers: [{ arrayStride: 32, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }, { shaderLocation: 1, offset: 16, format: "float32x4" }] }] },
    fragment: { module: glintModule, entryPoint: "fs", targets: [{ format: "rgba16float", blend: { color: one, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
    primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater-equal" } });
  const list = cells, stats = { glints: nGlints, lamps: nLamps, cars: total - nLamps, cells: list.length, bytes: data.byteLength + glints.byteLength, drawn: 0 };
  let draws = [], near = [], level = 0;
  return {
    stats,
    update(st) {
      const e = shared.env, t = Math.min(1, Math.max(0, (e.night - 0.25) / 0.3)); level = t * t * (3 - 2 * t); terrain.setCityNight?.(level, 1 + 0.26 * Math.min(1, Math.max(0, (e.sunEl + 9) / 3)));          // (in the last of the light lamps count for more in a photograph: MEASURED on Midtown from the air)
      draws = []; near = []; stats.drawn = 0;
      const pixel = 2 * (st.cam.tanY ?? Math.tan(st.cam.fov / 2)) / (shared.targets?.h ?? 1600), eye = st.eye;
      UB.set([level, 1 - 0.65 * (e.late ?? 0), 1, e.time % 3600, KEEP_AT * PIXEL0, 0.05, 0, 0]); device.queue.writeBuffer(ub, 0, UB);
      for (const b of boats) { const f = (((b.phase + UB[3] * b.v / b.L) % 1) + 1) % 1 - 0.5; b.wake?.update({ x: b.P[0] + b.d[0] * (f * b.L - b.half), z: b.P[2] + b.d[2] * (f * b.L - b.half) }); }
      for (const c of list) {
        const x = c.x - eye[0], z = c.z - eye[2], d2 = x * x + z * z, y = c.y - eye[1] - d2 / 12742000, R = 0.75 * CELL;
        if (!st.planes.every((p) => p[0] * x + p[1] * y + p[2] * z + p[3] > -R)) continue;
        if (Math.sqrt(d2) - 0.71 * CELL < CAR_FAR) near.push([c.at + c.nl, c.nc]);
        if (level <= 0) continue;
        const k = keepAt(Math.sqrt(d2) - 0.71 * CELL, pixel), a = Math.ceil(c.nl * Math.min(1, k * 1.02 + 0.01)), b = Math.ceil(c.nc * Math.min(1, k * 1.02 + 0.01)); draws.push([c.at, a, c.at + c.nl, b]); stats.drawn += a + b;
      }
    },
    drawGBuffer(pass) {
      pass.setPipeline(bodies); pass.setBindGroup(0, group); pass.setVertexBuffer(0, boatVb); pass.draw(36, boats.length);
      if (near.length) { pass.setVertexBuffer(0, vb); for (const [at, n] of near) if (n) pass.draw(36, n, 0, at); }
    },
    drawForward(pass) {
      if (level > 0 && nGlints) { pass.setPipeline(glintPipe); pass.setBindGroup(0, group); pass.setVertexBuffer(0, glintVb); pass.draw(6, nGlints); }
      if (!draws.length) return;
      pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.setVertexBuffer(0, vb);
      for (const [la, a, ca, b] of draws) { if (a) pass.draw(6, a, 0, la); if (b) pass.draw(12, b, 0, ca); }
    },
  };
}
