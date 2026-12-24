// Side planes of the jittered view, projected onto the horizontal plane. Eliminate y
// between each lower and upper bound. A rejected column is outside at EVERY height,
// including after curvature, canopy displacement and the shadow pass's depth clamp.
export function groundFootprint(m, eye) {
  const sides = [], planes = [];
  function add(x, z, w) {
    const l = Math.hypot(x, z);
    if (l > 1e-8) planes.push([x / l, z / l, w / l]);
  }
  for (const i of [0, 1]) for (const s of [-1, 1]) {
    const x = m[3] + s * m[i], y = m[7] + s * m[i + 4], z = m[11] + s * m[i + 8], w = m[15] + s * m[i + 12];
    if (y === 0) add(x, z, w);
    else sides.push([x, y, z, w]);
  }
  for (const a of sides) if (a[1] > 0) for (const b of sides) if (b[1] < 0) {
    add(a[1] * b[0] - b[1] * a[0], a[1] * b[2] - b[1] * a[2], a[1] * b[3] - b[1] * a[3]);
  }
  return { planes, x: Math.fround(eye[0]), z: Math.fround(eye[2]) };
}

// One shared index order for full squares and rings. Group cells into patches for
// rejection, then into short rows for vertex reuse. Preserve each diagonal and winding.
export function clipGrid(radius, hole = 0) {
  const side = 2 * radius + 1, patches = [], indices = new Uint32Array(24 * (radius ** 2 - hole ** 2));
  let i = 0;
  for (let z = -radius; z < radius; z += 32) for (let x = -radius; x < radius; x += 32) {
    const first = i;
    for (let u = x; u < x + 32; u += 8) for (let j = z; j < z + 32; j++) for (let k = u; k < u + 8; k++) {
      if (j >= radius || k >= radius || (j >= -hole && j < hole && k >= -hole && k < hole)) continue;
      const a = (j + radius) * side + k + radius, c = a + side;
      indices[i++] = a; indices[i++] = c; indices[i++] = a + 1;
      indices[i++] = a + 1; indices[i++] = c; indices[i++] = c + 1;
    }
    if (i > first) patches.push({ x: x + 16, z: z + 16, first, end: i });
  }
  return { indices, count: indices.length, patches };       // the indices may be let go once they are on the GPU: drawing needs the rest
}

// Coalesce adjacent visible patches. The margin includes any horizontal vertex
// displacement in grid cells, plus a metre for rounding at the clipping planes.
export function drawGrid(pass, grid, view, x, z, step, margin = 0, offset = 0, instance = 0) {
  if (!view?.planes.length) {
    pass.drawIndexed(grid.count, 1, offset, 0, instance);
    return;
  }
  const r = (16 + margin) * step + 1;
  let start = -1, end = 0;
  for (const p of grid.patches) {
    const dx = x - view.x + p.x * step, dz = z - view.z + p.z * step;
    let visible = true;
    for (const q of view.planes) {
      if (dx * q[0] + dz * q[1] + q[2] < -r * (Math.abs(q[0]) + Math.abs(q[1]))) { visible = false; break; }
    }
    if (visible) {
      if (start < 0) start = p.first;
      end = p.end;
    } else if (start >= 0) {
      pass.drawIndexed(end - start, 1, offset + start, 0, instance);
      start = -1;
    }
  }
  if (start >= 0) pass.drawIndexed(end - start, 1, offset + start, 0, instance);
}
