// The fine terrain: USGS 3DEP 1 m heights around the airport (bake/terrain_fine.py), drawn as a CDLOD quadtree
// (gfx/cdlod.js; Strugar 2009) over the 1" tile. For drawing only: the physics surface stays the tile, and the cells
// the wheels can reach are drawn on it exactly by the airport's ground (layers/airport.js), so here the residual's
// weight is 0 on those cells' nodes, on water and lowered banks, and at the region's edge, rising over 3 nodes.
//
// Vertex shader: each instance is a node; its (quads + 1)^2 grid vertices morph towards the next coarser grid with
// distance; the height is the tile's bilinear height (the same formula as core/src/terrain.rs, from the drawn
// tile's heights) plus weight x the residual (mipmapped, read at the vertex spacing's level, so coarse nodes do
// not alias the 2.6 m data); normals by central differences of that height at the vertex spacing.
// Scene position: grid -> scene x, z by a quadratic least-squares map over the region (gfx/cdlod.js gridToScene,
// within a centimetre), y from the height above the ellipsoid less the frame's origin and the Earth's curvature.
import { program, gl3 } from "../render.js";
import { FRAME_GLSL } from "../gfx/shading.js";
import { quadtree, lodRanges, selectNodes, nodeGrid, gridToScene, residualWeight } from "../gfx/cdlod.js";

const QUADS = 18, LEAF = 1.5;
const U_FINE = 0, U_FINEW = 1, U_HEIGHT = 2;   // texture units (gl.js: 0 to 2 are a layer's own)

/**
 * GLSL for the fine terrain's height, for any pass that must lie on it (roads): `fineHeight(vec2 ji, float lod)` gives
 * the drawn height above the ellipsoid at grid position (j, i); `fineInside(ji)` whether the region (less its faded
 * border) holds ji. Bind with `fine.bind(gl, uniforms)` (units 0 to 2).
 */
export const FINE_HEIGHT_GLSL = `
uniform highp sampler2D u_height; uniform sampler2D u_fine; uniform sampler2D u_fineW;
uniform vec4 u_region;          // i0, j0 (nodes), size (nodes), samples per node
uniform vec2 u_fineSize;        // fine texture columns, rows
float tileH(vec2 ji) {
  vec2 c = clamp(ji, vec2(0.0), vec2(textureSize(u_height, 0) - 1) - 0.001);
  ivec2 b = ivec2(floor(c)); vec2 t = c - vec2(b);
  float sw = texelFetch(u_height, b, 0).r, se = texelFetch(u_height, b + ivec2(1, 0), 0).r;
  float nw = texelFetch(u_height, b + ivec2(0, 1), 0).r, ne = texelFetch(u_height, b + ivec2(1, 1), 0).r;
  return mix(mix(sw, se, t.x), mix(nw, ne, t.x), t.y);
}
float height(vec2 ji, float lod) {
  vec2 r = ji - u_region.yx;                                   // nodes from the region's south-west corner (j, i)
  float w = textureLod(u_fineW, (r + 0.5) / (u_region.z + 1.0), 0.0).r;
  vec2 f = vec2(r.x * u_region.w + 0.5, (u_region.z - r.y) * u_region.w + 0.5) / u_fineSize;   // row 0 north
  float res = (textureLod(u_fine, f, lod).r * 255.0 - 128.0) * 0.1;
  return tileH(ji) + w * res;
}
float fineHeight(vec2 ji, float lod) { return height(ji, lod); }
bool fineInside(vec2 ji) { vec2 r = ji - u_region.yx; return all(greaterThan(r, vec2(0.0))) && all(lessThan(r, vec2(u_region.z))); }
`;

const vs = (levels) => `#version 300 es
in vec3 a_grid; in vec4 a_node; in float a_test;
${FRAME_GLSL}
${FINE_HEIGHT_GLSL}
uniform vec4 u_morph[${levels}];   // per level: morph start, morph end (m)
uniform float u_cx[6]; uniform float u_cz[6];
uniform float u_h0;
out vec3 v_pos; out vec2 v_cell; out vec3 v_n; flat out float v_test;
vec2 scene(vec2 ji) {
  vec2 d = ji - u_region.yx;
  vec3 t = vec3(d.x * d.x, d.x * d.y, d.y * d.y);
  return vec2(u_cx[0] + u_cx[1] * d.x + u_cx[2] * d.y + u_cx[3] * t.x + u_cx[4] * t.y + u_cx[5] * t.z,
              u_cz[0] + u_cz[1] * d.x + u_cz[2] * d.y + u_cz[3] * t.x + u_cz[4] * t.y + u_cz[5] * t.z);
}
vec3 place(vec2 ji, float h) { vec2 xz = scene(ji); return vec3(xz.x, h - u_h0 - dot(xz, xz) / (2.0 * 6371000.0), xz.y); }
void main() {
  float size = a_node.z, level = a_node.w, q = ${QUADS}.0, spacing = size / q;
  vec2 g = a_grid.xy;
  vec2 ji = a_node.xy + g * spacing;
  // Morph by the distance of the unmorphed vertex (Strugar 2009, section 2.3).
  vec3 p0 = place(ji, tileH(ji));
  float k = clamp((distance(p0, eyeT.xyz) - u_morph[int(level)].x) / (u_morph[int(level)].y - u_morph[int(level)].x), 0.0, 1.0);
  g -= fract(g * 0.5) * 2.0 * k;
  ji = a_node.xy + g * spacing;
  float sp = spacing * (1.0 + k);                               // the vertex spacing actually drawn, in nodes
  float lod = max(log2(sp * u_region.w), 0.0);
  float h = height(ji, lod);
  // Normal from the height at the drawn spacing (metres per node: 30.9 north, 23.3 east at this latitude).
  vec2 e = vec2(sp, 0.0);
  float dx = (height(ji + e.xy, lod) - height(ji - e.xy, lod)) / (2.0 * sp * ${(1 / 3600 * 111320 * Math.cos(41.07 * Math.PI / 180)).toFixed(4)});
  float dz = (height(ji + e.yx, lod) - height(ji - e.yx, lod)) / (2.0 * sp * ${(1 / 3600 * 110950).toFixed(4)});
  v_n = normalize(vec3(-dx, 1.0, dz));                          // x east, z south: north slope tilts towards +z
  if (a_grid.z > 0.5) h -= 2.0 + 3.0 * sp;                       // skirt
  v_pos = place(ji, h); v_cell = ji; v_test = a_test;
  gl_Position = viewProj * vec4(bend(v_pos), 1.0);
}`;

const fs = (common, light, ground, test) => `#version 300 es
precision highp float;
in vec3 v_pos; in vec2 v_cell; in vec3 v_n; flat in float v_test;
${common}
${light}
${ground}
uniform sampler2D u_fineW; uniform vec4 u_region;
out vec4 o;
void main() {
${test ? `  // Cells the airport's ground draws on the physics surface (G of the weight texture, one texel per cell).
  if (texelFetch(u_fineW, ivec2(floor(v_cell - u_region.yx)), 0).g > 0.5) discard;` : ""}
  Ground G = groundMaterial(v_pos, v_cell, vec3(0.6), vec4(normalize(v_n), 1.0));
  vec3 L = surfaceLight(G.albedo, G.n, v_pos, 1.0 - 0.25 * G.trees);
  L += atmo.w * 0.04 * G.impervious * G.impervious * vec3(1.0, 0.72, 0.45);
  vec3 shown = applyAerial(L * exposure(), v_pos);
  if (eclGeom.w > 0.5 && atmo.x < 8000.0) {
    float pat = clamp(dot(G.albedo, vec3(0.25, 0.55, 0.20)) * 4.0, 0.70, 1.25);
    shown = vec3(0.050, 0.056, 0.086) * pat / max(white.rgb, vec3(0.02));
  }
  o = finish(shown, 1.0);
}`;

export function createFineTerrain({ gl, frame, tile, manifest, base, caps, heightTex, wheel, groundGlsl, fs: glsl, fetchBytes = async (u) => (await fetch(u)).arrayBuffer() }) {
  const info = manifest.fine_terrain, R = info.region_nodes;
  const tree = quadtree(R, LEAF, QUADS);
  const C1 = tile.cols - 1;
  // Residual weight per node of the region: 0 on wheel cells' nodes and water or lowered banks.
  const blocked = (i, j) => {
    if (tile.waterMask?.[i * tile.cols + j] || tile.bank?.[i * tile.cols + j]) return true;
    if (!wheel) return false;
    for (const [a, b] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) { const ii = i + a, jj = j + b; if (ii >= 0 && jj >= 0 && ii < tile.rows - 1 && jj < C1 && wheel[ii * C1 + jj]) return true; }
    return false;
  };
  const weight = residualWeight(tree, tile.rows, tile.cols, blocked);
  // Summed-area table of wheel cells, to classify nodes.
  const SR = tile.rows - 1, sat = new Uint32Array((SR + 1) * (C1 + 1));
  if (wheel) for (let i = 0; i < SR; i++) for (let j = 0; j < C1; j++) sat[(i + 1) * (C1 + 1) + j + 1] = (wheel[i * C1 + j] ? 1 : 0) + sat[i * (C1 + 1) + j + 1] + sat[(i + 1) * (C1 + 1) + j] - sat[i * (C1 + 1) + j];
  const wheelIn = (i0, j0, i1, j1) => sat[i1 * (C1 + 1) + j1] - sat[i0 * (C1 + 1) + j1] - sat[i1 * (C1 + 1) + j0] + sat[i0 * (C1 + 1) + j0];
  const skip = (i, j, size) => {
    if (!wheel) return 0;
    const a = Math.floor(i), b = Math.floor(j), c = Math.ceil(i + size), d = Math.ceil(j + size);
    const n = wheelIn(a, b, c, d), all = (c - a) * (d - b);
    return n === 0 ? 0 : n === all ? 2 : 1;
  };
  const fit = gridToScene(R, (i, j) => { const p = gl3(frame.toNed(tile.south + i * tile.step, tile.west + j * tile.step, 0)); return [p[0], p[2]]; });

  const grid = nodeGrid(QUADS);
  const progs = [false, true].map((t) => program(gl, vs(tree.levels), fs(glsl.COMMON_GLSL, glsl.SURFACE_LIGHT_GLSL, groundGlsl, t)));
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, grid.vertices, gl.STATIC_DRAW);
  const locs = (name) => progs.map((p) => gl.getAttribLocation(p.p, name));
  const aGrid = locs("a_grid")[0], aNode = locs("a_node")[0], aTest = locs("a_test")[0];
  if (progs.some((p) => gl.getAttribLocation(p.p, "a_grid") !== aGrid || gl.getAttribLocation(p.p, "a_node") !== aNode || gl.getAttribLocation(p.p, "a_test") !== aTest)) {
    // Bind the same locations in both programs (they share the vertex array).
    for (const p of progs) { gl.bindAttribLocation(p.p, 0, "a_grid"); gl.bindAttribLocation(p.p, 1, "a_node"); gl.bindAttribLocation(p.p, 2, "a_test"); gl.linkProgram(p.p); }
  }
  const L = { grid: gl.getAttribLocation(progs[0].p, "a_grid"), node: gl.getAttribLocation(progs[0].p, "a_node"), test: gl.getAttribLocation(progs[0].p, "a_test") };
  gl.enableVertexAttribArray(L.grid); gl.vertexAttribPointer(L.grid, 3, gl.FLOAT, false, 12, 0);
  const instances = gl.createBuffer(), MAXN = 1024, inst = new Float32Array(MAXN * 5);
  gl.bindBuffer(gl.ARRAY_BUFFER, instances);
  gl.bufferData(gl.ARRAY_BUFFER, inst.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(L.node); gl.vertexAttribPointer(L.node, 4, gl.FLOAT, false, 20, 0); gl.vertexAttribDivisor(L.node, 1);
  gl.enableVertexAttribArray(L.test); gl.vertexAttribPointer(L.test, 1, gl.FLOAT, false, 20, 16); gl.vertexAttribDivisor(L.test, 1);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, grid.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  // Re-read uniform locations after any relink.
  const U = progs.map((p) => {
    const out = {};
    for (let k = 0; k < gl.getProgramParameter(p.p, gl.ACTIVE_UNIFORMS); k++) { const name = gl.getActiveUniform(p.p, k).name; out[name] = gl.getUniformLocation(p.p, name); }
    return out;
  });

  const tex = (w, h, internal, format, data, filter, mips) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  };
  // R: the residual's weight per node (read filtered); G: 255 on wheel cells, one texel per cell (read exactly).
  const nW = tree.size + 1, wg = new Uint8Array(nW * nW * 2);
  for (let r = 0; r < nW; r++) for (let c = 0; c < nW; c++) {
    const k = r * nW + c, i = R.i0 + r, j = R.j0 + c;
    wg[2 * k] = weight[k];
    wg[2 * k + 1] = wheel && i < SR && j < C1 && wheel[i * C1 + j] ? 255 : 0;
  }
  const weightTex = tex(nW, nW, gl.RG8, gl.RG, wg, gl.LINEAR, false);
  const state = { tex: null, error: null, residual: null, nodes: 0, tested: 0, drawn: 0 };
  // The residual, after the first frame (hash-checked), decoded to one byte a sample.
  (async () => {
    try {
      const bytes = await fetchBytes(base + info.file);
      if (globalThis.crypto?.subtle) {
        const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (hex !== info.sha256) throw new Error(info.file + " does not match its hash");
      }
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/webp" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const cv = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
      const g = cv.getContext("2d"); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data, res = new Uint8Array(bmp.width * bmp.height);
      for (let k = 0; k < res.length; k++) res[k] = px[4 * k + 1];
      state.residual = res;
      state.tex = tex(bmp.width, bmp.height, gl.R8, gl.RED, res, gl.LINEAR, true);
    } catch (err) { state.error = String(err); }
  })();

  // CHOSEN: morph over the last 30 % of each level's range.
  const morphOf = (rs) => { const m = new Float32Array(tree.levels * 4); rs.forEach((r, l) => { m[4 * l] = r * 0.7; m[4 * l + 1] = r; }); return m; };
  const rangesHigh = lodRanges(tree.levels, 150), rangesMedium = lodRanges(tree.levels, 90);
  const morphHigh = morphOf(rangesHigh), morphMedium = morphOf(rangesMedium);
  const mNorth = tile.step * 110950, mEast = tile.step * 111320 * Math.cos((tile.south + tile.step * tile.rows / 2) * Math.PI / 180);
  return {
    region: R,
    /** Whether the fine terrain draws this frame (its data is in and the tier wants it). */
    active: (f) => !!state.tex && f.tier.detail > 0,
    /** LOD ranges by tier: the finest level out to 150 m on high, 90 m on medium (CHOSEN for the triangle budget). */
    draw(f, bindGround) {
      // The eye in grid units, and its height above the tile there.
      const [lat, lon] = frame.toGeodetic(-f.eye[2], f.eye[0]);
      const ei = (lat - tile.south) / tile.step, ej = (lon - tile.west) / tile.step;
      const eh = Math.max(1, frame.h + f.eye[1] - tile.ground(lat, lon).height);
      const rr = f.tier.detail >= 2 ? rangesHigh : rangesMedium, mm = f.tier.detail >= 2 ? morphHigh : morphMedium;
      const nodes = selectNodes(tree, { i: ei, j: ej, h: eh }, [mNorth, mEast], rr, skip);
      // Untested nodes first, then the ones that need the per-fragment test.
      nodes.sort((a, b) => a.test - b.test);
      const n = Math.min(nodes.length, MAXN);
      let plain = 0;
      for (let k = 0; k < n; k++) {
        const s = nodes[k];
        inst.set([s.j, s.i, s.size, s.level, s.test ? 1 : 0], k * 5);
        if (!s.test) plain++;
      }
      state.nodes = n; state.tested = n - plain;
      gl.bindBuffer(gl.ARRAY_BUFFER, instances); gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst, 0, n * 5); gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.activeTexture(gl.TEXTURE0 + U_FINE); gl.bindTexture(gl.TEXTURE_2D, state.tex);
      gl.activeTexture(gl.TEXTURE0 + U_FINEW); gl.bindTexture(gl.TEXTURE_2D, weightTex);
      gl.activeTexture(gl.TEXTURE0 + U_HEIGHT); gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(vao);
      const count = grid.indices.length;
      progs.forEach((P, t) => {
        const first = t ? plain : 0, num = t ? n - plain : plain;
        if (!num) return;
        const u = U[t];
        gl.useProgram(P.p);
        bindGround(u);
        gl.uniform1i(u.u_fine, U_FINE); gl.uniform1i(u.u_fineW, U_FINEW); gl.uniform1i(u.u_height, U_HEIGHT);
        for (const [name, unit] of [["u_detail", 3], ["u_shadow", 4], ["u_trans", 5], ["u_skyView", 6], ["u_aerial", 7], ["u_cover", 8], ["u_terrainNormal", 9], ["u_imgArray", 10], ["u_imgPages", 11], ["u_imgFinest", 12]]) if (u[name]) gl.uniform1i(u[name], unit);
        gl.uniform4f(u.u_region, R.i0, R.j0, tree.size, info.per_node);
        gl.uniform2f(u.u_fineSize, info.cols, info.rows);
        gl.uniform4fv(u["u_morph[0]"], mm);
        gl.uniform1fv(u["u_cx[0]"], fit.cx); gl.uniform1fv(u["u_cz[0]"], fit.cz);
        gl.uniform1f(u.u_h0, frame.h);
        // Instances from `first`: offset the per-instance attributes.
        gl.bindBuffer(gl.ARRAY_BUFFER, instances);
        gl.vertexAttribPointer(L.node, 4, gl.FLOAT, false, 20, first * 20);
        gl.vertexAttribPointer(L.test, 1, gl.FLOAT, false, 20, first * 20 + 16);
        gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0, num);
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindVertexArray(null);
      state.drawn++;
    },
    /** Bind the fine height's textures (units 0 to 2) and uniforms into a program using FINE_HEIGHT_GLSL. */
    bind(gl_, u) {
      gl.activeTexture(gl.TEXTURE0 + U_FINE); gl.bindTexture(gl.TEXTURE_2D, state.tex);
      gl.activeTexture(gl.TEXTURE0 + U_FINEW); gl.bindTexture(gl.TEXTURE_2D, weightTex);
      gl.activeTexture(gl.TEXTURE0 + U_HEIGHT); gl.bindTexture(gl.TEXTURE_2D, heightTex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.u_fine, U_FINE); gl.uniform1i(u.u_fineW, U_FINEW); gl.uniform1i(u.u_height, U_HEIGHT);
      gl.uniform4f(u.u_region, R.i0, R.j0, tree.size, info.per_node);
      gl.uniform2f(u.u_fineSize, info.cols, info.rows);
    },
    /** Drawn height above the ellipsoid at grid (i, j) where the fine terrain is in, else null. */
    heightAt(i, j) {
      if (!state.residual || i < R.i0 || j < R.j0 || i > R.i1 || j > R.j1) return null;
      const n = tree.size + 1, r = i - R.i0, c = j - R.j0;
      const wr = Math.min(Math.floor(r), n - 2), wc = Math.min(Math.floor(c), n - 2), tr = r - wr, tc = c - wc;
      const W = (a, b) => weight[a * n + b] / 255;
      const w = (W(wr, wc) * (1 - tc) + W(wr, wc + 1) * tc) * (1 - tr) + (W(wr + 1, wc) * (1 - tc) + W(wr + 1, wc + 1) * tc) * tr;
      const fr = (tree.size - r) * info.per_node, fc = c * info.per_node;
      const y0 = Math.min(Math.floor(fr), info.rows - 2), x0 = Math.min(Math.floor(fc), info.cols - 2), ty = fr - y0, tx = fc - x0;
      const P = (y, x) => (state.residual[y * info.cols + x] - 128) * 0.1;
      const res = (P(y0, x0) * (1 - tx) + P(y0, x0 + 1) * tx) * (1 - ty) + (P(y0 + 1, x0) * (1 - tx) + P(y0 + 1, x0 + 1) * tx) * ty;
      return tile.ground(tile.south + i * tile.step, tile.west + j * tile.step).height + w * res;
    },
    inspect: () => ({ ready: !!state.tex, error: state.error, levels: tree.levels, rangesHigh, rangesMedium, nodes: state.nodes, tested: state.tested, verticesPerNode: grid.vertices.length / 3,
      trianglesPerNode: grid.indices.length / 3, fitError: fit.error, gpuBytes: Math.round(info.rows * info.cols * 4 / 3) + (tree.size + 1) ** 2 * 2 + grid.vertices.byteLength + grid.indices.byteLength + inst.byteLength }),
  };
}
