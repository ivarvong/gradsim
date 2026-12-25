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
import { GBUF_WGSL, CLIP_S0 } from "../terrain.js";
import { unionDistance, signedDistance, encodeField, runwayPaint } from "../../../airport.js";
import { rnd } from "./airport-data.js";
import { FIT } from "../fit.js";

const FT = 0.3048;
export const MAX_RUNWAYS = 4, MAX_POLY = 254;
/** Paint colours by id (linear albedo, weathered): white, yellow (FED-STD-595 33538), black, red, green, blue. */
export const PAINT = { white: 0, yellow: 1, black: 2, red: 3, green: 4, blue: 5 };

const PAVE_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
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
  let en = (vnoise(xz * 0.55) - 0.5) * 0.55 + (vnoise(xz * 3.1) - 0.5) * 0.20 + (vnoise(xz * 17.0) - 0.5) * 0.05;
  s.edge = dOut + 0.30 + en;
  let ravel = smoothstep(-0.45, 0.0, s.edge);         // 0 sound pavement, 1 the broken rim

  // ---- which pavement ----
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

  // Age: the polygon's own (tone), drifting over tens of metres.
  let big = vnoise(xz / 31.0) * 0.6 + vnoise(xz / 7.3) * 0.4;
  var age = sat(P.paint.w + (B.r - 0.5) * 0.5 + (big - 0.5) * 0.35 + distress * 0.25);
  let mott = vnoise(xz * 6.1) * 0.45 + vnoise(xz * 1.3) * 0.33 + vnoise(xz * 0.23) * 0.22;
  let wheel = A.b;

  var albedo: vec3f; var rough: f32; var slope = vec2f(0.0); var h = 0.5; var ao = 1.0;
  let kMicro = 1.0 - smoothstep(0.35, 1.6, fp * 85.0);
  s.micro = kMicro;

  if (!concrete) {
    // ---- asphalt: stones in binder ----
    let binder = mix(0.032, 0.105, age) * vec3f(1.0, 0.99, 0.97);
    let expose = mix(0.12, 0.95, age);
    let meanStone = vec3f(0.262, 0.257, 0.245);
    albedo = mix(binder, meanStone, 0.60 * expose);
    rough = mix(0.62, 0.80, age);
    if (kMicro > 0.0) {
      let c = cellP(m * 85.0, 680.0);
      let stone = smoothstep(0.04, 0.30, c.f2 - c.f1) * 0.8;
      let dome = stone * sat(1.0 - 1.5 * c.f1 * c.f1);
      var sc = vec3f(0.13 + 0.26 * c.id * c.id + 0.07 * c.id) * mix(vec3f(1.0), vec3f(1.10, 1.0, 0.84), sat(fract(c.id * 7.31) * 2.0 - 1.0));
      sc = mix(meanStone, sc, 0.5);                                                       // mostly still coated in binder
      if (fract(c.id * 13.7) > 0.93) { sc = vec3f(0.50, 0.49, 0.45); }                    // a quartz chip
      if (fract(c.id * 5.3) < 0.10) { sc = vec3f(0.055, 0.055, 0.06); }                   // trap rock
      let grit = vnP(m * 410.0, 3280.0);
      let am = mix(binder * (0.75 + 0.5 * grit), sc * (0.9 + 0.2 * grit), stone * mix(expose * 0.55, expose, sat(dome * 1.6)));
      albedo = mix(albedo, am, kMicro);
      slope += 0.5 * stone * c.dv * kMicro * mix(0.6, 1.0, age);
      h = mix(0.5, dome, kMicro);
      ao = mix(1.0, 0.72 + 0.28 * sat(dome * 1.5), kMicro);
    }
    albedo *= 0.72 + 0.56 * mott;
    rough += (mott - 0.5) * 0.16;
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
      let ej = abs(fract(lane) - 0.5) * 2.0 * ${(12.5 * FT).toFixed(3)};
      let jw = 0.5 * ${(25 * FT).toFixed(3)} - ej;                // metres to the joint
      let j = lineCov(jw, 0.014 + 0.01 * vnoise(vec2f(rs * 0.7, floor(lane))), fp) * smoothstep(0.25, 0.6, distress + 0.5 * vnoise(vec2f(rs * 0.02, floor(lane) * 3.7)));
      albedo = mix(albedo, vec3f(0.022), j * 0.9); h = mix(h, 0.0, j);
    }

    // Cracks (block cracking follows large cells; the old ones are sealed with rubberised bitumen: tar snakes).
    if (fp < 0.25) {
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
    } else {
      albedo *= 1.0 - 0.04 * distress;
    }
    // Patch repairs: rectangles of newer mix along the paving direction.
    {
      var pu = xz;
      if (onRwy >= 0) { pu = vec2f(rs, rc); }
      let cell = floor(pu / vec2f(46.0, 9.0));
      let hsh = hash22(cell + 91.0);
      if (hsh.x < distress * 0.5) {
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
    albedo *= 1.0 - 0.05 * wheel;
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
      let along = smoothstep(40.0, 290.0, x) * (1.0 - smoothstep(380.0, 980.0, x));
      if (along <= 0.0) { continue; }
      let ac = abs(rc);
      let lat = 0.50 * exp(-rc * rc / 60.0) + 0.50 * (exp(-(ac - 2.7) * (ac - 2.7) / 2.2) + 0.7 * exp(-(ac - 5.0) * (ac - 5.0) / 4.0));
      let streak = vnoise(vec2f(rs / 38.0, rc / 0.21)) * 0.6 + vnoise(vec2f(rs / 9.0, rc / 0.55 + 7.0)) * 0.4;
      // Single skid marks: one per cell of 30 m x 0.5 m, with its own start and length.
      let cell = floor(vec2f(x / 30.0, rc / 0.5));
      let hh = hash22(cell + f32(e) * 57.0 + 11.0);
      let fx = fract(x / 30.0); let fc = fract(rc / 0.5);
      let mark = step(hh.x, 0.55 * along * lat + 0.05) * smoothstep(0.0, 0.03, fx - hh.y * 0.5) * (1.0 - smoothstep(0.15, 0.5 + 0.4 * hh.x, fx - hh.y * 0.5)) * smoothstep(0.5, 0.3, abs(fc - 0.5) + 0.12 * hh.y);
      rubber = max(rubber, sat(wgt * along * lat * (0.25 + 1.5 * streak * streak) + 0.55 * mark * wgt));
    }
    if (grooved) {
      let fs = abs(dot(gx, R0.a.zw)) + abs(dot(gy, R0.a.zw));
      groove = pulseCover(rs, fs, 0.0381, 0.00635) * (1.0 - 0.75 * rubber);
      albedo *= 1.0 - 0.55 * groove;
      h = mix(h, 0.0, sat(groove));
      // The slot's walls where they are resolved.
      if (fs < 0.012) {
        let ph = fract(rs / 0.0381) * 0.0381;
        let wall = (smoothstep(0.0, 0.0015, ph) - smoothstep(0.00635 - 0.0015, 0.00635, ph)) ;
        let dwall = (step(ph, 0.0015) - step(0.00635 - 0.0015, ph) * step(ph, 0.00635)) * 1.1;
        slope += R0.a.zw * dwall * (1.0 - smoothstep(0.004, 0.012, fs)) * (1.0 - rubber) + 0.0 * wall;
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
    let uvp = vec2f((rs - (-2.0)) * 1.0, rc);   // placeholder to keep the expression tree simple
    let u = rs * R0.d.x + R0.d.z; let v = rc * R0.d.y + R0.d.w;
    let layer = i32(R0.b.w);
    let ax = R0.a.zw; let rt = vec2f(-R0.a.w, R0.a.z);
    let ux = vec2f(dot(gx, ax) / R0.b.z * R0.d.x, dot(gx, rt) * R0.d.y); let uy = vec2f(dot(gy, ax) / R0.b.z * R0.d.x, dot(gy, rt) * R0.d.y);
    let far = textureSampleGrad(paintT, anisoS, vec2f(u, v), layer, ux, uy).g;
    let dn = (textureSampleLevel(paintT, linS, vec2f(u, v), layer, 0.0).r - 0.5) * 2.0 * P.paint.z;
    let near = sat(0.5 - dn / max(fpMax, 1e-4));
    paintCov = mix(near, far, smoothstep(0.03, 0.12, fpMax)) + 0.0 * uvp.x;
    s.wearP = sat(R0.e.w + 0.9 * rubber + 0.25 * distress);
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
  let chip = vnoise(xz * 7.0) * 0.45 + vnoise(xz * 31.0) * 0.25 + (1.0 - s.h) * 0.30 * s.micro + 0.15 * (1.0 - s.micro);
  let kept = smoothstep(s.wearP * 0.95 - 0.12, s.wearP * 0.95 + 0.10, chip);
  let dirty = 0.80 + 0.20 * vnoise(xz * 2.2) - 0.25 * s.wearP;
  var col = paintColour(id) * dirty;
  col = mix(col, col * 0.12, s.rubber * 0.9);
  let k = cov * kept;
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

/** The pavement mesh's heights over the map grid G: { CELL, mw, mh, H, near, hAt(i, j), surfaceY(x, z) }. Pure. */
export function pavementHeights(G, sdfAt, groundAt) {
  const CELL = 4, mw = Math.floor((G.w - 1) * G.texel / CELL) + 1, mh = Math.floor((G.h - 1) * G.texel / CELL) + 1;
  // The 1 m lidar heights are stored in 0.1 m steps: averaged over the cell's neighbourhood the pavement is a plane again.
  const smooth = (x, z) => (groundAt(x, z) * 2 + groundAt(x + 4, z) + groundAt(x - 4, z) + groundAt(x, z + 4) + groundAt(x, z - 4) + groundAt(x + 3, z + 3) + groundAt(x - 3, z - 3) + groundAt(x + 3, z - 3) + groundAt(x - 3, z + 3)) / 10;
  const H = new Float32Array(mw * mh), near = new Uint8Array(mw * mh);
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) {
    const x = G.x0 + i * CELL, z = G.z0 + j * CELL;
    if (sdfAt(x, z) < CELL * 1.5 + 2) { near[j * mw + i] = 1; }
  }
  const need = new Uint8Array(mw * mh);
  for (let j = 0; j + 1 < mh; j++) for (let i = 0; i + 1 < mw; i++) if (near[j * mw + i] || near[j * mw + i + 1] || near[(j + 1) * mw + i] || near[(j + 1) * mw + i + 1]) { need[j * mw + i] = need[j * mw + i + 1] = need[(j + 1) * mw + i] = need[(j + 1) * mw + i + 1] = 1; }
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) if (need[j * mw + i]) H[j * mw + i] = smooth(G.x0 + i * CELL, G.z0 + j * CELL);
  const hAt = (i, j) => { i = Math.min(mw - 1, Math.max(0, i)); j = Math.min(mh - 1, Math.max(0, j)); return need[j * mw + i] ? H[j * mw + i] : NaN; };
  // The terrain under it is drawn unsmoothed, and wherever it is higher than the smoothed plane it shows through. So
  // the mesh rides on the upper envelope of the terrain's residual about that plane: D = the highest residual within
  // one cell of a vertex, M = its 3 x 3 maximum, E = M's 3 x 3 mean. Every M that E averages covers the
  // cells around the vertex, so the interpolated surface is nowhere under the sampled ground, and it stays smooth
  // (a grey-scale dilation followed by a mean no wider than it: Serra, Image Analysis and Mathematical Morphology, 1982).
  {
    const baseAt = (x, z) => {
      const fx = (x - G.x0) / CELL, fz = (z - G.z0) / CELL, i = Math.floor(fx), j = Math.floor(fz);
      const ha = hAt(i, j), hb = hAt(i + 1, j), hc = hAt(i, j + 1), hd = hAt(i + 1, j + 1);
      if (Number.isNaN(ha) || Number.isNaN(hb) || Number.isNaN(hc) || Number.isNaN(hd)) return NaN;
      const u = fx - i, v = fz - j;
      return u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
    };
    // At the drawn terrain's own posts (multiples of its finest spacing): between them its triangles are no higher.
    const post = (v) => Math.ceil(v / CLIP_S0) * CLIP_S0, D = new Float32Array(mw * mh), M = new Float32Array(mw * mh);
    for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) if (need[j * mw + i]) {
      const x = G.x0 + i * CELL, z = G.z0 + j * CELL; let d = 0;
      for (let b = post(z - 5); b <= z + 5; b += CLIP_S0) for (let a = post(x - 5); a <= x + 5; a += CLIP_S0) { const base = baseAt(a, b); if (!Number.isNaN(base)) d = Math.max(d, groundAt(a, b) - base); }
      D[j * mw + i] = d;
    }
    const pass = (src, dst, f) => { for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) if (need[j * mw + i]) {
      let acc = f === "max" ? 0 : 0, n = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const ii = i + a, jj = j + b; if (ii < 0 || jj < 0 || ii >= mw || jj >= mh || !need[jj * mw + ii]) continue; const v = src[jj * mw + ii]; if (f === "max") acc = Math.max(acc, v); else { acc += v; n++; } }
      dst[j * mw + i] = f === "max" ? acc : acc / n;
    } };
    pass(D, M, "max"); pass(M, D, "mean");
    for (let k = 0; k < H.length; k++) if (need[k]) H[k] += D[k];
  }
  /** The mesh's height at (x, z): the same two triangles per cell the GPU interpolates. Falls back to the ground. */
  const surfaceY = (x, z) => {
    const fx = (x - G.x0) / CELL, fz = (z - G.z0) / CELL, i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i + 1 >= mw || j + 1 >= mh) return groundAt(x, z);
    const ha = hAt(i, j), hb = hAt(i + 1, j), hc = hAt(i, j + 1), hd = hAt(i + 1, j + 1);
    if (Number.isNaN(ha) || Number.isNaN(hb) || Number.isNaN(hc) || Number.isNaN(hd)) return groundAt(x, z);
    const u = fx - i, v = fz - j;
    return u + v <= 1 ? ha + (hb - ha) * u + (hc - ha) * v : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
  };
  return { CELL, mw, mh, H, near, hAt, surfaceY };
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
  const sdfAt = (x, z) => {
    const fx = Math.min(G.w - 1.001, Math.max(0, (x - G.x0) / G.texel)), fz = Math.min(G.h - 1.001, Math.max(0, (z - G.z0) / G.texel));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, a = j * G.w + i, f = PV.field;
    return (((f[a] * (1 - u) + f[a + 1] * u) * (1 - v) + (f[a + G.w] * (1 - u) + f[a + G.w + 1] * u) * v) / 255 - 0.5) * 2 * band;
  };

  // ---- maps ----
  let mapA = new Uint8Array(n * 4), mapB = new Uint8Array(n * 4);
  const aprons = data.pavements.filter((p) => p.kind === "apron");
  const apronD = aprons.length ? encodeField(unionDistance(aprons.map((p) => p.rings), G, band), band) : new Uint8Array(n).fill(255);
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
  const RW = data.runways.slice().sort((a, b) => b.length - a.length).slice(0, MAX_RUNWAYS);
  const spec = { along: FIT.paint, across: 0.125, band: 1.0, margin: 2 };
  const maxT = Math.min(8192, device.limits.maxTextureDimension2D);
  let paints = RW.map((r) => runwayPaint(r.polygons, r.length, r.width, spec, maxT));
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
  const { CELL, mw, mh, H, near, hAt, surfaceY } = pavementHeights(G, sdfAt, groundAt);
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
    name: "pavement", surfaceY, slopeAt, field, setLines, sdfAt, runways: RW, apronLines,
    stats: { tris: I.length / 3, verts: V.length / 5, paint: [pw, ph, RW.length], photo: photo ? { file: photo.meta.file, slabs: photo.meta.slabs.length, stands: photo.meta.stands.length, lines: photo.meta.lines.length } : null },
    update(st) {
      const e = st.eye, env = shared.env;
      const mod = (v) => v - Math.floor(v / 8) * 8;
      UB[7] = env.time;
      UB.set([env.wet, env.puddles, Q.get("retro") === "0" ? 0 : 1, num("pavdbg", 0)], 8);
      UB.set([mod(e[0]), mod(e[2]), num("pavlift", 0.03), num("pavliftk", 0.0006)], 12);
      device.queue.writeBuffer(ubuf, 0, UB);
    },
    drawGBuffer(pass) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      pass.setVertexBuffer(0, vbuf); pass.setIndexBuffer(ibuf, "uint32"); pass.drawIndexed(I.length);
      if (lineCount) { pass.setPipeline(linePipeline); pass.setVertexBuffer(0, lineV); pass.setIndexBuffer(lineI, "uint32"); pass.drawIndexed(lineCount); }
    },
  };
}
