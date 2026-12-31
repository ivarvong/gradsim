// Grass cover is static on a world-aligned metre grid. Keep a bounded
// direct-mapped cache around the eye. The moving GPU window retains its
// original origin and sampling. A teleport can always build a cold tile.
export function coverWindow(size, fill) {
  const side = 32, edge = Math.ceil(size / side) + 4, width = edge + 2;
  const tiles = new Array(width * width);
  const output = new Uint8Array(size * size * 4);
  const target = new Uint32Array(output.buffer);
  let cursor = 0;
  function tile(x, z, warm = false) {
    const slot = ((z % width + width) % width) * width + (x % width + width) % width;
    let t = tiles[slot];
    if (t && t.x === x && t.z === z) return warm ? null : t;
    if (!t) {
      const bytes = new Uint8Array(side * side * 4);
      t = tiles[slot] = { bytes, pixels: new Uint32Array(bytes.buffer) };
    }
    t.x = x; t.z = z;
    fill(t.bytes, x * side, z * side, side);
    return t;
  }
  return {
    output,
    // Walk continuously, so crossing a grid line never restarts the scan.
    warm(x, z, budget = 6) {
      const x0 = Math.floor(x / side) - edge / 2, z0 = Math.floor(z / side) - edge / 2;
      for (let i = 0; i < edge * edge && budget; i++) {
        const k = cursor;
        cursor = (k + 1) % (edge * edge);
        if (tile(x0 + k % edge, z0 + Math.floor(k / edge), true)) budget--;
      }
      return budget > 0;   // all of it is there
    },
    read(x, z) {
      let density = 0;
      for (let j = 0; j < size;) {
        const tz = Math.floor((z + j) / side), row = z + j - tz * side;
        const h = Math.min(size - j, side - row);
        for (let i = 0; i < size;) {
          const tx = Math.floor((x + i) / side), col = x + i - tx * side;
          const w = Math.min(size - i, side - col), data = tile(tx, tz);
          for (let y = 0; y < h; y++) {
            const src = (row + y) * side + col, dst = (j + y) * size + i;
            for (let k = 0; k < w; k++) {
              target[dst + k] = data.pixels[src + k];
              density += data.bytes[4 * (src + k)];
            }
          }
          i += w;
        }
        j += h;
      }
      return density / (255 * size * size);
    },
  };
}
