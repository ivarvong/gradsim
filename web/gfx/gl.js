// Small WebGL2 helpers shared by the renderer's passes: programs with the frame's uniform block and common texture
// units, render targets, and the full-screen triangle.

/**
 * Texture units every scene program may read without binding them itself (bound once per frame by render.js).
 * Layers use units 0 to 2 for their own textures.
 */
export const UNITS = { u_detail: 3, u_ground: 4, u_trans: 5, u_sky: 6, u_imgArray: 10, u_imgPages: 11, u_objShadow: 13, u_cityHeight: 15, u_cloudShadow: 16, u_occlusion: 17, u_sceneDepth: 18 };   // 14 is the water pass's previous-frame blur (layers/water.js)

/** The uniform block binding point of the frame block. */
export const FRAME_BINDING = 0;

/**
 * Compile and link. `gl.simDefines` (set once by the renderer, e.g. "#define LDR 1") is inserted after #version.
 * Binds the Frame block if the program uses it, and points the common samplers at their units.
 */
/**
 * Precision for every program, inserted before its own declarations (a shader's own later statement still wins).
 * GLSL ES 3.00 (section 4.5.4) gives sampler2D and samplerCube a DEFAULT of lowp in both stages, and float no default in
 * fragment shaders; drivers that honour lowp and mediump (Apple GPUs run them as 16-bit) then return 10-bit-mantissa
 * values from every texture() of an undeclared sampler: heights, depths, sky tables, the cloud plan. So: highp for
 * floats, ints and every sampler type the page uses. Costs nothing where the driver ignores precision.
 */
export const PRECISION = "precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; " +
  "precision highp sampler3D; precision highp usampler2D; precision highp isampler2D; precision highp samplerCube; precision highp sampler2DShadow;\n";
/**
 * A hash for every program (prelude, after the precision): from the floats' bits through integer mixing (a 32-bit
 * avalanche after Wang and the "lowbias32" constants), uniform in [0, 1). It replaces fract(sin(x) * 43758.5453),
 * which degenerates into stripes and blocks on GPUs whose sin() is accurate only over a small range (mobile GPUs: the
 * arguments here reached 10^5), the banding seen across the phone's runway (29 November).
 */
export const HASH = `float simHash(vec2 p) { uvec2 u = floatBitsToUint(p); uint h = u.x * 0x8da6b343u ^ (u.y + 0x9e3779b9u) * 0xd8163841u;
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16; return float(h >> 8) * (1.0 / 16777216.0); }
float simHash(float x) { return simHash(vec2(x, 0.618)); }
`;
// SAMPLER_2D, _3D, _CUBE, _2D_SHADOW, _2D_ARRAY, _2D_ARRAY_SHADOW, _CUBE_SHADOW, and the integer and unsigned 2D, 3D, cube, array ones.
const SAMPLER_TYPES = new Set([0x8b5e, 0x8b5f, 0x8b60, 0x8b62, 0x8dc1, 0x8dc4, 0x8dc5, 0x8dca, 0x8dcb, 0x8dcc, 0x8dcf, 0x8dd2, 0x8dd3, 0x8dd4, 0x8dd7]);
/**
 * The most samplers any one program may use. A WebGL 2 fragment shader is sure of 16 texture units
 * (MAX_TEXTURE_IMAGE_UNITS; phones have exactly that), and a program over it does not link. CHOSEN 12: four spare, so a
 * feature that adds a sampler to the shared GLSL does not break the ground's programs on the day it lands. The gate
 * holds every program to it (budget_check.py "samplers"); test/samplers.test.mjs holds the shared GLSL's own count.
 */
export const SAMPLER_LIMIT = 12;
/** The names of the samplers among a program's active uniforms ({ name, type, size } each), an array's once per element. Pure. */
export function samplersOf(activeUniforms) {
  const out = [];
  for (const u of activeUniforms) if (SAMPLER_TYPES.has(u.type)) for (let k = 0; k < u.size; k++) out.push(u.name);
  return out;
}
/** The names of the samplers a GLSL source declares (comments ignored): an upper bound on what a program with it uses. Pure. */
export function declaredSamplers(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  return [...new Set([...code.matchAll(/\buniform\s+(?:(?:highp|mediump|lowp)\s+)?[iu]?sampler\w+\s+(\w+)/g)].map((m) => m[1]))];
}
/**
 * A program from vertex and fragment GLSL: { p, uniforms } (uniforms by name; samplers named in UNITS bound to their
 * units). Nothing here waits for the driver: both stages are compiled and the program linked, and the first read of
 * `p` or `uniforms` checks the result and looks up the uniforms (which waits, if the driver is not done). Programs made
 * at start-up are finished by warmPrograms before the first frame, off the main thread with KHR_parallel_shader_compile:
 * asking a fresh program for its status blocks until it is compiled, and 55 programs asked one after the other in a
 * row were most of the 1.6 s the page's boot held the main thread (gradsim-pacing-2026-12-12).
 */
export function program(gl, vs, fs) {
  const defines = (gl.simDefines ?? "") + PRECISION + HASH;
  if (gl.simParallel === undefined) gl.simParallel = gl.getExtension("KHR_parallel_shader_compile") ?? null;
  // SIM_FRAGMENT marks the fragment stage for the shared GLSL (derivatives and gl_FragCoord exist only there).
  const withDefines = (src, frag = false) => src.replace(/^#version 300 es\n/, (m) => m + (frag ? "#define SIM_FRAGMENT 1\n" : "") + defines);
  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, withDefines(src, type === gl.FRAGMENT_SHADER)); gl.compileShader(s);
    return { s, src, type };
  };
  const check = ({ s, src, type }) => {
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s), lines = withDefines(src, type === gl.FRAGMENT_SHADER).split("\n");
      const m = /ERROR: \d+:(\d+)/.exec(log), at = m ? Number(m[1]) : 0;
      throw new Error(log + (at ? "\n" + lines.slice(Math.max(0, at - 3), at + 2).map((l, k) => `${at - 2 + k}: ${l}`).join("\n") : ""));
    }
    return s;
  };
  const p = gl.createProgram();
  const vert = compile(gl.VERTEX_SHADER, vs), frag = compile(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, vert.s); gl.attachShader(p, frag.s);
  gl.linkProgram(p);
  let uniforms = null;
  const entry = {
    p,
    /** The driver has finished compiling and linking (true without the extension: asking would wait). */
    ready: () => uniforms !== null || !gl.simParallel || gl.getProgramParameter(p, gl.simParallel.COMPLETION_STATUS_KHR),
    finish() {
      if (uniforms) return;
      pending.delete(entry);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { check(vert); check(frag); throw new Error(gl.getProgramInfoLog(p)); }
      const block = gl.getUniformBlockIndex(p, "Frame");
      if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, block, FRAME_BINDING);
      // The object shadows' block (gfx/shadow.js), binding 1, in every program that includes the common GLSL.
      const shadowBlock = gl.getUniformBlockIndex(p, "Shadow");
      if (shadowBlock !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, shadowBlock, 1);
      const found = {}, active = [], was = gl.getParameter(gl.CURRENT_PROGRAM);
      gl.useProgram(p);
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const info = gl.getActiveUniform(p, i), name = info.name, loc = gl.getUniformLocation(p, name);
        if (!loc) continue;
        found[name] = loc;
        if (UNITS[name] !== undefined) gl.uniform1i(loc, UNITS[name]);
        active.push(info);
      }
      gl.useProgram(was);
      // Every program's samplers, for the count against MAX_TEXTURE_IMAGE_UNITS (16 on most phones, and the least WebGL 2
      // allows): render.js debug("pipeline", "samplers"). A shared sampler added to COMMON_GLSL lands in every program
      // that reaches it.
      (gl.simSamplers ??= []).push(samplersOf(active));
      uniforms = found;
    },
  };
  const pending = (gl.simPending ??= new Set());
  pending.add(entry);
  return {
    get p() { entry.finish(); return p; },
    get uniforms() { entry.finish(); return uniforms; },
    ready: () => entry.ready(),
  };
}
/**
 * Wait, without holding the main thread, until the driver has compiled and linked `progs` (KHR_parallel_shader_compile),
 * then finish them: for a layer made after the first frame (its data came later), whose first use of a fresh program
 * otherwise waited for the driver inside one task (the tile-wide buildings' five: 185 ms, gradsim-pacing-2026-12-12).
 */
export async function linked(progs, limit = 10000) {
  const t0 = performance.now();
  while (!progs.every((q) => q.ready()) && performance.now() - t0 < limit) await new Promise((r) => setTimeout(r, 4));
  for (const q of progs) q.p;
}
/** Finish every program made so far (render.js debug: the sampler count needs all of them). */
export function finishPrograms(gl) { for (const e of [...(gl.simPending ?? [])]) e.finish(); }
/**
 * Finish the programs made so far without holding the main thread while the driver compiles them: each is finished
 * once KHR_parallel_shader_compile says it is done, polled every few ms; without the extension one is finished per
 * turn of the event loop. Resolves with the time taken, ms. `limit`: give up waiting (the rest finish on first use).
 */
export async function warmPrograms(gl, limit = 20000) {
  const t0 = performance.now(), pending = gl.simPending ?? new Set();
  while (pending.size && performance.now() - t0 < limit) {
    let any = false;
    for (const e of [...pending]) if (e.ready()) { e.finish(); any = true; if (!gl.simParallel) break; }
    if (pending.size) await new Promise((r) => setTimeout(r, any ? 0 : 4));
  }
  return performance.now() - t0;
}

/** A 2D texture with storage of `internal` format, sampled with `filter` and clamped. */
export function texture2d(gl, w, h, internal, format, type, filter = gl.LINEAR, data = null) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

/** A framebuffer drawing into a texture. */
export function target(gl, tex) {
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fb;
}

/** Vertex shader of a full-screen triangle (no attributes), with uv in [0, 1]. */
export const FULLSCREEN_VS = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Draw the full-screen triangle into the bound framebuffer at w x h with program `prog`. */
export function fullscreen(gl, vao, w, h) {
  gl.viewport(0, 0, w, h);
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/** What render targets this context can have: float colour buffers (HDR) or only 8-bit. */
export function capabilities(gl, ldr = false) {
  const cbf = ldr ? null : gl.getExtension("EXT_color_buffer_float"), cbh = cbf || ldr ? null : gl.getExtension("EXT_color_buffer_half_float");
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  let hdr = !!(cbf || cbh), msaaHdr = 0;
  if (hdr) {
    // The extension may be there and the format still not renderable: try it.
    const t = texture2d(gl, 4, 4, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
    const fb = target(gl, t);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    hdr = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
    if (hdr) {
      const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
      msaaHdr = samples && samples.length ? Math.max(...samples) : 0;
    }
  }
  const samples8 = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES);
  return {
    hdr, msaa: hdr ? msaaHdr : (samples8 && samples8.length ? Math.max(...samples8) : 0),
    anisotropy: aniso ? { ext: aniso, max: gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) } : null,
    colour: hdr ? { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT } : { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE },
  };
}
