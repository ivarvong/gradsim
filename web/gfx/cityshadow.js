// The city's shadows for a low Sun (observer mode): a march towards the Sun over the city's surface (bake/skyline.py
// `cityheight`: the highest of bare ground, lidar roofs, trees and bridges, and every drawn building, on a grid of half the
// terrain tile's posting), in the shared shading function, so ground, water, roads and buildings receive the shadows of
// buildings kilometres away (at 1.5 degrees of solar altitude a 100 m tower's shadow is 3.8 km long). Horizon mapping
// after Max (1988), as the terrain's own shadows; a soft edge from the Sun's angular diameter (penumbra). The march starts
// 35 m out (1.5 cells): closer, a wall's own cell (max-pooled with its roof) would shade it. Shadows from objects within
// 35 m (across a narrow street) are therefore missed. Pure parsing here; the GLSL is in gfx/shading.js.

/** Parse a SIMHGT1 product: { rows, cols, south, west, step, heights: Float32Array (orthometric m, row 0 south) }. */
export async function parseHeights(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMHGT1\0") throw new Error("not a height product");
  const rows = dv.getUint32(8, true), cols = dv.getUint32(12, true);
  const south = dv.getFloat64(16, true), west = dv.getFloat64(24, true), step = dv.getFloat64(32, true);
  const scale = dv.getFloat64(40, true), offset = dv.getFloat64(48, true), n = dv.getUint32(56, true);
  if (buffer.byteLength !== 60 + n) throw new Error("height product has the wrong length");
  const raw = new Uint8Array(await new Response(new Blob([bytes.subarray(60)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (raw.length !== rows * cols * 2) throw new Error("height product does not hold rows x cols values");
  // Each row: its first value, then differences from the left neighbour, modulo 2^16 (bake/skyline.py encode_heights).
  const q = new Uint16Array(raw.buffer, raw.byteOffset, rows * cols), heights = new Float32Array(rows * cols);
  for (let i = 0; i < rows; i++) {
    let v = 0;
    for (let j = 0; j < cols; j++) { const k = i * cols + j; v = j === 0 ? q[k] : (v + q[k]) & 0xffff; heights[k] = v * scale + offset; }
  }
  return { rows, cols, south, west, step, heights };
}

/** IEEE 754 binary16 bits of a float (round to nearest), for an R16F upload. */
export function toHalf(x) {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  f[0] = x;
  const b = u[0], s = (b >>> 16) & 0x8000, e = ((b >>> 23) & 0xff) - 127 + 15, m = b & 0x7fffff;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7c00;
  const h = s | (e << 10) | (m >>> 13);
  return (m & 0x1000) ? h + 1 : h;
}

/** Upload the heights as an R16F texture (linear filtering), one texel per grid node. */
export function heightTexture(gl, grid) {
  const half = new Uint16Array(grid.heights.length);
  for (let k = 0; k < half.length; k++) half[k] = toHalf(grid.heights[k]);
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  // Rows of an odd number of 2-byte texels are not 4-byte aligned: unpack them tightly.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, grid.cols, grid.rows, 0, gl.RED, gl.HALF_FLOAT, half);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}
