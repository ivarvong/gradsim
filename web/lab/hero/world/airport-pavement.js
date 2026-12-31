// Airport pavement and paint as their own surface: a mesh over the paved outline (FAA airport-mapping polygons), a
// few centimetres above the terrain, shaded by a procedural material evaluated in world space (nothing tiles: the
// aggregate is the only periodic thing, every 8 m, under tone, cracks and stains that are not).
//
// DATA (drives the look, whatever the airport): the paved outline and its polygons' kinds and names (runway, taxiway,
// apron, stopway), NASR surface (ASPH/CONC) and condition (GOOD/FAIR/...: crack and sealant density, binder age),
// runway frames, thresholds, marking category (rubber where aircraft touch down), FAA marking layout (aids.js,
// AC 150/5340-1M) as a signed distance field per runway, taxiway centrelines (wheel tracks) and holding positions.
// MODELLED from specifications: saw-cut grooves 1/4 in at 1-1/2 in centres, not within 10 ft of the edge (FAA P-621);
// 25 ft paving lanes; 20 ft concrete slabs with sealed joints.
// ILLUSTRATIVE (procedural, placed by rule): individual stones, cracks, sealant, patches, stains, rubber streaks, the
// ravelled edge, puddles. RULE where the data is silent: aprons are concrete unless named for general-aviation
// parking or tie-downs (asphalt); taxiways and shoulders take the asphalt of the longest runway.
//
// Wet (shared.env.wet, puddles): darker, a smooth film (roughness down, F0 of water), water standing in the grooves
// and in the low spots of a slow height field. Paint: glass beads are written to the g-buffer's `param` on
// MAT.default (lamps.js adds the retroreflected lobe for every lamp); for the frame's one light the lobe is folded
// into the albedo towards the antisolar direction (FAKED: capped at albedo 1).
import { bytes as early, json as earlyJson } from "../../../files.js";
import { shader, tex, mipCount } from "../gpu.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { signedDistance } from "../../../airport.js";
import { MAX_RUNWAYS, PAINT_SPEC, drawnRunways, pavementHeights, pavementNumbers, sdfOf } from "./airport-pavement-made.js";
import { rnd } from "./airport-data.js";
import { GRAIN_WGSL } from "./ground-detail.js";

const FT = 0.3048;
export { pavementHeights };
export const MAX_POLY = 254;
/** Paint colours by id (linear albedo, weathered): white, yellow (FED-STD-595 33538), black, red, green, blue. */
export const PAINT = { white: 0, yellow: 1, black: 2, red: 3, green: 4, blue: 5 };

const PAVE_WGSL = FRAME_WGSL + GBUF_WGSL + GRAIN_WGSL + /* wgsl */`
struct Rwy {
  a: vec4f,   // origin x, z; axis x, z
  b: vec4f,   // length m, half width m, W metres per runway metre, paint layer
  c: vec4f,   // displaced threshold of the first end m, of the second, distress 0..1, concrete 0/1
  d: vec4f,   // paint: 1 / (ds w), 1 / (dc h), u offset, v offset
  e: vec4f,   // rubber at the first end 0..1, at the second, grooved 0/1, paint wear 0..1
}
struct Pav {
  field: vec4f,   // x0, z0, 1 / texel, band m
  size: vec4f,    // w, h, runway count, time s
  env: vec4f,     // wet, puddles, retro on, debug
  cam: vec4f,     // camera position modulo 8 m (x, z), lift m, lift per metre of distance
  paint: vec4f,   // paint texel along m, across m, sdf band m, base age 0..1
  naip: vec4f,    // photograph maps present 0/1, slab polygons, -, -
  rwy: array<Rwy, ${MAX_RUNWAYS}>,
  // Per pavement polygon (mapB.g = its index): joint direction cos, sin, spacing along, across (m); phase along,
  // across (m), measured 0/1, polygon tone jitter.
  slab: array<vec4f, ${2 * MAX_POLY}>,
}
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> P: Pav;
@group(1) @binding(1) var mapA: texture_2d<f32>;   // r outline sdf, g apron sdf, b wheel tracks, a oil
@group(1) @binding(2) var mapB: texture_2d<f32>;   // r tone, g polygon index / 255, b surface (0 asphalt, 0.5 apron asphalt, 1 concrete), a distress
@group(1) @binding(6) var mapC: texture_2d<f32>;   // the photograph (bake/world_apron.py): r concrete, g tone (0.5 = 1), b evidence
@group(1) @binding(3) var paintT: texture_2d_array<f32>;   // r sdf, g coverage
@group(1) @binding(4) var linS: sampler;
@group(1) @binding(5) var anisoS: sampler;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) world: vec3f,
  @location(3) slope: vec2f,
  @location(4) line: vec4f,                        // ribbons: across m, along m, half width m, kind
  @location(5) @interpolate(flat) style: vec4f,    // ribbons: dash on m, dash period m, colour id, outline m
}
fn emit(p: vec3f, slope: vec2f, extra: f32) -> VOut {
  var o: VOut;
  var world = p;
  let dc = length(world.xz - F.camPos.xz);
  world.y += P.cam.z + P.cam.w * dc + extra;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.world = world; o.slope = slope;
  return o;
}
@vertex fn vs(@location(0) p: vec3f, @location(1) slope: vec2f) -> VOut {
  var o = emit(p, slope, 0.0);
  o.line = vec4f(0.0); o.style = vec4f(0.0);
  return o;
}
@vertex fn vsLine(@location(0) p: vec3f, @location(1) slope: vec2f, @location(2) line: vec4f, @location(3) style: vec4f) -> VOut {
  var o = emit(p, slope, 0.004);
  o.line = line; o.style = style;
  return o;
}

// ---- noise that repeats every 'per' lattice cells (the aggregate rides the camera: see P.cam) ----
fn wrapP(q: vec2f, per: f32) -> vec2f { return q - floor(q / per) * per; }
fn vnP(p: vec2f, per: f32) -> f32 {
  let i = floor(p); let f = p - i; let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(wrapP(i, per)), hash21(wrapP(i + vec2f(1.0, 0.0), per)), u.x), mix(hash21(wrapP(i + vec2f(0.0, 1.0), per)), hash21(wrapP(i + vec2f(1.0, 1.0), per)), u.x), u.y);
}
struct Cell { f1: f32, f2: f32, id: f32, dv: vec2f }
fn cellP(p: vec2f, per: f32) -> Cell {
  let i = floor(p); let f = p - i;
  var c: Cell; c.f1 = 8.0; c.f2 = 8.0; c.id = 0.0; c.dv = vec2f(0.0);
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let g = vec2f(f32(x), f32(y));
    let w = wrapP(i + g, per);
    let r = g + hash22(w + 0.5) - f; let d = dot(r, r);
    if (d < c.f1) { c.f2 = c.f1; c.f1 = d; c.dv = r; c.id = hash21(w + 17.3); } else if (d < c.f2) { c.f2 = d; }
  } }
  c.f1 = sqrt(c.f1); c.f2 = sqrt(c.f2);
  return c;
}
/** Coverage of a pixel of footprint fp by a line of width w whose centre is e away (all metres). */
fn lineCov(e: f32, w: f32, fp: f32) -> f32 { return sat((w * 0.5 + fp * 0.5 - e) / max(fp, 1e-5)) * min(1.0, w / max(fp, 1e-5) + 0.0) ; }
/** The share of a pixel, f metres across the line, that a line w wide covers when its centre is e away: exact for a box. */
fn boxLine(e: f32, w: f32, f: f32) -> f32 { let g = max(f, 1e-5); return max(0.0, min(e + 0.5 * g, 0.5 * w) - max(e - 0.5 * g, -0.5 * w)) / g; }
/** Box-filtered pulse train: fraction of [x - f/2, x + f/2] inside pulses of 'width' every 'period'. */
fn pulseInt(t: f32, period: f32, width: f32) -> f32 { let k = floor(t / period); return k * width + clamp(t - k * period, 0.0, width); }
fn pulseCover(x: f32, f: f32, period: f32, width: f32) -> f32 {
  let ff = max(f, 1e-5);
  return (pulseInt(x + ff * 0.5, period, width) - pulseInt(x - ff * 0.5, period, width)) / ff;
}

struct Surf {
  albedo: vec3f, rough: f32,
  slope: vec2f,        // detail slope added to the mesh's (dh/dx, dh/dz)
  h: f32,              // micro height 0..1 (stone tops 1)
  ao: f32,
  film: f32,           // water film 0..1
  bead: f32,           // retroreflective beads 0..1
  wearP: f32,          // how worn paint is here 0..1
  rubber: f32,
  edge: f32,           // signed metres to the ravelled edge (negative on pavement)
  micro: f32,          // how much of the micro detail is resolved 0..1
  concrete: f32,
  tar: f32,            // sealant over a runway's joints and cracks (paint older than it is under it)
  grain: vec2f,        // the finest grain a pixel holds (viewGrain), its amplitude for pavement
  crack: f32,          // an open crack: paint broke with the mat, and shows it too
  run: vec2f,          // metres along and across the runway (elsewhere x, z): the way wheels, pavers and sweepers go
}
/** A line that runs along r, e metres off it: how a crack in asphalt wanders, a metre, a hand and a stone at a time. */
fn wander(r: f32, id: f32) -> f32 {
  return 1.5 * (vnoise(vec2f(r * 0.17, id * 3.3)) - 0.5) + 0.30 * (vnoise(vec2f(r * 1.1, id * 7.1)) - 0.5) + 0.05 * (vnoise(vec2f(r * 9.0, id + 0.5)) - 0.5);
}
/** x: open crack, y: the band poured over it. e: metres from its middle; f: the pixel's reach across it; got: where it is; tar: where it was sealed. */
fn crackOf(r: f32, e: f32, id: f32, f: f32, got: f32, tar: f32) -> vec2f {
  let n = vnoise(vec2f(r * 2.6, id * 1.9)); let a = vnoise(vec2f(r * 0.7, id * 4.7));
  // Open: 3 to 40 mm, wider where the lips have broken away. Sealed: overbanded 6 to 12 cm by hand, and split again along its middle here and there.
  let open = boxLine(e + 0.05 * (n - 0.5) * a, 0.003 + 0.060 * a * n * n, f) * got;
  let band = boxLine(e + 0.012 * (n - 0.5), 0.060 + 0.035 * a + 0.025 * n, f) * got * tar;
  return vec2f(open * mix(1.0, step(0.62, a), tar), band);
}

fn pavement(world: vec3f, gx: vec2f, gy: vec2f) -> Surf {
  var s: Surf;
  let xz = world.xz;
  let fpMax = max(length(gx), length(gy)); let fpMin = min(length(gx), length(gy));
  let fp = sqrt(fpMax * max(fpMin, 1e-6)) * 1.4;
  let muv = ((xz - P.field.xy) * P.field.z + 0.5) / P.size.xy;
  let A = textureSampleLevel(mapA, linS, muv, 0.0);
  let B = textureSampleLevel(mapB, linS, muv, 0.0);
  let Bn = textureLoad(mapB, clamp(vec2i((xz - P.field.xy) * P.field.z + 0.5), vec2i(0), vec2i(P.size.xy) - 1), 0);
  let m = (xz - F.camPos.xz) + P.cam.xy;            // aggregate coordinates: precise near the eye, period 8 m

  // ---- the ravelled edge ----
  let dOut = (A.r - 0.5) * 2.0 * P.field.w;
  // (Each scale goes to its mean before it is finer than the pixel: a taxiway's far edge drew as a row of dashes.)
  let en = (vnoise(xz * 0.55) - 0.5) * 0.85 * (1.0 - smoothstep(0.5, 1.6, fpMax)) + (vnoise(xz * 3.1) - 0.5) * 0.42 * (1.0 - smoothstep(0.1, 0.3, fpMax)) + (vnoise(xz * 17.0) - 0.5) * 0.05 * (1.0 - smoothstep(0.02, 0.06, fpMax));
  s.edge = dOut + 0.30 + en;
  let ravel = smoothstep(-0.45, 0.0, s.edge);         // 0 sound pavement, 1 the broken rim

  // ---- which pavement ----
  s.tar = 0.0;
  var onRwy = -1; var rs = 0.0; var rc = 0.0;
  let nR = i32(P.size.z);
  for (var k = 0; k < nR; k++) {
    let R = P.rwy[k];
    let d = xz - R.a.xy;
    let sk = dot(d, R.a.zw) / R.b.z; let ck = dot(d, vec2f(-R.a.w, R.a.z));
    if (onRwy < 0 && sk >= 0.0 && sk <= R.b.x && abs(ck) <= R.b.y) { onRwy = k; rs = sk; rc = ck; }
  }
  let dApron = (A.g - 0.5) * 2.0 * P.field.w;
  let apron = onRwy < 0 && dApron < 0.0;
  var concrete = apron && Bn.b > 0.75;
  var distress = B.a;

  // ---- the slab grid of this polygon: joint direction, spacing and phase (MEASURED from the photograph's joints
  // where it shows them: bake/world_apron.py; else the polygon's longest edge and FAA AC 150/5320-6G spacing) ----
  let pid = min(i32(Bn.g * 255.0 + 0.5), ${MAX_POLY - 1});
  let S0 = P.slab[pid * 2]; let S1 = P.slab[pid * 2 + 1];
  let su = S0.xy; let sv = vec2f(-S0.y, S0.x); let SP = max(S0.zw, vec2f(2.0));
  let uvS = vec2f(dot(xz, su), dot(xz, sv)) - S1.xy;
  let slabS = floor(uvS / SP);
  let ctrR = (slabS + 0.5) * SP + S1.xy;
  let ctrW = su * ctrR.x + sv * ctrR.y;                  // the slab's centre in W (x, z)
  // The photograph: concrete or asphalt decided at the slab's centre (so the line between them runs along joints),
  // its tone there (a replaced or a stained slab) and at this point (wear lanes, patches within a slab).
  var C = vec4f(0.0, 0.5, 0.0, 0.0); var Cs = C;
  if (P.naip.x > 0.5) {
    C = textureSampleLevel(mapC, linS, muv, 0.0);
    Cs = textureSampleLevel(mapC, linS, ((ctrW - P.field.xy) * P.field.z + 0.5) / P.size.xy, 0.0);
    if (onRwy < 0) {
      if (Cs.b > 0.25) { concrete = Cs.r > 0.5; } else if (C.b > 0.25) { concrete = C.r > 0.5; }
    }
  }
  let toneP = clamp(1.0 + (C.g - 0.5) * 2.0, 0.7, 1.3);
  let toneS = clamp(1.0 + (Cs.g - 0.5) * 2.0, 0.7, 1.3);
  var grooved = false;
  var R0: Rwy;
  if (onRwy >= 0) { R0 = P.rwy[onRwy]; concrete = R0.c.w > 0.5; distress = R0.c.z; grooved = R0.e.z > 0.5 && abs(rc) < R0.b.y - 3.05; }
  s.concrete = select(0.0, 1.0, concrete);
  // The pixel's reach along the runway and across it: from the seat ten to fifty times apart, so each line is filtered by its own.
  var fs = fpMax; var fc = fpMax;
  if (onRwy >= 0) { let rt = vec2f(-R0.a.w, R0.a.z); fs = abs(dot(gx, R0.a.zw)) + abs(dot(gy, R0.a.zw)); fc = abs(dot(gx, rt)) + abs(dot(gy, rt)); }

  // Age: the polygon's own (tone), drifting over tens of metres.
  let big = vnoise(xz / 31.0) * 0.6 + vnoise(xz / 7.3) * 0.4;
  var age = sat(P.paint.w + (B.r - 0.5) * 0.5 + (big - 0.5) * 0.35 + distress * 0.25);
  let mott = vnoise(xz * 1.3) * 0.4 + vnoise(xz * 0.23) * 0.6;
  let wheel = A.b;

  var albedo: vec3f; var rough: f32; var slope = vec2f(0.0); var h = 0.5; var ao = 1.0;
  let kMicro = 1.0 - smoothstep(0.35, 1.3, fp * 120.0);
  s.micro = kMicro;
  // Beyond the stones, their sum. n stones in a pixel leave 1/sqrt(n) of one stone's contrast if they lie at random; they clump, and pits and
  // stains with them, so it falls slower: n^-0.22 (CHOSEN against photographs of runways from 3 to 60 m, tools/realism).
  // Its cells are a pixel across, not three (a grain that is interpolated over three reads as worms), and most of it is quiet: a few stones
  // are pale, a few dark.
  let gr = viewGrain(xz, xz - F.camPos.xz, 0.58 * gx, 0.58 * gy, 0.003);
  s.grain = vec2f(gr.x * (0.45 + 0.42 * abs(gr.x)), 0.15 * pow(gr.y, -0.22) * (1.0 - 0.7 * kMicro));
  s.crack = 0.0; s.run = xz;
  if (onRwy >= 0) { s.run = vec2f(rs, rc); }

  if (!concrete) {
    // ---- asphalt: stones in binder ----
    let binder = mix(0.032, 0.105, age) * vec3f(1.0, 0.99, 0.97);
    let expose = mix(0.12, 0.95, age);
    let meanStone = vec3f(0.262, 0.257, 0.245);
    albedo = mix(binder, meanStone, 0.60 * expose);
    rough = mix(0.62, 0.80, age);
    if (kMicro > 0.0) {
      // Stones of 6-10 mm: a mix's coarsest (3/4 in, FAA P-401) lie mostly under the mat, and four cells in ten show only binder and fines (CHOSEN by
      // eye against photographs: with a stone in every cell the mat read as cobbles).
      let c = cellP(m * 120.0, 960.0);
      let bare = smoothstep(0.30, 0.45, fract(c.id * 3.77));
      let stone = smoothstep(0.02, 0.35, c.f2 - c.f1) * bare * (0.55 + 0.45 * fract(c.id * 19.1));
      let dome = stone * sat(1.0 - 1.5 * c.f1 * c.f1);
      var sc = vec3f(0.13 + 0.26 * c.id * c.id + 0.07 * c.id) * mix(vec3f(1.0), vec3f(1.10, 1.0, 0.84), sat(fract(c.id * 7.31) * 2.0 - 1.0));
      sc = mix(meanStone, sc, 0.5) * mix(0.62, 1.0, smoothstep(0.3, 0.9, fract(c.id * 7.7)));   // most are dull: all of them bright was a spill of white discs
                                                           // mostly still coated in binder
      if (fract(c.id * 13.7) > 0.93) { sc = vec3f(0.50, 0.49, 0.45); }                    // a quartz chip
      if (fract(c.id * 5.3) < 0.10) { sc = vec3f(0.055, 0.055, 0.06); }                   // trap rock
      let grit = vnP(m * 410.0, 3280.0);
      let am = mix(binder * (0.9 + 0.8 * grit) + 0.02 * expose, sc * (0.9 + 0.2 * grit), stone * mix(expose * 0.55, expose, sat(dome * 1.6)));
      // The mat's mean is the far tone's, so that no ring shows where the stones fade out.
      albedo = mix(albedo, am * 1.18, kMicro);
      slope += 0.5 * stone * c.dv * kMicro * mix(0.6, 1.0, age);
      h = mix(0.5, dome, kMicro);
      ao = mix(1.0, 0.72 + 0.28 * sat(dome * 1.5), kMicro);
    }
    albedo *= 1.0 + s.grain.x * s.grain.y;
    // (No blotches a hand wide: a mat is even at that scale, and what varies over metres has a cause: lanes, wheels, stains, patches, below.)
    albedo *= 0.92 + 0.16 * mott;
    rough += (mott - 0.5) * 0.10;
    // The photograph's tone (seal-coated and patched areas, wheel lanes): its contrast, stretched a little (NAIP's
    // haze and 0.6 m pixels flatten it), never past +-35 %.
    albedo *= clamp(pow(toneP, 1.6), 0.65, 1.35);

    // Paving lanes (longitudinal joints) on runways: a tone step per lane and the joint itself.
    if (onRwy >= 0) {
      let lane = rc / ${(25 * FT).toFixed(3)} + 0.5;
      let lt = hash21(vec2f(floor(lane), f32(onRwy) * 13.0 + 3.0));
      albedo *= 0.92 + 0.16 * lt;
      // The paver's own streaks along the lane, and the darker, tighter centre where every aircraft rolls.
      let streakP = vnoise(vec2f(rs / 70.0, rc / 0.9)) * 0.6 + vnoise(vec2f(rs / 17.0, rc / 0.33 + 5.0)) * 0.4;
      albedo *= 0.86 + 0.28 * streakP;
      let centre = exp(-rc * rc / 30.0);
      albedo *= 1.0 - 0.14 * centre; rough -= 0.08 * centre;
      // The joint between two lanes opens first (it was the cold edge of the mat) and is sealed: a band of bitumen 5-13 cm wide,
      // poured by hand, so it wanders and swells, breaks off where the joint still holds, and shines a little.
      let ln = floor(lane + 0.5); let run = vnoise(vec2f(rs / 23.0, ln * 5.3)); let hand = vnoise(vec2f(rs * 0.8, ln * 3.1)); let hand2 = vnoise(vec2f(rs * 4.3, ln * 7.7));
      let ej = (lane - ln) * ${(25 * FT).toFixed(3)} + 0.10 * (vnoise(vec2f(rs * 0.21, ln)) - 0.5) + 0.03 * (hand2 - 0.5);
      let tar = smoothstep(0.70 - 0.5 * distress, 0.78 - 0.5 * distress, run);
      let j = max(boxLine(ej, 0.012 + 0.012 * hand, fc) * (1.0 - tar), 0.0);
      let jt = boxLine(ej, 0.045 + 0.085 * hand * (0.6 + 0.8 * hand2), fc) * tar;
      albedo = mix(albedo, vec3f(0.022), j * 0.85); h = mix(h, 0.0, j);
      // Cracks across the runway, every 14-30 m, where the mat shrank in the cold: wandering, part sealed, some short of the edge, some forked.
      let P1 = 22.0; let n1 = floor(rs / P1); let hc = hash22(vec2f(n1, f32(onRwy) + 5.0));
      let e1 = rs - (n1 + 0.2 + 0.6 * hc.x) * P1 - wander(rc, n1);
      let got = step(hc.y, 0.55 + 0.8 * distress) * smoothstep(0.30, 0.36, vnoise(vec2f(rc * 0.11, n1 * 9.7)) + 0.25 * distress);
      let tar1 = smoothstep(0.45, 0.5, vnoise(vec2f(rc * 0.13 + 40.0, n1 * 2.3)) + 0.5 * distress);
      var ck = crackOf(rc, e1, n1, fs, got, tar1);
      let r0 = (hc.x - 0.5) * 24.0; let rb = (rc - r0) * select(-1.0, 1.0, hc.y > 0.4); let long1 = 2.0 + 5.0 * hc.x;     // the fork: off at 35 degrees, thinning out
      if (rb > 0.0 && rb < long1) {
        let eb = e1 - (hc.y - 0.5) * 4.0 * (rb * 0.4 + 0.25 * (vnoise(vec2f(rb * 1.7, n1)) - 0.5));
        ck = max(ck, crackOf(rc + 9.0, eb, n1 + 0.5, fs, got * smoothstep(0.0, 0.4, long1 - rb), tar1 * step(0.6, hc.x)));
      }
      // Between them shorter ones, a lane or two long, never sealed; and along the lanes, where the paver's screed left a seam, longer ones.
      let P2 = 7.3; let n2 = floor(rs / P2); let h2c = hash22(vec2f(n2 + 31.0, floor(rc / 9.7) + f32(onRwy) * 7.0)); let u2 = fract(rc / 9.7);
      if (h2c.x < 0.22 + 0.5 * distress) {
        let ends = smoothstep(0.0, 0.08, u2 - 0.5 * h2c.y) * smoothstep(0.0, 0.08, 0.6 + 0.4 * h2c.x - u2);
        ck = max(ck, crackOf(rc, rs - (n2 + 0.3 + 0.4 * h2c.y) * P2 - 0.6 * wander(rc, n2 + 77.0), n2 + 77.0, fs, ends, 0.0));
      }
      let P3 = 3.81; let n3 = floor(rc / P3); let seg = floor(rs / 41.0 + 0.37 * n3); let h3c = hash22(vec2f(n3 + 11.0, seg)); let u3 = fract(rs / 41.0 + 0.37 * n3);
      if (h3c.x < 0.20 + 0.6 * distress) {
        let ends = smoothstep(0.0, 0.05, u3 - 0.4 * h3c.y) * smoothstep(0.0, 0.05, 0.55 + 0.4 * h3c.x - u3);
        ck = max(ck, crackOf(rs, rc - (n3 + 0.35 + 0.3 * h3c.y) * P3 - 0.35 * wander(rs, n3 + 5.0 + seg), n3 + seg, fc, ends, step(0.55, h3c.y)));
      }
      let kt = ck.y; s.crack = max(ck.x, j);
      albedo = mix(albedo, vec3f(0.016), ck.x * 0.9 * (1.0 - 0.3 * kt)); h = mix(h, 0.0, ck.x);
      s.tar = max(jt, kt);
      albedo = mix(albedo, vec3f(0.030, 0.030, 0.032), s.tar * 0.9); rough = mix(rough, 0.64, s.tar); slope *= 1.0 - 0.6 * s.tar; h = mix(h, 0.75, s.tar);
    }

    // Cracks (block cracking follows large cells; the old ones are sealed with rubberised bitumen: tar snakes).
    if (fp < 0.25 && onRwy < 0) {
      let wq = xz + (vec2f(vnoise(xz * 0.9), vnoise(xz * 0.9 + 31.0)) - 0.5) * 0.9;
      let cc = cellP(wq / 4.6, 4096.0);
      let ec = (cc.f2 - cc.f1) * 0.5 * 4.6;
      let there = smoothstep(1.02 - distress * 0.95, 1.12 - distress * 0.95, vnoise(xz / 19.0) * 0.55 + cc.id * 0.45 + ravel * 0.3);
      let cr = lineCov(ec, 0.005 + 0.007 * vnoise(xz * 2.3), fp) * there;
      albedo = mix(albedo, vec3f(0.018), cr * 0.92); h = mix(h, 0.0, cr); ao *= 1.0 - 0.5 * cr;
      let wq2 = xz + (vec2f(vnoise(xz * 0.45 + 5.0), vnoise(xz * 0.45 + 77.0)) - 0.5) * 2.2;
      let sc2 = cellP(wq2 / 12.5, 4096.0);
      let es = (sc2.f2 - sc2.f1) * 0.5 * 12.5;
      let sealed = smoothstep(0.95 - distress * 0.8, 1.05 - distress * 0.8, vnoise(xz / 47.0 + 9.0) * 0.5 + sc2.id * 0.5);
      let sw = 0.055 + 0.035 * vnoise(xz * 1.7 + 3.0);
      // Faded in over the last fifth of the range (it popped at fp = 0.25), and only satin: at 0.42 rough and flattened,
      // a lone sealed crack mirrored the low sun as a bright squiggle across the dark apron (round m01 rwy).
      let sl = lineCov(es, sw, fp) * sealed * smoothstep(0.25, 0.2, fp);
      albedo = mix(albedo, vec3f(0.024, 0.024, 0.026), sl);
      rough = mix(rough, 0.62, sl); slope *= 1.0 - 0.4 * sl; h = mix(h, 0.75, sl); ao = mix(ao, 1.0, sl);
    } else if (onRwy < 0) {
      albedo *= 1.0 - 0.04 * distress;
    }
    // What was spilt, scraped or dropped: one in three cells of 5 m x 1.7 m, drawn out along the traffic, pale (scraped, dust) or dark (oil, fuel).
    {
      let pq = s.run / vec2f(5.0, 1.7); let pc = floor(pq); let ph = hash22(pc + 7.0);
      if (ph.x < 0.33) {
        let dq = (fract(pq) - 0.5 - 0.25 * (vec2f(ph.y, fract(ph.y * 17.0)) - 0.5)) * vec2f(5.0, 1.7);
        let rad = 0.14 + 0.5 * ph.y * ph.y; let k = length(dq * vec2f(0.45, 1.0)) / rad + 0.7 * (vnoise(xz * 4.7) - 0.5) + 0.3 * (vnoise(xz * 19.0) - 0.5) * (1.0 - smoothstep(0.02, 0.05, fp));
        albedo *= 1.0 + (1.0 - smoothstep(0.55, 1.05, k)) * select(-0.42, 0.30, ph.x < 0.12) * (0.4 + 0.6 * fract(ph.y * 7.0));
      }
    }
    // Patch repairs: rectangles of newer mix along the paving direction.
    {
      var pu = xz;
      if (onRwy >= 0) { pu = vec2f(rs, rc); }
      let cell = floor(pu / vec2f(46.0, 9.0));
      let hsh = hash22(cell + 91.0);
      if (hsh.x < 0.06 + distress * 0.5) {
        let q = pu / vec2f(46.0, 9.0) - cell;
        let half = vec2f(0.05 + 0.20 * hsh.y, 0.18 + 0.25 * fract(hsh.y * 9.1));
        let ctr = vec2f(0.3 + 0.4 * fract(hsh.x * 31.0), 0.5);
        let dq = (abs(q - ctr) - half) * vec2f(46.0, 9.0);
        let dR = max(dq.x, dq.y);
        let inP = sat(0.5 - dR / max(fp, 1e-4));
        albedo = mix(albedo, albedo * mix(0.55, 0.8, hsh.y), inP);
        let seam = lineCov(abs(dR), 0.03, fp);
        albedo = mix(albedo, vec3f(0.022), seam * 0.8); rough = mix(rough, 0.5, seam * 0.7);
      }
    }
    // Tyre-polished wheel paths on taxiways: stones worn smooth and a little darker.
    albedo *= 1.0 - 0.10 * wheel; rough -= 0.10 * wheel;
  } else {
    // ---- concrete: slabs with sealed joints, a broom finish, sand in paste ----
    var uv = uvS; var SL = SP;
    var mu = vec2f(dot(m, su), dot(m, sv));
    if (onRwy >= 0) { uv = vec2f(rs, rc); SL = vec2f(${(20 * FT).toFixed(3)}); mu = vec2f(dot(m, R0.a.zw), dot(m, vec2f(-R0.a.w, R0.a.z))); }
    let ax = select(su, R0.a.zw, onRwy >= 0);
    let sl = uv / SL; let slab = floor(sl); let fr = fract(sl);
    let q = (0.5 - abs(fr - 0.5)) * SL;                       // metres to the nearest joint, per axis
    let ej = min(q.x, q.y);
    let hs = hash22(slab + 3.0 + f32(pid) * 17.0);
    let hs2 = hash22(slab * 1.7 + 41.0 + f32(pid) * 5.0);
    // The joint this point is nearest: its line, the slab edge along it, so each edge has its own sealant history.
    let alongX = q.x < q.y;
    let jLine = select(slab.y + step(0.5, fr.y), slab.x + step(0.5, fr.x), alongX);
    let jAlong = select(uv.x, uv.y, alongX);
    let jSeg = select(slab.x, slab.y, alongX);
    let jh = hash22(vec2f(jLine * 3.17 + select(0.0, 57.0, alongX) + f32(pid) * 0.37, jSeg));
    // Per slab: its age and tone (the photograph's at its centre: replaced slabs are lighter, the oldest darker),
    // a few percent of the slab's own besides.
    let repl = sat((toneS - 1.035) * 25.0) * step(0.25, hs2.x) + step(0.985, hs2.y);    // a replaced slab: new, clean
    let sAge = sat(age + (hs.x - 0.5) * 0.25 - 0.5 * repl);
    let paste = mix(vec3f(0.37, 0.355, 0.33), vec3f(0.27, 0.265, 0.25), sAge) * (0.94 + 0.12 * hs.x);
    albedo = paste * (0.88 + 0.24 * mott) * clamp(pow(toneS, 1.6) * pow(toneP / toneS, 1.2), 0.65, 1.35);
    albedo = mix(albedo, albedo * vec3f(1.05, 1.04, 1.0), repl * 0.6);                    // new paste, a little warmer
    rough = 0.82;
    if (kMicro > 0.0) {
      let broom = vnP(vec2f(mu.x * 14.0, mu.y * 520.0), 112.0);
      let sand = vnP(m * 330.0, 2640.0);
      let c = cellP(m * 60.0, 480.0);
      // Exposed aggregate where the paste has worn (old slabs, wheel paths); pop-outs on the oldest.
      let chip = smoothstep(0.30, 0.38, c.f2 - c.f1) * step(mix(0.82, 0.62, sAge), c.id) * (0.4 + 0.6 * sAge + 0.5 * wheel);
      albedo = mix(albedo, albedo * (0.82 + 0.36 * sand) * (0.92 + 0.16 * broom * (1.0 - wheel * 0.7)), kMicro);
      albedo = mix(albedo, vec3f(0.15 + 0.25 * fract(c.id * 9.7)) * vec3f(1.05, 1.0, 0.9), chip * kMicro * 0.8);
      slope += (vec2f(-ax.y, ax.x) * (broom - 0.5) * 0.5 * (1.0 - wheel * 0.7) + (vec2f(sand, vnP(m * 330.0 + 19.0, 2640.0)) - 0.5) * 0.25) * kMicro;
      h = mix(0.5, 0.5 + 0.3 * (broom - 0.5) + 0.4 * chip, kMicro);
    }
    // Joints (saw cut 10-13 mm). Each slab edge has its own state (FAA P-604 joint sealing; what an apron's sealant
    // looks like after years of jet blast and sun): intact hot-pour flush with the surface, hot-pour OVERBANDED 40-60 mm
    // wide over the arris, or failed: the sealant gone, a dark gap with grit in it, the arris spalled in places.
    let st = jh.x;
    let wJ = 0.012 + 0.003 * jh.y;
    let over = select(0.0, 0.04 + 0.025 * jh.y, st > 0.78) * (0.75 + 0.5 * vnoise(vec2f(jAlong * 0.8, jLine)));
    let failed = st > 0.55 && st <= 0.78;
    let j = lineCov(ej, wJ, fp);
    let ob = lineCov(ej, over, fp) * (1.0 - j);
    let sealCol = select(vec3f(0.028, 0.028, 0.03), vec3f(0.075, 0.068, 0.058) * (0.7 + 0.6 * vnoise(vec2f(jAlong * 3.0, jLine))), failed);
    albedo = mix(albedo, sealCol, j * 0.95); rough = mix(rough, select(0.6, 0.9, failed), j); h = mix(h, select(0.15, 0.0, failed), j);
    albedo = mix(albedo, vec3f(0.035, 0.035, 0.037), ob * 0.92); rough = mix(rough, 0.62, ob); h = mix(h, 0.55, ob); slope *= 1.0 - 0.7 * ob;
    // The arris: a little worn and lighter where intact, chipped (spalls a few cm deep) along failed joints.
    let arr = lineCov(abs(ej - 0.02), 0.03, fp) * (1.0 - j) * (1.0 - ob);
    albedo *= 1.0 + 0.08 * arr;
    let spall = smoothstep(0.62, 0.8, vnoise(vec2f(jAlong * 1.7 + jh.y * 40.0, jLine * 1.3))) * select(0.25, 1.0, failed) * step(0.3, jh.y);
    let spw = 0.03 + 0.09 * vnoise(vec2f(jAlong * 6.0, jLine + 3.0));
    let sp = lineCov(ej, 2.0 * spw, fp) * spall * (1.0 - ob);
    albedo = mix(albedo, albedo * vec3f(0.55, 0.54, 0.52), sp * 0.8); rough = mix(rough, 0.95, sp); h = mix(h, 0.1, sp); ao *= 1.0 - 0.3 * sp;
    // Dirt banked against the joints (rain runs to them, sweepers miss them).
    albedo *= 1.0 - 0.18 * exp(-ej / 0.22) * (0.4 + 0.6 * vnoise(xz * 0.8)) * (1.0 - 0.6 * repl);
    // Cracks: a corner break, a mid-slab crack across the slab (both sealed or not), on the slabs the distress picks.
    if (fp < 0.2 && repl < 0.5) {
      if (hs.x < distress * 0.5) {
        let corner = abs(fr.x + fr.y * mix(0.6, 1.4, hs.y) - mix(0.35, 0.6, hs.y)) * SL.x * 0.7 + (vnoise(xz * 3.0) - 0.5) * 0.12;
        let cr = lineCov(abs(corner), 0.006, fp);
        albedo = mix(albedo, vec3f(0.03), cr * 0.9);
      }
      if (hs2.x < distress * 0.22) {
        let mid = (fr.x - mix(0.35, 0.65, hs2.y)) * SL.x + (vnoise(vec2f(uv.y * 0.9, slab.x)) - 0.5) * 0.35 + (vnoise(vec2f(uv.y * 4.0, slab.x)) - 0.5) * 0.06;
        let cw = select(0.005, 0.03, hs2.y > 0.5);       // routed and sealed, or a hairline
        let cr = lineCov(abs(mid), cw, fp);
        albedo = mix(albedo, vec3f(0.03), cr * 0.85); rough = mix(rough, 0.5, cr * step(0.5, hs2.y));
      }
    }
    // A partial-depth patch at a slab's corner (asphalt or repair mortar), on a few old slabs.
    if (hs2.y < 0.06 * (0.5 + distress) && repl < 0.5) {
      let cq = select(fr, 1.0 - fr, hs.y > 0.5) * SL;
      let ext = vec2f(0.6 + 1.4 * hs2.x, 0.5 + 1.0 * fract(hs2.x * 7.3));
      let d = max(cq.x - ext.x, cq.y - ext.y);
      let inP = sat(0.5 - d / max(fp, 1e-4));
      let mortar = fract(hs.x * 13.1) > 0.5;
      let pc = select(vec3f(0.045, 0.045, 0.048) * (0.8 + 0.4 * mott), paste * 1.12, mortar);
      albedo = mix(albedo, pc, inP); rough = mix(rough, select(0.75, 0.88, mortar), inP);
      albedo = mix(albedo, vec3f(0.03), lineCov(abs(d), 0.012, fp) * 0.8);
    }
    albedo *= (1.0 - 0.05 * wheel) * (1.0 + 0.6 * s.grain.x * s.grain.y);
  }

  // ---- tyre rubber along the wheel tracks: streaks along the track's own direction (mapC.a, set where the tracks
  // were laid), on a 4 m lattice blended bilinearly so a curving track has no seams ----
  if (wheel > 0.04 && P.naip.x > 0.5) {
    let kS = 1.0 - smoothstep(0.06, 0.3, fp);
    var streak = 0.5;
    if (kS > 0.0) {
      let g = xz / 4.0 - 0.5; let g0 = floor(g); let gf = g - g0;
      var acc = 0.0;
      for (var cy = 0; cy < 2; cy++) { for (var cx = 0; cx < 2; cx++) {
        let o = (g0 + vec2f(f32(cx), f32(cy)) + 0.5) * 4.0;
        let ta = textureLoad(mapC, clamp(vec2i((o - P.field.xy) * P.field.z + 0.5), vec2i(0), vec2i(P.size.xy) - 1), 0).a * 3.14159265;
        let td = vec2f(cos(ta), sin(ta)); let r = xz - o;
        let al = dot(r, td); let ac = dot(r, vec2f(-td.y, td.x));
        let v = vnoise(vec2f(al / 6.0 + o.x * 0.37, ac / 0.085 + o.y * 0.29)) * 0.65 + vnoise(vec2f(al / 1.7, ac / 0.03 + o.x)) * 0.35;
        let w = select(1.0 - gf.x, gf.x, cx == 1) * select(1.0 - gf.y, gf.y, cy == 1);
        acc += v * w;
      } }
      streak = mix(0.5, acc, kS);
    }
    let rub = sat(wheel * 1.2 - 0.2) * mix(0.35, smoothstep(0.55, 0.85, streak) * 1.2, kS);
    albedo = mix(albedo, vec3f(0.032, 0.031, 0.033), sat(rub) * select(0.22, 0.42, concrete));
    rough = mix(rough, 0.62, sat(rub) * 0.5);
  }

  // ---- stains: oil where aircraft stand and hold (the map), drips and scuffs everywhere a little ----
  {
    let blot = vnoise(xz * 1.9) * 0.5 + vnoise(xz * 6.3) * 0.3 + vnoise(xz * 0.47) * 0.2;
    let oil = smoothstep(0.42, 0.75, A.a * (0.45 + 0.9 * blot)) + select(0.0, smoothstep(0.78, 0.9, blot) * 0.35, apron);
    let o = sat(oil);
    // A brown halo where the oil has wicked out into the pavement, the black core where it pooled.
    let halo = smoothstep(0.25, 0.6, A.a * (0.45 + 0.9 * blot)) * (1.0 - o);
    albedo = mix(albedo, albedo * vec3f(0.78, 0.72, 0.62), halo * 0.5);
    albedo = mix(albedo, albedo * vec3f(0.30, 0.29, 0.27), o * 0.85);
    rough = mix(rough, 0.50, o * 0.8);
    slope *= 1.0 - 0.4 * o;
    // Drips: round spots 3-15 cm where engines, gear legs and APUs drip, dense where aircraft stand (the map).
    if (fp < 0.1 && A.a > 0.05) {
      let dc = cellP(xz / 0.5, 4096.0);
      let rr = dc.f1 * 0.5;
      let size = 0.03 + 0.12 * fract(dc.id * 7.7);
      let d = (1.0 - smoothstep(size * 0.6, size, rr)) * step(1.0 - A.a * 0.55, dc.id) * (1.0 - smoothstep(0.04, 0.1, fp));
      albedo = mix(albedo, albedo * vec3f(0.22, 0.21, 0.2), d * 0.85); rough = mix(rough, 0.35, d);
    }
  }

  // ---- runway: grooves, rubber ----
  var rubber = 0.0;
  var groove = 0.0;
  if (onRwy >= 0) {
    let L = R0.b.x;
    // Rubber: densest about the aiming point of each end that jets land on, streaked along the wheel tracks.
    for (var e = 0; e < 2; e++) {
      let wgt = select(R0.e.x, R0.e.y, e == 1);
      if (wgt <= 0.0) { continue; }
      let x = select(rs - R0.c.x, (L - rs) - R0.c.y, e == 1);
      // (Light airplanes and short landings leave theirs from the numbers on, and wheels lining up turn on the bars: a fifth from the threshold. CHOSEN.)
      let along = max(smoothstep(40.0, 290.0, x), 0.38 * smoothstep(-25.0, 15.0, x)) * (1.0 - smoothstep(380.0, 980.0, x));
      if (along <= 0.0) { continue; }
      let ac = abs(rc);
      let lat = 0.50 * exp(-rc * rc / 60.0) + 0.50 * (exp(-(ac - 2.7) * (ac - 2.7) / 2.2) + 0.7 * exp(-(ac - 5.0) * (ac - 5.0) / 4.0));
      let streak = vnoise(vec2f(rs / 38.0, rc / 0.21)) * 0.6 + vnoise(vec2f(rs / 9.0, rc / 0.55 + 7.0)) * 0.4;
      // Single skid marks: at most one per cell of 34 m x 0.7 m, with its own start, length, weight and a slight slant; the tread's edge (a jet's tyre
      // is 0.3-0.45 m wide, a light airplane's 0.15) carries more than its middle, and it fades in and out as the wheel spins up.
      let slant = rc + 0.004 * (hash21(vec2f(floor(x / 34.0), f32(e))) - 0.5) * x;
      let cell = floor(vec2f(x / 34.0, slant / 0.7));
      let hh = hash22(cell + f32(e) * 57.0 + 11.0); let h3 = hash21(cell * 1.7 + 5.0);
      let fx = fract(x / 34.0); let wide = 0.10 + 0.13 * hh.y; let cx = (fract(slant / 0.7) - 0.5) * 0.7 + 0.2 * (h3 - 0.5);
      let from1 = 0.45 * hh.y; let to1 = min(from1 + 0.15 + 0.45 * h3, 1.0);
      let shape = smoothstep(from1, from1 + 0.10, fx) * (1.0 - smoothstep(from1 + 0.5 * (to1 - from1), to1, fx));
      let mark = step(hh.x, 0.80 * along * lat + 0.07) * shape * boxLine(cx, 2.0 * wide, fc) * (0.45 + 0.55 * h3) * (0.8 + 0.4 * streak);
      rubber = max(rubber, sat(wgt * along * lat * (0.25 + 1.5 * streak * streak) + 0.75 * mark * wgt));
    }
    // Turning on to the centreline to line up: the mains scrub two arcs, a main gear's track apart, tangent to it (radii of light airplanes and jets, CHOSEN).
    for (var e = 0; e < 2; e++) {
      let x = select(rs, L - rs, e == 1);
      if (x > 70.0) { continue; }
      for (var q = 0; q < 3; q++) {
        let Rt = 11.0 + 6.5 * f32(q); let sd = select(-1.0, 1.0, (q + e) % 2 == 0);
        let to = vec2f(x - (6.0 + 8.0 * f32(q) + Rt), rc * sd - Rt);
        if (to.x > 0.0 || to.y > 0.0) { continue; }
        let off = abs(abs(length(to) - Rt) - (1.25 + 0.5 * f32(q))); let arcAt = atan2(to.y, to.x) * Rt;
        let on = smoothstep(0.38, 0.75, vnoise(vec2f(arcAt * 0.22, f32(q) * 9.0 + f32(e))));
        rubber = max(rubber, 0.55 * on * boxLine(off, 0.16 + 0.12 * f32(q), max(0.7 * fpMax, fpMin)) * (0.55 + 0.6 * vnoise(vec2f(arcAt * 0.8, off * 25.0))));
      }
    }
    if (grooved) {
      // Cut six feet at a pass by a gang of blades, the next pass set to the last one's within half a finger (a comb of its own for each made courses of bricks): a groove is half full of dust and rubber, its lips chipped, and no
      // two metres are cut as deep. 38 mm apart they are a pattern only within a few metres of the eye. A box one pixel wide still passes a
      // third of a comb two pixels fine, and the picture's own filter then beats against it: that was the weave. So the
      // comb goes over to its mean (a sixth of the ground, a little darker) as its teeth close from 7 pixels to 3.
      let pass6 = floor(rc / 1.83); let ph0 = rs + 0.012 * (hash21(vec2f(pass6, 71.0)) - 0.5) + 0.004 * (vnoise(vec2f(rs * 0.3, rc * 0.9)) - 0.5) + 0.002 * (vnoise(xz * 11.0) - 0.5);
      let deep = (0.35 + 0.65 * smoothstep(0.25, 0.7, vnoise(xz * 0.8 + 3.0) * 0.6 + vnoise(xz * vec2f(9.0) + 8.0) * 0.4)) * (1.0 - 0.75 * rubber);
      let seen = 1.0 - smoothstep(0.0381 / 9.0, 0.0381 / 4.0, max(fs, 0.5 * fc));
      groove = mix(0.1667 * 0.68, pulseCover(ph0, fs, 0.0381, 0.00635) * deep, seen);
      albedo *= 1.0 - 0.24 * groove;
      h = mix(h, 0.0, sat(groove) * seen);
      // The slot's walls where they are resolved.
      if (fs < 0.012) {
        let ph = fract(ph0 / 0.0381) * 0.0381;
        let dwall = (step(ph, 0.0015) - step(0.00635 - 0.0015, ph) * step(ph, 0.00635)) * 0.8;
        slope += R0.a.zw * dwall * deep * (1.0 - smoothstep(0.004, 0.012, fs));
      }
    }
    albedo = mix(albedo, vec3f(0.028, 0.028, 0.03) * (0.8 + 0.4 * mott), rubber * 0.93);
    rough = mix(rough, 0.58, rubber);
    slope *= 1.0 - 0.6 * rubber; h = mix(h, 0.6, rubber * 0.7); ao = mix(ao, 1.0, rubber * 0.6);
  }
  s.rubber = rubber;

  // ---- the rim: loose stones and dirt, the binder gone ----
  if (ravel > 0.0) {
    let dirt = vec3f(0.115, 0.095, 0.07) * (0.7 + 0.6 * vnoise(xz * 9.0));
    let loose = step(0.55, vnP(m * 55.0, 440.0)) ;
    albedo = mix(albedo, mix(dirt, albedo * 1.15, loose * 0.6), ravel * 0.8);
    rough = mix(rough, 0.95, ravel);
  }

  // ---- runway paint (white), from the distance field near and its coverage far ----
  var paintCov = 0.0;
  s.wearP = sat(0.08 + 0.3 * wheel + 0.9 * rubber + 0.25 * distress);
  if (onRwy >= 0) {
    let u = rs * R0.d.x + R0.d.z; let v = rc * R0.d.y + R0.d.w;
    let layer = i32(R0.b.w);
    // The pixel's reach across the paint's edge, by the distance's own gradient (two more taps, a texel along and across): with the pixel's longest
    // side for every edge, a stripe seen along its length was blurred twenty times wider than it had to be.
    let t0 = textureSampleLevel(paintT, linS, vec2f(u, v), layer, 0.0).rg;
    let ts = textureSampleLevel(paintT, linS, vec2f(u + 0.25 * R0.d.x, v), layer, 0.0).r; let tc = textureSampleLevel(paintT, linS, vec2f(u, v + 0.125 * R0.d.y), layer, 0.0).r;
    let ds = abs(ts - t0.r) / 0.25; let dc = abs(tc - t0.r) / 0.125; let gl = max(length(vec2f(ds, dc)), 1e-4);
    let across = (ds * fs + dc * fc) / gl;
    // The edge a crew sprays along a string line: true to a centimetre or two, ragged at the stones' scale.
    let rag = 0.030 * (vnoise(xz * 5.0) - 0.5) + 0.022 * (vnoise(xz * 37.0) - 0.5) * (1.0 - smoothstep(0.01, 0.03, fc));
    let dn = (t0.r - 0.5) * 2.0 * P.paint.z + rag;
    paintCov = sat(0.5 - dn / max(across, 1e-4));
    if (fpMax > 0.35) {
      let ax = R0.a.zw; let rt = vec2f(-R0.a.w, R0.a.z);
      let ux = vec2f(dot(gx, ax) / R0.b.z * R0.d.x, dot(gx, rt) * R0.d.y); let uy = vec2f(dot(gy, ax) / R0.b.z * R0.d.x, dot(gy, rt) * R0.d.y);
      paintCov = mix(paintCov, textureSampleGrad(paintT, anisoS, vec2f(u, v), layer, ux, uy).g, max(smoothstep(0.15, 0.4, across), smoothstep(1.0, 2.0, fpMax)));
    }
    s.wearP = sat(R0.e.w + 0.9 * rubber + 0.25 * distress);
    // The coat before this one, sprayed a hand to one side: its edge still shows, grey, along some of the marks.
    let old = vnoise(vec2f(rs * 0.05, rc * 0.21 + 3.0));
    let ghost = max(sat(0.5 - (dn - 0.16 * smoothstep(0.42, 0.75, old)) / max(across, 1e-4)) - paintCov, 0.0) * step(dn, 0.3) * smoothstep(0.0, 0.05, tc - t0.r);     // (one side only: the string line had moved)
    albedo = mix(albedo, vec3f(0.30, 0.295, 0.27), 0.38 * ghost * (1.0 - rubber) * (0.5 + vnoise(s.run * vec2f(0.9, 6.0))));
  }
  s.albedo = albedo; s.rough = rough; s.slope = slope; s.h = h; s.ao = ao; s.bead = 0.0; s.film = 0.0;
  if (paintCov > 0.001) { s = painted(s, paintCov, 0.0, xz, m, fp); }
  return s;
}

fn paintColour(id: f32) -> vec3f {
  let k = i32(id + 0.5);
  if (k == 1) { return vec3f(0.50, 0.36, 0.045); }
  if (k == 2) { return vec3f(0.022, 0.022, 0.024); }
  if (k == 3) { return vec3f(0.42, 0.035, 0.03); }
  if (k == 4) { return vec3f(0.05, 0.30, 0.10); }
  if (k == 5) { return vec3f(0.04, 0.10, 0.40); }
  return vec3f(0.72, 0.72, 0.69);
}
/** Lay paint of colour 'id' with coverage cov on a surface: it wears off the stone tops first, where wheels and rubber are. */
fn painted(s0: Surf, cov: f32, id: f32, xz: vec2f, m: vec2f, fp: f32) -> Surf {
  var s = s0;
  // Worn off in lanes the way the wheels go, and off the tops of the stones; where neither is resolved, the pixel's share of it.
  let g = s.grain.x * s.grain.y; let q = s.run;
  let patchy = vnoise(q * vec2f(0.21, 1.1) + 11.0) * 0.5 + vnoise(q * vec2f(0.9, 4.3) + 4.0) * 0.5;
  let fine = mix(0.5, vnoise(q * vec2f(11.0, 41.0)), 1.0 - smoothstep(0.01, 0.03, fp));
  let chip = 0.12 + 0.30 * vnoise(q * vec2f(1.3, 8.0)) + 0.20 * fine + (1.0 - s.h) * 0.34 * s.micro + 0.17 * (1.0 - s.micro) + 1.1 * g;
  let wear = s.wearP * 0.85 + 0.26 * (patchy - 0.5);
  var kept = smoothstep(wear - 0.22, wear + 0.14, chip);
  // Several coats thick it dries out like mud: a net of hair cracks, seen from close by only, open where it is worn.
  if (s.micro > 0.0) {
    let mc = cellP(m * 17.0, 136.0);
    kept *= 1.0 - s.micro * 0.8 * (1.0 - smoothstep(0.015, 0.06, mc.f2 - mc.f1)) * smoothstep(0.45, 0.62, patchy);
  }
  // Traffic film, drawn out along the runway.
  let film = 0.45 * vnoise(q * vec2f(0.35, 2.7)) + 0.35 * vnoise(q * vec2f(0.11, 0.7) + 9.0) + 0.20 * vnoise(q * vec2f(2.1, 11.0));
  let dirty = (0.72 + 0.34 * film - 0.25 * s.wearP) * (1.0 + 0.9 * g);
  var col = paintColour(id) * dirty * mix(vec3f(1.0), vec3f(0.97, 0.94, 0.86), sat(1.6 * film - 0.4));
  col = mix(col, col * 0.12, s.rubber * 0.9);
  let k = cov * kept * (1.0 - 0.8 * s.tar) * (1.0 - 0.92 * s.crack);
  s.albedo = mix(s.albedo, col, k);
  s.rough = mix(s.rough, 0.62, k);
  s.slope = s.slope * (1.0 - 0.55 * k);
  s.ao = mix(s.ao, 1.0, k * 0.6);
  let black = i32(id + 0.5) == 2;
  s.bead = max(s.bead, select(k * (1.0 - s.rubber) * (1.0 - 0.6 * s.wearP), 0.0, black));
  return s;
}

fn finish(s0: Surf, world: vec3f, baseSlope: vec2f, cur: vec4f, prev: vec4f) -> GOut {
  var s = s0;
  let xz = world.xz;
  // ---- wet: a film that darkens and smooths, water standing in the low spots ----
  let wet = P.env.x;
  var f0cut = 0.0;
  var slope = baseSlope + s.slope;
  if (wet > 0.0 || P.env.y > 0.0) {
    let low = vnoise(xz / 3.3) * 0.45 + vnoise(xz / 11.0) * 0.35 + vnoise(xz / 0.9) * 0.20;
    let th = 1.0 - 0.62 * P.env.y;
    let puddle = smoothstep(th - 0.03, th + 0.03, low + (0.5 - s.h) * 0.06 * s.micro) * step(0.001, P.env.y);
    let film = sat(wet * (1.15 - 0.35 * s.h * s.micro));
    let porous = mix(0.55, 0.72, s.concrete);
    s.albedo *= mix(1.0, porous, max(film, puddle));
    s.rough = mix(s.rough, mix(0.30, 0.16, film), film * 0.9);
    slope = baseSlope + s.slope * (1.0 - 0.6 * film);
    if (puddle > 0.0) {
      let t = F.misc.x;
      let rip = (vec2f(vnoise(xz * 9.0 + vec2f(t * 0.9, 0.0)), vnoise(xz * 9.0 + vec2f(31.0, t * 0.8))) - 0.5) * 0.012;
      slope = mix(slope, rip, puddle);
      s.rough = mix(s.rough, 0.04, puddle);
      s.albedo *= mix(1.0, 0.75, puddle);
      s.ao = mix(s.ao, 1.0, puddle);
      s.bead *= 1.0 - puddle;
    }
    f0cut = 0.5 * max(film, puddle);
    s.bead *= 1.0 - 0.7 * film;      // beads under water do not return the light
  }
  // Beads towards the frame's light: retroreflected luminance about 0.3 cd/m^2 per lux on the bead (white
  // airfield paint with Type I beads, new: several hundred mcd/m^2/lx), folded into the albedo (FAKED).
  let N = normalize(vec3f(-slope.x, 1.0, -slope.y));
  if (s.bead > 0.0 && P.env.z > 0.5) {
    let V = normalize(F.camPos.xyz - world);
    let lobe = exp(-(1.0 - dot(V, F.sunDir.xyz)) / 0.0012);
    s.albedo = min(s.albedo + vec3f(s.bead * 0.3 * 3.14159 / max(dot(N, F.sunDir.xyz), 0.06) * lobe), vec3f(1.0));
  }
  var o: GOut;
  o.albedo = vec4f(s.albedo, clamp(s.rough, 0.03, 1.0));
  o.normal = vec4f(N, 0.0);
  o.mat = vec4f(0.0, s.ao, s.bead, f0cut);
  o.motion = vec4f(motionOf(cur, prev), 0.0, 0.0);
  return o;
}

@fragment fn fs(i: VOut) -> GOut {
  let gx = dpdx(i.world.xz); let gy = dpdy(i.world.xz);
  let s = pavement(i.world, gx, gy);
  if (s.edge > 0.0) { discard; }
  return finish(s, i.world, i.slope, i.cur, i.prev);
}
@fragment fn fsLine(i: VOut) -> GOut {
  let gx = dpdx(i.world.xz); let gy = dpdy(i.world.xz);
  let fa = abs(dpdx(i.line.x)) + abs(dpdy(i.line.x));
  let fl = abs(dpdx(i.line.y)) + abs(dpdy(i.line.y));
  var s = pavement(i.world, gx, gy);
  if (s.edge > 0.0) { discard; }
  let m = (i.world.xz - F.camPos.xz) + P.cam.xy;
  let fp = max(length(gx), length(gy));
  var dash = 1.0;
  if (i.style.y > 0.0) { dash = pulseCover(i.line.y, fl, i.style.y, i.style.x); }
  let e = abs(i.line.x);
  // A black surround on light pavement (AC 150/5340-1M 1.4: markings on concrete are outlined in black).
  if (i.style.w > 0.0 && s.concrete > 0.5) {
    let ob = sat((i.line.z + i.style.w - e) / max(fa, 1e-4) + 0.5) * select(1.0, sat(dash * 1.2), i.style.y > 0.0);
    if (ob > 0.001) { s = painted(s, ob, 2.0, i.world.xz, m, fp); }
  }
  let cov = sat((i.line.z - e) / max(fa, 1e-4) + 0.5) * dash;
  if (cov <= 0.002 && !(i.style.w > 0.0 && s.concrete > 0.5)) { discard; }
  // Wheels cross hold lines and ride the centreline: the map's wheel track already raises wearP there.
  s = painted(s, cov, i.style.z, i.world.xz, m, fp);
  return finish(s, i.world, i.slope, i.cur, i.prev);
}`;

export const WGSL = { pavement: PAVE_WGSL };

/**
 * The photograph's maps of the pavement (bake/world_apron.py: baked/apron-naip.json + its PNG): RGBA bytes on the
 * pavement map's own grid (r concrete, g tone, b evidence) and the meta (slab grids, stands, yellow lines). Null when
 * absent or baked on another grid (another airport, another bake of the field): the pavement then runs on its rules.
 */
async function loadApronPhoto(G, base = new URL("./baked/", import.meta.url)) {
  try {
    let meta; try { meta = await earlyJson(new URL("apron-naip.json", base)); } catch { return null; }
    const g = meta.grid;
    if (g.x0 !== G.x0 || g.z0 !== G.z0 || g.w !== G.w || g.h !== G.h || g.texel !== G.texel) { console.warn("world/airport: apron-naip grid differs from the pavement map's; not used"); return null; }
    const bmp = await createImageBitmap(new Blob([await early(new URL(meta.file, base))]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const cv = new OffscreenCanvas(G.w, G.h), c2 = cv.getContext("2d", { willReadFrequently: true });
    c2.drawImage(bmp, 0, 0); bmp.close?.();
    return { meta, rgba: new Uint8Array(c2.getImageData(0, 0, G.w, G.h, { colorSpace: "srgb" }).data.buffer) };
  } catch (e) { console.warn("world/airport: apron-naip not loaded", e); return null; }
}

/**
 * The surface the record gives a runway's own outline ("asphalt", "concrete"), or null where the photograph decides (taxiways,
 * aprons). The photograph cannot tell a runway's white paint from concrete: at HPN it read 5,978 m2 of threshold bars and
 * numerals as slabs, and those that lie past the runway's NASR ends, on the outline's overrun, were drawn as pale patches.
 * A stopway ("34") takes the surface of the runway it ends.
 */
export function laidSurface(polygon, runways) {
  if (polygon.kind !== "runway" && polygon.kind !== "stopway") return null;
  const ends = polygon.name.split("/"), of = runways.find((r) => ends.every((e) => r.id.split("/").includes(e)));
  return (of ?? [...runways].sort((a, b) => b.length - a.length)[0])?.surface ?? null;
}

/**
 * opts.stains: [{ x, z, r, k }] oil where aircraft stand (airport.js derives the stands), added to the holds'.
 * Returns the piece plus: surfaceY(x, z) (the mesh's own height there, without the camera lift), field (the paved
 * outline's signed distance, for other parts), addLines(list) for paint laid as ribbons.
 */
export async function createPavement(ctx, shared, data, opts = {}) {
  const { gpu, frameBuffer, GB, groundAt, mipper, Q } = ctx, { device } = gpu;
  const PV = ctx.objects.airport.pavements;
  if (!PV) return null;
  const G = { x0: PV.x0, z0: PV.z0, texel: PV.texel, w: PV.w, h: PV.h }, band = PV.band, n = G.w * G.h;
  const sdfAt = sdfOf(PV), made = PV.made ?? pavementNumbers(PV, data, groundAt, Math.min(8192, device.limits.maxTextureDimension2D));

  // ---- maps ----
  let mapA = new Uint8Array(n * 4), mapB = new Uint8Array(n * 4);
  const apronD = made.apron;
  for (let k = 0; k < n; k++) { mapA[k * 4] = PV.field[k]; mapA[k * 4 + 1] = apronD[k]; mapB[k * 4] = 128; mapB[k * 4 + 1] = 255; mapB[k * 4 + 3] = 90; }
  const photo = ctx.world?.surveyed === false ? null : await loadApronPhoto(G);
  let mapC = photo?.rgba ?? new Uint8Array(n * 4).fill(128);
  if (photo) for (let k = 0; k < n; k++) mapC[k * 4 + 3] = 0;            // a: the wheel tracks' direction, laid below
  // The slab table: per polygon, joint direction, spacing and phase. MEASURED (the photograph's joints) where the bake
  // found a grid; else the polygon's longest edge with the joints from its first corner, at FAA AC 150/5320-6G's
  // spacing (25 ft on the thick slabs of jet aprons and taxiways, 20 ft elsewhere: CHOSEN by kind).
  const SLAB = new Float32Array(8 * MAX_POLY);
  for (let k = 0; k < MAX_POLY; k++) SLAB.set([1, 0, 20 * FT, 20 * FT, 0, 0, 0, 0], k * 8);
  const measured = new Map((photo?.meta.slabs ?? []).map((sg) => [sg.polygon, sg]));
  const longest = [...data.runways].sort((a, b) => b.length - a.length)[0];
  const baseDistress = longest?.distress ?? 0.35;
  const asphaltApron = (name) => /GENERAL AVIATION|TIE ?DOWN|PARKING/i.test(name);
  data.pavements.forEach((p, pi) => {
    // Per polygon: a tone of its own (the day it was laid), the slab direction (its longest edge), the surface.
    let best = 0, ang = 0;
    for (const r of p.rings) for (let a = 0; a < r.length; a++) { const b = r[(a + 1) % r.length], L = Math.hypot(b[0] - r[a][0], b[1] - r[a][1]); if (L > best) { best = L; ang = Math.atan2(b[1] - r[a][1], b[0] - r[a][0]); } }
    const tone = Math.round(60 + 135 * rnd(pi, 7)), surf = p.kind === "apron" ? (asphaltApron(p.name) ? 128 : 255) : 0;
    if (pi < MAX_POLY) {
      const sg = measured.get(pi);
      let c = Math.cos(ang), sn = Math.sin(ang), pu = p.kind === "apron" ? 25 * FT : 20 * FT, pv = pu, phu = 0, phv = 0;
      if (!sg) { let a0 = null; for (const r of p.rings) for (let a = 0; a < r.length; a++) { const b = r[(a + 1) % r.length]; if (Math.abs(Math.hypot(b[0] - r[a][0], b[1] - r[a][1]) - best) < 1e-6) a0 = r[a]; } if (a0) { phu = a0[0] * c + a0[1] * sn; phv = -a0[0] * sn + a0[1] * c; } }
      else { const t = sg.angle_deg * Math.PI / 180; c = Math.cos(t); sn = Math.sin(t); pu = sg.along_m; pv = sg.across_m; phu = sg.phase_m[0]; phv = sg.phase_m[1]; }
      SLAB.set([c, sn, pu, pv, phu, phv, sg ? 1 : 0, rnd(pi, 11)], pi * 8);
    }
    const dist = Math.round(255 * Math.min(1, Math.max(0, baseDistress + (rnd(pi, 3) - 0.4) * 0.4 + (p.kind === "apron" ? 0.1 : 0))));
    let ax = Infinity, az = Infinity, bx = -Infinity, bz = -Infinity;
    for (const r of p.rings) for (const [x, z] of r) { ax = Math.min(ax, x); az = Math.min(az, z); bx = Math.max(bx, x); bz = Math.max(bz, z); }
    const c0 = Math.max(0, Math.floor((ax - G.x0) / G.texel) - 1), c1 = Math.min(G.w - 1, Math.ceil((bx - G.x0) / G.texel) + 1);
    const r0 = Math.max(0, Math.floor((az - G.z0) / G.texel) - 1), r1 = Math.min(G.h - 1, Math.ceil((bz - G.z0) / G.texel) + 1);
    if (c1 < c0 || r1 < r0) return;
    const sub = { x0: G.x0 + c0 * G.texel, z0: G.z0 + r0 * G.texel, texel: G.texel, w: c1 - c0 + 1, h: r1 - r0 + 1 };
    const d = signedDistance(p.rings, sub, 1.5);
    const laid = laidSurface(p, data.runways);
    for (let r = 0; r < sub.h; r++) for (let c = 0; c < sub.w; c++) if (d[r * sub.w + c] < 0.7) {
      const k = ((r0 + r) * G.w + c0 + c) * 4;
      if (laid) { mapC[k] = laid === "concrete" ? 255 : 0; mapC[k + 2] = 255; }
      mapB[k] = tone; mapB[k + 1] = Math.min(pi, 255); mapB[k + 2] = surf; mapB[k + 3] = dist;
    }
  });
  const splat = (x, z, r, amount, ch, map, sx = 1, dir = null, track = null) => {
    const R = r * Math.max(1, sx) + 1, c0 = Math.max(0, Math.floor((x - R - G.x0) / G.texel)), c1 = Math.min(G.w - 1, Math.ceil((x + R - G.x0) / G.texel));
    const r0 = Math.max(0, Math.floor((z - R - G.z0) / G.texel)), r1 = Math.min(G.h - 1, Math.ceil((z + R - G.z0) / G.texel));
    for (let j = r0; j <= r1; j++) for (let i = c0; i <= c1; i++) {
      let dx = G.x0 + i * G.texel - x, dz = G.z0 + j * G.texel - z;
      if (dir) { const a = dx * dir[0] + dz * dir[1], b = -dx * dir[1] + dz * dir[0]; dx = a / sx; dz = b; }
      const v = amount * Math.exp(-(dx * dx + dz * dz) / (r * r)), k = (j * G.w + i) * 4 + ch, b = Math.min(255, Math.round(255 * v));
      // The track's direction (0..pi) where this track is the strongest one here.
      if (track && b > map[k]) mapC[(j * G.w + i) * 4 + 3] = Math.round(((Math.atan2(track[1], track[0]) + Math.PI) % Math.PI) / Math.PI * 255);
      map[k] = Math.max(map[k], b);
    }
  };
  // Wheel tracks: along every taxiway centreline (nose wheel on the line, mains either side).
  for (const c of data.centrelines) for (let k = 0; k + 1 < c.points.length; k++) {
    const a = c.points[k], b = c.points[k + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(L / 1.5));
    for (let t = 0; t <= steps; t++) splat(a[0] + (b[0] - a[0]) * t / steps, a[1] + (b[1] - a[1]) * t / steps, 2.4, 0.85, 2, mapA, 1, null, [(b[0] - a[0]) / (L || 1), (b[1] - a[1]) / (L || 1)]);
  }
  // The stands (bake/world_apron.py: where the photograph shows aircraft). At a gate (nose-in to the terminal) the lead-in
  // line, its stop bar and the wheel tracks along it; at every stand oil where engines, gear and APU drip, and the
  // ground equipment's grime round it. INFERRED from one photograph: a stand empty that day has no marks here.
  const apronLines = [];
  for (const st of photo?.meta.stands ?? []) {
    const big = st.area_m2 > 45, L = big ? Math.min(36, 6 + 1.9 * Math.sqrt(st.area_m2)) : 9;          // airframe length, from its white area (CHOSEN fit: RJ ~150 m2 -> 29 m)
    if (st.kind === "gate") {
      const h = st.heading, nx = -h[1], nz = h[0];
      const stop = [st.x + h[0] * L * 0.42, st.z + h[1] * L * 0.42];
      const far = [stop[0] - h[0] * (L + 45), stop[1] - h[1] * (L + 45)];
      apronLines.push({ points: [far, stop], width: 0.15, colour: PAINT.yellow, outline: 0.15 });
      apronLines.push({ points: [[stop[0] - nx * 1.8, stop[1] - nz * 1.8], [stop[0] + nx * 1.8, stop[1] + nz * 1.8]], width: 0.3, colour: PAINT.yellow, outline: 0.15 });
      for (let t = 0; t <= L + 45; t += 1.5) {
        const x = stop[0] - h[0] * t, z = stop[1] - h[1] * t, w = Math.min(1, t / 12) * 0.9;
        splat(x, z, 0.6, w, 2, mapA, 1, null, h);                                              // nose gear on the line
        for (const sd of [-1, 1]) splat(x + nx * sd * 2.4, z + nz * sd * 2.4, 0.8, w, 2, mapA, 1, null, h);   // mains
      }
      for (const [a, b, r, k] of [[-0.28, 2.6, 1.3, 0.8], [-0.28, -2.6, 1.3, 0.8], [-0.4, 1.4, 1.6, 0.6], [-0.4, -1.4, 1.6, 0.6], [-0.48, 0, 1.4, 0.55], [0.38, 0, 1.2, 0.5]])
        splat(st.x + h[0] * a * L + nx * b, st.z + h[1] * a * L + nz * b, r, k, 3, mapA);
      splat(st.x, st.z, L * 0.6, 0.38, 3, mapA);
    } else {
      splat(st.x, st.z, big ? 2.2 : 1.4, big ? 0.7 : 0.6, 3, mapA);
      splat(st.x, st.z, big ? 9 : 5, 0.3, 3, mapA);
    }
  }
  for (const l of photo?.meta.lines ?? []) apronLines.push({ points: l, width: 0.15, colour: PAINT.yellow, outline: 0.15 });
  // Oil: where aircraft wait at the holds with engines running, and where they park.
  for (const h of data.holds) for (let t = 0; t < 3; t++) splat(h.at[0] - h.dir[0] * (7 + 9 * t), h.at[1] - h.dir[1] * (7 + 9 * t), 2.6, 0.9 - 0.2 * t, 3, mapA, 2.2, h.dir);
  for (const s of opts.stains ?? []) splat(s.x, s.z, s.r, s.k ?? 0.9, 3, mapA);
  const up = (label, data8, format = "rgba8unorm") => { const t = tex(gpu, label, format, G.w, G.h, "sc"); device.queue.writeTexture({ texture: t }, data8, { bytesPerRow: G.w * 4 }, [G.w, G.h]); return t; };
  const mapAT = up("pavement map a", mapA), mapBT = up("pavement map b", mapB), mapCT = up("pavement map c", mapC);
  mapA = mapB = mapC = null; if (photo) photo.rgba = null;   // on the GPU now

  // ---- runway paint: signed distance and coverage, one array layer per runway ----
  const RW = drawnRunways(data), spec = PAINT_SPEC, { paints } = made;
  const pw = Math.max(1, ...paints.map((p) => p.w)), ph = Math.max(1, ...paints.map((p) => p.h));
  const paintT = tex(gpu, "runway paint", "rg8unorm", pw, ph, "scr", { layers: Math.max(2, RW.length), mips: mipCount(pw, ph) });
  paints.forEach((p, k) => {
    const full = new Uint8Array(pw * ph * 2);
    for (let i = 0; i < pw * ph; i++) full[i * 2] = 255;
    for (let r = 0; r < p.h; r++) full.set(p.bytes.subarray(r * p.w * 2, (r + 1) * p.w * 2), r * pw * 2);
    device.queue.writeTexture({ texture: paintT, origin: [0, 0, k] }, full, { bytesPerRow: pw * 2 }, [pw, ph, 1]);
  });
  for (const p of paints) p.bytes = null;
  await mipper.prepare("rg8unorm");
  for (let k = 0; k < RW.length; k++) await mipper.generate(paintT, k);

  // ---- the mesh: 4 m cells wherever the outline is within reach, on smoothed ground ----
  const { CELL, mw, mh, H, near, hAt, surfaceY } = pavementHeights(G, sdfAt, groundAt, made.grid);
  const remap = new Int32Array(mw * mh).fill(-1), V = [], I = [];
  const vert = (i, j) => {
    const k = j * mw + i;
    if (remap[k] < 0) {
      const h = H[k], hx0 = hAt(i - 1, j), hx1 = hAt(i + 1, j), hz0 = hAt(i, j - 1), hz1 = hAt(i, j + 1);
      const sx = ((Number.isNaN(hx1) ? h : hx1) - (Number.isNaN(hx0) ? h : hx0)) / ((Number.isNaN(hx1) ? 0 : CELL) + (Number.isNaN(hx0) ? 0 : CELL) || 1);
      const sz = ((Number.isNaN(hz1) ? h : hz1) - (Number.isNaN(hz0) ? h : hz0)) / ((Number.isNaN(hz1) ? 0 : CELL) + (Number.isNaN(hz0) ? 0 : CELL) || 1);
      remap[k] = V.length / 5; V.push(G.x0 + i * CELL, h, G.z0 + j * CELL, sx, sz);
    }
    return remap[k];
  };
  for (let j = 0; j + 1 < mh; j++) for (let i = 0; i + 1 < mw; i++) {
    if (!(near[j * mw + i] || near[j * mw + i + 1] || near[(j + 1) * mw + i] || near[(j + 1) * mw + i + 1])) continue;
    const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
    I.push(a, c, b, b, c, d);
  }
  const slopeAt = (x, z) => { const e = 2; return [(surfaceY(x + e, z) - surfaceY(x - e, z)) / (2 * e), (surfaceY(x, z + e) - surfaceY(x, z - e)) / (2 * e)]; };
  const mk = (arr, usage) => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(arr.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, arr); return b; };
  const vbuf = mk(new Float32Array(V), GPUBufferUsage.VERTEX), ibuf = mk(new Uint32Array(I), GPUBufferUsage.INDEX);

  // ---- uniform ----
  const RW0 = 24, SL0 = RW0 + 20 * MAX_RUNWAYS;
  const UB = new Float32Array(SL0 + 8 * MAX_POLY);
  UB.set([G.x0, G.z0, 1 / G.texel, band, G.w, G.h, RW.length, 0], 0);
  UB.set([photo ? 1 : 0, Math.min(MAX_POLY, data.pavements.length), 0, 0], 20);
  UB.set(SLAB, SL0);
  const num = (k, d) => (Q.has(k) && Q.get(k) !== "" ? Number(Q.get(k)) : d);
  UB.set([spec.along, spec.across, spec.band, num("pavage", 0.62)], 16);
  const cat = (e) => (e.category === "precision" ? 1 : e.category === "nonprecision" ? 0.6 : 0.3);
  const wearOf = (raw) => Math.max(...raw.ends.map((e) => ({ GOOD: 0.12, FAIR: 0.35, POOR: 0.6 }[e.marking_condition?.code] ?? 0.2)));
  RW.forEach((r, k) => {
    const p = paints[k], o = RW0 + k * 20;
    // Rubber follows who lands there: scaled by the end's approach category and the runway's length (jets need it).
    const jets = Math.min(1, Math.max(0.15, (r.length - 900) / 1100));
    UB.set([r.origin[0], r.origin[1], r.axis[0], r.axis[1], r.length, r.width / 2, r.scale, k,
      r.rw.ends[0].threshold, r.rw.ends[1].threshold, r.distress, r.surface === "concrete" ? 1 : 0,
      1 / (p.ds * pw), 1 / (p.dc * ph), (0.5 - p.s0 / p.ds) / pw, (0.5 - p.c0 / p.dc) / ph,
      cat(r.rw.ends[0]) * jets, cat(r.rw.ends[1]) * jets, /GRVD|GROOVE/i.test(r.raw.treatment ?? "GRVD") && r.length > 1000 ? 1 : 0, wearOf(r.raw)], o);
  });
  const ubuf = device.createBuffer({ size: UB.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // ---- pipelines ----
  const module = await shader(gpu, "airport pavement", PAVE_WGSL);
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, FR = GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: FR, texture: {} }, { binding: 2, visibility: FR, texture: {} },
    { binding: 3, visibility: FR, texture: { viewDimension: "2d-array" } }, { binding: 4, visibility: FR, sampler: {} }, { binding: 5, visibility: FR, sampler: {} }, { binding: 6, visibility: FR, texture: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const linS = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const anisoS = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 16, addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: mapAT.createView() }, { binding: 2, resource: mapBT.createView() },
    { binding: 3, resource: paintT.createView({ dimension: "2d-array" }) }, { binding: 4, resource: linS }, { binding: 5, resource: anisoS }, { binding: 6, resource: mapCT.createView() }] });
  const targets = GB.map((format) => ({ format }));
  const pipeline = device.createRenderPipeline({
    label: "airport pavement", layout,
    vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: 20, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x2" }] }] },
    fragment: { module, entryPoint: "fs", targets },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const linePipeline = device.createRenderPipeline({
    label: "airport paint lines", layout,
    vertex: { module, entryPoint: "vsLine", buffers: [{ arrayStride: 52, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x2" }, { shaderLocation: 2, offset: 20, format: "float32x4" }, { shaderLocation: 3, offset: 36, format: "float32x4" }] }] },
    fragment: { module, entryPoint: "fsLine", targets },
    primitive: { topology: "triangle-list", cullMode: "none" },
    // Over the pavement it lies on: the same surface a few millimetres up, and a bias toward the eye (reversed depth).
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater-equal", depthBias: 8, depthBiasSlopeScale: 1.0 },
  });

  // ---- paint laid as ribbons (taxiway lines, holds, apron markings, chevrons) ----
  let lineV = null, lineI = null, lineCount = 0;
  /**
   * lines: [{ points: [[x, z], ...], width m, colour (PAINT id), dash: null | [on, period], outline m (black surround
   * on concrete), offset m (to the right) }]. Each is cut to 3 m pieces and laid on the mesh.
   */
  function setLines(lines) {
    const LV = [], LI = [];
    const MARGIN = 0.12;
    for (const l of lines) {
      let pts = l.points;
      if (l.offset) {
        pts = pts.map((p, k) => { const a = pts[Math.max(k - 1, 0)], b = pts[Math.min(k + 1, pts.length - 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [p[0] - (b[1] - a[1]) / L * l.offset, p[1] + (b[0] - a[0]) / L * l.offset]; });
      }
      const Qp = [];
      let along = l.start ?? 0;
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k], b = pts[k + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), nn = Math.max(1, Math.ceil(L / 3));
        for (let t = 0; t < nn; t++) Qp.push([a[0] + (b[0] - a[0]) * t / nn, a[1] + (b[1] - a[1]) * t / nn, along + L * t / nn]);
        along += L;
      }
      Qp.push([pts.at(-1)[0], pts.at(-1)[1], along]);
      const half = l.width / 2, ext = half + (l.outline ?? 0) + MARGIN, base = LV.length / 13;
      Qp.forEach((q, k) => {
        const a = Qp[Math.max(k - 1, 0)], b = Qp[Math.min(k + 1, Qp.length - 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const nx = -(b[1] - a[1]) / L, nz = (b[0] - a[0]) / L;
        // Square ends: push the end vertices out by the margin so the cap is antialiased by the dash logic.
        for (const side of [-1, 1]) {
          const x = q[0] + nx * side * ext, z = q[1] + nz * side * ext, sl = slopeAt(x, z);
          LV.push(x, surfaceY(x, z), z, sl[0], sl[1], side * ext, q[2], half, 0, l.dash?.[0] ?? 0, l.dash?.[1] ?? 0, l.colour ?? PAINT.yellow, l.outline ?? 0);
        }
        if (k > 0) { const v = base + k * 2; LI.push(v - 2, v - 1, v, v, v - 1, v + 1); }
      });
    }
    lineV?.destroy(); lineI?.destroy();
    lineCount = LI.length;
    if (!lineCount) { lineV = lineI = null; return; }
    lineV = mk(new Float32Array(LV), GPUBufferUsage.VERTEX); lineI = mk(new Uint32Array(LI), GPUBufferUsage.INDEX);
  }

  const field = { field: PV.field, ...G, band, sample: sdfAt, view: mapAT.createView(), encoding: "r: signed distance to the paved outline, value = 0.5 + 0.5 d / band (d < 0 on pavement); g: the same for aprons; b: wheel tracks; a: oil" };
  shared.fields.pavement = field;
  return {
    name: "pavement", stands: photo?.meta.stands ?? [], surfaceY, slopeAt, field, setLines, sdfAt, runways: RW, apronLines,
    stats: { tris: I.length / 3, verts: V.length / 5, paint: [pw, ph, RW.length], photo: photo ? { file: photo.meta.file, slabs: photo.meta.slabs.length, stands: photo.meta.stands.length, lines: photo.meta.lines.length } : null },
    update(st) {
      const e = st.eye, env = shared.env;
      const mod = (v) => v - Math.floor(v / 8) * 8;
      UB[7] = env.time;
      UB.set([env.wet, env.puddles, Q.get("retro") === "0" ? 0 : 1, num("pavdbg", 0)], 8);
      UB.set([mod(e[0]), mod(e[2]), num("pavlift", 0.03), num("pavliftk", 0.0006)], 12);
      field.lift = [UB[14], UB[15]];                       // what stands on it rises with it (airport-props.js)
      device.queue.writeBuffer(ubuf, 0, UB);
    },
    drawGBuffer(pass) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32"); pass.drawIndexed(I.length);
      if (lineCount) { pass.setPipeline(linePipeline); pass.setVertexBuffer(0, lineV); pass.setIndexBuffer(lineI, "uint32"); pass.drawIndexed(lineCount); }
    },
  };
}
