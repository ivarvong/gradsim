// The frame's render targets and post-processing:
//   1. scene      RGBA16F colour + DEPTH24 renderbuffers, 4x MSAA (tiers medium, high), at sceneScale x canvas
//   1a. depth     blitFramebuffer of the depth into a DEPTH24 texture, then the occlusion passes from it (gfx/occlusion.js),
//                 both for the next frame's surfaces (tiers with `ao`; docs/render-buffers.md)
//   2. resolve    blitFramebuffer into an RGBA16F texture (the MSAA resolve)
//   3. bloom      a mip chain of RGBA16F textures, half size down to 1/2^n: n downsamples with Jimenez's 13-tap
//                 filter (the first with Karis's luminance weighting against fireflies), n - 1 tent upsamples
//                 added into the level above (Jimenez 2014, "Next Generation Post Processing in Call of Duty:
//                 Advanced Warfare", SIGGRAPH Advances in Real-Time Rendering)
//   4. composite  to the canvas: bloom mixed in, scotopic shift, the tone curve (AgX and the day's look), sRGB, a corner vignette, dither (tone.js)
// Without float colour buffers (LDR), every pass tone-maps its own output (shading.js finish) into an RGBA8
// target, and the composite only copies it to the canvas.
import { program, texture2d, target, FULLSCREEN_VS, fullscreen } from "./gl.js";
import { TONE_GLSL } from "./tone.js";
import { createOcclusion } from "./occlusion.js";

/** Fraction of the image's light spread into the bloom, CHOSEN: a few per cent, the order of the eye's veiling glare. */
export const BLOOM_STRENGTH = 0.03;
/** Largest luminance (display units) a pixel brings into the bloom chain, CHOSEN: 64, about 6 stops over white. */
export const BLOOM_INPUT_LIMIT = 64;
/**
 * Local adaptation. The eye adapts to the luminance around where it looks, not only to the frame's mean: a lit street
 * seen over moonlit fields, or the sky round a low Sun over a darker landscape, is compressed towards the frame's key
 * instead of clipping. The local adapting luminance is the bloom chain's blur at 1/8 of the scene (Reinhard et al.
 * 2002, "Photographic tone reproduction", the local operator's surround; Ledda, Santos and Chalmers 2004, "A local model
 * of eye adaptation for high dynamic range images"): where it is brighter than LOCAL_START (display units) the image is
 * scaled by (LOCAL_START / L_local)^LOCAL_STRENGTH, never brightened. CHOSEN: LOCAL_START 0.45, 1.3 stops over display
 * mid-grey, so lit ground by day (concrete, paint) is left alone and only what is far over the frame's key is
 * compressed (the sky round the Sun, lit streets at night); LOCAL_STRENGTH 0.45, so a region four stops over the start
 * keeps two of them (the halo at a sharp bright-dark edge stays under a stop).
 */
export const LOCAL_STRENGTH = 0.45, LOCAL_LEVEL = 2, LOCAL_START = 0.45;

const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform vec2 u_texel; uniform float u_karis;
in vec2 v_uv; out vec4 o;
// On the first level, each sample's luminance is limited to BLOOM_INPUT_LIMIT display units (colour scaled): a disc
// thousands of times over white (the Moon, the Sun) otherwise fills the coarsest levels and shows as their blocks.
vec3 s(vec2 d) {
  vec3 c = texture(u_src, v_uv + d * u_texel).rgb;
  if (u_karis > 0.5) { float y = dot(c, vec3(0.2126, 0.7152, 0.0722)); c *= min(1.0, ${BLOOM_INPUT_LIMIT.toFixed(1)} / max(y, 1e-6)); }
  return c;
}
float w(vec3 c) { return u_karis > 0.5 ? 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))) : 1.0; }
vec3 box(vec3 a, vec3 b, vec3 c, vec3 d) { float wa = w(a), wb = w(b), wc = w(c), wd = w(d); return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd); }
void main() {
  vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2)), d = s(vec2(-2, 0)), e = s(vec2(0, 0)), f = s(vec2(2, 0));
  vec3 g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2)), j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
  vec3 r = box(j, k, l, m) * 0.5 + (box(a, b, d, e) + box(b, c, e, f) + box(d, e, g, h) + box(e, f, h, i)) * 0.125;
  o = vec4(r, 1.0);
}`;
const UP_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform vec2 u_texel;
in vec2 v_uv; out vec4 o;
void main() {
  vec3 r = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0) / 16.0;
    r += w * texture(u_src, v_uv + vec2(x, y) * u_texel).rgb;
  }
  o = vec4(r, 1.0);
}`;
const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_scene; uniform sampler2D u_bloom; uniform float u_bloomOn; uniform sampler2D u_local; uniform float u_localScale; uniform float u_exposure; uniform float u_ldr; uniform vec3 u_white; uniform float u_bloomScale;
uniform float u_upscale;
uniform sampler2D u_cabin;
uniform bool u_hasCabin;
uniform vec4 u_tan;       // the view's tangents: left, right, bottom, top
uniform vec4 u_sunCam;    // the Sun's direction in camera axes (x right, y up, z forward), w: its angular radius (rad)
uniform vec3 u_sunE;      // its illuminance at the eye x exposure (pre-exposed display units x sr); 0: no glare
uniform vec3 u_sunUv;     // where its disc is on screen (uv), z: the disc's luminance as drawn when unobstructed
in vec2 v_uv; out vec4 o;
// The eye's glare round the Sun ([CIE135] general glare equation without its sub-pixel core term, as gfx/glare.js
// haloPsf, a 40-year-old with brown eyes): luminance = E x PSF(theta). The sky pass draws the disc at its true size and
// luminance; without this its glare was only the bloom chain's 3 %, and the Sun showed as a small white dot (the
// "stray dot" above the flight-path marker, 29 November). Occlusion: the resolved scene read at the disc against the
// disc as drawn unobstructed (a cloud, a hill or the airframe in front lowers it); off screen, faded out at the edges.
float halo(float t) {
  float t2 = t * t;
  return 0.99147 * 1.5e5 / pow(1.0 + t2 / 0.002025, 1.5) + 1.17055 * (400.0 / (1.0 + t2 / 0.01) + 3e-8 * t2 + 0.5 * (1300.0 / pow(1.0 + t2 / 0.01, 1.5) + 0.8 / sqrt(1.0 + t2 / 0.01))) + 1.25e-3;
}
vec3 sunGlare(vec2 uv) {
  if (u_sunE.g <= 0.0) return vec3(0.0);
  float vis = 0.0;
  vec2 ts = 1.0 / vec2(textureSize(u_scene, 0));
  for (int k = 0; k < 5; k++) {
    vec2 o2 = k == 0 ? vec2(0.0) : vec2(k == 1 ? 1.0 : (k == 2 ? -1.0 : 0.0), k == 3 ? 1.0 : (k == 4 ? -1.0 : 0.0)) * 1.5;
    vis += dot(texture(u_scene, u_sunUv.xy + o2 * ts).rgb, vec3(0.2126, 0.7152, 0.0722));
  }
  vis = clamp(vis / 5.0 / max(u_sunUv.z, 1e-6), 0.0, 1.0);
  vec2 edge = min(u_sunUv.xy, 1.0 - u_sunUv.xy);
  vis *= smoothstep(0.0, 0.03, min(edge.x, edge.y));
  if (vis <= 0.0) return vec3(0.0);
  vec3 d = normalize(vec3(mix(u_tan.x, u_tan.y, uv.x), mix(u_tan.z, u_tan.w, uv.y), 1.0));
  float th = acos(clamp(dot(d, u_sunCam.xyz), -1.0, 1.0));
  if (th < u_sunCam.w) return vec3(0.0);                // the disc itself is the sky pass's
  return u_sunE * halo(degrees(th)) * vis;
}
${TONE_GLSL}
// The scene to the canvas when the canvas has more pixels than the scene (a 3x phone: the scene at 2x, the canvas at the
// screen's own 3x, so the browser never stretches it): Catmull-Rom (Keys 1981, cubic convolution a = -0.5) from 5
// bilinear taps with the corner taps dropped (Jimenez 2016, "Filmic SMAA", the TAA history fetch), then clamped to the
// four nearest texels' range so its negative lobes do not ring at high-contrast HDR edges. Sharper than the bilinear
// stretch it replaces (which was the browser's, from a 2x canvas), and no stair-steps: the edges were resolved by the
// scene's MSAA at 2x.
vec3 upscaled(vec2 uv) {
  vec2 size = vec2(textureSize(u_scene, 0)), p = uv * size - 0.5, f = fract(p), c = floor(p) + 0.5;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) / size, t3 = (c + 2.0) / size, t12 = (c + w2 / w12) / size;
  vec3 r = texture(u_scene, vec2(t12.x, t0.y)).rgb * (w12.x * w0.y) + texture(u_scene, vec2(t0.x, t12.y)).rgb * (w0.x * w12.y)
         + texture(u_scene, t12).rgb * (w12.x * w12.y) + texture(u_scene, vec2(t3.x, t12.y)).rgb * (w3.x * w12.y) + texture(u_scene, vec2(t12.x, t3.y)).rgb * (w12.x * w3.y);
  r /= w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  ivec2 q = ivec2(floor(p)), m = ivec2(size) - 1;
  vec3 a = texelFetch(u_scene, clamp(q, ivec2(0), m), 0).rgb, b = texelFetch(u_scene, clamp(q + ivec2(1, 0), ivec2(0), m), 0).rgb;
  vec3 d = texelFetch(u_scene, clamp(q + ivec2(0, 1), ivec2(0), m), 0).rgb, e = texelFetch(u_scene, clamp(q + ivec2(1, 1), ivec2(0), m), 0).rgb;
  return clamp(r, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));
}
// Corner darkening in display space, CHOSEN: none inside about 0.74 of the half-diagonal, 18 % at the corner.
// After the tone curve, so it does not move the exposure the scene was metered for. The panel sits inside the clear
// region. A history buffer for TAA would not fit the phone GPU budget (budgets.json); the scene is MSAA'd and the
// upscale is Catmull-Rom.
vec3 vignette(vec3 col, vec2 uv) {
  vec2 q = uv * 2.0 - 1.0;
  return col * mix(1.0, 0.82, smoothstep(0.55, 1.35, dot(q, q)));
}
void main() {
  vec3 c = u_upscale > 0.5 ? upscaled(v_uv) : texture(u_scene, v_uv).rgb;
  if (u_ldr > 0.5) {
    if (u_hasCabin) {
      vec4 cabin = texture(u_cabin, v_uv);
      c = cabin.rgb + c * (1.0 - cabin.a);
    }
    o = vec4(vignette(c, v_uv), 1.0); return;
  }
  c += sunGlare(v_uv);
  if (u_bloomOn > 0.5) {
    float Ll = dot(texture(u_local, v_uv).rgb * u_localScale, vec3(0.2126, 0.7152, 0.0722));
    c = mix(c, texture(u_bloom, v_uv).rgb * u_bloomScale, ${BLOOM_STRENGTH});
    c *= min(1.0, pow(${LOCAL_START} / max(Ll, 1e-6), ${LOCAL_STRENGTH}));
  }
  // The seated pilot sees the cabin in front of all exterior layers.
  // Its glass already carries the reflected colour and Fresnel opacity.
  if (u_hasCabin) {
    vec4 cabin = texture(u_cabin, v_uv);
    c = cabin.rgb + c * (1.0 - cabin.a);
  }
  c = srgbEncode(filmicTone(scotopic(c * u_white, u_exposure), toeFor(u_exposure)));
  c = vignette(c, v_uv);
  o = vec4(c + (ign(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

// Class ids (pipeline.classes): a pixel whose resolved depth differs from the copy kept at the last mark is the marker's.
const MARK_FS = `#version 300 es
uniform sampler2D u_depth; uniform sampler2D u_prev; uniform float u_id;
out vec4 o;
void main() {
  float d = texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r;
  if (d == texelFetch(u_prev, ivec2(gl_FragCoord.xy), 0).r) discard;
  o = vec4(u_id, 0.0, 0.0, 1.0);
}`;
const COPY_FS = `#version 300 es
uniform sampler2D u_depth;
out vec4 o;
void main() { o = vec4(texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r); }`;

export function createPipeline(gl, caps, vao) {
  const fmt = caps.colour;
  const down = program(gl, FULLSCREEN_VS, DOWN_FS), up = program(gl, FULLSCREEN_VS, UP_FS), comp = program(gl, FULLSCREEN_VS, COMPOSITE_FS);
  let size = null, scene = null, resolve = null, chain = [], tier = null, lastCanvas = null;
  // What the last composite was (or is to be) made from, for again(); `held`: end() leaves the composite to again().
  const last = { on: false, cw: 0, ch: 0, exposure: 0, white: [0, 0, 0], glare: null, src: null };
  let held = false, cabin = null, hasCabin = false;
  function freeCabin() {
    if (!cabin) return;
    if (cabin.colour) { gl.deleteRenderbuffer(cabin.colour); gl.deleteFramebuffer(cabin.resolve); }
    gl.deleteTexture(cabin.tex); gl.deleteRenderbuffer(cabin.depth); gl.deleteFramebuffer(cabin.fb);
    cabin = null;
  }
  // The scene's depth resolved to a texture after each frame (for the occlusion passes, and for the next frame's readers:
  // gfx/occlusion.js), when the tier has ambient occlusion or a debug or capture view asked for it.
  const occlusion = createOcclusion(gl, caps, vao);
  const depthStub = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, depthStub); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.bindTexture(gl.TEXTURE_2D, null);
  let classProg = null, classT = null;
  let depth = null, depthValid = false, wantDepth = false, debugView = null, lastView = null, aoOff = false;
  // The multisampled scene target (colour and depth renderbuffers) is kept at the largest size the tier is drawn at
  // (`cap`), and a smaller scene is drawn into its corner through the viewport: a change of the render scale then
  // reallocates only the single-sample targets after it (resolve, depth, occlusion, bloom), and not the 4x buffers,
  // which were most of the 33 to 108 ms frame a change cost (gradsim-pacing-2026-12-12). Without MSAA the scene's
  // colour is itself a texture read at its own size, so it is allocated at the scene's size as before.
  let ms = null;          // { fb, colour, depth, samples, obtained, w, h, key }: the multisampled target and its size
  const freeSized = () => {
    if (depth) { gl.deleteFramebuffer(depth.fb); gl.deleteTexture(depth.t); depth = null; depthValid = false; }
    occlusion.allocate(0, 0, null);
    // Without MSAA the scene's own target (colour texture and depth renderbuffer) is sized with the scene.
    if (scene?.tex) { gl.deleteTexture(scene.tex); gl.deleteRenderbuffer(scene.depth); gl.deleteFramebuffer(scene.fb); }
    if (resolve) { gl.deleteFramebuffer(resolve.fb); gl.deleteTexture(resolve.t); }
    for (const c of chain) { gl.deleteFramebuffer(c.fb); gl.deleteTexture(c.t); }
    scene = resolve = null; chain = []; last.on = false; last.src = null;
  };
  const freeMs = () => {
    if (!ms) return;
    for (const rb of [ms.colour, ms.depth]) if (rb) gl.deleteRenderbuffer(rb);
    gl.deleteFramebuffer(ms.fb); ms = null;
  };
  const free = () => { freeSized(); freeMs(); freeCabin(); };
  // Per sample count: whether the driver completes such a target and the samples it really gives. Asked once (at boot,
  // `verify`): both questions wait for the GPU to finish what it was given, which at a tier change in flight was most of
  // a 100 ms frame (59 ms in checkFramebufferStatus alone, gradsim-pacing-2026-12-12).
  const verified = new Map();
  /** The scene's framebuffer: colour (multisampled renderbuffer, or a texture without MSAA) and depth, `w` x `h`. */
  function sceneTarget(w, h, samples) {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const depthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
    if (samples > 0) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    else gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    let colour = null, tex = null;
    if (samples > 0) {
      colour = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, colour);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt.internal, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colour);
    } else {
      tex = texture2d(gl, w, h, fmt.internal, fmt.format, fmt.type);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    }
    let known = verified.get(samples);
    if (!known) {
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      // The samples the driver actually gave (it may round the request up, or down to what the format supports).
      let obtained = 0;
      if (colour) { gl.bindRenderbuffer(gl.RENDERBUFFER, colour); obtained = gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_SAMPLES); gl.bindRenderbuffer(gl.RENDERBUFFER, null); }
      known = { ok, obtained };
      verified.set(samples, known);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!known.ok) throw new Error("scene render target incomplete");
    return { fb, colour, depth: depthRb, tex, samples, obtained: known.obtained, w, h };
  }
  /** The targets for a scene of `w` x `h` at tier `t`, the multisampled ones at least `cap` ([w, h]) in size. */
  function allocate(w, h, t, cap) {
    const samples = Math.min(t.msaa, caps.msaa);
    freeSized();
    if (samples > 0) {
      const cw = Math.max(w, cap[0]), ch = Math.max(h, cap[1]);
      if (!ms || ms.samples !== samples || ms.w < w || ms.h < h || ms.w !== cw || ms.h !== ch) { freeMs(); ms = sceneTarget(cw, ch, samples); }
      scene = { fb: ms.fb, colour: ms.colour, depth: ms.depth, tex: null, samples, w, h, asked: t.msaa, obtained: ms.obtained, stored: [ms.w, ms.h] };
    } else {
      freeMs();
      const st = sceneTarget(w, h, 0);
      scene = { ...st, asked: t.msaa, stored: [w, h] };
    }
    if (samples > 0) { const t2 = texture2d(gl, w, h, fmt.internal, fmt.format, fmt.type); resolve = { t: t2, fb: target(gl, t2) }; }
    const ao = aoOff ? null : (t.ao ?? null);
    if (ao || wantDepth) {
      const dt = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, dt);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const dfb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, dfb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, dt, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      depth = { t: dt, fb: dfb };
      occlusion.allocate(w, h, ao);
    }
    const levels = caps.hdr ? t.bloom : 0;
    for (let k = 1, cw = w, ch = h; k <= levels; k++) {
      cw = Math.max(1, cw >> 1); ch = Math.max(1, ch >> 1);
      const tt = texture2d(gl, cw, ch, fmt.internal, fmt.format, fmt.type);
      chain.push({ t: tt, fb: target(gl, tt), w: cw, h: ch });
    }
  }
  const pass = (p, src, srcW, srcH, out, extra) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform1i(p.uniforms.u_src, 0);
    gl.uniform2f(p.uniforms.u_texel, 1 / srcW, 1 / srcH);
    if (extra) extra();
    fullscreen(gl, vao, out.w, out.h);
  };
  return {
    /** At boot: make and check a small scene target for each sample count in `list` (the tiers'), so a tier change does not. */
    verify(list) {
      for (const n of new Set(list.map((m) => Math.min(m, caps.msaa)))) {
        if (verified.has(n)) continue;
        const t = sceneTarget(4, 4, n);
        for (const rb of [t.colour, t.depth]) if (rb) gl.deleteRenderbuffer(rb);
        if (t.tex) gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fb);
      }
    },
    /** Counts for the README and checks: the last frame's targets and passes. */
    describe() {
      if (!scene) return null;
      return { depth: !!depth, occlusion: occlusion.describe(), hdr: caps.hdr, format: caps.hdr ? "RGBA16F" : "RGBA8", samples: scene.samples, asked: scene.asked, obtained: scene.obtained, scene: [scene.w, scene.h], canvas: lastCanvas, upscale: lastCanvas && lastCanvas[0] > scene.w * 1.01 ? "catmull-rom" : "none",
        bloom: chain.map((c) => [c.w, c.h]), passes: 1 + (resolve ? 1 : 0) + (chain.length ? 2 * chain.length - 1 : 0) + 1 };
    },
    /**
     * The last frame's resolved scene (pre-exposed HDR) for reflections in this one, or null (no MSAA resolve: the scene
     * target itself is being drawn into, or an 8-bit display-encoded target).
     */
    previous: () => (resolve && caps.hdr ? resolve.t : null),
    /**
     * A blurred copy of the last frame for wide reflections: bloom level 1 (a quarter of the scene) after the upsamples,
     * the sum of the levels from it down, and the factor that makes it their mean; null without a bloom chain.
     */
    previousBlurred: () => (resolve && caps.hdr && chain.length > 1 ? { t: chain[1].t, scale: 1 / (chain.length - 1) } : null),
    /** Last frame's occlusion and depth for this frame's surfaces (gfx/occlusion.js): textures (stand-ins when there are none) and whether each holds a frame. */
    occlusion: () => ({ texture: occlusion.texture(), valid: occlusion.valid(), depth: depth && depthValid ? depth.t : depthStub, depthValid: !!(depth && depthValid), view: lastView }),
    /** Forget last frame's occlusion and depth: the view jumped, or the scene's frame changed. */
    resetHistory() { occlusion.reset(); depthValid = false; },
    /** Keep the depth texture on a tier without ambient occlusion (debug views, capture); and the debug view drawn over the canvas: null, "ao", "contact", "depth", "normal". */
    setDebug(view) { debugView = view ?? null; if (view && !wantDepth) { wantDepth = true; size = null; } },
    /** Ambient occlusion and contact shadows off or on whatever the tier says (a comparison, a timing). */
    setOcclusion(on) { if (aoOff === !on) return; aoOff = !on; size = null; depthValid = false; },
    /**
     * Ground truth of the last frame at the scene's resolution (dataset capture; docs/render-buffers.md): Float32Arrays
     * `depth` (metres along the view axis; Infinity where nothing was drawn) and `normal` (unit, scene axes: x east,
     * y up, z south; 0 where nothing was drawn), rows from the bottom. Null without float colour targets or before a frame.
     */
    buffers() {
      if (!depth || !depthValid || !lastView || !gl.getExtension("EXT_color_buffer_float")) { if (!wantDepth) { wantDepth = true; size = null; } return null; }
      const t = texture2d(gl, scene.w, scene.h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST), fb = target(gl, t);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      occlusion.debug(4, depth.t, lastView, scene.w, scene.h);
      const px = new Float32Array(scene.w * scene.h * 4);
      gl.readPixels(0, 0, scene.w, scene.h, gl.RGBA, gl.FLOAT, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
      const n = scene.w * scene.h, d = new Float32Array(n), nm = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { const z = px[i * 4 + 3]; d[i] = z > 1e8 ? Infinity : z; nm[i * 3] = px[i * 4]; nm[i * 3 + 1] = px[i * 4 + 1]; nm[i * 3 + 2] = px[i * 4 + 2]; }
      return { width: scene.w, height: scene.h, depth: d, normal: nm };
    },
    /**
     * Class ids for the frame being drawn (dataset capture; docs/render-buffers.md): which draw owns each pixel's depth.
     * Call after begin(); then `mark(id)` after each thing that writes depth (the pixels whose depth changed since the
     * last mark get `id`, 1 to 255), `cleared()` after the depth buffer is cleared, and `read()` at the end of the scene
     * for a Uint8Array (rows from the bottom; 0: nothing wrote depth, the sky). Each mark resolves the depth and draws
     * two full-screen passes outside the scene target, so this is for capture frames only. During such a frame
     * u_sceneDepth holds this frame's depth so far, not last frame's. Null without a depth texture or float targets.
     */
    classes() {
      if (!depth || !gl.getExtension("EXT_color_buffer_float")) { if (!wantDepth) { wantDepth = true; size = null; } return null; }
      classProg ??= { mark: program(gl, FULLSCREEN_VS, MARK_FS), copy: program(gl, FULLSCREEN_VS, COPY_FS) };
      if (!classT || classT.w !== scene.w || classT.h !== scene.h) {
        if (classT) for (const x of [classT.id, classT.prev]) { gl.deleteFramebuffer(x.fb); gl.deleteTexture(x.t); }
        const id = texture2d(gl, scene.w, scene.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST), prev = texture2d(gl, scene.w, scene.h, gl.R32F, gl.RED, gl.FLOAT, gl.NEAREST);
        classT = { w: scene.w, h: scene.h, id: { t: id, fb: target(gl, id) }, prev: { t: prev, fb: target(gl, prev) } };
      }
      const clearTo = (fb, v) => { gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.clearColor(v, v, v, v); gl.clear(gl.COLOR_BUFFER_BIT); gl.clearColor(0, 0, 0, 0); };
      const back = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb); gl.viewport(0, 0, scene.w, scene.h); };
      clearTo(classT.id.fb, 0); clearTo(classT.prev.fb, 1); back();
      return {
        mark(id) {
          const test = gl.isEnabled(gl.DEPTH_TEST), blend = gl.isEnabled(gl.BLEND), mask = gl.getParameter(gl.DEPTH_WRITEMASK);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, depth.fb);
          gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
          gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, classT.prev.t);
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, depth.t);
          gl.bindFramebuffer(gl.FRAMEBUFFER, classT.id.fb);
          gl.useProgram(classProg.mark.p); gl.uniform1i(classProg.mark.uniforms.u_depth, 0); gl.uniform1i(classProg.mark.uniforms.u_prev, 1); gl.uniform1f(classProg.mark.uniforms.u_id, id / 255);
          fullscreen(gl, vao, scene.w, scene.h);
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
          gl.bindFramebuffer(gl.FRAMEBUFFER, classT.prev.fb);
          gl.useProgram(classProg.copy.p); gl.uniform1i(classProg.copy.uniforms.u_depth, 0);
          fullscreen(gl, vao, scene.w, scene.h);
          gl.bindTexture(gl.TEXTURE_2D, null); gl.bindVertexArray(null);
          if (test) gl.enable(gl.DEPTH_TEST); if (blend) gl.enable(gl.BLEND); gl.depthMask(mask);
          back();
        },
        cleared() { clearTo(classT.prev.fb, 1); back(); },
        read() {
          const px = new Uint8Array(scene.w * scene.h * 4), out = new Uint8Array(scene.w * scene.h);
          gl.bindFramebuffer(gl.FRAMEBUFFER, classT.id.fb); gl.readPixels(0, 0, scene.w, scene.h, gl.RGBA, gl.UNSIGNED_BYTE, px); back();
          for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
          return out;
        },
      };
    },
    /**
     * Bind the scene target for a canvas of cw x ch at tier `t`, drawn at sw x sh; `full` ([w, h]): the size the tier
     * draws at its full render scale (the multisampled buffers are kept at that, so a smaller scale costs no
     * reallocation of them). Reallocates when the size or the tier's targets change.
     */
    begin(cw, ch, t, sw = cw * t.sceneScale, sh = ch * t.sceneScale, full = null) {
      const w = Math.max(1, Math.round(sw)), h = Math.max(1, Math.round(sh));
      const cap = full ? [Math.max(1, Math.round(full[0])), Math.max(1, Math.round(full[1]))] : [w, h];
      const key = `${t.msaa} ${t.bloom} ${aoOff ? null : JSON.stringify(t.ao ?? null)} ${cap[0]}x${cap[1]}`;
      if (!size || size[0] !== w || size[1] !== h || tier !== key) { allocate(w, h, t, cap); size = [w, h]; tier = key; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
      gl.viewport(0, 0, w, h);
      hasCabin = false;
      return scene;
    },
    // One draw of the existing 3D cabin, with its own depth. Retain its
    // target across pacer steps so resizing the world does not churn it.
    drawCabin(w, h, draw, antialias) {
      if (cabin?.w !== w || cabin?.h !== h) {
        freeCabin();
        // Cover subpixel geometry (pointers, fine bezels, screws) at 1x.
        // Bound storage independently of the world's quality governor.
        cabin = sceneTarget(w, h, antialias && w * h <= 2100000 ? Math.min(4, caps.msaa) : 0);
        if (cabin.colour) {
          cabin.tex = texture2d(gl, w, h, fmt.internal, fmt.format, fmt.type);
          cabin.resolve = target(gl, cabin.tex);
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, cabin.fb);
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      draw();
      if (cabin.colour) {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, cabin.resolve);
        gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
      gl.viewport(0, 0, scene.w, scene.h);
      hasCabin = true;
    },
    /** Resolve, bloom and composite to the canvas (cw x ch). */
    end(cw, ch, exposure, white, glare = null, view = null) {
      lastCanvas = [cw, ch];
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
      let src = scene.tex;
      // The frame's depth to a texture (the multisampled buffer's resolve takes one sample), then the occlusion passes
      // from it: both are read by the next frame's surfaces.
      if (depth && view) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, depth.fb);
        gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        depthValid = true; lastView = view;
        occlusion.run(depth.t, view);
        gl.depthMask(true);
      }
      if (resolve) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolve.fb);
        gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        src = resolve.t;
      }
      if (chain.length) {
        let w = scene.w, h = scene.h, from = src;
        chain.forEach((c, k) => { pass(down, from, w, h, c, () => gl.uniform1f(down.uniforms.u_karis, k === 0 ? 1 : 0)); from = c.t; w = c.w; h = c.h; });
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        for (let k = chain.length - 1; k > 0; k--) pass(up, chain[k].t, chain[k].w, chain[k].h, chain[k - 1]);
        gl.disable(gl.BLEND);
      }
      last.on = true; last.cw = cw; last.ch = ch; last.exposure = exposure; last.glare = glare; last.src = src;
      last.white[0] = white[0]; last.white[1] = white[1]; last.white[2] = white[2];
      // Held: nothing reaches the canvas in this frame, so nothing would send the frame's commands to the GPU before
      // the next one; flushed here, the GPU has the whole refresh for them.
      if (!held) composite(last); else gl.flush();
    },
    /**
     * Leave the composite out of end(): the frame is finished in its targets and reaches the canvas when again() is
     * called. The page does that one refresh later (flight-page.js, "late"), so that what the browser is given for a
     * refresh is one cheap pass over a scene the GPU has had a whole refresh to finish, whatever the scene cost.
     */
    hold(on) { held = !!on; },
    /**
     * The last frame's picture to the canvas once more, from the targets it left: the composite pass alone, nothing
     * else touched. For a refresh of the display the page does not draw a new frame on (gfx/pacer.js): the canvas
     * then has a picture for every refresh, the same one twice, and the browser shows them in order. False before the
     * first frame.
     */
    again() {
      if (!last.on || !scene) return false;
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      composite(last);
      gl.bindVertexArray(null);
      return true;
    },
  };
  function composite({ cw, ch, exposure, white, glare, src }) {
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(comp.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform1i(comp.uniforms.u_scene, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, chain.length ? chain[0].t : src); gl.uniform1i(comp.uniforms.u_bloom, 1);
      gl.uniform1f(comp.uniforms.u_bloomOn, chain.length ? 1 : 0); gl.uniform1f(comp.uniforms.u_exposure, exposure);
      gl.uniform1f(comp.uniforms.u_ldr, caps.hdr ? 0 : 1);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, hasCabin ? cabin.tex : src);
      gl.uniform1i(comp.uniforms.u_cabin, 3); gl.uniform1i(comp.uniforms.u_hasCabin, hasCabin ? 1 : 0);
      gl.uniform1f(comp.uniforms.u_upscale, cw > scene.w * 1.01 || ch > scene.h * 1.01 ? 1 : 0);
      gl.uniform3fv(comp.uniforms.u_sunE, glare ? glare.E : [0, 0, 0]);
      if (glare) { gl.uniform4fv(comp.uniforms.u_tan, glare.tan); gl.uniform4fv(comp.uniforms.u_sunCam, glare.cam); gl.uniform3fv(comp.uniforms.u_sunUv, glare.uv); }
      gl.uniform3fv(comp.uniforms.u_white, white); gl.uniform1f(comp.uniforms.u_bloomScale, 1 / Math.max(1, chain.length));
      // The local adaptation's surround: level LOCAL_LEVEL of the chain after the upsamples holds the sum of the levels
      // from it to the last, each a wider blur of the image; divided by their count, a multi-scale surround.
      const li = Math.min(LOCAL_LEVEL, Math.max(0, chain.length - 1));
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, chain.length ? chain[li].t : src); gl.uniform1i(comp.uniforms.u_local, 2);
      gl.uniform1f(comp.uniforms.u_localScale, 1 / Math.max(1, chain.length - li));
      fullscreen(gl, vao, cw, ch);
      if (debugView && depth && depthValid && lastView) occlusion.debug(["ao", "contact", "depth", "normal"].indexOf(debugView), depth.t, lastView, cw, ch);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }
}
