// A WebGL 2 context that draws nothing and remembers every matrix a program is given: enough of one to run the real
// renderer (web/render.js) under node and see what it would hand the GPU. Uniforms are read from the shaders' own source.

/** `uploads`: [{ program, uniforms, name, value }] in the order they were given, `program` the id of the one in use and `uniforms` its uniforms' names.
 *  `blocks`: the last contents given to a uniform block, by its length in floats (the scene's frame: web/gfx/shading.js FRAME). */
export function fakeGl(canvas) {
  const uploads = [], blocks = {}, state = { canvas, uploads, blocks };
  let id = 1, current = null;
  const uniforms = (p) => [...new Set(p.shaders.flatMap((s) => [...s.source.replace(/\/\/.*$/gm, "").matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;{]+);/g)]
    .flatMap((m) => m[2].split(",").map((n) => n.trim().replace(/\[[^\]]*\]$/, "[0]")))))];
  const constant = (k) => { let h = 7; for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 1 + (h & 0xffffff); };
  const calls = {
    createProgram: () => ({ id: id++, shaders: [], names: null }), createShader: () => ({ id: id++, source: "" }),
    shaderSource: (s, text) => { s.source = text; }, attachShader: (p, s) => { p.shaders.push(s); },
    useProgram: (p) => { current = p; },
    getUniformLocation: (p, name) => ((p.names ??= uniforms(p)).includes(name) ? { name } : null),
    getActiveUniform: (p, i) => ({ name: (p.names ??= uniforms(p))[i], size: 1, type: 0 }),
    getProgramParameter: (p, k) => (k === constant("ACTIVE_UNIFORMS") ? (p.names ??= uniforms(p)).length : true), getShaderParameter: () => true,
    uniformMatrix4fv: (loc, _, value) => { if (loc) uploads.push({ program: current?.id, uniforms: current?.names ?? [], name: loc.name, value: Float32Array.from(value) }); },
    bufferSubData: (_, __, data) => { if (data instanceof Float32Array && data.length < 1024) blocks[data.length] = data.slice(); },
    getExtension: () => new Proxy({}, { get: (_, k) => (typeof k !== "string" ? undefined : /^[A-Z0-9_]+$/.test(k) ? constant(k) : () => ({ id: id++ })) }),
    getParameter: () => 16384, getAttribLocation: () => 0, getUniformBlockIndex: () => 0, checkFramebufferStatus: () => constant("FRAMEBUFFER_COMPLETE"),
    getError: () => 0, clientWaitSync: () => constant("CONDITION_SATISFIED"), getContextAttributes: () => ({}), fenceSync: () => ({ id: id++ }),
    getProgramInfoLog: () => "", getShaderInfoLog: () => "", getSupportedExtensions: () => [], isContextLost: () => false, getSyncParameter: () => constant("SIGNALED"),
  };
  return new Proxy(state, { get(t, k) {
    if (k in t || typeof k !== "string") return t[k];
    if (/^[A-Z][A-Z0-9_]*$/.test(k)) return constant(k);
    if (calls[k]) return calls[k];
    if (/^create[A-Z]/.test(k)) return () => ({ id: id++ });
    if (/^(bind|buffer|tex|copy|enable|disable|vertex|draw|uniform|blend|depth|cull|clear|color|viewport|scissor|pixel|generate|framebuffer|render|read|delete|invalidate|blit|flush|finish|front|stencil|compile|link|validate|active|sampler|polygon|hint|line|get|is|compressed|begin|end|wait|detach|sample|transform|pause|resume)/.test(k)) return () => null;
    return undefined;       // a page's own mark on the context (gl.simPending): not set
  } });
}
