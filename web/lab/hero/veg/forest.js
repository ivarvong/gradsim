// CPU-only geometry and texture generation, shared with the startup worker.
import { SPECIES, SPECIES_INDEX, BIOMES } from "./species.js";
import { growTree, supports } from "./grow.js";
import { paintAtlas } from "./atlas.js";

export const TILES = 2;

/** The forms grown for a biome: every canopy species forest-grown, the common ones also open-grown. */
export function formsFor(biome) {
  const B = BIOMES[biome], ids = new Set();
  for (const mix of Object.values(B.canopy)) for (const id of Object.keys(mix)) ids.add(id);
  for (const id of B.understory) ids.add(id);
  const forms = [];
  for (const id of ids) {
    const sp = SPECIES[SPECIES_INDEX[id]], small = sp.H < 8;
    forms.push({ species: SPECIES_INDEX[id], id, open: small ? 0.3 : 0, seed: forms.length + 1 });
    if (!small && !["tulip", "black-birch", "hemlock"].includes(id)) forms.push({ species: SPECIES_INDEX[id], id, open: 0.8, seed: forms.length + 1 });
    if (id === "shrub" || id === "dogwood") forms.push({ species: SPECIES_INDEX[id], id, open: 0.7, seed: forms.length + 101 });   // a second shape: no two shrubs alike
  }
  return forms;
}

/**
 * One worker's share of growForest: `share` k of `of` grows every of-th form; the last share paints the leaves instead. The forms are
 * grown from their own seeds, so they are the same whoever grows them. joinShares puts the shares together as growForest's answer.
 */
export function growShare({ share, of, ...o }) {
  const t0 = performance.now(), forms = formsFor(o.biome);
  if (share === of - 1) { const used = new Set(forms.map(f => f.species)), atlas = paintAtlas(SPECIES.filter((_, k) => used.has(k)), o.size, TILES); return { atlas, ms: performance.now() - t0 }; }
  const mine = forms.map((f, k) => ({ ...f, k })).filter((f) => f.k % (of - 1) === share);
  for (const f of mine) { f.mesh = growTree(SPECIES[f.species], f.seed, { open: f.open, clump: o.clump }); f.mesh.supports = supports(f.mesh, o.views ?? 6); }
  return { mine, ms: performance.now() - t0 };
}
export function joinShares(shares) {
  const forms = shares.flatMap((s) => s.mine ?? []).sort((a, b) => a.k - b.k).map(({ k, ...f }) => f), painted = shares.at(-1);
  return { forms, atlas: painted.atlas, growMs: Math.max(...shares.slice(0, -1).map((s) => s.ms)), atlasMs: painted.ms };
}

/** views: directions a side of the impostor atlas (impostor.js), for the outlines its polygons are cut to. */
export function growForest({ biome, clump, size, views = 6 }) {
  const t0 = performance.now(), forms = formsFor(biome);
  for (const f of forms) f.mesh = growTree(SPECIES[f.species], f.seed, { open: f.open, clump });
  for (const f of forms) f.mesh.supports = supports(f.mesh, views);
  const tGrow = performance.now(), used = new Set(forms.map(f => f.species));
  const atlas = paintAtlas(SPECIES.filter((_, k) => used.has(k)), size, TILES);
  return { forms, atlas, growMs: tGrow - t0, atlasMs: performance.now() - tGrow };
}
