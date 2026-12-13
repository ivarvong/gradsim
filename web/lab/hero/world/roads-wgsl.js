// The road surface as a function of road coordinates (s metres along the centreline, t metres to the right of it):
// asphalt by age with aggregate, wheel-track polish, oil, sealed cracks and patches; paint (centre, lane, edge lines,
// stop bars, crosswalks) with wear; kerb and sidewalk in town; ballasted railway track; wetness and puddles.
// One function, two users: the deferred decal that lays roads over whatever ground is drawn (roads.js) and the bridge
// decks, which are real geometry. Everything is analytic and box-filtered by the pixel's footprint (fw), so paint
// fades to its true coverage with distance instead of shimmering. All CHOSEN looks; dimensions come from the style.
export const ROAD_UNIFORM_WGSL = /* wgsl */`
struct RStyle { a: vec4f, b: vec4f, c: vec4f, d: vec4f }
// a: lanes, lane width, left shoulder, right shoulder   b: centre kind, edge lines, dash on m, dash period m
// c: kerb width, sidewalk width, age 0..1, paint wear   d: line width, one-way, far distance, kind (0 road, 1 rail)
struct RoadU {
  env: vec4f,        // wet, puddles, night, time
  white: vec4f,      // paint albedo, w = stop bar width
  yellow: vec4f,     // w = stop setback
  misc: vec4f,       // crosswalk depth, ladder bar, ladder period, drive side (+1 right)
  styles: array<RStyle, 8>,
}`;

export const ROAD_SURFACE_WGSL = /* wgsl */`
struct Surf { albedo: vec3f, rough: f32, slope: vec2f, metal: f32, cov: f32, ao: f32 }
fn boxCov(x: f32, lo: f32, hi: f32, fw: f32) -> f32 { let h = max(fw, 0.002) * 0.5; return sat((min(x + h, hi) - max(x - h, lo)) / (2.0 * h)); }
fn dashCov(s: f32, period: f32, on: f32, fw: f32) -> f32 {
  let m = s - floor(s / period) * period;
  let c = boxCov(m, 0.0, on, fw) + boxCov(m - period, 0.0, on, fw);
  return mix(c, on / period, sat(fw / period * 2.0 - 0.6));
}
fn railSurface(sAbs: f32, t: f32, fw: vec2f, S: RStyle, seed: f32) -> Surf {
  var o: Surf;
  let tracks = S.a.x; let spacing = S.a.y; let bedHalf = tracks * spacing * 0.5 + S.a.z;
  let rag = (vnoise(vec2f(sAbs * 0.3, seed * 91.0)) - 0.5) * 0.7;
  o.cov = boxCov(abs(t), -1.0, bedHalf + rag, fw.y);
  // Ballast: crushed stone, grey-brown, rust-stained between the rails.
  let g = vnoise(vec2f(sAbs, t) * 9.0) * 0.6 + vnoise(vec2f(sAbs, t) * 31.0) * 0.4;
  let detail = sat(1.0 - fw.y * 4.0);
  var alb = vec3f(0.17, 0.155, 0.14) * (0.8 + 0.4 * mix(0.5, g, detail)) * (0.9 + 0.2 * vnoise(vec2f(sAbs * 0.02, t * 0.3)));
  var rough = 0.95; var metal = 0.0;
  let u = t / spacing + tracks * 0.5; let tc = (fract(u) - 0.5) * spacing;        // metres from this track's centre
  let inTrack = step(0.0, u) * step(u, tracks);
  // Sleepers (concrete, 2.6 m long, every 0.6 m) and the stained four-foot.
  let sl = boxCov(abs(tc), -1.0, 1.3, fw.y) * dashCov(sAbs, 0.6, 0.26, fw.x) * inTrack;
  alb = mix(alb, vec3f(0.30, 0.29, 0.27), sl * 0.85);
  alb *= 1.0 - 0.25 * inTrack * exp(-tc * tc / 0.5);
  // Rails: 1.435 m gauge, 70 mm heads, polished steel on top, rust on the web.
  let rc = boxCov(abs(tc), 0.7175 - 0.035, 0.7175 + 0.035, fw.y) * inTrack;
  let rust = boxCov(abs(tc), 0.7175 - 0.09, 0.7175 + 0.09, fw.y) * inTrack;
  alb = mix(alb, vec3f(0.16, 0.085, 0.05), rust * 0.8);
  alb = mix(alb, vec3f(0.56, 0.57, 0.58), rc); rough = mix(rough, 0.28, rc); metal = rc;
  o.albedo = alb; o.rough = rough; o.metal = metal; o.slope = (vec2f(g, vnoise(vec2f(t, sAbs) * 9.0)) - 0.5) * 0.5 * detail * (1.0 - rc); o.ao = 1.0;
  return o;
}
// ja / jb: x = metres to the edge of the junction box ahead / behind (negative inside it), y = its type
// (0 none, 1 through, 2 stop bar, 3 stop bar and crosswalk).
fn roadSurface(sAbs: f32, tIn: f32, fw: vec2f, S: RStyle, urban: f32, ja: vec2f, jb: vec2f, seed: f32) -> Surf {
  if (S.d.w > 0.5) { return railSurface(sAbs, tIn, fw, S, seed); }
  var o: Surf;
  let drive = RU.misc.w; let t = tIn * drive;
  let lanes = S.a.x; let lw = S.a.y; let half = lanes * lw * 0.5; let oneway = S.d.y > 0.5;
  let st = vec2f(sAbs, t);
  let inBox = min(ja.x, jb.x) < 0.0;
  // ---- zones across the road ----
  let rag = (vnoise(vec2f(sAbs * 0.45, seed * 57.0 + sign(t) * 9.0)) - 0.5) * 0.5 * (1.0 - urban) + (vnoise(vec2f(sAbs * 0.06, seed * 11.0 + sign(t))) - 0.5) * 0.4 * (1.0 - urban);
  let eL = -(half + S.a.z); let eR = half + S.a.w;
  let paved = boxCov(t, eL - rag, eR + rag, fw.y);
  let kw = S.c.x * urban; let sw = S.c.y * urban;
  let outside = max(eL - t, t - eR);                                   // metres beyond the paved edge
  var kerb = 0.0; var walk = 0.0;
  if (urban > 0.5 && !inBox) {
    kerb = boxCov(outside, 0.0, kw, fw.y);
    walk = boxCov(outside, kw, kw + sw + (vnoise(vec2f(sAbs * 0.8, seed * 3.0)) - 0.5) * 0.12, fw.y);
  }
  o.cov = sat(paved + kerb + walk);
  if (o.cov <= 0.002) { return o; }
  let detail = sat(1.0 - fw.y * 3.0);                                 // close enough to resolve decimetres
  let fine = sat(1.0 - fw.y * 25.0);
  // ---- asphalt ----
  let age = sat(S.c.z + (seed - 0.5) * 0.5 + (vnoise(vec2f(sAbs * 0.004, seed * 50.0)) - 0.5) * 0.35);
  var alb = mix(vec3f(0.040, 0.041, 0.044), vec3f(0.150, 0.146, 0.138), age);
  alb *= 0.88 + 0.24 * fbm(st * vec2f(0.035, 0.3) + seed * 13.0);    // paving passes and weathering, stretched along the road
  let agg = vnoise(st * 55.0) * 0.6 + vnoise(st * 19.0) * 0.4;
  alb *= 1.0 + (agg - 0.5) * 0.5 * fine;
  var rough = mix(0.78, 0.9, age);
  var slope = (vec2f(agg, vnoise(st.yx * 55.0 + 7.0)) - 0.5) * 0.55 * fine;
  // Lanes: wheel tracks polish and darken, an oil line down the middle that thickens where traffic waits.
  let u = (t + half) / lw; let inWay = step(0.0, u) * step(u, lanes);
  let lm = (fract(u) - 0.5) * lw;
  let track = exp(-pow((abs(lm) - 0.85) / 0.30, 2.0)) * inWay;
  let wait = sat(1.0 - min(ja.x, jb.x) / 35.0) * step(1.5, max(ja.y, jb.y));
  let oil = exp(-lm * lm / 0.16) * inWay * (0.05 + 0.2 * wait);
  alb *= 1.0 - 0.13 * track * age - oil;
  rough -= 0.16 * track * age;
  if (detail > 0.0 && !inBox) {
    // Longitudinal cracks along the paving joints (lane edges), sealed with tar on older roads.
    let kj = clamp(round(u), 0.0, lanes); let tj = -half + kj * lw + (vnoise(vec2f(sAbs * 0.3, kj + seed * 7.0)) - 0.5) * 0.3;
    let sealed = step(0.5, age) * step(0.4, hash21(vec2f(floor(sAbs / 60.0), kj + seed * 31.0)));
    let wj = mix(0.02, 0.07, sealed) * step(0.3, age);
    var crack = boxCov(t, tj - wj * 0.5, tj + wj * 0.5, fw.y) * step(vnoise(vec2f(sAbs * 0.08, kj)), 0.3 + 0.6 * age);
    var tar = crack * sealed;
    // Transverse cracks every few metres on old asphalt.
    let cell = floor(sAbs / 7.0); let h = hash22(vec2f(cell, floor(seed * 64.0)));
    let lane = floor(clamp(u, 0.0, lanes - 1.0));
    let sc = (cell + 0.2 + 0.6 * h.x) * 7.0 + (vnoise(vec2f(t * 0.7, cell)) - 0.5) * 0.7;
    let has = step(h.y, age * age * 0.8) * paved;
    let sealT = step(0.55, fract(h.x * 7.3));
    let ct = boxCov(sAbs, sc - mix(0.01, 0.035, sealT), sc + mix(0.01, 0.035, sealT), fw.x) * has;
    crack = max(crack, ct); tar = max(tar, ct * sealT);
    // Patches: a rectangle of newer asphalt in one lane with a tar joint.
    let pc = vec2f(floor(sAbs / 37.0), lane); let ph = hash22(pc + seed * 5.0);
    if (ph.x < 0.25 * age && inWay > 0.5) {
      let c = vec2f((pc.x + 0.3 + 0.4 * ph.y) * 37.0, -half + (lane + 0.5) * lw);
      let hs = vec2f(2.0 + 5.0 * fract(ph.y * 9.1), lw * 0.46);
      let d = abs(st - c) - hs;
      let inside = boxCov(d.x, -99.0, 0.0, fw.x) * boxCov(d.y, -99.0, 0.0, fw.y);
      let edge = inside * sat(1.0 - min(-d.x, -d.y) / 0.06) * step(max(d.x, d.y), 0.0);
      alb = mix(alb, vec3f(0.052, 0.052, 0.055) * (0.85 + 0.3 * agg), inside * 0.9);
      tar = max(tar, edge);
    }
    alb = mix(alb, alb * 0.35, crack * detail);
    alb = mix(alb, vec3f(0.012), tar * detail); rough = mix(rough, 0.3, tar * detail);
  }
  // ---- paint ----
  if (!inBox) {
    let lwid = S.d.x; var white = 0.0; var yellow = 0.0;
    let stopAt = RU.yellow.w + RU.misc.x + 0.6;                        // where lines end before a stop bar
    let aheadD = select(jb, ja, t > 0.0 || oneway);                     // the junction this half of the road drives toward
    let clearA = select(1.0, step(stopAt + RU.white.w, ja.x), ja.y > 1.5) * step(0.0, ja.x);
    let clearB = select(1.0, step(stopAt + RU.white.w, jb.x), jb.y > 1.5) * step(0.0, jb.x);
    let clear = clearA * clearB;
    let dash = dashCov(sAbs, S.b.w, S.b.z, fw.x);
    let kb = clamp(round(u), 1.0, lanes - 1.0); let tb = -half + kb * lw;
    let isCentre = !oneway && abs(kb - lanes * 0.5) < 0.25;
    if (!isCentre && lanes > 1.5) { white += boxCov(t, tb - lwid * 0.5, tb + lwid * 0.5, fw.y) * dash; }
    if (!oneway) {
      if (S.b.x > 0.5 && S.b.x < 1.5) { yellow += boxCov(abs(t), 0.5 * lwid, 1.5 * lwid, fw.y); }
      if (S.b.x > 1.5) { yellow += boxCov(t, -lwid * 0.5, lwid * 0.5, fw.y) * dash; }
    }
    if (S.b.y > 0.5) {
      let eInset = lwid;
      if (oneway) { yellow += boxCov(t, -half + eInset - lwid * 0.5, -half + eInset + lwid * 0.5, fw.y); white += boxCov(t, half - eInset - lwid * 0.5, half - eInset + lwid * 0.5, fw.y); }
      else { white += boxCov(abs(t), half - eInset - lwid * 0.5, half - eInset + lwid * 0.5, fw.y); }
    }
    white *= clear; yellow *= clear;
    // Stop bar across the approach lanes; crosswalk (ladder) across the whole road at a type-3 junction.
    if (aheadD.y > 1.5) {
      let lo = select(0.0, -half, oneway);
      white = max(white, boxCov(aheadD.x, stopAt, stopAt + RU.white.w, fw.x) * boxCov(t, lo, half, fw.y));
    }
    for (var k = 0; k < 2; k++) {
      let j = select(jb, ja, k == 0);
      if (j.y > 2.5) {
        let bars = dashCov(t + half, RU.misc.z, RU.misc.y, fw.y);
        white = max(white, boxCov(j.x, 0.5, 0.5 + RU.misc.x, fw.x) * bars * boxCov(abs(t), -1.0, half + 0.2, fw.y));
      }
    }
    let wearN = vnoise(vec2f(sAbs * 0.9, t * 4.0)) * 0.6 + vnoise(vec2f(sAbs * 5.0, t * 18.0)) * 0.4;
    let worn = 1.0 - S.c.w * smoothstep(0.3, 0.75, wearN + 0.35 * track) * (0.4 + 0.6 * detail);
    white = sat(white) * worn; yellow = sat(yellow) * worn;
    alb = mix(alb, RU.white.rgb * (0.9 + 0.2 * agg * fine), white * paved);
    alb = mix(alb, RU.yellow.rgb * (0.9 + 0.2 * agg * fine), yellow * paved);
    rough = mix(rough, 0.6, max(white, yellow) * paved);
  }
  // Gutter and edge dirt.
  let edgeD = min(t - eL, eR - t);
  alb *= 1.0 - 0.22 * sat(1.0 - edgeD / mix(1.2, 0.6, urban)) * (0.6 + 0.8 * vnoise(vec2f(sAbs * 0.4, seed * 5.0)));
  var ao = 1.0;
  // ---- kerb and sidewalk ----
  if (kerb + walk > 0.0) {
    let conc = vec3f(0.33, 0.325, 0.31) * (0.85 + 0.3 * vnoise(vec2f(sAbs * 0.5, outside * 3.0 + seed * 9.0))) * (0.92 + 0.16 * agg * fine);
    let joint = 1.0 - 0.5 * dashCov(sAbs, 1.5, 0.03, fw.x) * detail;
    let k = sat(kerb + walk) * (1.0 - paved * 0.0);
    alb = mix(alb, conc * joint, sat(kerb + walk));
    rough = mix(rough, 0.86, k);
    slope = mix(slope, slope * 0.5, k);
    // The kerb face: a bevel that turns the normal toward the road, and the shadowed line at its foot.
    let face = kerb * sat(1.0 - abs(outside - kw * 0.35) / max(kw * 0.5, fw.y));
    slope.y += -sign(t) * drive * 1.4 * face * sat(1.0 - fw.y * 2.0);
    ao = 1.0 - 0.45 * boxCov(outside, -0.12, 0.03, fw.y);
  }
  // ---- water on the road ----
  let wet = RU.env.x;
  if (wet > 0.0) {
    let low = fbm(st * vec2f(0.05, 0.25) + seed * 3.0) + 0.22 * track - 0.12 * sat(kerb + walk);
    let puddle = smoothstep(0.62 - 0.3 * RU.env.y, 0.7 - 0.3 * RU.env.y, low) * sat(RU.env.y * 4.0);
    alb *= mix(1.0, 0.55, wet);
    rough = mix(rough, 0.22, wet * 0.85);
    rough = mix(rough, 0.03, puddle); slope *= 1.0 - puddle; alb *= 1.0 - 0.3 * puddle;
  }
  o.albedo = alb; o.rough = clamp(rough, 0.03, 1.0); o.slope = slope; o.metal = 0.0; o.ao = ao;
  return o;
}`;
