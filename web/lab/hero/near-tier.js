// The ground about an aircraft that flies low from one airport to another (data/near.js), on the graphics chip: its boxes fetched ahead,
// written a few rows a frame and faded in. A computer has two layers for them that fade into each other, a phone one that is written
// over, and the colour whole in a texture of its own, where the region's photograph was. globe.js draws them, and fetches this file
// when a flight first needs them.
import { tex, mipCount } from "./gpu.js";
import { FIT } from "./fit.js";
import { nearBox, outgrown } from "./data/near.js";
import { job } from "../../gfx/jobs.js";

const FADE_MS = 3000, ROWS = 128;
/** `uniforms`, `tierW`, `texelOf`: globe.js's own; `textures()`: its heights, slopes and colour as they are now; `NL`: the first near layer. */
export function createNear({ gpu, mipper, country, uniforms, tierW, texelOf, textures, NL, F, S, SS, C }) {
  const { device } = gpu;
  const over = FIT.nearLayers === 1, near2 = { a: null, b: null, t0: 0, writing: null, asking: false, none: new Set(), again: 0 };
  let sharp = null, blunt = null;      // the near box's colour whole, and the one before it until nobody has it bound
  function update(lat, lon, now = performance.now()) {
    const S2 = near2, top = S2.b ?? S2.a;
    let changed = false; blunt?.destroy(); blunt = null;
    if (S2.b && !S2.writing) {
      const f = Math.min(1, (now - S2.t0) / FADE_MS); changed = true;
      if (over && S2.a) { uniforms[11] = tierW(S2.b.box); uniforms[12] = tierW(S2.a.box); uniforms[13] = [1, NL, f - 1, NL]; }
      if (f >= 1) { S2.a = S2.b; S2.b = null; uniforms[11] = tierW(S2.a.box); uniforms[13] = [1, S2.a.layer, 0, S2.a.layer]; }
      else if (!(over && S2.a)) { uniforms[12] = tierW(S2.b.box); uniforms[13] = [S2.a ? 1 : 0, S2.a?.layer ?? 0, f, S2.b.layer]; }
    }
    if (!S2.b && !S2.asking && !S2.writing && now > S2.again && (!top || outgrown(top.box, lat, lon))) {
      const box = nearBox(lat, lon), key = box.south + "," + box.west;
      if (!S2.none.has(key) && !(top && top.key === key)) {
        S2.asking = true;
        job("nearbox", [{ country, box, every: F, sharp: over }]).then((d) => { S2.asking = false; if (d) S2.writing = { d, key, layer: NL + (S2.a && !over ? 1 - (S2.a.layer - NL) : 0), part: 0, row: 0 }; else S2.none.add(key); },
          (e) => { S2.asking = false; S2.again = performance.now() + 5000; console.warn("near ground:", e.message); });
      }
    }
    if (S2.writing) {
      const w = S2.writing, d = w.d, fine = d.sharp;
      if (fine && !w.fine) {      // (a few rows a frame, into a texture of its own)
        w.to ??= tex(gpu, "near colour", "rgba8unorm-srgb", fine.width, fine.height, "scr", { layers: 1, mips: mipCount(fine.width, fine.height) });
        const n = S2.a ? Math.min(ROWS, fine.height - w.row) : fine.height, B = fine.width * 4;
        device.queue.writeTexture({ texture: w.to, origin: [0, w.row, 0] }, fine.data.subarray(w.row * B, (w.row + n) * B), { bytesPerRow: B }, [fine.width, n, 1]);
        if ((w.row += n) >= fine.height) { mipper.generate(w.to, 0); w.row = 0; w.fine = true; }
        return changed;
      }
      const [heights, slopes, colour] = textures(), maps = [[heights, d.heights, S, S, 1, 2], [slopes, d.slopes, SS, SS, 2, 4], [colour, d.colour.data, C.width, C.height, 4, 4]], first = !S2.a, whole = first || over;   // over the layer that is in the picture: all of it before the next frame
      do {
        const [t, src, W, H, items, bpp] = maps[w.part], n = whole ? H - w.row : Math.min(ROWS, H - w.row);
        device.queue.writeTexture({ texture: t, origin: [0, w.row, w.layer] }, src.subarray(w.row * W * items, (w.row + n) * W * items), { bytesPerRow: W * bpp }, [W, n, 1]);
        w.row += n;
        if (w.row >= H) { mipper.generate(t, w.layer); w.row = 0; w.part++; }
      } while (whole && w.part < 3);
      if (w.part === 3) { if (w.to) { blunt = sharp; sharp = w.to; } S2.b = { box: d.box, key: w.key, layer: w.layer }; S2.writing = null; S2.t0 = first ? now - FADE_MS : now; uniforms[10][3] = texelOf(d.box); if (over && !first) { uniforms[11] = tierW(d.box); uniforms[12] = tierW(S2.a.box); uniforms[13] = [1, NL, -1, NL]; changed = true; } }
    }
    return changed;
  }
  /** The world's origin moved: the boxes are where they were on the globe. */
  function rebase() {
    const S2 = near2, over1 = over && S2.a && S2.b;
    if (S2.a) uniforms[11] = tierW((over1 ? S2.b : S2.a).box);
    if (S2.b) uniforms[12] = tierW((over1 ? S2.a : S2.b).box);
  }
  /** Back over a region, which has its photograph. */
  function leave() {
    near2.writing?.to?.destroy(); Object.assign(near2, { a: null, b: null, writing: null }); uniforms[13] = [0, 0, 0, 0];
    blunt?.destroy(); sharp?.destroy(); sharp = blunt = null;
  }
  return { update, rebase, leave, get sharp() { return sharp; }, box: () => (near2.b ?? near2.a)?.box ?? null, coming: () => near2.asking || !!near2.writing || !!near2.b };
}
