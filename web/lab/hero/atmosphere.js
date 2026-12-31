// Physically based atmosphere after Hillaire 2020: transmittance and multiple-scattering LUTs (built when the haze
// changes), a sky-view LUT and an aerial-perspective froxel volume (every frame), and from those an equirect
// environment map with mips and a diffuse irradiance map for image-based lighting. One model lights everything.
import { fullscreenPipeline, shader, tex, mipCount } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL } from "./shaders/common.js";

export const SKY_W = 256, SKY_H = 128, AP_W = 64, AP_H = 36, AP_D = 48, ENV_W = 256, ENV_H = 128, IRR_W = 32, IRR_H = 16;

const TRANS_FS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let H = sqrt(RT * RT - RG * RG);
  let rho = H * i.uv.y;
  let r = sqrt(rho * rho + RG * RG);
  let dmin = RT - r; let dmax = rho + H;
  let d = dmin + i.uv.x * (dmax - dmin);
  var mu = 1.0;
  if (d > 0.0) { mu = clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0); }
  var od = vec3f(0.0);
  let n = 64;
  for (var k = 0; k < n; k++) {
    let t = d * (f32(k) + 0.5) / f32(n);
    let h = sqrt(r * r + t * t + 2.0 * r * mu * t) - RG;
    od += medium(h, F.misc.w).ext * d / f32(n);
  }
  return vec4f(exp(-od), 1.0);
}`;

const MS_FS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let muS = i.uv.x * 2.0 - 1.0;
  let h = clamp(i.uv.y * (RT - RG), 0.001, RT - RG - 0.001);
  let r = RG + h;
  let sun = vec3f(sqrt(max(0.0, 1.0 - muS * muS)), muS, 0.0);
  var Lsum = vec3f(0.0); var Fsum = vec3f(0.0);
  let N = 8;
  for (var a = 0; a < N; a++) { for (var b = 0; b < N; b++) {
    let u = (f32(a) + 0.5) / f32(N); let v = (f32(b) + 0.5) / f32(N);
    let ct = 1.0 - 2.0 * u; let st = sqrt(max(0.0, 1.0 - ct * ct)); let ph = 2.0 * PI * v;
    let dir = vec3f(st * cos(ph), ct, st * sin(ph));
    var tMax = hitSphere(r, dir.y, RT, false);
    let tg = hitSphere(r, dir.y, RG, true);
    let ground = tg > 0.0;
    if (ground) { tMax = tg; }
    var T = vec3f(1.0); var L = vec3f(0.0); var Fm = vec3f(0.0);
    let steps = 20;
    for (var k = 0; k < steps; k++) {
      let dt = tMax / f32(steps);
      let p = vec3f(0.0, r, 0.0) + dir * (dt * (f32(k) + 0.5));
      let pr = length(p);
      let m = medium(pr - RG, F.misc.w);
      let Ts = sunTrans(transT, lin, pr - RG, dot(p, sun) / pr);
      let sc = m.sR + m.sM;
      let Tstep = exp(-m.ext * dt);
      let S = sc * Ts / (4.0 * PI);
      L += T * (S - S * Tstep) / max(m.ext, vec3f(1e-7));
      Fm += T * (sc - sc * Tstep) / max(m.ext, vec3f(1e-7));
      T *= Tstep;
    }
    if (ground) {
      let p = vec3f(0.0, r, 0.0) + dir * tMax;
      let up = normalize(p);
      let nl = max(dot(up, sun), 0.0);
      L += T * transLut(transT, lin, 0.0, dot(up, sun)) * nl * 0.25 / PI;
    }
    Lsum += L; Fsum += Fm;
  } }
  let psi = Lsum / f32(N * N); let fms = Fsum / f32(N * N);
  return vec4f(psi / (vec3f(1.0) - fms), 1.0);
}`;

const SKY_FS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var msT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let alt = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let r = RG + alt;
  let dip = acos(clamp(RG / r, 0.0, 1.0));
  let t = 1.0 - 2.0 * i.uv.y;
  let l = sign(t) * t * t * PI / 2.0;
  let el = l - dip;
  let az = (i.uv.x - 0.5) * 2.0 * PI;
  let dir = vec3f(cos(el) * sin(az), sin(el), -cos(el) * cos(az));
  var tMax = hitSphere(r, dir.y, RT, false);
  let tg = hitSphere(r, dir.y, RG, true);
  if (tg > 0.0) { tMax = tg; }
  let s = marchSky(transT, msT, lin, alt, dir, F.sunDir.xyz, tMax, 40, F.misc.w);
  return vec4f(s.L, luma(s.T));
}`;

const AP_CS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var msT: texture_2d<f32>;
@group(0) @binding(4) var outT: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(8, 4, 1) fn cs(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(outT);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size.xy);
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let far = F.invViewProj * vec4f(ndc, 0.5, 1.0);
  let dir = normalize(far.xyz / far.w);
  let alt = max((F.camPos.y - F.camPos.w) * 0.001, 0.0005);
  let r0 = RG + alt;
  let sun = F.sunDir.xyz;
  let cosVS = dot(dir, sun);
  let pR = phaseR(cosVS); let pM = phaseM(cosVS);
  var L = vec3f(0.0); var T = vec3f(1.0);
  var t0 = 0.0;
  let tg = hitSphere(r0, dir.y, RG, true); let reach = apReachKm();
  for (var k = 0u; k < size.z; k++) {
    let f1 = f32(k + 1u) / f32(size.z);
    var t1 = reach * f1 * f1;
    // Below the ground there is no air: stop integrating, keep the last value.
    if (tg > 0.0) { t1 = min(t1, tg + 0.5); }
    let sub = 2;
    for (var j = 0; j < sub; j++) {
      let a = mix(t0, t1, f32(j) / f32(sub)); let b = mix(t0, t1, f32(j + 1) / f32(sub));
      let dt = b - a;
      if (dt <= 0.0) { continue; }
      let p = vec3f(0.0, r0, 0.0) + dir * mix(a, b, 0.5);
      let pr = length(p); let h = pr - RG;
      let muS = dot(p, sun) / pr;
      let m = medium(h, F.misc.w);
      let Ts = sunTrans(transT, lin, h, muS);
      let psi = msLut(msT, lin, h, muS);
      let S = (m.sR * pR + m.sM * pM) * Ts + psi * (m.sR + m.sM);
      let Tstep = exp(-m.ext * dt);
      L += T * (S - S * Tstep) / max(m.ext, vec3f(1e-7));
      T *= Tstep;
    }
    t0 = t1;
    textureStore(outT, vec3u(id.xy, k), vec4f(L, luma(T)));
  }
}`;

// The environment the aircraft and water reflect: the sky-view LUT above the horizon, a lit ground estimate below.
const ENV_FS = FRAME_WGSL + ATMOS_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transT: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var skyT: texture_2d<f32>;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let az = (i.uv.x - 0.5) * 2.0 * PI; let el = (0.5 - i.uv.y) * PI;
  let dir = vec3f(cos(el) * sin(az), sin(el), -cos(el) * cos(az));
  let altM = max(F.camPos.y - F.camPos.w, 1.0);
  let alt = altM * 0.001;
  let dip = acos(clamp(RG / (RG + alt), 0.0, 1.0));
  let sky = skyLut(skyT, lin, dir, alt);
  if (el > -dip) { return vec4f(sky, 1.0); }
  // Ground: a mid-latitude summer landscape albedo, lit by the sun through the air and by the sky dome.
  let sunUp = max(F.sunDir.y, 0.0);
  let Ts = sunTrans(transT, lin, 0.05, F.sunDir.y);
  let zen = skyLut(skyT, lin, vec3f(0.0, 1.0, 0.0), alt);
  let hor = skyLut(skyT, lin, normalize(vec3f(dir.x, 0.02, dir.z)), alt);
  let albedo = vec3f(0.055, 0.075, 0.035);
  let lit = albedo / PI * (Ts * sunUp * 0.6 + (zen * 0.6 + hor * 0.4) * PI);
  let dist = altM / max(sin(-el), 1e-3);
  let fog = 1.0 - exp(-dist / (30000.0 / max(F.misc.w, 0.2)));
  // From high up "just above the horizon" is nearly black: take the haze from the ray's own row of the LUT and see the
  // ground through what it lets past (as shaders/common.js airLight, over the same heights).
  let own = skyLut4(skyT, lin, dir, alt);
  return vec4f(mix(mix(lit, hor, fog), own.rgb + lit * own.a, smoothstep(2.0, 6.0, alt)), 1.0);
}`;

const IRR_FS = /* wgsl */`
@group(0) @binding(0) var envT: texture_2d<f32>;
const PI: f32 = 3.14159265358979;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let az = (i.uv.x - 0.5) * 2.0 * PI; let el = (0.5 - i.uv.y) * PI;
  let n = vec3f(cos(el) * sin(az), sin(el), -cos(el) * cos(az));
  let size = vec2i(textureDimensions(envT));
  var E = vec3f(0.0);
  for (var y = 0; y < size.y; y++) { for (var x = 0; x < size.x; x++) {
    let u = (vec2f(f32(x), f32(y)) + 0.5) / vec2f(size);
    let a = (u.x - 0.5) * 2.0 * PI; let e = (0.5 - u.y) * PI;
    let d = vec3f(cos(e) * sin(a), sin(e), -cos(e) * cos(a));
    let dOmega = cos(e) * (2.0 * PI / f32(size.x)) * (PI / f32(size.y));
    E += textureLoad(envT, vec2i(x, y), 0).rgb * max(dot(n, d), 0.0) * dOmega;
  } }
  return vec4f(E, 1.0);
}`;

export const WGSL = { trans: TRANS_FS, ms: MS_FS, sky: SKY_FS, env: ENV_FS, irr: IRR_FS, "ap.compute": AP_CS };

const REDRAW = 120;

export async function createAtmosphere(gpu, frameBuffer, mipper) {
  const { device } = gpu;
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
  const linWrapU = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "clamp-to-edge" });
  const F16 = "rgba16float";
  const trans = tex(gpu, "transmittance", F16, 256, 64, "rs");
  const ms = tex(gpu, "multiscatter", F16, 32, 32, "rs");
  const sky = tex(gpu, "skyview", F16, SKY_W, SKY_H, "rs");
  const ap = tex(gpu, "aerial", F16, 0, 0, "sw", { size: [AP_W, AP_H, AP_D], dimension: "3d" });
  const envMips = mipCount(ENV_W, ENV_H) - 2;
  const env = tex(gpu, "env", F16, ENV_W, ENV_H, "rs", { mips: envMips });
  const irr = tex(gpu, "irradiance", F16, IRR_W, IRR_H, "rs");
  const pT = await fullscreenPipeline(gpu, "transmittance", TRANS_FS, [F16]);
  const pM = await fullscreenPipeline(gpu, "multiscatter", MS_FS, [F16]);
  const pS = await fullscreenPipeline(gpu, "skyview", SKY_FS, [F16]);
  const pE = await fullscreenPipeline(gpu, "env", ENV_FS, [F16]);
  const pI = await fullscreenPipeline(gpu, "irradiance", IRR_FS, [F16]);
  const pA = device.createComputePipeline({ label: "aerial", layout: "auto", compute: { module: await shader(gpu, "aerial", AP_CS), entryPoint: "cs" } });
  const U = { binding: 0, resource: { buffer: frameBuffer } };
  const bg = (p, entries) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries });
  const gT = bg(pT, [U]);
  const gM = bg(pM, [U, { binding: 1, resource: trans.createView() }, { binding: 2, resource: lin }]);
  const gS = bg(pS, [U, { binding: 1, resource: trans.createView() }, { binding: 2, resource: lin }, { binding: 3, resource: ms.createView() }]);
  const gA = bg(pA, [U, { binding: 1, resource: trans.createView() }, { binding: 2, resource: lin }, { binding: 3, resource: ms.createView() }, { binding: 4, resource: ap.createView() }]);
  const gE = bg(pE, [U, { binding: 1, resource: trans.createView() }, { binding: 2, resource: linWrapU }, { binding: 3, resource: sky.createView() }]);
  const irrSrcLevel = Math.min(envMips - 1, 3);
  const gI = bg(pI, [{ binding: 0, resource: env.createView({ baseMipLevel: irrSrcLevel, mipLevelCount: 1 }) }]);
  const draw = (enc, pipe, group, view, ts) => {
    const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }], timestampWrites: ts });
    pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.draw(3); pass.end();
  };
  let builtFor = null, age = 0;
  const transView = trans.createView(), msView = ms.createView();
  const envView0 = env.createView({ baseMipLevel: 0, mipLevelCount: 1 });
  const irrView = irr.createView();
  await mipper.prepare(F16);
  return {
    trans, ms, sky, ap, env, irr, lin, linWrapU, envMips,
    /**
     * The tables all light passes through: drawn when the haze changes, when the meter finds no light (`redo`), and each again
     * every REDRAW frames, in turn. A browser may drop submitted work without an error (WebKit does when the chip was reset
     * or the app was in the background: Queue.mm, the command buffer's completed handler). Drawn once and dropped they stay
     * empty: no sun, no sky, only lamps (an iPhone, 31 December 2026). The frame uniform must already hold `mie`.
     */
    buildStatic(mie) {
      const all = builtFor !== mie; age = all ? 0 : (age + 1) % REDRAW;
      const t = all || age === REDRAW / 2, m = all || age === 0;
      if (!t && !m) return;
      builtFor = mie;
      const enc = device.createCommandEncoder({ label: "frame" });
      if (t) draw(enc, pT, gT, transView);
      if (m) draw(enc, pM, gM, msView);
      device.queue.submit([enc.finish()]);
    },
    redo() { builtFor = null; },
    /** Per frame: sky view, aerial volume, environment and irradiance. */
    update(enc, prof) {
      draw(enc, pS, gS, sky.createView(), prof?.writes("sky-lut"));
      const cp = enc.beginComputePass({ timestampWrites: prof?.writes("aerial") });
      cp.setPipeline(pA); cp.setBindGroup(0, gA); cp.dispatchWorkgroups(Math.ceil(AP_W / 8), Math.ceil(AP_H / 4), 1); cp.end();
      draw(enc, pE, gE, envView0, prof?.first("env"));
      mipper.encode(enc, env);
      draw(enc, pI, gI, irrView, prof?.last("env"));
    },
  };
}
