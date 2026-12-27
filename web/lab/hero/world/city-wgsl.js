// The city's own shader (world/city.js): walls as instanced quads, roofs, lofts and spires as a small indexed mesh, both dressed from the
// building's record (SIMSKY2: web/skyline.js, bake/city_style.py): its pattern of windows, its colours, its use, its lights.
//
// A FACADE IS A REGULAR GRID. Every line of it is a train of rectangles along the face (bays) and up it (storeys), and what a pixel shows is
// the exact integral of those trains over the pixel's own box: `cover` below has the antiderivative of a pulse train, so the share of glass
// under a pixel is right at every distance: sharp edges close by, soft grids at a kilometre, the plain mean far off, with no fading rule, no
// moire and no noise (Olano et al. 2002, "Real-Time Shading", ch. 3, analytic antialiasing of a pulse train; Heckbert 1989 for the box as the
// pixel's footprint). What differs from window to window (a blind, a pane a hair out of true, a lamp left on) is small by day.
//
// BY NIGHT the same trains carry the light: which windows are lit follows the use (offices by floors and by runs of bays, flats one by one,
// stairs in a column), and a pixel sums the exact share of each lit window under it. Where a pixel spans more than a bay, windows are taken in
// blocks of 2^k whose lit share is drawn from the distribution the single windows would give, so the light neither sparkles nor evens out.
//
// The G-buffer: MAT.city (lighting.js). RT2.b carries the light the surface gives off (square root of L / CITY_L over its albedo, cd/m2 as they
// are, not turned down with the eye's adaptation), RT2.a the share of its hemisphere's sky that the neighbours leave open.
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL, PHOTO_WGSL } from "../terrain.js";
import { MAT, CITY_L } from "../lighting.js";

/** Patterns and uses of the building record, by their numbers in the file. */
export const PATTERN = { blank: 0, punched: 1, pairs: 2, piers: 3, ribbon: 4, curtain: 5, spandrel: 6, grid: 7, balcony: 8, walkup: 9, louvre: 10 };
export const PART = { body: 0, spire: 1, deck: 2, tower: 3, loft: 4, plant: 5, tank: 6 };
/** Bytes of a wall instance, of a mesh vertex and of a building on the GPU. */
export const WALL_BYTES = 24, VERTEX_BYTES = 20, BUILDING_WORDS = 12;

const HEAD = FRAME_WGSL + GBUF_WGSL + PHOTO_WGSL(2) + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct Building { a: vec4u, b: vec2u, base: f32, top: f32, around: f32, flags: u32, nx: f32, nz: f32 }   // a, b: the file's 24 bytes; heights in W; the mean roof height about it; bit 0: Times Square
struct Cell { place: vec4f, scale: vec4f, hide: vec4u }                          // W x, z of the corner, W metres per true metre east and north | metres a unit, height offset, height step, - | the building the eye stands in
struct City { t: vec4f, share: vec4f, street: vec4f, amb: vec4f }              // night 0..1, hour, time s, debug | lit shares: office floors, flats, hotel rooms, shops | street light on walls: rgb x lux, e-fold height | lux on a wall from everything else, -, -, -
@group(1) @binding(0) var<storage, read> B: array<Building>;
@group(1) @binding(1) var<uniform> C: Cell;
@group(1) @binding(2) var<uniform> U: City;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(2) rel: vec3f,
  @location(3) n: vec3f,
  @location(4) uv: vec3f,                              // metres along the face; height in W; the wall's top there
  @location(5) @interpolate(flat) ids: vec3u,          // building, part kind | flags << 8, which face (a wall 0, its coping 1, its back 2)
  @location(6) @interpolate(flat) run: vec2f,          // the face's whole length (outline edges that turn by less than 20 degrees are one face); the part's foot
}
fn emit(world: vec3f, n: vec3f, uv: vec3f, ids: vec3u, run: vec2f) -> VOut {
  var o: VOut;
  let c = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(c, 1.0);
  o.rel = world - F.camPos.xyz; o.n = n; o.uv = uv; o.ids = ids; o.run = run;
  if (ids.x == C.hide.x || ids.x == C.hide.y) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  return o;
}
fn placeXZ(p: vec2f) -> vec2f { return vec2f(C.place.x + p.x * C.scale.x * C.place.z, C.place.y - p.y * C.scale.x * C.place.w); }
fn heightOf(u: f32) -> f32 { return C.scale.y + u * C.scale.z; }
`;

/** How far a roof lies under its parapet's top, and how thick the parapet is (m). CHOSEN: New York's building code asks for 42 inches of guard on a flat roof. */
export const PARAPET = { h: 1.05, t: 0.35 };
/** The corners of a wall's three quads as an index buffer: vsWall numbers six to a quad of which two are the same corners again, so each is worked out once. */
export const WALL_INDICES = new Uint16Array([0, 6, 12].flatMap((q) => [0, 1, 2, 0, 2, 5].map((c) => q + c)));
const VS = /* wgsl */`
// A wall: one record per outline edge. Vertices 0..5 the wall, 6..11 the coping's flat top, 12..17 the parapet's inner side.
@vertex fn vsWall(@builtin(vertex_index) vi: u32, @location(0) e: vec4i, @location(1) h: vec4u, @location(2) s: vec2u, @location(3) k: vec4u) -> VOut {
  var CX = array<f32, 6>(0.0, 1.0, 1.0, 0.0, 1.0, 0.0);
  var CY = array<f32, 6>(0.0, 0.0, 1.0, 0.0, 1.0, 1.0);
  let c = vi % 6u; let part = vi / 6u; let x = CX[c]; let y = CY[c];
  let a = placeXZ(vec2f(e.xy)); let b = placeXZ(vec2f(e.zw));
  let d = b - a; let len = max(length(d), 1e-3); let t = d / len;
  let out2 = vec2f(-t.y, t.x);                           // outlines run counter-clockwise seen from above; z points south
  let top = heightOf(mix(f32(h.y), f32(h.z), x)); let foot = heightOf(f32(h.x));
  var p = vec3f(0.0); var n = vec3f(out2.x, 0.0, out2.y); let q = mix(a, b, x);
  if (part == 0u) { p = vec3f(q.x, mix(foot, top, y), q.y); }
  else if (part == 1u) { let i = q - out2 * ${PARAPET.t} * y; p = vec3f(i.x, top, i.y); n = vec3f(0.0, 1.0, 0.0); }
  else { let i = mix(b, a, x) - out2 * ${PARAPET.t}; p = vec3f(i.x, heightOf(mix(f32(h.z), f32(h.y), x)) - ${PARAPET.h} * (1.0 - y), i.y); n = -n; }
  return emit(p, n, vec3f(f32(s.x) * 0.05 + x * len, p.y, top), vec3u(h.w, k.x | (k.y << 8u), part), vec2f(f32(s.y) * 0.05, foot));
}
@vertex fn vsMesh(@location(0) p: vec2i, @location(1) h: vec2u, @location(2) n: vec4f, @location(3) s: vec4u) -> VOut {
  let q = placeXZ(vec2f(p));
  let y = heightOf(f32(h.x));                          // s: along the face, its length, kind | flags << 8, the top
  return emit(vec3f(q.x, y, q.y), n.xyz, vec3f(f32(s.x) * 0.05, y, heightOf(f32(s.w))), vec3u(h.y, s.z, 3u), vec2f(f32(s.y) * 0.05, 0.0));
}
@vertex fn vsWallShadow(@builtin(vertex_index) vi: u32, @location(0) e: vec4i, @location(1) h: vec4u) -> @builtin(position) vec4f {
  var CX = array<f32, 6>(0.0, 1.0, 1.0, 0.0, 1.0, 0.0);
  var CY = array<f32, 6>(0.0, 0.0, 1.0, 0.0, 1.0, 1.0);
  if (h.w == C.hide.x || h.w == C.hide.y) { return vec4f(0.0, 0.0, -1.0, 1.0); }
  let q = mix(placeXZ(vec2f(e.xy)), placeXZ(vec2f(e.zw)), CX[vi]);
  let p = vec3f(q.x, mix(heightOf(f32(h.x)), heightOf(mix(f32(h.y), f32(h.z), CX[vi])), CY[vi]), q.y);
  return F.viewProj * vec4f(curve(p - F.camPos.xyz), 1.0);
}
@vertex fn vsMeshShadow(@location(0) p: vec2i, @location(1) h: vec2u) -> @builtin(position) vec4f {
  if (h.y == C.hide.x || h.y == C.hide.y) { return vec4f(0.0, 0.0, -1.0, 1.0); }
  let q = placeXZ(vec2f(p));
  return F.viewProj * vec4f(curve(vec3f(q.x, heightOf(f32(h.x)), q.y) - F.camPos.xyz), 1.0);
}
`;

const FS = /* wgsl */`
fn lin3(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
/** The record's wall colours were read off photographs, developed for contrast and colour: the matter itself is a little darker, and greyer at the same hue (chroma taken down as a power of the
 * colour over its own luminance: a mix toward grey turned red brick salmon). Limestone keeps its light and dark brick stays dark. CHOSEN against them. */
fn matter(c: vec3f) -> vec3f { let l = max(lin3(c), vec3f(0.002)); let y = luma(l); let o = y * pow(l / y, vec3f(0.62)); return o * 0.74 * clamp(pow(y / 0.28, 0.3), 0.62, 1.22); }
fn byte(w: u32, k: u32) -> f32 { return f32((w >> (k * 8u)) & 255u); }
fn h2(a: f32, b: f32) -> f32 { return hash21(vec2f(a, b)); }
/** The integral of a train of unit pulses [a, b) of period 1, from 0 to x. */
fn train(x: f32, a: f32, b: f32) -> f32 { let i = floor(x); return i * (b - a) + clamp(x - i, a, b) - a; }
/** The share of the box [x - w/2, x + w/2] (in periods) that lies in those pulses. */
fn cover(x: f32, w: f32, a: f32, b: f32) -> f32 { let q = max(w, 1e-4); return (train(x + 0.5 * q, a, b) - train(x - 0.5 * q, a, b)) / q; }
/** The share of a box about x that lies in one stretch [a, b]. */
fn within(x: f32, w: f32, a: f32, b: f32) -> f32 { let q = max(w, 1e-4); return max(0.0, min(x + 0.5 * q, b) - max(x - 0.5 * q, a)) / q; }
fn keep(w: f32, period: f32) -> f32 { return 1.0 - smoothstep(0.3, 1.0, w / period); }

struct Skin { D: vec3f, S: vec3f, rough: f32, n: vec3f, E: vec3f, ao: f32 }     // diffuse albedo, mirror reflectance at normal incidence, roughness, normal, light given off (cd/m2)
struct Look { pattern: i32, fh: f32, bay: f32, ww: f32, wh: f32, office: bool, home: bool, hotel: bool, plant: bool, wall: vec3f, glass: vec3f, gloss: f32, seed: f32, who: f32 }

/** A lit window's luminance over the usual one: most are dim, one in ten several times as bright (log-uniform, mean 1). */
fn spread(u: f32) -> f32 { return exp(mix(-3.0, 1.75, u)) * 0.835; }
/** The light of a block of N windows of which a share p is lit, over that of a block all lit, for u in 0..1: with few lit ones most blocks are dark and a few hold the light. Its mean is p. */
fn lump(u: f32, p: f32, N: f32) -> f32 { let k = clamp(3.0 / sqrt(max(N * p, 0.05)), 1.5, 9.0); return p * (k + 1.0) * pow(u, k); }
/** A lit office's window as seen from outside, cd/m2, averaged over the pane: ceiling lamps above, desks below. CHOSEN within what is measured (100 to 400 at the lamps, the pane's mean lower). */
const OFFICE = 27.0; const HOME = 21.0;
/** How bright a block of windows is, cd/m2 times colour, averaged over the block's glass: storey j, bay i, blocks of gx by gy windows. */
fn roomLight(k: Look, i: f32, j: f32, gx: f32, gy: f32, face: f32, bays: f32, tall: f32) -> vec3f {
  let s1 = k.seed * 91.7 + face * 3.1;
  let N = gx * gy;
  if (k.plant) { return vec3f(0.95, 1.0, 0.9) * 30.0 * step(h2(i + s1, j * 7.3 + 1.0), 0.01); }
  if (k.office) {
    // Offices: whole floors, or a run of bays on one, stay lit; the rest of the building is dark. Buildings differ: most are nearly empty by nine, a few work on.
    let own = h2(k.who * 57.3, 4.7); let pf = min(U.share.x * (0.40 + 1.8 * own * own), 0.95);
    let tint = h2(k.who * 13.9, 2.2);
    // Warm white, neutral, the green of old tubes, the blue of new ones: as a daylight balance shows them.
    var c = select(select(select(vec3f(0.94, 1.0, 0.68), vec3f(0.72, 0.92, 1.0), tint > 0.93), vec3f(1.0, 0.66, 0.30), tint < 0.38), vec3f(1.0, 0.78, 0.42), tint >= 0.34 && tint < 0.82);
    if (N < 1.5) {
      let on = step(h2(k.seed * 311.0 + 0.5, j * 1.37), pf);
      let zone = floor((i + floor(h2(k.seed, j) * 9.0)) / (4.0 + floor(h2(k.seed * 7.0, 9.0) * 10.0)));
      let lit = step(h2(zone * 3.7 + s1, j * 5.1 + 2.0), mix(0.045, 0.80, on)) * step(h2(i * 1.9 + s1, j * 2.3 + 4.0), 0.92);
      c = mix(c, select(vec3f(1.0, 0.86, 0.58), vec3f(0.92, 1.0, 0.76), h2(zone * 5.3, j * 2.9) < 0.3), step(h2(zone + j * 9.1, k.seed * 21.0), 0.12) * 0.8);
      // A working floor is evenly lit; a lone room is any brightness.
      let own = h2(i + 3.0, j + s1);   // each bay its own: a screen drawn, a lamp off, a partition near the glass
      return c * lit * OFFICE * mix(spread(h2(zone + s1 * 2.0, j * 1.7)), 0.45 + 1.1 * h2(j * 3.3, s1), on * 0.75) * (0.5 + 1.5 * own * own);
    }
    let p = pf * 0.72 + (1.0 - pf) * 0.04;
    // A block of storeys: some of them lit. The spread is that of whole floors first, then of runs of bays.
    let v = h2(k.seed * 311.0 + gx, j * 1.37 + gy); let u = h2(i * 0.37 + s1, j * 1.31 + gy);
    return c * OFFICE * lump(v, p, gy) * lump(u, 1.0, N * 0.2 + 0.6);
  }
  // Flats and hotel rooms: one by one, warm; the stair in a column of its own. Glass towers of flats stand half empty.
  let share = select(U.share.y, U.share.z, k.hotel) * mix(0.35, 1.65, h2(k.seed * 77.0, 1.0)) * select(1.0, 1.6, tall > 90.0);
  if (N < 1.5) {
    let stair = floor(h2(k.seed * 3.0, face) * max(bays, 1.0) * 2.4);
    if (abs(i - stair) < 0.5 && bays > 3.0 && h2(k.who * 23.0, 8.3) < 0.35) { return vec3f(0.95, 1.0, 0.82) * 7.0 * step(h2(j, s1), 0.9); }
    let r = h2(i * 1.7 + s1, j * 3.3 + 0.7); let q = h2(i + s1 * 5.0, j * 1.1);
    if (r > share) { return vec3f(0.0); }
    var c = mix(vec3f(1.0, 0.66, 0.34), vec3f(1.0, 0.90, 0.68), q);
    if (q > 0.93) { c = vec3f(0.62, 0.78, 1.0); }
    return c * HOME * spread(fract(q * 17.0));
  }
  return vec3f(1.0, 0.79, 0.52) * HOME * lump(h2(i * 1.7 + s1 + gx, j * 3.3 + gy), share, N);
}
/** The light of the windows under a pixel at bay x (in bays), storey y (in storeys): the trains' windows [xa, xb] by [ya, yb]. */
fn litWindows(k: Look, x: f32, y: f32, w: vec2f, xa: f32, xb: f32, ya0: f32, yb0: f32, face: f32, bays: f32, floors: f32, tall: f32) -> vec3f {
  // Behind a wall of glass only the storey's upper part is a bright ceiling: the rest is desks, a sill, the slab's edge.
  let glassy = k.office && k.gloss > 0.4; let ya = select(ya0, mix(ya0, yb0, 0.18), glassy); let yb = select(yb0, mix(ya0, yb0, 0.90), glassy);
  let gx = exp2(max(0.0, ceil(log2(max(w.x, 1e-3)) - 0.15))); let gy = exp2(max(0.0, ceil(log2(max(w.y, 1e-3)) - 0.15)));
  let bx = floor((x - 0.5 * w.x) / gx); let by = floor((y - 0.5 * w.y) / gy);
  var sum = vec3f(0.0);
  for (var dj = 0; dj < 2; dj++) { for (var di = 0; di < 2; di++) {
    let i = bx + f32(di); let j = by + f32(dj);
    // Under one block of windows: exact for single ones, the block's glass share for more.
    var cx = 0.0; var cy = 0.0;
    if (gx < 1.5) { cx = within(x, w.x, i + xa, i + xb); } else { cx = within(x, w.x, i * gx, (i + 1.0) * gx) * (xb - xa); }
    if (gy < 1.5) { cy = within(y, w.y, j + ya, j + yb); } else { cy = within(y, w.y, j * gy, (j + 1.0) * gy) * (yb - ya); }
    if (cx * cy <= 0.0 || i * gx >= bays || i < 0.0 || j < 0.0 || j * gy >= floors) { continue; }
    sum += cx * cy * roomLight(k, i, j, gx, gy, face, bays, tall);
  } }
  return sum;
}

/** One face of a building at s metres along it, y in W; ws, hs: the pixel's box on it (m). */
fn facade(b: Building, k: Look, s: f32, y: f32, topY: f32, run: f32, foot: f32, ws: f32, hs: f32, N: vec3f, T: vec3f, V: vec3f, face: f32, flags: u32) -> Skin {
  var o: Skin; o.D = k.wall; o.S = vec3f(0.04); o.rough = 0.85; o.n = N; o.E = vec3f(0.0); o.ao = 1.0;
  let H = max(b.top - b.base, 3.0); let h = y - b.base; let down = topY - y;
  let masonry = k.pattern <= 3 || k.pattern >= 8;
  let px = max(ws, hs);
  // The stone or brick itself: courses and rain streaks, never more than a few parts in a hundred, gone where a pixel would alias them.
  let streak = vnoise(vec2f(s * 0.9 + k.seed * 60.0, h * 0.045)) - 0.5; let blot = fbm(vec2f(s, h) * 0.06 + k.seed * 31.0) - 0.47;
  o.D *= 1.0 + 0.10 * streak * keep(ws, 1.6) + 0.13 * blot;
  if (k.gloss > 0.3) { o.S = vec3f(mix(0.04, 0.3, k.gloss)) * (0.4 + 0.6 * normalize(k.wall + 0.05) * 1.7); o.D *= 1.0 - 0.55 * k.gloss; o.rough = mix(0.7, 0.32, k.gloss); }
  // Storeys: the ground floor a third taller, the rest shared out so that they end under the parapet.
  let tall = H > 24.0; let G = min(k.fh * select(1.12, 1.4, tall), H * 0.8);
  let floors = max(1.0, round((H - G - 1.2) / k.fh)); let fh = max((H - G - 1.2) / floors, 1.5);
  let bare = (flags & 32u) != 0u || k.pattern == 0 || run < 1.6 || H < 4.5;
  // The top of the wall: a coping's light edge; on old masonry a cornice (light, then its own shade under it) at each setback's lip.
  let cornice = masonry && k.pattern != 8 && h2(k.seed * 5.0, 8.0) < 0.62 && H > 9.0;
  let cd = select(0.35, 0.95, cornice);
  let lip = within(down, hs, 0.0, cd); let under = select(0.0, within(down, hs, cd, cd + 0.75), cornice);
  let stone = mix(o.D, vec3f(0.46, 0.43, 0.37), 0.45);
  if (bare) {
    if (k.pattern == 10) { let c = 0.45; o.D *= 0.8 - 0.35 * mix(0.5, step(0.5, fract(h / c)), keep(hs, c)); }
    else if (k.pattern == 0 && run > 6.0) { let c = 4.2; let e = cover(s / c, ws / c, 0.0, 0.02) + cover(h / 3.6, hs / 3.6, 0.0, 0.02); o.D *= 1.0 - 0.35 * e; }
    o.D = mix(o.D, stone, lip * 0.8); o.D *= 1.0 - 0.4 * under;
    return o;
  }
  let margin = select(0.35, min(0.9, run * 0.1), masonry); let bays = max(1.0, round((run - 2.0 * margin) / k.bay)); let bw = (run - 2.0 * margin) / bays;
  let x = (s - margin) / bw; let wx = ws / bw; let inRun = within(s, ws, margin, run - margin);
  let yf = (h - G) / fh; let wy = hs / fh; let j = floor(yf); let i = floor(x);
  let single = keep(ws, bw) * keep(hs, fh);                            // how far one window can be told from the next
  let r1 = h2(i * 2.3 + face * 17.0 + k.seed * 400.0, j * 4.7 + k.seed * 90.0); let r2 = fract(r1 * 37.0); let r3 = fract(r1 * 911.0);
  // Mechanical floors: louvres instead of windows, at the top and, in the tall ones, half way up.
  var mech = 0.0;
  if (k.office && H > 75.0) {
    mech = within(yf, wy, floors - 2.0, floors + 2.0);
    if (H > 150.0) { let m = floor(floors * mix(0.42, 0.58, h2(k.seed * 9.0, 1.0))); mech += within(yf, wy, m, m + 2.0); }
    mech *= select(0.0, 1.0, k.pattern != 1 && k.pattern != 8 && k.pattern != 9 && k.pattern != 2);
  }
  let above = within(h, hs, G, 1e5) * within(down, hs, cd * 0.7, 1e5);         // the storeys with windows
  // ---- the pattern: windows [xa, xb] of the bay by [ya, yb] of the storey
  var xa = 0.5 - 0.5 * k.ww; var xb = 0.5 + 0.5 * k.ww; let sill = select(0.26, 0.2, k.office); var ya = min(sill, 0.95 - k.wh); var yb = ya + k.wh;
  var gx = 0.0; var gy = 0.0; var spandrel = vec3f(0.0); var spanCov = 0.0; var lines = 0.0; var lineCol = o.D * 0.6; var shadeCov = 0.0; var glassF = k.glass; var paneW = 1.0;
  var two = false;
  let recess = select(0.24, 0.1, k.gloss > 0.3);
  if (k.pattern == 2) {
    two = true; let hw = k.ww * 0.5; xa = 0.47 - hw; xb = 0.47;
    gx = cover(x, wx, 0.47 - hw, 0.47) + cover(x, wx, 0.53, 0.53 + hw); gy = cover(yf, wy, ya, yb); paneW = 2.0;
  } else if (k.pattern == 3) {
    // Piers run unbroken from the base to the crown; between them windows and dark spandrels alternate.
    gx = cover(x, wx, xa, xb); gy = cover(yf, wy, ya, yb); spanCov = gx * (1.0 - gy); spandrel = mix(o.D * 0.5, vec3f(0.07, 0.07, 0.066), 0.5 + 0.3 * h2(k.seed, 3.0));
    lines = cover(x, wx, 0.485, 0.515) * gy; lineCol = o.D * 0.5;
  } else if (k.pattern == 4) {
    xa = 0.0; xb = 1.0; ya = 0.34; yb = 0.34 + k.wh; gx = 1.0; gy = cover(yf, wy, ya, yb); lines = cover(x, wx, 0.0, 0.05) * gy; lineCol = mix(o.D, vec3f(0.12), 0.5);
  } else if (k.pattern == 5) {
    // A curtain wall is glass from slab to slab: the vision pane, and before the slab a pane with something behind it.
    xa = 0.0; xb = 1.0; ya = 1.0 - k.wh; yb = 1.0; gx = 1.0; gy = cover(yf, wy, ya, yb); spanCov = 1.0 - gy; spandrel = vec3f(-1.0);
    lines = 1.0 - (1.0 - cover(x, wx, 0.0, 0.05 / max(bw, 0.05))) * (1.0 - 0.8 * cover(yf, wy, 0.0, 0.11 / fh)); lineCol = mix(k.wall, vec3f(0.3), 0.3);
  } else if (k.pattern == 6) {
    xa = 0.0; xb = 1.0; ya = 1.0 - k.wh; yb = 1.0; gx = 1.0; gy = cover(yf, wy, ya, yb); spanCov = 1.0 - gy; spandrel = o.D;
    lines = cover(x, wx, 0.0, 0.10 / max(bw, 0.1)); lineCol = o.D * 0.85;
  } else if (k.pattern == 7) {
    xa = 0.5 * (1.0 - k.ww); xb = 1.0 - xa; ya = 0.12; yb = min(0.12 + k.wh, 0.95); gx = cover(x, wx, xa, xb); gy = cover(yf, wy, ya, yb);
  } else {
    gx = cover(x, wx, xa, xb); gy = cover(yf, wy, ya, yb);
  }
  gx *= inRun; let ground = within(h, hs, 0.0, G);
  var glass = gx * gy * above; spanCov *= inRun * above; lines *= above * inRun;
  // In a deep opening the sky-lit upper part of the glass lies in shade; the sill catches light.
  let depth = select(select(0.10, 0.2, masonry), 0.42, k.pattern == 7) / max(k.wh * fh, 0.5);
  shadeCov = gx * cover(yf, wy, max(ya, yb - depth * k.wh), yb) * above;
  let sillCov = select(0.0, gx * cover(yf, wy, max(ya - 0.035, 0.0), ya), masonry) * above;
  if (mech > 0.0) { spanCov = mix(spanCov, 0.0, mech); lines *= 1.0 - mech * 0.5; glass *= 1.0 - mech; }

  // ---- what the opaque part shows
  var D = o.D;
  // The base of a big masonry block is stone, whatever is above it; two to four storeys.
  let baseTop = G + fh * floor(1.0 + 2.6 * h2(k.seed * 29.0, 2.0)); let hasBase = masonry && H > 26.0 && h2(k.seed * 41.0, 6.0) < 0.7;
  if (hasBase) { let q = within(h, hs, -10.0, baseTop); let line = within(h, hs, baseTop - 0.45, baseTop); D = mix(D, mix(D, vec3f(0.40, 0.37, 0.32), 0.55), q); D = mix(D, stone * 1.1, line); }
  // A string course at every fourth to sixth floor of an old tower.
  if (masonry && H > 45.0 && k.pattern != 8) { let p = floor(4.0 + 3.0 * h2(k.seed * 19.0, 5.0)); D = mix(D, stone, 0.5 * cover((yf + 0.08) / p, wy / p, 0.0, 0.09 / p)); }
  D = mix(D, stone, sillCov * 0.6);
  D = mix(D, stone * 1.05, lip * 0.75); D *= 1.0 - 0.45 * under;
  D *= 1.0 - 0.5 * mech * mix(0.9, 0.55 + 0.7 * step(0.5, fract(h / 0.5)), keep(hs, 0.5));
  var Ss = o.S; var rough = o.rough;
  // ---- the glass
  let blind = step(r2, select(0.44, 0.24, k.office)) * (0.25 + 0.75 * r3);                        // how far down
  let blindMean = select(0.275, 0.15, k.office);
  let yin = sat((fract(yf) - ya) / max(yb - ya, 0.05));
  let drawn = mix(blindMean, step(1.0 - blind, yin), single * keep(hs, fh * 0.5));
  let inside = mix(vec3f(0.022, 0.024, 0.026), vec3f(0.36, 0.35, 0.32) * 0.62, drawn * select(0.42, 0.28, k.gloss > 0.3));
  var Gd = inside * (1.0 - min(luma(glassF) * 2.0, 0.6)); let gy0 = max(luma(glassF), 1e-3); var Gs = max(gy0 * pow(max(glassF, vec3f(1e-4)) / gy0, vec3f(0.6)), vec3f(0.045));
  Gs *= 1.0 + 0.30 * (r3 - 0.5) * single;
  // ---- together: diffuse and mirror parts add up by area
  let wallCov = max(0.0, 1.0 - glass - spanCov);
  var outD = D * wallCov; var outS = Ss * wallCov;
  if (spandrel.x < 0.0) { outS += Gs * 0.82 * spanCov; outD += mix(k.wall, vec3f(luma(k.wall)), 0.3) * 0.28 * spanCov; } else { outD += spandrel * spanCov; outS += Ss * spanCov; }
  outD += Gd * glass; outS += Gs * glass;
  let lc = lines * select(1.0, 0.85, k.pattern == 5); outD = mix(outD, lineCol, lc * (1.0 - wallCov)); outS = mix(outS, vec3f(0.05), lc * (1.0 - wallCov));
  outD *= 1.0 - 0.55 * shadeCov * select(1.0, 0.5, k.gloss > 0.3); outS *= 1.0 - 0.5 * shadeCov;
  let mirror = glass + select(0.0, spanCov, spandrel.x < 0.0);
  if (k.pattern == 7) { outD *= 1.0 - 0.25 * glass; }
  if (k.pattern == 8) {
    // Balconies: in some of the bays a slab edge and a rail stand before a deep shade.
    let every = 2.0 + floor(2.0 * h2(k.seed * 3.0, 2.0)); let bx = cover((x + 0.0) / every, wx / every, 0.0, 1.0 / every) * inRun * above;
    let slab = cover(yf, wy, 0.0, 0.085); let rail = cover(yf, wy, 0.085, 0.42); let shade = cover(yf, wy, 0.80, 1.0);
    outD = mix(outD, vec3f(0.40, 0.39, 0.36), bx * slab); outD = mix(outD, mix(outD, vec3f(0.19, 0.2, 0.2), 0.55), bx * rail); outD *= 1.0 - 0.6 * bx * shade - 0.16 * bx;
    outS *= 1.0 - 0.6 * bx * (slab + shade);
  }
  if (k.pattern == 9 && face < 1.5) {
    // A fire escape: an iron landing at each floor and the ladder between, over one or two bays.
    let c0 = floor(bays * 0.5 - 0.6); let on = within(x, wx, c0 + 0.1, c0 + 1.6) * above;
    let landing = cover(yf, wy, 0.05, 0.30); let dx = (x - c0 - 0.1) / 1.5; let dy = fract(yf); let dl = abs(dy - 0.3 - 0.7 * dx) * fh;
    let ladder = (1.0 - smoothstep(0.2, 0.2 + hs + ws * 0.7, dl)) * min(1.0, 0.45 / max(hs, 0.45));
    outD = mix(outD, vec3f(0.045, 0.045, 0.05), on * (0.42 * landing + 0.5 * ladder * (1.0 - landing)));
  }
  // ---- the ground floor: shop windows and doors between piers, a band of signs or stone over them
  if (ground > 0.0) {
    let sb = max(bw * 2.0, 4.5); let shop = cover(s / sb, ws / sb, 0.08, 0.92); let hg = h; let win = within(hg, hs, 0.5, G - 1.1); let band = within(hg, hs, G - 1.05, G - 0.25);
    let id = floor(s / sb); let tone = vec3f(h2(id, k.seed * 7.0), h2(id, k.seed * 11.0), h2(id, k.seed * 13.0));
    let sign = mix(vec3f(0.12), tone * tone * 0.7, 0.75) * step(h2(id * 3.0, k.seed), 0.6);
    var gd = mix(D, vec3f(0.035), shop * win); gd = mix(gd, mix(D, sign, keep(ws, sb)), shop * band * 0.8);
    outD = mix(outD, gd, ground); outS = mix(outS, mix(Ss, vec3f(0.07), shop * win), ground);
    if (U.t.x > 0.0) {
      let open = step(h2(id * 5.0, k.seed * 3.0), U.share.w); let tint = mix(vec3f(1.0, 0.75, 0.48), vec3f(0.95, 0.98, 0.95), h2(id, k.seed * 17.0));
      let m = mix(U.share.w, open, keep(ws, sb)) * (select(0.25, 1.0, k.office || H < 30.0)) * select(0.12, 1.0, k.office || h2(k.seed * 41.0, 6.1) < 0.4);      // two houses in five have a shop: CHOSEN
      let quiet = 1.0 - smoothstep(5.0, 14.0, b.around - b.base);          // (halls by themselves, on an island or a pier, have closed for the night: a few warm lamps and no signs)
      o.E += (mix(tint, vec3f(1.0, 0.72, 0.42), quiet) * mix(90.0, 14.0, quiet) * shop * win + mix(sign + 0.02, vec3f(0.02, 0.015, 0.01), quiet) * 260.0 * shop * band) * m * ground;
    }
  }
  // Times Square: the lower walls are screens and signs, day and night.
  if ((b.flags & 1u) != 0u && h > 5.0 && h < 48.0 && run > 9.0) {
    let pw = 9.0 + 6.0 * h2(k.seed, 71.0); let ph = 8.0 + 5.0 * h2(k.seed, 72.0); let id = vec2f(floor(s / pw), floor(h / ph)); let q = h2(id.x * 3.1 + face * 7.0 + k.seed * 100.0, id.y * 5.3);
    let c = vec3f(h2(q * 91.0, 1.0), h2(q * 91.0, 2.0), h2(q * 91.0, 3.0)); let hue = mix(vec3f(1.0), c / max(c.x, max(c.y, c.z)), 0.75);
    let on = step(q, 0.55) * cover(s / pw, ws / pw, 0.04, 0.96) * cover(h / ph, hs / ph, 0.05, 0.95);
    let art = 0.35 + 0.9 * vnoise(vec2f(s, h) * 0.7 + q * 90.0);
    outD = mix(outD, hue * 0.4 * art, on * 0.9); outS *= 1.0 - on; if (U.t.x > 0.0) { o.E += hue * hue * art * 2600.0 * on; }
  }
  // Panes stand a little out of true, so what they mirror breaks from one to the next; only where a pane is wider than a pixel.
  let tilt = single * mirror * select(0.012, 0.02, masonry);
  o.n = normalize(N + (T * (r1 - 0.5) + vec3f(0.0, 1.0, 0.0) * (r2 - 0.5)) * 2.0 * tilt);
  let spec = luma(outS) + 1e-4; o.rough = mix(rough, 0.07, sat(luma(Gs) * mirror / spec) * sat(mirror * 3.0));
  o.D = outD; o.S = outS;
  // ---- by night
  if (U.t.x > 0.0) {
    var L = litWindows(k, x, yf, vec2f(wx, wy), xa, xb, ya, yb, face, bays, floors, H);
    if (two) { L += litWindows(k, x, yf, vec2f(wx, wy), 0.53, 0.53 + k.ww * 0.5, ya, yb, face, bays, floors, H); }
    o.E += L * sat(U.t.x * 1.5) * above * inRun * (1.0 - mech) * mix(1.0, 0.55, drawn * 0.6) * (1.0 - 0.6 * lc)
      * mix(1.0, select(0.72 + 0.5 * yin, 0.42 + 1.16 * smoothstep(0.1, 0.95, yin), k.office), keep(hs, fh * 0.6));   // looking into a room: its ceiling's lamps above, furniture below
  }
  return o;
}

fn roofSkin(b: Building, k: Look, xz: vec2f, px: f32, N: vec3f) -> Skin {
  var o: Skin; let roof = lin3(vec3f(byte(b.a.w, 0u), byte(b.a.w, 1u), byte(b.a.w, 2u)) / 255.0);
  // In the street grid's own directions: the sheets' seams, patches of another age, silt round the drains, the plant's small boxes and their shade.
  let g = vec2f(dot(xz, vec2f(b.nx, b.nz)), dot(xz, vec2f(-b.nz, b.nx))); let sd = k.seed * 200.0;
  let patchy = h2(floor(g.x / 7.0 + sd), floor(g.y / 5.0 + sd)); let blot = fbm(g * 0.16 + sd);
  var a = roof * (0.86 + 0.34 * blot);
  a = mix(a, a * select(0.55, 1.5, patchy > 0.86), select(0.0, keep(px, 6.0), patchy > 0.70));
  a *= 1.0 - 0.18 * cover(g.x / 3.05, px / 3.05, 0.0, 0.04);
  let c = g / 4.3 + sd; let q = floor(c); let r = h2(q.x, q.y); let f = (fract(c) - 0.5) * 4.3; let size = vec2f(0.5 + 1.1 * fract(r * 7.0), 0.4 + 0.9 * fract(r * 13.0));
  let small = keep(px, 2.6) * step(r, 0.24);
  let box = small * sat((size.x - abs(f.x)) / max(px, 0.05) + 0.5) * sat((size.y - abs(f.y)) / max(px, 0.05) + 0.5);
  let fs = f - vec2f(0.5, 0.35); let shade = small * sat((size.x - abs(fs.x)) / max(px, 0.05) + 0.5) * sat((size.y - abs(fs.y)) / max(px, 0.05) + 0.5);
  a *= 1.0 - 0.5 * shade * (1.0 - box); a = mix(a, mix(vec3f(0.36, 0.36, 0.35), vec3f(0.13), step(0.6, fract(r * 31.0))), box * 0.85);
  o.D = a; o.S = vec3f(0.04); o.rough = 0.88; o.n = N; o.E = vec3f(0.0); o.ao = 1.0;
  return o;
}

@fragment fn fs(i: VOut) -> GOut {
  let b = B[i.ids.x]; let kind = i.ids.y & 255u; let flags = i.ids.y >> 8u; let face = i.ids.z;
  // Derivatives before any branch: the pixel's box on the face.
  // (0.8 of it: the temporal filter's own footprint widens every line again, and a grid of two pixels a bay would drown in it.)
  let ds = 0.8 * (abs(dpdx(i.uv.x)) + abs(dpdy(i.uv.x))); let dy = 0.8 * (abs(dpdx(i.uv.y)) + abs(dpdy(i.uv.y)));
  let gx = dpdx(i.rel.xz); let gy = dpdy(i.rel.xz);
  let dist = length(i.rel); let V = -i.rel / dist; let N = normalize(i.n);
  let px = dist * 2.0 * F.proj.y / F.res.y; let xz = F.camPos.xz + i.rel.xz; let y = F.camPos.y + i.rel.y;
  let T = select(vec3f(1.0, 0.0, 0.0), normalize(vec3f(N.z, 0.0, -N.x)), abs(N.y) < 0.95);
  var k: Look; k.pattern = i32(b.a.x & 255u); k.fh = max(byte(b.a.x, 1u) * 0.05, 2.2); k.bay = max(byte(b.a.x, 2u) * 0.05, 0.8); k.ww = clamp(byte(b.a.x, 3u) / 255.0, 0.1, 1.0); k.wh = clamp(byte(b.a.y, 0u) / 255.0, 0.1, 0.95);
  let what = (b.a.y >> 8u) & 255u; k.office = what == 1u || what == 4u; k.hotel = what == 2u; k.home = what == 0u; k.plant = what == 3u || what == 5u;
  k.wall = matter(vec3f(byte(b.a.y, 2u), byte(b.a.y, 3u), byte(b.a.z, 0u)) / 255.0); k.glass = lin3(vec3f(byte(b.a.z, 1u), byte(b.a.z, 2u), byte(b.a.z, 3u)) / 255.0);
  k.gloss = byte(b.a.w, 3u) / 255.0; k.who = byte(b.b.y, 3u) / 255.0; k.seed = k.who + 0.0037 * fract(b.base * 7.31 + b.top * 3.17);
  var crown = lin3(vec3f(byte(b.b.x, 0u), byte(b.b.x, 1u), byte(b.b.x, 2u)) / 255.0); let crownLit = byte(b.b.x, 3u) / 255.0; let crownCol = lin3(vec3f(byte(b.b.y, 0u), byte(b.b.y, 1u), byte(b.b.y, 2u)) / 255.0);
  // A crown nobody has described (bake/city_style.py's own 120, 160, 140): copper on a few, slate, tile or the wall's stone on the others. CHOSEN.
  if ((b.b.x & 0xffffffu) == 0x8ca078u) {
    let q = fract(k.seed * 47.3);
    if (kind == 1u) { crown = vec3f(0.33); } else if (q > 0.22) { crown = select(select(k.wall * 0.8, vec3f(0.15, 0.075, 0.05), q < 0.62), vec3f(0.085, 0.09, 0.1), q < 0.46); }
  }
  // What the neighbours leave of the sky: a street 22 m wide between roofs at the mean height round here (CHOSEN).
  let t = max(b.around - y, 0.0) / 22.0; let open = 1.0 - 0.92 * t / sqrt(1.0 + t * t);
  var o: Skin; let wall = k.wall;
  let steep = abs(N.y) < 0.6; let faceId = floor(fract(atan2(N.x, -N.z) / 6.2831853 + 0.0625) * 8.0);
  if (kind == 1u) {                                                    // a mast: painted steel lattice
    o.D = mix(vec3f(0.32, 0.33, 0.34), crown, 0.35); o.S = vec3f(0.08); o.rough = 0.5; o.n = N; o.ao = 1.0;
  } else if (kind == 2u || kind == 3u) {
    o.D = wall * (0.85 + 0.3 * fbm(xz * 0.3 + y * 0.2)); o.S = vec3f(0.04); o.rough = 0.9; o.n = N; o.ao = 1.0;
  } else if (kind == 6u) {                                             // a wooden tank: staves and hoops, a dark cone
    o.D = select(vec3f(0.12, 0.085, 0.06), vec3f(0.17, 0.115, 0.075) * (0.8 + 0.35 * h2(floor(i.uv.x / 0.15), k.seed) * keep(px, 0.15)), steep); o.S = vec3f(0.03); o.rough = 0.95; o.n = N; o.ao = 1.0;
  } else if (kind == 5u && steep) {                                    // bulkheads in the wall's brick, or galvanised plant with louvres
    let metal = h2(floor(i.run.x * 3.0), k.seed * 9.0) < 0.45; o.D = select(wall * 0.95, vec3f(0.34, 0.35, 0.35), metal); o.S = select(vec3f(0.04), vec3f(0.12), metal); o.rough = select(0.9, 0.5, metal); o.n = N; o.ao = 1.0;
    let lou = within(y, dy, i.run.y + 0.6, i.uv.z - 0.7) * within(i.uv.x, ds, 0.4, i.run.x - 0.4); if (metal) { o.D *= 1.0 - 0.55 * lou * mix(0.5, step(0.5, fract(y / 0.3)), keep(dy, 0.3)); }
    else { o.D *= 0.92 + 0.16 * vnoise(vec2f(i.uv.x, y) * 0.7 + k.seed * 50.0); }
  } else if (kind == 4u && (flags & 104u) == 104u) {                    // a pane by itself in a crown, a lamp behind it (the Chrysler Building's three-cornered windows, the loggia under the Statue of Liberty)
    o.D = vec3f(0.03); o.S = vec3f(0.05); o.rough = 0.3; o.n = N; o.ao = 1.0; o.E += crownCol * vec3f(1.0, 0.97, 0.9) * 420.0 * smoothstep(0.0, 0.16, crownLit) * U.t.x;
  } else if (kind == 4u && (flags & 32u) != 0u) {                      // a crown: lead, copper or gilding over ribs
    let rib = cover(i.uv.x / 1.4, ds / 1.4, 0.0, 0.12); o.D = crown * (0.9 + 0.2 * vnoise(vec2f(i.uv.x * 0.8, y * 0.25) + k.seed * 40.0)) * (1.0 - 0.3 * rib); o.S = vec3f(0.05); o.rough = 0.62; o.n = N; o.ao = 1.0;
    if (crown.r > crown.b * 2.0) { let g = mix(vec3f(luma(crown)), crown, 0.7); o.S = g * 0.6; o.D = g * 0.32; o.rough = 0.5; }
  } else if (steep && (face == 0u || kind == 4u)) {
    o = facade(b, k, i.uv.x, y, i.uv.z, i.run.x, i.run.y, ds, dy, N, T, V, faceId, flags);
  } else if (face == 1u) { o.D = mix(wall, vec3f(0.42, 0.41, 0.38), 0.6); o.S = vec3f(0.04); o.rough = 0.8; o.n = N; o.ao = 1.0; }
  else if (face == 2u) { o.D = wall * 0.8; o.S = vec3f(0.04); o.rough = 0.9; o.n = N; o.ao = 0.8; }
  else { o = roofSkin(b, k, xz, max(px / max(abs(dot(N, V)), 0.2), px), N); }
  // What lies on the roof, from above: the photograph, where there is one and the building stood then.
  if (face == 3u && (flags & 80u) == 80u && N.y < 0.97) { let g = lin3(vec3f(byte(b.a.w, 0u), byte(b.a.w, 1u), byte(b.a.w, 2u)) / 255.0); o.D = g * 0.4; o.S = vec3f(0.12); o.rough = 0.3; o.n = N; }      // a hand-made tower's slanted top is glass like its sides
  else if (N.y > 0.6 && face == 3u && (kind == 0u || kind == 5u || (kind == 4u && (flags & 32u) == 0u))) { let p = roofPhoto(xz, gx, gy); o.D = mix(o.D, p.rgb, p.a); }

  if (U.t.x > 0.0) {
    let h = y - b.base;
    // The street's lamps on the lower walls; the city's own light on everything.
    // (A dense quarter's windows and signs together light every wall in it: a seventh of the wall at 80 cd/m2 behind glass is a few lux on the wall across the street.)
    var lamp = U.street.rgb * exp(-max(h, 0.0) / U.street.w) * select(0.25, 1.0, steep) + vec3f(1.12, 0.98, 0.72) * U.amb.y * sat((b.around - b.base - 8.0) / 40.0) * (1.0 - 0.6 * sat((y - b.around) / 200.0)) * select(0.9, 1.0, steep);
    lamp *= mix(1.0, 0.4, smoothstep(2500.0, 8000.0, dist));          // (kilometres off the street's light is hidden behind the houses before it: lamps and windows stand on black)
    if ((b.flags & 1u) != 0u) { lamp += vec3f(1.0, 0.97, 1.05) * 160.0 * exp(-max(h, 0.0) / 45.0); }   // the screens of Times Square light the walls across from them
    // (more lamps on one side than on the other, so folds and facets show: CHOSEN.)
    // Floodlights on a crown: from its foot up, so brightest low on it, and only the top of the tower.
    if (crownLit > 0.0) {
      let H = b.top - b.base; let zone = max(H * select(select(0.10, 0.25, k.pattern <= 3 && H > 150.0), 0.37, k.pattern <= 3 && H > 400.0), 9.0);   // the old towers are lit from their highest setbacks up
      let up = y - (b.top - zone); 
      if ((kind == 4u && (flags & 32u) != 0u) || kind == 1u) { lamp += crownCol * crownLit * 75.0 * (1.0 + 0.45 * dot(N.xz, vec2f(0.8, 0.6)) - 0.2 * N.y) * (0.55 + 0.45 * exp(-max(y - b.top, 0.0) / 30.0)); }
      else if (steep && up > 0.0) { lamp += crownCol * crownLit * 260.0 * (0.35 + 0.65 * exp(-fract(up / zone * select(1.0, 3.0, zone > 40.0)) * 1.6)); }
    }
    o.E += (o.D + 0.02) / PI * lamp * U.t.x;
  }
  // Diffuse and mirror parts as the G-buffer's (albedo, metalness): D = a (1 - m), S = 0.04 (1 - m) + a m, so a = D + S - 0.04 (1 - m).
  let Dl = luma(o.D); let Sl = max(luma(o.S), 0.04);
  let q = Dl + Sl - 0.08; let disc = sqrt(max(q * q + 0.16 * (Sl - 0.04), 0.0)); let m = sat((disc - q) / 0.08);
  var albedo = clamp(o.D + o.S - 0.04 * (1.0 - m), vec3f(0.002), vec3f(0.95));
  let Lm = max(o.E.r, max(o.E.g, o.E.b)); var param = 0.0;
  if (Lm > 0.002) {
    let own = Lm / (Lm + luma(albedo) * U.amb.x / PI + 1e-3); let a = clamp(luma(albedo), 0.08, 0.5);
    albedo = mix(albedo, o.E / Lm * a, own * own);
    param = sqrt(min(Lm / max(albedo.r, max(albedo.g, albedo.b)) / ${CITY_L}.0, 1.0));
  }
  var g: GOut;
  g.albedo = vec4f(albedo, clamp(o.rough, 0.05, 1.0));
  g.normal = vec4f(o.n, ${MAT.city}.0);
  g.mat = vec4f(m, o.ao, param, open);
  // Where the point was a frame ago, from its place: carried from the corners it was 8 numbers more on every one, and the city has more corners than anything else drawn.
  g.motion = vec4f(motionOf(F.viewProjNJ * vec4f(curve(i.rel), 1.0), F.prevViewProj * vec4f(curve(i.rel + (F.camPos.xyz - F.prevCamPos.xyz)), 1.0)), 0.0, 0.0);
  return g;
}
`;

// ---- the great bridges (city-bridges.js) ----
export const BRIDGE_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) n: vec3f, @location(3) @interpolate(flat) c: vec4f, @location(4) w: vec3f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec4f, @location(2) c: vec4f, @location(3) r: f32) -> VOut {
  // A strand's vertices lie on its axis: half a pixel wide at the least, and seen through by as much as that is too wide.
  let px = distance(p, F.camPos.xyz) * 2.0 * F.proj.y / F.res.y; let wide = max(r, 0.5 * px);
  let w = select(p, p + normalize(n.xyz) * wide, r > 0.0);
  var o: VOut; let q = curve(w - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(q, 1.0); o.cur = F.viewProjNJ * vec4f(q, 1.0); o.prev = F.prevViewProj * vec4f(curve(w - F.prevCamPos.xyz), 1.0);
  o.n = n.xyz; o.c = vec4f(c.rgb, select(1.0, min(r / wide, 1.0), r > 0.0)); o.w = w; return o;
}
@vertex fn vsShadow(@location(0) p: vec3f, @location(1) n: vec4f, @location(2) c: vec4f, @location(3) r: f32) -> @builtin(position) vec4f { return F.viewProj * vec4f(curve(p + n.xyz * r - F.camPos.xyz), 1.0); }
@fragment fn fs(i: VOut) -> GOut {
  if (i.c.a < 1.0 && ign(floor(i.pos.xy), F.misc.y) > i.c.a) { discard; }       // the temporal filter makes this the share it stands for
  let c = select(pow((i.c.rgb + 0.055) / 1.055, vec3f(2.4)), i.c.rgb / 12.92, i.c.rgb <= vec3f(0.04045));
  var g: GOut; let l = luma(c);
  g.albedo = vec4f(mix(vec3f(l), c, 0.8) * 0.9 * (0.88 + 0.24 * vnoise(vec2f(i.w.x + i.w.z, i.w.y) * 0.35)), 0.8);
  g.normal = vec4f(normalize(i.n), ${MAT.city}.0); g.mat = vec4f(0.0, 1.0, 0.0, 1.0); g.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return g;
}
`;

export const CITY_WGSL = HEAD + VS + FS;
export const WGSL = { city: CITY_WGSL, bridges: BRIDGE_WGSL };
