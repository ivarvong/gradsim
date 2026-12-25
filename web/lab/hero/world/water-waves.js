// The wave field: a spectrum-based sea in compute shaders (Tessendorf 2001: a sum of free gravity-capillary waves
// with random phases, evaluated by inverse FFT), four cascades of 256^2 from hundreds of metres to centimetres.
//
// MODELLED: the JONSWAP spectrum (Hasselmann et al. 1973) of a wind sea at a given wind and fetch, with the
// Mitsuyasu/Hasselmann cos^2s directional spreading; deep-water gravity-capillary dispersion; horizontal ("choppy")
// displacement; the Jacobian of that displacement for breaking crests (foam that lingers and decays).
// The simulation frame has +x downwind, so the slope statistics are axis-aligned: the second moments of the slopes
// (LEAN mapping, Olano and Baker 2010) go down the mip chain with the slopes themselves, and what a pixel cannot
// resolve becomes the width of its glitter instead of aliasing.
//
// One FFT serves every water body: a lake's short fetch, a sheltered cove's light air and a gust are applied where the
// surface is shaded, as a weight per cascade = sqrt(local band energy / reference band energy), from a table of the
// same spectrum over (local wind, fetch). The total slope variance is tied to Cox and Munk (1954):
// 0.003 + 0.00512 U; the part the cascades do not resolve is returned as `resid` for the shading to add.
import { shader, computePipeline } from "../gpu.js";

export const N = 256, CASCADES = 4, LOGN = 8;
const G = 9.81, SIGMA = 7.4e-5;   // surface tension / density, m^3/s^2
const TAU = Math.PI * 2;

function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, t = x + 5.5; t -= (x + 0.5) * Math.log(t);
  let s = 1.000000000190015; for (let j = 0; j < 6; j++) s += c[j] / ++y;
  return -t + Math.log(2.5066282746310005 * s / x);
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Cox and Munk's total mean-square slope for a 10 m wind U, eased to a mirror below the wind that raises ripples at all (about 1 m/s). */
export const coxMunk = (U) => (0.003 + 0.00512 * U) * smooth(0.25, 1.3, U) + 2e-5;
/** Fetch (m) at which a sea is fully developed for wind U (where JONSWAP's peak reaches Pierson-Moskowitz's 0.855 g / U). */
export const fullFetch = (U) => 17036 * U * U / G;

/** JONSWAP for wind U (m/s at 10 m) over fetch F (m): { S(omega) m^2 s, s(omega) spreading exponent, wp }. */
export function jonswap(U, F) {
  const u = Math.max(U, 0.2), f = Math.min(Math.max(F, 5), fullFetch(u));
  const wp = 22 * Math.cbrt(G * G / (u * f)), alpha = 0.076 * Math.pow(u * u / (f * G), 0.22);
  const age = wp * u / G, gamma = 1 + 2.3 * smooth(0.86, 1.3, age), sp = 11.5 * Math.pow(age, -2.5);
  return {
    wp, alpha,
    S(w) { const r = Math.exp(-((w - wp) ** 2) / (2 * (w <= wp ? 0.07 : 0.09) ** 2 * wp * wp)); return alpha * G * G / w ** 5 * Math.exp(-1.25 * (wp / w) ** 4) * gamma ** r; },
    s(w) { return Math.min(9, Math.max(0.4, sp * (w <= wp ? (w / wp) ** 5 : (w / wp) ** -2.5))); },
  };
}
const omegaOf = (k) => Math.sqrt(G * k + SIGMA * k * k * k);

function mulberry(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Patch lengths (m) and wavenumber bands of the cascades. The longest patch holds about nine peak wavelengths of the reference sea. */
export function cascadesFor(U) {
  const lp = TAU / (0.731 * G / Math.max(U * U, 1)), L0 = Math.min(2600, Math.max(809, 9.3 * lp));
  const L = [L0, 131, 21.3, 3.47], band = [];
  for (let c = 0; c < CASCADES; c++) band.push([c === 0 ? TAU / L[0] * 1.5 : band[c - 1][1], 0.5 * Math.PI * N / L[c]]);
  return { L, band };
}

/** The spectrum's initial amplitudes for wind U, and what the shading needs to know about them. */
export function makeSpectrum(U, seed = 7) {
  const { L, band } = cascadesFor(U), J = jonswap(U, 1e9), rnd = mulberry(seed);
  const data = new Float32Array(CASCADES * N * N * 4), varH = [0, 0, 0, 0], mssX = [0, 0, 0, 0], mssZ = [0, 0, 0, 0], kMean = [0, 0, 0, 0];
  const amp = new Float32Array(N * N);
  const scale = [1, 1, 1, 1];
  let amplitude = 0;
  // First the expected moments per cascade, then the cap to Cox-Munk, then the random draw.
  const S2 = (kx, kz, k) => {
    const w = omegaOf(k), s = J.s(w), nrm = Math.exp(lgamma(s + 1) - lgamma(s + 0.5)) / (2 * Math.sqrt(Math.PI));
    const c2 = Math.max(0, 0.5 + 0.5 * kx / k);   // cos^2(theta / 2)
    return J.S(w) * (G + 3 * SIGMA * k * k) / (2 * w) / k * nrm * Math.pow(c2, s);
  };
  for (let c = 0; c < CASCADES; c++) {
    const dk = TAU / L[c];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const kx = (i < N / 2 ? i : i - N) * dk, kz = (j < N / 2 ? j : j - N) * dk, k = Math.hypot(kx, kz);
      if (k < band[c][0] || k >= band[c][1]) continue;
      const e = S2(kx, kz, k) * dk * dk;
      varH[c] += e; mssX[c] += e * kx * kx; mssZ[c] += e * kz * kz; kMean[c] += e * k;
    }
    kMean[c] = varH[c] > 0 ? kMean[c] / varH[c] : 0.5 * (band[c][0] + band[c][1]);
  }
  const cm = coxMunk(U);
  let total = 0; for (let c = 0; c < CASCADES; c++) total += mssX[c] + mssZ[c];
  for (let c = CASCADES - 1; c >= 1 && total > 0.92 * cm; c--) {
    const m = mssX[c] + mssZ[c], rest = total - m, f = Math.max(0.02, (0.92 * cm - rest) / Math.max(m, 1e-12));
    if (f < 1) { scale[c] = Math.sqrt(f); varH[c] *= f; mssX[c] *= f; mssZ[c] *= f; total = rest + m * f; }
  }
  for (let c = 0; c < CASCADES; c++) {
    const dk = TAU / L[c], o = c * N * N * 4;
    amp.fill(0);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const kx = (i < N / 2 ? i : i - N) * dk, kz = (j < N / 2 ? j : j - N) * dk, k = Math.hypot(kx, kz);
      if (k < band[c][0] || k >= band[c][1]) continue;
      const a = Math.sqrt(S2(kx, kz, k) * dk * dk / 2) * scale[c];
      const u1 = Math.max(rnd(), 1e-9), u2 = rnd(), r = Math.sqrt(-2 * Math.log(u1));
      amplitude += a * r;
      data[o + (j * N + i) * 4] = a * r * Math.cos(TAU * u2); data[o + (j * N + i) * 4 + 1] = a * r * Math.sin(TAU * u2);
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const m = ((N - j) % N) * N + (N - i) % N;
      data[o + (j * N + i) * 4 + 2] = data[o + m * 4]; data[o + (j * N + i) * 4 + 3] = -data[o + m * 4 + 1];
    }
  }
  // Sum of magnitudes bounds displacement even if every harmonic
  // peaks together. Include the conjugate, LUT cap of 3, and rounding.
  const maxDisplacement = 2 * 3 * amplitude * 1.02;
  return { U, L, band, data, maxDisplacement, varH, mssX, mssZ, kMean, scale, hs: 4 * Math.sqrt(varH.reduce((a, b) => a + b, 0)), mss: total, coxMunk: cm, wp: J.wp };
}

/** Everything a wind speed needs worked out: { U, spec, lut }. */
export function seaFor(Uw) { const U = Math.max(Uw, 0.3), spec = makeSpectrum(U), lut = new Float16Array(LUT.size * LUT.size * 4); lut.set(makeWeights(spec)); return { U, spec, lut }; }

export const LUT = { size: 32, uMax: 1.5, f0: 3, f1: 17 };   // axes: local wind / reference wind (0..uMax), log2 fetch metres (f0..f1)
/** Per-cascade amplitude weights over (local wind, fetch) for a spectrum made by makeSpectrum. */
export function makeWeights(spec) {
  const { size, uMax, f0, f1 } = LUT, out = new Float32Array(size * size * 4), M = 20;
  const bandE = (J, c) => { const a = omegaOf(spec.band[c][0]), b = omegaOf(spec.band[c][1]), q = Math.pow(b / a, 1 / M); let e = 0, w = a * Math.sqrt(q); for (let m = 0; m < M; m++, w *= q) e += J.S(w) * w * (q - 1) / Math.sqrt(q); return e; };
  const ref = jonswap(spec.U, 1e9), refE = [0, 1, 2, 3].map((c) => bandE(ref, c));
  for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    const U = spec.U * uMax * u / (size - 1), F = 2 ** (f0 + (f1 - f0) * v / (size - 1)), J = jonswap(U, F), w = [0, 0, 0, 0];
    let total = 0;
    for (let c = 0; c < CASCADES; c++) {
      w[c] = U < 0.05 || refE[c] <= 0 ? 0 : Math.min(3, Math.sqrt(bandE(J, c) / refE[c]));
      // Light air raises no ripples: the short bands die below about a metre a second.
      if (c >= 2) w[c] *= smooth(0.2, 1.2, U);
      total += w[c] * w[c] * (spec.mssX[c] + spec.mssZ[c]);
    }
    const cm = coxMunk(U);
    for (let c = CASCADES - 1; c >= 0 && total > 0.92 * cm; c--) {
      const m = w[c] * w[c] * (spec.mssX[c] + spec.mssZ[c]), rest = total - m, f = Math.max(0, (0.92 * cm - rest) / Math.max(m, 1e-12));
      if (f < 1) { w[c] *= Math.sqrt(f); total = rest + m * f; }
    }
    out.set(w, (v * size + u) * 4);
  }
  return out;
}

const C = /* wgsl */`
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
`;
const EVOLVE = C + /* wgsl */`
struct P { L: vec4f, t: f32, depth: f32, chop: f32, dt: f32, foam: vec4f }
@group(0) @binding(0) var<uniform> U: P;
@group(0) @binding(1) var h0T: texture_2d_array<f32>;
@group(0) @binding(2) var outT: texture_storage_2d_array<rgba32float, write>;
// A + iB for two Hermitian spectra A, B: the inverse transform then holds a in its real part and b in its imaginary.
fn pack(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x - b.y, a.y + b.x); }
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = id.z; let n = vec2f(id.xy);
  let nn = select(n, n - ${N}.0, n >= vec2f(${N / 2}.0));
  let k = 6.2831853 * nn / U.L[c]; let kl = length(k);
  if (kl < 1e-6) { textureStore(outT, id.xy, c * 2u, vec4f(0.0)); textureStore(outT, id.xy, c * 2u + 1u, vec4f(0.0)); return; }
  let w = sqrt((9.81 * kl + 7.4e-5 * kl * kl * kl) * tanh(min(kl * U.depth, 10.0)));
  let h0 = textureLoad(h0T, id.xy, c, 0);
  let ph = w * U.t; let e = vec2f(cos(ph), -sin(ph));   // h0(k) travels along +k
  let h = cmul(h0.xy, e) + cmul(h0.zw, vec2f(e.x, -e.y));
  let ih = vec2f(-h.y, h.x);
  let dx = ih * (k.x / kl); let dz = ih * (k.y / kl);
  let hx = ih * k.x; let hz = ih * k.y;
  let dxx = -h * (k.x * k.x / kl); let dzz = -h * (k.y * k.y / kl); let dxz = -h * (k.x * k.y / kl);
  textureStore(outT, id.xy, c * 2u, vec4f(pack(h, dx), pack(dz, hx)));
  textureStore(outT, id.xy, c * 2u + 1u, vec4f(pack(hz, dxx), pack(dzz, dxz)));
}`;
const FFT = C + /* wgsl */`
@group(0) @binding(0) var<uniform> horiz: u32;
@group(0) @binding(1) var inT: texture_2d_array<f32>;
@group(0) @binding(2) var outT: texture_storage_2d_array<rgba32float, write>;
// One workgroup owns a complete row or column. Each lane computes
// both sides of a butterfly. Keep all eight stages at f32 precision.
var<workgroup> line: array<vec4f, ${N}>;
fn point(i: u32, row: u32) -> vec2u { return select(vec2u(row, i), vec2u(i, row), horiz == 1u); }
@compute @workgroup_size(${N / 2}) fn main(@builtin(workgroup_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
  let j = reverseBits(lane) >> ${32 - LOGN}u;
  line[lane] = textureLoad(inT, point(j, id.x), id.y, 0);
  line[lane + ${N / 2}u] = textureLoad(inT, point(j + 1u, id.x), id.y, 0);
  for (var stage = 0u; stage < ${LOGN}u; stage++) {
    let half = 1u << stage;
    let pos = lane & (half - 1u);
    let i = 2u * lane - pos;
    let ang = 6.2831853 * f32(pos) / f32(half * 2u);
    let w = vec2f(cos(ang), sin(ang));
    workgroupBarrier();
    let a = line[i]; let b = line[i + half];
    let wb = vec4f(cmul(w, b.xy), cmul(w, b.zw));
    // The lane that reads a pair writes the same pair. At the last
    // stage i == lane, so no extra barrier is needed before the stores.
    line[i] = a + wb;
    line[i + half] = a - wb;
  }
  textureStore(outT, point(lane, id.x), id.y, line[lane]);
  textureStore(outT, point(lane + ${N / 2}u, id.x), id.y, line[lane + ${N / 2}u]);
}`;
const ASSEMBLE = /* wgsl */`
struct P { L: vec4f, t: f32, depth: f32, chop: f32, dt: f32, foam: vec4f }   // foam: threshold, gain, decay time s, 0
@group(0) @binding(0) var<uniform> U: P;
@group(0) @binding(1) var fT: texture_2d_array<f32>;
@group(0) @binding(2) var foamPrev: texture_2d_array<f32>;
@group(0) @binding(3) var dispT: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(4) var slopeT: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(5) var foamNext: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = id.z;
  let a = textureLoad(fT, id.xy, c * 2u, 0); let b = textureLoad(fT, id.xy, c * 2u + 1u, 0);
  let lam = U.chop;
  let jxx = 1.0 + lam * b.y; let jzz = 1.0 + lam * b.z; let jxz = lam * b.w;
  let J = jxx * jzz - jxz * jxz;
  // Slope of the displaced surface: the height gradient through the inverse of the displacement's Jacobian.
  let det = max(J, 0.3);
  let s = vec2f(jzz * a.w - jxz * b.x, jxx * b.x - jxz * a.w) / det;
  let old = textureLoad(foamPrev, id.xy, c, 0).r;
  let foam = max(old * exp(-U.dt / U.foam.z), clamp((U.foam.x - J) * U.foam.y, 0.0, 1.0));
  textureStore(dispT, id.xy, c, vec4f(lam * a.y, a.x, lam * a.z, foam));
  textureStore(slopeT, id.xy, c, vec4f(s, s * s));
  textureStore(foamNext, id.xy, c, vec4f(foam, 0.0, 0.0, 0.0));
}`;
const MIP = /* wgsl */`
@group(0) @binding(0) var dIn: texture_2d_array<f32>;
@group(0) @binding(1) var sIn: texture_2d_array<f32>;
@group(0) @binding(2) var dOut: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var sOut: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dOut);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let p = vec2i(id.xy) * 2; let c = i32(id.z);
  let d = textureLoad(dIn, p, c, 0) + textureLoad(dIn, p + vec2i(1, 0), c, 0) + textureLoad(dIn, p + vec2i(0, 1), c, 0) + textureLoad(dIn, p + vec2i(1, 1), c, 0);
  let s = textureLoad(sIn, p, c, 0) + textureLoad(sIn, p + vec2i(1, 0), c, 0) + textureLoad(sIn, p + vec2i(0, 1), c, 0) + textureLoad(sIn, p + vec2i(1, 1), c, 0);
  textureStore(dOut, id.xy, id.z, d * 0.25); textureStore(sOut, id.xy, id.z, s * 0.25);
}`;
export const WGSL = { "evolve.c": EVOLVE, "fft.c": FFT, "assemble.c": ASSEMBLE, "mip.c": MIP };

export async function createWaves(gpu) {
  const { device } = gpu, U = GPUTextureUsage, MIPS = LOGN + 1;
  const mk = (label, format, layers, usage, mips = 1) => device.createTexture({ label, format, size: [N, N, layers], mipLevelCount: mips, usage });
  const h0T = mk("wave h0", "rgba32float", CASCADES, U.TEXTURE_BINDING | U.COPY_DST);
  const fft = [0, 1].map((k) => mk("wave fft " + k, "rgba32float", CASCADES * 2, U.TEXTURE_BINDING | U.STORAGE_BINDING));
  const foam = [0, 1].map((k) => mk("wave foam " + k, "rgba16float", CASCADES, U.TEXTURE_BINDING | U.STORAGE_BINDING));
  const dispT = mk("wave disp", "rgba16float", CASCADES, U.TEXTURE_BINDING | U.STORAGE_BINDING, MIPS);
  const slopeT = mk("wave slope", "rgba16float", CASCADES, U.TEXTURE_BINDING | U.STORAGE_BINDING, MIPS);
  const lutT = device.createTexture({ label: "wave weights", format: "rgba16float", size: [LUT.size, LUT.size], usage: U.TEXTURE_BINDING | U.COPY_DST });
  const pipe = async (label, code) => computePipeline(device, { label, layout: "auto", compute: { module: await shader(gpu, label, code), entryPoint: "main" } });
  const pEvolve = await pipe("wave evolve", EVOLVE), pFft = await pipe("wave fft", FFT), pAsm = await pipe("wave assemble", ASSEMBLE), pMip = await pipe("wave mip", MIP);
  const arr = (t, o = {}) => t.createView({ dimension: "2d-array", ...o });
  const PU = new Float32Array(12), pbuf = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gEvolve = device.createBindGroup({ layout: pEvolve.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: pbuf } }, { binding: 1, resource: arr(h0T) }, { binding: 2, resource: arr(fft[0]) }] });
  // Rows into fft[1], columns back into fft[0].
  const gFft = [];
  for (let s = 0; s < 2; s++) {
    const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, new Uint32Array([1 - s]));
    gFft.push(device.createBindGroup({ layout: pFft.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }, { binding: 1, resource: arr(fft[s]) }, { binding: 2, resource: arr(fft[1 - s]) }] }));
  }
  const gAsm = [0, 1].map((k) => device.createBindGroup({ layout: pAsm.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: pbuf } }, { binding: 1, resource: arr(fft[0]) }, { binding: 2, resource: arr(foam[k]) },
    { binding: 3, resource: arr(dispT, { baseMipLevel: 0, mipLevelCount: 1 }) }, { binding: 4, resource: arr(slopeT, { baseMipLevel: 0, mipLevelCount: 1 }) }, { binding: 5, resource: arr(foam[1 - k]) }] }));
  const gMip = [];
  for (let m = 1; m < MIPS; m++) gMip.push(device.createBindGroup({ layout: pMip.getBindGroupLayout(0), entries: [
    { binding: 0, resource: arr(dispT, { baseMipLevel: m - 1, mipLevelCount: 1 }) }, { binding: 1, resource: arr(slopeT, { baseMipLevel: m - 1, mipLevelCount: 1 }) },
    { binding: 2, resource: arr(dispT, { baseMipLevel: m, mipLevelCount: 1 }) }, { binding: 3, resource: arr(slopeT, { baseMipLevel: m, mipLevelCount: 1 }) }] }));
  let spec = null, flip = 0, lastT = null;
  const api = {
    dispView: arr(dispT), slopeView: arr(slopeT), lutView: lutT.createView(), spec: null, chop: 0.9,
    /** A new sea for wind speed U (the direction is the simulation frame's: the caller rotates). */
    setWind(Uw, made = null) {
      const sea = made?.U === Math.max(Uw, 0.3) && made.spec.data ? made : seaFor(Uw), { lut } = sea; spec = sea.spec; api.spec = spec;
      device.queue.writeTexture({ texture: h0T }, spec.data, { bytesPerRow: N * 16, rowsPerImage: N }, [N, N, CASCADES]);
      device.queue.writeTexture({ texture: lutT }, lut, { bytesPerRow: LUT.size * 8 }, [LUT.size, LUT.size]);
      spec.data = null;
    },
    /** Encode this frame's wave field at time t (s). */
    encode(enc, t, prof) {
      if (!spec) return;
      const dt = lastT === null ? 0 : Math.min(0.1, Math.max(0, t - lastT)); lastT = t;
      // Foam where the surface folds: the threshold falls (more foam) as the wind rises through 6-8 m/s.
      const thr = 0.25 + 0.5 * smooth(5.5, 14, spec.U);
      PU.set(spec.L, 0); PU.set([t, 200, api.chop, dt], 4); PU.set([thr, 3.5, 2.2, 0], 8);
      device.queue.writeBuffer(pbuf, 0, PU);
      const pass = enc.beginComputePass({ timestampWrites: prof?.writes("ocean") });
      pass.setPipeline(pEvolve); pass.setBindGroup(0, gEvolve); pass.dispatchWorkgroups(N / 8, N / 8, CASCADES);
      pass.setPipeline(pFft);
      for (let s = 0; s < 2; s++) { pass.setBindGroup(0, gFft[s]); pass.dispatchWorkgroups(N, CASCADES * 2); }
      pass.setPipeline(pAsm); pass.setBindGroup(0, gAsm[flip]); pass.dispatchWorkgroups(N / 8, N / 8, CASCADES); flip = 1 - flip;
      pass.setPipeline(pMip);
      for (let m = 1; m < MIPS; m++) { const w = Math.max(1, Math.ceil((N >> m) / 8)); pass.setBindGroup(0, gMip[m - 1]); pass.dispatchWorkgroups(w, w, CASCADES); }
      pass.end();
    },
  };
  return api;
}
