// The building generator: pure CPU, no GPU, no DOM (world/buildings.js draws its output; building-lab.html plays with it).
//
// In: rectangular parts as the data gives them (centre, half sizes, yaw, roof form, eave and ridge heights, class, the
// photo's roof colour) and a region style record (buildings-style.js). Out, per part: one 64-byte shell instance, one
// 80-byte record (colours, materials, archetype, floors, doors), and a list of props as tapered boxes (chimney, stoop,
// porch, dormers, parapets, rooftop plant, steeple, cars on the drive). What is data and what is invented:
//   DATA      where it stands, its plan, its height, its roof form and ridge direction (where lidar gave them), the
//             roof's colour (the aerial photo), which way it faces (the nearest street)
//   INFERRED  the archetype (style rules over class, area, height, form, land cover), the number of floors
//   INVENTED  cladding and trim colours (drawn from the region's mix), window grid, doors, chimney, porch, dormers,
//             rooftop plant positions, cars: all seeded by the building, so they are the same every run
// The rule-driven split of a mass into roof, wall faces, floors and bays follows the shape-grammar line of work
// (Wonka et al. 2003, "Instant Architecture"; Mueller et al. 2006, "Procedural Modeling of Buildings"), cut down to
// what a footprint, a height and a roof form can support.
import { ARCH, WALL, ROOF, pick, archetypeOf } from "./buildings-style.js";
import { KIND } from "./buildings-wgsl.js";
import { CATALOGUE } from "./luminaires.js";

export const INST_FLOATS = 16, REC_FLOATS = 20, BOX_FLOATS = 16;
const hash = (a, b = 0) => { let h = Math.imul((a * 1e6) | 0, 2654435761) ^ Math.imul(((b + 1) * 7919) | 0, 1597334677); h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13; return (h >>> 0) / 4294967296; };
const lin = (c) => { const x = c / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// ---- templates ----
/** The shell's symbolic vertices (sign along, sign across, point type, face) and indices; `rich` adds the roof's
 *  overhang edges: eave, hip and rake fascia (buildings-wgsl.js vsShell decodes them). */
export function shellTemplate(rich) {
  const P = [], I = [];
  const quad = (f, a, b, c, d) => { const k = P.length / 4; for (const v of [a, b, c, d]) P.push(v[0], v[1], v[2], f); I.push(k, k + 1, k + 2, k, k + 2, k + 3); };
  const tri = (f, a, b, c) => { const k = P.length / 4; for (const v of [a, b, c]) P.push(v[0], v[1], v[2], f); I.push(k, k + 1, k + 2); };
  quad(0, [-1, -1, 0], [1, -1, 0], [1, -1, 1], [-1, -1, 1]);
  quad(2, [1, 1, 0], [-1, 1, 0], [-1, 1, 1], [1, 1, 1]);
  quad(1, [1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1]);
  quad(3, [-1, 1, 0], [-1, -1, 0], [-1, -1, 1], [-1, 1, 1]);
  tri(4, [1, -1, 1], [1, 1, 1], [1, 0, 2]);
  tri(5, [-1, 1, 1], [-1, -1, 1], [-1, 0, 2]);
  quad(6, [-1, -1, 3], [1, -1, 3], [1, -1, 4], [-1, -1, 4]);
  quad(7, [1, 1, 3], [-1, 1, 3], [-1, 1, 4], [1, 1, 4]);
  tri(8, [1, -1, 3], [1, 1, 3], [1, 0, 4]);
  tri(9, [-1, 1, 3], [-1, -1, 3], [-1, 0, 4]);
  if (rich) {
    quad(10, [-1, -1, 3], [1, -1, 3], [1, -1, 5], [-1, -1, 5]);
    quad(11, [1, 1, 3], [-1, 1, 3], [-1, 1, 5], [1, 1, 5]);
    quad(12, [1, -1, 3], [1, 1, 3], [1, 1, 5], [1, -1, 5]);
    quad(13, [-1, 1, 3], [-1, -1, 3], [-1, -1, 5], [-1, 1, 5]);
    let f = 14;
    for (const su of [-1, 1]) for (const sv of [-1, 1]) quad(f++, [su, sv, 3], [su, 0, 4], [su, 0, 6], [su, sv, 5]);
  }
  return { vertices: new Float32Array(P), indices: new Uint16Array(I) };
}
export function boxTemplate() {
  const P = [], I = [];
  const quad = (f, a, b, c, d) => { const k = P.length / 4; for (const v of [a, b, c, d]) P.push(v[0], v[1], v[2], f); I.push(k, k + 1, k + 2, k, k + 2, k + 3); };
  quad(0, [-1, 0, 1], [-1, 0, -1], [-1, 1, -1], [-1, 1, 1]);
  quad(1, [1, 0, -1], [1, 0, 1], [1, 1, 1], [1, 1, -1]);
  quad(2, [-1, 0, -1], [1, 0, -1], [1, 1, -1], [-1, 1, -1]);
  quad(3, [1, 0, 1], [-1, 0, 1], [-1, 1, 1], [1, 1, 1]);
  quad(4, [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]);
  quad(5, [-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1]);
  return { vertices: new Float32Array(P), indices: new Uint16Array(I) };
}

// ---- grouping parts into buildings ----
const overlap = (a, b, pad) => {
  // Separating axes of two oriented rectangles, each grown by `pad`.
  const ax = [[Math.cos(a.yaw), -Math.sin(a.yaw)], [-Math.sin(a.yaw), -Math.cos(a.yaw)], [Math.cos(b.yaw), -Math.sin(b.yaw)], [-Math.sin(b.yaw), -Math.cos(b.yaw)]];
  const dx = b.x - a.x, dz = b.z - a.z;
  for (let k = 0; k < 4; k++) {
    const [nx, nz] = ax[k];
    const ra = Math.abs(ax[0][0] * nx + ax[0][1] * nz) * a.hl + Math.abs(ax[1][0] * nx + ax[1][1] * nz) * a.hw + pad;
    const rb = Math.abs(ax[2][0] * nx + ax[2][1] * nz) * b.hl + Math.abs(ax[3][0] * nx + ax[3][1] * nz) * b.hw + pad;
    if (Math.abs(dx * nx + dz * nz) > ra + rb) return false;
  }
  return true;
};
/** Parts that touch are wings of one building: sets `part.g = { parts, area, h, main, klass, seed }`. */
export function groupParts(parts) {
  const n = parts.length, parent = new Int32Array(n).map((_, k) => k);
  const find = (k) => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k]; } return k; };
  const cell = 40, grid = new Map();
  parts.forEach((p, k) => { const key = Math.floor(p.x / cell) * 8192 + Math.floor(p.z / cell); let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(k); });
  parts.forEach((p, k) => {
    const cx = Math.floor(p.x / cell), cz = Math.floor(p.z / cell), r = Math.hypot(p.hl, p.hw), span = Math.ceil((r + 30) / cell);
    for (let i = -span; i <= span; i++) for (let j = -span; j <= span; j++) for (const m of grid.get((cx + i) * 8192 + cz + j) ?? []) {
      if (m <= k) continue;
      const q = parts[m];
      if (Math.hypot(q.x - p.x, q.z - p.z) > r + Math.hypot(q.hl, q.hw) + 0.5) continue;
      if (overlap(p, q, 0.3)) parent[find(m)] = find(k);
    }
  });
  const groups = new Map();
  parts.forEach((p, k) => { const r = find(k); let g = groups.get(r); if (!g) groups.set(r, g = { parts: [], area: 0, h: 0, main: p, klass: 0, seed: 0 }); g.parts.push(p); p.g = g; });
  for (const g of groups.values()) {
    for (const p of g.parts) { const a = 4 * p.hl * p.hw; g.area += a; g.h = Math.max(g.h, p.eave); if (a > 4 * g.main.hl * g.main.hw) g.main = p; g.klass = Math.max(g.klass, p.klass); }
    g.seed = g.main.rand;
  }
  return [...groups.values()];
}

// ---- style ----
/** The roof's albedo from the aerial photo's colour (sRGB bytes), fitted to what the roofing can be; a roof the photo
 *  saw through leaves (green) or a mix entry that does not take the photo draws from the entry's own colours. */
// Roof classes of bake/world_roofs_naip.py -> a roofing entry; the colour is then the roof's own median in the photo,
// held to the class's plausible albedo. 6 (under trees) and 7 (solar) keep the regional mix; 0 is unknown.
const PHOTO_ROOF = { 1: { mat: "asphalt", photo: 1, lum: [0.035, 0.26], hue: 0.5 }, 2: { mat: "seam", photo: 1, lum: [0.06, 0.6] },
  3: { mat: "membrane", photo: 1, lum: [0.3, 0.72], hue: 0.2 }, 4: { mat: "membrane", photo: 1, lum: [0.04, 0.3], hue: 0.2 },
  5: { mat: "ballast", photo: 1, lum: [0.12, 0.4], hue: 0.4 }, 8: { mat: "tile", photo: 1, lum: [0.1, 0.35] } };

function roofColour(entry, rgb, albedoScale, r) {
  let c = rgb.map((v) => lin(v) * albedoScale);
  const leafy = rgb[1] > rgb[0] * 1.04 && rgb[1] > rgb[2] * 1.08;
  if (!entry.photo || leafy) { if (entry.colours) c = entry.colours[Math.floor(r * entry.colours.length)]; else { const l = lum(c); c = [l, l, l]; } }
  let l = lum(c);
  const [lo, hi] = entry.lum ?? [0.03, 0.7], t = Math.min(hi, Math.max(lo, l)) / Math.max(l, 1e-4);
  c = c.map((v) => v * t); l *= t;
  // (0.38, not 0.75: from the air a town of red and blue roofs was the one thing in the picture louder than its photograph.)
  // The photo's hue, held back: asphalt and membrane are nearly neutral, and NAIP's own cast (blue-violet on dark
  // decks, rounds r02 f2r/dt2) is not the roof's colour.
  return c.map((v) => l + (v - l) * (entry.hue ?? 0.38));
}

/** Record flag: a hangar (buildings-wgsl.js reads the same bit). */
export const HANGAR = 1024;
/** A hangar's door as the shader draws it (buildings-wgsl.js hangar): [first metre along its wall, width, height], or null on a wall too short. */
export function hangarDoor(len, H) { if (len < 15 || H < 4) return null; const w = Math.min(66, len * 0.74); return [(len - w) / 2, w, Math.min(8.6, H * 0.8)]; }

/**
 * Decide everything about one building (a group of parts). `env`: { nlcdAt(x, z) -> code, streets: { nearest(x, z) } | null,
 * albedoScale }. Sets on each part: arch, y0 (floor datum), eaveH, ridgeH (above it), skirtD, roofKind, overhang, off,
 * floors, wall, wallMat, trim, roof, roofMat, front, doorS, gs, gw, flags, door, parapet.
 */
export function styleBuilding(g, style, env) {
  const m = g.main, seed = g.seed;
  const pitched = m.kind !== 0;
  const arch = archetypeOf(style, { klass: g.klass, area: g.area, h: g.h, pitched, aspect: Math.max(m.hl, m.hw) / Math.max(0.5, Math.min(m.hl, m.hw)), rise: m.ridge - m.eave, nlcd: env.nlcdAt ? env.nlcdAt(m.x, m.z) : 22, seed: hash(seed, 1) });
  const name = ARCH[arch], fac = style.facade[name];
  // An airport's own (class 2) big enough to take an airplane is a hangar: ribbed sheet on a steel frame, tall sliding doors on the side away
  // from the road (buildings-wgsl.js hangar). INFERRED from the class, the plan and the height; the small ones keep the ordinary grammar.
  const hangar = g.klass === 2 && g.area > 380 && g.h > 4.2 && !!style.cladding.hangar;
  const clad = pick(style.cladding[hangar ? "hangar" : name], hash(seed, 2)), tint = 0.92 + 0.16 * hash(seed, 4);
  const wall = clad.colours[Math.floor(hash(seed, 3) * clad.colours.length)].map((v) => v * tint);
  const trim = style.trim[Math.floor(hash(seed, 5) * style.trim.length)], door = style.doors[Math.floor(hash(seed, 6) * style.doors.length)];
  g.arch = arch;
  const { era, bits } = eraOf(g, arch, clad.mat, seed);
  g.era = era;
  const floorH = fac.floorH * [1.1, 0.95, 1.0][era];         // pre-war storeys are taller (3.3 m in a 3.0 m archetype)
  for (const p of g.parts) {
    let kind = p.kind, eave = p.eave, ridge = Math.max(p.ridge, p.eave);
    if (p.formDerived && (arch <= 1) ) { kind = style.derivedHouse.kind; if (p.heightDerived) ridge = eave + style.derivedHouse.pitch * p.hw; if (ridge - eave < 0.6) ridge = eave + style.derivedHouse.pitch * p.hw; }
    if (kind !== 0 && ridge - eave < 0.4) kind = 0;
    // The lidar fits a hip to a hangar whose low side annexes run round a wide hall (at HPN: 84 x 63 m, "eave" 4.8 m, ridge 16.2 m), and 60 m of
    // pyramid stood there. Nobody builds that: keep the measured ridge, and lay the roof a steel frame of that span has, a gable of 2 in 12.
    if (hangar && kind === 2 && p.hw > 14) { if (p.hw > p.hl) { const t = p.hl; p.hl = p.hw; p.hw = t; p.yaw += Math.PI / 2; } kind = 1; eave = Math.max(eave, ridge - p.hw / 6); p.off = 0; }
    // The floor datum: a little above the uphill ground; the wall below it is foundation, down to the downhill ground.
    const rise = Math.max(0, p.skirt - 0.3);
    let y0 = p.y + Math.min(rise, 2.5) + 0.15;
    y0 = Math.min(y0, p.y + eave - 2.3);
    p.arch = arch; p.y0 = y0; p.eaveH = p.y + eave - y0; p.ridgeH = p.y + ridge - y0; p.skirtD = y0 - (p.y - p.skirt);
    p.roofKind = kind;
    p.overhang = kind === 0 ? 0 : style.overhang[name] ?? style.overhang.pitchedOther;
    const s = (p.ridgeH - p.eaveH) / p.hw;
    p.off = kind === 1 && s > 0 ? Math.sign(p.off || 0) * Math.min(Math.abs(p.off || 0), Math.max(0, (p.ridgeH - 2.2) / (s * p.hw) - 1), 0.6) : 0;
    const wallH = kind === 1 || kind === 2 ? p.ridgeH - s * p.hw * (1 + Math.abs(p.off)) : p.eaveH;
    p.floors = arch === 0 ? (wallH < 4.3 ? 1 : wallH < 7.6 ? 2 : 3) : Math.max(1, Math.round(wallH / floorH));
    p.wall = wall; p.wallMat = WALL[clad.mat]; p.trim = trim; p.door = door;
    const mix = kind !== 0 ? (name === "industrial" ? style.roofing.industrial : style.roofing.pitched) : (name === "industrial" ? style.roofing.industrial : style.roofing.flat);
    let entry = pick(mix, hash(seed, 7));
    // The photograph's verdict on this roof (bake/world_roofs_naip.py) over the regional mix, when it is confident.
    const pm = env.roofMat && p.roofI != null ? env.roofMat.at(p.roofI) : null;
    p.solarPhoto = !!pm && pm.cls === 7 && pm.conf > 0.3;
    if (pm && pm.conf >= 0.35 && PHOTO_ROOF[pm.cls]) {
      // The lidar's roof form outranks the photo where the bake cannot tell (its manifest, cannot_separate): a dark
      // "shingle" on a flat deck is modified bitumen or EPDM; "membrane" or "ballast" on a pitched roof is light shingle.
      const cls = kind === 0 && pm.cls === 1 ? 4 : kind !== 0 && pm.cls >= 3 && pm.cls <= 5 ? 1 : pm.cls;
      entry = PHOTO_ROOF[cls]; p.roofPhoto = cls;
    }
    p.roof = roofColour(entry, p.roofPhoto ? pm.rgb : p.colour, env.albedoScale ?? 0.77, hash(seed, 8)); p.roofMat = ROOF[entry.mat];
    p.parapet = kind === 0 ? Math.min(1.4, Math.max(p.clutter > 0.15 ? Math.min(p.clutter, 1.2) : 0, style.parapet[name] ?? 0.3)) : 0;
    p.front = -1; p.doorS = -100; p.gs = 0; p.gw = 0; p.flags = 0;
  }
  // Which way it faces: the long side of the main part nearest a street; the door and the garage on that side.
  const U = [Math.cos(m.yaw), -Math.sin(m.yaw)], V = [-Math.sin(m.yaw), -Math.cos(m.yaw)];
  const st = env.streets?.nearest(m.x, m.z);
  let side = hash(seed, 9) < 0.5 ? -1 : 1, across = true;
  if (st && st[2] > 1) {
    const dv = (st[0] - m.x) * V[0] + (st[1] - m.z) * V[1], du = (st[0] - m.x) * U[0] + (st[1] - m.z) * U[1];
    across = Math.abs(dv) * 1.6 > Math.abs(du) || arch === 0;        // houses show a long side to the street
    side = (across ? dv : du) < 0 ? -1 : 1;
  }
  if (hangar) { side = -side; if (m.roofKind === 1 && m.hw > 14) across = false; }        // its back is to the road; a gabled hall opens at its end
  m.front = across ? (side < 0 ? 0 : 2) : (side < 0 ? 3 : 1);
  g.street = st;
  const len = 2 * (across ? m.hl : m.hw);
  if (arch === 0) {
    m.flags = (hash(seed, 10) < style.shutters ? 1 : 0) | (hash(seed, 11) < style.colonialPanes ? 2 : 0);
    for (const p of g.parts) p.flags = m.flags;
    if (len >= 11 && hash(seed, 12) < style.attachedGarage) {
      m.gw = len >= 14.5 && hash(seed, 13) < 0.6 ? 4.9 : 2.7; m.gs = hash(seed, 14) < 0.5 ? 0.7 : len - 0.7 - m.gw; m.flags |= 4;
      const lo = m.gs < len / 2 ? m.gs + m.gw + 1.2 : 1.2, hi = m.gs < len / 2 ? len - 1.2 : m.gs - 1.2;
      m.doorS = lo + (hi - lo) * (0.3 + 0.4 * hash(seed, 15));
    } else m.doorS = len * (0.3 + 0.4 * hash(seed, 15));
  } else if (arch === 1) {
    m.gw = Math.min(len - 0.8, len > 6.5 ? 4.9 : 2.7); if (m.gw >= 2.2) { m.gs = (len - m.gw) / 2; m.flags |= 4; }
  } else if (arch === 2 || arch === 6 || arch === 7) m.doorS = arch === 7 ? len / 2 : len * (0.35 + 0.3 * hash(seed, 15));
  for (const p of g.parts) p.flags |= hangar ? HANGAR : bits;
  return g;
}

/**
 * The building's era and its facade habits, as record flag bits (buildings-wgsl.js facade): era << 3 (0 pre-war, 1
 * post-war, 2 since about 1975), window group << 5 (0 single, 1 paired, 2 ganged three, 3 ribbon), 128 stone sills and
 * lintels (brick), 256 a cornice, 512 window air conditioners.
 * INFERRED: the data has no year built, but the lidar's roof does say something. Steep gables on small two-storey
 * plans are the region's pre-war colonials and capes; low-pitched, long one-storey plans its 1950s-60s ranches; big
 * two-storey plans its post-1980 houses (Virginia and Lee McAlester, A Field Guide to American Houses, 2nd ed. 2013:
 * the pitch and plan of each style). A curtain wall is modern, a flat-roofed brick block of under seven storeys most
 * often pre-war in the White Plains and Port Chester cores. The rest is the building's seed, weighted by these.
 */
export function eraOf(g, arch, mat, seed) {
  const m = g.main, pitch = m.kind !== 0 ? Math.max(0, m.ridge - m.eave) / Math.max(1, m.kind === 3 ? 2 * m.hw : m.hw) : 0;
  const plan = 4 * m.hl * m.hw, aspect = Math.max(m.hl, m.hw) / Math.max(0.5, Math.min(m.hl, m.hw));
  const r = hash(seed, 70), r2 = hash(seed, 71), r3 = hash(seed, 72);
  const choose = (w) => (r < w[0] ? 0 : r < w[0] + w[1] ? 1 : 2);
  let era;
  if (arch === 0 || arch === 1) {
    if (pitch >= 0.75 || (m.eave > 5 && pitch >= 0.6 && plan < 120)) era = choose([0.65, 0.25]);
    else if (m.kind !== 0 && pitch < 0.5 && m.eave < 4.3 && aspect > 1.5) era = choose([0.05, 0.8]);
    else if (plan > 180 && m.eave > 5) era = choose([0.1, 0.2]);
    else era = choose([0.25, 0.45]);
  } else if (mat === "curtain") era = 2;
  else if (arch === 2) era = mat === "brick" ? (g.h < 22 ? choose([0.55, 0.35]) : choose([0.15, 0.6])) : choose([0.1, 0.4]);
  else if (mat === "panel") era = choose([0.05, 0.6]);
  else if (mat === "brick") era = choose([0.4, 0.4]);
  else era = choose([0.15, 0.45]);
  const pickG = (w) => (r2 < w[0] ? 1 : r2 < w[0] + w[1] ? 2 : r2 < w[0] + w[1] + w[2] ? 3 : 0);    // paired, ganged, ribbon
  const G = arch === 0 ? [[0.15, 0, 0], [0.2, 0.45, 0], [0.35, 0.15, 0]][era]
    : arch === 2 ? [[0.35, 0, 0], [0.3, 0.05, 0.15], [0.3, 0.05, 0.05]][era]
    : arch === 3 || arch === 6 ? [[0.3, 0, 0], [0.1, 0.1, 0.5], [0.1, 0, 0.3]][era]
    : [0, 0, 0];
  const group = pickG(G);
  const brick = mat === "brick";
  const dress = brick && (era === 0 || (era === 1 && r3 < 0.7));
  const cornice = arch >= 2 && m.kind === 0 && (brick && era === 0 ? r3 < 0.85 : r3 < 0.25);
  const ac = (arch === 2 && era < 2 && hash(seed, 73) < 0.8) || (arch === 6 && era < 2 && hash(seed, 73) < 0.3);
  return { era, bits: (era << 3) | (group << 5) | (dress ? 128 : 0) | (cornice ? 256 : 0) | (ac ? 512 : 0) };
}

export function writeInstance(p, rec, out, at) {
  out.set([p.x, p.y0, p.z, p.hl, p.hw, p.eaveH, p.ridgeH, p.yaw, p.roofKind, p.overhang, p.off, p.skirtD, rec, 0, p.klass, 0], at);
}
export function writeRecord(p, out, at) {
  const d = p.door.map((v) => Math.round(Math.sqrt(Math.min(1, v)) * 31));
  out.set([p.roof[0], p.roof[1], p.roof[2], p.g?.seed ?? p.rand, p.wall[0], p.wall[1], p.wall[2], p.wallMat, p.trim[0], p.trim[1], p.trim[2], p.roofMat,
    p.arch, p.floors, p.front, p.doorS, p.gs, p.gw, p.flags, d[0] + d[1] * 32 + d[2] * 1024], at);
}

const PORCH = CATALOGUE.porch(), PORCH_LED = CATALOGUE.porchLED(), WALL_LED = CATALOGUE.wallLED(), WALL_HPS = CATALOGUE.wallHPS();
/** Wall packs by archetype: share of faces with them, spacing along a face (m), share of buildings on LED. CHOSEN. */
const WALLPACK = { 3: { share: 0.4, step: 28, led: 0.6 }, 4: { share: 0.75, step: 20, led: 0.5 }, 5: { share: 0.85, step: 22, led: 0.45 }, 6: { share: 0.5, step: 26, led: 0.55 }, 2: { share: 0.3, step: 30, led: 0.6 } };
// ---- props ----
/** A point of the part's frame (u along, y above the datum, v across) in W. */
const at = (p, u, y, v) => { const c = Math.cos(p.yaw), s = Math.sin(p.yaw); return [p.x + c * u - s * v, p.y0 + y, p.z - s * u - c * v]; };
function box(out, pos, yaw, hx, hy, hz, kind, rec, size, colour = [0.5, 0.5, 0.5], tx = 1, tz = 1, tilt = 0) {
  out.push(pos[0], pos[1], pos[2], yaw, hx, hy, hz, tx, tz, kind, rec, size, colour[0], colour[1], colour[2], tilt);
}
/** A point s metres along wall `face` (the shader's convention: s runs along cross(up, normal)), `outd` metres out from it. */
function onFace(p, face, s, y, outd) {
  if (face === 0) return at(p, s - p.hl, y, -p.hw - outd);
  if (face === 2) return at(p, p.hl - s, y, p.hw + outd);
  if (face === 1) return at(p, p.hl + outd, y, s - p.hw);
  return at(p, -p.hl - outd, y, p.hw - s);
}
const faceYaw = (p, face) => p.yaw + [0, Math.PI / 2, Math.PI, -Math.PI / 2][face];     // a box whose x runs along the face, z into... out of it

/**
 * The props of one styled part, appended to `out` (BOX_FLOATS each); lamps (16 floats each, world/lamps.js) to `lamps`.
 * `rec` is the part's record index; `groundAt(x, z)` the drawn ground.
 */
export function propsFor(p, rec, style, groundAt, out, lamps) {
  const g = p.g, seed = g.seed, main = g.main === p, arch = p.arch, name = ARCH[arch];
  const area = 4 * p.hl * p.hw, pitched = p.roofKind !== 0;
  const slope = pitched ? (p.ridgeH - p.eaveH) / (p.roofKind === 3 ? 2 * p.hw : p.hw) : 0;
  const hs = (k) => hash(p.rand, k);
  if (arch === 0 && main) {
    // Chimney: on the ridge, a third of the way along.
    if (pitched && p.roofKind !== 3 && hash(seed, 20) < style.chimney) {
      const rl = p.roofKind === 2 ? Math.max(p.hl - p.hw, 0) : p.hl - 0.6, u = (hash(seed, 21) < 0.5 ? -1 : 1) * rl * (0.3 + 0.5 * hash(seed, 22));
      const brick = [[0.3, 0.13, 0.09], [0.24, 0.13, 0.1], [0.42, 0.4, 0.37]][Math.floor(hash(seed, 23) * 3)];
      box(out, at(p, u, p.ridgeH - 1.1, p.off * p.hw), p.yaw, 0.4, 2.0, 0.3, KIND.chimney, rec, 1.2, brick);
    }
    const f = p.front, len = f === 0 || f === 2 ? 2 * p.hl : 2 * p.hw, fy = faceYaw(p, f);
    if (p.doorS > 0) {
      const porch = hash(seed, 24) < style.porch, pw = porch ? Math.min(1.2 + 1.6 * hash(seed, 25), p.doorS - 0.3, len - p.doorS - 0.3) : 0.85, pd = porch ? 1.7 : 0.75;
      const drop = Math.min(p.skirtD, 1.6);
      box(out, onFace(p, f, p.doorS, -drop, pd / 2), fy, pw, drop, pd / 2, KIND.concrete, rec, 1.2);
      if (drop > 0.35) box(out, onFace(p, f, p.doorS, -drop, pd + 0.3), fy, 0.6, drop * 0.55, 0.3, KIND.concrete, rec, 0.8);     // steps
      if (porch) {
        box(out, onFace(p, f, p.doorS, 2.5, pd / 2 + 0.1), fy, pw + 0.2, 0.14, pd / 2 + 0.2, KIND.porchRoof, rec, 1.6, [0, 0, 0], 1, 1, -0.16);
        for (const e of [-1, 1]) box(out, onFace(p, f, p.doorS + e * (pw - 0.08), 0, pd - 0.1), fy, 0.065, 2.45, 0.065, KIND.trim, rec, 0.5);
      }
      const lp = onFace(p, f, p.doorS + 0.72, 1.85, 0.06);
      box(out, lp, fy, 0.06, 0.2, 0.06, KIND.lantern, rec, 0.35);
      // The lantern's lamp (luminaires.js porch: 600 lm, 2,700 K incandescent or 3,000 K LED, nothing behind the wall);
      // switch 2 + key: lamps.js lights the share of homes whose key is under the hour's share (evening more than late).
      if (lamps) {
        const n = onFace(p, f, p.doorS + 0.72, 1.85, 0.16), o = onFace(p, f, p.doorS + 0.72, 1.85, 1.16), L = hash(seed, 92) < 0.55 ? PORCH_LED : PORCH;
        lamps.push(n[0], n[1], n[2], 9, L.rgb[0], L.rgb[1], L.rgb[2], L.cd, o[0] - n[0], 0, o[2] - n[2], 0, L.kind, 0, 0, 2 + 0.999 * hash(seed, 91));
      }
    }
    // Dormers on the street side of a steep gable.
    if (p.roofKind === 1 && p.ridgeH - p.eaveH > 1.9 && p.off === 0 && (f === 0 || f === 2) && hash(seed, 26) < style.dormer) {
      const nd = p.hl > 6 ? 2 + (hash(seed, 27) < 0.4 ? 1 : 0) : 1, sg = f === 0 ? -1 : 1, hD = 1.25, vf = sg * p.hw * 0.78, yf = p.eaveH + slope * p.hw * 0.22, dv = hD / slope;
      for (let k = 0; k < nd; k++) {
        const u = (nd === 1 ? 0 : (k / (nd - 1) - 0.5) * 2 * (p.hl - 2.2));
        box(out, at(p, u, yf, vf - sg * dv / 2), p.yaw, 0.7, hD, dv / 2, KIND.dormer, rec, 1.5);
        box(out, at(p, u, yf + hD, vf - sg * (dv / 2 - 0.1)), p.yaw, 0.9, 0.55, dv / 2 + 0.15, KIND.porchRoof, rec, 1.5, [0, 0, 0], 0, 1);
      }
    }
    // Plumbing vent stacks (1-3, 1.5-3 in pipes through the slope away from the street, by the bathrooms) and, on
    // roofs without a ridge vent, square box vents near the ridge: what every pitched roof in the region carries.
    // INVENTED positions, seeded; counts CHOSEN (one stack per bathroom group).
    if (pitched && p.roofKind !== 3 && p.hl > 3) {
      const back = f === 0 ? 1 : f === 2 ? -1 : (hash(seed, 140) < 0.5 ? 1 : -1), sR = (p.ridgeH - p.eaveH) / p.hw;
      const yAt = (v) => p.ridgeH - sR * Math.abs(v - p.off * p.hw);
      const nStack = 1 + Math.floor(hash(seed, 141) * 2.4);
      for (let k = 0; k < nStack; k++) {
        const u = (hash(seed, 142 + k) - 0.5) * 2 * (p.hl - 1.2), v = back * p.hw * (0.25 + 0.4 * hash(seed, 145 + k));
        box(out, at(p, u, yAt(v) - 0.1, v), p.yaw, 0.045, 0.45, 0.045, KIND.plain, rec, 0.4, [0.05, 0.05, 0.05]);
      }
      if (hash(seed, 150) < 0.45) {
        const nb = 2 + Math.floor(hash(seed, 151) * 3);
        for (let k = 0; k < nb; k++) {
          const u = ((k + 0.5) / nb - 0.5) * 2 * (p.hl - 1.5), v = back * p.hw * 0.18;
          box(out, at(p, u, yAt(v) - 0.12, v), p.yaw, 0.3, 0.28, 0.3, KIND.plain, rec, 0.6, [0.07, 0.07, 0.075], 0.9, 0.9, -back * Math.atan(sR));
        }
      }
    }
    // Solar panels on the slope that faces most nearly south.
    if (p.roofKind === 1 && (hash(seed, 28) < style.solar || p.solarPhoto) && p.hl > 4) {
      const vz = -Math.cos(p.yaw), sg = vz > 0 ? 1 : -1;     // +v points south when its z is positive
      box(out, at(p, 0, p.eaveH + slope * p.hw * 0.5 + 0.05, sg * p.hw * 0.5), p.yaw, Math.min(p.hl - 1, 3), 0.05, Math.min(1.6, p.hw * 0.4 * Math.hypot(1, slope)), KIND.solar, rec, 1.5, [0, 0, 0], 1, 1, -sg * Math.atan(slope));
    }
    // Cars on the drive: in front of the garage door, or beside the door, nose to the house.
    if (hash(seed, 30) < style.cars.driveway) {
      const s0 = p.gw > 0 ? p.gs + p.gw / 2 : (p.doorS < len / 2 ? len - 1.6 : 1.6), ncar = 1 + (hash(seed, 31) < style.cars.second && (p.gw > 4 || p.gw === 0) ? 1 : 0);
      for (let k = 0; k < ncar; k++) car(out, onFace(p, f, s0 + (ncar === 2 ? (k - 0.5) * 2.7 : 0) + (hash(seed, 32 + k) - 0.5) * 0.4, 0, 4.2 + 2.5 * hash(seed, 34 + k)), fy + Math.PI / 2 + (hash(seed, 36 + k) - 0.5) * 0.08,
        style.cars.colours[Math.floor(hash(seed, 38 + k) * style.cars.colours.length)], rec, groundAt, hash(seed, 40 + k));
    }
  }
  if (!pitched && arch >= 2 && area > 50) {
    // A flat roof: parapets round the edge, plant on the deck.
    const ph = p.parapet, th = 0.14;
    if (ph > 0.12) {
      box(out, at(p, 0, p.eaveH, -p.hw + th), p.yaw, p.hl, ph, th, KIND.parapet, rec, 1.5);
      box(out, at(p, 0, p.eaveH, p.hw - th), p.yaw, p.hl, ph, th, KIND.parapet, rec, 1.5);
      box(out, at(p, p.hl - th, p.eaveH, 0), p.yaw, th, ph, p.hw - 2 * th, KIND.parapet, rec, 1.5);
      box(out, at(p, -p.hl + th, p.eaveH, 0), p.yaw, th, ph, p.hw - 2 * th, KIND.parapet, rec, 1.5);
    }
    rooftop(out, (a, b) => at(p, (a - 0.5) * 2 * Math.max(0, p.hl - 2.2), p.eaveH, (b - 0.5) * 2 * Math.max(0, p.hw - 2.2)), p.yaw, area, name, p.eaveH, rec, hs, p.wall, p.clutter);
  }
  // Wall packs on commercial walls (dusk to dawn): every WALLPACK[arch].step metres along a face that has them, under
  // the eave (at most 4.5 m up), aimed out; a building's packs are all the old glass refractor (HPS) or all LED.
  // CHOSEN shares and spacings (what such buildings carry in the region's commercial strips, not data).
  const wp = WALLPACK[arch];
  if (lamps && wp && main && area > 150) {
    const L = hash(seed, 93) < wp.led ? WALL_LED : WALL_HPS, y = Math.min(4.5, Math.max(2.8, p.eaveH - 0.6));
    for (let f = 0; f < 4; f++) {
      if (hash(seed, 94 + f) > wp.share) continue;
      const len = f === 0 || f === 2 ? 2 * p.hl : 2 * p.hw, n = Math.max(1, Math.floor(len / wp.step));
      for (let k = 0; k < n; k++) {
        const sAt = (k + 0.5) * len / n, q = onFace(p, f, sAt, y, 0.22), o = onFace(p, f, sAt, y, 1.22);
        lamps.push(q[0], q[1], q[2], 5 * y, L.rgb[0], L.rgb[1], L.rgb[2], L.cd, o[0] - q[0], 0, o[2] - q[2], 0, L.kind, 0, 0, 1 + 0.9 * hash(seed, 99));
      }
    }
  }
  if (p.flags & HANGAR && main) {
    // What stands proud of a hangar's sheet: the beam the doors hang from, their pockets' posts, a canopy over the small door; vans and cars beside them.
    const f = p.front, len = f === 0 || f === 2 ? 2 * p.hl : 2 * p.hw, fy = faceYaw(p, f), wallH = p.eaveH, door = hangarDoor(len, wallH);
    if (door) {
      const [s0, w, h] = door, c = p.wall.map((v) => v * 0.72);
      box(out, onFace(p, f, s0 + w / 2, h, 0.28), fy, w / 2 + 0.6, 0.55, 0.28, KIND.plain, rec, 1.4, c);
      for (const s of [s0 - 0.35, s0 + w + 0.35]) box(out, onFace(p, f, s, -0.2, 0.2), fy, 0.22, h + 0.2, 0.2, KIND.plain, rec, 1.0, c);
      const n = 2 + Math.floor(hash(seed, 160) * 4);
      for (let k = 0; k < n; k++) {
        const left = hash(seed, 161 + k) < 0.5, room = Math.max(3, s0 - 2), s = left ? 1.6 + room * hash(seed, 166 + k) : len - 1.6 - room * hash(seed, 166 + k);
        car(out, onFace(p, f, s + (k % 2) * 0.3, 0, 3.6 + 4.6 * (k >> 1)), fy + (k % 3 ? Math.PI / 2 : 0) + (hash(seed, 171 + k) - 0.5) * 0.12, style.cars.colours[Math.floor(hash(seed, 176 + k) * style.cars.colours.length)], rec, groundAt, hash(seed, 181 + k));
      }
    }
  }
  if (arch === 7 && main && hash(seed, 50) < style.steeple) {
    // A steeple at the gable end nearest the street (INVENTED: the data says only "a tall, steep, long hall").
    const f = p.front === 1 || p.front === 3 ? p.front : (hash(seed, 51) < 0.5 ? 1 : 3), su = f === 1 ? 1 : -1, hw = Math.min(2.2, p.hw * 0.45), top = p.ridgeH + 2.5 + 3 * hash(seed, 52);
    box(out, at(p, su * (p.hl - hw + 0.4), -p.skirtD, p.off * p.hw), p.yaw, hw, top + p.skirtD, hw, KIND.plain, rec, 3, p.wall);
    box(out, at(p, su * (p.hl - hw + 0.4), top, p.off * p.hw), p.yaw, hw + 0.2, 5 + 5 * hash(seed, 53), hw + 0.2, KIND.spire, rec, 3, [0, 0, 0], 0, 0);
  }
}

function car(out, pos, yaw, colour, rec, groundAt, r) {
  const gy = groundAt ? groundAt(pos[0], pos[2]) : pos[1];
  const c = Math.cos(yaw), s = Math.sin(yaw), L = 2.05 + 0.35 * r, tall = r > 0.55;             // a saloon, or an SUV / van
  const P = (dx, y) => [pos[0] + c * dx, gy + y, pos[2] - s * dx];
  box(out, P(0, 0), yaw, L - 0.1, 0.34, 0.86, KIND.carUnder, rec, 2.5);
  box(out, P(0, 0.2), yaw, L, tall ? 0.72 : 0.6, 0.9, KIND.carBody, rec, 2.5, colour, 0.97, 0.94);
  box(out, P(tall ? -0.25 : -0.15, tall ? 0.92 : 0.8), yaw, tall ? L * 0.72 : L * 0.56, tall ? 0.62 : 0.5, 0.84, KIND.carGlass, rec, 2.5, colour, tall ? 0.8 : 0.66, 0.86);
}

/** Rooftop plant on a flat deck: `pt(a, b)` maps the unit square to deck positions that are clear of the edge. */
function rooftop(out, pt, yaw, area, name, deckH, rec, hs, wall, clutter = 0) {
  // The lidar's clutter (bake/world_buildings.py: the 97th percentile of the deck's returns over its median) says how
  // tall the plant is: under 0.4 m a deck with vents only, over 1.2 m packaged rooftop units (RTUs, 1.2-2.2 m tall).
  // Without a measurement (0) the counts follow the area alone.
  const measured = clutter > 0.05, tall = measured ? Math.min(2.4, Math.max(0.9, clutter)) : 0;
  let n = name === "apartment" ? Math.min(6, Math.floor(area / 250)) : Math.min(14, Math.floor(area / 180));
  if (measured && clutter < 0.4) n = Math.min(n, 1);
  for (let k = 0; k < n; k++) {
    const big = measured ? clutter > 1.2 && hs(60 + k) < 0.7 : hs(60 + k) < 0.4;
    const hy = measured ? (big ? tall : Math.min(tall, 1.0)) * (0.8 + 0.2 * hs(64 + k)) : (big ? 1.5 : 1.0);
    box(out, pt(hs(61 + k * 3), hs(62 + k * 3)), yaw + (hs(63 + k * 3) < 0.5 ? 0 : Math.PI / 2), big ? 1.6 : 0.8, hy, big ? 1.0 : 0.7, KIND.hvac, rec, big ? 2.5 : 1.6);
  }
  if ((name === "industrial" || name === "retail") && area > 700) {
    const m = Math.min(10, Math.floor(Math.sqrt(area) / 9));
    for (let k = 0; k < m; k++) box(out, pt((k + 0.5) / m, 0.3 + 0.4 * (k % 2)), yaw, 0.7, 0.28, 1.3, KIND.skylight, rec, 1.5);
  }
  // Exhaust: mushroom fans and vent stacks (kitchens and bathrooms below; apartments have one per riser), a roof
  // hatch, and on bigger decks a dish or two. INVENTED positions, seeded; counts follow the deck area.
  const nv = Math.min(28, Math.floor(area / (name === "apartment" ? 45 : 90)));
  for (let k = 0; k < nv; k++) {
    const fan = hs(120 + k) < 0.45, q = pt(hs(121 + k * 2), hs(122 + k * 2));
    if (fan) box(out, q, yaw, 0.32, 0.45, 0.32, KIND.hvac, rec, 1.0);
    else box(out, q, yaw, 0.07, 0.35 + 0.5 * hs(123 + k), 0.07, KIND.plain, rec, 0.6, [0.1, 0.1, 0.1]);
  }
  if (area > 120) box(out, pt(0.15 + 0.2 * hs(200), 0.2 + 0.6 * hs(201)), yaw, 0.5, 0.35, 0.45, KIND.plain, rec, 1.2, [0.32, 0.3, 0.28]);
  if (area > 600 && hs(202) < 0.6) box(out, pt(0.8, 0.15 + 0.7 * hs(203)), yaw + 0.6, 0.45, 0.55, 0.06, KIND.plain, rec, 1.2, [0.62, 0.62, 0.6], 1, 1, 0.5);
  if ((name === "office" || name === "apartment") && deckH > 8 && area > 250) box(out, pt(0.5 + (hs(58) - 0.5) * 0.5, 0.5 + (hs(59) - 0.5) * 0.5), yaw, 1.8, 2.7, 1.4, KIND.plain, rec, 3, wall.map((v) => v * 0.8));
}

// ---- polygon footprints ----
/**
 * A polygon footprint as a mesh and props: walls (s along each edge), a flat deck, parapets along every edge, plant.
 * `poly`: { ring: [[x, z]...] counter-clockwise seen from above, base (lowest ground), top (deck y), tris: [i, j, k...] }.
 * Styled like a one-part building: `poly.p` must have been through styleBuilding (a part standing for the footprint).
 */
export function polyMesh(poly, rec, V, I) {
  const p = poly.p, ring = poly.ring, n = ring.length, y0 = p.y0, H = poly.top - y0;
  const v0 = V.length / 14;
  let k = v0;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) continue;
    const nx = (b[1] - a[1]) / len, nz = -(b[0] - a[0]) / len;
    // s runs along cross(up, n) = (nz, 0, -nx): from b to a.
    const quad = [[b, poly.base - 0.3, 0], [a, poly.base - 0.3, len], [a, poly.top, len], [b, poly.top, 0]];
    for (const [q, y, s] of quad) V.push(q[0], y, q[1], nx, 0, nz, s, y - y0, len, H, 0, 0, 0 | (p.front << 8), rec);
    I.push(k, k + 1, k + 2, k, k + 2, k + 3); k += 4;
  }
  const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]), x0 = Math.min(...xs), z0 = Math.min(...zs);
  for (const q of ring) V.push(q[0], poly.top, q[1], 0, 1, 0, q[0] - x0, q[1] - z0, 1, 1e6, 0, 0, KIND.roof, rec);
  for (const t of poly.tris) I.push(k + t);
}
export function polyProps(poly, rec, style, out) {
  const p = poly.p, ring = poly.ring, n = ring.length, name = ARCH[p.arch];
  const ph = p.parapet, th = 0.14;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    area += a[0] * b[1] - b[0] * a[1];
    if (len < 0.6 || ph < 0.12) continue;
    const nx = (b[1] - a[1]) / len, nz = -(b[0] - a[0]) / len, yaw = Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
    box(out, [(a[0] + b[0]) / 2 - nx * th, poly.top, (a[1] + b[1]) / 2 - nz * th], yaw, len / 2, ph, th, KIND.parapet, rec, 1.5);
  }
  area = Math.abs(area) / 2;
  const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const inside = (x, z) => { let c = false; for (let i = 0, j = n - 1; i < n; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  // Deck positions by rejection: a point and four points 2.5 m around it must be inside the outline.
  const pt = (a, b) => {
    for (let t = 0; t < 12; t++) {
      const x = x0 + (x1 - x0) * ((a + t * 0.618) % 1), z = z0 + (z1 - z0) * ((b + t * 0.381) % 1);
      if (inside(x, z) && inside(x + 2.5, z) && inside(x - 2.5, z) && inside(x, z + 2.5) && inside(x, z - 2.5)) return [x, poly.top, z];
    }
    return [0, -1e5, 0];
  };
  const e = [ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]];
  rooftop(out, pt, Math.atan2(-e[1], e[0]), area, name, poly.top - p.y0, rec, (k) => hash(p.rand, k), p.wall, p.clutter);
}

/** Boxes as polyProps wrote them (`n` numbers each: x, y, z, yaw, half sizes...), put in order of `size`-metre cells: { data, cells: [{ first,
 *  count, centre, radius }] }. A box with nowhere to stand (y = -100 km) is left out. Pure. */
export function cellsOf(boxes, n = BOX_FLOATS, size = 1024) {
  const by = new Map();
  for (let k = 0; k < boxes.length; k += n) {
    if (boxes[k + 1] < -9e4) continue;
    const key = Math.floor(boxes[k + 2] / size) * 4096 + Math.floor(boxes[k] / size), list = by.get(key);
    if (list) list.push(k); else by.set(key, [k]);
  }
  let first = 0; const cells = [], count = [...by.values()].reduce((s, l) => s + l.length, 0), data = new Float32Array(count * n);
  for (const key of [...by.keys()].sort((a, b) => a - b)) {
    const list = by.get(key), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    list.forEach((k, i) => {
      const reach = Math.hypot(boxes[k + 4], boxes[k + 5], boxes[k + 6]) * 2;
      for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], boxes[k + a] - reach); hi[a] = Math.max(hi[a], boxes[k + a] + reach); }
      for (let q = 0; q < n; q++) data[(first + i) * n + q] = boxes[k + q];
    });
    cells.push({ first, count: list.length, centre: lo.map((v, a) => (v + hi[a]) / 2), radius: Math.hypot(...lo.map((v, a) => hi[a] - v)) / 2 });
    first += list.length;
  }
  return { data, cells };
}
