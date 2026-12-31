// Leaf and needle spray atlases, drawn in code. One tile is one spray (a branchlet with its leaves) as the cards of
// grow.js carry it: the twig enters at the bottom centre (v = 0) and the spray fills the tile.
//
// Each leaf is drawn from its species' outline (pinnately lobed oak, palmate maple, serrate ovate beech and birch,
// the tulip tree's four-lobed truncate leaf; needles in fascicles, two-ranked or all round the shoot), on twigs laid
// out by the species' phyllotaxis (alternate or opposite), turned and foreshortened as leaves hang in three dimensions.
//
// Two RGBA8 layers per tile (the shader builds colour from the pigment model, so no colour is stored):
//   A: r shade (128 = x 1: per-leaf brightness, veins, leaves deeper in the spray darker)
//      g the leaf's own random number (its pigment state: each leaf turns on its own day)
//      b blade (255) or twig / petiole (0)
//      a opacity (mips keep the alpha-tested coverage: Castano 2010)
//   N: r, g tangent-space normal x, y (each leaf tilted, folded along its midrib)
//      b thinness (255 a single blade; lower on the midrib and where leaves overlap: less light comes through)
//      a the share of the texel that is twig, leaves or no leaves over it: what is left when they fall (a plain mean in the mips)
// Needs OffscreenCanvas (browser or worker). `paintAtlas(species[], size, tilesPerSpecies)`.
import { rng } from "./grow.js";

const TAU = Math.PI * 2;

/** Outline of a leaf in its own frame: base at (0, 0), tip at (0, 1), x across. Returns [[x, y], ...] (closed). */
export function leafOutline(leaf, R) {
  const pts = [];
  const mirror = (half) => { for (const p of half) pts.push(p); for (let k = half.length - 1; k >= 0; k--) if (Math.abs(half[k][0]) > 1e-4) pts.push([-half[k][0], half[k][1]]); };
  if (leaf.kind === "oak") {
    // Pinnate lobes either side of the midrib; red oaks end each lobe in bristle-tipped points, white oaks round them.
    const n = leaf.lobes, half = [[0, 0], [0.035, 0.02]], w = (y) => 0.36 * Math.pow(Math.sin(Math.PI * Math.pow(y, 0.85)), 0.6);
    for (let i = 0; i < n; i++) {
      const y0 = 0.1 + 0.72 * i / n, y1 = 0.1 + 0.72 * (i + 1) / n, ym = (y0 + y1) / 2 + 0.03, sin = 0.07 + 0.05 * R(), wm = w(ym) * (0.85 + 0.3 * R());
      half.push([sin, y0 + 0.01]);
      if (leaf.pointed) { half.push([wm * 0.72, ym - 0.035], [wm * 0.86, ym - 0.05], [wm * 0.84, ym - 0.005], [wm, ym + 0.045], [wm * 0.78, ym + 0.03], [wm * 0.7, ym + 0.075], [wm * 0.55, ym + 0.05]); }
      else { for (let a = 0; a <= 6; a++) { const t = a / 6 * Math.PI; half.push([sin + (wm - sin) * (0.5 - 0.5 * Math.cos(t * 1.0)) * (a < 4 ? 1 : 0.96) + 0, y0 + 0.02 + (y1 - y0) * (a / 6) * 0.95 + Math.sin(t) * 0.02]); } }
    }
    half.push([0.07, 0.83]);
    if (leaf.pointed) half.push([0.15, 0.86], [0.12, 0.9], [0.17, 0.95], [0.07, 0.94], [0, 1]); else half.push([0.13, 0.88], [0.12, 0.95], [0.05, 0.995], [0, 1]);
    mirror(half);
  } else if (leaf.kind === "maple") {
    // Palmate: lobes radiate from the petiole joint at (0, 0.22).
    const c = [0, 0.22], five = leaf.lobes >= 5, half = [[0, 0.17], [0.05, 0.13]];
    const lobes = five ? [[100, 0.42], [52, 0.66], [0, 0.78]] : [[78, 0.5], [0, 0.78]];
    const P = (deg, r) => [c[0] + Math.sin(deg * Math.PI / 180) * r, c[1] + Math.cos(deg * Math.PI / 180) * r];
    for (let k = 0; k < lobes.length; k++) {
      const [a, r] = lobes[k], last = k === lobes.length - 1;
      if (k === 0) half.push(P(a + 38, r * 0.45));
      half.push(P(a + 13, r * 0.62));
      if (leaf.serrate) half.push(P(a + 10, r * 0.72), P(a + 9, r * 0.68), P(a + 5, r * 0.86), P(a + 4.5, r * 0.82));
      else half.push(P(a + 11, r * 0.8), P(a + 6, r * 0.78));
      half.push(P(a, r));
      if (!last) {
        if (leaf.serrate) half.push(P(a - 4.5, r * 0.82), P(a - 5, r * 0.86), P(a - 9, r * 0.68), P(a - 10, r * 0.72));
        else half.push(P(a - 6, r * 0.78), P(a - 11, r * 0.8));
        half.push(P(a - 13, r * 0.62));
        const an = lobes[k + 1][0], sr = leaf.serrate ? 0.3 : 0.36;
        half.push(P((a + an) / 2 + 3, sr), P((a + an) / 2 - 3, sr));   // the sinus: V in red maple, a rounded U in sugar maple
      }
    }
    mirror(half);
  } else if (leaf.kind === "tulip") {
    mirror([[0, 0], [0.1, 0.02], [0.3, 0.06], [0.44, 0.2], [0.47, 0.33], [0.3, 0.44], [0.29, 0.52], [0.36, 0.62], [0.42, 0.82], [0.4, 0.93], [0.2, 0.88], [0, 0.8]]);
  } else {
    // Ovate / elliptic, with teeth.
    const asp = leaf.aspect ?? 0.5, teeth = leaf.serrate ? (leaf.veins ?? 8) * (leaf.serrate > 1 ? 2.5 : 1) : 0, half = [[0, 0]], N = 40;
    for (let i = 1; i < N; i++) {
      const y = i / N, w = asp / 2 * Math.pow(Math.sin(Math.PI * Math.pow(y, 0.72)), 0.9) * (y > 0.8 ? 1 - 0.35 * (y - 0.8) / 0.2 : 1);
      const tooth = teeth ? 0.016 * (((y * teeth) % 1) - 0.5) * (leaf.serrate > 1 ? 1.5 : 1) : 0;
      half.push([Math.max(0.004, w + tooth), y]);
    }
    half.push([0, 1]);
    mirror(half);
  }
  return pts;
}

function tracePath(ctx, pts) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]); ctx.closePath(); }

/**
 * How much of a spray's card its bare twigs cover. A leafless crown's branch area index (half the wood's surface over the ground under the
 * crown: trunk, limbs and twigs seen from one side) was measured at 0.5 to 1.8 for broadleaved trees, 1.0 for pedunculate oak (Deak
 * Sjoman, Hirons and Sjoman 2015, J. Environ. Qual., doi 10.2134/jeq2015.02.0069). The stems of grow.js alone make 0.05 to 0.3.
 */
export const BARE = 0.15;

/** What a twig in a crown gives back (red, green, blue): bark's 0.09, less the third that the twigs round it keep from the sun when it is low.
 *  Set so that bare woods stand to the grass beside them, through the film, as in a photograph from the air (Brookville, New York,
 *  17 January 2014): 0.3 to 0.5 of its red. The far woods (terrain.js woodBare) have the same tone, or a line shows where they take over. */
export const TWIG = [0.062, 0.056, 0.050];

/** Paint one tile. Returns { A: Uint8ClampedArray, N: Uint8ClampedArray } (size^2 RGBA each). */
function paintTile(sp, size, seed) {
  const R = rng(seed), Rt = rng(seed + 77), cT = new OffscreenCanvas(size, size), b = cT.getContext("2d", { willReadFrequently: true }), cA = new OffscreenCanvas(size, size), cN = new OffscreenCanvas(size, size);
  const a = cA.getContext("2d", { willReadFrequently: true }), n = cN.getContext("2d", { willReadFrequently: true });
  const [L, asp] = sp.spray, ppmY = size / L, ppmX = size / (L * asp);   // pixels per metre down and across the tile
  const X = (x) => size / 2 + x * ppmX, Y = (y) => size - y * ppmY;     // spray metres (x across from the centre, y up from the twig) -> pixels
  const leaf = sp.leaf, nrm = (x, y, b, al = 255) => `rgba(${Math.round(128 + 127 * x)},${Math.round(128 + 127 * y)},${b},${al / 255})`;
  const twigs = [];   // drawn after layout so that leaves lie over and under them
  const items = [];   // leaves / needles: { x, y, ang, len, depth }
  const line = (ctx, x0, y0, x1, y1, w, style) => { ctx.strokeStyle = style; ctx.lineWidth = w; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(X(x0), Y(y0)); ctx.lineTo(X(x1), Y(y1)); ctx.stroke(); };

  // ---- layout: a main twig with side twigs; nodes along them ----
  const needle = leaf.kind === "pine" || leaf.kind === "hemlock" || leaf.kind === "spruce";
  const node = needle ? (leaf.kind === "pine" ? 0.022 : leaf.len * 0.42) : leaf.len * (sp.opposite ? 0.62 : 0.36);
  function shoot(x, y, ang, len, order) {
    const seg = Math.max(3, Math.round(len / (L * 0.08))); let px = x, py = y, a0 = ang, phyl = R() < 0.5 ? 1 : -1, acc = node * (0.3 + 0.5 * R());
    for (let s = 0; s < seg; s++) {
      a0 += (R() - 0.5) * (needle ? 0.12 : 0.3) + (order === 0 ? -a0 * 0.2 : 0);
      if (leaf.kind === "spruce" && order > 0) a0 += (Math.sign(a0) * Math.PI - a0) * 0.22;   // branchlets turn to hang
      const d = len / seg, nx = px + Math.sin(a0) * d, ny = py + Math.cos(a0) * d;
      twigs.push([px, py, nx, ny, order]);
      for (acc += d; acc >= node; acc -= node) {
        const t = 1 - (acc - node) / d, lx = px + (nx - px) * t, ly = py + (ny - py) * t;
        const along = (s + t) / seg;
        if (needle && leaf.kind === "pine" && along < 0.3 && order === 0) continue;
        if (sp.opposite && !needle) { items.push({ x: lx, y: ly, ang: a0 + 0.95 + (R() - 0.5) * 0.5, twig: a0 }, { x: lx, y: ly, ang: a0 - 0.95 + (R() - 0.5) * 0.5, twig: a0 }); }
        else if (leaf.kind === "pine") { for (let q = 0; q < 5; q++) items.push({ x: lx, y: ly, ang: a0 + (R() - 0.5) * 2.3, twig: a0 }); }
        else if (leaf.kind === "hemlock") { items.push({ x: lx, y: ly, ang: a0 + 1.15 + (R() - 0.5) * 0.3, twig: a0 }, { x: lx, y: ly, ang: a0 - 1.15 + (R() - 0.5) * 0.3, twig: a0 }); if (R() < 0.3) items.push({ x: lx, y: ly, ang: a0 + (R() - 0.5), twig: a0, small: 1 }); }
        else if (leaf.kind === "spruce") { for (let q = 0; q < 3; q++) items.push({ x: lx, y: ly, ang: a0 + (R() - 0.5) * 2.6, twig: a0 }); }
        else { phyl = -phyl; items.push({ x: lx, y: ly, ang: a0 + phyl * (0.75 + 0.5 * R()) * (1 - 0.6 * along), twig: a0 }); }
      }
      // Side shoots.
      const want = needle ? (order === 0 ? 0.85 : order === 1 ? 0.6 : order === 2 ? 0.3 : 0) : (order === 0 ? 0.75 : order === 1 ? 0.4 : 0);
      if (s > 0 && s < seg - 1 && R() < want) { const side = (s % 2 ? 1 : -1) * (needle ? 0.75 + 0.3 * R() : 0.6 + 0.5 * R()); shoot(nx, ny, a0 + side, len * (1 - (s + 1) / seg) * (needle ? 0.85 : 0.75) + L * 0.12, order + 1); }
      px = nx; py = ny;
    }
    if (!needle) items.push({ x: px, y: py, ang: a0 + (R() - 0.5) * 0.4, twig: a0, tip: 1 });
  }
  shoot(0, 0, (R() - 0.5) * 0.2, L * (needle ? 0.86 : 0.8), 0);
  // A second and third shoot from the base fill the tile's lower corners (a spray is a fan of shoots).
  shoot(0, L * 0.06, 0.6 + 0.3 * R(), L * (needle ? 0.6 : 0.52), 1); shoot(0, L * 0.1, -0.6 - 0.3 * R(), L * (needle ? 0.6 : 0.52), 1);
  shoot(0, L * 0.03, 0.28 + 0.15 * R(), L * 0.7, 1); shoot(0, L * 0.05, -0.28 - 0.15 * R(), L * 0.7, 1);

  for (const [x0, y0, x1, y1, order] of twigs) {
    const w = Math.max(1.2, (needle ? 0.006 : 0.008) * ppmY * (order === 0 ? 1 : 0.65) * (leaf.kind === "pine" ? 1.6 : 1));
    line(a, x0, y0, x1, y1, w, "rgb(120,128,0)"); line(n, x0, y0, x1, y1, w, nrm(0, 0, 0, 80));
  }
  // The bare spray: the same twigs, and the finer ones no one sees under the leaves, until they fill the share a real crown asks (below).
  const share = () => { const d = b.getImageData(0, 0, size, size).data; let s = 0; for (let k = 3; k < d.length; k += 4) s += d[k]; return s / (255 * size * size); };
  if (!needle) {
    for (const [x0, y0, x1, y1, order] of twigs) line(b, x0, y0, x1, y1, Math.max(1, (order === 0 ? 0.008 : 0.005) * ppmY), "#fff");
    const nodes = twigs.slice(), fine = Math.max(0.8, 0.003 * ppmY);
    for (let round = 0; round < 60 && share() < BARE; round++) for (let q = 0; q < 24; q++) {
      const [x0, y0, x1, y1] = nodes[Math.floor(Rt() * nodes.length)], t = Rt(), side = Rt() < 0.5 ? 1 : -1;
      let px = x0 + (x1 - x0) * t, py = y0 + (y1 - y0) * t, ang = Math.atan2(x1 - x0, y1 - y0) + side * (0.5 + 0.6 * Rt()); const len = L * (0.06 + 0.12 * Rt());
      for (let s = 0; s < 3; s++) {
        const nx = px + Math.sin(ang) * len / 3, ny = py + Math.cos(ang) * len / 3;
        if (Math.abs(nx) > L * asp * 0.48 || ny < 0.02 * L || ny > 0.97 * L) break;
        line(b, px, py, nx, ny, fine, "#fff"); if (nodes.length < 400) nodes.push([px, py, nx, ny]); px = nx; py = ny; ang += (Rt() - 0.5) * 0.6 - ang * 0.08;
      }
    }
  }
  // ---- leaves ----
  // Draw order: random, so leaves overlap each other; the earlier ones lie deeper and are darker.
  for (let k = items.length - 1; k > 0; k--) { const j = Math.floor(R() * (k + 1)); [items[k], items[j]] = [items[j], items[k]]; }
  const outline = needle ? null : [0, 1, 2].map(() => leafOutline(leaf, R));
  items.forEach((it, k) => {
    const depth = k / Math.max(1, items.length - 1), id = Math.floor(R() * 256);
    if (needle) {
      const len = leaf.len * (it.small ? 0.6 : 0.85 + 0.3 * R()), w = Math.max(1.05, (leaf.kind === "pine" ? 0.0011 : 0.0022) * ppmY);
      const x1 = it.x + Math.sin(it.ang) * len, y1 = it.y + Math.cos(it.ang) * len, sh = Math.round(92 + 50 * depth + 30 * R());
      line(a, it.x, it.y, x1, y1, w, `rgb(${sh},${id},255)`);
      line(n, it.x, it.y, x1, y1, w, nrm(Math.cos(it.ang) * 0.5 * (R() - 0.5), 0.3 * (R() - 0.5), 200));
      return;
    }
    const len = leaf.len * (0.72 + 0.4 * R()) * (it.tip ? 1.05 : 1), pet = len * (leaf.kind === "maple" ? 0.5 : 0.14) * (0.7 + 0.6 * R());
    const fore = 0.55 + 0.45 * R(), curl = 0.75 + 0.25 * R();   // tilt about the midrib (narrower), and toward the eye (shorter)
    const bx = it.x + Math.sin(it.ang) * pet, by = it.y + Math.cos(it.ang) * pet;
    line(a, it.x, it.y, bx, by, Math.max(1, 0.0022 * ppmY), "rgb(135,128,0)"); line(n, it.x, it.y, bx, by, Math.max(1, 0.0022 * ppmY), nrm(0, 0, 0, 80));
    const droop = it.ang + (R() - 0.5) * 0.5, sh = Math.round(clamp8(96 + 44 * depth + 34 * (R() - 0.5)));
    const pts = outline[k % 3];
    for (const [ctx, isN] of [[a, false], [n, true]]) {
      ctx.save();
      ctx.translate(X(bx), Y(by)); ctx.scale(ppmX, -ppmY); ctx.rotate(-droop); ctx.scale(len * fore, len * curl);
      tracePath(ctx, pts);
      if (!isN) {
        // Shade: lighter toward the tip and the margin.
        const g = ctx.createLinearGradient(0, 0, 0, 1); g.addColorStop(0, `rgb(${sh - 14},${id},255)`); g.addColorStop(1, `rgb(${sh + 10},${id},255)`);
        ctx.fillStyle = g; ctx.fill();
      } else {
        // Normal: the leaf's tilt, plus a fold either side of the midrib (the blade is a shallow V).
        const tx = (R() - 0.5) * 0.7 + Math.sin(droop) * 0.2, ty = (R() - 0.5) * 0.7, f = 0.32, ax = Math.cos(droop), ay = Math.sin(droop);
        const g = ctx.createLinearGradient(-0.35, 0, 0.35, 0);
        g.addColorStop(0, nrm(tx - f * ax, ty + f * ay, 255)); g.addColorStop(0.47, nrm(tx - f * 0.35 * ax, ty + f * 0.35 * ay, 255));
        g.addColorStop(0.53, nrm(tx + f * 0.35 * ax, ty - f * 0.35 * ay, 255)); g.addColorStop(1, nrm(tx + f * ax, ty - f * ay, 255));
        ctx.fillStyle = g; ctx.fill();
      }
      // Veins: the midrib and laterals (pinnate; palmate leaves get a rib to each lobe).
      ctx.clip();
      ctx.lineCap = "round";
      const vein = (x0, y0, x1, y1, w) => { ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); };
      ctx.strokeStyle = isN ? "rgba(128,128,150,0.85)" : `rgb(${sh + 34},${id},255)`;
      const mw = Math.max(0.012, 1.1 / (len * ppmY));
      if (leaf.kind === "maple") { for (const d of (leaf.lobes >= 5 ? [-100, -52, 0, 52, 100] : [-78, 0, 78])) vein(0, 0.22, Math.sin(d * Math.PI / 180) * 0.7, 0.22 + Math.cos(d * Math.PI / 180) * 0.7, mw); vein(0, 0, 0, 0.22, mw); }
      else {
        vein(0, 0, 0, 1, mw);
        const nv = leaf.veins ?? (leaf.kind === "oak" ? leaf.lobes : 5);
        ctx.strokeStyle = isN ? "rgba(128,128,200,0.6)" : `rgb(${sh + 20},${id},255)`;
        for (let v = 0; v < nv; v++) { const y = 0.08 + 0.78 * (v + 0.5) / nv; vein(0, y, 0.5, y + 0.22, mw * 0.6); vein(0, y, -0.5, y + 0.22, mw * 0.6); }
      }
      ctx.restore();
    }
  });
  return { A: a.getImageData(0, 0, size, size).data, N: n.getImageData(0, 0, size, size).data, T: b.getImageData(0, 0, size, size).data };
}
const clamp8 = (x) => Math.min(255, Math.max(0, x));

/** Spread colour into transparent texels (so filtering and mips do not pull in black), keeping alpha. */
function dilate(d, size, rounds = 6) {
  const known = new Uint8Array(size * size); for (let k = 0; k < size * size; k++) known[k] = d[4 * k + 3] > 8 ? 1 : 0;
  let frontier = [];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const k = y * size + x; if (!known[k] && ((x > 0 && known[k - 1]) || (x < size - 1 && known[k + 1]) || (y > 0 && known[k - size]) || (y < size - 1 && known[k + size]))) frontier.push(k); }
  for (let r = 0; r < rounds && frontier.length; r++) {
    const next = [], vals = [];
    for (const k of frontier) {
      const x = k % size, y = (k - x) / size; let s0 = 0, s1 = 0, s2 = 0, c = 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue; const j = yy * size + xx; if (known[j]) { s0 += d[4 * j]; s1 += d[4 * j + 1]; s2 += d[4 * j + 2]; c++; } }
      vals.push(c ? [s0 / c, s1 / c, s2 / c] : null);
    }
    frontier.forEach((k, i) => { if (!vals[i]) return; d[4 * k] = vals[i][0]; d[4 * k + 1] = vals[i][1]; d[4 * k + 2] = vals[i][2]; known[k] = 2; });
    for (const k of frontier) { const x = k % size, y = (k - x) / size; for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue; const j = yy * size + xx; if (!known[j]) { known[j] = 3; next.push(j); } } }
    for (const j of next) known[j] = 0;
    frontier = next;
  }
  // What is still unknown takes the tile's mean, so the far mips are leaf-coloured.
  let m0 = 0, m1 = 0, m2 = 0, c = 0; for (let k = 0; k < size * size; k++) if (known[k]) { m0 += d[4 * k]; m1 += d[4 * k + 1]; m2 += d[4 * k + 2]; c++; }
  if (c) for (let k = 0; k < size * size; k++) if (!known[k]) { d[4 * k] = m0 / c; d[4 * k + 1] = m1 / c; d[4 * k + 2] = m2 / c; }
}

/** Mip chain of one tile pair; A's alpha is rescaled per level so the share passing the 0.5 test is kept. */
function mips(A, N, size) {
  const outA = [new Uint8Array(A)], outN = [new Uint8Array(N)];
  let cover = 0; for (let k = 3; k < A.length; k += 4) if (A[k] >= 128) cover++; cover /= size * size;
  let pa = outA[0], pn = outN[0];
  for (let s = size >> 1; s >= 2; s >>= 1) {
    const na = new Uint8Array(s * s * 4), nn = new Uint8Array(s * s * 4), s2 = s * 2, al = new Float32Array(s * s);
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const o = 4 * (y * s + x); let w = 0, c0 = 0, c1 = 0, c2 = 0, n0 = 0, n1 = 0, n2 = 0, n3 = 0, as = 0;
      for (let q = 0; q < 4; q++) { const j = 4 * ((2 * y + (q >> 1)) * s2 + 2 * x + (q & 1)), ww = pa[j + 3] + 1; w += ww; as += pa[j + 3]; c0 += pa[j] * ww; c1 += pa[j + 1] * ww; c2 += pa[j + 2] * ww; n0 += pn[j] * ww; n1 += pn[j + 1] * ww; n2 += pn[j + 2] * ww; n3 += pn[j + 3] / 4; }
      na[o] = c0 / w; na[o + 1] = c1 / w; na[o + 2] = c2 / w; al[y * s + x] = as / 4;
      nn[o] = n0 / w; nn[o + 1] = n1 / w; nn[o + 2] = n2 / w; nn[o + 3] = n3 + 0.5;
    }
    let lo = 0.25, hi = 16;
    for (let it = 0; it < 16; it++) { const m = Math.sqrt(lo * hi); let c = 0; for (let k = 0; k < al.length; k++) if (al[k] * m >= 127.5) c++; if (c / al.length < cover) lo = m; else hi = m; }
    const m = Math.sqrt(lo * hi); for (let k = 0; k < al.length; k++) na[4 * k + 3] = Math.min(255, al[k] * m);
    outA.push(na); outN.push(nn); pa = na; pn = nn;
  }
  return { A: outA, N: outN, cover };
}

/**
 * The atlas for a list of species: `tiles` painted tiles each (grow.js uses tile numbers 0..3: 2 and 3 are 0 and 1
 * mirrored, in the shader). Returns { size, tiles, layers, A[layer][mip], N[layer][mip], cover[layer] }.
 */
export function paintAtlas(speciesList, size = 512, tiles = 2) {
  const A = [], N = [], cover = [];
  speciesList.forEach((sp, s) => {
    for (let t = 0; t < tiles; t++) {
      const tile = paintTile(sp, size, 1000 + s * 97 + t * 13);
      dilate(tile.A, size); dilate(tile.N, size, 3);
      for (let k = 3; k < tile.N.length; k += 4) tile.N[k] = tile.T[k];
      const m = mips(tile.A, tile.N, size);
      A.push(m.A); N.push(m.N); cover.push(m.cover);
    }
  });
  return { size, tiles, layers: A.length, A, N, cover };
}
