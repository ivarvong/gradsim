// WebGL 2 for node: the same calls handed to the system's OpenGL ES 3 driver, drawing into a texture and no window. It exists so
// that the REAL WebGL renderer (web/render.js, its shaders, its targets) can be run, and its picture read back, on a computer with
// neither a browser nor a GPU: Mesa's llvmpipe draws it. The pictures are the shaders' own; the times mean nothing.
//
// Needs, on Linux: apt-get install libegl1 libgles2 libgl1-mesa-dri libgles-dev (the header is read for the calls' signatures), and
// koffi (npm) in the directory named by GL_NODE. llvmpipe has 1 or 4 samples a pixel: a target asked for 2 gets 4, as OpenGL allows.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const req = createRequire(pathToFileURL(resolve(process.env.GL_NODE ?? ".") + "/"));
const koffi = req("koffi");
const header = readFileSync(process.env.GLES_HEADER ?? "/usr/include/GLES3/gl3.h", "utf8");

/** Every GL_ constant of the header, without its prefix, and WebGL's own. */
export const C = {};
for (const [, k, v] of header.matchAll(/^#define GL_(\w+)\s+(0x[0-9A-Fa-f]+|\d+)u?\s*$/gm)) C[k] = Number(v);
Object.assign(C, { UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, CONTEXT_LOST_WEBGL: 0x9242, UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243, BROWSER_DEFAULT_WEBGL: 0x9244,
  DEPTH_STENCIL: 0x84f9, MAX_CLIENT_WAIT_TIMEOUT_WEBGL: 0x9247, INVALID_INDEX: 0xffffffff, TIMEOUT_IGNORED: -1 });

const lib = koffi.load("libGLESv2.so.2"), egl = koffi.load("libEGL.so.1");
const TYPES = { void: "void", GLenum: "uint32", GLboolean: "uint8", GLbitfield: "uint32", GLbyte: "int8", GLubyte: "uint8", GLshort: "int16", GLushort: "uint16", GLint: "int32", GLuint: "uint32", GLsizei: "int32",
  GLfloat: "float", GLintptr: "intptr_t", GLsizeiptr: "intptr_t", GLuint64: "uint64", GLint64: "int64", GLsync: "void *", GLchar: "char" };
// A pointer that is an offset into a bound buffer in WebGL.
const OFFSET = { VertexAttribPointer: "pointer", VertexAttribIPointer: "pointer", DrawElements: "indices", DrawElementsInstanced: "indices", DrawRangeElements: "indices" };
const F = {};
for (const [, ret, name, args] of header.matchAll(/GL_APICALL\s+([\w\s*]+?)\s*GL_APIENTRY\s+gl(\w+)\s*\(([^)]*)\);/g)) {
  const params = args.trim() === "void" ? [] : args.split(",").map((a) => {
    const n = /(\w+)\s*(\[\])?$/.exec(a.trim())[1];
    if (a.includes("*")) return OFFSET[name] === n ? "uintptr_t" : "void *";
    return TYPES[a.replace("const", "").trim().split(/\s+/)[0]];
  });
  const r = ret.includes("*") ? (/GLubyte/.test(ret) ? "const char *" : "void *") : TYPES[ret.trim()];
  try { F[name] = lib.func("gl" + name, r, params); } catch { /* not in this driver */ }
}

function context() {
  const e = (name, ret, args) => egl.func(name, ret, args);
  const display = e("eglGetPlatformDisplay", "void *", ["uint32", "void *", "void *"])(0x31dd, null, null);   // EGL_PLATFORM_SURFACELESS_MESA
  if (!e("eglInitialize", "uint32", ["void *", "void *", "void *"])(display, new Int32Array(1), new Int32Array(1))) throw new Error("no EGL display");
  e("eglBindAPI", "uint32", ["uint32"])(0x30a0);
  const config = [null], n = new Int32Array(1);
  const choose = e("eglChooseConfig", "uint32", ["void *", "void *", koffi.out("void **"), "int", "void *"]);
  choose(display, new Int32Array([0x3040, 0x40, 0x3033, 0, 0x3038]), config, 1, n);
  const ctx = e("eglCreateContext", "void *", ["void *", "void *", "void *", "void *"])(display, n[0] ? config[0] : null, null, new Int32Array([0x3098, 3, 0x30fb, 0, 0x3038]));
  if (!ctx || !e("eglMakeCurrent", "uint32", ["void *", "void *", "void *", "void *"])(display, null, null, ctx)) throw new Error("no OpenGL ES 3 context");
}

class Name { constructor(kind, id) { this.kind = kind; this.id = id; } }
const id = (o) => (o ? o.id : 0);
const one = new Uint32Array(1);
const bytes = (d) => (d == null ? null : ArrayBuffer.isView(d) ? d : new Uint8Array(d));
/** A canvas, an image or an ImageData as unpremultiplied RGBA, rows from the top. */
function pixels(src) {
  const s = src.real ?? src;
  if (s.data && !s.getContext) return { w: s.width, h: s.height, data: new Uint8Array(s.data.buffer, s.data.byteOffset, s.data.byteLength) };
  const d = s.getContext("2d").getImageData(0, 0, s.width, s.height).data;
  return { w: s.width, h: s.height, data: new Uint8Array(d.buffer, d.byteOffset, d.byteLength) };
}
const SIZES = { [C.BYTE]: 1 };
const at = (d, offset = 0, length = 0) => (offset || length ? d.subarray(offset, length ? offset + length : undefined) : d);

/** One context a process (the EGL context is current for good). */
export class WebGL2RenderingContext {
  constructor(canvas, attributes = {}) {
    context();
    this.canvas = canvas; this.attributes = { alpha: true, depth: true, stencil: false, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false, ...attributes };
    this.names = new Map(); this.unpack = { flip: false, premultiply: false };
    F.GenFramebuffers(1, one); this.screen = one[0]; F.GenTextures(1, one); this.screenTex = one[0]; this.screenSize = [0, 0];
    this.fit(); F.BindFramebuffer(C.FRAMEBUFFER, this.screen);
  }
  /** The canvas's own buffer, at the canvas's size. */
  fit() {
    const w = this.canvas.width, h = this.canvas.height;
    if (this.screenSize[0] === w && this.screenSize[1] === h) return;
    const was = [new Int32Array(1), new Int32Array(1), new Int32Array(1)];
    F.GetIntegerv(C.TEXTURE_BINDING_2D, was[0]); F.GetIntegerv(C.DRAW_FRAMEBUFFER_BINDING, was[1]); F.GetIntegerv(C.READ_FRAMEBUFFER_BINDING, was[2]);
    F.BindTexture(C.TEXTURE_2D, this.screenTex); F.TexImage2D(C.TEXTURE_2D, 0, C.RGBA8, w, h, 0, C.RGBA, C.UNSIGNED_BYTE, null);
    F.BindFramebuffer(C.FRAMEBUFFER, this.screen); F.FramebufferTexture2D(C.FRAMEBUFFER, C.COLOR_ATTACHMENT0, C.TEXTURE_2D, this.screenTex, 0);
    F.BindTexture(C.TEXTURE_2D, was[0][0]); F.BindFramebuffer(C.DRAW_FRAMEBUFFER, was[1][0]); F.BindFramebuffer(C.READ_FRAMEBUFFER, was[2][0]);
    this.screenSize = [w, h];
  }
  /** The canvas's picture: { width, height, data }, RGBA, rows from the top. */
  picture() {
    const [w, h] = this.screenSize, up = new Uint8Array(w * h * 4), data = new Uint8ClampedArray(w * h * 4), was = new Int32Array(1);
    F.GetIntegerv(C.READ_FRAMEBUFFER_BINDING, was); F.BindFramebuffer(C.READ_FRAMEBUFFER, this.screen);
    F.ReadPixels(0, 0, w, h, C.RGBA, C.UNSIGNED_BYTE, up); F.BindFramebuffer(C.READ_FRAMEBUFFER, was[0]);
    for (let y = 0; y < h; y++) data.set(up.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    for (let k = 3; k < data.length; k += 4) data[k] = 255;
    return { width: w, height: h, data };
  }
  name(kind, n) { if (!n) return null; const k = kind + n; let o = this.names.get(k); if (!o) { o = new Name(kind, n); this.names.set(k, o); } return o; }
  get drawingBufferWidth() { return this.canvas.width; }
  get drawingBufferHeight() { return this.canvas.height; }
  getContextAttributes() { return this.attributes; }
  isContextLost() { return false; }
  getSupportedExtensions() { return ["EXT_color_buffer_float", "OES_texture_float_linear", "EXT_texture_filter_anisotropic"]; }
  getExtension(n) {
    if (n === "EXT_texture_filter_anisotropic") return { TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
    if (n === "WEBGL_debug_renderer_info") return { UNMASKED_VENDOR_WEBGL: C.VENDOR, UNMASKED_RENDERER_WEBGL: C.RENDERER };
    return this.getSupportedExtensions().includes(n) ? {} : null;
  }

  // Shaders and programs.
  createShader(t) { return new Name("shader", F.CreateShader(t)); }
  shaderSource(s, text) { const b = Buffer.from(text + "\0"), p = koffi.alloc("char", b.length); koffi.encode(p, koffi.array("uint8", b.length), [...b]); const list = koffi.alloc("char *", 1); koffi.encode(list, "void *", p); F.ShaderSource(s.id, 1, list, null); koffi.free(list); koffi.free(p); }
  createProgram() { const p = new Name("program", F.CreateProgram()); this.names.set("program" + p.id, p); return p; }
  getShaderInfoLog(s) { const n = new Int32Array(1); F.GetShaderiv(s.id, C.INFO_LOG_LENGTH, n); const b = Buffer.alloc(n[0] + 1); F.GetShaderInfoLog(s.id, b.length, null, b); return b.toString("utf8").replace(/\0.*$/s, ""); }
  getProgramInfoLog(p) { const n = new Int32Array(1); F.GetProgramiv(p.id, C.INFO_LOG_LENGTH, n); const b = Buffer.alloc(n[0] + 1); F.GetProgramInfoLog(p.id, b.length, null, b); return b.toString("utf8").replace(/\0.*$/s, ""); }
  getShaderParameter(s, k) { const n = new Int32Array(1); F.GetShaderiv(s.id, k, n); return k === C.COMPILE_STATUS || k === C.DELETE_STATUS ? !!n[0] : n[0]; }
  getProgramParameter(p, k) { const n = new Int32Array(1); F.GetProgramiv(p.id, k, n); return [C.LINK_STATUS, C.VALIDATE_STATUS, C.DELETE_STATUS].includes(k) ? !!n[0] : n[0]; }
  getActiveUniform(p, i) { const size = new Int32Array(1), type = new Uint32Array(1), len = new Int32Array(1), b = Buffer.alloc(256); F.GetActiveUniform(p.id, i, 256, len, size, type, b); return { name: b.toString("utf8", 0, len[0]), size: size[0], type: type[0] }; }
  getActiveAttrib(p, i) { const size = new Int32Array(1), type = new Uint32Array(1), len = new Int32Array(1), b = Buffer.alloc(256); F.GetActiveAttrib(p.id, i, 256, len, size, type, b); return { name: b.toString("utf8", 0, len[0]), size: size[0], type: type[0] }; }
  getUniformLocation(p, n) { const l = F.GetUniformLocation(p.id, Buffer.from(n + "\0")); return l < 0 ? null : { id: l, program: p }; }
  getAttribLocation(p, n) { return F.GetAttribLocation(p.id, Buffer.from(n + "\0")); }
  bindAttribLocation(p, i, n) { F.BindAttribLocation(p.id, i, Buffer.from(n + "\0")); }
  getUniformBlockIndex(p, n) { return F.GetUniformBlockIndex(p.id, Buffer.from(n + "\0")); }

  // Buffers. bufferData(target, size | data, usage, srcOffset?, length?).
  bufferData(t, d, usage, offset = 0, length = 0) { if (typeof d === "number") F.BufferData(t, d, null, usage); else { const v = at(bytes(d), offset, length); F.BufferData(t, v.byteLength, v.byteLength ? v : null, usage); } }
  bufferSubData(t, to, d, offset = 0, length = 0) { const v = at(bytes(d), offset, length); if (v.byteLength) F.BufferSubData(t, to, v.byteLength, v); }
  getBufferSubData(t, from, d) { const p = F.MapBufferRange(t, from, d.byteLength, C.MAP_READ_BIT), v = koffi.decode(p, koffi.array("uint8", d.byteLength)); new Uint8Array(d.buffer, d.byteOffset, d.byteLength).set(v); F.UnmapBuffer(t); }

  // Textures.
  pixelStorei(k, v) { if (k === C.UNPACK_FLIP_Y_WEBGL) this.unpack.flip = !!v; else if (k === C.UNPACK_PREMULTIPLY_ALPHA_WEBGL) this.unpack.premultiply = !!v; else if (k !== C.UNPACK_COLORSPACE_CONVERSION_WEBGL) F.PixelStorei(k, v); }
  image(src) {
    const p = pixels(src);
    if (this.unpack.flip) { const r = p.w * 4, out = new Uint8Array(p.data.length); for (let y = 0; y < p.h; y++) out.set(p.data.subarray(y * r, y * r + r), (p.h - 1 - y) * r); p.data = out; }
    return p;
  }
  texImage2D(t, level, internal, a, b, c, d, e, f) {
    if (f === undefined && e === undefined && typeof c === "object") { const p = this.image(c); F.TexImage2D(t, level, internal, p.w, p.h, 0, C.RGBA, C.UNSIGNED_BYTE, p.data); return; }
    F.TexImage2D(t, level, internal, a, b, c, d, e, bytes(f));
  }
  texSubImage2D(t, level, x, y, a, b, c, d, e) {
    if (d === undefined) { const p = this.image(c); F.TexSubImage2D(t, level, x, y, p.w, p.h, C.RGBA, C.UNSIGNED_BYTE, p.data); return; }
    F.TexSubImage2D(t, level, x, y, a, b, c, d, ArrayBuffer.isView(e) ? e : this.image(e).data);
  }
  texImage3D(t, level, internal, w, h, d, border, format, type, data) { F.TexImage3D(t, level, internal, w, h, d, border, format, type, bytes(data)); }
  texSubImage3D(t, level, x, y, z, w, h, d, format, type, data) { F.TexSubImage3D(t, level, x, y, z, w, h, d, format, type, ArrayBuffer.isView(data) ? data : this.image(data).data); }

  // The canvas's framebuffer stands for null.
  bindFramebuffer(t, f) { if (!f) this.fit(); F.BindFramebuffer(t, f ? f.id : this.screen); }
  readPixels(x, y, w, h, format, type, d) { F.ReadPixels(x, y, w, h, format, type, d); }
  drawBuffers(l) { const v = Uint32Array.from(l, (b) => (b === C.BACK ? C.COLOR_ATTACHMENT0 : b)); F.DrawBuffers(v.length, v); }
  invalidateFramebuffer() {}
  getInternalformatParameter(t, format, k) { const n = new Int32Array(1); F.GetInternalformativ(t, format, C.NUM_SAMPLE_COUNTS, 1, n); const v = new Int32Array(Math.max(1, n[0])); if (n[0]) F.GetInternalformativ(t, format, k, n[0], v); return v.slice(0, n[0]); }
  getRenderbufferParameter(t, k) { const n = new Int32Array(1); F.GetRenderbufferParameteriv(t, k, n); return n[0]; }
  drawElements(m, n, t, o) { F.DrawElements(m, n, t, o); }
  drawElementsInstanced(m, n, t, o, k) { F.DrawElementsInstanced(m, n, t, o, k); }

  // Sync and queries: the driver is asked to finish, so everything asked for is done.
  fenceSync() { F.Finish(); return new Name("sync", 1); }
  deleteSync() {} clientWaitSync() { return C.ALREADY_SIGNALED; } getSyncParameter() { return C.SIGNALED; } waitSync() {}
  getQueryParameter() { return true; }
  getShaderPrecisionFormat() { return { rangeMin: 127, rangeMax: 127, precision: 23 }; }
  getParameter(k) {
    const strings = { [C.VENDOR]: 1, [C.RENDERER]: 1, [C.VERSION]: 1, [C.SHADING_LANGUAGE_VERSION]: 1 };
    if (strings[k]) return F.GetString(k);
    const objects = { [C.CURRENT_PROGRAM]: "program", [C.TEXTURE_BINDING_2D]: "texture", [C.ARRAY_BUFFER_BINDING]: "buffer", [C.VERTEX_ARRAY_BINDING]: "vertexArray", [C.DRAW_FRAMEBUFFER_BINDING]: "framebuffer", [C.READ_FRAMEBUFFER_BINDING]: "framebuffer", [C.RENDERBUFFER_BINDING]: "renderbuffer" };
    const v = new Int32Array(4); F.GetIntegerv(k, v);
    if (objects[k]) return objects[k] === "framebuffer" && v[0] === this.screen ? null : this.name(objects[k], v[0]);
    if (k === C.VIEWPORT || k === C.SCISSOR_BOX) return v;
    if (k === C.COLOR_CLEAR_VALUE || k === C.DEPTH_RANGE || k === 0x84ff) { const f = new Float32Array(4); F.GetFloatv(k, f); return k === 0x84ff ? f[0] : f; }
    if ([C.DEPTH_WRITEMASK, C.BLEND, C.DEPTH_TEST, C.CULL_FACE, C.SCISSOR_TEST].includes(k)) return !!v[0];
    return v[0];
  }
}
const P = WebGL2RenderingContext.prototype;
for (const [k, v] of Object.entries(C)) { P[k] = v; WebGL2RenderingContext[k] = v; }
const own = (name, f) => { if (!Object.hasOwn(P, name)) P[name] = f; };
for (const [kind, many] of [["Buffer", "Buffers"], ["Texture", "Textures"], ["Framebuffer", "Framebuffers"], ["Renderbuffer", "Renderbuffers"], ["VertexArray", "VertexArrays"], ["Query", "Queries"], ["Sampler", "Samplers"]]) {
  const key = kind[0].toLowerCase() + kind.slice(1);
  own("create" + kind, function () { F["Gen" + many](1, one); return this.name(key, one[0]); });
  own("delete" + kind, function (o) { if (!o?.id) return; one[0] = o.id; F["Delete" + many](1, one); this.names.delete(key + o.id); o.id = 0; });
}
for (const n of ["Program", "Shader"]) own("delete" + n, (o) => { if (o?.id) F["Delete" + n](o.id); });
for (const s of ["1f", "2f", "3f", "4f", "1i", "2i", "3i", "4i", "1ui", "2ui", "3ui", "4ui"]) own("uniform" + s, (l, ...v) => { if (l) F["Uniform" + s](l.id, ...v.map(Number)); });
for (const n of [1, 2, 3, 4]) for (const [s, A] of [["fv", Float32Array], ["iv", Int32Array], ["uiv", Uint32Array]]) own("uniform" + n + s, (l, v) => { if (l) { const d = v instanceof A ? v : new A(v); F["Uniform" + n + s](l.id, d.length / n, d); } });
for (const n of [2, 3, 4]) own(`uniformMatrix${n}fv`, (l, turn, v) => { if (l) { const d = v instanceof Float32Array ? v : new Float32Array(v); F[`UniformMatrix${n}fv`](l.id, d.length / (n * n), turn ? 1 : 0, d); } });
P.clearDepth = (d) => F.ClearDepthf(d); P.depthRange = (a, b) => F.DepthRangef(a, b);
// Everything else has the same arguments in both, with objects for names and booleans for bytes.
for (const [name, f] of Object.entries(F)) own(name[0].toLowerCase() + name.slice(1), (...a) => f(...a.map((x) => (typeof x === "boolean" ? (x ? 1 : 0) : x === null || x === undefined ? 0 : x instanceof Name ? x.id : x))));
