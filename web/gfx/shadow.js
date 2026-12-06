// Object shadows: cascaded shadow maps of the Sun (or, at night, the Moon) cast by the trees, buildings and the aircraft
// onto everything the scene draws (terrain, photo, water, runways, roads, the objects themselves).
//
// Technique:
//   - Parallel-split / cascaded shadow maps (Zhang, Sun, Xu and Lo 2006, "Parallel-split shadow maps for large-scale
//     virtual environments", VRCIA; Dimitrov 2007, "Cascaded Shadow Maps", NVIDIA): the view depth range from the
//     ground's distance to a tier's shadow distance is cut by the practical split scheme (lambda = 0.8, a blend of
//     logarithmic and uniform splits, Zhang et al. eq. 4); each slice gets its own orthographic map from the light.
//   - Stable cascades (Valient 2008, "Stable rendering of cascaded shadow maps", ShaderX6 ch. 4.1): each slice is
//     enclosed by a sphere whose radius depends only on the slice and the field of view (rounded up to 1 m), so it does
//     not change as the view turns, and the map's origin is snapped to whole texels in light space, so shadow edges do
//     not crawl while the camera moves.
//   - One depth atlas (cascades side by side, DEPTH_COMPONENT16), read through sampler2DShadow with hardware
//     comparison and linear filtering (2 x 2 percentage-closer filtering per fetch; Reeves, Salesin and Cook 1987),
//     four rotated taps a fragment (interleaved gradient noise, Jimenez 2014), so the penumbra is about 3 texels.
//   - The receiver is moved towards the light by 1.5 texels plus 5 cm before the comparison instead of a slope bias on
//     every receiver (no receiver passes its normal through the shared shading function), and casters draw with
//     polygon offset: no acne on the objects, no light leak at their feet beyond a texel.
//   - Cascade seams are dithered over the last 10 % of a slice; shadows fade out over the last 20 % of the distance.
//   - The terrain does not cast here: its own horizon shadows (layers/terrain.js) already darken it and everything on it.
// Moonlight casts only when the Moon is up and the Sun is below -4 degrees (its beam then dominates the direct light).
// Sizes per tier (quality.js `shadow`): high 3 x 2048, medium 2 x 1536, low 1 x 1024; distances 2000, 1200, 400 m.
import { UNITS } from "./gl.js";

/** Uniform block binding point of the shadow block (the frame block is 0). */
export const SHADOW_BINDING = 1;
/** Floats in the shadow block: three mat4, four vec4. */
export const SHADOW_FLOATS = 3 * 16 + 6 * 4;
const MAX_CASCADES = 3;
/** Practical split weight between logarithmic (1) and uniform (0) splits (Zhang et al. 2006), CHOSEN. */
export const SPLIT_LAMBDA = 0.8;

/** GLSL for every scene pass: `vec2 objectShadow(vec3 p)`, the Sun's (x) and Moon's (y) visibility past objects. */
export const SHADOW_GLSL = `
layout(std140) uniform Shadow {
  mat4 shadowVP[${MAX_CASCADES}];   // scene point -> atlas (u, v, depth) in 0..1
  vec4 shadowSplit;                 // view depth (m) where each cascade ends; w: where the fade-out starts
  vec4 shadowInfo;                  // light: 0 none, 1 Sun, 2 Moon; cascades; 1 / atlas width; 1 / atlas height
  vec4 shadowTexel;                 // a texel's size (m) in each cascade; w: shadow distance (m)
  vec4 shadowLight;                 // unit vector to the casting light; w: strength 0..1
  vec4 lampPos;                     // the aircraft's landing light: position (scene m); w its intensity (cd), 0 off
  vec4 lampDir;                     // its beam's axis; w the cosine of its half-width
};
uniform highp sampler2DShadow u_objShadow;
float shadowTap(vec3 q, vec2 o) { return texture(u_objShadow, vec3(q.xy + o, q.z)); }
float shadowAt(vec3 p, int i, float rot) {
  float t = shadowTexel[i];
  vec3 pl = p + shadowLight.xyz * (1.5 * t + 0.05);
  vec4 q = shadowVP[i] * vec4(pl, 1.0);
  if (q.z >= 1.0) return 1.0;
  // Four taps on a rotated square of 1.2 texels: with each tap's own 2 x 2 bilinear comparison, about 3 texels of penumbra.
  vec2 s = shadowInfo.zw * 1.2, c = vec2(cos(rot), sin(rot));
  vec2 a = vec2(c.x, c.y) * s, b = vec2(-c.y, c.x) * s;
  return 0.25 * (shadowTap(q.xyz, a) + shadowTap(q.xyz, -a) + shadowTap(q.xyz, b) + shadowTap(q.xyz, -b));
}
/**
 * Illuminance (lux) on a surface with normal n at p from the aircraft's landing light: I cos(incidence) / d^2 inside its
 * beam, the beam's edge soft over its outer 40 % (a PAR-36 lamp's pattern, approximately).
 */
vec3 lampLight(vec3 p, vec3 n) {
  if (lampPos.w <= 0.0) return vec3(0.0);
  vec3 v = lampPos.xyz - p; float d2 = max(dot(v, v), 1.0); vec3 l = v * inversesqrt(d2);
  float c = dot(-l, lampDir.xyz);
  float beam = smoothstep(lampDir.w, 1.0 - (1.0 - lampDir.w) * 0.6, c);
  return vec3(1.0, 0.86, 0.68) * lampPos.w * beam * max(dot(n, l), 0.0) / d2;
}
vec2 objectShadow(vec3 p) {
  if (shadowInfo.x < 0.5) return vec2(1.0);
  vec3 v = p - eyeT.xyz;
  float z = dot(v, camFwd.xyz);
  if (z > shadowTexel.w || z < 0.0) return vec2(1.0);
  // Interleaved gradient noise (Jimenez 2014) on a 12 cm world grid: the shared GLSL is also compiled into vertex shaders,
  // which have no gl_FragCoord.
  vec2 g = floor((p.xz + p.y) * 8.0);
  float noise = fract(52.9829189 * fract(dot(g, vec2(0.06711056, 0.00583715))));
  int n = int(shadowInfo.y);
  int i = z < shadowSplit.x ? 0 : (z < shadowSplit.y || n < 3) ? 1 : 2;
  i = min(i, n - 1);
  // Dither into the next cascade over the last 10 % of this one, so the seam does not show as a line.
  float end = shadowSplit[i], start = i == 0 ? 0.0 : shadowSplit[i - 1];
  if (i + 1 < n && z > end - 0.1 * (end - start) && noise < (z - (end - 0.1 * (end - start))) / (0.1 * (end - start))) i += 1;
  float s = shadowAt(p, i, noise * 6.2831853);
  s = mix(s, 1.0, smoothstep(shadowSplit.w, shadowTexel.w, z));
  s = mix(1.0, s, shadowLight.w);
  return shadowInfo.x < 1.5 ? vec2(s, 1.0) : vec2(1.0, s);
}
`;

/**
 * Split depths (practical scheme): `near` and `far` view depths, n cascades, weight lambda. Returns n + 1 depths.
 * Pure; tested.
 */
export function splits(near, far, n, lambda = SPLIT_LAMBDA) {
  const out = [near];
  for (let i = 1; i < n; i++) {
    const t = i / n, log = near * Math.pow(far / near, t), uni = near + (far - near) * t;
    out.push(lambda * log + (1 - lambda) * uni);
  }
  out.push(far);
  return out;
}

/**
 * The sphere around the slice [n, f] of a view frustum, in the camera's own frame: tangents of the view's edges
 * (l, r, b, t). Returns { along, offsetX, offsetY, radius }: its centre at `along` metres down the view axis plus the
 * offsets along the right and up axes. Only the slice and the field of view enter, so it does not move with the view's
 * rotation (Valient 2008). Radius rounded up to whole metres. Pure; tested.
 */
export function sliceSphere(n, f, l, r, b, t) {
  // The slice's corners in camera space (x right, y up, z forward).
  const corners = [];
  for (const z of [n, f]) for (const x of [l, r]) for (const y of [b, t]) corners.push([x * z, y * z, z]);
  // The minimal sphere's centre lies on the line through the centres of the two end rectangles: search along it.
  const cx = (l + r) / 2, cy = (b + t) / 2;
  let best = null;
  for (let k = 0; k <= 64; k++) {
    const z = n + (f - n) * k / 64, c = [cx * z, cy * z, z];
    const rad = Math.max(...corners.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])));
    if (!best || rad < best.radius) best = { along: z, offsetX: c[0], offsetY: c[1], radius: rad };
  }
  best.radius = Math.ceil(best.radius);
  return best;
}

/**
 * The light's view: an orthonormal basis with `fwd` = -L (towards the scene). Scene axes: x east, y up, z south.
 */
export function lightBasis(L) {
  const fwd = [-L[0], -L[1], -L[2]];
  const ref = Math.abs(L[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  let right = [fwd[1] * ref[2] - fwd[2] * ref[1], fwd[2] * ref[0] - fwd[0] * ref[2], fwd[0] * ref[1] - fwd[1] * ref[0]];
  const k = Math.hypot(...right); right = right.map((x) => x / k);
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { right, up, fwd };
}

/**
 * One cascade's matrix: an orthographic view of the sphere (centre C, radius R) from the light, the origin snapped to
 * whole texels of a `size`-texel map, reaching `reach` metres towards the light for casters outside the sphere.
 * Returns { viewProj (column-major Float32Array 16, scene -> clip), texel (m) }. Pure; tested.
 */
export function cascadeMatrix(C, R, basis, size, reach, out = new Float32Array(16)) {
  const { right, up, fwd } = basis;
  const texel = 2 * R / size;
  // Light-space coordinates of the centre, snapped to the texel grid.
  const cx = Math.round((C[0] * right[0] + C[1] * right[1] + C[2] * right[2]) / texel) * texel;
  const cy = Math.round((C[0] * up[0] + C[1] * up[1] + C[2] * up[2]) / texel) * texel;
  const cz = C[0] * fwd[0] + C[1] * fwd[1] + C[2] * fwd[2];
  const zn = cz - R - reach, zf = cz + R;
  // clip.x = (dot(p, right) - cx) / R, clip.y = (dot(p, up) - cy) / R, clip.z = 2 (dot(p, fwd) - zn) / (zf - zn) - 1.
  const sz = 2 / (zf - zn);
  out[0] = right[0] / R; out[4] = right[1] / R; out[8] = right[2] / R; out[12] = -cx / R;
  out[1] = up[0] / R; out[5] = up[1] / R; out[9] = up[2] / R; out[13] = -cy / R;
  out[2] = fwd[0] * sz; out[6] = fwd[1] * sz; out[10] = fwd[2] * sz; out[14] = -zn * sz - 1;
  out[3] = 0; out[7] = 0; out[11] = 0; out[15] = 1;
  return { viewProj: out, texel };
}

/** Which light casts: "sun", "moon" or null, and how strongly (0..1), from their altitudes in degrees. Pure; tested. */
export function castingLight(sunAlt, moonAlt, moonFraction) {
  const ramp = (lo, hi, x) => Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  if (sunAlt > -1) return { which: "sun", strength: ramp(-1, 2, sunAlt) };
  if (sunAlt < -4 && moonAlt > 1 && moonFraction > 0.15) return { which: "moon", strength: ramp(1, 6, moonAlt) * ramp(-4, -8, sunAlt) };
  return { which: null, strength: 0 };
}

/**
 * Far cascades are redrawn in turn, one a frame, and kept in between (their casters stand still, and a map drawn for where
 * the view was is still a true shadow map wherever it reaches). Each is drawn this much larger than its slice needs
 * (CHOSEN: 8 % and 4 m, at the cost of 8 % of its resolution), and is redrawn at once when the slice has left that margin
 * or the light has turned more than LIGHT_SLACK (rad; CHOSEN: 0.1 degree, a tenth of a penumbra at 30 m).
 */
const STALE_PAD = 1.08, STALE_PAD_M = 4, LIGHT_SLACK = 0.0017;
const VERTICAL_REACH = 400;     // m towards the light beyond a cascade's sphere for casters (CHOSEN: towers, tall trees)

/**
 * The GPU side. `tierShadow` is quality.js's { cascades, size, distance }. Call `render(f, casters)` once a frame before
 * the scene; each caster is { drawShadow(f, cascade) } with cascade = { index, viewProj, texel, centre, radius, light }.
 * `bind()` binds the atlas to its unit. The block is updated by render().
 */
export function createShadows(gl) {
  const ubo = gl.createBuffer(), data = new Float32Array(SHADOW_FLOATS);
  gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
  gl.bufferData(gl.UNIFORM_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  gl.bindBufferBase(gl.UNIFORM_BUFFER, SHADOW_BINDING, ubo);
  let tex = null, fb = null, key = "";
  const cascades = Array.from({ length: MAX_CASCADES }, (_, index) => ({ index, viewProj: new Float32Array(16), texel: 0, centre: [0, 0, 0], radius: 0, light: [0, 1, 0], far: 0, near: 0, sample: new Float32Array(16), valid: false }));
  let turn = 0;
  const stats = { cascades: 0, size: 0, bytes: 0, light: null, drawCalls: 0, splits: [] };
  // An empty 1 x 1 map, so programs always have something valid on the unit.
  const blank = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, blank);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT16, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT, new Uint16Array([65535]));
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.bindTexture(gl.TEXTURE_2D, null);

  function allocate(n, size) {
    const want = n + "x" + size;
    if (want === key) return;
    if (tex) { gl.deleteTexture(tex); gl.deleteFramebuffer(fb); tex = fb = null; }
    key = want; for (const c of cascades) c.valid = false;
    if (!n) return;
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, n * size, size);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindTexture(gl.TEXTURE_2D, null);
    fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    stats.bytes = n * size * size * 2;
  }

  return {
    stats,
    bind() { gl.activeTexture(gl.TEXTURE0 + UNITS.u_objShadow); gl.bindTexture(gl.TEXTURE_2D, tex ?? blank); gl.activeTexture(gl.TEXTURE0); },
    /**
     * f: the frame (eye, fwd, right, up, tan, sky, light). `ground`: the eye's height above the ground (m), so the first
     * split starts where the ground can first be seen. `casters`: objects with drawShadow.
     */
    render(f, casters, ground, lamp = null) {
      const T = f.tier.shadow ?? { cascades: 0, size: 0, distance: 0 };
      const sky = f.sky;
      const pick = castingLight(sky.sun.altitude, sky.moon.altitude, f.light.moon?.fraction ?? 0);
      const n = pick.which ? T.cascades : 0;
      allocate(T.cascades, T.size);
      stats.cascades = n; stats.size = T.size; stats.light = pick.which; stats.drawCalls = 0;
      data.fill(0);
      // The landing light (layers/aircraft.js lamp): on or off whatever casts shadows.
      if (lamp) { data.set([...lamp.position, lamp.intensity, ...lamp.direction, lamp.cosHalf], 3 * 16 + 16); }
      stats.lamp = lamp ? lamp.intensity : 0;
      if (!n || !tex) { stats.splits = []; gl.bindBuffer(gl.UNIFORM_BUFFER, ubo); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data); return; }
      const L = pick.which === "sun" ? f.light.sunDir : f.light.moonDir;
      const basis = lightBasis(L);
      // The nearest ground the view can show: straight below the eye is `ground` away; the slices start there (at most 60 m).
      const near = Math.max(0.5, Math.min(60, 0.6 * ground)), far = Math.max(near * 4, T.distance);
      const sp = splits(near, far, n);
      // The first slice reaches back to the eye: the aircraft and anything beside the eye cast into it.
      sp[0] = 0.3;
      stats.splits = sp.map((x) => Math.round(x));
      const [l, r, b, t] = f.tan;
      // The atlas must not be bound for reading while it is drawn into (casters' programs declare the sampler).
      gl.activeTexture(gl.TEXTURE0 + UNITS.u_objShadow); gl.bindTexture(gl.TEXTURE_2D, blank); gl.activeTexture(gl.TEXTURE0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.disable(gl.SCISSOR_TEST);
      gl.depthMask(true); gl.clearDepth(1);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.colorMask(false, false, false, false);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2.0);
      turn++;
      for (let i = 0; i < n; i++) {
        const s = sliceSphere(sp[i], sp[i + 1], l, r, b, t);
        const C = [0, 1, 2].map((k) => f.eye[k] + f.fwd[k] * s.along + f.right[k] * s.offsetX + f.up[k] * s.offsetY);
        const c = cascades[i];
        // The first cascade every frame (the aircraft moves in it); the others in turn, or at once when the kept map no
        // longer holds the slice or its light has turned.
        const holds = c.valid && Math.hypot(C[0] - c.centre[0], C[1] - c.centre[1], C[2] - c.centre[2]) + s.radius <= c.radius
          && c.light[0] * L[0] + c.light[1] * L[1] + c.light[2] * L[2] > Math.cos(LIGHT_SLACK);
        if (i === 0 || !holds || (n > 1 && turn % (n - 1) === i - 1)) {
          const R = i === 0 ? s.radius : Math.ceil(s.radius * STALE_PAD + STALE_PAD_M);
          const m = cascadeMatrix(C, R, basis, T.size, VERTICAL_REACH, c.viewProj);
          c.texel = m.texel; c.centre = C; c.radius = R; c.light = [L[0], L[1], L[2]]; c.near = sp[i]; c.far = sp[i + 1]; c.valid = true;
          gl.viewport(i * T.size, 0, T.size, T.size);
          gl.enable(gl.SCISSOR_TEST); gl.scissor(i * T.size, 0, T.size, T.size); gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.SCISSOR_TEST);
          for (const caster of casters) if (caster && caster.drawShadow) stats.drawCalls += caster.drawShadow(f, c) ?? 0;
          // Sampling matrix: clip -> atlas (u, v, depth).
          const bias = new Float32Array([0.5 / n, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, (i + 0.5) / n, 0.5, 0.5, 1]);
          mul4(c.sample, 0, bias, c.viewProj);
        }
        data.set(c.sample, i * 16);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const o = 3 * 16;
      data[o] = sp[1]; data[o + 1] = sp[2] ?? far; data[o + 2] = sp[3] ?? far; data[o + 3] = 0.8 * far;
      data[o + 4] = pick.which === "sun" ? 1 : 2; data[o + 5] = n; data[o + 6] = 1 / (n * T.size); data[o + 7] = 1 / T.size;
      for (let i = 0; i < n; i++) data[o + 8 + i] = cascades[i].texel;
      data[o + 11] = far;
      data[o + 12] = L[0]; data[o + 13] = L[1]; data[o + 14] = L[2]; data[o + 15] = pick.strength;
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data);
    },
  };
}

/** out[at..at+16] = a * b, column-major 4 x 4. */
export function mul4(out, at, a, b) {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[at + c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

/**
 * The eye's height above the drawn ground (m), from the scene point E (x east, y up, z south). `frame` is the scene's
 * local frame, `elevation` its origin's height above the ellipsoid; the Earth falls away from the tangent plane.
 */
export function eyeAboveGround(frame, tile, elevation, E) {
  const [lat, lon] = frame.toGeodetic(-E[2], E[0]);
  const g = tile.ground(lat, lon)?.height;
  if (!Number.isFinite(g)) return E[1];
  return E[1] - (g - elevation - (E[0] * E[0] + E[2] * E[2]) / (2 * 6371000));
}
