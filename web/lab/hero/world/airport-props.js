// The airport's objects as meshes (airport-mesh.js) in the g-buffer and the shadow cascades: light fixtures, signs,
// buildings, parked aircraft, vehicles, the fence, the windsock. One shader with a handful of surface kinds, each
// procedural in the mesh's own coordinates (uv in metres along and up a wall).
import { shader, tex } from "../gpu.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { KIND, VERT_BYTES } from "./airport-mesh.js";

const PROPS_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
struct PU { p: vec4f, q: vec4f }   // p: night 0..1, time s, wet, sign luminance scale; q: lift m, lift per metre, lit-window share, 0
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> U: PU;
@group(1) @binding(1) var fontT: texture_2d<f32>;
@group(1) @binding(2) var linS: sampler;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f, @location(1) prev: vec4f,
  @location(2) world: vec3f, @location(3) normal: vec3f,
  @location(4) color: vec4f, @location(5) @interpolate(flat) m: vec4f, @location(6) uv: vec2f,
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) c: vec4f, @location(3) m: vec4f, @location(4) uv: vec2f) -> VOut {
  var o: VOut;
  var world = p;
  world.y += U.q.x + U.q.y * length(world.xz - F.camPos.xz);     // the pavement's own lift (airport-pavement.js)
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.world = world; o.normal = n; o.color = vec4f(pow(c.rgb, vec3f(2.2)), c.a); o.m = m * 255.0; o.uv = uv;
  return o;
}
@vertex fn vsShadow(@location(0) p: vec3f) -> @builtin(position) vec4f {
  return F.viewProj * vec4f(curve(p - F.camPos.xyz), 1.0);
}
fn legend(id: f32) -> vec3f {
  let k = i32(id + 0.5);
  if (k == 1) { return vec3f(0.012); }
  if (k == 2) { return vec3f(0.62, 0.44, 0.03); }
  if (k == 3) { return vec3f(0.48, 0.03, 0.025); }
  return vec3f(0.80, 0.80, 0.76);
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  var o: GOut;
  var N = normalize(i.normal);
  if (!front) { N = -N; }
  let kind = i32(i.m.y + 0.5);
  var albedo = i.color.rgb; var rough = i.color.a; var metal = i.m.x / 255.0;
  var matId = 0.0; var param = 0.0; var ao = 1.0;
  let dist = length(i.world - F.camPos.xyz);
  let fu = fwidth(i.uv.x); let fv = fwidth(i.uv.y);
  // Tangent along +u, for bumps that follow the mesh's coordinates.
  let dp1 = dpdx(i.world); let dp2 = dpdy(i.world); let duv1 = dpdx(i.uv); let duv2 = dpdy(i.uv);
  let T = normalize(dp1 * duv2.y - dp2 * duv1.y + vec3f(1e-6, 0.0, 0.0));
  let fd = textureSampleLevel(fontT, linS, i.uv, 0.0).r - 0.5;
  let fw = max(fwidth(fd), 1e-4);
  let dirt = vnoise(i.world.xz * 0.7 + i.world.y * 0.31) * 0.6 + vnoise(vec2f(i.uv.x * 2.3, i.uv.y * 0.35)) * 0.4;
  if (kind == ${KIND.corrugated}) {
    // Ribbed steel sheet: ribs every p1 cm across u, 0.9 m sheets; streaks run down from the fixings.
    let per = max(i.m.z, 8.0) * 0.01;
    let ph = i.uv.x / per * 6.2831853;
    let k = 1.0 - smoothstep(0.25, 0.9, fu / per);
    N = normalize(N - T * cos(ph) * 0.55 * k);
    albedo *= mix(1.0, 0.86 + 0.14 * sin(ph), k) * (0.84 + 0.30 * dirt);
    let seam = 1.0 - smoothstep(0.0, 0.012 + fu, abs(fract(i.uv.x / 0.9 + 0.5) - 0.5) * 0.9);
    albedo *= 1.0 - 0.35 * seam;
    let streak = vnoise(vec2f(i.uv.x * 9.0, i.uv.y * 0.6));
    albedo = mix(albedo, albedo * vec3f(0.62, 0.52, 0.42), smoothstep(0.62, 0.95, streak) * 0.45);
    rough = clamp(rough + (dirt - 0.5) * 0.3, 0.2, 1.0);
  } else if (kind == ${KIND.glass}) {
    // Glazing: panes p1 x p2 decimetres in frames of the vertex colour; by night some are lit from inside.
    let cw = max(i.m.z, 5.0) * 0.1; let ch = max(i.m.w, 5.0) * 0.1;
    let cell = floor(i.uv / vec2f(cw, ch)); let f = fract(i.uv / vec2f(cw, ch));
    let ex = min(f.x, 1.0 - f.x) * cw; let ey = min(f.y, 1.0 - f.y) * ch;
    let frameK = 1.0 - smoothstep(0.035, 0.035 + max(fu, fv), min(ex, ey));
    let h = hash21(cell + floor(i.world.xz * 0.05));
    let lit = step(1.0 - U.q.z, h) * smoothstep(0.25, 0.6, U.p.x);
    let glassC = vec3f(0.018, 0.024, 0.028);
    albedo = mix(glassC, i.color.rgb, frameK);
    rough = mix(0.06, 0.5, frameK); metal = 0.0;
    if (lit > 0.5 && frameK < 0.5) {
      // A lit room behind the pane: about 60 cd/m^2 seen from outside (300 lx on pale walls through tinted glass).
      albedo = mix(vec3f(1.0, 0.78, 0.50), vec3f(0.85, 0.92, 1.0), step(0.6, fract(h * 7.3))) * (0.5 + 0.5 * fract(h * 3.1));
      matId = 4.0; param = sqrt(60.0 / 4000.0);
    }
  } else if (kind == ${KIND.glyph}) {
    // A sign's legend from the distance-field font: the background is the vertex colour, the legend colour p1.
    let cov = sat(0.5 + fd / fw);
    albedo = mix(i.color.rgb, legend(i.m.z), cov);
    matId = 4.0; param = sqrt(U.p.w * (i.m.w / 255.0) / 4000.0);
    rough = 0.4;
  } else if (kind == ${KIND.glow}) {
    // A luminous face: p1 = sqrt(luminance / 4000 cd/m^2) x 255; p2 = 1: only by night.
    matId = 4.0; param = i.m.z / 255.0 * select(1.0, smoothstep(0.2, 0.5, U.p.x), i.m.w > 0.5);
  } else if (kind == ${KIND.fence}) {
    // Chain link: 5 cm diamonds of 3 mm wire; resolved as wire near, as coverage (dithered through TAA) far.
    let q = vec2f(i.uv.x + i.uv.y, i.uv.x - i.uv.y) / 0.0707;
    let e = min(abs(fract(q.x) - 0.5), abs(fract(q.y) - 0.5)) * 0.0707;
    let fp = max(fu, fv);
    let wire = 1.0 - smoothstep(0.0015, 0.0015 + fp, 0.0354 - e);
    let cover = mix(wire, 0.12, smoothstep(0.004, 0.03, fp));
    if (cover < ign(i.pos.xy, F.misc.y) * 0.999 + 0.001) { discard; }
    metal = 1.0; rough = 0.45; albedo = vec3f(0.55, 0.56, 0.57) * (0.7 + 0.3 * dirt);
  } else if (kind == ${KIND.cloth}) {
    matId = 1.0; param = 0.55;                                   // thin fabric: lit from both sides
  } else if (kind == ${KIND.panel}) {
    // Painted sheet metal under a clear coat (aircraft skin, vehicles): p1 = coat strength.
    matId = 2.0; param = i.m.z / 255.0;
    albedo *= 0.94 + 0.12 * dirt;
  } else if (kind == ${KIND.concrete}) {
    let form = 1.0 - smoothstep(0.0, 0.01 + fv, abs(fract(i.uv.y / 1.2 + 0.5) - 0.5) * 1.2);
    albedo *= (0.80 + 0.40 * dirt) * (1.0 - 0.25 * form);
    let streak = vnoise(vec2f(i.uv.x * 5.0, i.uv.y * 0.4));
    albedo *= 1.0 - 0.3 * smoothstep(0.6, 0.95, streak);
  } else if (kind == ${KIND.brick}) {
    let row = floor(i.uv.y / 0.075); let bu = i.uv.x / 0.215 + 0.5 * (row - 2.0 * floor(row * 0.5));
    let fx = fract(bu); let fy = fract(i.uv.y / 0.075);
    let mortar = 1.0 - smoothstep(0.04, 0.04 + fu * 5.0, min(fx, 1.0 - fx)) * smoothstep(0.10, 0.10 + fv * 14.0, min(fy, 1.0 - fy));
    let k = 1.0 - smoothstep(0.02, 0.12, max(fu, fv));
    let tone = hash21(vec2f(floor(bu), row));
    albedo = mix(albedo * (0.78 + 0.44 * tone), vec3f(0.42, 0.40, 0.37), mortar * k) * (0.85 + 0.3 * dirt);
  } else {
    albedo *= 0.90 + 0.20 * dirt;
  }
  // Rain: darker, smoother horizontal faces.
  if (U.p.z > 0.0 && matId < 0.5) { let up = sat(N.y); rough = mix(rough, 0.25, U.p.z * up * 0.7); albedo *= 1.0 - 0.25 * U.p.z * up; }
  o.albedo = vec4f(albedo, clamp(rough, 0.03, 1.0));
  o.normal = vec4f(N, matId);
  o.mat = vec4f(metal, ao, param, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

export const WGSL = { props: PROPS_WGSL };

export async function createProps(ctx, shared) {
  const { gpu, frameBuffer, shadowFrames, GB, Q } = ctx, { device } = gpu;
  const module = await shader(gpu, "airport props", PROPS_WGSL);
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const UB = new Float32Array(8), ubuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const linS = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  let fontT = tex(gpu, "sign font", "r8unorm", 1, 1, "sc"), g1 = null;
  const bind = () => { g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: fontT.createView() }, { binding: 2, resource: linS }] }); };
  bind();
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const attributes = [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "unorm8x4" }, { shaderLocation: 3, offset: 28, format: "unorm8x4" }, { shaderLocation: 4, offset: 32, format: "float32x2" }];
  const pipeline = device.createRenderPipeline({
    label: "airport props", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] }),
    vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: VERT_BYTES, attributes }] },
    fragment: { module, entryPoint: "fs", targets: GB.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const shadowPipeline = device.createRenderPipeline({
    label: "airport props shadow", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }),
    vertex: { module, entryPoint: "vsShadow", buffers: [{ arrayStride: VERT_BYTES, attributes: attributes.slice(0, 1) }] },
    primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 },
  });
  const groups = new Map();
  const mk = (arr, usage) => { const b = device.createBuffer({ size: Math.max(64, Math.ceil(arr.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, arr); return b; };
  const outside = (b, planes) => {
    const c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], r = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 + 5;
    for (const p of planes) if (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] < -r) return true;
    return false;
  };
  let tris = 0;
  return {
    name: "props",
    /** Add (or replace) a named mesh. opts.shadow (true): it casts; opts.far (m): not drawn beyond this distance from the eye. */
    set(name, mesh, opts = {}) {
      const old = groups.get(name);
      const V = mesh.vertices(), I = mesh.indices();
      if (old && old.vcap >= V.byteLength && old.icap >= I.byteLength) { device.queue.writeBuffer(old.vb, 0, V); device.queue.writeBuffer(old.ib, 0, I); old.count = I.length; old.bounds = mesh.bounds(); return; }
      old?.vb.destroy(); old?.ib.destroy();
      if (!I.length) { groups.delete(name); return; }
      groups.set(name, { vb: mk(V, GPUBufferUsage.VERTEX), ib: mk(I, GPUBufferUsage.INDEX), vcap: Math.max(64, V.byteLength), icap: Math.max(64, I.byteLength), count: I.length, bounds: mesh.bounds(), shadow: opts.shadow !== false, far: opts.far ?? 1e9 });
      tris = 0; for (const g of groups.values()) tris += g.count / 3;
    },
    /** The sign font's distance-field atlas (airport-signs.js). */
    setAtlas(w, h, data) { fontT = tex(gpu, "sign font", "r8unorm", w, h, "sc"); device.queue.writeTexture({ texture: fontT }, data, { bytesPerRow: w }, [w, h]); bind(); },
    get stats() { return { tris, groups: groups.size }; },
    update() {
      const env = shared.env, L = shared.fields.pavement?.lift ?? [0, 0];
      UB.set([env.night, env.time, env.wet, Number(Q.get("signlum") ?? 1), L[0], L[1], 0.3, 0]);
      device.queue.writeBuffer(ubuf, 0, UB);
    },
    drawGBuffer(pass, st) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0); pass.setBindGroup(1, g1);
      for (const g of groups.values()) {
        if (outside(g.bounds, st.planes)) continue;
        const b = g.bounds, d = Math.hypot(Math.max(b[0] - st.eye[0], 0, st.eye[0] - b[3]), Math.max(b[2] - st.eye[2], 0, st.eye[2] - b[5]));
        if (d > g.far) continue;
        pass.setVertexBuffer(0, g.vb); pass.setIndexBuffer(g.ib, "uint32"); pass.drawIndexed(g.count);
      }
    },
    drawShadow(pass, k, cascade) {
      if (k > 2) return;
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[k]);
      for (const g of groups.values()) {
        if (!g.shadow) continue;
        const b = g.bounds, c = cascade.centre, r = cascade.r + 300;
        if (b[0] > c[0] + r || b[3] < c[0] - r || b[2] > c[2] + r || b[5] < c[2] - r) continue;
        pass.setVertexBuffer(0, g.vb); pass.setIndexBuffer(g.ib, "uint32"); pass.drawIndexed(g.count);
      }
    },
  };
}
