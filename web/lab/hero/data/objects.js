// The hero prototype's objects as CPU data in the world frame W (./frame.js: x east, y metres above the ellipsoid,
// z = -north, flat): lidar trees, buildings, the airport's pavement, paint and lights, and the main roads.
// No WebGPU, no DOM: typed arrays and plain objects only. Runs in a browser and in node (fetch hooks).
//
// Where each thing comes from, and what the first flight page (web/render.js and web/layers/*, WebGL2, in the history until 24 December 2026) did with it:
//
//  TREES     world.json `objects` (bake/lidar.py, SIMOBJ1): one record per treetop found in the 1 m lidar canopy
//            height model of a 7.4 x 7.5 km window about HPN. MEASURED per tree: position (the canopy model's local
//            maximum), height (canopy model at the top, 0.25 m steps), crown radius (sqrt(area / pi) of its Voronoi
//            share of the canopy mask, clamped 1.5 to 12 m, 0.1 m steps), an evergreen flag (under 12 % ground returns
//            beneath the crown in the leaf-off flight) and the NAIP photo's mean colour under the crown. NOT measured:
//            species, trunk, crown shape. The flight page (layers/objects.js) gives each tree one of eight procedural
//            species forms (gfx/trees.js assignForm, from height, radius, the evergreen flag and NLCD), scaled to the
//            measured height and crown width, tinted by the photo colour, standing on the drawn 1" terrain mesh.
//            Beyond the window it DERIVES trees from the 15 m canopy grid (`canopy`); those are not in this module.
//  BUILDINGS world.json `buildings` (bake/wide.py, SIMBLD1) over the whole 28 km tile: FEMA/ORNL USA Structures
//            footprints plus every lidar building of the `objects` product that no footprint covers, regularised into
//            oriented rectangles (137k parts) or flat-roofed polygons (2.6k), heights and roof forms fitted to lidar.
//            The flight page draws ONLY this product when the manifest has it; the 4,352 buildings inside the
//            `objects` product are its fallback (already folded into the wide product) and are never drawn with it.
//            This module does the same: `buildings` is the wide product; the lidar ones come only with
//            `opts.lidarBuildings` (as `buildings.lidar`, for comparison: do not draw both).
//  AIRPORT   world.json `airport_surfaces` (bake/airport.py: FAA AIS Airport Mapping polygons) and NASR runways.
//            The flight page draws pavement as a MATERIAL in the ground shader, selected by a signed distance field of
//            the paved outline (web/airport.js pavementField): that field is replicated here as data. A triangulated
//            mesh of the individual pavement polygons, with their kinds, is given as well. Runway paint is
//            web/aids.js runwayMarkings rasterised by web/airport.js runwayPaint, as the page does. Lights are
//            web/aids.js runwayLights, the page's RAIL (layers/lights.js railLights) and PAPI units, with the page's
//            photometric intensities (gfx/photometry.js, candela at the circuit's full step).
//  ROADS     world.json `roads` (TIGER primary and secondary roads), with the page's drawn widths.
//
// Heights: every y is `groundAt(lat, lon)` (+ a documented lift), by default the bilinear 1" terrain tile (the
// physics surface, web/world.js parseTile). The flight page stands trees and buildings on its drawn 1" mesh (the same
// nodes, split into triangles) and NOT on the fine 1 m DEM it draws the ground with near the airport; a renderer
// that draws the fine DEM should pass its own `opts.groundAt` so objects meet the ground it draws.
import { bytes as early, json as earlyJson } from "../../../files.js";
import { toW, toGeo, setOrigin, makeFrame } from "./frame.js";
import { makeGroundAt } from "../ground-at.js";
import { prepareAsset } from "../../../gfx/jobs.js";
import { airportFromRunways, NO_TREES } from "./region.js";
import { parseTile } from "../../../world.js";
import { parseObjects, parseVectors, ROAD_CLASSES } from "../../../surroundings.js";
import { parseAirport, sceneXZ, pavementField, runwayPaint, taxiwayLines, PAVEMENT_FIELD, PAINT_FIELD, FIELD_MAX_TEXELS } from "../../../airport.js";
import { parseRunway, runwayMarkings, runwayLights, papiUnits, papiTransition, BRIGHTNESS, PAPI_UNIT, PAPI_TRANSITION_DEG } from "../../../aids.js";
import { triangulate, refine } from "../../../triangulate.js";
import { BEAMS, BEAM_ORDER, SYSTEMS, STEPS, FIXTURES, fixtureFor, PAPI_CONTOURS, PAPI_WHITE_OVER_RED } from "../../../gfx/photometry.js";

/** Linear albedos: aged asphalt (0.05-0.20), concrete (0.10-0.35) (Oke 1987, Boundary Layer Climates, Table 1.1), rubber, white traffic
 * paint (fresh reflects 0.6-0.8 of visible light; weathered) and FAA yellow (FED-STD-595 33538). CHOSEN inside the ranges. */
const ALBEDO = { asphalt: 0.12, concrete: 0.30, rubber: 0.035, white: 0.55, yellow: [0.42, 0.31, 0.07] };

const FT = 0.3048;

export const TREE_FLOATS = 8, RECT_FLOATS = 12, LIGHT_FLOATS = 8, AIM_FLOATS = 8;
export const ROOF_KINDS = ["flat", "gable", "hip", "shed"];
export const BUILDING_CLASSES = ["house", "other", "airport"];
export const PAVEMENT_KINDS = ["runway", "taxiway", "apron", "stopway"];
export const SURFACES = ["asphalt", "concrete"];          // 255 = not recorded
/** Light kind ids: the index here is float 7 of a light. 0 to 10 are what the flight page draws; 11 is an addition. */
export const LIGHT_KINDS = ["edge", "threshold", "runway end", "centreline", "touchdown zone", "approach", "approach threshold",
  "approach flasher", "REIL", "RAIL", "PAPI", "beacon"];

/** W as the `frame` web/airport.js expects (toNed, toGeodetic): its scene x, z are then W's x, z exactly. */
const FRAME = {
  toNed: (lat, lon, h = 0) => { const p = toW(lat, lon, h); return [-p[2], p[0], -h]; },
  toGeodetic: (north, east) => toGeo(east, -north),
};

// ---- Small pure functions that came from the first flight page's layer modules ------------------------------------------------

/** web/layers/buildings.js parseBuildings, verbatim in substance: a SIMBLD1 product to { header, rects, polygons }. */
export async function parseBuildings(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMBLD1\0") throw new Error("not a buildings product");
  const hl = dv.getUint32(8, true), zl = dv.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + hl)));
  if (16 + hl + zl !== buffer.byteLength) throw new Error("buildings product has the wrong length");
  const body = new Uint8Array(await new Response(new Blob([bytes.subarray(16 + hl)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (body.length !== header.rect_bytes + header.polygon_bytes) throw new Error("buildings product: body has the wrong length");
  const b = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const { south, west, north, east } = header.bounds, Q = header.q, [mLat, mLon] = header.metres_per_degree;
  const rects = [];
  let at = 0;
  for (let k = 0; k < header.rects; k++, at += 16) {
    const flags = body[at + 10];
    rects.push({ lat: south + b.getUint16(at, true) / Q * (north - south), lon: west + b.getUint16(at + 2, true) / Q * (east - west),
      length: b.getUint16(at + 4, true) * 0.1, width: b.getUint16(at + 6, true) * 0.1, angle: b.getUint16(at + 8, true) / 65536 * 2 * Math.PI,
      roof: flags & 3, klass: (flags >> 2) & 3, derived: !!(flags & 16), eave: body[at + 11] * 0.2, ridge: body[at + 12] * 0.2,
      colour: [body[at + 13], body[at + 14], body[at + 15]] });
  }
  if (at !== header.rect_bytes) throw new Error("buildings product: rectangles do not fill their section");
  const polygons = [];
  for (let k = 0; k < header.polygons; k++) {
    const lat0 = south + b.getUint16(at, true) / Q * (north - south), lon0 = west + b.getUint16(at + 2, true) / Q * (east - west);
    const n = body[at + 4], flags = body[at + 5], eave = body[at + 6] * 0.2, colour = [body[at + 7], body[at + 8], body[at + 9]];
    at += 10;
    const ring = [[lat0, lon0]];
    for (let v = 1; v < n; v++, at += 4) ring.push([lat0 + b.getInt16(at, true) * 0.25 / mLat, lon0 + b.getInt16(at + 2, true) * 0.25 / mLon]);
    polygons.push({ ring, klass: (flags >> 2) & 3, derived: !!(flags & 16), eave, colour });
  }
  if (at !== body.length) throw new Error("buildings product: records do not fill it");
  return { header, rects, polygons };
}

/** web/layers/lights.js railLights: the MALSR's five sequenced flashers, 1,600 to 2,400 ft out (UFC 3-535-01 3-5.3.3). */
function railLights(rw) {
  const out = [];
  rw.ends.forEach((e, k) => {
    if (e.approachLights !== "MALSR") return;
    for (let i = 0; i < 5; i++) {
      const x = e.threshold - (2400 - 200 * i) * FT;
      out.push({ kind: "RAIL", s: k === 0 ? x : rw.length - x, c: 0, seen: k === 0 ? { a: "white", b: null } : { a: null, b: "white" }, flash: { period: 0.5, phase: -i * 0.5 / 5 } });
    }
  });
  return out;
}
// web/layers/lights.js: linear chromaticities scaled to unit luminance; light centre heights above the ground (m).
const lum = (c) => c.map((x) => x / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]));
export const LIGHT_COLOURS = { white: lum([1.0, 0.82, 0.58]), green: lum([0.06, 1.0, 0.42]), red: lum([1.0, 0.035, 0.015]), yellow: lum([1.0, 0.55, 0.06]) };
const LIFT = { elevated: 0.35, flush: 0.05 };

// ---- Helpers -----------------------------------------------------------------------------------------------------

/** A stable number in [0, 1) from an integer (the product's record index): Knuth's multiplicative hash, its top 24 bits. */
const rand01 = (k) => (Math.imul(k + 1, 2654435761) >>> 8) / 16777216;

/**
 * Order `n` points (xs, zs in W) by square cell of `cell` metres, then by index. Returns { order: Uint32Array,
 * runs: [{ ix, iz, first, count }] }: cell (ix, iz) covers x in [ix, ix + 1) x cell and z likewise.
 */
function gridOrder(n, xs, zs, cell) {
  if (n >= 1 << 20) throw new Error("gridOrder: too many points for its key");
  const keys = new Float64Array(n);
  for (let k = 0; k < n; k++) keys[k] = ((Math.floor(zs[k] / cell) + 32768) * 65536 + Math.floor(xs[k] / cell) + 32768) * 1048576 + k;
  keys.sort();
  const order = new Uint32Array(n), runs = [];
  let last = -1;
  for (let s = 0; s < n; s++) {
    const cellKey = Math.floor(keys[s] / 1048576);
    order[s] = keys[s] - cellKey * 1048576;
    if (cellKey !== last) { runs.push({ ix: (cellKey % 65536) - 32768, iz: Math.floor(cellKey / 65536) - 32768, first: s, count: 0 }); last = cellKey; }
    runs[runs.length - 1].count++;
  }
  return { order, runs };
}
const emptyBounds = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
const grow = (b, x0, y0, z0, x1 = x0, y1 = y0, z1 = z0) => {
  if (x0 < b[0]) b[0] = x0; if (y0 < b[1]) b[1] = y0; if (z0 < b[2]) b[2] = z0;
  if (x1 > b[3]) b[3] = x1; if (y1 > b[4]) b[4] = y1; if (z1 > b[5]) b[5] = z1;
};
const union = (list) => { const b = emptyBounds(); for (const c of list) grow(b, c[0], c[1], c[2], c[3], c[4], c[5]); return b; };

async function sha256Hex(buffer) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- Trees -------------------------------------------------------------------------------------------------------

/**
 * Lidar trees as an instance buffer in W. Per tree (8 floats): x, y (base, on the ground), z, height m, crown radius m,
 * evergreen 0/1, a stable random 0..1, spare (0). Sorted into square chunks of `cell` metres.
 * Also `colour`: the NAIP photo's sRGB bytes under each crown (r, g, b per tree, same order), which the page tints foliage by.
 */
export function buildTrees(trees, groundAt, cell = 256) {
  const n = trees.count, xs = new Float64Array(n), zs = new Float64Array(n);
  for (let k = 0; k < n; k++) { const p = toW(trees.lat[k], trees.lon[k]); xs[k] = p[0]; zs[k] = p[2]; }
  const { order, runs } = gridOrder(n, xs, zs, cell);
  const instances = new Float32Array(n * TREE_FLOATS), colour = new Uint8Array(n * 3);
  let evergreen = 0;
  const chunks = runs.map((r) => {
    const b = emptyBounds();
    for (let s = r.first; s < r.first + r.count; s++) {
      const k = order[s], y = groundAt(trees.lat[k], trees.lon[k]), H = trees.height[k], R = trees.radius[k];
      instances.set([xs[k], y, zs[k], H, R, trees.evergreen[k], rand01(k), 0], s * TREE_FLOATS);
      colour.set(trees.colour.subarray(3 * k, 3 * k + 3), 3 * s);
      evergreen += trees.evergreen[k];
      grow(b, xs[k] - R, y, zs[k] - R, xs[k] + R, y + H, zs[k] + R);
    }
    return { first: r.first, count: r.count, bounds: b, cell: [r.ix, r.iz] };
  });
  return { count: n, floats: TREE_FLOATS, instances, colour, chunkSize: cell, chunks, bounds: union(chunks.map((c) => c.bounds)), evergreen,
    layout: "x, y (base on ground), z, height m, crown radius m, evergreen 0/1, random 0..1, spare" };
}

// ---- Buildings ---------------------------------------------------------------------------------------------------

/**
 * Walls and a flat roof for footprints, as one mesh. `items`: [{ ring: [[x, y, z]...] (W, y the ground under the vertex),
 * base, top (W heights), rgb, klass }]. Triangles wind counter-clockwise seen from outside (right-handed W).
 * Returns { positions, normals, flags (1 roof, 0 wall), colours (r, g, b sRGB, class), indices, ranges per item }.
 */
function extrude(items) {
  const P = [], N = [], F = [], C = [], I = [], ranges = [];
  const vert = (x, y, z, nx, ny, nz, roof, it) => { P.push(x, y, z); N.push(nx, ny, nz); F.push(roof); C.push(it.rgb[0], it.rgb[1], it.rgb[2], it.klass); return P.length / 3 - 1; };
  for (const it of items) {
    const firstIndex = I.length, b = emptyBounds();
    let g = it.ring;
    if (g.length > 3 && Math.hypot(g[0][0] - g.at(-1)[0], g[0][2] - g.at(-1)[2]) < 1e-6) g = g.slice(0, -1);
    // Orient the ring counter-clockwise in (x, z), so (dz, 0, -dx) is the outward normal of edge p -> q. (The flight
    // page orients it the other way with the same formula, so its polygon walls' normals point inwards; the check
    // script measures this module's against the footprints.)
    let area = 0;
    for (let i = 0; i < g.length; i++) { const p = g[i], q = g[(i + 1) % g.length]; area += p[0] * q[2] - q[0] * p[2]; }
    const ring = area > 0 ? g : [...g].reverse();
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[2] - p[2]);
      if (len < 0.05) continue;
      const nx = (q[2] - p[2]) / len, nz = -(q[0] - p[0]) / len;
      const a = vert(p[0], it.base, p[2], nx, 0, nz, 0, it), c = vert(q[0], it.base, q[2], nx, 0, nz, 0, it);
      const d = vert(q[0], it.top, q[2], nx, 0, nz, 0, it), e = vert(p[0], it.top, p[2], nx, 0, nz, 0, it);
      I.push(a, d, c, a, e, d);
    }
    const t = triangulate([ring.map((p) => [p[0], p[2]])]), first = P.length / 3;
    for (const p of ring) { vert(p[0], it.top, p[2], 0, 1, 0, 1, it); grow(b, p[0], it.base, p[2], p[0], it.top, p[2]); }
    for (let i = 0; i < t.triangles.length; i += 3) {
      const [ia, ib, ic] = [t.triangles[i], t.triangles[i + 1], t.triangles[i + 2]], A = ring[ia], B = ring[ib], Cc = ring[ic];
      // Up-facing: ((B - A) x (C - A)).y > 0 in right-handed W.
      const up = (B[2] - A[2]) * (Cc[0] - A[0]) - (B[0] - A[0]) * (Cc[2] - A[2]);
      if (up >= 0) I.push(first + ia, first + ib, first + ic); else I.push(first + ia, first + ic, first + ib);
    }
    ranges.push({ firstIndex, indexCount: I.length - firstIndex, bounds: b });
  }
  return { positions: new Float32Array(P), normals: new Float32Array(N), flags: new Uint8Array(F), colours: new Uint8Array(C), indices: new Uint32Array(I), ranges };
}

/**
 * The tile-wide buildings (SIMBLD1) in W.
 *  rects: instance buffer, 12 floats per rectangular part:
 *    0-2  centre x, ground y at the centre, centre z
 *    3-4  half-length (along the part's long axis u), half-width (v)
 *    5-6  eave height, ridge height, metres above float 1 (ridge == eave for flat)
 *    7    yaw, radians about +y, right-handed: u = (cos yaw, 0, -sin yaw) in W (0 = long axis along +x = east, pi/2 =
 *         along -z = north; the bake's "angle from east, counter-clockwise seen from above"), v = (-sin yaw, 0, -cos yaw).
 *         A local point (u, h, v) is at centre + u * U + h * Y + v * V. As a rotation of local (lx, ly, lz): R_y(yaw) with v = -lz.
 *    8    roof kind: 0 flat, 1 gable (ridge along u at v = 0), 2 hip (ridge along u, half-length max(0, hl - hw)),
 *         3 shed (one plane, eave at v = -hw, ridge at v = +hw)
 *    9    stable random 0..1
 *    10   class: 0 house, 1 other, 2 airport (bake/wide.py: over 500 m2 near a runway)
 *    11   skirt, m: how far below float 1 the walls must start to meet the lowest ground under the four corners (>= 0.3)
 *  `colours` (4 bytes per part, same order): the roof's NAIP sRGB r, g, b and 255 where height and roof are DERIVED from
 *  the occupancy class, 0 where lidar measured them.
 *  polygons: one mesh (extrude), sorted by chunk, with `chunks: [{ firstIndex, indexCount, bounds }]`.
 */
export function buildBuildings(parsed, groundAt, cell = 512) {
  const R = parsed.rects, n = R.length, xs = new Float64Array(n), zs = new Float64Array(n);
  for (let k = 0; k < n; k++) { const p = toW(R[k].lat, R[k].lon); xs[k] = p[0]; zs[k] = p[2]; }
  const { order, runs } = gridOrder(n, xs, zs, cell);
  const instances = new Float32Array(n * RECT_FLOATS), colours = new Uint8Array(n * 4);
  const roofs = [0, 0, 0, 0], classes = [0, 0, 0, 0];
  const chunks = runs.map((run) => {
    const b = emptyBounds();
    for (let s = run.first; s < run.first + run.count; s++) {
      const k = order[s], r = R[k], x = xs[k], z = zs[k], hl = r.length / 2, hw = r.width / 2, ca = Math.cos(r.angle), sa = Math.sin(r.angle);
      const y = groundAt(r.lat, r.lon);
      let lo = y;
      for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const [la, lo2] = toGeo(x + du * hl * ca - dv * hw * sa, z - (du * hl * sa + dv * hw * ca));
        lo = Math.min(lo, groundAt(la, lo2));
      }
      const eave = r.eave, ridge = Math.max(r.ridge, r.eave), skirt = y - lo + 0.3;
      instances.set([x, y, z, hl, hw, eave, ridge, r.angle, r.roof, rand01(k), r.klass, skirt], s * RECT_FLOATS);
      colours.set([r.colour[0], r.colour[1], r.colour[2], r.derived ? 255 : 0], s * 4);
      roofs[r.roof]++; classes[r.klass]++;
      const rad = Math.hypot(hl, hw);
      grow(b, x - rad, y - skirt, z - rad, x + rad, y + ridge, z + rad);
    }
    return { first: run.first, count: run.count, bounds: b, cell: [run.ix, run.iz] };
  });
  // Polygons: walls from 0.3 m below the lowest ground under the ring to the eave above the first vertex's ground (as the page).
  const polys = parsed.polygons.map((p, k) => {
    const ring = p.ring.map(([la, lo]) => toW(la, lo, groundAt(la, lo)));
    return { ring, base: Math.min(...ring.map((q) => q[1])) - 0.3, top: ring[0][1] + p.eave, rgb: p.colour, klass: p.klass, k };
  });
  const po = gridOrder(polys.length, Float64Array.from(polys, (p) => p.ring[0][0]), Float64Array.from(polys, (p) => p.ring[0][2]), cell);
  const mesh = extrude(Array.from(po.order, (k) => polys[k]));
  const polyChunks = po.runs.map((run) => {
    const rs = mesh.ranges.slice(run.first, run.first + run.count);
    return { firstIndex: rs[0].firstIndex, indexCount: rs.reduce((s, r) => s + r.indexCount, 0), bounds: union(rs.map((r) => r.bounds)), count: run.count, cell: [run.ix, run.iz] };
  });
  delete mesh.ranges;
  return {
    source: "buildings (bake/wide.py SIMBLD1): the product the flight page draws",
    rects: { count: n, floats: RECT_FLOATS, instances, colours, chunkSize: cell, chunks, bounds: union(chunks.map((c) => c.bounds)),
      roofs: Object.fromEntries(ROOF_KINDS.map((name, i) => [name, roofs[i]])), classes: Object.fromEntries(BUILDING_CLASSES.map((name, i) => [name, classes[i]])),
      layout: "centre x, ground y, centre z, half-length, half-width, eave m, ridge m, yaw rad, roof kind, random, class, skirt m" },
    polygons: { count: polys.length, ...mesh, vertexCount: mesh.positions.length / 3, chunkSize: cell, chunks: polyChunks, bounds: union(polyChunks.map((c) => c.bounds)),
      layout: "positions xyz, normals xyz, flags u8 (1 roof, 0 wall), colours u8 x 4 (roof sRGB r g b, class), indices u32; flat roofs" },
  };
}

/** The lidar window's own buildings (the page's fallback, superseded by the wide product), flat-roofed, as an extrude mesh. */
export function buildLidarBuildings(buildings, groundAt) {
  const mesh = extrude(buildings.map((b) => {
    const ring = b.ring.map(([la, lo]) => toW(la, lo, groundAt(la, lo)));
    const ys = ring.map((q) => q[1]);
    return { ring, base: Math.min(...ys) - 1, top: Math.max(...ys) + b.height, rgb: b.colour, klass: b.gable ? 1 : 0 };
  }));
  const bounds = union(mesh.ranges.map((r) => r.bounds));
  delete mesh.ranges;
  return { count: buildings.length, ...mesh, bounds, note: "superseded by `buildings` (the wide product holds these footprints): do not draw both. Colour byte 4: 1 where the lidar found a gable (drawn flat here at its ridge height)." };
}

// ---- Airport -----------------------------------------------------------------------------------------------------

/** A runway's frame in W: first end A, unit axis u (towards the second end), right-hand unit r, the W length and the model's. */
function runwayFrame(raw, rw) {
  const [A, B] = raw.ends.map((e) => toW(e.lat, e.lon));
  const len = Math.hypot(B[0] - A[0], B[2] - A[2]), ux = (B[0] - A[0]) / len, uz = (B[2] - A[2]) / len, k = len / rw.length;
  return {
    A, B, len, k, axis: [ux, 0, uz], right: [-uz, 0, ux],
    /** Runway-frame (s along from the first end, c to the right), metres as web/aids.js -> W [x, z]. */
    xz: (s, c) => [A[0] + ux * s * k - uz * c, A[2] + uz * s * k + ux * c],
  };
}

function buildPavements(model, raws, groundAt, { maxTexels, meshEdge }) {
  const outline = model.outline.map((poly) => poly.map((r) => r.map((ll) => sceneXZ(FRAME, ll))));
  const f = pavementField(outline, PAVEMENT_FIELD, maxTexels);
  const field = { field: f.bytes, w: f.grid.w, h: f.grid.h, x0: f.grid.x0, z0: f.grid.z0, texel: f.grid.texel, band: f.band,
    encoding: "u8, row-major, row = z index: texel (col, row) is centred on W x = x0 + col * texel, z = z0 + row * texel. value = 127.5 + 127.5 * d / band, d = signed distance in metres to the edge of the paved outline (negative on pavement), clamped to +-band. Sample bilinearly; d = (v / 255 - 0.5) * 2 * band." };
  // The individual polygons, so the renderer knows runway from taxiway from apron. They overlap where they meet (a runway
  // and the taxiways that cross it): triangles are ordered apron, stopway, taxiway, runway, to be drawn in that order.
  const surfaceOf = new Map(raws.map((r) => [r.id, /^ASPH/.test(r.surface ?? "") ? 0 : /^CONC/.test(r.surface ?? "") ? 1 : 255]));
  const P = [], K = [], S = [], I = [], ranges = [], count = {};
  for (const kind of ["apron", "stopway", "taxiway", "runway"]) {
    const first = I.length;
    for (const p of model.pavements) {
      if (p.kind !== kind) continue;
      count[kind] = (count[kind] ?? 0) + 1;
      const rings = p.rings.map((r) => r.map((ll) => sceneXZ(FRAME, ll))).map((r) => (r.length > 3 && Math.hypot(r[0][0] - r.at(-1)[0], r[0][1] - r.at(-1)[1]) < 1e-6 ? r.slice(0, -1) : r));
      const t = refine(triangulate(rings), meshEdge), base = P.length / 3;
      for (const [x, z] of t.points) { const [la, lo] = toGeo(x, z); P.push(x, groundAt(la, lo), z); K.push(PAVEMENT_KINDS.indexOf(kind)); S.push(kind === "runway" ? surfaceOf.get(p.name) ?? 255 : 255); }
      for (let i = 0; i < t.triangles.length; i += 3) {
        const [a, b, c] = [t.triangles[i], t.triangles[i + 1], t.triangles[i + 2]], A = t.points[a], B = t.points[b], C = t.points[c];
        const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]);
        if (up >= 0) I.push(base + a, base + b, base + c); else I.push(base + a, base + c, base + b);
      }
    }
    ranges.push({ kind, firstIndex: first, indexCount: I.length - first });
  }
  const mesh = { positions: new Float32Array(P), kinds: new Uint8Array(K), surfaces: new Uint8Array(S), indices: new Uint32Array(I), ranges, polygons: count,
    vertexCount: P.length / 3, maxEdge: meshEdge,
    layout: "positions xyz on the ground; kinds u8 (PAVEMENT_KINDS index); surfaces u8 (0 asphalt, 1 concrete, 255 not recorded: only NASR runways carry a surface); indices u32, counter-clockwise seen from above" };
  return { ...field, mesh };
}

function buildMarkings(model, raws, groundAt, { maxTexels, paintSpec }) {
  const runways = raws.map((raw) => {
    const rw = parseRunway(raw), fr = runwayFrame(raw, rw), polys = runwayMarkings(rw);
    const p = paintSpec && runwayPaint(polys, rw.length, rw.width, paintSpec, maxTexels);   // null: the drawn pavement makes its own (world/airport-pavement-made.js)
    const paint = p && new Uint8Array(p.w * p.h), sdf = p && new Uint8Array(p.w * p.h);
    if (p) for (let i = 0; i < paint.length; i++) { sdf[i] = p.bytes[2 * i]; paint[i] = p.bytes[2 * i + 1]; }
    const at = (s, c) => { const [x, z] = fr.xz(s, c), [la, lo] = toGeo(x, z); return [x, groundAt(la, lo), z]; };
    const kinds = {};
    for (const m of polys) kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
    return {
      id: raw.id, centreW: at(rw.length / 2, 0), bearing: rw.bearing, length: rw.length, width: rw.width,
      ...(p && { paint, sdf, w: p.w, h: p.h, metresPerTexelAlong: p.ds, metresPerTexelAcross: p.dc, s0: p.s0, c0: p.c0, sdfBand: p.band }),
      // Texel (col, row) is centred on runway-frame s = s0 + col * metresPerTexelAlong, c = c0 + row * metresPerTexelAcross;
      // W x, z = originW + axisW * s * scale + rightW * c.
      originW: at(0, 0), axisW: fr.axis, rightW: fr.right, scale: fr.k,
      ends: rw.ends.map((e, k) => ({ id: e.id, category: e.category, displaced: e.threshold, endW: at(k === 0 ? 0 : rw.length, 0), thresholdW: at(k === 0 ? e.threshold : rw.length - e.threshold, 0) })),
      surface: raw.surface ?? null, polygons: polys, kinds, notDrawn: rw.notDrawn,
    };
  });
  // Taxiway paint: polylines on the ground, cut to 3 m pieces and moved sideways by their offset, as layers/airport.js lineRibbons.
  const taxiways = taxiwayLines(model, FRAME).map((l) => {
    const Q = [];
    for (let k = 0; k + 1 < l.points.length; k++) {
      const a = l.points[k], b = l.points[k + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let t = 0; t < n; t++) Q.push([a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n]);
    }
    Q.push(l.points.at(-1));
    const points = new Float32Array(Q.length * 3);
    Q.forEach((q, k) => {
      const a = Q[Math.max(k - 1, 0)], b = Q[Math.min(k + 1, Q.length - 1)], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const x = q[0] - (b[1] - a[1]) / len * l.offset, z = q[1] + (b[0] - a[0]) / len * l.offset, [la, lo] = toGeo(x, z);
      points.set([x, groundAt(la, lo), z], 3 * k);
    });
    return { kind: l.kind, width: l.width, dash: l.dash, colour: ALBEDO.yellow, points };
  });
  return { runways, taxiways,
    paintEncoding: "per runway: `paint` u8 coverage of white paint in the texel (0..255, 4 x 4 box samples), `sdf` u8 = 127.5 + 127.5 * d / sdfBand (d metres to the nearest paint edge, negative in paint); both w x h, row-major, row = across index",
    taxiwayNote: "all yellow (linear albedo `colour`); width in metres; dash null or [on, period] metres along the line; points xyz in W. Hold lines run 6 m past the taxiway edges: clip them with the pavement field as the page does.",
    whiteAlbedo: ALBEDO.white };
}

function buildLights(airport, raws, groundAt, product, wantBeacon) {
  const L = [], A = [], papi = [], byKind = {};
  const push = (kind, pos, colour, cd, dir, beam, toe, system, flash) => {
    L.push(pos[0], pos[1], pos[2], colour[0], colour[1], colour[2], cd, LIGHT_KINDS.indexOf(kind));
    A.push(dir[0], dir[1], dir[2], BEAM_ORDER.indexOf(beam), toe, SYSTEMS.indexOf(system), flash?.period ?? 0, flash?.phase ?? 0);
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    return L.length / LIGHT_FLOATS - 1;
  };
  for (const raw of raws) {
    const rw = parseRunway(raw), fr = runwayFrame(raw, rw);
    const at = (s, c, lift) => { const [x, z] = fr.xz(s, c), [la, lo] = toGeo(x, z); return [x, groundAt(la, lo) + lift, z]; };
    for (const l of [...runwayLights(rw), ...railLights(rw)]) {
      const kind = l.kind === "threshold" && l.brightness === BRIGHTNESS.approach ? "approach threshold" : l.kind;
      const fx = fixtureFor(kind, rw.edgeLights ?? "MED");
      const pos = at(l.s, l.c, kind === "centreline" || kind === "touchdown zone" ? LIFT.flush : LIFT.elevated);
      const side = kind === "edge" || kind === "touchdown zone" ? Math.sign(l.c) : 0;
      // One entry per direction the fixture shines in. `seen.a` is what an eye on the first end's side sees: that
      // face points along -axis; `seen.b` along +axis. (layers/lights.js VS: fromA, face, lat.)
      for (const [name, sigma] of [[l.seen.a, -1], [l.seen.b, 1]]) {
        const cd = name ? fx.cd[name] ?? 0 : 0;
        if (!(cd > 0)) continue;
        push(kind, pos, LIGHT_COLOURS[name], cd, fr.axis.map((v) => v * sigma), fx.beam, sigma * (side ? -side : 1), fx.system, l.flash);
      }
    }
    // PAPI (layers/lights.js placePapi with W's vertical): a unit's light leaves its front face at lens height.
    rw.ends.forEach((end, k) => {
      const units = papiUnits(rw, k);
      if (!units.length) return;
      const out = fr.axis.map((v) => (k === 0 ? -v : v)), up = [0, 1, 0];
      papi.push({ runway: raw.id, end: end.id, side: end.papi.side, angle: end.papi.angle, tch: end.papi.tch, units: units.map((u, i) => {
        const base = at(u.s, u.c, 0), pos = [base[0] + out[0] * PAPI_UNIT.length / 2, base[1] + PAPI_UNIT.lens, base[2] + out[2] * PAPI_UNIT.length / 2];
        const light = push("PAPI", pos, LIGHT_COLOURS.white, FIXTURES.PAPI.cd.white, out, "given", 1, "papi", null);
        return { light, index: i, base, pos, out, up, aim: u.aim };
      }) });
    });
  }
  // The rotating beacon: NOT drawn by the flight page. Its position is the FAA's (airport product `beacon`), NASR says
  // white-green; height and intensity are CHOSEN (a 15 m tower; 50,000 cd white, 7,500 cd green effective), 12 rpm.
  const beacon = [];
  if (wantBeacon) for (const [lat, lon] of product ? parseBeacon(product) : []) {
    const pos = toW(lat, lon, groundAt(lat, lon) + 15);
    beacon.push({ pos, lens: airport.beacon?.lens?.code ?? null, lights: [
      push("beacon", pos, LIGHT_COLOURS.white, 50000, [0, 0, 0], "omni", 1, "flasher", { period: 5, phase: 0 }),
      push("beacon", pos, LIGHT_COLOURS.green, 7500, [0, 0, 0], "omni", 1, "flasher", { period: 5, phase: 2.5 })] });
  }
  return {
    count: L.length / LIGHT_FLOATS, floats: LIGHT_FLOATS, lights: new Float32Array(L), aim: new Float32Array(A), byKind, papi, beacon,
    kinds: LIGHT_KINDS,
    layout: "lights: x, y, z, r, g, b (linear, unit luminance), intensity cd at the circuit's full step in the main beam, kind id. aim (same index): dir x, y, z (unit, horizontal: the fixture shines into the half-space dot(eye - pos, dir) > 0 and is dark behind; 0,0,0 = all round), beam id, toe (+-1), system id, flash period s (0 steady), flash phase s",
    beams: BEAM_ORDER.map((name) => ({ name, ...BEAMS[name] })), systems: SYSTEMS, steps: STEPS, colours: LIGHT_COLOURS,
    papiRule: { transitionDeg: PAPI_TRANSITION_DEG, transitionEdgeDeg: papiTransition(10), edgeAzimuthDeg: 10, whiteOverRed: PAPI_WHITE_OVER_RED, redCd: FIXTURES.PAPI.cd.red, whiteCd: FIXTURES.PAPI.cd.white, contours: PAPI_CONTOURS, housing: PAPI_UNIT,
      rule: "d = eye - unit.pos; el = atan2(dot(d, up), horizontal |d|) in degrees; whiteness = clamp((el - unit.aim) / transition + 0.5, 0, 1): white above the unit's aim angle, red below; intensity by gfx/photometry.js papiIntensity(az, el - aim), white = whiteOverRed x red. The `lights` entry of a unit carries white at the beam centre." },
    notDrawnByThePage: ["taxiway edge lights (none in the data or the page)", "the beacon (kind 11 here is an addition)", "the wind indicators' lights"],
  };
}
const parseBeacon = (product) => (product.beacon ?? []).map(([dlon, dlat]) => [product.origin.lat + dlat * product.unit_deg, product.origin.lon + dlon * product.unit_deg]);

/** The FAA's named building footprints at the airport (product `buildings`: hangars, terminal), which the flight page does not use. W outlines, no heights. */
function airportFootprints(product, groundAt) {
  const o = product.origin, q = product.unit_deg;
  return (product.buildings ?? []).map((b) => ({ name: b.name ?? null, rings: b.rings.map((flat) => {
    const out = new Float32Array(flat.length / 2 * 3);
    for (let k = 0; k < flat.length; k += 2) { const lat = o.lat + flat[k + 1] * q, lon = o.lon + flat[k] * q; out.set(toW(lat, lon, groundAt(lat, lon)), k / 2 * 3); }
    return out;
  }) }));
}

// ---- Roads -------------------------------------------------------------------------------------------------------

/** Primary and secondary road centrelines on the ground, pieces of at most `step` metres. */
export function buildRoads(roads, groundAt, step = 30) {
  const lines = [];
  let km = 0;
  for (const f of roads.features) {
    const cls = ROAD_CLASSES[f.mtfcc];
    if (!cls) continue;
    for (const [start, n] of f.parts) {
      const pts = [];
      for (let k = start; k < start + n; k++) {
        const [la, lo] = roads.latLon(k), p = toW(la, lo);
        if (pts.length) {
          const a = pts.at(-1), d = Math.hypot(p[0] - a[0], p[2] - a[2]), m = Math.ceil(d / step);
          km += d / 1000;
          for (let t = 1; t < m; t++) pts.push([a[0] + (p[0] - a[0]) * t / m, 0, a[2] + (p[2] - a[2]) * t / m]);
        }
        pts.push(p);
      }
      const points = new Float32Array(pts.length * 3);
      pts.forEach((p, k) => { const [la, lo] = toGeo(p[0], p[2]); points.set([p[0], groundAt(la, lo), p[2]], 3 * k); });
      lines.push({ class: f.mtfcc, classIndex: cls.index, name: f.name ?? null, width: cls.width, colour: cls.colour, fade: cls.fade, points });
    }
  }
  return { count: lines.length, km, lines, note: "class S1100 primary (one carriageway per line, 14 m), S1200 secondary (8.5 m): widths, linear albedo `colour` and distance `fade` band are the flight page's (web/surroundings.js ROAD_CLASSES). points xyz in W." };
}

// ---- The loader ----------------------------------------------------------------------------------------------------

/**
 * Load and build everything. `base`: URL of web/world/ (with its trailing slash).
 * opts:
 *   fetchBytes(url) -> ArrayBuffer, fetchJson(url) -> object   (default: fetch)
 *   manifest, tile            already loaded world.json and parseTile() result, to skip those fetches
 *   groundAt(lat, lon) -> m   height above the ellipsoid of the ground the renderer draws (default: the 1" tile, bilinear)
 *   only                      e.g. ["trees", "airport"]: which of trees, buildings, airport, roads to build (default all)
 *   treeChunk (256), buildingChunk (512) metres; maxTexels (8192) for the pavement field and the paint
 *   paintSpec                 web/airport.js PAINT_FIELD overrides ({ along: 0.5, across: 0.25, band: 1, margin: 2 })
 *   pavementMeshEdge (12)     longest edge of the pavement mesh's triangles, m
 *   lidarBuildings (false)    also return the lidar window's own buildings as `buildings.lidar` (not for drawing with the rest)
 *   beacon (true)             add the airport beacon to the lights (the flight page has none)
 *   verify (true)             check each product against the manifest's sha256 when crypto.subtle exists
 * Returns { frame, ground, trees, buildings, airport: { id, pavements, markings, lights, footprints, windIndicators }, roads }.
 */
export async function loadHeroObjects(base, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? early;
  const fetchJson = opts.fetchJson ?? earlyJson;
  const want = (name) => !opts.only || opts.only.includes(name);
  const manifest = opts.manifest ?? await fetchJson(base + "world.json");
  const load = async (entry) => {
    const buffer = await fetchBytes(base + entry.file);
    if (opts.verify !== false && globalThis.crypto?.subtle && (await sha256Hex(buffer)) !== entry.sha256) throw new Error(entry.file + " does not match the hash in the world manifest");
    return buffer;
  };
  const need = (kind, on) => (on && manifest[kind] ? load(manifest[kind]) : Promise.resolve(null));
  const wantLidar = want("trees") || (want("buildings") && (opts.lidarBuildings || !manifest.buildings));
  const [tileBytes, objBytes, bldBytes, airBytes, roadBytes] = await Promise.all([
    opts.tile || opts.groundAt ? null : load(manifest.terrain), need("objects", wantLidar), need("buildings", want("buildings")),
    need("airport_surfaces", want("airport")), need("roads", want("roads"))]);
  const tile = opts.tile ?? (tileBytes ? parseTile(tileBytes) : null);
  const groundAt = opts.groundAt ?? ((lat, lon) => tile.ground(lat, lon).height);
  const out = { frame: "W (./frame.js): x east m, y m above the WGS-84 ellipsoid, z = -north m, flat about the airport's reference point",
    ground: opts.groundAt ? "opts.groundAt" : "1 arc-second terrain tile, bilinear (the physics surface)", trees: null, buildings: null, airport: null, roads: null };

  const objects = objBytes ? parseObjects(objBytes) : null;
  if (objects && want("trees")) {
    out.trees = buildTrees(objects.trees, groundAt, opts.treeChunk ?? 256);
    out.trees.window = manifest.objects.bounds;
  }
  if (want("trees")) out.trees ??= NO_TREES;
  if (want("buildings")) {
    if (!bldBytes && !objects?.buildings.length) out.buildings = buildBuildings({ header: {}, rects: [], polygons: [] }, groundAt);
    else if (bldBytes) {
      const parsed = await parseBuildings(bldBytes);
      // opts.isWater(x, z) (W): parts whose centre is in open water are dropped. The wide product has some in Rye
      // Lake's channel where the 0.6 m photograph shows only water (world notebook rounds W08 cluster2.jpg).
      let dropped = 0;
      if (opts.isWater) { const n = parsed.rects.length; parsed.rects = parsed.rects.filter((r) => { const p = toW(r.lat, r.lon); return !opts.isWater(p[0], p[2]); }); dropped = n - parsed.rects.length; }
      out.buildings = buildBuildings(parsed, groundAt, opts.buildingChunk ?? 512);
      out.buildings.droppedInWater = dropped;
    }
    else if (objects) out.buildings = { source: "objects (bake/lidar.py): the manifest has no wide product", rects: null, polygons: null };
    if (out.buildings && objects?.buildings.length && (opts.lidarBuildings || !bldBytes)) out.buildings.lidar = buildLidarBuildings(objects.buildings, groundAt);
  }
  if (want("airport") && manifest.airports?.length) {
    const product = airBytes ? JSON.parse(new TextDecoder().decode(airBytes)) : null;
    const airport = manifest.airports.find((a) => a.id === product?.airport) ?? manifest.airports[0];
    const model = product ? parseAirport(product) : airportFromRunways(airport, { toW, toGeo });
    const maxTexels = opts.maxTexels ?? FIELD_MAX_TEXELS;
    out.airport = {
      id: airport.id, name: airport.name, referenceW: toW(airport.lat, airport.lon, groundAt(airport.lat, airport.lon)),
      pavements: buildPavements(model, airport.runways, groundAt, { maxTexels, meshEdge: opts.pavementMeshEdge ?? 12 }),
      markings: buildMarkings(model, airport.runways, groundAt, { maxTexels, paintSpec: opts.paintSpec === null ? null : { ...PAINT_FIELD, ...opts.paintSpec } }),
      lights: buildLights(airport, airport.runways, groundAt, product, opts.beacon !== false),
      footprints: product ? airportFootprints(product, groundAt) : [],
      windIndicators: (product?.wind_indicators ?? []).map(([dlon, dlat, lighted]) => { const lat = product.origin.lat + dlat * product.unit_deg, lon = product.origin.lon + dlon * product.unit_deg; return { posW: toW(lat, lon, groundAt(lat, lon)), lighted }; }),
      runwayTone: product?.runway_tone ? { url: base + product.runway_tone.file, ...product.runway_tone } : null,
    };
  }
  if (roadBytes) out.roads = buildRoads(parseVectors(roadBytes), groundAt, opts.roadStep ?? 30);
  return out;
}

/** Is (x, z) in W open water? The water mask (NHD, shrunk where the 0.6 m photograph shows land); null without one. */
export const openWater = (WM) => (WM ? (x, z) => { const c = Math.round((x - WM.x0) / WM.dx), r = Math.round((z - WM.z0) / WM.dz); return c >= 0 && r >= 0 && c < WM.size && r < WM.size && WM.mask[r * WM.size + c] >= 160; } : null);
const PRODUCT = { trees: "objects", buildings: "buildings", roads: "roads", airport: "airport_surfaces" };
/**
 * Some of the region's objects (`only`: "trees", "buildings", "roads", "airport") made by a worker (gfx/jobkinds.js "objects") on the
 * ground and the water of `world` (loadHeroWorld's); without one, here. The airport comes with its pavement worked out
 * (world/airport-pavement-made.js); `maxTexture`: the graphics chip's largest.
 */
export async function loadPlaced(base, world, only, { maxTexture = 8192, ...opts }) {
  const { geoidAt, ...terrain } = world.terrain, W = only.includes("buildings") ? world.water : null, { manifest, frame } = world;
  const names = [...new Set(only.map((k) => PRODUCT[k]))].filter((k) => manifest[k]).map((k) => manifest[k].file);
  const files = Object.fromEntries(await Promise.all(names.map(async (f) => [f, await early(base + f)])));
  const input = { origin: [frame.lat0, frame.lon0], only, files, manifest, maxTexture, world: { terrain, fine: world.fine, water: W && { x0: W.x0, z0: W.z0, dx: W.dx, dz: W.dz, size: W.size, mask: W.mask } } };
  return await prepareAsset("objects", input, only[0]) ?? await loadHeroObjects(base, { ...opts, only, fetchBytes: async (u) => files[u.slice(base.length)] });
}
export async function objectsFrom({ origin, only, files, manifest, world, maxTexture }) {
  setOrigin(makeFrame(...origin));
  const ground = makeGroundAt(world), out = await loadHeroObjects("", { only, manifest, fetchBytes: async (u) => files[u], isWater: openWater(world.water), paintSpec: null,
    groundAt: (lat, lon) => { const [x, , z] = toW(lat, lon); return ground(x, z); } });
  const made = Object.fromEntries(only.map((k) => [k, out[k]])), A = made.airport;
  if (A?.pavements) {
    const { loadAirportData } = await import("../world/airport-data.js"), { pavementNumbers } = await import("../world/airport-pavement-made.js"), entry = manifest.airport_surfaces;
    const data = await loadAirportData({ objects: made, manifest, product: entry && JSON.parse(new TextDecoder().decode(files[entry.file])) });
    A.pavements.made = pavementNumbers(A.pavements, data, ground, maxTexture);
  }
  return made;
}
