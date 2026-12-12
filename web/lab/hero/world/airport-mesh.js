// A small mesh kit for the airport's objects (fixtures, signs, buildings, parked aircraft, vehicles, fence): boxes,
// cylinders, prisms and lofts appended to one vertex stream. Pure JS, no GPU.
//
// Vertex (40 bytes): position xyz f32, normal xyz f32, colour rgba8 (sRGB albedo, a = roughness), material u8 x 4
// (metal 0/255, kind, p1, p2), uv f32 x 2. Kinds are the props shader's (airport-props.js KIND).
export const KIND = { plain: 0, corrugated: 1, glass: 2, glyph: 3, glow: 4, fence: 5, cloth: 6, panel: 7, concrete: 8, brick: 9 };
export const VERT_BYTES = 40;

const srgb = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** A material: linear albedo rgb, roughness, metal 0/1, kind, two bytes of parameters. */
export const mat = (rgb, rough = 0.7, o = {}) => ({ rgb, rough, metal: o.metal ?? 0, kind: o.kind ?? 0, p1: o.p1 ?? 0, p2: o.p2 ?? 0 });

/** A frame: origin o (W) and unit axes x (forward), y (up), z (right) in W. yaw: heading of +x, radians from +x (east) towards +z (south). */
export function frame(o, yaw = 0, up = [0, 1, 0]) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { o, x: [c, 0, s], y: up, z: [-s, 0, c] };
}
export const toW = (f, p) => [f.o[0] + f.x[0] * p[0] + f.y[0] * p[1] + f.z[0] * p[2], f.o[1] + f.x[1] * p[0] + f.y[1] * p[1] + f.z[1] * p[2], f.o[2] + f.x[2] * p[0] + f.y[2] * p[1] + f.z[2] * p[2]];

export class Mesh {
  constructor() { this.n = 0; this.cap = 4096; this.f = new Float32Array(this.cap * 10); this.b = new Uint8Array(this.f.buffer); this.I = []; }
  grow() { this.cap *= 2; const f = new Float32Array(this.cap * 10); f.set(this.f); this.f = f; this.b = new Uint8Array(f.buffer); }
  v(p, n, m, uv = [0, 0]) {
    if (this.n >= this.cap) this.grow();
    const k = this.n * 10, q = this.n * 40;
    this.f[k] = p[0]; this.f[k + 1] = p[1]; this.f[k + 2] = p[2]; this.f[k + 3] = n[0]; this.f[k + 4] = n[1]; this.f[k + 5] = n[2];
    this.b[q + 24] = srgb(m.rgb[0]); this.b[q + 25] = srgb(m.rgb[1]); this.b[q + 26] = srgb(m.rgb[2]); this.b[q + 27] = Math.round(255 * m.rough);
    this.b[q + 28] = m.metal ? 255 : 0; this.b[q + 29] = m.kind; this.b[q + 30] = m.p1; this.b[q + 31] = m.p2;
    this.f[k + 8] = uv[0]; this.f[k + 9] = uv[1];
    return this.n++;
  }
  /** A flat quad a, b, c, d (counter-clockwise seen from its front), points in W. */
  quad(a, b, c, d, m, uvs = [[0, 0], [1, 0], [1, 1], [0, 1]], two = false) {
    const n = norm(cross(sub(b, a), sub(d, a)));
    const i = this.v(a, n, m, uvs[0]); this.v(b, n, m, uvs[1]); this.v(c, n, m, uvs[2]); this.v(d, n, m, uvs[3]);
    this.I.push(i, i + 1, i + 2, i, i + 2, i + 3);
    if (two) this.quad(d, c, b, a, m, [uvs[3], uvs[2], uvs[1], uvs[0]]);
  }
  tri(a, b, c, m) { const n = norm(cross(sub(b, a), sub(c, a))); const i = this.v(a, n, m); this.v(b, n, m); this.v(c, n, m); this.I.push(i, i + 1, i + 2); }
  /** A box in frame f between local corners lo and hi. mats: one material, or { top, side, bottom }. */
  box(f, lo, hi, m) {
    const P = (x, y, z) => toW(f, [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]]);
    const side = m.side ?? m, top = m.top ?? side, bot = m.bottom ?? side;
    const w = hi[2] - lo[2], l = hi[0] - lo[0], h = hi[1] - lo[1];
    this.quad(P(1, 0, 0), P(1, 0, 1), P(1, 1, 1), P(1, 1, 0), side, [[0, 0], [w, 0], [w, h], [0, h]]);   // +x
    this.quad(P(0, 0, 1), P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), side, [[0, 0], [w, 0], [w, h], [0, h]]);   // -x
    this.quad(P(1, 0, 1), P(0, 0, 1), P(0, 1, 1), P(1, 1, 1), side, [[0, 0], [l, 0], [l, h], [0, h]]);   // +z
    this.quad(P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0), side, [[0, 0], [l, 0], [l, h], [0, h]]);   // -z
    this.quad(P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1), top, [[0, 0], [l, 0], [l, w], [0, w]]);    // +y
    this.quad(P(0, 0, 1), P(1, 0, 1), P(1, 0, 0), P(0, 0, 0), bot);                                       // -y
  }
  /** A tube between W points a and b with radii ra, rb (a cone when they differ), n sides, smooth; caps optional. */
  tube(a, b, ra, rb, n, m, caps = true) {
    const ax = norm(sub(b, a)), t = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], u = norm(cross(t, ax)), w = cross(ax, u);
    const ring = (c, r, k) => { const an = k / n * 2 * Math.PI, cs = Math.cos(an), sn = Math.sin(an); const d = [u[0] * cs + w[0] * sn, u[1] * cs + w[1] * sn, u[2] * cs + w[2] * sn]; return [[c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r], d]; };
    const base = this.n;
    for (let k = 0; k <= n; k++) { const [pa, d] = ring(a, ra, k), [pb] = ring(b, rb, k); this.v(pa, d, m, [k / n, 0]); this.v(pb, d, m, [k / n, 1]); }
    for (let k = 0; k < n; k++) { const i = base + k * 2; this.I.push(i, i + 2, i + 3, i, i + 3, i + 1); }
    if (caps) for (const [c, r, nn, flip] of [[a, ra, [-ax[0], -ax[1], -ax[2]], true], [b, rb, ax, false]]) {
      if (r <= 0) continue;
      const ci = this.v(c, nn, m);
      for (let k = 0; k <= n; k++) this.v(ring(c, r, k)[0], nn, m);
      for (let k = 0; k < n; k++) { if (flip) this.I.push(ci, ci + 2 + k, ci + 1 + k); else this.I.push(ci, ci + 1 + k, ci + 2 + k); }
    }
  }
  /**
   * A loft through elliptical sections in frame f: sections [{ x, y, z (centre, local), ry (half height), rz (half
   * width), flat (0..1: squares the lower half, for a cabin floor) }], n sides, smooth normals, ends closed.
   */
  loft(f, sections, n, m, o = {}) {
    const base = this.n, S = sections.length;
    const pt = (s, k) => {
      const an = k / n * 2 * Math.PI, cs = Math.cos(an), sn = Math.sin(an);
      const e = s.sq ?? 2, sx = Math.sign(cs) * Math.abs(cs) ** (2 / e), sy = Math.sign(sn) * Math.abs(sn) ** (2 / e);
      return [s.x, (s.y ?? 0) + sy * s.ry, (s.z ?? 0) + sx * s.rz];
    };
    for (let i = 0; i < S; i++) for (let k = 0; k <= n; k++) {
      const p = pt(sections[i], k), a = pt(sections[Math.max(i - 1, 0)], k), b = pt(sections[Math.min(i + 1, S - 1)], k), c = pt(sections[i], k + 1), d = pt(sections[i], k - 1);
      let nl = norm(cross(sub(b, a), sub(c, d)));
      if (!Number.isFinite(nl[0]) || (nl[0] === 0 && nl[1] === 0 && nl[2] === 0)) nl = [i === 0 ? -1 : 1, 0, 0];
      const nw = [f.x[0] * nl[0] + f.y[0] * nl[1] + f.z[0] * nl[2], f.x[1] * nl[0] + f.y[1] * nl[1] + f.z[1] * nl[2], f.x[2] * nl[0] + f.y[2] * nl[1] + f.z[2] * nl[2]];
      const mm = o.matAt ? o.matAt(i, k / n, p) : m;
      this.v(toW(f, p), nw, mm, [i / (S - 1), k / n]);
    }
    for (let i = 0; i + 1 < S; i++) for (let k = 0; k < n; k++) { const a = base + i * (n + 1) + k, b = a + n + 1; this.I.push(a, b, b + 1, a, b + 1, a + 1); }
  }
  /** A prism: polygon [[x, z]...] in W (any winding) from y0 (per-vertex array or number) to y1, walls and a flat top. */
  prism(poly, y0, y1, wall, roof, tri) {
    let area = 0;
    for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; area += p[0] * q[1] - q[0] * p[1]; }
    const ring = area > 0 ? poly : [...poly].reverse();   // counter-clockwise in (x, z): (dz, 0, -dx) points outwards
    let run = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (L < 0.05) continue;
      const b = typeof y0 === "number" ? y0 : y0, h = y1 - b;
      this.quad([q[0], b, q[1]], [p[0], b, p[1]], [p[0], y1, p[1]], [q[0], y1, q[1]], wall, [[run + L, 0], [run, 0], [run, h], [run + L, h]]);
      run += L;
    }
    if (roof && tri) {
      const t = tri([ring]), first = this.n;
      for (const p of ring) this.v([p[0], y1, p[1]], [0, 1, 0], roof, [p[0], p[1]]);
      for (let i = 0; i < t.triangles.length; i += 3) {
        const [ia, ib, ic] = [t.triangles[i], t.triangles[i + 1], t.triangles[i + 2]], A = ring[ia], B = ring[ib], C = ring[ic];
        const up = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]);
        if (up >= 0) this.I.push(first + ia, first + ib, first + ic); else this.I.push(first + ia, first + ic, first + ib);
      }
    }
  }
  /** Append another mesh moved by frame f (its points are local to f). */
  append(other, f) {
    const base = this.n;
    for (let i = 0; i < other.n; i++) {
      const k = i * 10, p = toW(f, [other.f[k], other.f[k + 1], other.f[k + 2]]), nl = [other.f[k + 3], other.f[k + 4], other.f[k + 5]];
      const nw = [f.x[0] * nl[0] + f.y[0] * nl[1] + f.z[0] * nl[2], f.x[1] * nl[0] + f.y[1] * nl[1] + f.z[1] * nl[2], f.x[2] * nl[0] + f.y[2] * nl[1] + f.z[2] * nl[2]];
      if (this.n >= this.cap) this.grow();
      const d = this.n * 10;
      this.f.set(other.f.subarray(k, k + 10), d); this.f[d] = p[0]; this.f[d + 1] = p[1]; this.f[d + 2] = p[2]; this.f[d + 3] = nw[0]; this.f[d + 4] = nw[1]; this.f[d + 5] = nw[2];
      this.n++;
    }
    for (const i of other.I) this.I.push(base + i);
  }
  vertices() { return new Float32Array(this.f.buffer, 0, this.n * 10); }
  indices() { return new Uint32Array(this.I); }
  bounds() {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.n; i++) for (let a = 0; a < 3; a++) { const v = this.f[i * 10 + a]; if (v < b[a]) b[a] = v; if (v > b[a + 3]) b[a + 3] = v; }
    return b;
  }
}
/** The identity frame: local = W. */
export const WORLD = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
