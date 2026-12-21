// Near-field diffuse visibility for fixed assemblies. Project the actual triangles
// onto a local height field, then measure the horizon above each receiver's
// tangent plane. This runs once while building the mesh, independent of camera,
// screen resolution, renderer and sun direction. It only sees the topmost layer.
// Keep moving controls out of the caster set, so no shadow stays behind.
const rays = Array.from({ length: 12 }, (_, k) => {
  const angle = k * Math.PI / 6;
  return [1, 2, 4, 8, 15, 26, 42].map(r => [Math.round(Math.cos(angle) * r), Math.round(Math.sin(angle) * r)]);
});

/** Axis order [u,v,height] in the mesh's local metres. sign points into the room.
 *  Bounds are the projected rectangle and depth interval of this assembly. */
export function bakeContact(parts, axes, sign, bounds, receivers, pitch = 0.002) {
  const [u, v, h] = axes, [u0, u1, v0, v1, h0, h1] = bounds;
  const width = Math.ceil((u1 - u0) / pitch) + 1, height = Math.ceil((v1 - v0) / pitch) + 1;
  const field = new Float32Array(width * height).fill(-Infinity);
  for (const { positions: p, indices } of parts) {
    for (let k = 0; k < indices.length; k += 3) {
      const a = 3 * indices[k], b = 3 * indices[k + 1], c = 3 * indices[k + 2];
      const ha = p[a + h], hb = p[b + h], hc = p[c + h];
      if (Math.max(ha, hb, hc) < h0 || Math.min(ha, hb, hc) > h1) continue;
      const x = (p[a + u] - u0) / pitch, y = (p[a + v] - v0) / pitch;
      const bx = (p[b + u] - u0) / pitch, by = (p[b + v] - v0) / pitch;
      const cx = (p[c + u] - u0) / pitch, cy = (p[c + v] - v0) / pitch;
      const x0 = Math.max(0, Math.ceil(Math.min(x, bx, cx))), x1 = Math.min(width - 1, Math.max(x, bx, cx));
      const y0 = Math.max(0, Math.ceil(Math.min(y, by, cy))), y1 = Math.min(height - 1, Math.max(y, by, cy));
      if (x1 < x0 || y1 < y0) continue;
      const det = (bx - x) * (cy - y) - (by - y) * (cx - x);
      if (Math.abs(det) < 1e-8) continue;
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
        const s = ((i - x) * (cy - y) - (j - y) * (cx - x)) / det;
        const t = ((j - y) * (bx - x) - (i - x) * (by - y)) / det;
        if (s < -1e-6 || t < -1e-6 || s + t > 1.000001) continue;
        const z = ha + s * (hb - ha) + t * (hc - ha);
        const q = i + j * width;
        if (z >= h0 && z <= h1 && z * sign > field[q]) field[q] = z * sign;
      }
    }
  }
  for (const { positions: p, normals: n, ids } of parts) {
    for (let a = 0, k = 0; a < p.length; a += 3, k += 4) {
      if (!receivers.has(ids[k]) || p[a + h] < h0 || p[a + h] > h1) continue;
      const nh = sign * n[a + h];
      if (nh < 0.45) continue;
      const x = (p[a + u] - u0) / pitch, y = (p[a + v] - v0) / pitch;
      const ix = Math.round(x), iy = Math.round(y);
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
      let sum = 0;
      for (let r = 0; r < rays.length; r++) {
        let peak = 0;
        for (let s = 0; s < rays[r].length; s++) {
          const i = ix + rays[r][s][0], j = iy + rays[r][s][1];
          if (i < 0 || i >= width || j < 0 || j >= height) break;
          const dz = field[i + width * j] - sign * p[a + h];
          if (dz === -Infinity) continue;
          const dx = (i - x) * pitch, dy = (j - y) * pitch;
          const rise = dx * n[a + u] + dy * n[a + v] + dz * nh - 0.00035;
          if (rise <= 0) continue;
          // Cosine-weighted hemisphere hidden below this elevation = sin²(elevation).
          const d2 = dx * dx + dy * dy + dz * dz;
          const blocked = rise * rise / d2 / (1 + d2 / 0.0049);
          peak = Math.max(peak, blocked);
        }
        sum += peak;
      }
      // Fade out near the sides of the projection. Preserve the strongest
      // blocker where projections meet instead of counting it twice.
      const blocked = Math.round(255 * Math.min(1, (nh - 0.45) * 3) * sum / rays.length);
      ids[k + 3] = Math.max(ids[k + 3], blocked);
      ids[k + 1] = 255 - ids[k + 3];
    }
  }
}
