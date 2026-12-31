// Shaders of world/buildings.js. One fragment shader for three vertex paths:
//   vsShell  an instanced rectangular part: walls, gable ends, roof slopes with overhang, fascia (all decoded from a
//            symbolic template in the vertex shader, so 140,000 parts are one 64-byte instance each)
//   vsBox    an instanced tapered box: every prop (chimney, dormer, porch, parapet, rooftop plant, car ...)
//   vsMesh   plain vertices: the polygon footprints
// Every surface point arrives with (s, h): metres along its face and above the building's floor datum, the face's
// length and wall height, and the index of the building's record. The facade is a split grammar evaluated per pixel
// (floors x bays x {wall, frame, reveal, glass}; after Wonka et al. 2003 "Instant Architecture" and Mueller et al.
// 2006 "Procedural Modeling of Buildings", whose shape rules subdivide a facade the same way on the CPU), the rooms
// behind the glass are interior mapping (van Dongen 2008, "Interior Mapping: A new technique for rendering realistic
// buildings", CGI 2008: a ray from the glass into an axis-aligned room box), and every pattern fades into its own
// mean as its period nears the pixel's footprint, so a far facade is the average of the near one and nothing pops.
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { MAT } from "../lighting.js";

export const KIND = { wall: 0, roof: 1, fascia: 2, chimney: 3, concrete: 4, trim: 5, porchRoof: 6, parapet: 7, hvac: 8, skylight: 9, plain: 10,
  carBody: 11, carGlass: 12, carUnder: 13, dormer: 14, lantern: 15, spire: 17, pool: 18, solar: 20 };

const HEAD = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) rel: vec3f,
  @location(3) n: vec3f,
  @location(4) uv: vec2f,                         // s along the face (m), h above the floor datum (walls) / up the slope (roofs)
  @location(5) @interpolate(flat) fp: vec4f,      // face length, wall height (roofs: slope length), spare, spare
  @location(6) @interpolate(flat) ids: vec2u,     // kind | face << 8, record
  @location(7) @interpolate(flat) col: vec4f,     // a prop's own colour
}
/** 1 while a feature of this size is over a pixel and a half, 0 under half a pixel: geometry shrinks away, it never pops. */
fn lodT(size: f32, dist: f32) -> f32 { return smoothstep(0.5, 1.5, size / max(dist * 2.0 * F.proj.y / F.res.y, 1e-6)); }
fn emit(world: vec3f, n: vec3f, uv: vec2f, fp: vec4f, ids: vec2u, col: vec4f) -> VOut {
  var o: VOut;
  let rel = world - F.camPos.xyz;
  let c = curve(rel);
  o.pos = F.viewProj * vec4f(c, 1.0);
  o.cur = F.viewProjNJ * vec4f(c, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.rel = rel; o.n = n; o.uv = uv; o.fp = fp; o.ids = ids; o.col = col;
  return o;
}
fn tangentOf(n: vec3f) -> vec3f { let t = cross(vec3f(0.0, 1.0, 0.0), n); return select(vec3f(1.0, 0.0, 0.0), normalize(t), dot(t, t) > 1e-5); }
`;

const VS = /* wgsl */`
// ---- a rectangular part ----
// t = (sign along, sign across, point type, face). Point types: 0 wall foot, 1 wall top, 2 gable apex, 3 roof edge at
// the eave, 4 ridge end, 5 = 3 lowered by the fascia, 6 = 4 lowered by the fascia.
// i0 = centre x, floor datum y, centre z, half length; i1 = half width, eave, ridge (above the datum), yaw;
// i2 = roof kind (0 flat 1 gable 2 hip 3 shed), overhang m, ridge offset (-1..1 of the half width), skirt m;
// i3 = record, spare, spare, spare.
@vertex fn vsShell(@location(0) t: vec4f, @location(1) i0: vec4f, @location(2) i1: vec4f, @location(3) i2: vec4f, @location(4) i3: vec4f) -> VOut {
  let hl = i0.w; let hw = i1.x; let eave = i1.y; let yaw = i1.w;
  let rk = i32(i2.x + 0.5); let skirt = i2.w;
  let Ux = vec3f(cos(yaw), 0.0, -sin(yaw)); let Vx = vec3f(-sin(yaw), 0.0, -cos(yaw)); let Y = vec3f(0.0, 1.0, 0.0);
  let centre = vec3f(i0.x, i0.y, i0.z);
  let o = i2.y * lodT(i2.y * 1.6, distance(centre, F.camPos.xyz));
  let ft = min(0.2, o * 0.5);
  let hip = rk == 2; let shed = rk == 3; let flat = rk == 0;
  var ridge = max(i1.z, eave); var v0 = i2.z * hw; var em = eave; var ep = eave; var sm = 0.0; var sp = 0.0;
  if (flat) { ridge = eave; v0 = 0.0; }
  else if (shed) { sm = (ridge - eave) / (2.0 * hw); v0 = hw + o; ep = ridge; ridge = ridge + sm * o; }
  else { let s = (ridge - eave) / hw; sm = s; sp = s; em = ridge - s * (hw + v0); ep = ridge - s * (hw - v0); }
  let rl = select(hl, max(hl - hw, 0.0), hip);
  let og = select(o * 0.6, o, hip);
  let eaveU = hl + og; let ridgeU = rl + select(og, 0.0, hip);
  let sh = select(0.0, (ridge - eave) / max(hl - rl, 0.01), hip);
  let su = t.x; let sv = t.y; let pt = i32(t.z + 0.5); let face = i32(t.w + 0.5);
  let eS = select(em, ep, sv > 0.0); let sS = select(sm, sp, sv > 0.0);
  var L = vec3f(su * hl, -skirt, sv * hw);                    // (u, y, v)
  if (pt == 1) { L.y = eS; }
  else if (pt == 2) {
    if (hip || flat) { L = vec3f(su * hl, eave, 0.0); } else if (shed) { L = vec3f(su * hl, ep, hw); } else { L = vec3f(su * hl, ridge, v0); }
  } else if (pt == 3 || pt == 5) {
    if (shed && sv > 0.0) { L = vec3f(su * eaveU, ridge, v0); } else { L = vec3f(su * eaveU, eS - sS * o, sv * (hw + o)); }
    if (pt == 5) { L.y -= ft; }
  } else if (pt == 4 || pt == 6) {
    L = vec3f(su * ridgeU, ridge, v0);
    if (pt == 6) { L.y -= ft; }
  }
  // Faces a roof form does not have fold onto the ridge end.
  let hipOnly = face == 8 || face == 9 || face == 12 || face == 13;
  let rake = face >= 14;
  if ((hipOnly && !hip) || (rake && (hip || flat))) { L = vec3f(su * ridgeU, ridge, v0); }
  var n: vec3f; var kind = 0u; var uv: vec2f; var fp = vec4f(0.0);
  let w = Ux * L.x + Y * L.y + Vx * L.z;
  if (face <= 5) {
    if (face == 0) { n = -Vx; } else if (face == 2) { n = Vx; } else if (face == 1 || face == 4) { n = Ux; } else { n = -Ux; }
    let T = tangentOf(n);
    let len = select(2.0 * hw, 2.0 * hl, face == 0 || face == 2);
    uv = vec2f(dot(w, T) + 0.5 * len, L.y);
    fp = vec4f(len, select(min(em, ep), eS, face == 0 || face == 2), 0.0, ridge);
  } else if (face <= 7) {
    kind = 1u;
    n = normalize(select(Y + sp * Vx, Y - sm * Vx, face == 6));
    let sl = sqrt(1.0 + sS * sS);
    let run = select(hw + o - v0, hw + o + v0, face == 6);
    if (flat) { uv = vec2f(L.x + hl, L.z + hw); fp = vec4f(2.0 * hl, 1e6, 2.0 * hw, 0.0); }
    else { uv = vec2f(L.x + eaveU, abs(L.z - sv * (hw + o)) * sl); fp = vec4f(2.0 * eaveU, run * sl, select(0.0, 2.0 * ridgeU, hip), 0.0); }
    if (shed && face == 7) { uv = vec2f(0.0); }
  } else if (face <= 9) {
    kind = 1u;
    n = normalize(Y + su * sh * Ux);
    let sl = sqrt(1.0 + sh * sh);
    uv = vec2f(L.z + hw + o, (eaveU - abs(L.x)) * sl); fp = vec4f(2.0 * (hw + o), (eaveU - rl) * sl, 0.0, 0.0);
  } else {
    kind = 2u;
    if (face == 10) { n = -Vx; } else if (face == 11) { n = Vx; } else { n = su * Ux; }
    let T = tangentOf(n);
    uv = vec2f(dot(w, T), L.y); fp = vec4f(1.0, 1.0, 0.0, 0.0);
  }
  let wallFace = u32(select(face, face - 3, face == 4));   // gable ends belong to walls 1 and 3
  return emit(centre + w, n, uv, fp, vec2u(kind | (select(wallFace, 3u, face == 5) << 8u), u32(i3.x + 0.5)), vec4f(0.0));
}

// ---- a tapered box ----
// t = corner (x, y in 0..1, z), face (0 -x, 1 +x, 2 -z, 3 +z, 4 top, 5 bottom).
// p0 = base centre x, y, z, yaw; p1 = half x, height, half z, top scale x; p2 = top scale z, kind, record, size for the
// level of detail (m); p3 = colour, tilt about the box's x axis (radians).
@vertex fn vsBox(@location(0) t: vec4f, @location(1) p0: vec4f, @location(2) p1: vec4f, @location(3) p2: vec4f, @location(4) p3: vec4f) -> VOut {
  let yaw = p0.w;
  let X = vec3f(cos(yaw), 0.0, -sin(yaw)); let Z = vec3f(-sin(yaw), 0.0, -cos(yaw)); let Y = vec3f(0.0, 1.0, 0.0);
  let base = p0.xyz;
  let k = lodT(min(p2.w, 3.0) * 0.5, distance(base, F.camPos.xyz));
  let hx = p1.x; let hy = p1.y; let hz = p1.z; let tx = p1.w; let tz = p2.x;
  var l = vec3f(t.x * hx * mix(1.0, tx, t.y), t.y * hy, t.z * hz * mix(1.0, tz, t.y)) * k;
  let face = i32(t.w + 0.5);
  var nl = vec3f(0.0, 1.0, 0.0);
  if (face == 0) { nl = normalize(vec3f(-hy, hx * (1.0 - tx), 0.0)); } else if (face == 1) { nl = normalize(vec3f(hy, hx * (1.0 - tx), 0.0)); }
  else if (face == 2) { nl = normalize(vec3f(0.0, hz * (1.0 - tz), -hy)); } else if (face == 3) { nl = normalize(vec3f(0.0, hz * (1.0 - tz), hy)); }
  else if (face == 5) { nl = vec3f(0.0, -1.0, 0.0); }
  let ct = cos(p3.w); let st = sin(p3.w);
  let h0 = l.y;
  l = vec3f(l.x, l.y * ct - l.z * st, l.y * st + l.z * ct);
  nl = vec3f(nl.x, nl.y * ct - nl.z * st, nl.y * st + nl.z * ct);
  let w = X * l.x + Y * l.y + Z * l.z;
  let n = X * nl.x + Y * nl.y + Z * nl.z;
  var uv: vec2f; var fp: vec4f;
  if (face >= 4) { uv = vec2f(t.x * hx + hx, t.z * hz + hz); fp = vec4f(2.0 * hx, 2.0 * hz, hx, hz); }
  else { let len = select(2.0 * hx, 2.0 * hz, face < 2); let T = tangentOf(n); uv = vec2f(dot(w, T) + 0.5 * len, h0); fp = vec4f(len, hy, hx, hz); }
  return emit(base + w, n, uv, fp, vec2u(u32(p2.y + 0.5) | (u32(face) << 8u), u32(p2.z + 0.5)), vec4f(p3.rgb, 0.0));
}

// ---- plain vertices (polygon footprints) ----
@vertex fn vsMesh(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) fp: vec4f, @location(4) ids: vec2u) -> VOut {
  return emit(p, n, uv, fp, ids, vec4f(0.0));
}
`;

const FS = /* wgsl */`
struct Rec { roof: vec4f, wall: vec4f, trim: vec4f, misc: vec4f, more: vec4f }
// roof rgb, seed | wall rgb, wall material | trim rgb, roof material | archetype, floors, front face, door s |
// garage s, garage width, flags (1 shutters, 2 small panes, 4 garage), door colour (5 bits a channel, square-root coded)
struct Arch { a: vec4f, b: vec4f, c: vec4f, d: vec4f }
// a: floor height, bay, window width, window height / floor | b: sill / floor, recess, frame, room depth |
// c: ground floor (0 same 1 storefront 2 roller doors 3 lobby), blank share, mullions (1 double-hung 2 grid 3 ribbon 4 arched), - |
// d: share of rooms lit in the evening, late, how cool the lamps are, share with a television
struct BU { occ: vec4f, north: vec4f, arch: array<Arch, 8> }     // occ: night 0..1, late 0..1, time s, -; north.xy: unit north in (x, z)
@group(1) @binding(0) var<storage, read> recs: array<Rec>;
@group(1) @binding(1) var<uniform> U: BU;

struct Surf { alb: vec3f, rough: f32, n: vec3f, metal: f32, emis: vec3f, ao: f32, coat: f32, cut: f32 }
fn surf0(alb: vec3f, rough: f32, n: vec3f) -> Surf { var o: Surf; o.alb = alb; o.rough = rough; o.n = n; o.metal = 0.0; o.emis = vec3f(0.0); o.ao = 1.0; o.coat = 0.0; o.cut = 0.0; return o; }
fn mixSurf(a: Surf, b: Surf, t: f32) -> Surf {
  var o: Surf; o.alb = mix(a.alb, b.alb, t); o.rough = mix(a.rough, b.rough, t); o.n = normalize(mix(a.n, b.n, t)); o.metal = mix(a.metal, b.metal, t);
  o.emis = mix(a.emis, b.emis, t); o.ao = mix(a.ao, b.ao, t); o.coat = mix(a.coat, b.coat, t); o.cut = mix(a.cut, b.cut, t); return o;
}
/** How much of a pattern of this period (m) survives at a pixel footprint px (m): all of it at 3 pixels a period, none near 1. */
fn fadeAt(period: f32, px: f32) -> f32 { return 1.0 - smoothstep(0.35, 0.9, px / period); }
fn h2(a: f32, b: f32) -> f32 { return hash21(vec2f(a, b)); }

fn wallSurf(mat: i32, s: f32, h: f32, base: vec3f, seed: f32, px: f32, T: vec3f, N: vec3f) -> Surf {
  var o = surf0(base, 0.8, N);
  let up = vec3f(0.0, 1.0, 0.0);
  if (mat == 0) {            // lap siding: 4.5 inch exposure, a shadow under every butt edge
    let c = 0.115; let f = fadeAt(c, px); let y = fract(h / c);
    o.alb *= 1.0 - 0.42 * f * (1.0 - smoothstep(0.0, 0.16, y));
    o.alb *= 1.0 + 0.07 * (h2(floor(h / c), seed * 91.0) - 0.5) * f;
    o.n = normalize(N + up * 0.1 * f);
    o.rough = 0.6;
  } else if (mat == 1) {     // brick, running bond
    let bh = 0.075; let f = fadeAt(bh, px);
    let row = floor(h / bh); let x = s / 0.215 + 0.5 * (row - 2.0 * floor(row * 0.5));
    let id = vec2f(floor(x), row);
    let mortar = 1.0 - step(0.05, fract(x)) * step(0.14, fract(h / bh));
    let brick = base * (0.78 + 0.44 * hash21(id + seed * 31.0)) * mix(vec3f(1.0), vec3f(0.85, 0.95, 1.08), hash21(id * 1.7 + 3.1) * 0.6);
    o.alb = mix(base * 0.97, mix(brick, vec3f(0.5, 0.48, 0.44), mortar), f);
    o.rough = 0.9;
  } else if (mat == 2) {     // stucco
    o.alb *= 0.93 + 0.14 * fbm(vec2f(s, h) * 1.3 + seed * 17.0);
    o.rough = 0.93;
  } else if (mat == 3) {     // curtain wall: what is not vision glass is a spandrel panel behind the same glass
    o.alb = base * 0.8; o.rough = 0.12;
  } else if (mat == 4) {     // corrugated sheet
    let c = 0.19; let f = fadeAt(c, px); let ph = s / c * 6.2832;
    o.n = normalize(N + T * cos(ph) * 0.55 * f);
    o.alb *= 1.0 - 0.1 * f * (0.5 - 0.5 * sin(ph));
    o.alb = mix(o.alb, vec3f(0.22, 0.12, 0.07), smoothstep(0.74, 0.96, vnoise(vec2f(s * 1.3 + seed * 50.0, h * 0.12))) * 0.3);
    o.rough = 0.45;
  } else if (mat == 5) {     // precast panels
    let pw = 3.6; let e = min(fract(s / pw), 1.0 - fract(s / pw)) * pw;
    o.alb *= 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.025 + px, e)) * fadeAt(0.25, px);
    o.alb *= 0.9 + 0.2 * fbm(vec2f(s * 0.4, h * 0.8) + seed * 9.0);
    o.rough = 0.85;
  } else if (mat == 6) {     // coursed fieldstone
    let q = vec2f(s / 0.42, h / 0.26); let row = floor(q.y);
    let x = q.x + hash21(vec2f(row, seed)) ; let f = fadeAt(0.26, px);
    let id = vec2f(floor(x), row);
    let e = min(min(fract(x), 1.0 - fract(x)) * 0.42, min(fract(q.y), 1.0 - fract(q.y)) * 0.26);
    let stone = base * (0.65 + 0.7 * hash21(id + seed * 5.0)) * mix(vec3f(1.05, 1.0, 0.92), vec3f(0.92, 0.98, 1.08), hash21(id * 2.3));
    o.alb = mix(base, mix(vec3f(0.3, 0.29, 0.27), stone, smoothstep(0.0, 0.02, e)), f);
    o.rough = 0.92;
  } else {                   // cedar shakes
    let c = 0.19; let f = fadeAt(c, px); let row = floor(h / c);
    let x = s / 0.13 + hash21(vec2f(row, seed * 3.0)) * 7.0;
    o.alb *= 1.0 - 0.4 * f * (1.0 - smoothstep(0.0, 0.14, fract(h / c)));
    o.alb *= 1.0 + 0.3 * f * (hash21(vec2f(floor(x), row)) - 0.5);
    o.alb *= 1.0 - 0.3 * f * (1.0 - smoothstep(0.0, 0.06, fract(x)));
    o.rough = 0.9;
  }
  // Weather: rain streaks down the wall, the splash zone at its foot.
  o.alb *= 0.92 + 0.12 * vnoise(vec2f(s * 2.3 + seed * 13.0, h * 0.22));
  o.alb *= 0.8 + 0.2 * smoothstep(0.0, 0.5, h);
  return o;
}

fn roofSurf(mat: i32, uv: vec2f, slopeLen: f32, base: vec3f, seed: f32, px: f32, N: vec3f, deck: vec2f) -> Surf {
  var o = surf0(base, 0.88, N);
  let s = uv.x; let t = uv.y;
  let T = tangentOf(N); let upS = normalize(cross(N, T));
  if (mat == 0) {
    // Three-tab asphalt shingles: 5 5/8 inch exposure, 12 inch tabs, each course offset; granule tone by tab.
    let c = 0.143; let f = fadeAt(c, px);
    let row = floor(t / c); let fy = fract(t / c);
    let x = s / 0.305 + hash21(vec2f(row, seed * 7.0));
    var a = base * (0.84 + 0.32 * hash21(vec2f(floor(x), row) + seed * 3.0) * f + 0.16 * (1.0 - f));
    a *= 1.0 - 0.33 * f * (1.0 - smoothstep(0.0, 0.18, fy));
    a *= 1.0 - 0.22 * f * (1.0 - smoothstep(0.0, 0.035, fract(x)));
    a *= 1.0 + 0.22 * fadeAt(0.012, px) * (hash21(floor(uv * 180.0)) - 0.5);
    // Algae streaks run down from the ridge and moss gathers toward the eaves on slopes that face north.
    let north = sat(dot(normalize(N.xz + vec2f(1e-5)), U.north.xy)) * sat(length(N.xz) * 3.0);
    let age = hash21(vec2f(seed * 113.0, 5.0));
    let streak = smoothstep(0.5, 0.85, vnoise(vec2f(s * 1.7 + seed * 40.0, t * 0.22))) * (0.25 + 0.75 * north) * age;
    a = mix(a, a * vec3f(0.55, 0.56, 0.5), streak * 0.7);
    let moss = smoothstep(0.6, 0.8, fbm(vec2f(s, t) * 0.9 + seed * 71.0)) * north * smoothstep(0.45, 0.9, age) * smoothstep(slopeLen * 0.75, 0.0, t);
    a = mix(a, vec3f(0.07, 0.1, 0.035), moss * 0.6);
    let cap = step(slopeLen - 0.17, t);
    // A ridge vent under the cap on roofs re-shingled since the 1990s: a dark strip with the vent's ribs.
    let rv = step(slopeLen - 0.42, t) * (1.0 - cap) * step(0.45, hash21(vec2f(seed * 61.0, 3.0))) * step(slopeLen, 30.0);
    a = mix(a, base * 0.45 * (0.85 + 0.3 * step(0.5, fract(s / 0.06)) * fadeAt(0.06, px)), rv * f);
    a = mix(a, base * 0.78 * (0.9 + 0.2 * hash21(vec2f(floor(s / 0.2), seed))), cap * f);
    o.alb = a; o.rough = 0.93;
    o.n = normalize(N + upS * 0.13 * f * (smoothstep(0.0, 0.2, fy) - 0.6));
  } else if (mat == 1 || mat == 5) {
    // Standing seam (16 inch pans) or corrugated sheet, running up the slope.
    let c = select(0.41, 0.19, mat == 5); let f = fadeAt(c, px); let x = fract(s / c);
    if (mat == 1) { let rib = 1.0 - smoothstep(0.02, 0.07, abs(x - 0.5)); o.n = normalize(N + T * sign(x - 0.5) * rib * 0.8 * f); o.alb *= 1.0 + 0.1 * rib * f; }
    else { o.n = normalize(N + T * cos(x * 6.2832) * 0.5 * f); }
    // Dirt runs down a sheet roof, sheet by sheet; on a hall's roof the sheets lap every 9 m, and one in nine is a rooflight, yellowed.
    let hall = smoothstep(12.0, 15.0, slopeLen) * step(slopeLen, 1e5); let sheet = floor(s / 0.82);
    o.alb *= mix(0.88 + 0.2 * vnoise(vec2f(s * 0.3 + seed * 9.0, t * 0.8)), (0.80 + 0.34 * vnoise(vec2f(s * 1.3 + seed * 9.0, t * 0.05))) * (0.92 + 0.16 * hash21(vec2f(sheet, floor(t / 9.1) + seed * 7.0)) * fadeAt(0.82, px)), hall);
    if (hall > 0.0) {
      o.alb *= 1.0 - 0.35 * hall * stripe((fract(t / 9.1 + 0.5) - 0.5) * 9.1, 0.06, px);
      let lx = (fract(s / 7.4) - 0.5) * 7.4; let ly = abs(t - 0.5 * slopeLen) - 0.22 * slopeLen; let light = stripe(lx, 0.82, px) * sat(0.5 - ly / px);
      o.alb = mix(o.alb, vec3f(0.50, 0.49, 0.38), 0.75 * light * hall);
    }
    let grey = 1.0 - sat((max(base.r, max(base.g, base.b)) - min(base.r, min(base.g, base.b))) * 12.0);
    o.metal = 0.85 * grey * smoothstep(0.25, 0.4, luma(base)); o.rough = 0.36;
    let cap = step(slopeLen - 0.12, t); o.alb = mix(o.alb, base * 0.85, cap);
  } else if (mat == 2) {
    // Single-ply membrane: seams at the sheet width, ponding stains, dirt.
    let e = min(fract(t / 3.05), 1.0 - fract(t / 3.05)) * 3.05;
    let seams = fadeAt(0.3, px) * (1.0 - smoothstep(0.0, 0.04 + px, e));
    let pond = smoothstep(0.5, 0.75, fbm(uv * 0.07 + seed * 19.0));
    o.alb = base * (0.8 + 0.3 * fbm(uv * 0.35 + seed * 3.0)) * (1.0 - 0.3 * pond) * (1.0 - 0.22 * seams);
    o.rough = mix(0.72, 0.45, pond);
    // A deck is not one clean sheet (round h01 blk232: a pale slab with one cabinet). What a roof seen from the air
    // shows, MODELLED: soot and grime banked against the parapets and round the drains (the deck falls to them),
    // re-roofed bays of a different age, walkway pads in lines from the hatch to the plant, and the year's soiling.
    let age = hash21(vec2f(seed * 31.0, 2.0));
    o.alb *= 0.78 + 0.3 * age;
    if (deck.y > 0.0) {
      let e = min(min(uv.x, deck.x - uv.x), min(uv.y, deck.y - uv.y));
      o.alb *= 1.0 - 0.32 * (1.0 - smoothstep(0.0, 1.6 + 1.5 * vnoise(uv * 0.6 + seed), e));
      // Drains on a ~12 m grid: dark rings of silt where the water stands last.
      let dg = uv / 12.0 + seed * 3.0; let dc = (fract(dg) - 0.5) * 12.0;
      let dr = length(dc + (vec2f(vnoise(dg * 3.0), vnoise(dg * 3.0 + 7.0)) - 0.5) * 3.0);
      let silt = (1.0 - smoothstep(0.4, 3.2, dr)) * (0.5 + 0.5 * age);
      o.alb *= 1.0 - 0.38 * silt * fadeAt(1.5, px); o.rough = mix(o.rough, 0.35, silt * 0.6);
    }
    // Re-roofed bays: strips across the deck, brighter (new white TPO) or darker (older black EPDM), sharp-edged.
    let bay = floor(uv.x / (9.0 + 8.0 * hash21(vec2f(seed, 4.0))));
    let bh = hash21(vec2f(bay, seed * 17.0));
    o.alb *= select(1.0, select(0.72, 1.28, bh > 0.88), bh > 0.72);
    // Walkway pads: 0.75 m squares with 0.1 m gaps in a line along the deck.
    let wl = abs(uv.y - (0.3 + 0.4 * hash21(vec2f(seed, 9.0))) * max(deck.y, 6.0));
    let pad = (1.0 - step(0.4, wl)) * step(0.1, fract(uv.x / 0.85)) * fadeAt(0.2, px) * step(0.5, hash21(vec2f(seed, 11.0)));
    o.alb = mix(o.alb, vec3f(0.24, 0.23, 0.22), pad * 0.8); o.rough = mix(o.rough, 0.9, pad);
  } else if (mat == 3) {
    // Gravel ballast.
    o.alb = base * (0.75 + 0.5 * hash21(floor(uv * 45.0)) * fadeAt(0.045, px) + 0.25 * (1.0 - fadeAt(0.045, px))) * (0.88 + 0.24 * fbm(uv * 0.2 + seed * 3.0));
    o.rough = 0.96;
  } else {
    // Clay barrel tile.
    let c = 0.21; let f = fadeAt(c, px); let x = fract(s / c); let row = floor(t / 0.34);
    o.n = normalize(N + T * cos(x * 6.2832) * 0.75 * f + upS * 0.1 * f);
    o.alb = base * (0.8 + 0.4 * hash21(vec2f(floor(s / c), row) + seed) * f + 0.2 * (1.0 - f));
    o.alb *= 1.0 - 0.4 * f * (1.0 - smoothstep(0.0, 0.12, fract(t / 0.34)));
    o.alb *= 1.0 - 0.3 * f * (0.5 + 0.5 * cos(x * 6.2832 + 3.1416)) * 0.6;
    o.rough = 0.8;
  }
  return o;
}

/** The lamp light of one room: rgb x luminance of its lit walls (cd/m2), a = lit. Rooms come on through twilight by
 *  the building's own hour, floors of offices together; some glow blue and flicker (a television). */
fn litShare(arch: i32, seed: f32) -> f32 {
  let A = U.arch[arch];
  let on = smoothstep(0.0, 0.25, U.occ.x - h2(seed * 311.0, 9.0) * 0.6 - 0.08);
  return mix(A.d.x, A.d.y, U.occ.y) * on;
}
fn roomLit(arch: i32, seed: f32, rs: f32, fl: f32) -> vec4f {
  let A = U.arch[arch];
  let frac = litShare(arch, seed);
  var key = rs;
  if (arch == 3) { key = h2(seed * 733.0, fl * 5.1) * 0.85 + rs * 0.15; }
  if (key >= frac) { return vec4f(0.0); }
  let k2 = fract(rs * 57.0 + seed * 3.0);
  var c = mix(vec3f(1.0, 0.64, 0.33), vec3f(0.92, 0.96, 1.0), sat(A.d.z + (k2 - 0.5) * 0.5));
  var L = mix(18.0, 55.0, fract(k2 * 7.0)) * mix(1.0, 2.2, A.d.z);
  if (k2 < A.d.w) {
    let tt = U.occ.z * 1.7 + seed * 100.0;
    let f = mix(h2(floor(tt), rs), h2(floor(tt) + 1.0, rs), smoothstep(0.7, 1.0, fract(tt)));
    c = vec3f(0.55, 0.7, 1.0); L = 5.0 + 16.0 * f;
  }
  return vec4f(c * L, 1.0);
}

struct Room { day: vec3f, emis: vec3f }
/** Interior mapping (van Dongen 2008): a ray from the glass at o (bay coordinates, m) along the view into a room box
 *  bw wide, ceil high, D deep; one piece of furniture as a second box; lamps on the ceiling of deep-plan floors. */
fn interior(o: vec2f, vt: vec3f, bw: f32, ceil: f32, D: f32, rs: f32, arch: i32, lit: vec4f) -> Room {
  let r = vec3f(-vt.x, -vt.y, -vt.z);
  let tx = select(-o.x, bw - o.x, r.x > 0.0) / select(r.x, 1e-4, abs(r.x) < 1e-4);
  let ty = select(-o.y, ceil - o.y, r.y > 0.0) / select(r.y, 1e-4, abs(r.y) < 1e-4);
  let tz = D / vt.z;
  var t = min(tz, min(tx, ty));
  var p = vec3f(o, 0.0) + r * t;
  let paint = mix(vec3f(0.62, 0.58, 0.5), vec3f(0.5, 0.55, 0.58), h2(rs * 31.0, 1.0)) * (0.75 + 0.4 * h2(rs * 17.0, 2.0));
  var c = paint * 0.9; var glow = 1.0;
  if (t == tz) {
    c = paint;
    let dx = abs(p.x - bw * (0.3 + 0.4 * h2(rs * 7.0, 3.0)));
    if (dx < 0.45 && p.y < 2.05) { c = paint * 0.22; }                                           // a doorway to the next room
    else if (abs(p.x - bw * (0.2 + 0.6 * h2(rs * 9.0, 4.0))) < 0.35 && abs(p.y - 1.6) < 0.25) { c = vec3f(0.2, 0.16, 0.12) + 0.3 * vec3f(h2(rs, 5.0), h2(rs, 6.0), h2(rs, 7.0)); }   // a picture
  } else if (t == ty) {
    if (r.y > 0.0) {
      c = vec3f(0.74);
      if (arch >= 3 && arch <= 6 && fract(p.x / 1.2) < 0.3 && fract(-p.z / 2.4) < 0.55) { glow = 9.0; }   // troffers
    } else { c = mix(vec3f(0.24, 0.15, 0.08), vec3f(0.3, 0.3, 0.32), step(0.5, h2(rs * 3.0, 8.0))); }
  }
  // Furniture: one box on the floor (a sofa, a desk, shelving).
  let bc = vec3f(bw * (0.3 + 0.4 * h2(rs * 5.0, 9.0)), 0.42, -D * (0.3 + 0.4 * h2(rs * 5.0, 10.0)));
  let bh = vec3f(min(bw * 0.3, 1.0), 0.42, 0.45);
  let ir = 1.0 / select(r, vec3f(1e-4), abs(r) < vec3f(1e-4));
  let t1 = (bc - bh - vec3f(o, 0.0)) * ir; let t2 = (bc + bh - vec3f(o, 0.0)) * ir;
  let tn = max(max(min(t1.x, t2.x), min(t1.y, t2.y)), min(t1.z, t2.z));
  let tf = min(min(max(t1.x, t2.x), max(t1.y, t2.y)), max(t1.z, t2.z));
  if (tn < tf && tn > 0.0 && tn < t) {
    t = tn; p = vec3f(o, 0.0) + r * t;
    c = (vec3f(0.18, 0.14, 0.12) + 0.35 * vec3f(h2(rs, 11.0), h2(rs, 12.0), h2(rs, 13.0))) * select(0.7, 1.0, p.y > 0.83);
    glow = 1.0;
  }
  var o2: Room;
  o2.day = c * (0.05 + 0.3 * exp(p.z / 1.6));
  o2.emis = c * lit.rgb * lit.a * glow * (0.55 + 0.45 * exp(p.z / 3.0));
  return o2;
}

/** The share of a pixel px across that a stripe w wide covers, e metres from its middle. */
fn stripe(e: f32, w: f32, px: f32) -> f32 { return max(0.0, min(e + 0.5 * px, 0.5 * w) - max(e - 0.5 * px, -0.5 * w)) / px; }
/** The same for a rectangle lo..hi. */
fn patchOf(p: vec2f, lo: vec2f, hi: vec2f, px: f32) -> f32 { let a = max(vec2f(0.0), min(p + 0.5 * px, hi) - max(p - 0.5 * px, lo)) / px; return a.x * a.y; }
/** A block numeral 1..9, two units high and one wide, from seven bars: the share of a pixel painted. */
fn numeral(d: i32, q: vec2f, px: f32) -> f32 {
  var bits = array<u32, 10>(119u, 36u, 93u, 109u, 46u, 107u, 123u, 37u, 127u, 111u)[d];
  var c = 0.0; let t = 0.24;
  if ((bits & 1u) != 0u) { c = max(c, patchOf(q, vec2f(0.0, 2.0 - t), vec2f(1.0, 2.0), px)); }
  if ((bits & 2u) != 0u) { c = max(c, patchOf(q, vec2f(0.0, 1.0), vec2f(t, 2.0), px)); }
  if ((bits & 4u) != 0u) { c = max(c, patchOf(q, vec2f(1.0 - t, 1.0), vec2f(1.0, 2.0), px)); }
  if ((bits & 8u) != 0u) { c = max(c, patchOf(q, vec2f(0.0, 1.0 - 0.5 * t), vec2f(1.0, 1.0 + 0.5 * t), px)); }
  if ((bits & 16u) != 0u) { c = max(c, patchOf(q, vec2f(0.0, 0.0), vec2f(t, 1.0), px)); }
  if ((bits & 32u) != 0u) { c = max(c, patchOf(q, vec2f(1.0 - t, 0.0), vec2f(1.0, 1.0), px)); }
  if ((bits & 64u) != 0u) { c = max(c, patchOf(q, vec2f(0.0, 0.0), vec2f(1.0, t), px)); }
  return c;
}
/** A hangar's wall: box-ribbed sheet (12 in ribs, 3 ft sheets, a lap every 14 ft), a gutter with downpipes, small doors, windows, louvres and lamps; and
 *  on its front a row of sliding leaves on alternate tracks under their beam, one or two of them open now and then. Everything is a box filter over
 *  the pixel, so that from a mile it is its own mean. INVENTED, by the building's seed; the sizes are the trade's usual ones. */
fn hangar(rec: Rec, face: i32, s: f32, h: f32, len: f32, H: f32, T: vec3f, N: vec3f, px: f32, seed: f32) -> Surf {
  let base = rec.wall.rgb; let fk = seed * 71.0 + f32(face) * 13.0; var o = surf0(base, 0.5, N);
  let p = vec2f(s, h); let front = face == i32(rec.misc.z + 0.5);
  // The sheet.
  let rf = fadeAt(0.305, px); let rx = fract(s / 0.305) - 0.5; let edge = smoothstep(0.10, 0.17, abs(rx)) * (1.0 - smoothstep(0.17, 0.25, abs(rx)));
  o.n = normalize(N + T * sign(rx) * edge * 0.75 * rf); o.alb *= 1.0 - 0.16 * rf * step(0.21, abs(rx));
  let sheet = vec2f(floor(s / 0.915), floor(h / 4.27));
  o.alb *= 1.0 + 0.13 * (hash21(sheet + fk) - 0.5) * fadeAt(0.915, px);
  o.alb *= 1.0 - 0.30 * stripe((fract(h / 4.27 + 0.5) - 0.5) * 4.27, 0.03, px) - 0.05 * stripe((fract(h / 1.52 + 0.5) - 0.5) * 1.52, 0.10, px);
  // Five buildings in six wear a second colour: a band along the foot, where trucks and mowers knock it, and a line under the eave.
  let two = h2(seed, 61.0); let second = select(mix(base * 0.42, vec3f(0.10, 0.13, 0.18), 0.5), base * vec3f(0.50, 0.46, 0.42), two > 0.36);
  if (two < 0.84) { let top = select(1.25, 2.4, h2(seed, 63.0) > 0.6); o.alb = mix(o.alb, second, max(sat((top - h) / px + 0.5), patchOf(p, vec2f(0.0, H - 1.0), vec2f(len, H - 0.24), px))); }
  // Rain takes the dirt down it from the eave and from every fixing; the foot is splashed, and rusts where the paint has gone.
  let run = vnoise(vec2f(s * 3.1 + fk, h * 0.16)); let wide = vnoise(vec2f(s * 0.55 + fk, h * 0.09 + 3.0));
  o.alb *= vec3f(1.0) - vec3f(0.30, 0.33, 0.37) * smoothstep(0.42, 0.85, run) * (0.35 + 0.65 * exp(-max(H - h, 0.0) / 3.0)) - 0.16 * (wide - 0.4);
  let foot = exp(-h / 0.55) * (0.45 + 0.55 * vnoise(vec2f(s * 1.7 + fk, 1.0)));
  o.alb = mix(o.alb, vec3f(0.17, 0.145, 0.115), 0.65 * foot);
  o.alb = mix(o.alb, vec3f(0.20, 0.10, 0.055), 0.5 * smoothstep(0.72, 0.9, vnoise(vec2f(s * 4.3 + fk, h * 0.7))) * exp(-h / 1.1));
  // Downpipes every bay, each with the shadow it throws; a louvre high up in some bays.
  let bay = floor(s / 7.6); let bx = s - (bay + 0.5) * 7.6; let k = h2(bay + fk, 3.0); let k2 = h2(bay + fk, 7.0);
  let pipe = stripe(bx - 3.8 + 0.35, 0.13, px) * step(h, H - 0.2); let sh = stripe(bx - 3.8 + 0.50, 0.14, px) * step(h, H - 0.2);
  o.alb = mix(o.alb * (1.0 - 0.45 * sh), base * 1.12, pipe * 0.8);
  let q = vec2f(bx, h);
  if (!front || abs(s - 0.5 * len) > 0.37 * len + 1.0) {
    if (k < 0.34) {                                              // a small door, a lamp over it, a worn step
      let d = patchOf(q, vec2f(-0.48, 0.0), vec2f(0.48, 2.1), px); let fr = patchOf(q, vec2f(-0.58, 0.0), vec2f(0.58, 2.2), px);
      o.alb = mix(o.alb, vec3f(0.60, 0.59, 0.56), fr); o.alb = mix(o.alb, select(vec3f(0.13, 0.17, 0.22), vec3f(0.30, 0.07, 0.05), k2 > 0.6) * (0.85 + 0.3 * k), d);
      o.alb = mix(o.alb, vec3f(0.03), patchOf(q, vec2f(-0.28, 1.35), vec2f(0.02, 1.85), px));
      let lamp = patchOf(q, vec2f(-0.18, 2.55), vec2f(0.18, 2.8), px); o.alb = mix(o.alb * (1.0 - 0.4 * patchOf(q, vec2f(-0.16, 2.2), vec2f(0.30, 2.55), px)), vec3f(0.10, 0.10, 0.11), lamp);
    } else if (k < 0.68) {                                       // a window, or two
      let w = select(0.75, 1.5, k2 > 0.5); let fr = patchOf(q, vec2f(-w - 0.08, 1.02), vec2f(w + 0.08, 2.28), px); let gl = patchOf(q, vec2f(-w, 1.1), vec2f(w, 2.2), px);
      o.alb = mix(o.alb, vec3f(0.58, 0.57, 0.54), fr); let bars = stripe(bx, 0.06, px) + stripe(abs(bx) - 0.75, 0.06, px);
      o.alb = mix(o.alb, mix(vec3f(0.025, 0.03, 0.035), vec3f(0.5), min(bars, 1.0)), gl); o.rough = mix(o.rough, 0.08, gl); o.n = normalize(mix(o.n, N, gl));
      o.emis = roomLit(5, seed, k2, 0.0).rgb * 0.5 * gl;
      o.alb *= 1.0 - 0.3 * patchOf(q, vec2f(-w, 0.35), vec2f(w, 1.02), px) * vnoise(vec2f(s * 5.0, h * 0.5));
    }
    else if (k < 0.86 && H > 5.0) {                             // a roller door a truck backs up to, its slats, the shade of its hood
      let w = 1.85; let t = min(4.1, H * 0.62); let d = patchOf(q, vec2f(-w, 0.0), vec2f(w, t), px); let fr = patchOf(q, vec2f(-w - 0.15, 0.0), vec2f(w + 0.15, t + 0.35), px);
      o.alb = mix(o.alb, base * 0.36, fr); let slat = 1.0 - 0.14 * fadeAt(0.3, px) * step(0.6, fract(h / 0.3));
      o.alb = mix(o.alb, mix(vec3f(0.30, 0.30, 0.29), base * 0.62, step(0.5, k2)) * slat * (1.0 - 0.6 * smoothstep(0.7, 0.0, t - h)), d);
      o.alb = mix(o.alb, vec3f(0.02), 0.9 * patchOf(q, vec2f(-w, 0.0), vec2f(w, 0.35), px) * step(k2, 0.4));
    }
    if (k2 > 0.72 && H > 6.0) { let y = H * 0.72; let lv = patchOf(q, vec2f(-0.8, y), vec2f(0.8, y + 1.1), px); o.alb = mix(o.alb, base * (0.38 + 0.25 * fadeAt(0.14, px) * (step(0.5, fract(h / 0.14)) - 0.5)), lv); }
  }
  // The offices along one side of the hall: a strip of glass, or two, over a third to a half of a wall that has no hangar doors.
  if (!front && len > 24.0 && H > 5.0 && h2(f32(face) + 3.0, seed * 7.0) < 0.5) {
    let a0 = len * (0.06 + 0.3 * h2(seed, 65.0)); let a1 = a0 + len * (0.30 + 0.22 * h2(seed, 67.0));
    for (var fl = 0; fl < 2; fl++) {
      let y = 1.0 + 3.4 * f32(fl); if (y + 2.0 > H - 1.0) { break; }
      let gl = patchOf(p, vec2f(a0, y), vec2f(a1, y + 1.35), px); let fr = patchOf(p, vec2f(a0 - 0.12, y - 0.12), vec2f(a1 + 0.12, y + 1.47), px);
      let m = stripe((fract((s - a0) / 1.5 + 0.5) - 0.5) * 1.5, 0.07, px);
      o.alb = mix(o.alb, vec3f(0.42, 0.42, 0.40), fr); o.alb = mix(o.alb, mix(vec3f(0.022, 0.028, 0.034), vec3f(0.38), m), gl);
      o.rough = mix(o.rough, 0.08, gl); o.n = normalize(mix(o.n, N, gl)); o.emis = mix(o.emis, roomLit(5, seed, floor((s - a0) / 4.5) + f32(fl) * 9.0, 0.0).rgb * 0.5, gl);
    }
  }
  if (front && len > 15.0 && H > 4.0) {
    let W = min(66.0, len * 0.74); let D = min(8.6, H * 0.8); let s0 = 0.5 * (len - W);   // (buildings-gen.js hangarDoor)
    if (h < D && s > s0 && s < s0 + W) {
      let n = max(2.0, round(W / 6.4)); let lw = W / n; let li = floor((s - s0) / lw); let x = s - s0 - li * lw; let back = (i32(li) & 1) == 1;
      let skin = select(rec.wall.rgb, mix(rec.wall.rgb, vec3f(0.55, 0.54, 0.51), 0.6), h2(seed, 81.0) > 0.45);
      let open = h2(seed, 83.0) < 0.5 && (li == floor(h2(seed, 85.0) * n) || (h2(seed, 87.0) < 0.5 && li == floor(h2(seed, 85.0) * n) + 1.0));
      if (open) {
        // Inside: dark, the floor lit some way in, a lamp or two, the back wall's frames.
        o.alb = vec3f(0.018) + 0.05 * smoothstep(1.6, 0.0, h) + vec3f(0.020, 0.018, 0.014) * step(0.8, fract(s / 1.9)) * step(2.0, h); o.rough = 0.95; o.n = N; o.ao = 0.5;
        return o;
      }
      var a = skin * (0.90 + 0.18 * h2(li + seed * 9.0, 5.0)); let lf = fadeAt(0.2, px);
      a *= 1.0 - 0.10 * lf * step(0.5, fract(x / 0.2));
      a *= vec3f(1.0) - vec3f(0.26, 0.29, 0.33) * smoothstep(0.45, 0.85, vnoise(vec2f(s * 2.7 + fk, h * 0.2)));
      for (var g = 1; g < 4; g++) { a *= 1.0 - 0.22 * stripe(h - D * f32(g) * 0.25, 0.07, px); }
      // A row of panes at two metres and a half, three to a leaf.
      let y0 = min(2.1, D * 0.4); let px3 = fract(x / lw * 3.0) * lw / 3.0; let gl = patchOf(vec2f(px3, h), vec2f(0.35, y0), vec2f(lw / 3.0 - 0.35, y0 + 0.95), px);
      a = mix(a, vec3f(0.03, 0.035, 0.04), gl * 0.92); o.rough = mix(0.5, 0.1, gl); o.emis = roomLit(5, seed, h2(li, seed), 0.0).rgb * 0.4 * gl;
      // The leaf's own frame, the dark gap to its neighbour, and the shade a leaf on the outer track throws on the inner.
      a = mix(a, skin * 0.82, stripe(min(x, lw - x) - 0.10, 0.16, px));
      a = mix(a, vec3f(0.02), min(1.0, stripe(min(x, lw - x), 0.07, px) * 1.6));
      if (back) { a *= 0.88 - 0.42 * smoothstep(0.9, 0.0, x) * step(0.03, x); }
      a *= 1.0 - 0.55 * smoothstep(0.9, 0.0, D - h);                       // under the beam
      a = mix(a, vec3f(0.12, 0.105, 0.09), 0.75 * exp(-h / 0.35) * (0.5 + 0.5 * vnoise(vec2f(s * 2.1, 5.0))));
      a = mix(a, vec3f(0.015), stripe(h - 0.03, 0.08, px));                // the rail in the floor
      o.alb = a; o.n = N; return o;
    }
    // Its number, black, beside the doors at the height of a man's reach with a ladder; two figures now and then.
    let u = 1.15; let nx = s0 * 0.5 - 0.5 * u; if (s0 > 2.6 && H > 5.5) { o.alb = mix(o.alb, vec3f(0.035, 0.04, 0.05), 0.92 * numeral(1 + i32(h2(seed, 91.0) * 8.99), vec2f(s - nx, h - (D - 2.6)) / u, px / u)); }
  }
  // The eave: a gutter, the shade under it; a concrete kerb under the sheet.
  o.alb = mix(o.alb, base * 0.62, sat((h - (H - 0.24)) / px + 0.5)); o.alb *= 1.0 - 0.5 * smoothstep(0.75, 0.24, H - h) * step(h, H - 0.24);
  let kerb = sat((0.32 - h) / px + 0.5); o.alb = mix(o.alb, vec3f(0.25, 0.24, 0.22) * (0.8 + 0.4 * vnoise(vec2f(s, 2.0))), kerb); o.n = normalize(mix(o.n, N, kerb));
  return o;
}

/** The facade of one wall face: floors x bays, each bay a window (frame, reveal with real depth, glass with a room
 *  behind it), the doors of the ground floor, and the whole fading into its own mean with distance. */
fn facade(rec: Rec, face: i32, s: f32, h: f32, len: f32, H: f32, T: vec3f, N: vec3f, V: vec3f, px: f32, w0: Surf, forceWin: bool) -> Surf {
  var o = w0;
  let arch = i32(rec.misc.x + 0.5); let A = U.arch[arch];
  let seed = rec.roof.w;
  let floors = select(max(rec.misc.y, 1.0), 1.0, forceWin);
  let fh = H / floors;
  if (h >= H || h < 0.0 || len < 1.7 || fh < 1.0) { return o; }
  let fl = min(floor(h / fh), floors - 1.0); let cy = h - fl * fh;
  let margin = min(0.55, len * 0.12);
  let flags = i32(rec.more.z + 0.5);
  // Era and window grouping (buildings-gen.js styleBuilding: INFERRED from the roof's form and pitch, the plan and the
  // height the lidar gave, else seeded): 0 pre-war, 1 post-war, 2 since 1975. Pre-war: narrow bays, tall sashes,
  // stone sills and lintels on brick, a cornice; post-war: wide bays, squat windows, ganged ones, ribbon bands.
  let eraC = (flags >> 3) & 3; let group = (flags >> 5) & 3;
  let dress = (flags & 128) != 0; let cornice = (flags & 256) != 0; let acUnits = (flags & 512) != 0;
  let era = sat((f32(eraC) + h2(seed * 37.0, 5.0)) / 3.0);
  let brick = i32(rec.wall.w + 0.5) == 1;
  // The top of a flat-roofed wall: a cornice (a band of the trim's stone or metal, its shadow under it), and the grime
  // that runs down from the coping.
  if (!forceWin && arch >= 2 && h > H - 1.8 && h < H) {
    o.alb *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 1.8, H - h)) * (0.45 + 0.55 * vnoise(vec2f(s * 1.9 + seed * 7.0, h * 0.3)));
    if (cornice && h > H - 0.62) {
      let band = select(rec.trim.rgb, vec3f(0.5, 0.48, 0.44), brick);
      o.alb = band * select(1.0, 0.55, h < H - 0.5); o.rough = 0.7; o.n = N;
      o.ao = select(1.0, 0.6, h < H - 0.5);
      return o;
    }
  }
  let bayK = mix(0.8, 1.3, era) * (0.92 + 0.16 * h2(seed * 3.1, 8.0));
  let nb = select(max(1.0, floor((len - 2.0 * margin) / (A.a.y * bayK) + 0.4)), 1.0, forceWin);
  let bw = (len - 2.0 * margin) / nb;
  let bi = clamp(floor((s - margin) / bw), 0.0, nb - 1.0);
  let cx = s - margin - bi * bw;
  let ground = i32(A.c.x + 0.5); let front = face == i32(rec.misc.z + 0.5);
  // A string course at every floor line of a pre-war brick block.
  if (dress && brick && eraC == 0 && fl >= 1.0 && cy < 0.14 && !forceWin && fadeAt(0.14, px) > 0.0) {
    o.alb = mix(o.alb, vec3f(0.5, 0.48, 0.44), fadeAt(0.14, px)); o.rough = 0.8; return o;
  }
  var ww = min(A.a.z * mix(0.8, 1.35, h2(seed * 5.3, 2.0)), bw - 0.12);
  var wh = A.a.w * fh * mix(1.15, 0.82, era); var sill = A.b.x * fh + (A.a.w * fh - wh) * 0.6;
  // Window groups in a bay: single, paired (two with a pier between), ganged (three abutting, a mullion between),
  // or a ribbon (the bay's whole width, bays running into a band).
  let nG = select(select(select(1.0, 2.0, group == 1 && bw > 2.2), 3.0, group == 2 && bw > 2.6), 1.0, forceWin || (fl < 0.5 && ground != 0));
  let ribbon = group == 3 && !forceWin && !(fl < 0.5 && ground != 0) && A.a.z < 3.0;
  let paired = nG > 1.5;
  var cxW = s - margin - floor(clamp((s - margin) / bw, 0.0, nb - 1.0)) * bw;
  if (paired) {
    let hb = bw / nG; cxW = cxW - floor(cxW / hb) * hb;
    ww = select(min(ww, hb - 0.35), hb - 0.1, nG > 2.5);
  }
  if (ribbon) { ww = bw - 0.1; wh = min(wh, fh * 0.42); sill = fh * 0.34; }
  let mull = i32(A.c.z + 0.5);
  let rs = h2(seed * 517.0 + f32(face) * 13.0 + bi * 3.7, fl * 7.3 + seed * 91.0);
  var isWin = h2(rs * 91.7, 3.3) >= A.c.y;
  if (forceWin) { ww = bw - 0.3; sill = 0.2; wh = H - 0.45; isWin = true; }
  let up = vec3f(0.0, 1.0, 0.0);
  let dcol = pow(vec3f(f32(i32(rec.more.w) & 31), f32((i32(rec.more.w) >> 5) & 31), f32((i32(rec.more.w) >> 10) & 31)) / 31.0, vec3f(2.0));
  var signL = vec3f(0.0);
  if (fl < 0.5 && !forceWin) {
    if (ground == 1) {
      if (front) {
        sill = 0.35; wh = min(2.45, fh - 1.5); ww = bw - 0.14; isWin = true;
        // The sign band over the shop fronts: one tenant every few bays, a coloured board lit from within at night.
        if (cy > sill + wh + 0.25 && cy < fh - 0.3 && s > margin && s < len - margin) {
          let tenant = floor((bi + h2(seed, 21.0) * 3.0) / 3.0);
          let tc = vec3f(h2(tenant, seed * 7.0), h2(tenant, seed * 11.0), h2(tenant, seed * 13.0));
          let board = mix(vec3f(0.1), tc * tc, 0.8);
          let blocks = step(0.35, fract(s / 0.55 + tenant * 0.37)) * step(abs(cy - (sill + wh + fh - 0.05) * 0.5), 0.22) * step(0.25, h2(floor(s / 0.55 + tenant * 0.37), tenant));
          o.alb = mix(board, vec3f(0.8), blocks * fadeAt(0.5, px)); o.rough = 0.4;
          let open = step(h2(tenant * 3.1, seed * 5.0), mix(0.85, 0.3, U.occ.y)) * smoothstep(0.1, 0.4, U.occ.x);
          o.emis = o.alb * 260.0 * open;
          return o;
        }
      } else { isWin = false; }
    } else if (ground == 2) {
      isWin = false;
      if (front && (i32(bi) % 2) == 0 && bw > 4.4) {
        let dh = min(4.3, H - 0.5);
        if (abs(cx - bw * 0.5) < 1.8 && cy < dh) {
          let f = fadeAt(0.1, px);
          o.alb = vec3f(0.42, 0.43, 0.45) * (1.0 - 0.3 * f * (1.0 - smoothstep(0.0, 0.25, fract(cy / 0.1)))) * (0.85 + 0.3 * h2(bi, seed));
          o.rough = 0.5; o.n = N; return o;
        }
      }
    } else if (ground == 3) { sill = 0.12; wh = fh - 0.75; }
    else if (front) {
      // The front door and the garage door of a house.
      let ds = rec.misc.w;
      // A house's door 0.94 m; a block's entrance a pair of glazed doors 1.8 m under a transom.
      let multi = arch >= 2;
      let dw = select(0.47, 0.92, multi); let dh = select(2.06, 2.15, multi); let th = select(0.0, 0.55, multi);
      if (abs(s - ds) < dw + 0.13 && cy < dh + th + 0.1) {
        if (abs(s - ds) < dw && cy < dh) {
          let q = vec2f((s - ds + dw) / (2.0 * dw), cy / dh);
          if (multi) {
            let leaf = fract(q.x * 2.0);
            let rail = step(leaf, 0.08) + step(0.92, leaf) + step(q.y, 0.12) + step(0.94, q.y);
            o.alb = select(vec3f(0.03), dcol, rail > 0.5); o.rough = select(0.06, 0.35, rail > 0.5); o.n = N;
          } else {
            let panel = step(0.12, fract(q.x * 2.0)) * step(fract(q.x * 2.0), 0.88) * step(0.1, fract(q.y * 3.0)) * step(fract(q.y * 3.0), 0.9);
            o.alb = dcol * mix(1.0, 0.8, panel * fadeAt(0.3, px)); o.rough = 0.35; o.n = N;
            if (q.y > 0.72 && q.y < 0.9 && abs(q.x - 0.5) < 0.3) { o.alb = vec3f(0.03); o.rough = 0.06; o.emis = vec3f(1.0, 0.7, 0.4) * 14.0 * roomLit(arch, seed, 0.01, 0.0).a; }
          }
        } else if (multi && abs(s - ds) < dw && cy > dh + 0.08 && cy < dh + th) { o.alb = vec3f(0.035); o.rough = 0.06; o.n = N; }
        else { o.alb = rec.trim.rgb; o.rough = 0.5; o.n = N; }
        return o;
      }
      if ((flags & 4) != 0 && s > rec.more.x - 0.1 && s < rec.more.x + rec.more.y + 0.1 && cy < 2.3) {
        if (s > rec.more.x && s < rec.more.x + rec.more.y && cy < 2.2) {
          let f = fadeAt(0.5, px);
          o.alb = rec.trim.rgb * 0.95 * (1.0 - 0.35 * f * (1.0 - smoothstep(0.0, 0.03, fract(cy / 0.55) * 0.55)));
          o.alb *= 1.0 - 0.12 * f * step(0.08, fract(s / 0.6)) * step(fract(s / 0.6), 0.92) * step(0.1, fract(cy / 0.55)) * step(fract(cy / 0.55), 0.9);
          o.rough = 0.45; o.n = N;
        } else { o.alb = rec.trim.rgb; o.rough = 0.5; o.n = N; }
        return o;
      }
      let a0 = margin + bi * bw + (bw - ww) * 0.5;
      if (abs(a0 + ww * 0.5 - ds) < ww * 0.5 + 0.85) { isWin = false; }
      if ((flags & 4) != 0 && a0 + ww > rec.more.x - 0.3 && a0 < rec.more.x + rec.more.y + 0.3) { isWin = false; }
    }
  }
  if (s < margin || s > len - margin || ww < 0.4) { isWin = false; }
  // The mean of this face, which the detail fades into.
  let cov = sat(ww * wh / (bw * fh)) * (1.0 - A.c.y);
  let share = litShare(arch, seed);
  var far = w0;
  // Lit windows past the detail's fade (night lights round, world notebook nl02): the face's mean (every room at the
  // archetype's lit share) is right only where a pixel spans many bays. Nearer, a pixel spans one bay or less, and
  // the room behind it is either lit or not: the window group is box-filtered against the pixel's footprint (the
  // exact pixel average of a uniformly glowing rectangle), with the same room key (rs) the near field uses, so a
  // distant facade reads as separate lit windows on a dark wall, not as a uniformly glowing wall.
  let meanE = mix(vec3f(1.0, 0.64, 0.33), vec3f(0.92, 0.96, 1.0), A.d.z) * (36.0 * mix(1.0, 2.2, A.d.z) * 0.5 * cov * share);
  let wg = min(bw - 0.12, nG * ww + (nG - 1.0) * 0.35); let gx0 = margin + bi * bw + (bw - wg) * 0.5;
  let ox = max(0.0, min(s + px * 0.5, gx0 + wg) - max(s - px * 0.5, gx0));
  let oy = max(0.0, min(cy + px * 0.5, sill + wh) - max(cy - px * 0.5, sill));
  let cellE = roomLit(arch, seed, rs, fl).rgb * 0.5 * (ox * oy / (px * px)) * select(0.0, 1.0, isWin);
  let spread = smoothstep(0.8, 2.5, px / min(bw, fh));   // 1: a pixel holds whole bays
  // A pixel of many rooms is their mean, and no two such pixels alike: some floors are up late. Clusters of a pixel or two, doubling with the distance.
  let lump = exp2(ceil(log2(max(px * 1.3, 0.5)))); let u = h2(floor(s / lump) * 7.13 + seed * 91.0, floor(h / lump) * 3.71 + seed * 17.0);
  far.emis = mix(cellE, meanE * (0.15 + 3.4 * u * u * u), spread);   // the factor's mean is 1
  // By day the same: the share of this pixel that is window, so that a tower kilometres off keeps its rows and columns.
  let dark = mix(select(0.0, ox * oy / (px * px), isWin), cov, spread);
  far.alb = mix(w0.alb, vec3f(0.03), dark); far.rough = mix(w0.rough, 0.15, dark * 0.8);
  let wd = 1.0 - smoothstep(0.25, 0.7, px / min(ww, 1.2));
  if (U.occ.w > 0.5) { o.alb = vec3f(0.0); o.emis = vec3f(wd, select(0.0, 1.0, isWin), sat(px / 2.0)) * 8.0; return o; }   // ?bdbg=1: window fade, window, footprint
  if (wd <= 0.0) { return far; }
  if (!isWin) { return mixSurf(far, o, wd); }
  let pr = paired;
  let wx0 = (select(bw, bw / nG, pr) - ww) * 0.5;
  let P = vec2f(select(cx, cxW, pr), cy);
  let arched = mull == 4;
  let ac = vec2f(wx0 + ww * 0.5, sill + wh - ww * 0.5);
  var inP = P.x > wx0 && P.x < wx0 + ww && P.y > sill && P.y < sill + wh;
  if (arched && P.y > ac.y) { inP = distance(P, ac) < ww * 0.5; }
  let fw = A.b.z;
  if (!inP) {
    let dx = max(wx0 - P.x, P.x - wx0 - ww); let dy = max(sill - P.y, P.y - sill - wh);
    var dd = max(dx, dy);
    if (arched && P.y > ac.y) { dd = distance(P, ac) - ww * 0.5; }
    if (dd < fw) { o.alb = rec.trim.rgb; o.rough = 0.5; o.n = N; }
    else if (dress && brick && dx < 0.09 && P.y < sill && P.y > sill - 0.11) {
      // A stone sill, its top washed lighter, a drip shadow under it.
      o.alb = vec3f(0.52, 0.5, 0.45) * (0.9 + 0.1 * vnoise(vec2f(s * 4.0, seed))) * select(1.0, 0.7, P.y < sill - 0.09); o.rough = 0.8; o.n = N;
    } else if (dress && brick && dx < 0.12 && P.y > sill + wh && P.y < sill + wh + 0.23) {
      // The lintel: a soldier course (bricks on end) after the war, a limestone block before it.
      if (eraC == 0) { o.alb = vec3f(0.55, 0.52, 0.46) * (0.92 + 0.08 * vnoise(vec2f(s * 3.0, h))); }
      else { let jx = fract(s / 0.075); o.alb = rec.wall.rgb * (0.85 + 0.25 * h2(floor(s / 0.075), seed)) * mix(1.0, 0.55, (1.0 - step(0.12, jx)) * fadeAt(0.075, px)); }
      o.rough = 0.85; o.n = N;
    }
    else if (dy < -0.02 && dx < fw + 0.38 && dx > fw + 0.03 && (flags & 1) != 0) {
      o.alb = dcol * 0.8 * (1.0 - 0.3 * fadeAt(0.06, px) * step(0.5, fract(cy / 0.06))); o.rough = 0.5; o.n = N;       // shutters
    } else if (dy > 0.0 && P.y < sill && dy < 0.35 && dx < 0.0) { o.alb *= 0.9 - 0.12 * (1.0 - dy / 0.35); }           // the stain under a sill
    return mixSurf(far, o, wd);
  }
  let vt = vec3f(dot(V, T), V.y, max(dot(V, N), 0.1));
  let P2 = P - vt.xy / vt.z * A.b.y;
  var inP2 = P2.x > wx0 && P2.x < wx0 + ww && P2.y > sill && P2.y < sill + wh;
  if (arched && P2.y > ac.y) { inP2 = distance(P2, ac) < ww * 0.5; }
  if (!inP2) { o.alb = rec.trim.rgb * 0.8; o.rough = 0.6; o.n = N; o.ao = 0.55; return mixSurf(far, o, wd); }     // the reveal
  let g = (P2 - vec2f(wx0, sill)) / vec2f(ww, wh);
  // Sash and glazing bars.
  var bar = 0.0;
  let bx = 0.022 / ww; let by = 0.022 / wh;
  if (mull == 1 && eraC == 1 && h2(seed * 13.0, 41.0) < 0.45) {
    bar = step(abs(g.x - 0.5), bx * 1.4);                                                     // a slider
  } else if (mull == 1) {
    bar = step(abs(g.y - 0.5), by * 1.4);
    if (eraC == 0 && (flags & 2) == 0 && h2(seed * 17.0, 43.0) < 0.6) { bar = max(bar, step(abs(fract(g.x * 2.0) - 0.5) - 0.5 + bx * 2.0, 0.0) * step(0.5, g.y)); }   // two over two
    if ((flags & 2) != 0) { bar = max(bar, max(step(abs(fract(g.x * 3.0 + 0.5) - 0.5), bx * 3.0 * 0.6), step(abs(fract(g.y * 4.0 + 0.5) - 0.5), by * 4.0 * 0.6))); }
  } else if (mull == 2) { bar = max(step(min(g.x, 1.0 - g.x), bx * 1.6), step(min(g.y, 1.0 - g.y), by * 1.6)); }
  else if (mull == 4) { bar = max(step(abs(g.x - 0.5), bx), step(abs(fract(g.y * 5.0) - 0.5), by * 2.0)); }
  bar *= fadeAt(0.12, px);
  if (bar > 0.5) { o.alb = select(rec.trim.rgb, vec3f(0.05), mull == 2); o.rough = 0.4; o.n = N; return mixSurf(far, o, wd); }
  // A window air conditioner in the lower sash of some flats (pre- and post-war blocks have no central air).
  if (acUnits && !forceWin && g.y < 0.36 && abs(g.x - 0.5) < 0.3 && h2(rs * 29.0, 31.0) < 0.22) {
    let gl = fract(g.y * wh / 0.025);
    o.alb = vec3f(0.56, 0.54, 0.49) * (0.85 + 0.15 * h2(rs, 33.0)) * mix(1.0, 0.65, step(0.5, gl) * step(0.12, g.y) * fadeAt(0.025, px)) * select(1.0, 0.6, g.y > 0.33);
    o.rough = 0.55; o.n = N; o.emis = vec3f(0.0); o.ao = 0.9;
    return mixSurf(far, o, wd);
  }
  let lit = roomLit(arch, seed, rs, fl);
  var room = interior(vec2f(P2.x, P2.y), vt, bw, fh - 0.3, A.b.w, rs, arch, lit);
  if (arch == 7) {          // stained glass: coloured cells, glowing when the nave is lit
    let cell = floor(vec2f(g.x * 3.0, g.y * wh / 0.3));
    let sg = vec3f(h2(cell.x + rs * 9.0, cell.y), h2(cell.x, cell.y + rs * 5.0), h2(cell.x + 3.0, cell.y + 7.0));
    room.day = sg * sg * 0.05; room.emis = sg * sg * 30.0 * lit.a;
  } else if (arch == 0 || arch == 2) {
    // Curtains drawn part of the way from the sides, or a blind part of the way down.
    let kc = h2(rs * 11.0, 14.0);
    if (kc < 0.55) {
      let wl = 0.06 + 0.3 * h2(rs * 13.0, 15.0);
      if (g.x < wl || g.x > 1.0 - wl) {
        let fab = mix(vec3f(0.62, 0.6, 0.55), vec3f(h2(rs, 16.0), h2(rs, 17.0), h2(rs, 18.0)) * 0.5 + 0.2, 0.35);
        let fold = 0.75 + 0.25 * sin(g.x * ww / 0.07 * 6.2832) * fadeAt(0.07, px);
        room.day = fab * 0.45 * fold; room.emis = fab * lit.rgb * lit.a * 0.5 * fold;
      }
    } else if (kc < 0.85) {
      let drop = 0.15 + 0.75 * h2(rs * 19.0, 20.0);
      if (g.y > 1.0 - drop) {
        let slat = 0.65 + 0.35 * step(0.5, fract(g.y * wh / 0.05)) * fadeAt(0.05, px);
        room.day = vec3f(0.6, 0.6, 0.57) * 0.5 * slat; room.emis = vec3f(0.6) * lit.rgb * lit.a * 0.35 * slat;
      }
    }
  }
  // The glass itself: a smooth dielectric over the room; each pane sits a little out of true, so the sky it mirrors breaks pane by pane.
  o.alb = room.day * select(1.0, 0.55, i32(rec.wall.w + 0.5) == 3); o.rough = 0.045; o.emis = room.emis; o.ao = 1.0; o.metal = 0.0;
  o.n = normalize(N + (T * (h2(rs * 3.0, 22.0) - 0.5) + up * (h2(rs * 5.0, 23.0) - 0.5)) * 0.025);
  return mixSurf(far, o, wd);
}

@fragment fn fs(i: VOut) -> GOut {
  let kind = i32(i.ids.x & 255u); let face = i32(i.ids.x >> 8u);
  let rec = recs[i.ids.y];
  let Ng = normalize(i.n);
  let dist = length(i.rel); let V = -i.rel / dist;
  let back = dot(Ng, V) < 0.0;
  let T = tangentOf(Ng);
  let N = select(Ng, -Ng, back);
  let px = dist * 2.0 * F.proj.y / F.res.y / max(dot(N, V), 0.25);
  let s = i.uv.x; let h = i.uv.y; let seed = rec.roof.w;
  let world = F.camPos.xyz + i.rel;
  var o = surf0(vec3f(0.4), 0.8, N);
  var matId = ${MAT.default}.0;
  if (kind == 0) {
    if (h < 0.0) {
      o.alb = vec3f(0.3, 0.295, 0.28) * (0.8 + 0.4 * fbm(vec2f(s, h) * 2.0 + seed * 7.0)); o.rough = 0.92; o.ao = 0.75 + 0.25 * sat(-h);
    } else {
      if ((i32(rec.more.z + 0.5) & 1024) != 0) { o = hangar(rec, face, s, h, i.fp.x, i.fp.y, T, N, px, seed); }
      else { let w0 = wallSurf(i32(rec.wall.w + 0.5), s, h, rec.wall.rgb, seed, px, T, N);
      o = facade(rec, face, s, h, i.fp.x, i.fp.y, T, N, V, px, w0, false); }
      if (face == 0 || face == 2) { o.ao *= mix(0.62, 1.0, smoothstep(0.0, 0.45, i.fp.y - h)); }       // under the eave
    }
  } else if (kind == 1 || kind == 6 || kind == 17) {
    if (back) { o.alb = rec.trim.rgb * 0.9; o.rough = 0.6; o.ao = 0.6; }       // the soffit
    else {
      o = roofSurf(select(i32(rec.trim.w + 0.5), 1, kind == 17), i.uv, select(i.fp.y, 1e6, kind != 1), select(rec.roof.rgb, vec3f(0.16, 0.2, 0.19), kind == 17), seed, px, N, i.fp.xz);
      // Hip lines: the cap shingles (or the hip flashing of a metal roof) along each hip, where two slopes meet.
      if (kind == 1 && (face == 8 || face == 9 || ((face == 6 || face == 7) && i.fp.z > 0.0))) {
        let hu = i.fp.x * 0.5; let ty = sat(i.uv.y / max(i.fp.y, 1e-3));
        let ru = select(0.0, i.fp.z * 0.5, face <= 7);
        let dh = abs(abs(i.uv.x - hu) - mix(hu, ru, ty)) * 0.7;
        let cw = 0.16; let k = sat((cw - dh) / max(px, 1e-3) + 0.5) * fadeAt(0.08, px * 0.5);
        let rm = i32(rec.trim.w + 0.5);
        let capc = select(rec.roof.rgb * 0.8 * (0.9 + 0.2 * h2(floor(i.uv.y / 0.2), seed)), rec.roof.rgb * 0.92, rm == 1 || rm == 5);
        o.alb = mix(o.alb, capc, k); o.rough = mix(o.rough, 0.85, k);
        o.alb *= 1.0 - 0.25 * sat((cw + 0.04 - dh) / max(px, 1e-3) + 0.5) * (1.0 - k) * fadeAt(0.08, px);   // the cap's shadow edge
      }
    }
  } else if (kind == 2 || kind == 5) {
    o.alb = rec.trim.rgb; o.rough = 0.5;
    if (kind == 2 && N.y > -0.5) { o.alb *= 0.82 + 0.18 * smoothstep(0.02, 0.06, fract(h * 4.0)); }
  } else if (kind == 3) {
    let cap = step(i.fp.y - 0.14, h);
    let b = wallSurf(1, s, h, i.col.rgb, seed, px, T, N);
    o = b; o.alb = mix(b.alb, vec3f(0.3, 0.29, 0.27), cap);
    if (N.y > 0.7) { o.alb = mix(vec3f(0.3, 0.29, 0.27), vec3f(0.02), step(distance(i.uv, i.fp.zw), min(i.fp.z, i.fp.w) * 0.55)); }
  } else if (kind == 4) {
    o.alb = vec3f(0.36, 0.355, 0.34) * (0.85 + 0.3 * fbm(world.xz * 1.7)); o.rough = 0.9;
  } else if (kind == 7) {
    if (N.y > 0.7) { o.alb = vec3f(0.42, 0.42, 0.41); o.rough = 0.4; o.metal = 0.6; }
    else {
      o = wallSurf(i32(rec.wall.w + 0.5), s, h + 3.0, rec.wall.rgb, seed, px, T, N);
      // The coping's folded metal, and the dirt that comes from under it.
      let c = sat((h - (i.fp.y - 0.14)) / px + 0.5); o.alb = mix(o.alb * (1.0 - 0.35 * smoothstep(0.5, 0.14, i.fp.y - h)), rec.trim.rgb * 0.7, c); o.rough = mix(o.rough, 0.45, c);
    }
  } else if (kind == 8) {
    // Rooftop plant: a galvanised cabinet, a fan grille on top, louvres on the sides.
    o.alb = vec3f(0.46, 0.47, 0.47) * (0.85 + 0.25 * h2(seed * 9.0, f32(face))); o.rough = 0.5; o.metal = 0.5;
    if (N.y > 0.7) { let r = distance(i.uv, i.fp.zw) / min(i.fp.z, i.fp.w); if (r < 0.7) { o.alb = vec3f(0.06) + 0.1 * step(0.5, fract(r * 9.0)) * fadeAt(0.15, px); o.metal = 0.0; } }
    else if (h > 0.2 * i.fp.y && h < 0.8 * i.fp.y && s > 0.15 && s < i.fp.x - 0.15) { o.alb *= 0.45 + 0.4 * step(0.5, fract(h / 0.06)) * fadeAt(0.06, px); }
  } else if (kind == 9) {
    o.alb = vec3f(0.035, 0.04, 0.045); o.rough = 0.06;
    o.emis = vec3f(0.92, 0.96, 1.0) * 45.0 * step(h2(seed * 733.0, 3.0), litShare(i32(rec.misc.x + 0.5), seed));
    if (N.y < 0.7) { o.alb = vec3f(0.4); o.rough = 0.5; o.emis = vec3f(0.0); }
  } else if (kind == 10) {
    o = wallSurf(i32(rec.wall.w + 0.5), s, h + 3.0, i.col.rgb, seed, px, T, N);
    if (N.y > 0.7) { o.alb = vec3f(0.25); }
  } else if (kind == 11) {
    o.alb = i.col.rgb; o.rough = 0.4; o.coat = 1.0; o.metal = 0.3;
    if (N.y < -0.5) { o.alb = vec3f(0.02); o.coat = 0.0; }
  } else if (kind == 12) {
    o.alb = vec3f(0.02, 0.022, 0.025); o.rough = 0.05;
    if (N.y > 0.9) { o.alb = i.col.rgb; o.rough = 0.4; o.coat = 1.0; o.metal = 0.3; }
  } else if (kind == 13) {
    o.alb = vec3f(0.015); o.rough = 0.9; o.cut = 0.7;
  } else if (kind == 14) {
    let w0 = wallSurf(i32(rec.wall.w + 0.5), s, h, rec.wall.rgb, seed, px, T, N);
    o = w0;
    if (N.y < 0.5 && face >= 2) { o = facade(rec, 9, s, h, i.fp.x, i.fp.y, T, N, V, px, w0, true); }
  } else if (kind == 15) {
    o.alb = vec3f(0.7, 0.68, 0.6); o.rough = 0.3;
    o.emis = vec3f(1.0, 0.7, 0.42) * 2600.0 * step(h2(seed * 91.0, 31.0), 0.75) * smoothstep(0.05, 0.3, U.occ.x - h2(seed * 311.0, 9.0) * 0.4);
  } else if (kind == 18) {
    o.alb = i.col.rgb; o.rough = 0.05; matId = ${MAT.water}.0;
  } else if (kind == 20) {
    let cell = step(0.04, fract(i.uv.x / 1.0)) * step(0.04, fract(i.uv.y / 1.65));
    o.alb = mix(vec3f(0.5), vec3f(0.012, 0.016, 0.035), cell * fadeAt(0.5, px) + (1.0 - fadeAt(0.5, px)) * 0.92); o.rough = 0.12;
  } else {
    o.alb = i.col.rgb;
  }
  var albedo = clamp(o.alb, vec3f(0.0), vec3f(0.95)); var param = 0.0;
  let Lm = max(o.emis.r, max(o.emis.g, o.emis.b));
  if (Lm > 0.05) {
    // MAT.emissive adds albedo x luminance: give the albedo the light's hue at the surface's own brightness.
    let a = clamp(luma(albedo), 0.06, 0.5);
    albedo = mix(albedo, o.emis / Lm * a, sat(Lm / 4.0));
    param = sqrt(min(Lm / max(albedo.r, max(albedo.g, albedo.b)) / 4000.0, 1.0)); matId = ${MAT.emissive}.0;
  } else if (o.coat > 0.0) { matId = ${MAT.clearcoat}.0; param = o.coat; }
  var g: GOut;
  g.albedo = vec4f(albedo, o.rough);
  g.normal = vec4f(normalize(o.n), matId);
  g.mat = vec4f(o.metal, o.ao, param, o.cut);
  g.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return g;
}
`;

export const BUILDING_WGSL = HEAD + VS + FS;
export const WGSL = { building: BUILDING_WGSL };
