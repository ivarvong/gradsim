#!/usr/bin/env node
// preview.mjs: a software rasteriser for looking at the generated aircraft without a GPU or a browser (so geometry
// can be judged while the shared Chrome is busy). Not the renderer: a z-buffer, a sun, a sky hemisphere, a specular
// lobe, the materials' base colours, the skin charts' seams drawn as dark lines. Output: PNG.
//
//   node preview.mjs --out /path/x.png [--shot nose34 | --eye x,y,z --at x,y,z] [--fov 35] [--size 1600x1000]
//        [--parts <regex>] [--hide <regex>] [--detail 1] [--pose flaps=0.52,elevator=0.2] [--ss 2] [--normals] [--noglass]
//        [--build ../c172/build.js]
// Frame B: x forward, y up, z right. Shots are named cameras (SHOTS below).
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import path from "node:path";

const arg = (k, d = null) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : (process.argv[i + 1]?.startsWith("--") || process.argv[i + 1] === undefined ? true : process.argv[i + 1]); };
export const SHOTS = {
  nose34: { eye: [7.0, 1.2, 5.0], at: [0.6, 0.1, 0], fov: 32 },
  tail34: { eye: [-9.0, 2.2, 5.0], at: [-1.6, 0.2, 0], fov: 32 },
  side: { eye: [-0.6, 0.3, 14], at: [-0.9, 0.1, 0], fov: 34 },
  top: { eye: [-0.8, 16, 0.01], at: [-0.8, 0, 0], fov: 40 },
  front: { eye: [13, 0.4, 0], at: [0, 0.2, 0], fov: 46 },
  below: { eye: [3.5, -3.5, 4.5], at: [-0.5, 0, 0], fov: 50 },
  wingroot: { eye: [2.2, 1.9, 3.2], at: [0.3, 0.75, 0.9], fov: 34 },
  gear: { eye: [2.4, -0.7, 2.6], at: [0.3, -0.85, 0.4], fov: 36 },
  cowl: { eye: [3.6, 0.5, 1.5], at: [1.55, -0.05, 0], fov: 30 },
  cowlfront: { eye: [4.2, 0.1, 0.5], at: [1.9, -0.1, 0], fov: 26 },
  wingtip: { eye: [1.5, 1.6, 7.6], at: [0.2, 0.75, 5.2], fov: 30 },
  flap: { eye: [-3.2, 1.9, 3.4], at: [-0.7, 0.7, 2.0], fov: 30 },
  tail: { eye: [-7.6, 1.6, 2.6], at: [-5.1, 0.6, 0], fov: 32 },
  cockpit: { eye: [0.008, 0.447, -0.241], at: [1.0, 0.33, -0.2], fov: 75 },
  panel: { eye: [0.05, 0.38, -0.20], at: [0.75, 0.12, -0.10], fov: 50 },
  cabinback: { eye: [0.55, 0.45, 0.0], at: [-1.0, 0.1, 0], fov: 80 },
};

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * Render finished parts. parts: [{ positions, normals, uvs, ids, indices, transparent, matrix? (column-major 4x4) }],
 * materials: [{ baseColor, metallic, roughness }], charts (Model.charts), cam { eye, at, fov (deg) }.
 */
export function render(parts, materials, charts, cam, W, H, o = {}) {
  const ss = o.ss ?? 2, w = W * ss, h = H * ss;
  const col = new Float32Array(w * h * 3), zb = new Float32Array(w * h).fill(0);
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
  const fwd = unit(sub(cam.at, cam.eye)), right = unit(cross(fwd, Math.abs(fwd[1]) > 0.999 ? [1, 0, 0] : [0, 1, 0])), up = cross(right, fwd);
  const f = 1 / Math.tan((cam.fov ?? 35) * Math.PI / 360), near = cam.near ?? 0.03;
  const sun = unit(o.sun ?? [0.45, 0.62, 0.64]), skyUp = [0.55, 0.66, 0.85], ground = [0.20, 0.17, 0.13];
  for (let i = 0; i < w * h; i++) { const y = Math.floor(i / w) / h; col[i * 3] = 0.42 - 0.2 * y; col[i * 3 + 1] = 0.47 - 0.2 * y; col[i * 3 + 2] = 0.55 - 0.2 * y; }
  const lineDark = (chart, uv) => {
    const c = charts?.[chart]; if (!c) return 0;
    let d = 0;
    for (let ax = 0; ax < 2; ax++) for (const L of c.lines[ax]) {
      const other = uv[1 - ax]; if (other < L.lo || other > L.hi) continue;
      const dist = Math.abs(uv[ax] - L.pos) * uv[2 + ax];
      const wd = L.kind === "rivets" || L.kind === "double" ? 0.0035 : 0.005;
      if (dist < wd) d = Math.max(d, L.kind === "rivets" || L.kind === "double" ? 0.25 : 0.6);
    }
    for (const F of c.features) {
      const dx = (uv[0] - F.at[0]) * uv[2], dy = (uv[1] - F.at[1]) * uv[3];
      const sd = F.kind === "disc" ? Math.hypot(dx, dy) - F.half[0] : Math.max(Math.abs(dx) - F.half[0], Math.abs(dy) - F.half[1]);
      if (Math.abs(sd) < 0.004) d = Math.max(d, 0.6);
    }
    return d;
  };
  const draw = (part, alpha) => {
    const P = part.positions, N = part.normals, I = part.indices, ids = part.ids, UV = part.uvs, m = part.matrix;
    const nv = P.length / 3, sx = new Float32Array(nv), sy = new Float32Array(nv), sz = new Float32Array(nv), wp = new Float32Array(nv * 3), wn = new Float32Array(nv * 3);
    for (let k = 0; k < nv; k++) {
      let p = [P[k * 3], P[k * 3 + 1], P[k * 3 + 2]], n = [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]];
      if (m) { p = [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]; n = [m[0] * n[0] + m[4] * n[1] + m[8] * n[2], m[1] * n[0] + m[5] * n[1] + m[9] * n[2], m[2] * n[0] + m[6] * n[1] + m[10] * n[2]]; }
      wp.set(p, k * 3); wn.set(n, k * 3);
      const d = sub(p, cam.eye), z = dot(d, fwd);
      sz[k] = z; if (z > near) { sx[k] = (dot(d, right) * f / z * (h / w) * 0.5 + 0.5) * w; sy[k] = (0.5 - dot(d, up) * f / z * 0.5) * h; }
    }
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2];
      if (sz[a] <= near || sz[b] <= near || sz[c] <= near) continue;
      const ax = sx[a], ay = sy[a], bx = sx[b], by = sy[b], cx = sx[c], cy = sy[c];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area >= 0 && !o.twoSided) continue;   // back face (screen y is down, so a front face has negative area)
      if (area === 0) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx))), y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
      if (x0 > x1 || y0 > y1) continue;
      const ia = 1 / sz[a], ib = 1 / sz[b], ic = 1 / sz[c];
      const mat = materials[ids[a * 4]] ?? { baseColor: [1, 0, 1] }, base = mat.baseColor, chart = ids[a * 4 + 2];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        let w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area, w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area, w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const iz = w0 * ia + w1 * ib + w2 * ic, k = y * w + x;
        if (iz <= zb[k]) continue;
        w0 *= ia / iz; w1 *= ib / iz; w2 *= ic / iz;
        let n = unit([wn[a * 3] * w0 + wn[b * 3] * w1 + wn[c * 3] * w2, wn[a * 3 + 1] * w0 + wn[b * 3 + 1] * w1 + wn[c * 3 + 1] * w2, wn[a * 3 + 2] * w0 + wn[b * 3 + 2] * w1 + wn[c * 3 + 2] * w2]);
        const p = [wp[a * 3] * w0 + wp[b * 3] * w1 + wp[c * 3] * w2, wp[a * 3 + 1] * w0 + wp[b * 3 + 1] * w1 + wp[c * 3 + 1] * w2, wp[a * 3 + 2] * w0 + wp[b * 3 + 2] * w1 + wp[c * 3 + 2] * w2];
        const v = unit(sub(cam.eye, p));
        if (area > 0) n = n.map((q) => -q);
        let r, g, bl;
        if (o.normals) { r = n[0] * 0.5 + 0.5; g = n[1] * 0.5 + 0.5; bl = n[2] * 0.5 + 0.5; }
        else {
          const nl = Math.max(0, dot(n, sun)), hem = n[1] * 0.5 + 0.5, hv = unit([v[0] + sun[0], v[1] + sun[1], v[2] + sun[2]]), rough = mat.roughness ?? 0.5;
          const spec = Math.pow(Math.max(0, dot(n, hv)), 8 / (rough * rough + 0.02)) * (mat.metallic ? 1.2 : 0.35) * (nl > 0 ? 1 : 0);
          const fres = Math.pow(1 - Math.max(0, dot(n, v)), 4) * 0.25;
          let dk = 1;
          if (chart && UV) { const uv = [0, 1, 2, 3].map((q) => UV[a * 4 + q] * w0 + UV[b * 4 + q] * w1 + UV[c * 4 + q] * w2); dk = 1 - lineDark(chart, uv); }
          const ao = ids[a * 4 + 1] / 255 * w0 + ids[b * 4 + 1] / 255 * w1 + ids[c * 4 + 1] / 255 * w2;
          const amb = [0, 1, 2].map((q) => (ground[q] + (skyUp[q] - ground[q]) * hem) * 0.75 * ao);
          r = base[0] * dk * (amb[0] + nl * 1.0) + spec + fres * skyUp[0]; g = base[1] * dk * (amb[1] + nl * 0.96) + spec + fres * skyUp[1]; bl = base[2] * dk * (amb[2] + nl * 0.9) + spec + fres * skyUp[2];
        }
        if (alpha < 1) { col[k * 3] = col[k * 3] * (1 - alpha) + r * alpha; col[k * 3 + 1] = col[k * 3 + 1] * (1 - alpha) + g * alpha; col[k * 3 + 2] = col[k * 3 + 2] * (1 - alpha) + bl * alpha; }
        else { zb[k] = iz; col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = bl; }
      }
    }
  };
  for (const p of parts) if (!p.transparent) draw(p, 1);
  if (!o.noGlass) for (const p of parts) if (p.transparent) draw(p, 0.3);
  const out = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) { const k = ((y * ss + j) * w + x * ss + i) * 3; r += col[k]; g += col[k + 1]; b += col[k + 2]; }
    const tone = (v) => { v /= ss * ss; v = v / (1 + 0.25 * v); return Math.round(255 * Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2)); };
    const k = (y * W + x) * 4; out[k] = tone(r); out[k + 1] = tone(g); out[k + 2] = tone(b); out[k + 3] = 255;
  }
  return png(W, H, out);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const t0 = Date.now();
  const buildPath = path.resolve(arg("build", path.join(path.dirname(new URL(import.meta.url).pathname), "../c172/build.js")));
  const mod = await import(pathToFileURL(buildPath).href);
  const pose = {}; for (const kv of String(arg("pose", "")).split(",").filter(Boolean)) { const [k, v] = kv.split("="), path = k.split("."); let o = pose; for (const q of path.slice(0, -1)) o = o[q] ??= {}; o[path.at(-1)] = Number(v); }   // dotted keys nest: controls.pitch=0.5
  const built = mod.build({ detail: Number(arg("detail", 1)), only: arg("only", null) });
  const t1 = Date.now();
  let parts = built.parts;
  const re = arg("parts"), hide = arg("hide");
  if (re) parts = parts.filter((p) => new RegExp(re).test(p.name));
  if (hide) parts = parts.filter((p) => !new RegExp(hide).test(p.name));
  if (built.pose) { const M = built.pose(pose); for (const p of parts) if (M[p.name]) p.matrix = M[p.name]; }
  const shot = arg("shot", "nose34"), cam = { ...(SHOTS[shot] ?? SHOTS.nose34) };
  const v3 = (s) => String(s).split(",").map(Number);
  if (arg("eye")) cam.eye = v3(arg("eye")); if (arg("at")) cam.at = v3(arg("at")); if (arg("fov")) cam.fov = Number(arg("fov"));
  if (arg("near")) cam.near = Number(arg("near"));
  const [W, H] = String(arg("size", "1500x940")).split("x").map(Number);
  const buf = render(parts, built.materials, built.charts, cam, W, H, { ss: Number(arg("ss", 2)), normals: !!arg("normals"), noGlass: !!arg("noglass"), twoSided: !!arg("twosided") });
  const out = arg("out", "preview.png"); writeFileSync(out, buf);
  const tris = parts.reduce((s, p) => s + p.indices.length / 3, 0);
  console.log(`${out}: ${parts.length} parts, ${tris} triangles; build ${t1 - t0} ms, render ${Date.now() - t1} ms`);
}
