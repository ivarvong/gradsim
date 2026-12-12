// The hero prototype's aircraft: the Cessna 172 as CPU meshes for a PBR deferred renderer (buildC172), its instrument
// faces as a 2D-canvas atlas (panelAtlas), and a flight on final to the home runway flown by the real core (createFlight).
// No WebGL, no DOM at import time; runs in node (test with `node`), and in a browser as a plain ES module.
//
// BODY FRAME B of everything this module returns (meshes, hinges, eye, lights, bodyToW):
//     x forward, y up, z right (to the right wing), metres, right-handed (x cross y = z),
//     origin at the physics model's centre of gravity (the point whose lat/lon/height the core reports).
// The page's own body axes are x forward, y right, z down (aircraft/c172-geometry.js); B = (x, -z, y) of those, a proper
// rotation, so windings are unchanged. Triangles are counter-clockwise seen from their front (the side their normals
// point to): draw every part with back faces culled (see buildC172 on why that matters for the two glass layers).
//
// A HINGE { point, axis, kind } is a line in B. A deflection `a` (radians) is the right-handed rotation by `a` about
// `axis` through `point` (hingeMatrix). Sign conventions, the same in createFlight().state():
//     aileronL, aileronR, elevator, flapL, flapR: positive = trailing edge DOWN;  rudder: positive = trailing edge RIGHT;
//     prop (and the spinner): positive = clockwise seen from the cockpit, the way the engine turns it;
//     wheelL, wheelR, noseWheel: positive = rolling forward.
import { toW } from "./frame.js";
import { IN, fs, wl, at as stationAt, SECTIONS, sectionAt, THRUST_WL, PROP_FS, SPINNER_TIP_FS, PROP_DIAMETER_IN, WING_STATION, GEAR_BODY,
  TAIL_WL, FIN_TIP_WL, EYE, CORE_EYE, LAMPS } from "../../../aircraft/c172-geometry.js";
import { buildCabin, MAT as CAB, PARTS as CABPART, partTransforms, HOLES, INSTRUMENTS, PANEL_N, onPanel } from "../../../aircraft/c172-cabin.js";
import { INST } from "../../../aircraft/c172-faces-glsl.js";
import { drawFaces, CELLS, GRID as INK_GRID, DUAL, fuelFraction, oilTFraction, oilPFraction, OIL_T, OIL_P, ammAngle, SUCTION, suctionAngle,
  suctionEstimate, ballTravel, AI_PITCH, CDI_FULL, altimeterAngles } from "../../../aircraft/c172-faces.js";
import { asiAngle, vsiAngle, tachAngle, tcTilt } from "../../../panel.js";
import { C172P, ENGINE, readPanel, panelState, panelConfig, readSystems } from "../../../instruments.js";
import { loadCore, quantise } from "../../../sim-host.js";
import { parseTile, runwayEnd, finalApproach, bearingAndDistance, localFrame, relate } from "../../../world.js";
import { establishFinal, flySettle, APPROACH } from "../../../spawn-trim.js";
import { createAssist, stepAssist, ballOf } from "../../../pilot.js";

const D = Math.PI / 180, KT = 0.514444, FT = 0.3048;

// ---- small vector helpers ------------------------------------------------------------------------------------------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** The page's body axes (x forward, y right, z down) to B (x forward, y up, z right). */
const toB = (v) => [v[0], -v[2], v[1]];

// =====================================================================================================================
// A. The Cessna 172
// =====================================================================================================================

/**
 * Materials. baseColor is linear (not sRGB). Paint values are the page's own (layers/aircraft.js AC_FS: white under a
 * weathered polyurethane clear coat, roughness 0.45, coat 0.6 at roughness 0.2; the stripe and pinstripe colours of its
 * `region`); cabin values are aircraft/c172-cockpit.js's. `texture: "panelAtlas"` marks the one textured material.
 * ILLUSTRATIVE: the scheme is a generic 1980s 172's, no operator's.
 */
export const MATERIALS = [
  { name: "paintWhite", baseColor: [0.78, 0.78, 0.76], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "paintStripe", baseColor: [0.03, 0.06, 0.16], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "paintPinstripe", baseColor: [0.50, 0.34, 0.08], metallic: 0, roughness: 0.45, clearcoat: 0.6, clearcoatRoughness: 0.2, transmission: 0, emissive: [0, 0, 0] },
  { name: "doorSeam", baseColor: [0.27, 0.27, 0.265], metallic: 0, roughness: 0.6, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "aluminiumPolished", baseColor: [0.913, 0.922, 0.924], metallic: 1, roughness: 0.12, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "aluminiumBare", baseColor: [0.776, 0.784, 0.785], metallic: 1, roughness: 0.38, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "rubber", baseColor: [0.03, 0.03, 0.03], metallic: 0, roughness: 0.85, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "matteBlack", baseColor: [0.02, 0.02, 0.02], metallic: 0, roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "darkTrim", baseColor: [0.12, 0.12, 0.12], metallic: 0, roughness: 0.85, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "glass", baseColor: [1, 1, 1], metallic: 0, roughness: 0.03, clearcoat: 0, clearcoatRoughness: 0, transmission: 1, ior: 1.5, transmittance: 0.92, emissive: [0, 0, 0] },
  { name: "propTipWhite", baseColor: [0.75, 0.75, 0.75], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "propTipRed", baseColor: [0.5, 0.03, 0.03], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // The cabin.
  { name: "instrumentFace", baseColor: [1, 1, 1], texture: "panelAtlas", metallic: 0, roughness: 0.55, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "instrumentPanel", baseColor: [0.095, 0.096, 0.100], metallic: 0, roughness: 0.86, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "bezel", baseColor: [0.016, 0.016, 0.016], metallic: 0, roughness: 0.38, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "glareshield", baseColor: [0.032, 0.032, 0.031], metallic: 0, roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "interiorPlastic", baseColor: [0.42, 0.40, 0.36], metallic: 0, roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "headliner", baseColor: [0.55, 0.53, 0.48], metallic: 0, roughness: 0.95, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "seatFabric", baseColor: [0.16, 0.17, 0.20], metallic: 0, roughness: 0.9, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "carpet", baseColor: [0.07, 0.075, 0.085], metallic: 0, roughness: 1, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "blackPlastic", baseColor: [0.022, 0.022, 0.022], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "cabinMetal", baseColor: [0.78, 0.78, 0.76], metallic: 1, roughness: 0.22, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "redPlastic", baseColor: [0.50, 0.025, 0.02], metallic: 0, roughness: 0.4, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "whitePlastic", baseColor: [0.70, 0.70, 0.68], metallic: 0, roughness: 0.5, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "radioScreen", baseColor: [0.012, 0.014, 0.013], metallic: 0, roughness: 0.25, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  // The flood and dome lamps' lenses: unlit here (emissive 0); LIGHTS gives their candela for a renderer that lights them.
  { name: "lampLens", baseColor: [0.6, 0.6, 0.6], metallic: 0, roughness: 0.3, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "postVinyl", baseColor: [0.105, 0.105, 0.11], metallic: 0, roughness: 0.7, clearcoat: 0, clearcoatRoughness: 0, transmission: 0, emissive: [0, 0, 0] },
  { name: "instrumentGlass", baseColor: [1, 1, 1], metallic: 0, roughness: 0.05, clearcoat: 0, clearcoatRoughness: 0, transmission: 1, ior: 1.5, transmittance: 0.96, emissive: [0, 0, 0] },
];
const M = Object.fromEntries(MATERIALS.map((m, i) => [m.name, i]));
/** aircraft/c172-cabin.js MAT -> MATERIALS index. */
const CAB_MAT = { [CAB.face]: M.instrumentFace, [CAB.panel]: M.instrumentPanel, [CAB.bezel]: M.bezel, [CAB.glare]: M.glareshield, [CAB.trim]: M.interiorPlastic,
  [CAB.liner]: M.headliner, [CAB.seat]: M.seatFabric, [CAB.carpet]: M.carpet, [CAB.black]: M.blackPlastic, [CAB.metal]: M.cabinMetal, [CAB.red]: M.redPlastic,
  [CAB.white]: M.whitePlastic, [CAB.rubber]: M.rubber, [CAB.label]: M.instrumentPanel, [CAB.screen]: M.radioScreen, [CAB.lens]: M.lampLens, [CAB.glass]: M.instrumentGlass,
  [CAB.window]: M.glass, [CAB.post]: M.postVinyl };

// ---- The airframe's numbers, as layers/aircraft.js has them (page axes: x forward, y right, z down) --------------------
const STATIONS = SECTIONS.map(([station, top, bottom, half, e]) => [fs(station), wl(top), wl(bottom), half * IN, e]);
const THRUST_Z = wl(THRUST_WL), PROP_X = fs(PROP_FS), PROP_R = PROP_DIAMETER_IN * IN / 2;
const WING = { root: WING_STATION.rootBL * IN, le: fs(WING_STATION.le), chord: WING_STATION.chord * IN, tipChord: 1.12, taperFrom: 2.55, tip: 5.46, z: wl(WING_STATION.lower + 3.5), dihedral: 1.733 * D };
const GEAR = GEAR_BODY;
const TAIL_Z = wl(TAIL_WL), FIN_Z = wl(TAIL_WL - 1), FIN_TIP_Z = wl(FIN_TIP_WL);
const PART = { body: 0, leftAileron: 1, rightAileron: 2, elevator: 3, rudder: 4 };
/** Control travel (radians), TCDS 3A12; flaps 0, 10, 20, 30 degrees. */
export const TRAVEL = { elevatorUp: 28 * D, elevatorDown: 23 * D, aileronUp: 20 * D, aileronDown: 15 * D, rudder: 16.17 * D, flap: 30 * D };
/** Where the pieces are cut: flap and aileron spans (m from the centreline), and the chord fractions of their noses. */
const CUT = { flapTo: 2.9, aileronTo: 5.1, tipFrom: 5.4, flapT: 0.70, aileronT: 0.75, gap: 0.005, elevatorT: 0.59, rudderT: 0.59, tailFixedT: 0.58, spinnerR: 0.18 };

/** NACA 4-digit thickness and camber at chord fraction t: [upper, lower] offsets (up positive, of chord). */
function naca(t, camber, pos, thick) {
  const yt = 5 * thick * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1015 * t ** 4);
  const yc = camber === 0 ? 0 : t < pos ? camber / (pos * pos) * (2 * pos * t - t * t) : camber / ((1 - pos) ** 2) * (1 - 2 * pos + 2 * pos * t - t * t);
  return [yc + yt, yc - yt];
}
const wingChord = (y) => (Math.abs(y) <= WING.taperFrom ? WING.chord : WING.chord + (WING.tipChord - WING.chord) * (Math.abs(y) - WING.taperFrom) / (WING.tip - WING.taperFrom));
const wingZ = (y) => WING.z - Math.abs(y) * Math.tan(WING.dihedral);
const htLe = (y) => -4.40 - Math.abs(y) * 0.12, htCh = (y) => 1.2 - Math.abs(y) / 1.725 * 0.3;
const finAt = (h) => ({ z: FIN_Z + h * (FIN_TIP_Z - FIN_Z), xle: -3.95 - h * 1.15, chord: 1.55 - h * 0.75 });

/**
 * The page's paint scheme and glazing as a function of the body position and normal (page axes): a port of
 * layers/aircraft.js AC_FS `region`, which the page evaluates per fragment. 0 paint, 1 glass, 2 stripe, 3 door seam,
 * 4 pinstripe; 5 the anti-glare panel on the cowl's deck, which is NOT in the page's scheme (added here because the
 * hero wants one: from the nose bowl to the windscreen's base, 0.24 m either side; ILLUSTRATIVE).
 */
function paintRegion(b, n, antiGlare) {
  const [x, y, z] = b, ay = Math.abs(y);
  if (x < fs(7.5) && x > fs(33) && z < wl(16.4) + ay * 0.16 && n[0] > 0.06) return 1;
  const side = Math.abs(n[1]) > 0.5;
  if (side && z < wl(13) && z > wl(28.5) && x < fs(30.5) + (z - wl(13)) * 0.29 && x > fs(62.5)) return 1;
  if (side && z < wl(13.5) && z > wl(28) + Math.max(0, fs(88) - x) * 0.25 && x < fs(68.5) && x > fs(98) + (z - wl(13.5)) * 0.6) return 1;
  if (n[2] < -0.45 && x < fs(92) && x > fs(112) && ay < 0.34 && z < wl(22.5)) return 1;
  if (side && Math.abs(x - fs(28) - (z - wl(13)) * 0.29) < 0.012 && z > wl(40) && z < wl(-19)) return 3;
  if (side && Math.abs(x - fs(65.3)) < 0.010 && z > wl(40) && z < wl(-19)) return 3;
  const sweep = Math.max(0, -3.9 - x) * 0.22;
  if (side && z > 0.10 - sweep && z < 0.21 - sweep && x > -5.3 && x < 1.95) return 2;
  if (side && z > 0.235 - sweep && z < 0.265 - sweep && x > -5.0 && x < 1.9) return 4;
  if (x < -4.6 && Math.abs(n[1]) > 0.6 && z < -0.90 && z > -1.05) return 2;
  if (x < -4.6 && Math.abs(n[1]) > 0.6 && z < -1.08 && z > -1.12) return 4;
  if (antiGlare && n[2] < -0.7 && ay < 0.24 && x >= fs(7.5) && x < fs(-30)) return 5;
  return 0;
}
const REGION_MAT = [M.paintWhite, M.glass, M.paintStripe, M.doorSeam, M.paintPinstripe, M.matteBlack];

// ---- Mesh tools --------------------------------------------------------------------------------------------------------

/**
 * Indexed vertices with normals from loose triangles: positions are welded (10 micrometres), and a corner's normal is
 * the angle-weighted mean of the face normals around its vertex that lie within `crease` degrees of its own face's.
 * So a surface is smooth where it is smooth and an edge sharper than the crease is a hard edge (the vertex is split).
 */
function creased(tris, crease = 40) {
  const cosC = Math.cos(crease * D), ids = new Map(), P = [], faces = [], around = [];
  const id = (p) => { const k = Math.round(p[0] * 1e5) + "," + Math.round(p[1] * 1e5) + "," + Math.round(p[2] * 1e5); let i = ids.get(k); if (i === undefined) { i = P.push(p) - 1; ids.set(k, i); around.push([]); } return i; };
  for (const t of tris) {
    const a = id(t[0]), b = id(t[1]), c = id(t[2]);
    if (a === b || b === c || c === a) continue;
    const g = cross(sub(P[b], P[a]), sub(P[c], P[a])), l = Math.hypot(g[0], g[1], g[2]);
    if (l < 1e-12) continue;
    const f = faces.push({ v: [a, b, c], n: [g[0] / l, g[1] / l, g[2] / l], tag: t[3] }) - 1;
    [a, b, c].forEach((v, k) => {
      const e1 = unit(sub(P[[a, b, c][(k + 1) % 3]], P[v])), e2 = unit(sub(P[[a, b, c][(k + 2) % 3]], P[v]));
      around[v].push([f, Math.acos(Math.max(-1, Math.min(1, dot(e1, e2))))]);
    });
  }
  const V = [], T = [], seen = new Map();
  for (const f of faces) {
    const out = [];
    for (const v of f.v) {
      let n = [0, 0, 0];
      for (const [g, w] of around[v]) if (dot(faces[g].n, f.n) >= cosC) n = add(n, mul(faces[g].n, w));
      n = unit(n);
      const k = v + ":" + Math.round(n[0] * 500) + "," + Math.round(n[1] * 500) + "," + Math.round(n[2] * 500);
      let i = seen.get(k);
      if (i === undefined) { i = V.push({ p: P[v], n }) - 1; seen.set(k, i); }
      out.push(i);
    }
    T.push([out[0], out[1], out[2], f.tag]);
  }
  return { V, T };
}

/**
 * Cut an indexed mesh along the boundaries of `classify(vertex) -> integer`, so that every triangle lies in one class
 * and the boundary is the classifier's own line, not the mesh's edges. First `rounds` passes halve every edge that a
 * boundary crosses (an edge is probed at its quarter points, so a band narrower than the mesh is found); then every
 * edge whose ends differ gets a vertex where the class changes (bisection), and its triangles are split there. An edge
 * is decided on its own, so neighbours stay joined. Returns T as [a, b, c, class]; V grows (attributes interpolated).
 */
function splitByClass(V, T, classify, rounds = 2) {
  const cls = V.map(classify), K = 67108864;
  const lerpV = (a, b, t) => {
    const A = V[a], B = V[b], v = { p: mix(A.p, B.p, t), n: unit(mix(A.n, B.n, t)) };
    if (A.uv) v.uv = [A.uv[0] + (B.uv[0] - A.uv[0]) * t, A.uv[1] + (B.uv[1] - A.uv[1]) * t];
    if (A.ao !== undefined) v.ao = A.ao + (B.ao - A.ao) * t;
    return v;
  };
  let tris = T.map((t) => [t[0], t[1], t[2]]);
  for (let r = 0; r < rounds; r++) {
    const mid = new Map();
    const halve = (a, b) => {
      const lo = Math.min(a, b), hi = Math.max(a, b), k = lo * K + hi;
      let m = mid.get(k);
      if (m === undefined) {
        let need = cls[lo] !== cls[hi];
        if (!need) for (const t of [0.25, 0.5, 0.75]) if (classify(lerpV(lo, hi, t)) !== cls[lo]) { need = true; break; }
        if (need) { const v = lerpV(lo, hi, 0.5); m = V.push(v) - 1; cls.push(classify(v)); } else m = -1;
        mid.set(k, m);
      }
      return m;
    };
    const next = [];
    for (const [a, b, c] of tris) {
      const ab = halve(a, b), bc = halve(b, c), ca = halve(c, a), n = (ab >= 0) + (bc >= 0) + (ca >= 0);
      if (n === 0) next.push([a, b, c]);
      else if (n === 3) next.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
      else if (n === 1) { if (ab >= 0) next.push([a, ab, c], [ab, b, c]); else if (bc >= 0) next.push([a, b, bc], [a, bc, c]); else next.push([a, b, ca], [ca, b, c]); }
      else if (ab < 0) next.push([c, ca, bc], [ca, a, bc], [a, b, bc]);
      else if (bc < 0) next.push([a, ab, ca], [ab, b, ca], [b, c, ca]);
      else next.push([b, bc, ab], [bc, c, ab], [c, a, ab]);
    }
    tris = next;
  }
  const cuts = new Map();
  const cut = (a, b) => {
    const lo = Math.min(a, b), hi = Math.max(a, b), k = lo * K + hi;
    let m = cuts.get(k);
    if (m === undefined) {
      let t0 = 0, t1 = 1;
      for (let i = 0; i < 14; i++) { const tm = (t0 + t1) / 2; if (classify(lerpV(lo, hi, tm)) === cls[lo]) t0 = tm; else t1 = tm; }
      m = V.push(lerpV(lo, hi, (t0 + t1) / 2)) - 1; cls.push(-1);
      cuts.set(k, m);
    }
    return m;
  };
  const out = [];
  for (const [a, b, c] of tris) {
    const A = cls[a], B = cls[b], C = cls[c];
    if (A === B && B === C) { out.push([a, b, c, A]); continue; }
    // One corner alone in its class: p, with q and r after it in winding order.
    const lone = (p, q, r, cp, cq) => { const pq = cut(p, q), rp = cut(r, p); out.push([p, pq, rp, cp], [pq, q, r, cq], [pq, r, rp, cq]); };
    if (A === B) lone(c, a, b, C, A);
    else if (B === C) lone(a, b, c, A, B);
    else if (C === A) lone(b, c, a, B, C);
    else {
      const ab = cut(a, b), bc = cut(b, c), ca = cut(c, a), g = { p: mul(add(add(V[a].p, V[b].p), V[c].p), 1 / 3), n: unit(add(add(V[a].n, V[b].n), V[c].n)), uv: V[a].uv };
      out.push([a, ab, ca, A], [b, bc, ab, B], [c, ca, bc, C], [ab, bc, ca, classify(g)]);
    }
  }
  return out;
}

/** The triangles of a grid of points (rows of equal length), wound to face away from the grid's centroid, or along `toward`. */
function gridTris(rows, wrap, toward = null) {
  const R = rows.length, C = rows[0].length, tris = [], cen = [0, 0, 0];
  rows.forEach((r) => r.forEach((p) => { for (let k = 0; k < 3; k++) cen[k] += p[k] / (R * C); }));
  for (let i = 0; i + 1 < R; i++) for (let j = 0; j < (wrap ? C : C - 1); j++) {
    const a = rows[i][j], b = rows[i][(j + 1) % C], c = rows[i + 1][j], d = rows[i + 1][(j + 1) % C];
    tris.push([a, c, b], [b, c, d]);
  }
  return faceOut(tris, toward, cen);
}
/** Wind a set of triangles so that, summed, they face away from `cen` (or along `toward`). */
function faceOut(tris, toward, cen) {
  let score = 0;
  for (const [a, b, c] of tris) { const g = cross(sub(b, a), sub(c, a)); score += dot(g, toward ?? sub(mul(add(add(a, b), c), 1 / 3), cen)); }
  return score < 0 ? tris.map(([a, b, c, ...tag]) => [a, c, b, ...tag]) : tris;
}
/** A fan over a closed ring from `centre`, facing along `n`. */
function fanTris(ring, centre, n) {
  const tris = ring.map((p, k) => [centre, p, ring[(k + 1) % ring.length]]);
  return faceOut(tris, n, centre);
}
const ringCentre = (ring) => ring.reduce((s, p) => add(s, mul(p, 1 / ring.length)), [0, 0, 0]);

/** One output part being filled (page axes until `finish`). A vertex is emitted once per material it is used with. */
function partBuilder(name, group) {
  const pos = [], nrm = [], uv = [], ao = [], mat = [], idx = [];
  let hasUv = false;
  return {
    name, group,
    /** Add indexed triangles: V [{ p, n, uv?, ao? }], T [[a, b, c, material]]. */
    add(V, T, useUv = false) {
      const seen = new Map();
      const emit = (i, m) => {
        const k = i * 64 + m; let j = seen.get(k);
        if (j === undefined) {
          const v = V[i]; j = mat.length;
          pos.push(v.p[0], v.p[1], v.p[2]); nrm.push(v.n[0], v.n[1], v.n[2]); uv.push(useUv && v.uv ? v.uv[0] : 0, useUv && v.uv ? v.uv[1] : 0); ao.push(v.ao ?? 1); mat.push(m);
          if (useUv && v.uv) hasUv = true;
          seen.set(k, j);
        }
        return j;
      };
      for (const [a, b, c, m] of T) {
        // Wound to face the normals; slivers dropped.
        const g = cross(sub(V[b].p, V[a].p), sub(V[c].p, V[a].p));
        if (dot(g, g) < 1e-18) continue;
        const flip = dot(g, add(add(V[a].n, V[b].n), V[c].n)) < 0;
        idx.push(emit(a, m), emit(flip ? c : b, m), emit(flip ? b : c, m));
      }
    },
    /** Loose triangles of one material (or [p0, p1, p2, material] each), with creased normals. */
    soup(tris, material, crease = 40) { const { V, T } = creased(tris, crease); this.add(V, T.map((t) => [t[0], t[1], t[2], t[3] ?? material])); },
    get vertexCount() { return mat.length; },
    raw: { pos, nrm, ao },
    finish(extra = {}) {
      const n = mat.length, positions = new Float32Array(n * 3), normals = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const p = toB([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]), q = toB([nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]]);
        positions.set(p, i * 3); normals.set(q, i * 3);
      }
      const part = { name, group, positions, normals, ao: new Float32Array(ao), material: new Uint8Array(mat), indices: new Uint32Array(idx), ...extra };
      if (hasUv) part.uvs = new Float32Array(uv);
      return part;
    },
  };
}

/** A hinge from page axes: the line through `point` along `axis`. */
const hinge = (kind, point, axis) => ({ kind, point: toB(point), axis: toB(unit(axis)) });

/**
 * The 4 x 4 (column-major Float32Array(16), frame B) that deflects a part by `angle` radians about its hinge:
 * the right-handed rotation about hinge.axis through hinge.point.
 */
export function hingeMatrix(h, angle, out = new Float32Array(16)) {
  const [x, y, z] = h.axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c, p = h.point;
  const R = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  out[0] = R[0]; out[1] = R[1]; out[2] = R[2]; out[3] = 0; out[4] = R[3]; out[5] = R[4]; out[6] = R[5]; out[7] = 0; out[8] = R[6]; out[9] = R[7]; out[10] = R[8]; out[11] = 0;
  for (let i = 0; i < 3; i++) out[12 + i] = p[i] - (R[i] * p[0] + R[3 + i] * p[1] + R[6 + i] * p[2]);
  out[15] = 1;
  return out;
}

/**
 * The page's own airframe mesh, VERBATIM from layers/aircraft.js c172Mesh (which cannot be imported without the page's
 * WebGL renderer): 3,759 vertices of [x y z, nx ny nz, r g b, material, part] in the page's axes. Kept only because the
 * baked occlusion (aircraft/c172-ao-*.bin) is per vertex of exactly this mesh; loadC172Ao checks the copy against the
 * bake's SHA-256 of the positions, so a change to the page's mesh shows as a warning, not as wrong shading.
 */
function legacyC172Mesh() {
  const v = [], idx = [];
  const vert = (p, n, c, mat, part) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], mat, part); return v.length / 11 - 1; };
  const WHITE = [0.78, 0.78, 0.76], DARK = [0.03, 0.03, 0.03], METAL = [0.55, 0.56, 0.57], PANEL = [0.13, 0.13, 0.13];
  const unit = (a) => { const k = Math.hypot(...a) || 1; return a.map((x) => x / k); };
  // A grid surface: rows of points (each a list), normals by central differences, quads between.
  const surface = (rows, colour, mat, part, wrap, toward = null) => {
    // Normals and winding face outwards: away from the surface's centroid for a closed loop (wrap), or towards the
    // direction `toward` for an open sheet.
    const R = rows.length, C = rows[0].length, first = v.length / 11;
    const cen = [0, 0, 0];
    rows.forEach((r) => r.forEach((p) => { for (let k = 0; k < 3; k++) cen[k] += p[k] / (R * C); }));
    const ns = [];
    let score = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const im = Math.max(0, i - 1), ip = Math.min(R - 1, i + 1);
      const jm = wrap ? (j - 1 + C) % C : Math.max(0, j - 1), jp = wrap ? (j + 1) % C : Math.min(C - 1, j + 1);
      const a = rows[ip][j].map((x, k) => x - rows[im][j][k]), b = rows[i][jp].map((x, k) => x - rows[i][jm][k]);
      const n = unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
      ns.push(n);
      const out = toward ?? rows[i][j].map((x, k) => x - cen[k]);
      score += n[0] * out[0] + n[1] * out[1] + n[2] * out[2];
    }
    const flip = score < 0;
    let q = 0;
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) vert(rows[i][j], flip ? ns[q].map((x) => -x) : ns[q], colour, mat, part), q++;
    for (let i = 0; i + 1 < R; i++) for (let j = 0; j < (wrap ? C : C - 1); j++) {
      const a = first + i * C + j, b = first + i * C + (j + 1) % C, c = a + C, d = b + C;
      if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  };
  // Fuselage: superellipse sections between the stations, resampled every 10 cm (25 around).
  const S = 28, section = (x, top, bot, hw, e) => {
    const zc = (top + bot) / 2, h = (bot - top) / 2, out = [];
    for (let k = 0; k < S; k++) {
      const a = 2 * Math.PI * k / S, c = Math.cos(a), s = Math.sin(a);
      out.push([x, hw * Math.sign(c) * Math.abs(c) ** (2 / e), zc + h * Math.sign(s) * Math.abs(s) ** (2 / e)]);
    }
    return out;
  };
  const rows = [];
  for (let k = 0; k + 1 < STATIONS.length; k++) {
    const a = SECTIONS[k], b = SECTIONS[k + 1], n = Math.max(1, Math.round((b[0] - a[0]) * IN / 0.1));
    for (let i = 0; i < n; i++) {
      const [station, top, bottom, half, e] = sectionAt(a[0] + (b[0] - a[0]) * i / n);
      rows.push(section(fs(station), wl(top), wl(bottom), half * IN, e));
    }
  }
  rows.push(section(...STATIONS.at(-1)));
  surface(rows, WHITE, 0, PART.body, true);
  // Close the tail end and the nose bowl (behind the spinner) with fans.
  const fan = (ring, centre, n, colour, mat) => { const c = vert(centre, n, colour, mat, 0); const f0 = v.length / 11; ring.forEach((p) => vert(p, n, colour, mat, 0)); for (let k = 0; k < ring.length; k++) idx.push(c, f0 + k, f0 + (k + 1) % ring.length); };
  fan(rows[0], [STATIONS[0][0], 0, THRUST_Z], [1, 0, 0], [0.12, 0.12, 0.12], 1);
  // Spinner: a cone from the nose bowl to its point.
  const spin = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6, r = 0.18 * Math.sqrt(1 - t * t) + 0.004, x = PROP_X - 0.03 + t * (fs(SPINNER_TIP_FS) - PROP_X + 0.03);
    spin.push(Array.from({ length: 16 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 16), THRUST_Z + r * Math.sin(2 * Math.PI * k / 16)]));
  }
  surface(spin, WHITE, 0, PART.body, true);
  // Wings: NACA 2412, straight leading edge, taper outboard of 2.55 m, dihedral; the trailing 25 % is aileron outboard.
  const foil = (t) => naca(t, 0.02, 0.4, 0.12);
  const ts = [1, 0.9, 0.78, 0.75, 0.74, 0.6, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const wingRow = (y, from, to) => {
    const chord = Math.abs(y) <= WING.taperFrom ? WING.chord : WING.chord + (WING.tipChord - WING.chord) * (Math.abs(y) - WING.taperFrom) / (WING.tip - WING.taperFrom);
    const z0 = WING.z - Math.abs(y) * Math.tan(WING.dihedral), out = [];
    // Upper surface trailing edge to leading edge, then lower surface back: one loop.
    const t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([WING.le - t * chord, y, z0 - foil(t)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([WING.le - t * chord, y, z0 - foil(t)[1] * chord]);
    return out;
  };
  for (const side of [-1, 1]) {
    surface([WING.root, 1.5, 2.55, 2.9].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    surface([2.9, 4.0, 5.1].map((y) => wingRow(y * side, 0, 0.74)), WHITE, 0, PART.body, true);
    surface([5.1, 5.4].map((y) => wingRow(y * side, 0, 1)), WHITE, 0, PART.body, true);
    const ail = [2.9, 4.0, 5.1].map((y) => y * side);
    surface(ail.map((y) => wingRow(y, 0.75, 1)), WHITE, 0, side < 0 ? PART.leftAileron : PART.rightAileron, true);
    // Wing tip cap.
    const tipRow = wingRow(5.4 * side, 0, 1), c = tipRow.reduce((a, p) => a.map((x, k) => x + p[k] / tipRow.length), [0, 0, 0]);
    fan(tipRow, [c[0], 5.46 * side, c[2]], [0, side, 0], WHITE, 0);
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head;
    const a = stationAt(foot[0], foot[1] * side, foot[2]), b = stationAt(head[0], head[1] * side, head[2]);
    tube(a, b, 0.045, 0.02, METAL, 2);
    // Main gear: a spring-steel leg out and down to the wheel; the wheel and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    tube([GEAR.main[0], 0.45 * side, wl(-19)], [wheel[0], wheel[1] - 0.08 * side, wheel[2]], 0.045, 0.02, METAL, 2);
    wheelAt(wheel, GEAR.mainR, 0.13, DARK);
    fairing(wheel, GEAR.mainR, 0.13, side);
  }
  // Nose gear: strut and wheel.
  const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
  tube([GEAR.nose[0] + 0.05, 0, wl(-17)], [nw[0], 0, nw[2]], 0.035, 0.035, METAL, 2);
  wheelAt(nw, GEAR.noseR, 0.11, DARK);
  fairing(nw, GEAR.noseR, 0.11, 0);
  // Horizontal tail (NACA 0012): root chord 1.2 m, tip 0.9 m, span 3.45 m; the aft 42 % is elevator.
  const tailRow = (y, from, to, xle, chord, z) => {
    const out = [], t2 = ts.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[0] * chord]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, y, z - naca(t, 0, 0.4, 0.10)[1] * chord]);
    return out;
  };
  const tsT = [1, 0.9, 0.75, 0.6, 0.59, 0.58, 0.45, 0.3, 0.18, 0.09, 0.04, 0.012, 0];
  const htLe = (y) => -4.40 - Math.abs(y) * 0.12, htCh = (y) => 1.2 - Math.abs(y) / 1.725 * 0.3;
  for (const side of [-1, 1]) {
    const ys = [0.08, 0.9, 1.725].map((y) => y * side);
    const rowsH = ys.map((y) => tailRowS(y, 0, 0.58)), rowsE = ys.map((y) => tailRowS(y, 0.59, 1));
    surface(rowsH, WHITE, 0, PART.body, true);
    surface(rowsE, WHITE, 0, PART.elevator, true);
    fan(tailRowS(1.725 * side, 0, 1), [htLe(1.725) - 0.45, 1.73 * side, TAIL_Z], [0, side, 0], WHITE, 0);
  }
  function tailRowS(y, from, to) { return tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9).length ? tailRow(y, from, to, htLe(y), htCh(y), TAIL_Z) : []; }
  // Fin and rudder: swept, from the tailcone's top to its tip (2.64 m above the wheels); the aft 38 % is rudder.
  const finRow = (h, from, to) => {
    const z = FIN_Z + h * (FIN_TIP_Z - FIN_Z), xle = -3.95 - h * 1.15, chord = 1.55 - h * 0.75, out = [];
    const t2 = tsT.filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
    for (const t of t2) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[0] * chord, z]);
    for (const t of [...t2].reverse().slice(1, -1)) out.push([xle - t * chord, naca(t, 0, 0.4, 0.10)[1] * chord, z]);
    return out;
  };
  surface([0, 0.5, 1].map((h) => finRow(h, 0, 0.58)), WHITE, 0, PART.body, true);
  surface([0, 0.5, 1].map((h) => finRow(h, 0.59, 1)), WHITE, 0, PART.rudder, true);
  // Dorsal fin: a low wedge ahead of the fin, along the tailcone's top.
  for (const side of [-1, 1]) surface([[[-2.6, 0, FIN_Z - 0.09], [-3.95, 0.035 * side, FIN_Z]], [[-2.6, 0, FIN_Z - 0.09], [-3.97, 0, FIN_Z - 0.30]]], WHITE, 0, 0, false, [0, side, 0]);
  return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };

  function tube(a, b, r0, r1, colour, mat) {
    const d = unit(b.map((x, k) => x - a[k])), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]);
    const q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]];
    const ring = (c) => Array.from({ length: 8 }, (_, k) => { const t = 2 * Math.PI * k / 8; return c.map((x, i) => x + p[i] * Math.cos(t) * r0 + q[i] * Math.sin(t) * r1); });
    surface([ring(a), ring(b)], colour, mat, 0, true);
  }
  function wheelAt(c, r, w, colour) {
    const rowsW = [];
    for (const y of [-w / 2, -w / 2 + 0.02, w / 2 - 0.02, w / 2]) {
      const rr = Math.abs(y) > w / 2 - 0.01 ? r * 0.72 : r;
      rowsW.push(Array.from({ length: 16 }, (_, k) => { const t = 2 * Math.PI * k / 16; return [c[0] + rr * Math.cos(t), c[1] + y, c[2] + rr * Math.sin(t)]; }));
    }
    surface(rowsW, colour, 1, 0, true);
  }
  function fairing(c, r, w, side) {
    // A wheel fairing ("speed fairing"): an elongated shell over the upper wheel.
    const L = r * 3.4, rowsF = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, x = c[0] + L * (0.42 - t), s = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.6;
      const hw = (w / 2 + 0.05) * Math.max(0.05, s), hz = (r + 0.06) * Math.max(0.05, s);
      rowsF.push(Array.from({ length: 12 }, (_, k) => { const a = Math.PI + Math.PI * k / 11; return [x, c[1] + hw * Math.cos(a), c[2] + 0.05 + hz * Math.sin(a)]; }));
    }
    surface(rowsF, [0.78, 0.78, 0.76], 0, 0, false, [0, 0, -1]);
  }
}

/**
 * The baked per-vertex occlusion of the page's own airframe mesh (bake/aircraft.py c172_occlusion; aircraft/aircraft.json
 * c172_ao), for buildC172({ ao }). It was baked for the page's 3,759-vertex mesh, so it is checked against a copy of
 * that mesh's positions (SHA-256) and carried over to this module's finer mesh by buildC172. Returns a Uint8Array, or
 * null (with a warning) when the file is not the one the manifest names or was baked from another mesh.
 * `base`: the directory of aircraft.json (default: web/aircraft/ beside this module).
 */
export async function loadC172Ao(base = new URL("../../../aircraft/", import.meta.url).href, fetchBytes = async (u) => (await fetch(u)).arrayBuffer(), fetchJson = async (u) => (await fetch(u)).json()) {
  const manifest = await fetchJson(base + "aircraft.json"), e = manifest.c172_ao;
  if (!e) return null;
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await fetchJson(base + e.file + ".b64.json")).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await fetchBytes(base + e.file);
  const bytes = new Uint8Array(buffer.buffer ?? buffer, buffer.byteOffset ?? 0, buffer.byteLength);
  const legacy = legacyC172Mesh(), n = legacy.vertices.length / 11, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = legacy.vertices[i * 11 + k];
  if (e.vertices !== n || bytes.length !== n) { console.warn("172 occlusion was baked from another mesh: not used"); return null; }
  if (globalThis.crypto?.subtle) {
    const hex = async (b) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
    if ((await hex(pos.buffer)) !== e.positions_sha256) { console.warn("172 occlusion was baked from another mesh: not used"); return null; }
    if ((await hex(bytes.slice().buffer)) !== e.sha256) throw new Error(e.file + " does not match its hash");
  }
  return bytes.slice();
}

/** Occlusion at the points of `raw` ({ pos, nrm } flat, page axes) from the page's mesh and its baked bytes: the four
 *  nearest baked vertices, weighted by nearness and by how alike their normals are. */
function transferAo(raw, legacy, bytes) {
  const n = legacy.vertices.length / 11, L = legacy.vertices, cell = 0.25, grid = new Map();
  const key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
  for (let v = 0; v < n; v++) {
    const k = key(Math.floor(L[v * 11] / cell), Math.floor(L[v * 11 + 1] / cell), Math.floor(L[v * 11 + 2] / cell));
    let list = grid.get(k); if (!list) grid.set(k, list = []);
    list.push(v);
  }
  const m = raw.pos.length / 3, out = new Array(m);
  for (let q = 0; q < m; q++) {
    const x = raw.pos[q * 3], y = raw.pos[q * 3 + 1], z = raw.pos[q * 3 + 2], ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    const best = [];   // [d2, vertex], the four nearest
    for (let ring = 1; ring <= 3 && best.length < 4; ring++) {
      best.length = 0;
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) for (let k = ck - ring; k <= ck + ring; k++) {
        const list = grid.get(key(i, j, k)); if (!list) continue;
        for (const v of list) {
          const dx = L[v * 11] - x, dy = L[v * 11 + 1] - y, dz = L[v * 11 + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
          if (best.length < 4) { best.push([d2, v]); best.sort((a, b) => a[0] - b[0]); }
          else if (d2 < best[3][0]) { best[3] = [d2, v]; best.sort((a, b) => a[0] - b[0]); }
        }
      }
    }
    let sum = 0, wsum = 0;
    for (const [d2, v] of best) {
      const align = raw.nrm[q * 3] * L[v * 11 + 3] + raw.nrm[q * 3 + 1] * L[v * 11 + 4] + raw.nrm[q * 3 + 2] * L[v * 11 + 5];
      const w = Math.max(0.05, align) / (d2 + 1e-4);
      sum += w * bytes[v] / 255; wsum += w;
    }
    out[q] = wsum > 0 ? sum / wsum : 1;
  }
  return out;
}

/** Lights the page has, in B. The page has NO strobes and NO beacon; there is no taxi light. */
function lights() {
  const tip = [WING.le - 0.12, -5.44, wingZ(5.44)], tail = [STATIONS.at(-1)[0], 0, (STATIONS.at(-1)[1] + STATIONS.at(-1)[2]) / 2];
  return {
    // PAR-36 landing lamp in the left wing's leading edge, aimed 4 degrees below the body axis; 100,000 cd, 14 degree beam (CHOSEN by the page).
    landing: { position: toB([WING.le, -2.3, wingZ(2.3)]), direction: toB([Math.cos(4 * D), 0, Math.sin(4 * D)]), candela: 100000, beamDeg: 14, lensRadius: 0.09 },
    navLeft: { position: toB(tip), color: [1, 0.05, 0.02], lensRadius: 0.09, luminance: 300 },
    navRight: { position: toB([tip[0], -tip[1], tip[2]]), color: [0.05, 1, 0.35], lensRadius: 0.09, luminance: 300 },
    navTail: { position: toB(tail), color: [1, 1, 1], lensRadius: 0.07, luminance: 300 },
    strobes: null, beacon: null,
    // The cabin's lamps: four panel floods under the glareshield's lip (0.12 cd each) and the dome lamp (8 cd). ESTIMATES of the page.
    panelFlood: LAMPS.flood.map((p) => ({ position: toB(p), candela: LAMPS.floodCd })),
    dome: { position: toB(LAMPS.dome), candela: LAMPS.domeCd },
  };
}

/**
 * The Cessna 172: exterior and cabin as parts for a deferred PBR renderer. Synchronous and pure (about 0.6 s).
 *   opts.ao: the baked occlusion's bytes (loadC172Ao), carried to the exterior's vertices; without it exterior ao is 1.
 *   opts.cabin: "high" (default), "medium" or "low": aircraft/c172-cabin.js's tier.  opts.antiGlare: false to leave the
 *   cowl's deck white, as the page's scheme has it.
 * Returns { parts, materials, propDisc, eye, coreEye, bounds, lights, instruments, atlas, triangles, vertices, frame,
 *   cabinFit: { moved, of, most } (how many cabin vertices were drawn inside the skin, and by how much at most, m) }.
 *
 * A part: { name, group: "exterior" | "interior", positions Float32Array xyz (B, metres), normals Float32Array,
 *   uvs? Float32Array (only "instrumentFaces": panelAtlas coordinates, v down), ao Float32Array 0..1,
 *   material Uint8Array (index into materials, per vertex), indices Uint32Array, hinge? { point, axis, kind },
 *   transparent? true, cabinPart? (name of its transform in cabinPose) }.
 *
 * Glass is three parts, all `transparent`, to draw after the opaque ones with back faces culled:
 *   "glass"            the exterior glazing: the fuselage skin's windscreen, door, rear side and rear windows, facing OUT;
 *   "glassCabin"       the cabin's own windscreen and windows a little inside the skin, facing IN;
 *   "glassInstruments" the instruments' cover glasses.
 * The cabin's surfaces face inwards and the skin's outwards, so with back-face culling the eye in the seat sees the
 * cabin, through "glassCabin", and the cowl, wings and struts beyond; and a camera outside sees the skin, and through
 * "glass" the far side of the cabin. Without culling the two shells hide each other.
 *
 * Normals. Fuselage: analytic, from central differences of the lofted sections (smooth everywhere). Every other
 * exterior surface: angle-weighted face normals averaged across faces within 40 degrees of each other, so airfoils,
 * tubes and tyres are smooth and trailing edges, cut faces, caps and rims are hard edges (split vertices). Cabin:
 * aircraft/c172-cabin.js's own (analytic for its lathes, tubes and rounded boxes; flat for its polygons).
 */
export function buildC172(opts = {}) {
  const antiGlare = opts.antiGlare !== false;
  const parts = new Map();
  const part = (name, group = "exterior") => { let p = parts.get(name); if (!p) parts.set(name, p = partBuilder(name, group)); return p; };
  const extras = {};
  const painted = (V, T) => splitByClass(V, T, (v) => paintRegion(v.p, v.n, antiGlare), 2);
  /** Put painted geometry in `name`, its glass in "glass". */
  const paint = (name, V, T) => {
    const cut = painted(V, T);
    part(name).add(V, cut.filter((t) => t[3] !== 1).map((t) => [t[0], t[1], t[2], REGION_MAT[t[3]]]));
    part("glass").add(V, cut.filter((t) => t[3] === 1).map((t) => [t[0], t[1], t[2], M.glass]));
  };

  // ---- Fuselage: the page's superellipse sections, lofted every 5 cm with 96 points round (evenly in angle about
  // the section's centre, so the flat sides are as finely divided as the corners). Analytic normals.
  {
    const S = 96, rows = [];
    const section = (x, top, bot, hw, e) => {
      const zc = (top + bot) / 2, h = (bot - top) / 2, out = [];
      for (let k = 0; k < S; k++) {
        const a = 2 * Math.PI * k / S, c = Math.cos(a), s = Math.sin(a), rho = (Math.abs(c) ** e + Math.abs(s) ** e) ** (-1 / e);
        out.push([x, hw * rho * c, zc + h * rho * s]);
      }
      return out;
    };
    for (let k = 0; k + 1 < SECTIONS.length; k++) {
      const a = SECTIONS[k], b = SECTIONS[k + 1], n = Math.max(1, Math.round((b[0] - a[0]) * IN / 0.05));
      for (let i = 0; i < n; i++) { const [station, top, bottom, half, e] = sectionAt(a[0] + (b[0] - a[0]) * i / n); rows.push(section(fs(station), wl(top), wl(bottom), half * IN, e)); }
    }
    rows.push(section(...STATIONS.at(-1)));
    const R = rows.length, V = [], T = [];
    for (let i = 0; i < R; i++) for (let j = 0; j < S; j++) {
      const im = Math.max(0, i - 1), ip = Math.min(R - 1, i + 1), a = sub(rows[ip][j], rows[im][j]), b = sub(rows[i][(j + 1) % S], rows[i][(j + S - 1) % S]);
      let n = unit(cross(a, b));
      // Outwards: away from the section's own centre.
      if (dot(n, sub(rows[i][j], [rows[i][j][0], 0, (rows[i][0][2] + rows[i][S / 2][2]) / 2])) < 0) n = mul(n, -1);
      V.push({ p: rows[i][j], n });
    }
    for (let i = 0; i + 1 < R; i++) for (let j = 0; j < S; j++) { const a = i * S + j, b = i * S + (j + 1) % S; T.push([a, a + S, b], [b, a + S, b + S]); }
    paint("fuselage", V, T);
    // The nose bowl's face behind the spinner (the page closes it with a dark fan: no inlets are modelled) and the tail's end.
    part("fuselage").soup(fanTris(rows[0], [STATIONS[0][0], 0, THRUST_Z], [1, 0, 0]), M.darkTrim);
    part("fuselage").soup(fanTris(rows[R - 1], ringCentre(rows[R - 1]), [-1, 0, 0]), M.paintWhite);
  }

  // ---- Wings: NACA 2412, straight leading edge, taper outboard of 2.55 m, dihedral. Each is cut into the fixed wing,
  // a flap (inboard, the aft 30 %) and an aileron (outboard, the aft 25 %), every piece closed at its ends.
  const cosTs = Array.from({ length: 33 }, (_, k) => (1 - Math.cos(Math.PI * k / 32)) / 2);
  const span = (from, to) => [from, ...cosTs.filter((t) => t > from + 1e-6 && t < to - 1e-6), to];
  /** A closed section loop at span y between chord fractions from..to: upper surface from the back forwards, lower back again. */
  const loopOf = (pt) => (y, from, to) => {
    const ts = span(from, to), up = [...ts].reverse().map((t) => pt(y, t, 0)), lo = ts.map((t) => pt(y, t, 1));
    return from === 0 ? [...up, ...lo.slice(1)] : [...up, ...lo];
  };
  /** A lofted piece between two or more section loops, capped at both ends. */
  const piece = (loops, dirA, dirB) => [...gridTris(loops, true), ...fanTris(loops[0], ringCentre(loops[0]), dirA), ...fanTris(loops.at(-1), ringCentre(loops.at(-1)), dirB)];
  const wingLoop = loopOf((y, t, lower) => { const c = wingChord(y); return [WING.le - t * c, y, wingZ(y) - naca(t, 0.02, 0.4, 0.12)[lower] * c]; });
  for (const side of [-1, 1]) {
    const sfx = side < 0 ? "L" : "R", wing = part("wing" + sfx), inb = [0, -side, 0], outb = [0, side, 0];
    wing.soup(piece([WING.root, WING.taperFrom, CUT.flapTo].map((y) => wingLoop(y * side, 0, CUT.flapT - CUT.gap)), inb, outb), M.paintWhite);
    wing.soup(piece([CUT.flapTo, CUT.aileronTo].map((y) => wingLoop(y * side, 0, CUT.aileronT - CUT.gap)), inb, outb), M.paintWhite);
    const tipLoop = wingLoop(CUT.tipFrom * side, 0, 1), tc = ringCentre(tipLoop);
    wing.soup([...gridTris([wingLoop(CUT.aileronTo * side, 0, 1), tipLoop], true), ...fanTris(wingLoop(CUT.aileronTo * side, 0, 1), ringCentre(wingLoop(CUT.aileronTo * side, 0, 1)), inb),
      ...fanTris(tipLoop, [tc[0], WING.tip * side, tc[2]], outb)], M.paintWhite);
    part("flap" + sfx).soup(piece([WING.root + 0.01, WING.taperFrom, CUT.flapTo - 0.01].map((y) => wingLoop(y * side, CUT.flapT, 1)), inb, outb), M.paintWhite);
    part("aileron" + sfx).soup(piece([CUT.flapTo + 0.01, CUT.aileronTo - 0.01].map((y) => wingLoop(y * side, CUT.aileronT, 1)), inb, outb), M.paintWhite);
    // Hinges. Aileron: the page's line, along the 75 % chord. Flap: the 172's flap runs aft on tracks as it lowers; here it
    // turns about a line 0.10 m under the chord at 70 %, which carries its nose aft and down (APPROXIMATE).
    const line = (t, y0, y1, drop) => {
      const a = [WING.le - t * wingChord(y0), y0 * side, wingZ(y0) + drop], b = [WING.le - t * wingChord(y1), y1 * side, wingZ(y1) + drop];
      return [a, mul(sub(b, a), side)];
    };
    extras["aileron" + sfx] = { hinge: hinge("aileron" + sfx, ...line(CUT.aileronT, CUT.flapTo, CUT.aileronTo, 0)) };
    extras["flap" + sfx] = { hinge: hinge("flap" + sfx, ...line(CUT.flapT, WING.root, CUT.flapTo, 0.10)) };
    // Struts: streamlined tubes from the fuselage's lower side to the wing.
    const foot = WING_STATION.strut.foot, head = WING_STATION.strut.head;
    part("struts").soup(tube(stationAt(foot[0], foot[1] * side, foot[2]), stationAt(head[0], head[1] * side, head[2]), 0.045, 0.02, 16), M.aluminiumBare);
    // Main gear: a leg out and down to the wheel, the wheel, and its fairing.
    const wheel = [GEAR.main[0], GEAR.main[1] * side, GEAR.main[2] - GEAR.mainR];
    part("gear").soup(tube([GEAR.main[0], 0.45 * side, wl(-19)], [wheel[0], wheel[1] - 0.08 * side, wheel[2]], 0.045, 0.02, 12), M.aluminiumBare);
    wheelInto(part("wheel" + sfx), wheel, GEAR.mainR, 0.13);
    extras["wheel" + sfx] = { hinge: hinge("wheel" + sfx, wheel, [0, -1, 0]) };
    fairingInto(part("gear"), wheel, GEAR.mainR, 0.13);
  }
  // Nose gear: strut, wheel, fairing.
  {
    const nw = [GEAR.nose[0], 0, GEAR.nose[2] - GEAR.noseR];
    part("gear").soup(tube([GEAR.nose[0] + 0.05, 0, wl(-17)], [nw[0], 0, nw[2]], 0.035, 0.035, 12), M.aluminiumBare);
    wheelInto(part("noseWheel"), nw, GEAR.noseR, 0.11);
    extras.noseWheel = { hinge: hinge("noseWheel", nw, [0, -1, 0]) };
    fairingInto(part("gear"), nw, GEAR.noseR, 0.11);
  }

  // ---- Tail: NACA 0010 surfaces. Horizontal: root chord 1.2 m, tip 0.9 m, span 3.45 m, the aft 41 % elevator.
  const tailLoop = loopOf((y, t, lower) => { const c = htCh(y); return [htLe(y) - t * c, y, TAIL_Z - naca(t, 0, 0.4, 0.10)[lower] * c]; });
  for (const side of [-1, 1]) {
    const inb = [0, -side, 0], outb = [0, side, 0], ys = [0.08 * side, 1.725 * side];
    part("tail").soup(piece(ys.map((y) => tailLoop(y, 0, CUT.tailFixedT)), inb, outb), M.paintWhite);
    part("elevator").soup(piece(ys.map((y) => tailLoop(y, CUT.elevatorT, 1)), inb, outb), M.paintWhite);
  }
  // The elevator's hinge: the page turns it about a point 0.16 m above its chord plane (a number left from an older
  // tail); here the line is on the chord plane at the cut, which sweeps 3 cm over the half span: its mean, straight across.
  extras.elevator = { hinge: hinge("elevator", [(htLe(0) - 0.585 * htCh(0) + htLe(1.725) - 0.585 * htCh(1.725)) / 2, 0, TAIL_Z], [0, 1, 0]) };
  // Fin and rudder: swept, from the tailcone's top to the tip; the aft 41 % is rudder. Painted (the fin's stripes).
  const finLoop = loopOf((h, t, lower) => { const f = finAt(h); return [f.xle - t * f.chord, naca(t, 0, 0.4, 0.10)[lower] * f.chord, f.z]; });
  // (Thirteen sections up the fin, though it is a ruled surface: the stripes are cut where the mesh's edges find them.)
  const finHs = Array.from({ length: 13 }, (_, k) => k / 12);
  { const { V, T } = creased(piece(finHs.map((h) => finLoop(h, 0, CUT.tailFixedT)), [0, 0, 1], [0, 0, -1])); paint("tail", V, T); }
  { const { V, T } = creased(piece(finHs.map((h) => finLoop(h, CUT.rudderT, 1)), [0, 0, 1], [0, 0, -1])); paint("rudder", V, T); }
  {
    const p = (h) => { const f = finAt(h); return [f.xle - 0.585 * f.chord, 0, f.z]; };
    extras.rudder = { hinge: hinge("rudder", p(0), sub(p(1), p(0))) };
  }
  // Dorsal fin: a low wedge ahead of the fin, along the tailcone's top.
  for (const side of [-1, 1]) part("tail").soup(faceOut([[[-2.6, 0, FIN_Z - 0.09], [-3.95, 0.035 * side, FIN_Z], [-3.97, 0, FIN_Z - 0.30]]], [0, side, 0]), M.paintWhite);

  // ---- Spinner and propeller. The page draws the propeller as a flat disc with two analytic blades (PROP_FS); here are
  // two real blades with the same plan (chord 0.10 + 0.08 sin(pi r/R) m), twisted to a 57 in pitch (the 172P's McCauley
  // 1C160/DTM7557), on the page's spinner. ILLUSTRATIVE sections; the back of a blade is matt black, the tips banded.
  const hub = [PROP_X, 0, THRUST_Z];
  {
    const rows = [];
    for (let i = 0; i <= 14; i++) {
      const t = Math.sin(Math.PI / 2 * i / 14), r = CUT.spinnerR * Math.sqrt(Math.max(0, 1 - t * t)) + 0.004 * (1 - t), x = PROP_X - 0.03 + t * (fs(SPINNER_TIP_FS) - PROP_X + 0.03);
      rows.push(Array.from({ length: 32 }, (_, k) => [x, r * Math.cos(2 * Math.PI * k / 32), THRUST_Z + r * Math.sin(2 * Math.PI * k / 32)]));
    }
    part("spinner").soup(gridTris(rows, true), M.aluminiumPolished, 60);
    extras.spinner = { hinge: hinge("prop", hub, [1, 0, 0]) };
  }
  {
    const pitch = 57 * IN, radii = [0.13, 0.19, 0.26, 0.34, 0.42, 0.50, 0.58, 0.66, 0.74, 0.82, 0.90, 0.95, 0.975, 0.99, 1.0].map((f) => f * PROP_R);
    const bts = span(0, 1).filter((_, k) => k % 2 === 0 || k < 6);
    for (const phi of [0, Math.PI]) {
      const tris = [];
      const er = [0, Math.cos(phi), Math.sin(phi)], et = [0, -Math.sin(phi), Math.cos(phi)];
      const loops = radii.map((r) => {
        const f = r / PROP_R, chord = (0.10 + 0.08 * Math.sin(Math.PI * Math.min(1, f * 1.05))) * (f > 0.9 ? Math.sqrt(Math.max(0.04, 1 - ((f - 0.9) / 0.1) ** 2 * 0.75)) : 1);
        const beta = Math.atan(pitch / (2 * Math.PI * r)), thick = 0.22 - 0.16 * Math.min(1, (f - 0.13) / 0.6);
        const cd = add(mul(et, Math.cos(beta)), mul([1, 0, 0], Math.sin(beta))), nd = sub(mul([1, 0, 0], Math.cos(beta)), mul(et, Math.sin(beta)));
        const pt = (t, lower) => add(add(hub, mul(er, r)), add(mul(cd, (0.4 - t) * chord), mul(nd, naca(t, 0.03, 0.4, thick)[lower] * chord)));
        return [...[...bts].reverse().map((t) => [pt(t, 0), 0]), ...bts.slice(1).map((t) => [pt(t, 1), 1])];
      });
      const C = loops[0].length;
      for (let i = 0; i + 1 < loops.length; i++) for (let j = 0; j < C; j++) {
        const a = loops[i][j], b = loops[i][(j + 1) % C], c = loops[i + 1][j], d = loops[i + 1][(j + 1) % C], f = (radii[i] + radii[i + 1]) / 2 / PROP_R;
        // The quad's face: front (the cambered surface, facing forward) or back (and the trailing edge's closure).
        const back = a[1] === 1 || b[1] === 1;
        const m = f > 0.95 ? M.propTipRed : f > 0.9 ? M.propTipWhite : back ? M.matteBlack : M.aluminiumBare;
        tris.push([a[0], c[0], b[0], m], [b[0], c[0], d[0], m]);
      }
      const tip = loops.at(-1).map((q) => q[0]), all = loops.flat().map((q) => q[0]);
      part("prop").soup([...faceOut(tris, null, ringCentre(all)), ...fanTris(tip, ringCentre(tip), er).map((t) => [...t, M.propTipRed])], M.aluminiumBare, 50);
    }
    extras.prop = { hinge: hinge("prop", hub, [1, 0, 0]) };
  }

  // ---- Occlusion for the exterior, from the page's bake.
  if (opts.ao) {
    const legacy = legacyC172Mesh();
    if (opts.ao.length !== legacy.vertices.length / 11) console.warn("172 occlusion does not fit the page's mesh: not used");
    else for (const [name, p] of parts) { if (name === "prop") continue; const ao = transferAo(p.raw, legacy, opts.ao); for (let i = 0; i < ao.length; i++) p.raw.ao[i] = ao[i]; }
  }

  // ---- The cabin (aircraft/c172-cabin.js buildCabin), sorted into parts; the panel's sheet cut at the instruments.
  const atlas = atlasLayout(opts.atlasCell ?? 256);
  let cabinFit = null;
  {
    const { v, idx } = buildCabin(opts.cabin ?? "high"), n = v.length / 12, V = new Array(n);
    // The page draws the cabin only from the seat, and some of it stands outside the skin (the baggage wall's and the
    // firewall's corners, the walls aft of the rear door post, by up to a few centimetres). Seen from outside that shows,
    // so every cabin point is kept within 0.97 of the skin's section at its station (drawn in towards the section's centre).
    let moved = 0, most = 0;
    const within = (p) => {
      const station = (fs(0) - p[0]) / IN;
      if (station < SECTIONS[0][0] || station > SECTIONS.at(-1)[0]) return p;
      const [, top, bot, hw, e] = sectionAt(station), zc = (wl(top) + wl(bot)) / 2, h = (wl(bot) - wl(top)) / 2;
      const rho = (Math.abs(p[1] / (hw * IN)) ** e + Math.abs((p[2] - zc) / h) ** e) ** (1 / e);
      if (rho <= 0.97) return p;
      const s = 0.97 / rho, q = [p[0], p[1] * s, zc + (p[2] - zc) * s];
      moved++; most = Math.max(most, Math.hypot(q[1] - p[1], q[2] - p[2]));
      return q;
    };
    for (let i = 0; i < n; i++) V[i] = { p: within([v[i * 12], v[i * 12 + 1], v[i * 12 + 2]]), n: [v[i * 12 + 3], v[i * 12 + 4], v[i * 12 + 5]], uv: [v[i * 12 + 6], v[i * 12 + 7]], ao: v[i * 12 + 11] };
    cabinFit = { moved, of: n, most };
    const partName = Object.fromEntries(Object.entries(CABPART).filter(([k]) => k !== "count").map(([k, i]) => [i, k]));
    const panel0 = onPanel(0, 6), onSheet = (i) => Math.abs(dot(sub([v[i * 12], v[i * 12 + 1], v[i * 12 + 2]], panel0), PANEL_N)) < 1e-5 && dot(V[i].n, PANEL_N) > 0.9999;
    const sheet = [], faceUv = new Set(), lists = new Map();
    const into = (name, tri) => { let l = lists.get(name); if (!l) lists.set(name, l = []); l.push(tri); };
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2], m = v[a * 12 + 8], pid = v[a * 12 + 10];
      if (m === CAB.panel && onSheet(a) && onSheet(b) && onSheet(c)) { sheet.push([a, b, c]); continue; }
      if (m === CAB.face) {
        // The face's unit-disc coordinates (x right, y up) to its cell of the atlas (v down).
        const cell = atlas.cells[v[a * 12 + 9]];
        for (const i of [a, b, c]) if (!faceUv.has(i)) { faceUv.add(i); const q = V[i].uv; V[i] = { ...V[i], uv: [cell.cx + q[0] * cell.r, cell.cy - q[1] * cell.r] }; }
        into("instrumentFaces", [a, b, c, M.instrumentFace]);
      } else if (m === CAB.glass) into("glassInstruments", [a, b, c, M.instrumentGlass]);
      else if (m === CAB.window) into("glassCabin", [a, b, c, M.glass]);
      else {
        const name = pid === CABPART.fixed ? "cabin" : partName[pid];
        into(name, [a, b, c, CAB_MAT[m] ?? M.blackPlastic]);
        if (pid !== CABPART.fixed) extras[name] = { cabinPart: name };
      }
    }
    for (const [name, list] of lists) part(name, "interior").add(V, list, name === "instrumentFaces");
    // The sheet's uv is (BL, WL) in inches; the page's shader discards it inside HOLES. Here the holes are cut.
    const hole = (q) => { for (const [b, w, r] of HOLES) if (Math.hypot(q.uv[0] - b, q.uv[1] - w) < r) return 1; return 0; };
    const cut = splitByClass(V, sheet, hole, 1).filter((t) => t[3] === 0);
    const used = new Map(), SV = [];
    const T = cut.map((t) => [0, 1, 2].map((k) => { let j = used.get(t[k]); if (j === undefined) { j = SV.push({ p: V[t[k]].p, n: V[t[k]].n, ao: V[t[k]].ao }) - 1; used.set(t[k], j); } return j; }).concat(M.instrumentPanel));
    part("cabin", "interior").add(SV, T);
  }

  // ---- Finish: to frame B, typed arrays, bounds.
  const order = ["fuselage", "wingL", "wingR", "flapL", "flapR", "aileronL", "aileronR", "tail", "elevator", "rudder", "struts", "gear", "wheelL", "wheelR", "noseWheel", "spinner", "prop",
    "cabin", "instrumentFaces", ...Object.keys(CABPART).filter((k) => k !== "count" && k !== "fixed" && parts.has(k)), "glass", "glassCabin", "glassInstruments"];
  const out = [], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0, vertices = 0;
  for (const name of order) {
    const p = parts.get(name); if (!p || !p.vertexCount) continue;
    const done = p.finish({ ...(extras[name] ?? {}), ...(name.startsWith("glass") ? { transparent: true } : {}) });
    for (let i = 0; i < done.positions.length; i++) { const k = i % 3; if (done.positions[i] < min[k]) min[k] = done.positions[i]; if (done.positions[i] > max[k]) max[k] = done.positions[i]; }
    triangles += done.indices.length / 3; vertices += done.material.length;
    out.push(done);
  }
  const chordAt = (f) => 0.10 + 0.08 * Math.sin(Math.PI * Math.min(1, f * 1.05));
  return {
    frame: "B: x forward, y up, z right; metres from the centre of gravity",
    parts: out, materials: MATERIALS,
    // The propeller's disc for a blurred-disc pass: hide the "prop" part above a few hundred rpm and draw this instead.
    propDisc: { centre: toB(hub), axis: [1, 0, 0], radius: PROP_R, hubRadius: CUT.spinnerR, bladeCount: 2, bladeChordFraction: chordAt(0.75) / PROP_R,
      chord: { root: chordAt(0.19), at75: chordAt(0.75), tip: chordAt(1) }, pitch: 57 * IN, rotation: "clockwise seen from the cockpit: positive about +x" },
    // The left seat's design eye (aircraft/c172-geometry.js EYE: FS 46, BL -9.5, WL 26), which the cabin is built around;
    // and the core's own eye point, on the centreline (what the snapshot's eye_north/east/down is).
    eye: toB(EYE), coreEye: toB(CORE_EYE),
    bounds: { min, max },
    lights: lights(),
    // The instruments' faces: where each is, and its cell in the atlas (uv 0..1, v down).
    instruments: INSTRUMENTS.map(([name, b, w, r]) => ({ name, id: INST[name], centre: toB(onPanel(b, w, -0.40)), radius: r * IN * 1.02, cell: atlas.cells[INST[name]] }))
      .concat([{ name: "compass", id: INST.compass, cell: atlas.cells[INST.compass] }]),
    atlas,
    triangles, vertices, cabinFit,
  };

  function tube(a, b, r0, r1, n) {
    const d = unit(sub(b, a)), p = unit(Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]]), q = cross(d, p);
    const ring = (c) => Array.from({ length: n }, (_, k) => { const t = 2 * Math.PI * k / n; return add(c, add(mul(p, Math.cos(t) * r0), mul(q, Math.sin(t) * r1))); });
    return gridTris([ring(a), ring(b)], true);
  }
  /** A tyre (a rounded tread between two shoulders) and its hubs: turns about the axle through c along y. */
  function wheelInto(target, c, r, w) {
    const prof = [[-0.5, 0.56], [-0.47, 0.74], [-0.38, 0.90], [-0.22, 0.985], [0, 1], [0.22, 0.985], [0.38, 0.90], [0.47, 0.74], [0.5, 0.56]], N = 28;
    const rows = prof.map(([y, f]) => Array.from({ length: N }, (_, k) => { const t = 2 * Math.PI * k / N; return [c[0] + r * f * Math.cos(t), c[1] + y * w, c[2] + r * f * Math.sin(t)]; }));
    target.soup(gridTris(rows, true), M.rubber, 50);
    for (const s of [-1, 1]) {
      const rim = rows[s < 0 ? 0 : rows.length - 1], dish = rim.map((p) => [c[0] + (p[0] - c[0]) * 0.35, c[1] + s * w * 0.36, c[2] + (p[2] - c[2]) * 0.35]);
      target.soup([...gridTris([rim, dish], true, [0, s, 0]), ...fanTris(dish, [c[0], c[1] + s * w * 0.40, c[2]], [0, s, 0])], M.aluminiumBare, 30);
    }
  }
  /** A wheel fairing: the page's elongated shell over the upper wheel, with an inner face so it is closed from below. */
  function fairingInto(target, c, r, w) {
    const L = r * 3.4, rowsF = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, x = c[0] + L * (0.42 - t), s = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 0.6;
      const hw = (w / 2 + 0.05) * Math.max(0.05, s), hz = (r + 0.06) * Math.max(0.05, s);
      rowsF.push(Array.from({ length: 17 }, (_, k) => { const a = Math.PI + Math.PI * k / 16; return [x, c[1] + hw * Math.cos(a), c[2] + 0.05 + hz * Math.sin(a)]; }));
    }
    const outer = gridTris(rowsF, false, [0, 0, -1]);
    target.soup(outer, M.paintWhite, 50);
    target.soup(outer.map(([a, b, d]) => [a, d, b]), M.darkTrim, 50);
  }
}

/**
 * The cabin's moving parts for a set of control positions: { partName: Float32Array(16) } (column-major, frame B), one
 * per part that has `cabinPart` (yokeL, yokeR, throttle, mixture, carbHeat, flapLever, flapPointer, trimWheel,
 * trimPointer, fuelSelector, pedalLL, pedalLR, pedalRL, pedalRR). `c`: { pitch, roll, yaw (-1..1), throttle, mixture
 * (0..1), carbHeat, flaps (0..1 of the lever), trim (-1..1), fuel (selector index) }; `flapsDeg` the surfaces' own
 * position for the indicator. aircraft/c172-cabin.js partTransforms, turned into B.
 */
export function cabinPose(c = {}, flapsDeg = null) {
  const m = partTransforms(c, flapsDeg === null ? null : { flaps: flapsDeg }), out = {};
  for (const [name, k] of Object.entries(CABPART)) {
    if (name === "count" || name === "fixed") continue;
    // M' = C M C^-1 with C: (x, y, z) -> (x, -z, y). Column-major in and out.
    const a = (r, col) => m[k * 16 + col * 4 + r], o = new Float32Array(16);
    const map = [[0, 1], [2, -1], [1, 1]];   // row of B from row of the page's axes, with sign
    for (let r = 0; r < 3; r++) {
      for (let col = 0; col < 3; col++) o[col * 4 + r] = map[r][1] * map[col][1] * a(map[r][0], map[col][0]);
      o[12 + r] = map[r][1] * a(map[r][0], 3);
    }
    o[15] = 1;
    out[name] = o;
  }
  return out;
}

// ---- The instruments' faces as a 2D canvas ------------------------------------------------------------------------------

/** The atlas: a 4 x 4 grid of square cells, cell k for instrument id k (aircraft/c172-faces-glsl.js INST). A face's
 *  unit radius is 0.94 of the half cell. uv 0..1, v DOWN (the canvas's rows, a WebGPU texture's). */
function atlasLayout(cell) {
  const G = 4, MARGIN = 0.94, cells = {};
  for (const [name, id] of Object.entries(INST)) cells[id] = { name, id, cx: (id % G + 0.5) / G, cy: (Math.floor(id / G) + 0.5) / G, r: 0.5 * MARGIN / G, u0: (id % G) / G, v0: Math.floor(id / G) / G, u1: (id % G + 1) / G, v1: (Math.floor(id / G) + 1) / G };
  return { grid: G, cell, width: G * cell, height: G * cell, margin: MARGIN, cells, colorSpace: "srgb" };
}
const srgb = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const css = (c, a = 1) => `rgba(${srgb(c[0])},${srgb(c[1])},${srgb(c[2])},${a})`;
const COL = { ink: [0.82, 0.81, 0.77], dial: [0.012, 0.012, 0.013], green: [0.04, 0.36, 0.07], yellow: [0.78, 0.58, 0.03], red: [0.62, 0.02, 0.015], orange: [0.85, 0.33, 0.02],
  sky: [0.07, 0.25, 0.62], earth: [0.20, 0.10, 0.035], dark: [0.02, 0.02, 0.02] };

/**
 * Draw every instrument's face for `readings` into the 2D context `c` (a canvas of layout.width square).
 * `ink`: a canvas holding aircraft/c172-faces.js drawFaces' printed marks at cell size `layout.cell` (white on black).
 * A port to canvas of the page's per-fragment faces (aircraft/c172-faces-glsl.js): the same scales, pointer shapes and
 * colours; simplified where noted (no Kollsman drum: the setting is written in its window; no glideslope needle).
 * Exported so it can be exercised without a browser.
 */
export function drawPanelAtlas(c, ink, layout, readings = {}, sys = null, date = null) {
  const S = layout.cell, R = S / 2 * layout.margin, rd = readings ?? {}, TAU = 2 * Math.PI;
  const powered = sys ? sys.volts >= 18 : true;
  c.save();
  c.fillStyle = css(COL.dial); c.fillRect(0, 0, layout.width, layout.height);
  const cell = (id, draw, round = true) => {
    c.save();
    c.translate((id % layout.grid + 0.5) * S, (Math.floor(id / layout.grid) + 0.5) * S);
    c.beginPath(); if (round) c.arc(0, 0, S / 2 * 0.995, 0, TAU); else c.rect(-S / 2, -S / 2, S, S); c.clip();
    c.fillStyle = css(COL.dial); c.fillRect(-S / 2, -S / 2, S, S);
    draw();
    c.restore();
  };
  /** The printed marks of the page's cell `name`, turned by `turn` radians (clockwise) and scaled. */
  const printed = (name, turn = 0, scale = 1) => {
    if (!ink) return;
    const i = CELLS[name];
    c.save(); c.rotate(turn); c.scale(scale, scale); c.globalCompositeOperation = "lighter"; c.globalAlpha = 0.9;
    c.drawImage(ink, (i % INK_GRID) * S, Math.floor(i / INK_GRID) * S, S, S, -S / 2, -S / 2, S, S);
    c.restore();
  };
  /** A tapered pointer along clock angle a (radians), in face units; then its shadow first. */
  const pointer = (a, tail, len, w0, w1, colour, ox = 0, oy = 0) => {
    const shape = (dx, dy, style) => {
      c.save(); c.translate((ox + dx) * R, -(oy + dy) * R); c.rotate(a);
      const wt = w0 + (w1 - w0) * 0.9;
      c.beginPath(); c.moveTo(-w0 * R, tail * R); c.lineTo(-wt * R, -len * 0.9 * R); c.lineTo(0, -len * R); c.lineTo(wt * R, -len * 0.9 * R); c.lineTo(w0 * R, tail * R); c.closePath();
      c.fillStyle = style; c.fill(); c.restore();
    };
    shape(0.022, -0.030, "rgba(0,0,0,0.45)"); shape(0, 0, colour);
  };
  const hub = (r) => { c.beginPath(); c.arc(0, 0, r * R, 0, TAU); c.fillStyle = css(COL.dark); c.fill(); };
  /** A band of the ring r0..r1 between clock angles a0..a1 (radians), about (ox, oy). */
  const band = (r0, r1, a0, a1, colour, ox = 0, oy = 0) => { c.beginPath(); c.arc(ox * R, -oy * R, (r0 + r1) / 2 * R, a0 - Math.PI / 2, a1 - Math.PI / 2); c.lineWidth = (r1 - r0) * R; c.strokeStyle = css(colour); c.stroke(); };
  const INK = css(COL.ink), ORANGE = css(COL.orange);
  const seg = (x0, y0, x1, y1, w, style) => { c.beginPath(); c.moveTo(x0 * R, -y0 * R); c.lineTo(x1 * R, -y1 * R); c.lineWidth = w * R; c.strokeStyle = style; c.stroke(); };
  const text = (s, x, y, size, style = INK) => { c.font = `700 ${size * R}px Helvetica Neue, Helvetica, Arial, sans-serif`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = style; c.fillText(s, x * R, -y * R); };

  cell(INST.asi, () => {
    printed("asi");
    band(0.885, 0.925, asiAngle(C172P.vs0) * D, asiAngle(C172P.vfe) * D, COL.ink);
    band(0.925, 0.985, asiAngle(C172P.vs1) * D, asiAngle(C172P.vno) * D, COL.green);
    band(0.925, 0.985, asiAngle(C172P.vno) * D, asiAngle(C172P.vne) * D, COL.yellow);
    band(0.80, 0.985, asiAngle(C172P.vne) * D - 0.016, asiAngle(C172P.vne) * D + 0.016, COL.red);
    pointer(asiAngle(rd.airspeed ?? 0) * D, 0.20, 0.80, 0.040, 0.014, INK); hub(0.085);
  });
  cell(INST.attitude, () => {
    const b = (rd.bank ?? 0) * D, pitch = rd.pitch ?? 0;
    c.save(); c.rotate(-b);
    // The ring: sky over earth, no pitch. Then the sphere inside it, the horizon dropped as the nose rises.
    c.fillStyle = css(COL.sky); c.fillRect(-S, -S, 2 * S, S); c.fillStyle = css(COL.earth); c.fillRect(-S, 0, 2 * S, S);
    seg(-1, 0, 1, 0, 0.016, INK);
    for (const s of [-1, 1]) for (const [deg, r0] of [[10, 0.86], [20, 0.86], [30, 0.80], [60, 0.80], [90, 0.80]]) {
      const a = s * deg * D; seg(Math.sin(a) * r0, Math.cos(a) * r0, Math.sin(a) * 0.98, Math.cos(a) * 0.98, deg % 30 ? 0.03 : 0.05, INK);
    }
    c.beginPath(); c.moveTo(0, -0.80 * R); c.lineTo(-0.07 * R, -0.98 * R); c.lineTo(0.07 * R, -0.98 * R); c.closePath(); c.fillStyle = INK; c.fill();
    c.save(); c.beginPath(); c.arc(0, 0, 0.76 * R, 0, TAU); c.clip();
    const h = pitch * AI_PITCH * R;
    c.fillStyle = css(COL.sky); c.fillRect(-S, -2 * S + h, 2 * S, 2 * S); c.fillStyle = css(COL.earth); c.fillRect(-S, h, 2 * S, 2 * S);
    c.beginPath(); c.moveTo(-S, h); c.lineTo(S, h); c.lineWidth = 0.016 * R; c.strokeStyle = INK; c.stroke();
    for (let n = -4; n <= 4; n++) if (n) { const y = h - n * 5 * AI_PITCH * R, half = n % 2 ? 0.10 : 0.20; c.beginPath(); c.moveTo(-half * R, y); c.lineTo(half * R, y); c.lineWidth = 0.014 * R; c.stroke(); }
    c.restore(); c.restore();
    // Fixed to the case: the bank pointer and the miniature aircraft.
    c.fillStyle = ORANGE; c.beginPath(); c.moveTo(0, -0.76 * R); c.lineTo(-0.06 * R, -0.64 * R); c.lineTo(0.06 * R, -0.64 * R); c.closePath(); c.fill();
    for (const s of [-1, 1]) { seg(s * 0.18, 0, s * 0.48, 0, 0.04, ORANGE); seg(s * 0.18, 0.015, s * 0.18, -0.085, 0.036, ORANGE); }
    c.beginPath(); c.arc(0, 0, 0.035 * R, 0, TAU); c.fill();
  });
  cell(INST.alt, () => {
    printed("alt");
    c.fillStyle = "#000"; c.fillRect(0.42 * R, -0.085 * R, 0.40 * R, 0.17 * R);
    text((rd.setting ?? 29.92).toFixed(2), 0.62, 0, 0.12);
    const [a100, a1k, a10k] = altimeterAngles(rd.altitude ?? 0);
    c.save(); c.rotate(a10k); seg(0, 0, 0, 0.90, 0.016, INK); c.beginPath(); c.moveTo(0, -0.84 * R); c.lineTo(-0.065 * R, -0.97 * R); c.lineTo(0.065 * R, -0.97 * R); c.closePath(); c.fillStyle = INK; c.fill(); c.restore();
    pointer(a1k, 0.0, 0.50, 0.075, 0.050, INK); pointer(a100, 0.16, 0.86, 0.030, 0.012, INK); hub(0.07);
  });
  cell(INST.tc, () => {
    printed("tc");
    c.save(); c.rotate(tcTilt(rd.turnRate ?? 0) * D);
    c.fillStyle = INK; c.beginPath(); c.moveTo(-0.74 * R, -0.018 * R); c.lineTo(0, -0.045 * R); c.lineTo(0.74 * R, -0.018 * R); c.lineTo(0.74 * R, 0.018 * R); c.lineTo(0, 0.045 * R); c.lineTo(-0.74 * R, 0.018 * R); c.closePath(); c.fill();
    c.beginPath(); c.arc(0, 0, 0.105 * R, 0, TAU); c.fill(); seg(0, 0, 0, 0.26, 0.032, INK); seg(-0.20, 0.20, 0.20, 0.20, 0.028, INK);
    c.restore();
    // The inclinometer: a curved tube under the aircraft, its cage lines, and the ball.
    const cy = -0.92 * R, RT = 1.30 * R, ba = ballTravel(rd.ball ?? 0) * 0.27;
    c.beginPath(); c.arc(0, cy, RT, Math.PI / 2 - 0.36, Math.PI / 2 + 0.36); c.lineWidth = 0.17 * R; c.strokeStyle = css([0.5, 0.5, 0.46]); c.stroke();
    for (const s of [-1, 1]) { const a = Math.PI / 2 + s * 0.105 / 1.30; c.beginPath(); c.arc(0, cy, RT, a - 0.008, a + 0.008); c.strokeStyle = css(COL.dark); c.stroke(); }
    c.beginPath(); c.arc(RT * Math.sin(ba), cy + RT * Math.cos(ba), 0.080 * R, 0, TAU); c.fillStyle = css(COL.dark); c.fill();
  });
  cell(INST.dg, () => {
    c.save(); c.beginPath(); c.arc(0, 0, 0.90 * R, 0, TAU); c.clip(); printed("card", -(rd.heading ?? 0) * D, 0.90); c.restore();
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; seg(Math.sin(a) * 0.92, Math.cos(a) * 0.92, Math.sin(a) * 0.99, Math.cos(a) * 0.99, 0.024, INK); }
    c.fillStyle = INK; c.beginPath(); c.moveTo(0, -0.90 * R); c.lineTo(-0.054 * R, -0.99 * R); c.lineTo(0.054 * R, -0.99 * R); c.closePath(); c.fill();
    seg(0, -0.40, 0, 0.44, 0.028, ORANGE);
    for (const s of [-1, 1]) { seg(0, 0.12, s * 0.36, -0.02, 0.028, ORANGE); seg(0, -0.33, s * 0.13, -0.38, 0.028, ORANGE); }
  });
  cell(INST.vsi, () => { printed("vsi"); pointer(vsiAngle(rd.vsi ?? 0) * D, 0.18, 0.82, 0.040, 0.014, INK); hub(0.085); });
  cell(INST.tach, () => {
    printed("tach");
    band(0.925, 0.985, tachAngle(ENGINE.green[0]) * D, tachAngle(ENGINE.green[1]) * D, COL.green);
    band(0.80, 0.985, tachAngle(ENGINE.redline) * D - 0.016, tachAngle(ENGINE.redline) * D + 0.016, COL.red);
    pointer(tachAngle(rd.rpm ?? 0) * D, 0.18, 0.80, 0.040, 0.014, INK); hub(0.085);
  });
  const dual = (sx, frac) => {
    const a = (frac * 2 - 1) * DUAL.swing, px = sx * DUAL.pivotX, py = DUAL.pivotY, dx = Math.sin(a), dy = Math.cos(a);
    c.save(); c.beginPath(); c.rect(-S, -S, 2 * S, S + 0.36 * R); c.clip();
    seg(px + dx * 0.30, py + dy * 0.30, px + dx * DUAL.length, py + dy * DUAL.length, 0.045, INK);
    c.restore();
  };
  const dualBand = (sx, f0, f1, colour) => band(1.215, 1.275, (f0 * 2 - 1) * DUAL.swing, (f1 * 2 - 1) * DUAL.swing, colour, sx * DUAL.pivotX, DUAL.pivotY);
  cell(INST.fuel, () => {
    printed("fuel");
    for (const s of [-1, 1]) dualBand(s, -0.03, 0.03, COL.red);
    dual(-1, powered && sys ? fuelFraction(sys.fuelGal[0]) : -0.04); dual(1, powered && sys ? fuelFraction(sys.fuelGal[1]) : -0.04);
  });
  cell(INST.oil, () => {
    printed("oil");
    dualBand(-1, oilTFraction(OIL_T.green[0]), oilTFraction(OIL_T.green[1]), COL.green); dualBand(-1, oilTFraction(OIL_T.red), oilTFraction(OIL_T.red) + 0.03, COL.red);
    dualBand(1, oilPFraction(OIL_P.green[0]), oilPFraction(OIL_P.green[1]), COL.green);
    for (const p of [OIL_P.redLo, OIL_P.redHi]) dualBand(1, oilPFraction(p) - 0.015, oilPFraction(p) + 0.015, COL.red);
    dual(-1, powered && sys ? oilTFraction(sys.oilF) : -0.04); dual(1, sys ? oilPFraction(sys.oilPsi) : -0.04);
  });
  cell(INST.amm, () => { printed("amm"); pointer(ammAngle(sys ? sys.amps : 0), 0.16, 0.80, 0.045, 0.016, INK); hub(0.10); });
  cell(INST.suction, () => {
    printed("suction");
    band(0.87, 0.95, (SUCTION.green[0] - 5) / 2 * 60 * D, (SUCTION.green[1] - 5) / 2 * 60 * D, COL.green);
    pointer(suctionAngle(suctionEstimate(rd.rpm ?? 0, sys ? sys.failed.includes("vacuum") : false)), 0.16, 0.80, 0.045, 0.016, INK); hub(0.10);
  });
  cell(INST.clock, () => {
    printed("clock");
    const t = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
    const sec = t.getUTCSeconds(), mn = t.getUTCMinutes() + sec / 60, hr = t.getUTCHours() % 12 + mn / 60;
    pointer(hr / 12 * TAU, 0.10, 0.46, 0.050, 0.030, INK); pointer(mn / 60 * TAU, 0.12, 0.76, 0.036, 0.018, INK); pointer(sec / 60 * TAU, 0.20, 0.82, 0.012, 0.008, ORANGE); hub(0.06);
  });
  cell(INST.cdi, () => {
    const nav = rd.nav ?? null;
    printed("card", -(nav?.obs ?? 0) * D, 1);
    c.fillStyle = css([0.02, 0.02, 0.02]); c.beginPath(); c.arc(0, 0, 0.60 * R, 0, TAU); c.fill();
    c.fillStyle = INK; c.beginPath(); c.moveTo(0, -0.56 * R); c.lineTo(-0.07 * R, -0.68 * R); c.lineTo(0.07 * R, -0.68 * R); c.closePath(); c.fill();
    c.save(); c.beginPath(); c.arc(0, 0, 0.58 * R, 0, TAU); c.clip();
    printed("cdi", 0, 0.58);
    c.scale(0.58, 0.58);
    // No station: the striped flag, and the needle centred.
    const valid = !!(nav && nav.valid);
    if (!valid) { for (let k = 0; k < 4; k++) { c.fillStyle = k % 2 ? INK : css(COL.red); c.fillRect((0.29 + k * 0.065) * R, 0.25 * R, 0.065 * R, 0.22 * R); } }
    else { const sg = nav.flag === 0 ? 1 : -1; c.fillStyle = INK; c.beginPath(); c.moveTo(0.42 * R, (0.36 - sg * 0.07) * R); c.lineTo(0.36 * R, (0.36 + sg * 0.07) * R); c.lineTo(0.48 * R, (0.36 + sg * 0.07) * R); c.closePath(); c.fill(); }
    seg(0, 1.25, (valid ? Math.max(-1.2, Math.min(1.2, nav.needle)) : 0) * CDI_FULL, -0.72, 0.036, INK);
    c.restore();
  });
  cell(INST.compass, () => {
    // The card through its window (1.15 by 0.62 in on the mesh, a square cell here: figures are drawn narrow to read true).
    const hdg = rd.compass ?? rd.heading ?? 0, names = { 0: "N", 90: "E", 180: "S", 270: "W" }, squash = 0.62 / 1.15;
    c.fillStyle = css([0.006, 0.006, 0.006]); c.fillRect(-S / 2, -S / 2, S, S);
    for (let d = 0; d < 360; d += 5) {
      const off = ((hdg - d + 540) % 360) - 180;
      if (Math.abs(off) > 52) continue;
      const x = Math.sin(off * D / 0.62) / 0.94; if (!(Math.abs(off * D / 0.62) < Math.PI / 2)) continue;
      const shade = Math.sqrt(Math.max(0, 1 - x * x * 0.75));
      seg(x, 0.95, x, d % 10 ? 0.62 : 0.45, 0.02, css(mul(COL.ink, shade)));
      if (d % 30 === 0) { c.save(); c.translate(x * R, 0.15 * R); c.scale(squash, 1); text(names[d] ?? String(d / 10), 0, 0, 0.62, css(mul(COL.ink, shade))); c.restore(); }
    }
    seg(0, -1.1, 0, 1.1, 0.024, INK);
  }, false);
  c.restore();
}

let atlasCache = null;
/**
 * The instruments' faces as a texture, in a browser: draws them for `state` and returns
 *   { canvas (an OffscreenCanvas, or a <canvas> where there is none; 4 x 4 cells), width, height, cells, colorSpace: "srgb" }.
 * cells[id] = { name, cx, cy, r, u0, v0, u1, v1 } (uv 0..1, v down): the same numbers the "instrumentFaces" part's uvs
 * were made with (a face's unit disc is centre (cx, cy), radius r). Upload with copyExternalImageToTexture to an
 * rgba8unorm-srgb texture; the colours are the page's linear reflectances encoded as sRGB. The canvas is reused: call
 * again each frame (or when the readings change) and re-upload. Returns null where there is no 2D canvas (node).
 * `state`: createFlight().state() (its `instruments`, `systems` and `date`), or { readings, systems, date } directly,
 * or nothing for the faces at rest. `opts.cell`: the cell's size in pixels (default 256: a 1024 px atlas).
 * The printed marks are the page's own (aircraft/c172-faces.js drawFaces); the pointers, arcs, horizon and cards are
 * drawPanelAtlas's canvas port of the page's shader faces.
 */
export function panelAtlas(state = null, opts = {}) {
  const cell = opts.cell ?? atlasCache?.layout.cell ?? 256;
  if (!atlasCache || atlasCache.layout.cell !== cell) {
    const make = (w, h) => (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width: w, height: h }) : null);
    const layout = atlasLayout(cell), canvas = make(layout.width, layout.height), ink = make(INK_GRID * cell, INK_GRID * cell);
    if (!canvas || !ink) return null;
    drawFaces(ink.getContext("2d"), cell);
    atlasCache = { layout, canvas, ink, ctx: canvas.getContext("2d") };
  }
  const { layout, canvas, ink, ctx } = atlasCache;
  drawPanelAtlas(ctx, ink, layout, state?.instruments ?? state?.readings ?? null, state?.systems ?? null, state?.date ?? null);
  return { canvas, width: layout.width, height: layout.height, cells: layout.cells, colorSpace: "srgb" };
}

// =====================================================================================================================
// B. The flight
// =====================================================================================================================

/** The manifest and terrain tile of a baked world, as web/world.js loadWorld reads them (hash checked), and nothing else. */
async function loadTerrain(base, fetchBytes, fetchJson) {
  const manifest = await fetchJson(base + "world.json"), entry = manifest.terrain;
  let buffer;
  if (manifest.transport === "base64-json") buffer = Uint8Array.from(atob((await fetchJson(base + entry.file + ".b64.json")).data), (c) => c.charCodeAt(0)).buffer;
  else buffer = await fetchBytes(base + entry.file);
  if (!(buffer instanceof ArrayBuffer)) buffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (globalThis.crypto?.subtle) {
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error(entry.file + " does not match the hash in the world manifest");
  }
  return { manifest, tileBytes: buffer, tile: parseTile(buffer) };
}

/** Surface deflections (radians; see the conventions at the top) from the wire's control positions, by the type's travel. */
export function surfaceAngles(pitch, roll, yaw) {
  const cl = (x) => Math.max(-1, Math.min(1, x)), p = cl(pitch), r = cl(roll);
  return {
    aileronL: r > 0 ? r * TRAVEL.aileronDown : r * TRAVEL.aileronUp,
    aileronR: -(r > 0 ? r * TRAVEL.aileronUp : r * TRAVEL.aileronDown),
    elevator: p > 0 ? -p * TRAVEL.elevatorUp : -p * TRAVEL.elevatorDown,
    rudder: cl(yaw) * TRAVEL.rudder,
  };
}

/**
 * The Cessna on final to the home runway, started the way the flight page starts "on final" (flight-page.js reset:
 * world.js finalApproach on the published glide path, spawn-trim.js establishFinal solving pitch, power and spawn speed
 * with the core itself, then flySettle flying the first twelve seconds: 65 KIAS, flaps 20, trimmed), `opts.distance`
 * metres before the landing threshold (default 3219, two statute miles) when the returned flight begins (t = 0).
 *
 *   wasmUrl: web/sim.wasm.  worldBase: a baked world's directory, with its trailing slash (web/world/).
 *   opts.fetchBytes(url) -> ArrayBuffer, opts.fetchJson(url) -> object: default `fetch`; pass file readers in node.
 *   opts.airport, opts.runway: default "HPN", "16" (the page's START).  opts.scenario: the core's scenario text
 *   (default "": calm, standard).  opts.autoRudder: default true.  opts.world: { manifest, tileBytes, tile } if already loaded.
 *
 *   opts.hold: "hands-off" (default) | "attitude" | "path".
 *
 * What holds the glide path after t = 0. With the default, as on the page with no pilot input: NOTHING. The yoke is
 * centred and the trim, throttle and flap detent the established start solved are held fixed; the only feedback is the
 * page's auto-rudder (pilot.js stepAssist: the ball and its integral to the pedals, at most 0.6 of their travel; on by
 * default on the page for a pilot without pedals). The aircraft is in trim, so it stays on the path for a few seconds
 * and then leaves it in a slow left spiral, which nothing on the page stops but the pilot. MEASURED here (HPN 16, calm,
 * 3219 m out): at 5 s 1.0 m left of the centreline, heading 148.5 (from 149.9), path angle 3.00; at 10 s 9 m left,
 * heading 145; at 30 s 314 m left, banked 20 degrees; on the ground at about 55 s, 2.7 km short. Use it for a few seconds.
 * The approach autopilot of spawn-trim.js flies only the twelve seconds of settle before t = 0. To fly the whole final:
 *   hold "attitude": that same autopilot keeps flying (flySettle's law and APPROACH.gains, ten decisions a second: the
 *     solved pitch attitude held with the elevator, the elevator's force trimmed away, wings levelled towards the
 *     runway's heading, the ball centred with the rudder). MEASURED: within 0.07 degrees of the glide path and 5 m of
 *     the centreline to 1.1 km out, over the threshold 6 m left and 3 m high, 65 KIAS throughout.
 *   hold "path": the same, with the pitch and heading it asks for leaned towards the glide path (a degree of pitch per
 *     degree above it) and the centreline (a point 400 m ahead on it). NOT the page's; CHOSEN here. MEASURED: within
 *     0.8 m of the centreline all the way and 0.06 degrees of the path to 1.1 km.
 * Neither flares: both fly the 3 degree path into the runway (about 1.7 m/s of sink). step() stops advancing once the
 * core's status is no longer "flying" (state().status).
 *
 * state(): { t (s since the established point), tick, status, posW [x, y, z] (frame W, of the CENTRE OF GRAVITY: the
 *   core's lat, lon and ellipsoidal height through frame.js toW; the meshes' origin), bodyToW Float32Array(9) (row-major:
 *   W = bodyToW * B; its columns are the nose, the body's up and the right wing in W), eyeW (the left seat's design eye),
 *   lat, lon (degrees), h (m, ellipsoid), kias, ktas, groundSpeed, verticalSpeed (m/s), agl (m, of the CG), rpm,
 *   propAngle (rad, integrated, 0..2 pi), heading, pitch, roll, alpha, beta (degrees), flaps, flapL, flapR (rad, the
 *   surfaces' own position, which runs to the detent over seconds), flapNotch (0..3), aileron (= aileronR), aileronL,
 *   aileronR, elevator, rudder (rad, from the wire's control positions by the type's travel: the core does not report
 *   surface positions; signs as at the top of this file), controls (for cabinPose), gearCompression: null (the core does
 *   not report strut travel), onGround, instruments (instruments.js readPanel: knots, feet, ft/min, degrees), systems
 *   (readSystems), snapshot (the core's own, radians and SI) }.
 */
export async function createFlight(wasmUrl, worldBase, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? (async (u) => (await fetch(u)).arrayBuffer());
  const fetchJson = opts.fetchJson ?? (async (u) => (await fetch(u)).json());
  const [wasm, world] = await Promise.all([fetchBytes(wasmUrl), opts.world ?? loadTerrain(worldBase, fetchBytes, fetchJson)]);
  const core = await loadCore(wasm);
  core.setTerrainTile(world.tileBytes);
  const scenario = opts.scenario ?? "";
  core.setScenario?.(scenario);
  const { airport, runway: rw, end, other } = runwayEnd(world.manifest, opts.airport ?? "HPN", opts.runway ?? "16");
  const ground = (lat, lon) => world.tile.ground(lat, lon).height;
  const tch = (end.threshold_crossing_height_ft ?? 50) * FT, gpa = end.glide_path_angle?.degrees ?? 3, distance = opts.distance ?? 3219;
  // flight-page.js finalPlace: the point on the glide path, and the same point from further out and higher for the solve.
  const placeAt = (back, up, speed) => { const p = finalApproach(end, other, distance + back, tch, gpa, speed, ground); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
  const established = establishFinal(core, placeAt, gpa), place = established.place;
  core.setScenario?.(scenario);
  core.init(place);
  flySettle(core, place, established.hold, APPROACH);
  const hz = core.schema.tick_hz, tick0 = core.get("tick");
  const pos = (list, name) => Math.max(0, (core.schema[list] ?? []).indexOf(name));
  const held = { pitch: 0, roll: 0, rudder: 0, trim: established.trim, throttle: established.throttle, flaps: established.flaps };
  const assist = createAssist(), autoRudder = opts.autoRudder !== false;
  // The core's attitude is about its anchor: north-east-down at the place the flight began, on the ground there.
  const anchor = localFrame(place.lat, place.lon, ground(place.lat, place.lon));
  const thr = end.displaced_threshold ?? end, bearing = bearingAndDistance(end.lat, end.lon, other.lat, other.lon).bearing;
  const thrH = ground(thr.lat, thr.lon);
  const cfg = panelConfig(airport.magnetic_variation ?? null);
  let acc = 0, propAngle = 0, panel = null, readings = null, wire = null;
  const read = () => { const s = core.snapshot(); ({ readings, state: panel } = readPanel(s, panel ?? panelState(s), cfg, hz)); return s; };
  read();

  // opts.hold other than "hands-off": the settle's own autopilot (spawn-trim.js flySettle's law and APPROACH.gains,
  // decided ten times a second) keeps flying after t = 0. "attitude" holds the solved pitch and the runway's heading;
  // "path" also leans the pitch and heading it asks for towards the glide path and the centreline (see createFlight).
  const hold = opts.hold ?? "hands-off", k = APPROACH.gains, lim = (v, a = 1) => Math.max(-a, Math.min(a, v)), every = APPROACH.every;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let untilDecision = 0, before = null;
  function decide() {
    const x = core.snapshot(), dt = every / hz;
    let pitchWant = established.hold.pitch, headingWant = bearing * D;
    if (hold === "path") {
      const [n, e] = localFrame(thr.lat, thr.lon, 0).toNed(x.lat / D, x.lon / D, 0), b = bearing * D;
      const along = -(n * Math.cos(b) + e * Math.sin(b)), right = e * Math.cos(b) - n * Math.sin(b);
      // Above the path: nose down, a degree for a degree, three at most. Right of the centreline: turn left towards a point 400 m ahead on it.
      if (along > 30) pitchWant -= lim(Math.atan2(x.altitude - thrH - tch, along) - gpa * D, 3 * D);
      headingWant -= lim(Math.atan2(right, 400), 12 * D);
    }
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    held.pitch = lim(k.pitch * (pitchWant - x.pitch) - k.pitchRate * pitchRate);
    held.trim = lim(held.trim + k.trim * held.pitch * dt);
    held.rudder = lim(held.rudder + k.slip * x.beta * dt);
    held.roll = lim(k.roll * (lim(k.heading * wrap(headingWant - x.heading), k.bank) - x.roll) - k.rollRate * rollRate);
    before = x;
  }

  function step(dt) {
    acc += dt;
    let n = Math.floor(acc * hz + 1e-6);
    if (n <= 0) return;
    acc -= n / hz;
    while (n > 0 && core.get("status") === 0) {
      let m = n;
      if (hold === "hands-off") {
        if (autoRudder) held.rudder = stepAssist(assist, { onGround: core.get("contacts") > 0, heading: core.get("heading"), yawRate: core.get("yaw_rate"), groundSpeed: core.get("ground_speed"), ball: ballOf(core.get("specific_force_y")) }, null, 0, n / hz);
      } else {
        if (untilDecision === 0) { decide(); untilDecision = every; }
        m = Math.min(n, untilDecision); untilDecision -= m;
      }
      wire = quantise(core, [held.pitch, held.roll, held.rudder, held.trim, held.throttle, 0, 0, held.flaps, 1, 0, pos("magneto_positions", "both"), pos("fuel_positions", "both"), 2992]);
      const rpm0 = core.get("engine_rpm");
      core.step(m, wire);
      propAngle = (propAngle + (rpm0 + core.get("engine_rpm")) / 2 * 2 * Math.PI / 60 * m / hz) % (2 * Math.PI);
      n -= m;
    }
    read();
  }

  function state() {
    const s = core.snapshot(), lat = s.lat / D, lon = s.lon / D, h = s.altitude;
    const posW = toW(lat, lon, h);
    // Body axes in the anchor's north-east-down (the quaternion's columns), carried to north-east-down at the aircraft
    // (frame W is the chart of latitude and longitude, so its axes there are east, up and south), then into W.
    const w = s.view_w, x = s.view_x, y = s.view_y, z = s.view_z;
    const cols = [[1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)], [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)], [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]];
    const m = relate(anchor, localFrame(lat, lon, h)).rotation;
    const here = cols.map((c) => [0, 1, 2].map((i) => m[i * 3] * c[0] + m[i * 3 + 1] * c[1] + m[i * 3 + 2] * c[2]));
    const inW = (ned) => [ned[1], -ned[2], -ned[0]];
    const fwd = inW(here[0]), right = inW(here[1]), up = inW(here[2]).map((v) => -v);
    const bodyToW = new Float32Array([fwd[0], up[0], right[0], fwd[1], up[1], right[1], fwd[2], up[2], right[2]]);
    const e = toB(EYE), eyeW = [0, 1, 2].map((i) => posW[i] + bodyToW[i * 3] * e[0] + bodyToW[i * 3 + 1] * e[1] + bodyToW[i * 3 + 2] * e[2]);
    const scale = core.schema.control_scale, c = wire ? { pitch: wire[0] / scale, roll: wire[1] / scale, yaw: wire[2] / scale } : { pitch: 0, roll: 0, yaw: 0 };
    const surf = surfaceAngles(c.pitch, c.roll, c.yaw);
    return {
      t: (s.tick - tick0) / hz, tick: s.tick, status: core.statusLabel(s.status),
      posW, bodyToW, eyeW,
      lat, lon, h,
      kias: s.indicated_airspeed / KT, ktas: s.true_airspeed / KT, groundSpeed: s.ground_speed, verticalSpeed: s.vertical_speed,
      agl: s.agl, rpm: s.engine_rpm, propAngle,
      heading: s.heading / D, pitch: s.pitch / D, roll: s.roll / D, alpha: s.alpha / D, beta: s.beta / D,
      flaps: (s.flap_left + s.flap_right) / 2 * D, flapL: s.flap_left * D, flapR: s.flap_right * D, flapNotch: held.flaps,
      aileron: surf.aileronR, aileronL: surf.aileronL, aileronR: surf.aileronR, elevator: surf.elevator, rudder: surf.rudder,
      controls: { ...c, trim: held.trim, throttle: held.throttle, flaps: held.flaps / 3, mixture: 1, carbHeat: 0, fuel: 2 },
      gearCompression: null, onGround: s.contacts > 0,
      instruments: readings, systems: readSystems(s, core.schema), date: null,
      snapshot: s,
    };
  }

  const thresholdW = toW(thr.lat, thr.lon, thrH);
  return {
    core, world, place, established: { trim: established.trim, throttle: established.throttle, flaps: established.flaps, trials: established.trials, settleSeconds: established.ticks / hz, end: established.end },
    runway: { airport: airport.id, id: rw.id, end, other, thresholdW, bearingDeg: bearing, lengthM: rw.length_ft * FT, widthM: rw.width_ft * FT, elevation: thrH,
      elevationMsl: thrH - world.tile.geoid(thr.lat, thr.lon), glidePathDeg: gpa, thresholdCrossingHeight: tch, distance },
    step, state,
  };
}
