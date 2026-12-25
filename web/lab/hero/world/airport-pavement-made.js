// The airport's pavement as numbers, before anything of it is on the graphics chip: signed distances, the runways' paint and
// the mesh's heights. All of it is a function of the records and the ground, so the worker that places the airport
// (data/objects.js objectsFrom) does it too, while the page makes the terrain.
import { encodeField, runwayPaint, unionDistance } from "../../../airport.js";
import { CLIP_S0 } from "../ground-at.js";
import { FIT } from "../fit.js";

export const MAX_RUNWAYS = 4;
/** The paint's texels: metres along and across the runway, the signed distance's band, the margin round the outline. */
export const PAINT_SPEC = { along: FIT.paint, across: 0.125, band: 1.0, margin: 2 };
/** (x, z) -> metres from the paved outline, negative on it, from the loader's field. */
export const sdfOf = (PV) => (x, z) => {
  const { field: f, w, h, texel, band } = PV;
  const fx = Math.min(w - 1.001, Math.max(0, (x - PV.x0) / texel)), fz = Math.min(h - 1.001, Math.max(0, (z - PV.z0) / texel));
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, a = j * w + i;
  return (((f[a] * (1 - u) + f[a + 1] * u) * (1 - v) + (f[a + w] * (1 - u) + f[a + w + 1] * u) * v) / 255 - 0.5) * 2 * band;
};
/** The runways drawn, longest first. */
export const drawnRunways = (data) => data.runways.slice().sort((a, b) => b.length - a.length).slice(0, MAX_RUNWAYS);

/** { apron, paints, grid } for createPavement. `data`: loadAirportData's. `maxTexels`: the graphics chip's largest texture. */
export function pavementNumbers(PV, data, groundAt, maxTexels) {
  const G = { x0: PV.x0, z0: PV.z0, texel: PV.texel, w: PV.w, h: PV.h }, aprons = data.pavements.filter((p) => p.kind === "apron");
  return {
    apron: aprons.length ? encodeField(unionDistance(aprons.map((p) => p.rings), G, PV.band), PV.band) : new Uint8Array(G.w * G.h).fill(255),
    paints: drawnRunways(data).map((r) => runwayPaint(r.polygons, r.length, r.width, PAINT_SPEC, maxTexels)),
    grid: pavementGrid(G, sdfOf(PV), groundAt),
  };
}

/** The heights of the pavement's mesh over the map grid G, as numbers: { CELL, mw, mh, H, near, need }. */
export function pavementGrid(G, sdfAt, groundAt) {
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
  return { CELL, mw, mh, H, near, need };
}

/** The pavement mesh's heights over the map grid G: { CELL, mw, mh, H, near, hAt(i, j), surfaceY(x, z) }. Pure. `grid`: pavementGrid's answer, when a worker has it already. */
export function pavementHeights(G, sdfAt, groundAt, grid = pavementGrid(G, sdfAt, groundAt)) {
  const { CELL, mw, mh, H, near, need } = grid;
  const hAt = (i, j) => { i = Math.min(mw - 1, Math.max(0, i)); j = Math.min(mh - 1, Math.max(0, j)); return need[j * mw + i] ? H[j * mw + i] : NaN; };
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

