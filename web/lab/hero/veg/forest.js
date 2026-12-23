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

/** views: directions a side of the impostor atlas (impostor.js), for the outlines its polygons are cut to. */
export function growForest({ biome, clump, size, views = 6 }) {
  const t0 = performance.now(), forms = formsFor(biome);
  for (const f of forms) f.mesh = growTree(SPECIES[f.species], f.seed, { open: f.open, clump });
  for (const f of forms) f.mesh.supports = supports(f.mesh, views);
  const tGrow = performance.now(), used = new Set(forms.map(f => f.species));
  const atlas = paintAtlas(SPECIES.filter((_, k) => used.has(k)), size, TILES);
  return { forms, atlas, growMs: tGrow - t0, atlasMs: performance.now() - tGrow };
}
