// Baked aircraft models (bake/aircraft.py, format SIMACM1): parsing, decoding, level-of-detail choice and the moving
// parts' transforms. Pure functions here are tested in node (test/aircraft.test.mjs); `uploadModel` puts a parsed model
// on the GPU, one vertex array per level.
//
// Format: "SIMACM1\0", u32 header length, header JSON, then per level a vertex block of 12 bytes a vertex
// (i16 x 3 position normalised to the header's box, i8 x 2 octahedral normal, u8 ambient occlusion, u8 material,
// u8 part, u8 0) and a u16 index block. Body axes: x forward, y right, z down, metres from the centre of gravity.

export const MAGIC = "SIMACM1\0";
export const VERTEX_BYTES = 12;

/** Parse a SIMACM1 buffer: { header, levels: [{ vertices, triangles, vertexBytes (Uint8Array), indices (Uint16Array) }] }. */
export function parseModel(buffer) {
  const u8 = new Uint8Array(buffer);
  const magic = String.fromCharCode(...u8.subarray(0, 8));
  if (magic !== MAGIC) throw new Error("not a SIMACM1 model");
  const n = new DataView(buffer).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + n)));
  const base = 12 + n;
  const levels = header.levels.map((l) => ({
    vertices: l.vertices, triangles: l.triangles,
    vertexBytes: new Uint8Array(buffer, base + l.vertexOffset, l.vertices * VERTEX_BYTES),
    indices: new Uint16Array(buffer, base + l.indexOffset, l.triangles * 3),
  }));
  return { header, levels, bytes: buffer.byteLength };
}

/** Decode vertex `i` of a level (for tests and checks): position and normal in body axes, occlusion 0..1, material, part. */
export function decodeVertex(header, level, i) {
  const dv = new DataView(level.vertexBytes.buffer, level.vertexBytes.byteOffset + i * VERTEX_BYTES, VERTEX_BYTES);
  const pos = [0, 1, 2].map((k) => header.centre[k] + Math.max(-1, dv.getInt16(2 * k, true) / 32767) * header.half[k]);
  const normal = octDecode(dv.getInt8(6) / 127, dv.getInt8(7) / 127);
  return { pos, normal, occlusion: dv.getUint8(8) / 255, material: dv.getUint8(9), part: dv.getUint8(10) };
}

/** Octahedral decoding (Cigolle et al. 2014, "A Survey of Efficient Representations for Independent Unit Vectors"). */
export function octDecode(x, y) {
  let z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) { const ox = x; x = (1 - Math.abs(y)) * Math.sign(ox || 1); y = (1 - Math.abs(ox)) * Math.sign(y || 1); }
  const k = Math.hypot(x, y, z) || 1;
  return [x / k, y / k, z / k];
}

/** The same decoding in GLSL, for the vertex shader. */
export const OCT_GLSL = `
vec3 octDecode(vec2 e) {
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return normalize(n);
}`;

/**
 * Which level to draw: the finest whose triangles stay over `minEdgePx` pixels on screen. `size` is the model's length
 * (m), `distance` from the eye (m), `pxPerRadian` the view's pixels per radian; thresholds are the model's screen length
 * in pixels (CHOSEN: level 0 above 260 px, level 1 above 90 px, else level 2). Pure.
 */
export function chooseLevel(size, distance, pxPerRadian, levels = 3, thresholds = [260, 90]) {
  const px = (size / Math.max(distance, 0.1)) * pxPerRadian;
  for (let k = 0; k < Math.min(levels - 1, thresholds.length); k++) if (px > thresholds[k]) return k;
  return levels - 1;
}

/**
 * A rotation of `angle` radians about the line through `point` along unit `axis` (Rodrigues), composed with an optional
 * translation `move` (body metres) and uniform `scale` about `point`, written column-major into out[k*16..]. Pure.
 */
export function hingeMatrix(out, k, point, axis, angle, move = null, scale = 1) {
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  const R = [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c];
  const o = k * 16;
  for (let col = 0; col < 3; col++) { for (let r = 0; r < 3; r++) out[o + col * 4 + r] = R[col * 3 + r] * scale; out[o + col * 4 + 3] = 0; }
  for (let i = 0; i < 3; i++) out[o + 12 + i] = point[i] - (out[o + i] * point[0] + out[o + 4 + i] * point[1] + out[o + 8 + i] * point[2]) + (move ? move[i] : 0);
  out[o + 15] = 1;
  return out;
}

/** Bytes of a parsed model on the GPU (vertex and index buffers of every level). */
export const gpuBytes = (model) => model.levels.reduce((s, l) => s + l.vertexBytes.byteLength + l.indices.byteLength, 0);

/** Upload every level: { vaos: [{ vao, count }], bytes }. Attributes: a_pos (normalised i16), a_oct (normalised i8),
 * a_ao (normalised u8), a_mat and a_part (u8 as float). `programs`: those whose attribute locations to bind. */
export function uploadModel(gl, model, programs) {
  const vaos = model.levels.map((l) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, l.vertexBytes, gl.STATIC_DRAW);
    const attrs = [["a_pos", 3, gl.SHORT, true, 0], ["a_oct", 2, gl.BYTE, true, 6], ["a_ao", 1, gl.UNSIGNED_BYTE, true, 8],
      ["a_mat", 1, gl.UNSIGNED_BYTE, false, 9], ["a_part", 1, gl.UNSIGNED_BYTE, false, 10]];
    for (const [name, size, type, norm, at] of attrs) {
      for (const p of programs) {
        const loc = gl.getAttribLocation(p.p, name);
        if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, VERTEX_BYTES, at); }
      }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, l.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: l.indices.length, triangles: l.triangles };
  });
  return { vaos, bytes: gpuBytes(model) };
}

/** Fetch and verify an aircraft's model from web/aircraft/aircraft.json (as the world's files: raw or base64 JSON). */
export async function loadAircraftModel(base, id) {
  const manifest = await (await fetch(base + "aircraft.json")).json();
  const entry = manifest[id];
  if (!entry) throw new Error("no aircraft " + id + " in " + base + "aircraft.json");
  let buffer;
  if (manifest.transport === "base64-json") {
    const wrapped = await (await fetch(base + entry.file + ".b64.json")).json();
    buffer = Uint8Array.from(atob(wrapped.data), (c) => c.charCodeAt(0)).buffer;
  } else buffer = await (await fetch(base + entry.file)).arrayBuffer();
  if (globalThis.crypto?.subtle) {
    const d = await crypto.subtle.digest("SHA-256", buffer);
    const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error(entry.file + " does not match the hash in aircraft.json");
  }
  return { model: parseModel(buffer), entry };
}

// ==== Materials (formerly gfx/pbr.js) =====================================================================
// A small physically based material model for vehicles, in the renderer's HDR units (gfx/shading.js: illuminance in
// lux, luminance in cd/m2, pre-exposed). Metallic-roughness base layer with a GGX specular lobe, an optional clear coat
// (paint), Fresnel glass, the Sun and Moon as lights (shadowed by the terrain and the cascaded object shadows through
// the shared terrainShadow()), and a cheap environment: the sky from the sky-view table for reflections, the ground
// below at the scene's albedo, roughness-blurred towards the hemisphere's mean.
//
// Equations (each mirrored in JS below and tested in test/aircraft.test.mjs):
//   D:  GGX / Trowbridge-Reitz normal distribution, alpha = roughness^2 (Walter et al. 2007, eq. 33; Burley 2012).
//   V:  height-correlated Smith visibility for GGX (Heitz 2014, eq. 99), in the form V = G / (4 NoL NoV)
//       given in "Physically Based Rendering in Filament" (Guy and Agopian 2018, section 4.4.2).
//   F:  Schlick's approximation (Schlick 1994), F0 = 0.04 for dielectrics.
//   Clear coat: a second, fixed GGX lobe with Kelemen's visibility, the base attenuated by (1 - Fc)
//       (Filament, section 4.9).
//   Environment specular: split sum with Karis's analytic approximation of the pre-integrated BRDF for mobile
//       ("Physically Based Shading on Mobile", Karis 2014).
//   Specular occlusion from ambient occlusion: Lagarde and de Rousiers 2014, "Moving Frostbite to PBR", eq. 9.
//   Diffuse: Lambert (albedo / pi).

/** GGX normal distribution D(h) for n.h = nh and roughness r (alpha = r^2). */
export function dGGX(nh, r) { const a = r * r, a2 = a * a, d = nh * nh * (a2 - 1) + 1; return a2 / (Math.PI * d * d); }
/** Height-correlated Smith visibility V = G / (4 NoL NoV) (Heitz 2014; Filament 4.4.2). */
export function vSmith(nv, nl, r) {
  const a2 = r ** 4;
  const gv = nl * Math.sqrt(nv * nv * (1 - a2) + a2), gl = nv * Math.sqrt(nl * nl * (1 - a2) + a2);
  return 0.5 / (gv + gl);
}
/** Schlick's Fresnel. */
export function fSchlick(f0, vh) { return f0 + (1 - f0) * (1 - vh) ** 5; }
/** Karis 2014: the pre-integrated environment BRDF's scale and bias for F0 (so specular = F0 * a + b). */
export function envBRDF(nv, r) {
  const c0 = [-1, -0.0275, -0.572, 0.022], c1 = [1, 0.0425, 1.04, -0.04];
  const rr = c0.map((c, i) => r * c + c1[i]);
  const a004 = Math.min(rr[0] * rr[0], 2 ** (-9.28 * nv)) * rr[0] + rr[1];
  return [a004 * -1.04 + rr[2], a004 * 1.04 + rr[3]];
}
/** Lagarde and de Rousiers 2014, eq. 9: specular occlusion from ambient occlusion. */
export function specularOcclusion(nv, ao, r) { return Math.min(1, Math.max(0, (nv + ao) ** (2 ** (-16 * r - 1)) - 1 + ao)); }

/** Measured F0 of metals in linear sRGB (Hoffman, "Physics and Math of Shading", SIGGRAPH 2015 course, table of
 * specular colours): titanium 0.542, 0.497, 0.449; aluminium 0.913, 0.922, 0.924; iron 0.562, 0.565, 0.578. */
export const METAL_F0 = { titanium: [0.542, 0.497, 0.449], aluminium: [0.913, 0.922, 0.924], iron: [0.562, 0.565, 0.578] };

export const PBR_GLSL = `
float pbrD(float nh, float r) { float a = r * r, a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0; return a2 / (M_PI * d * d + 1e-7); }
float pbrV(float nv, float nl, float r) {
  float a2 = r * r * r * r;
  float gv = nl * sqrt(nv * nv * (1.0 - a2) + a2), gl = nv * sqrt(nl * nl * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-5);
}
vec3 pbrF(vec3 f0, float vh) { return f0 + (1.0 - f0) * pow(1.0 - vh, 5.0); }
vec2 pbrEnvBRDF(float nv, float r) {
  vec4 rr = r * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a004 = min(rr.x * rr.x, exp2(-9.28 * nv)) * rr.x + rr.y;
  return vec2(-1.04, 1.04) * a004 + rr.zw;
}
float pbrSpecOcclusion(float nv, float ao, float r) { return clamp(pow(nv + ao, exp2(-16.0 * r - 1.0)) - 1.0 + ao, 0.0, 1.0); }

struct Surface { vec3 albedo; float metallic; float roughness; float clearCoat; float clearRough; float ao; vec3 emission; };

/** Pre-exposed radiance the environment sends along direction d: the sky above the horizon (sky-view table), the
 * ground below (horizontal illuminance x the scene's albedo / pi), blurred with roughness r towards the hemisphere's
 * mean (the mean sky being its illuminance / pi). */
vec3 pbrEnvironment(vec3 d, float r) {
  float Eh = dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722)) + dot(sunE.rgb, vec3(0.2126, 0.7152, 0.0722)) * max(sunDir.y, 0.0) + dot(moonE.rgb, vec3(0.2126, 0.7152, 0.0722)) * max(moonDir.y, 0.0);
  vec3 ground = vec3(Eh * skyE.w / M_PI) * vec3(1.0, 0.95, 0.85) * exposure();
  vec3 skyMean = skyE.rgb / M_PI * exposure();
  float horizon = smoothstep(-0.04, 0.04, d.y);
  vec3 sharp = mix(ground, skyLookup(vec3(d.x, max(d.y, 0.002), d.z)), horizon);
  vec3 blurred = mix(ground, skyMean, 0.5 + 0.5 * d.y);
  return mix(sharp, blurred, clamp(r * r * 1.6, 0.0, 1.0));
}

/** One light (unit direction L, illuminance E normal to it, lux) on the surface: pre-exposure applied by the caller. */
vec3 pbrLight(Surface s, vec3 n, vec3 v, vec3 L, vec3 E) {
  float nl = max(dot(n, L), 0.0);
  if (nl <= 0.0) return vec3(0.0);
  vec3 h = normalize(L + v);
  float nv = max(dot(n, v), 1e-3), nh = max(dot(n, h), 0.0), vh = max(dot(v, h), 0.0);
  vec3 f0 = mix(vec3(0.04), s.albedo, s.metallic);
  float r = max(s.roughness, 0.045);
  vec3 F = pbrF(f0, vh);
  vec3 spec = pbrD(nh, r) * pbrV(nv, nl, r) * F;
  vec3 diff = (1.0 - s.metallic) * s.albedo / M_PI * (1.0 - F);
  vec3 base = (diff + spec) * E * nl;
  if (s.clearCoat > 0.0) {
    float rc = max(s.clearRough, 0.045);
    float Fc = (0.04 + 0.96 * pow(1.0 - vh, 5.0)) * s.clearCoat;
    float Vc = 0.25 / max(vh * vh, 1e-4);                 // Kelemen
    base = base * (1.0 - Fc) + vec3(pbrD(nh, rc) * Vc * Fc) * E * nl;
  }
  return base;
}

/** The environment's light on the surface (pre-exposed): diffuse from the sky and ground illuminance on its normal
 * (as irradiance() does), specular from pbrEnvironment, both occluded by the baked ambient occlusion. */
vec3 pbrAmbient(Surface s, vec3 n, vec3 v, vec3 skyDiffuseE) {
  float nv = max(dot(n, v), 1e-3);
  vec3 f0 = mix(vec3(0.04), s.albedo, s.metallic);
  vec3 R = reflect(-v, n);
  vec2 ab = pbrEnvBRDF(nv, s.roughness);
  float so = pbrSpecOcclusion(nv, s.ao, s.roughness);
  vec3 spec = pbrEnvironment(R, s.roughness) * (f0 * ab.x + ab.y) * so;
  vec3 diff = (1.0 - s.metallic) * s.albedo / M_PI * skyDiffuseE * exposure() * s.ao;
  vec3 c = diff + spec;
  if (s.clearCoat > 0.0) {
    float Fc = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * s.clearCoat;
    c = c * (1.0 - Fc) + pbrEnvironment(R, s.clearRough) * Fc * pbrSpecOcclusion(nv, s.ao, s.clearRough);
  }
  return c;
}
`;
