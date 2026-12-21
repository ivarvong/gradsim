// The packed vertex (32 B) the renderer draws and bake/pack.mjs ships: position f32x3, octahedral normal snorm16x2,
// chart coordinates f32x2, chart scales f16x2, ids u8x4 (material, visibility, chart, cabin contact obstruction).
/** The packed vertex buffer (VERT = 32 B; render.js `buffers`): 44 -> 32 B a vertex, 27 % of the geometry's memory. */
const f16 = (() => { const f = new Float32Array(1), u = new Uint32Array(f.buffer); return (v) => {
  f[0] = v; const x = u[0], sgn = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
  if (e <= 0) return sgn; if (e >= 31) return sgn | 0x7bff; return sgn | (e << 10) | (m >>> 13); }; })();
export const VERT_BYTES = 32;
const VERT = VERT_BYTES;
export function packVertices(P, N, UV, IDS) {
  const n = P.length / 3, raw = new ArrayBuffer(n * VERT), f = new Float32Array(raw), i16 = new Int16Array(raw), u16 = new Uint16Array(raw), u8 = new Uint8Array(raw);
  for (let k = 0; k < n; k++) {
    const o = k * 8;
    f[o] = P[k * 3]; f[o + 1] = P[k * 3 + 1]; f[o + 2] = P[k * 3 + 2];
    // Octahedral normal (Cigolle et al. 2014), snorm16.
    let x = N[k * 3], y = N[k * 3 + 1], z = N[k * 3 + 2]; const l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    x /= l; y /= l; if (z / l < 0) { const ox = x; x = (1 - Math.abs(y)) * (ox >= 0 ? 1 : -1); y = (1 - Math.abs(ox)) * (y >= 0 ? 1 : -1); }
    i16[o * 2 + 6] = Math.round(Math.max(-1, Math.min(1, x)) * 32767); i16[o * 2 + 7] = Math.round(Math.max(-1, Math.min(1, y)) * 32767);
    f[o + 4] = UV[k * 4]; f[o + 5] = UV[k * 4 + 1];
    u16[o * 2 + 12] = f16(UV[k * 4 + 2]); u16[o * 2 + 13] = f16(UV[k * 4 + 3]);
    u8[k * VERT + 28] = IDS[k * 4]; u8[k * VERT + 29] = IDS[k * 4 + 1]; u8[k * VERT + 30] = IDS[k * 4 + 2]; u8[k * VERT + 31] = IDS[k * 4 + 3];
  }
  return raw;
}

/** A cheap fingerprint of a build's geometry (FNV-1a over every 61st position float and every part's counts): a shipped
 *  LOD file is used only if it was made from the geometry the generators make now. */
export function fingerprint(parts) {
  let h = 0x811c9dc5 >>> 0; const mix = (x) => { h = Math.imul(h ^ (x >>> 0), 0x01000193) >>> 0; };
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  for (const p of parts) { mix(p.positions.length); mix(p.indices.length); for (let k = 0; k < p.positions.length; k += 61) { f[0] = p.positions[k]; mix(u[0]); } }
  return h.toString(16);
}
