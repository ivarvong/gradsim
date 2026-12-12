// After lighting: temporal anti-aliasing with upsampling (render resolution -> output resolution), depth of field
// when a lens is set (dof.js; skipped otherwise), bloom, metering for auto-exposure, and the display transform (AgX or
// ACES, vignette, sRGB, dither).
import { fullscreenPipeline, tex } from "./gpu.js";
import { FRAME_WGSL } from "./shaders/common.js";
import { createDof, lensCoc } from "./dof.js";

const TAA_FS = FRAME_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var hdrT: texture_2d<f32>;
@group(0) @binding(2) var histT: texture_2d<f32>;
@group(0) @binding(3) var motionT: texture_2d<f32>;
@group(0) @binding(4) var depthT: texture_depth_2d;
@group(0) @binding(5) var lin: sampler;

fn tm(c: vec3f) -> vec3f { return c / (1.0 + luma(c)); }
fn itm(c: vec3f) -> vec3f { return c / max(1.0 - luma(c), 1e-4); }
fn toYCoCg(c: vec3f) -> vec3f { return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b); }
fn fromYCoCg(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

/** Catmull-Rom history fetch in 5 bilinear taps (Jimenez / Karis). */
fn histCR(uv: vec2f) -> vec3f {
  let size = F.outRes.xy;
  let p = uv * size; let c = floor(p - 0.5) + 0.5; let f = p - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (c - 1.0) / size; let t3 = (c + 2.0) / size; let t12 = (c + w2 / w12) / size;
  var r = vec4f(0.0);
  r += vec4f(textureSampleLevel(histT, lin, vec2f(t12.x, t0.y), 0.0).rgb, 1.0) * (w12.x * w0.y);
  r += vec4f(textureSampleLevel(histT, lin, vec2f(t0.x, t12.y), 0.0).rgb, 1.0) * (w0.x * w12.y);
  r += vec4f(textureSampleLevel(histT, lin, vec2f(t12.x, t12.y), 0.0).rgb, 1.0) * (w12.x * w12.y);
  r += vec4f(textureSampleLevel(histT, lin, vec2f(t3.x, t12.y), 0.0).rgb, 1.0) * (w3.x * w12.y);
  r += vec4f(textureSampleLevel(histT, lin, vec2f(t12.x, t3.y), 0.0).rgb, 1.0) * (w12.x * w3.y);
  return max(r.rgb / r.a, vec3f(0.0));
}

@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let rsize = vec2i(F.res.xy);
  // The render-resolution texel this output pixel falls in, with this frame's jitter removed.
  let uvJ = i.uv + F.jitter.xy;
  let rp = uvJ * F.res.xy;
  let c0 = clamp(vec2i(rp), vec2i(0), rsize - 1);
  // Neighbourhood statistics and the closest depth's motion vector.
  var m1 = vec3f(0.0); var m2 = vec3f(0.0);
  var best = 0.0; var bestPx = c0;
  var cur = vec3f(0.0); var wsum = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let q = clamp(c0 + vec2i(x, y), vec2i(0), rsize - 1);
    let s = tm(textureLoad(hdrT, q, 0).rgb);
    let yc = toYCoCg(s);
    m1 += yc; m2 += yc * yc;
    let d = textureLoad(depthT, q, 0);
    if (d > best) { best = d; bestPx = q; }
    // Reconstruction: weight each low-res sample by its distance to this output pixel (Gaussian fit of Blackman-Harris).
    let dv = (vec2f(q) + 0.5) - rp;
    let w = exp(-2.29 * dot(dv, dv));
    cur += s * w; wsum += w;
  } }
  cur /= max(wsum, 1e-4);
  let mean = m1 / 9.0; let sd = sqrt(max(m2 / 9.0 - mean * mean, vec3f(0.0)));
  var mv = textureLoad(motionT, bestPx, 0).xy;
  if (best <= 0.0) {
    // Sky: nothing wrote a motion vector. It is infinitely far, so only the camera's rotation moves it.
    let ndc = vec2f(uvJ.x * 2.0 - 1.0, 1.0 - uvJ.y * 2.0);
    let fp = F.invViewProj * vec4f(ndc, 0.5, 1.0);
    let pc = F.prevViewProj * vec4f(normalize(fp.xyz / fp.w), 0.0);
    mv = i.uv - (pc.xy / pc.w * vec2f(0.5, -0.5) + 0.5);
  }
  let huv = i.uv - mv;
  var blend = F.proj.w;
  if (any(huv < vec2f(0.0)) || any(huv > vec2f(1.0)) || F.misc.y < 1.0) { blend = 1.0; }
  var hist = toYCoCg(tm(histCR(huv)));
  // Variance clip toward the neighbourhood mean.
  let g = 1.25 + 1.0 * sat(1.0 - length(mv * F.outRes.xy) * 0.5);
  let lo = mean - sd * g; let hi = mean + sd * g;
  let cc = 0.5 * (hi + lo); let ee = 0.5 * (hi - lo) + 1e-5;
  let v = hist - cc; let u = abs(v / ee); let ma = max(u.x, max(u.y, u.z));
  if (ma > 1.0) { hist = cc + v / ma; }
  let h = fromYCoCg(hist);
  // Less history where the centre sample is well covered this frame (keeps upsampled detail crisp).
  let outc = mix(h, cur, blend);
  return vec4f(max(itm(outc), vec3f(0.0)), 1.0);
}`;

const DOWN_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  let uv = i.uv;
  let a = textureSampleLevel(src, lin, uv + t * vec2f(-2, -2), 0.0).rgb; let b = textureSampleLevel(src, lin, uv + t * vec2f(0, -2), 0.0).rgb;
  let c = textureSampleLevel(src, lin, uv + t * vec2f(2, -2), 0.0).rgb; let d = textureSampleLevel(src, lin, uv + t * vec2f(-2, 0), 0.0).rgb;
  let e = textureSampleLevel(src, lin, uv, 0.0).rgb; let f = textureSampleLevel(src, lin, uv + t * vec2f(2, 0), 0.0).rgb;
  let g = textureSampleLevel(src, lin, uv + t * vec2f(-2, 2), 0.0).rgb; let h = textureSampleLevel(src, lin, uv + t * vec2f(0, 2), 0.0).rgb;
  let k = textureSampleLevel(src, lin, uv + t * vec2f(2, 2), 0.0).rgb; let j = textureSampleLevel(src, lin, uv + t * vec2f(-1, -1), 0.0).rgb;
  let l = textureSampleLevel(src, lin, uv + t * vec2f(1, -1), 0.0).rgb; let m = textureSampleLevel(src, lin, uv + t * vec2f(-1, 1), 0.0).rgb;
  let n = textureSampleLevel(src, lin, uv + t * vec2f(1, 1), 0.0).rgb;
  var o = e * 0.125 + (a + c + g + k) * 0.03125 + (b + d + f + h) * 0.0625 + (j + l + m + n) * 0.125;
  return vec4f(min(o, vec3f(64.0)), 1.0);
}
@fragment fn fsFirst(i: FsOut) -> @location(0) vec4f {
  // Karis average on the first step: one hot texel (the sun, a runway light) must not flicker the whole bloom.
  let t = 1.0 / vec2f(textureDimensions(src));
  var o = vec3f(0.0); var ws = 0.0;
  for (var y = 0; y < 2; y++) { for (var x = 0; x < 2; x++) {
    let s = min(textureSampleLevel(src, lin, i.uv + t * (vec2f(f32(x), f32(y)) * 2.0 - 1.0), 0.0).rgb, vec3f(64.0));
    let w = 1.0 / (1.0 + dot(s, vec3f(0.2126, 0.7152, 0.0722)) * 0.25);
    o += s * w; ws += w;
  } }
  return vec4f(o / ws, 1.0);
}`;

const UP_FS = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var lin: sampler;
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(src));
  var o = textureSampleLevel(src, lin, i.uv, 0.0).rgb * 4.0;
  o += (textureSampleLevel(src, lin, i.uv + t * vec2f(-1, 0), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, 0), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(0, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(0, 1), 0.0).rgb) * 2.0;
  o += textureSampleLevel(src, lin, i.uv + t * vec2f(-1, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, -1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(-1, 1), 0.0).rgb + textureSampleLevel(src, lin, i.uv + t * vec2f(1, 1), 0.0).rgb;
  return vec4f(o / 16.0, 1.0);
}`;

const FINAL_FS = FRAME_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var hdrT: texture_2d<f32>;
@group(0) @binding(2) var bloomT: texture_2d<f32>;
@group(0) @binding(3) var lin: sampler;

// AgX (Troy Sobotka), the minimal fit by Benjamin Wrensch, with the "punchy"-leaning look applied in log space.
fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x; let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let inM = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let outM = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let minEv = -12.47393; let maxEv = 4.026069;
  var v = inM * max(c, vec3f(0.0));
  v = clamp(log2(max(v, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv));
  v = (v - minEv) / (maxEv - minEv);
  v = agxContrast(v);
  // Look: a little more contrast and saturation than base AgX, short of "punchy".
  let l = luma(v);
  v = pow(max(v, vec3f(0.0)), vec3f(1.12));
  v = l + (v - l) * 1.22;
  v = outM * v;
  return pow(max(v, vec3f(0.0)), vec3f(2.2));   // back to linear display light
}
// ACES, Stephen Hill's fitted RRT+ODT.
fn aces(c: vec3f) -> vec3f {
  let inM = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  let outM = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  var v = inM * c;
  let a = v * (v + 0.0245786) - 0.000090537; let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), vec3f(0.0), vec3f(1.0));
}
fn oetf(c: vec3f) -> vec3f { return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }

fn tmr(c: vec3f) -> vec3f { return c / (1.0 + luma(c)); }
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let px = vec2i(i.pos.xy);
  let size = vec2i(textureDimensions(hdrT));
  var c = textureLoad(hdrT, px, 0).rgb;
  // Contrast-adaptive sharpen in a compressed space: restores what the temporal filter softens, clamps ringing.
  let n = tmr(textureLoad(hdrT, clamp(px + vec2i(0, -1), vec2i(0), size - 1), 0).rgb);
  let s = tmr(textureLoad(hdrT, clamp(px + vec2i(0, 1), vec2i(0), size - 1), 0).rgb);
  let w = tmr(textureLoad(hdrT, clamp(px + vec2i(-1, 0), vec2i(0), size - 1), 0).rgb);
  let e = tmr(textureLoad(hdrT, clamp(px + vec2i(1, 0), vec2i(0), size - 1), 0).rgb);
  let m = tmr(c);
  let mn = min(m, min(min(n, s), min(w, e))); let mx = max(m, max(max(n, s), max(w, e)));
  let amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3f(1e-4)), vec3f(0.0), vec3f(1.0)));
  let k = -amp * (0.125 * F.dbg.x);
  let sh = clamp((m + (n + s + w + e) * k) / (1.0 + 4.0 * k), mn, mx);
  c = sh / max(1.0 - luma(sh), 1e-4);
  let bloom = textureSampleLevel(bloomT, lin, i.uv, 0.0).rgb;
  c = mix(c, bloom, F.look.z);
  // Lens: natural cos^4-like falloff, gentle.
  let q = (i.uv - 0.5) * vec2f(F.outRes.x / F.outRes.y, 1.0);
  let vig = 1.0 / pow(1.0 + dot(q, q) * F.look.w, 2.0);
  c *= vig;
  var o: vec3f;
  if (F.look.x < 0.5) { o = agx(c); } else if (F.look.x < 1.5) { o = aces(c * 0.6); } else { o = c / (1.0 + c); }
  o = oetf(clamp(o, vec3f(0.0), vec3f(1.0)));
  // Triangular dither, one 8-bit step wide.
  let r = hash22(vec2f(px) + F.misc.y * 7.13);
  o += (r.x + r.y - 1.0) / 255.0;
  return vec4f(o, 1.0);
}`;

export const WGSL = { taa: TAA_FS, down: DOWN_FS, up: UP_FS, final: FINAL_FS };

export async function createPost(gpu, frameBuffer, sizes) {
  const { device } = gpu;
  const { ow, oh } = sizes;
  const F16 = "rgba16float";
  const lin = device.createSampler({ minFilter: "linear", magFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const hist = [tex(gpu, "taa0", F16, ow, oh, "rs"), tex(gpu, "taa1", F16, ow, oh, "rs")];
  const levels = Math.max(3, Math.min(7, Math.floor(Math.log2(Math.min(ow, oh))) - 3));
  const dim = (k) => [Math.max(1, ow >> (k + 1)), Math.max(1, oh >> (k + 1))];
  const down = [], up = [];
  for (let k = 0; k < levels; k++) { const [w, h] = dim(k); down.push(tex(gpu, "bloomD" + k, F16, w, h, k === levels - 1 ? "rso" : "rs")); up.push(tex(gpu, "bloomU" + k, F16, w, h, "rs")); }
  const pTaa = await fullscreenPipeline(gpu, "taa", TAA_FS, [F16]);
  const pDown = await fullscreenPipeline(gpu, "bloom down", DOWN_FS, [F16]);
  const pDown0 = await fullscreenPipeline(gpu, "bloom down0", DOWN_FS, [F16], { entry: "fsFirst" });
  const pUp = await fullscreenPipeline(gpu, "bloom up", UP_FS, [{ format: F16, blend: { color: { srcFactor: "constant", dstFactor: "one-minus-constant" }, alpha: { srcFactor: "one", dstFactor: "zero" } } }]);
  const pCopy = await fullscreenPipeline(gpu, "bloom copy", UP_FS, [F16]);
  const pFinal = await fullscreenPipeline(gpu, "final", FINAL_FS, [gpu.format]);
  const U = { binding: 0, resource: { buffer: frameBuffer } };
  const views = { hist: hist.map((t) => t.createView()), down: down.map((t) => t.createView()), up: up.map((t) => t.createView()) };
  let taaGroups = null;
  const two = (p, view) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: lin }] });
  const gDown = [0, 1].map((h) => two(pDown0, views.hist[h])).concat();
  const gDownK = down.map((_, k) => (k === 0 ? null : two(pDown, views.down[k - 1])));
  const gUpFromDown = two(pCopy, views.down[levels - 1]);
  const gUpK = up.map((_, k) => (k === levels - 1 ? null : two(pUp, views.up[k + 1])));
  const gCopyDown = down.map((_, k) => two(pCopy, views.down[k]));
  const gFinal = [0, 1].map((h) => device.createBindGroup({ layout: pFinal.getBindGroupLayout(0), entries: [U, { binding: 1, resource: views.hist[h] }, { binding: 2, resource: views.up[0] }, { binding: 3, resource: lin }] }));
  const [mw, mh] = dim(levels - 1);
  const rowBytes = Math.ceil(mw * 8 / 256) * 256;
  const meterBuf = device.createBuffer({ size: rowBytes * mh, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let meterBusy = false, meterPending = false;
  const half = (h) => { const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 31, f = h & 1023; return s * (e === 0 ? f * 2 ** -24 : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * 2 ** (e - 15)); };
  let flip = 0;
  // Depth of field: off (null) unless setDof gave a lens. Its output replaces TAA's as bloom's and the final pass's input.
  const dof = await createDof(gpu, frameBuffer, { ow, oh, histViews: views.hist });
  let lens = null, dofGroups = null;
  return {
    hist, levels, dof,
    /**
     * The lens for depth of field, or null for none (the passes are then skipped: no cost). p: { focalMm, N, focus (m,
     * Infinity allowed), sensorH (mm), near (m, the frame's near plane), hex, rotation, debug, maxFrac }: see dof.js.
     */
    setDof(p) {
      lens = p;
      if (p) dof.setLens(lensCoc(p, oh, p.near ?? 0.3), p);
    },
    dofOn: () => !!lens,
    setInputs(hdrView, motionView, depthView) {
      dof.setDepth(depthView); dofGroups = null;
      taaGroups = [0, 1].map((h) => device.createBindGroup({ layout: pTaa.getBindGroupLayout(0), entries: [U, { binding: 1, resource: hdrView }, { binding: 2, resource: views.hist[1 - h] }, { binding: 3, resource: motionView }, { binding: 4, resource: depthView }, { binding: 5, resource: lin }] }));
    },
    /** TAA into the next history, bloom from it, then the display transform into `target`. */
    encode(enc, target, prof) {
      flip = 1 - flip;
      const run = (pipe, group, view, name, load = "clear", blendK = null) => {
        const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: load, storeOp: "store" }], timestampWrites: name ? prof?.writes(name) : undefined });
        pass.setPipeline(pipe); pass.setBindGroup(0, group);
        if (blendK !== null) pass.setBlendConstant([blendK, blendK, blendK, 1]);
        pass.draw(3); pass.end();
      };
      run(pTaa, taaGroups[flip], views.hist[flip], "taa");
      let src = flip;
      if (lens) {
        dof.encode(enc, flip, prof);
        dofGroups ??= { down: two(pDown0, dof.outView), final: device.createBindGroup({ layout: pFinal.getBindGroupLayout(0), entries: [U, { binding: 1, resource: dof.outView }, { binding: 2, resource: views.up[0] }, { binding: 3, resource: lin }] }) };
        src = 2;
      }
      run(pDown0, src === 2 ? dofGroups.down : gDown[flip], views.down[0], "bloom");
      for (let k = 1; k < levels; k++) run(pDown, gDownK[k], views.down[k]);
      // Upsample: each level starts as its own downsample, then the blurred coarser level is blended over it.
      run(pCopy, gUpFromDown, views.up[levels - 1]);
      for (let k = levels - 2; k >= 0; k--) { run(pCopy, gCopyDown[k], views.up[k]); run(pUp, gUpK[k], views.up[k], null, "load", 0.62); }
      run(pFinal, src === 2 ? dofGroups.final : gFinal[flip], target, "final");
      if (!meterBusy) { enc.copyTextureToBuffer({ texture: down[levels - 1] }, { buffer: meterBuf, bytesPerRow: rowBytes }, [mw, mh]); meterPending = true; }
    },
    /** Log-average and centre-weighted luminance of the pre-exposed frame, or null while a read is in flight. */
    async meter() {
      if (meterBusy || !meterPending) return null;
      meterBusy = true; meterPending = false;
      await meterBuf.mapAsync(GPUMapMode.READ);
      const d = new Uint16Array(meterBuf.getMappedRange().slice(0));
      meterBuf.unmap(); meterBusy = false;
      let s = 0, ws = 0, mx = 0;
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        const o = (y * rowBytes) / 2 + x * 4;
        const l = 0.2126 * half(d[o]) + 0.7152 * half(d[o + 1]) + 0.0722 * half(d[o + 2]);
        const cx = (x + 0.5) / mw - 0.5, cy = (y + 0.5) / mh - 0.5;
        const w = Math.exp(-(cx * cx + cy * cy) * 4);
        s += Math.log(Math.max(l, 1e-6)) * w; ws += w; mx = Math.max(mx, l);
      }
      return { logAvg: Math.exp(s / ws), max: mx };
    },
    current: () => hist[flip],
  };
}
