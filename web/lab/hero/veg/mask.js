// Where the far canopy sheet (canopy.js) must not stand: roads and streets (TIGER/Line, the world's `roads` and
// `streets` products) and building footprints (USA Structures, ctx.objects.buildings). The canopy grid is ~15 m and
// filtered, so near a road its cover and height bleed over the pavement: the sheet then drew a band of gap floor
// (dark brown) or crowns along every road, stepped by the grid, and roofs poked through the sheet where the grid's
// height stood over a house (veg notebook r28). This rasterises the footprints once at load, on the GPU, into a
// coverage texture (r8unorm, RES metres a texel) over the canopy grid's extent, which canopy.js samples (bilinear).
// A 2D canvas did the same in 3.5-12 s of main thread; this is one render pass.
import { breathe } from "../../../gfx/turns.js";
import { renderPipeline } from "../gpu.js";
import { parseVectors } from "../../../surroundings.js";
import { toW } from "../data/frame.js";
import { FIT } from "../fit.js";

const RES = FIT.canopyMask;          // metres per mask texel
// Paved width plus a verge, metres, by TIGER MTFCC (CHOSEN from typical New York cross-sections: a primary road four
// lanes with shoulders, secondary two lanes with shoulders, a local street ~8 m curb to curb). Paths and trails are
// omitted: the crowns close over them.
const WIDTH = { S1100: 24, S1200: 14, S1400: 9, S1500: 5, S1630: 9, S1640: 7, S1730: 5, S1740: 6, S1750: 5, S1780: 7 };
const MARGIN = 1.5;     // m round a house: eaves and the strip of yard the crowns leave

const WGSL = /* wgsl */`
struct U { o: vec4f }   // x0, z0, 1 / width (m), 1 / height (m)
@group(0) @binding(0) var<uniform> u: U;
@vertex fn vs(@location(0) p: vec2f) -> @builtin(position) vec4f {
  let t = (p - u.o.xy) * u.o.zw;
  return vec4f(t.x * 2.0 - 1.0, 1.0 - t.y * 2.0, 0.0, 1.0);   // texel row 0 at z0
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }`;

/** Triangles (x, z pairs) of the footprints in W. */
async function footprints(ctx) {
  const T = [];
  const quad = (ax, az, bx, bz, cx, cz, dx, dz) => T.push(ax, az, bx, bz, cx, cz, ax, az, cx, cz, dx, dz);
  let lines = 0;
  try {
    const manifest = await (await fetch(ctx.base + "world.json")).json();
    for (const [e, deflt] of [[manifest.roads, null], [manifest.streets, "S1400"]]) {
      if (!e) continue;
      const r = await fetch(ctx.base + e.file); if (!r.ok) continue;
      const v = parseVectors(await r.arrayBuffer());
      for (const f of v.features) {
        const w = WIDTH[f.mtfcc ?? deflt]; if (!w) continue;
        const h = w / 2;
        for (const [start, n] of f.parts) {
          if (!(++lines & 255)) await breathe(ctx.turn);
          let px = 0, pz = 0;
          for (let k = 0; k < n; k++) {
            const [la, lo] = v.latLon(start + k), p = toW(la, lo), x = p[0], z = p[2];
            if (k > 0) {
              // A segment as a quad, extended by half the width at both ends (square caps close the joints).
              const L = Math.hypot(x - px, z - pz); if (L < 1e-3) continue;
              const tx = (x - px) / L * h, tz = (z - pz) / L * h, nx = -tz, nz = tx;
              quad(px - tx + nx, pz - tz + nz, x + tx + nx, z + tz + nz, x + tx - nx, z + tz - nz, px - tx - nx, pz - tz - nz);
            }
            px = x; pz = z;
          }
        }
      }
    }
  } catch (e) { console.warn("veg mask: no roads:", e.message); }
  const B = ctx.objects?.buildings, R = B?.rects;
  if (R) {
    const I = R.instances, F = R.floats ?? 12;
    for (let k = 0; k < R.count; k++) {
      if (!(k & 1023)) await breathe(ctx.turn);
      const o = k * F, x = I[o], z = I[o + 2], hl = I[o + 3] + MARGIN, hw = I[o + 4] + MARGIN, yaw = I[o + 7];
      // objects.js: u = (cos yaw, -sin yaw), v = (-sin yaw, -cos yaw) in (x, z).
      const ux = Math.cos(yaw) * hl, uz = -Math.sin(yaw) * hl, vx = -Math.sin(yaw) * hw, vz = -Math.cos(yaw) * hw;
      quad(x - ux - vx, z - uz - vz, x + ux - vx, z + uz - vz, x + ux + vx, z + uz + vz, x - ux + vx, z - uz + vz);
    }
  }
  const P = B?.polygons?.positions, Ix = B?.polygons?.indices;
  if (P && Ix) for (let k = 0; k < Ix.length; k++) T.push(P[Ix[k] * 3], P[Ix[k] * 3 + 2]);
  return { tris: new Float32Array(T), lines, buildings: R?.count ?? 0 };
}

/** The footprint mask over the canopy grid C: { texture, x0, z0, res, W, H, ... } (texture is r8unorm). */
export async function canopyMask(ctx, C) {
  const t0 = performance.now(), { device } = ctx.gpu;
  const x0 = C.x0 - Math.abs(C.dx) / 2, z0 = Math.min(C.z0, C.z0 + C.dz * (C.rows - 1)) - Math.abs(C.dz) / 2;
  const lim = device.limits.maxTextureDimension2D;
  const W = Math.min(lim, Math.ceil(C.cols * Math.abs(C.dx) / RES)), H = Math.min(lim, Math.ceil(C.rows * Math.abs(C.dz) / RES));
  const sx = C.cols * Math.abs(C.dx) / W, sz = C.rows * Math.abs(C.dz) / H;   // metres per texel (RES unless clamped)
  const fp = await footprints(ctx);
  const texture = device.createTexture({ label: "veg canopy footprints", format: "r8unorm", size: [W, H], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const vb = device.createBuffer({ size: Math.max(16, fp.tris.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vb, 0, fp.tris);
  const ub = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ub, 0, new Float32Array([x0, z0, 1 / (W * sx), 1 / (H * sz)]));
  const mod = device.createShaderModule({ label: "veg canopy footprints", code: WGSL });
  const pipe = await renderPipeline(device, { label: "veg canopy footprints", layout: "auto",
    vertex: { module: mod, entryPoint: "vs", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] },
    fragment: { module: mod, entryPoint: "fs", targets: [{ format: "r8unorm" }] }, primitive: { topology: "triangle-list" } });
  const enc = device.createCommandEncoder({ label: "veg canopy footprints" });
  const pass = enc.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
  pass.setPipeline(pipe);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }] }));
  pass.setVertexBuffer(0, vb);
  if (fp.tris.length) pass.draw(fp.tris.length / 2);
  pass.end();
  device.queue.submit([enc.finish()]);
  vb.destroy?.();   // destroyed after the submitted work completes
  return { texture, W, H, x0, z0, res: sx, bytes: W * H, ms: performance.now() - t0, lines: fp.lines, buildings: fp.buildings, triangles: fp.tris.length / 6 };
}
