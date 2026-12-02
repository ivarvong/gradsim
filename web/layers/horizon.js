// The far field: terrain and water from the region's tile out past the true horizon (bake/horizon.py: USGS 3DEP 1",
// NLCD), on the curved Earth, for an eye high above the ground. Drawn as one polar mesh around the eye: 1080 azimuths
// (a third of a degree) by 180 rings growing geometrically from 1.5 km to 170 km, every vertex placed by its geodetic
// coordinates (so the Earth's curvature and the horizon's dip are in the geometry) and lifted by terrestrial
// refraction like every other layer (regions.js, `bend`). Inside the region's own terrain tile nothing is drawn: the
// terrain layer is there.
//
// Shading: land by NLCD class at CHOSEN late-autumn albedos (inside Oke 1987 Table 1.1): developed 0.12 to 0.16, woods
// 0.075 (bare broadleaf, as the terrain layer's season), fields 0.10; lit by the Sun's and Moon's beams on the mesh's
// normals and the sky, with the aerial perspective. Water (NLCD 11, and open sea where NLCD has no data) is a level
// surface at the geoid reflecting the sky by Fresnel (Schlick 1994, n = 1.33), with the Sun's and Moon's glint as a
// Cox-Munk slope distribution for a 2 m/s breeze (as the water layer). After dusk developed land glows faintly in
// proportion to its impervious share (ILLUSTRATIVE: 0.03 cd/m2 at full imperviousness, CHOSEN; no luminaire data).
import { program } from "../render.js";
import { COMMON_GLSL } from "../gfx/shading.js";
import { parseTile } from "../world.js";
import { parseGrid, NLCD } from "../surroundings.js";

const AZ = 1080, RINGS = 180, R0 = 1500, R1 = 170000;

const VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec2 a_attr;
${COMMON_GLSL}
out vec3 v_pos; out vec3 v_normal; out vec2 v_attr;
void main() { v_pos = a_pos; v_normal = a_normal; v_attr = a_attr; gl_Position = viewProj * vec4(bend(a_pos), 1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_attr;
${COMMON_GLSL}
uniform vec4 u_hole;     // the region tile's extent in scene x and z, as a quadratic grid map's inverse is not at hand:
uniform vec4 u_holeGrid; // grid (column, row) range of the tile (from the frame block's scene -> grid map)
out vec4 o;
float beckmann(float tan2, float s2) { return exp(-tan2 / s2) / (M_PI * s2); }
void main() {
  vec2 g = gridOf(v_pos.xz);
  if (g.x > u_holeGrid.x && g.x < u_holeGrid.y && g.y > u_holeGrid.z && g.y < u_holeGrid.w) discard;
  float water = v_attr.x, imp = v_attr.y;
  vec3 V = normalize(eyeT.xyz - v_pos);
  // Outside an eclipse these are the eye's beams exactly. In one, the shadow is this point's, so the
  // penumbra falls across the far field instead of the whole ring going dark with the eye.
  vec3 sunH = sunHere(v_pos), skyH = skyHere(v_pos);
  vec3 L;
  if (water > 0.5) {
    // A level sea: the normal is the local vertical (the mesh's normal at water nodes).
    vec3 n = normalize(v_normal);
    float c = clamp(dot(n, V), 0.0, 1.0);
    float F = 0.02 + 0.98 * pow(1.0 - c, 5.0);
    vec3 R = reflect(-V, n);
    vec3 sky = skyLookup(normalize(vec3(R.x, max(R.y, 0.002), R.z)));
    // Glint: Cox and Munk (1954) slope variance 0.003 + 0.00512 U for U = 2 m/s.
    float s2 = 0.003 + 0.00512 * 2.0;
    vec3 Hs = normalize(sunDir.xyz + V), Hm = normalize(moonDir.xyz + V);
    float ts = max(dot(Hs, n), 1e-3), tm = max(dot(Hm, n), 1e-3);
    // The far sea's glint is narrower than a pixel; widen it by the half-vector's derivative (Toksvig).
    float sSun = s2 + dot(vec2(dFdx(ts), dFdy(ts)), vec2(dFdx(ts), dFdy(ts))) / max(ts * ts, 1e-3);
    float sMoon = s2 + dot(vec2(dFdx(tm), dFdy(tm)), vec2(dFdx(tm), dFdy(tm))) / max(tm * tm, 1e-3);
    float gs = beckmann((1.0 - ts * ts) / (ts * ts), max(sSun, 0.04)) / (4.0 * ts * ts * ts * ts * max(c, 0.02)) * F;
    float gm = beckmann((1.0 - tm * tm) / (tm * tm), max(sMoon, 0.04)) / (4.0 * tm * tm * tm * tm * max(c, 0.02)) * F;
    vec3 glint = (sunH * gs * step(0.0, sunDir.y + 0.01) + moonE.rgb * gm * step(0.0, moonDir.y + 0.01)) * exposure();
    vec3 body = vec3(0.004, 0.010, 0.012) * skyH / M_PI * exposure();
    L = sky * F + glint + body * (1.0 - F);
  } else {
    vec3 n = normalize(v_normal);
    float alb = v_attr.y < 0.0 ? 0.075 : mix(0.10, 0.15, imp);
    vec3 albedo = v_attr.y < 0.0 ? vec3(0.085, 0.075, 0.062) : mix(vec3(0.105, 0.098, 0.082), vec3(0.15, 0.145, 0.14), imp);
    vec3 E = sunH * max(dot(n, sunDir.xyz), 0.0) + moonE.rgb * max(dot(n, moonDir.xyz), 0.0) + skyH * (0.5 + 0.5 * n.y);
    L = albedo / M_PI * E * exposure();
    // Lit towns after dusk (ILLUSTRATIVE).
    L += vec3(1.0, 0.72, 0.45) * 0.03 * max(imp, 0.0) * atmo.w * exposure();
  }
  // The far field under the twilight exposure is a brown line. Dark slate, with the land's own
  // variation kept, so the ground below the horizon is blue-grey rather than brown-black.
  vec3 shown = applyAerial(L, v_pos);
  // The twilight cap leaves this mesh black, and the aerial haze left a beige smear.
  // A display-space blue-grey, modulated by the land cover, so the ground under the
  // band has texture. Above 8 km this is skipped: the altitude frames use the globe.
  if (eclGeom.w > 0.5 && atmo.x < 8000.0) {
    float pat = water > 0.5 ? 0.64 : (v_attr.y < 0.0 ? 0.80 : mix(0.84, 1.16, clamp(imp, 0.0, 1.0)));
    float hill = 0.84 + 0.16 * clamp(normalize(v_normal).y, 0.0, 1.0);
    // Above the tone curve's toe, so the land stays a dark blue-grey instead of black.
    shown = vec3(0.050, 0.056, 0.086) * pat * hill / max(white.rgb, vec3(0.02));
  }
  o = finish(shown, 1.0);
}`;

/**
 * `ctx`: the renderer's context (gl, frame, tile, manifest, later). Draws nothing until both products have arrived, or
 * at all when the region has none (Westchester).
 */
export function horizonLayer(ctx) {
  const { gl, frame, manifest } = ctx;
  const has = !!(manifest.horizon && manifest.horizon_cover);
  let prog = null, mesh = null, built = null, data = null, loaded = !has, stats = { vertices: 0, triangles: 0, bytes: 0 };
  if (has) {
    Promise.all([ctx.later("horizon"), ctx.later("horizon_cover")]).then(async ([t, c]) => {
      data = { tile: parseTile(t), cover: await parseGrid(c) };
      loaded = true;
    }).catch((err) => { console.warn("horizon: " + err); loaded = true; });
  }
  const tile = ctx.tile;
  const imperv = new Map(NLCD.map((c) => [c.code, c.impervious ?? 0]));

  function build(eyeNed) {
    // The eye's latitude and longitude, from the scene frame.
    const [lat0, lon0] = frame.toGeodetic(eyeNed[0], eyeNed[1]);
    const ht = data.tile, cv = data.cover;
    const n = AZ * RINGS, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), attr = new Float32Array(n * 2);
    const ratio = Math.pow(R1 / R0, 1 / (RINGS - 1));
    const coverAt = (lat, lon) => {
      const i = Math.round((lat - cv.south) / cv.step), j = Math.round((lon - cv.west) / cv.step);
      return i < 0 || j < 0 || i >= cv.rows || j >= cv.cols ? 0 : cv.values[i * cv.cols + j];
    };
    const mPerDegLat = 111132.954 - 559.822 * Math.cos(2 * lat0 * Math.PI / 180), mPerDegLon = 111412.84 * Math.cos(lat0 * Math.PI / 180);
    const inside = new Uint8Array(n);
    for (let r = 0; r < RINGS; r++) {
      const d = R0 * Math.pow(ratio, r);
      for (let a = 0; a < AZ; a++) {
        const az = a / AZ * 2 * Math.PI, k = r * AZ + a;
        // The point d metres along the azimuth (a local guess, then the frame's exact map).
        const north = d * Math.cos(az), east = d * Math.sin(az);
        const lat = lat0 + north / mPerDegLat, lon = lon0 + east / (mPerDegLon * Math.cos((lat - lat0) * Math.PI / 180));
        const c = coverAt(lat, lon), water = c === 11 || c === 0;
        const g = ht.ground(lat, lon);
        const h = water ? g.geoid : Math.max(g.height, g.geoid);
        const p = frame.toNed(lat, lon, h);
        pos[3 * k] = p[1]; pos[3 * k + 1] = -p[2]; pos[3 * k + 2] = -p[0];
        attr[2 * k] = water ? 1 : 0;
        attr[2 * k + 1] = c >= 41 && c <= 43 ? -1 : c >= 21 && c <= 24 ? imperv.get(c) / 0.9 : 0;
        if (lat > tile.south && lat < tile.south + (tile.rows - 1) * tile.step && lon > tile.west && lon < tile.west + (tile.cols - 1) * tile.step) inside[k] = 1;
      }
    }
    // Normals by differences across the polar grid; water keeps the local vertical (the sphere's normal).
    const up = (k) => { const x = pos[3 * k], y = pos[3 * k + 1] + 6371000, z = pos[3 * k + 2], l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
    for (let r = 0; r < RINGS; r++) for (let a = 0; a < AZ; a++) {
      const k = r * AZ + a;
      let nv;
      if (attr[2 * k] > 0.5 || r === 0 || r === RINGS - 1) nv = up(k);
      else {
        const kr0 = (r - 1) * AZ + a, kr1 = (r + 1) * AZ + a, ka0 = r * AZ + (a + AZ - 1) % AZ, ka1 = r * AZ + (a + 1) % AZ;
        const dr = [0, 1, 2].map((i) => pos[3 * kr1 + i] - pos[3 * kr0 + i]), da = [0, 1, 2].map((i) => pos[3 * ka1 + i] - pos[3 * ka0 + i]);
        nv = [dr[1] * da[2] - dr[2] * da[1], dr[2] * da[0] - dr[0] * da[2], dr[0] * da[1] - dr[1] * da[0]];
        const l = Math.hypot(...nv) || 1; nv = nv.map((v) => v / l);
        if (nv[1] < 0) nv = nv.map((v) => -v);
      }
      nor.set(nv, 3 * k);
    }
    const idx = [];
    for (let r = 0; r + 1 < RINGS; r++) for (let a = 0; a < AZ; a++) {
      const k00 = r * AZ + a, k01 = r * AZ + (a + 1) % AZ, k10 = k00 + AZ, k11 = k01 + AZ;
      if (inside[k00] && inside[k01] && inside[k10] && inside[k11]) continue;
      idx.push(k00, k10, k01, k01, k10, k11);
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = (arr, name, size) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog.p, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
    };
    buf(pos, "a_pos", 3); buf(nor, "a_normal", 3); buf(attr, "a_attr", 2);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    if (mesh) gl.deleteVertexArray(mesh.vao);
    mesh = { vao, count: idx.length };
    stats = { vertices: n, triangles: idx.length / 3, bytes: n * 32 + idx.length * 4, azimuths: AZ, rings: RINGS, from_m: R0, to_m: R1 };
    built = [eyeNed[0], eyeNed[1]];
  }

  return {
    id: "horizon", label: "Far field (to the horizon)", source: "USGS 3DEP 1 arc-second; MRLC NLCD 2025 (bake/horizon.py)",
    settled: () => loaded,
    inspect: () => ({ ...stats, drawCalls: mesh ? 1 : 0, loaded: !!data }),
    draw(f) {
      if (!data) return;
      if (!prog) prog = program(gl, VS, FS);
      // The eye in north-east-down, from the frame's scene eye (x east, y up, z south).
      const eyeNed = [-f.eye[2], f.eye[0], -f.eye[1]];
      if (!built || Math.hypot(eyeNed[0] - built[0], eyeNed[1] - built[1]) > 1000) build(eyeNed);
      gl.useProgram(prog.p);
      gl.uniform4f(prog.uniforms.u_holeGrid, 0.5, tile.cols - 1.5, 0.5, tile.rows - 1.5);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    },
  };
}
