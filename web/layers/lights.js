// Light layer: runway, approach and PAPI lights decided by aids.js from the NASR codes, drawn as photometric point
// sources. Each light carries the colour and intensity seen from either end of its runway; the vertex shader picks one
// by where the eye is, applies the fixture's beam (gfx/photometry.js, AC 150/5345-46F) and the circuit's brightness
// step (JO 7110.65), and the air's transmittance; the sprite is the eye's point-spread function (gfx/glare.js).
// PAPI colours and intensities come from aids.js's PAPI model, AC 150/5345-28H's light distribution
// (gfx/photometry.js papiIntensity) and the actual eye position, every frame; each unit's housing (gfx/lha.js) stands
// where its light is, lit by the scene and casting a shadow. Nothing here is drawn larger, nearer or brighter than
// it is: what makes a light show at a distance is its intensity through the air and the eye's point-spread.
import { program, runwayPlacer, gl3 } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { lhaMesh, lensArea } from "../gfx/lha.js";
import { SPRITE_VS_GLSL, SPRITE_FS_GLSL, PSF_GLSL } from "../gfx/glare.js";
import { BEAMS, BEAM_ORDER, BEAM_GLSL, SYSTEMS, fixtureFor, stepFraction, papiIntensity, PAPI_WHITE_OVER_RED } from "../gfx/photometry.js";

import { localFrame, relate } from "../world.js";
import { GLITTER_VS, GLITTER_FS, createGlitter } from "../gfx/glitter.js";
import { slopeVariance, WIND } from "./water.js";
import { STEPS } from "../gfx/photometry.js";

// Reflections in water: the share of the main-beam intensity sent just below the horizontal, towards water in front,
// CHOSEN 0.3 (between the main beam and its 10 % curve, which reaches 2.5 degrees below it: AC 150/5345-46F Table 3-2).
const GLITTER_INTENSITY = `float glitterIntensity(vec3 Lw, float kind) { return 0.3; }`;
import { parseRunway, runwayLights, papiUnits, papiWhiteness, papiColour, elevationAngle, BRIGHTNESS, PAPI_UNIT } from "../aids.js";

const FT = 0.3048;
// Colours as linear chromaticities scaled to unit luminance, CHOSEN to sit inside the aviation colour boundaries
// of FAA AC 150/5345-46 (white, green, red, yellow) as nearly as sRGB primaries allow.
const lum = (c) => c.map((x) => x / (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]));
export const COLOURS = { white: lum([1.0, 0.82, 0.58]), green: lum([0.06, 1.0, 0.42]), red: lum([1.0, 0.035, 0.015]), yellow: lum([1.0, 0.55, 0.06]) };
// position 3, colour from end A 3 + cd, from end B 3 + cd, runway axis 3, flash 2, beam index, side (-1 left, 0, 1 right of the axis), system
const FLOATS = 19;
/** Height of the light centre above the ground, m: elevated fixtures 14 in (AC 150/5340-30J 2.3.1.2.3), CHOSEN 0.35; in-pavement 0.05. */
const LIFT = { elevated: 0.35, flush: 0.05 };
/**
 * Luminous intensity in cd of a light of aids.js relative brightness 1 before slice 8: kept for the counts. The
 * intensities now come from gfx/photometry.js (FIXTURES, STEPS).
 */
export const INTENSITY = { day: 10000, night: 10000 * 0.0016 };

/**
 * What one PAPI unit sends towards an eye `d` (scene vector from the unit's light to the eye): its whiteness (aids.js),
 * its luminous intensity in cd at full (day) setting and its colour (linear, unit luminance). `out` is the unit's
 * axis, horizontal, towards the approach; `up` its vertical; `aim` its setting angle in degrees.
 */
export function papiTowards(d, out, up, aim) {
  const u = d[0] * up[0] + d[1] * up[1] + d[2] * up[2], f = d[0] * out[0] + d[1] * out[1] + d[2] * out[2];
  const lx = d[0] - u * up[0] - f * out[0], ly = d[1] - u * up[1] - f * out[1], lz = d[2] - u * up[2] - f * out[2];
  const side = Math.hypot(lx, ly, lz), az = Math.atan2(side, f) * 180 / Math.PI, el = elevationAngle(u, Math.hypot(f, side));
  const w = papiWhiteness(aim, el, az), red = papiIntensity(az, el - aim);
  // In the transition both filters' light reaches the eye, each in its share.
  const cr = red * (1 - w), cw = red * PAPI_WHITE_OVER_RED * w, cd = cr + cw;
  const colour = cd > 0 ? COLOURS.red.map((r, j) => (r * cr + COLOURS.white[j] * cw) / cd) : COLOURS.red;
  return { whiteness: w, cd, colour, az, el };
}

// The housings: opaque, lit as every other surface (irradiance from the Sun, the sky and the shadow map).
const BOX_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec3 a_col;
${FRAME_GLSL}
out vec3 v_pos; out vec3 v_normal; out vec3 v_col;
void main() { v_pos = a_pos; v_normal = a_normal; v_col = a_col; gl_Position = viewProj * vec4(a_pos, 1.0); }`;
const BOX_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec3 v_col;
${COMMON_GLSL}
out vec4 o;
void main() {
  vec3 n = normalize(v_normal);
  vec3 E = irradiance(n, v_pos, terrainShadow(v_pos), 1.0);
  o = finish(applyAerial(v_col / M_PI * E * exposure(), v_pos), 1.0);
}`;
const BOX_SHADOW_VS = `#version 300 es
in vec3 a_pos;
uniform mat4 u_lightVP;
void main() { gl_Position = u_lightVP * vec4(a_pos, 1.0); }`;
const DEPTH_FS = `#version 300 es
precision highp float;
void main() {}`;
// The lenses: the unit's intensity towards the eye over the aperture it leaves from is a luminance (cd/m2). Far
// beyond what a display shows, so it is held at the sprite core's limit with its hue kept (gfx/glare.js corePeakFor).
const LENS_VS = `#version 300 es
in vec3 a_pos; in vec2 a_uv; in vec3 a_glow;
${FRAME_GLSL}
out vec3 v_pos; out vec2 v_uv; out vec3 v_glow;
void main() { v_pos = a_pos; v_uv = a_uv; v_glow = a_glow; gl_Position = viewProj * vec4(a_pos, 1.0); }`;
const LENS_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec2 v_uv; in vec3 v_glow;
${COMMON_GLSL}
${PSF_GLSL}
out vec4 o;
void main() {
  if (dot(v_uv, v_uv) > 1.0) discard;
  vec3 c = (v_glow + vec3(0.03) / M_PI * irradiance(vec3(0.0, 1.0, 0.0), v_pos, terrainShadow(v_pos), 1.0)) * exposure();
  float m = max(c.r, max(c.g, c.b));
  o = finish(applyAerial(c * min(1.0, corePeakFor(c) / max(m, 1e-6)), v_pos), 1.0);
}`;

const VS = `#version 300 es
in vec3 a_pos; in vec4 a_colA; in vec4 a_colB; in vec3 a_axis; in vec2 a_flash; in vec3 a_fix;
${COMMON_GLSL}
${BEAM_GLSL}
${SPRITE_VS_GLSL}
uniform vec4 u_beamMain[${BEAM_ORDER.length}]; uniform vec4 u_beamTen[${BEAM_ORDER.length}]; uniform float u_beamOmni[${BEAM_ORDER.length}];
uniform float u_step[${SYSTEMS.length}];
void main() {
  vec3 d = eyeT.xyz - a_pos;
  float along = dot(d, a_axis);
  bool fromA = along < 0.0;                              // the eye is on the first end's side of the light
  vec4 c = fromA ? a_colA : a_colB;
  float on = a_flash.x > 0.0 ? step(fract((eyeT.w + a_flash.y) / a_flash.x), 0.12) : 1.0;
  float dist = max(length(d), 1.0);
  // The beam: the fixture faces the side the eye is on; h is positive towards the runway's centreline (toe-in), v the
  // elevation above the fixture's horizontal (the scene's y, within 0.06 degrees here).
  vec3 face = fromA ? -a_axis : a_axis;
  vec3 right = normalize(cross(a_axis, vec3(0.0, 1.0, 0.0)));          // right of the runway's direction (aids.js c > 0)
  float fwd = dot(d, face);
  // a_fix.y: which side of the runway's axis the light stands (0 on it); towards the centreline is the other way.
  float lat = a_fix.y != 0.0 ? dot(d, -a_fix.y * right) : dot(d, right);
  float h = degrees(atan(lat, fwd));
  float v = degrees(asin(clamp(d.y / dist, -1.0, 1.0)));
  int bi = int(a_fix.x + 0.5), si = int(a_fix.z + 0.5);
  float beam = fwd <= 0.0 && u_beamOmni[bi] <= 0.0 && u_beamMain[bi].x > -170.0 ? 0.0 : beamFactor(h, v, u_beamMain[bi], u_beamTen[bi], u_beamOmni[bi]);
  float I = c.a * on * beam * u_step[si];
  // Pull the light along the line of sight towards the eye: same place on screen; its sprite, a flat square at one
  // depth, is not cut by the ground just in front of the light (a quarter of the distance, at most 300 m).
  vec3 p = a_pos + d / dist * min(dist * 0.25, 300.0);
  float E = I * aerial(a_pos).a / (dist * dist);
  gl_PointSize = pointSprite(E, c.rgb);
  gl_Position = (I > 0.0) ? viewProj * vec4(bend(p), 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
${COMMON_GLSL}
${SPRITE_FS_GLSL}
out vec4 o;
void main() { o = vec4(finish(pointSpriteColour(), 1.0).rgb, pointSpriteCover()); }`;

/** Interleave lights into the vertex layout; returns the Float32Array. */
function pack(entries) {
  const data = new Float32Array(entries.length * FLOATS);
  entries.forEach((e, i) => {
    const o = i * FLOATS;
    data.set(e.pos, o);
    const colour = (name, at) => { if (name) { data.set(COLOURS[name], o + at); data[o + at + 3] = e.cd?.[name] ?? 0; } };
    colour(e.a, 3); colour(e.b, 7);
    data.set(e.axis, o + 11);
    if (e.flash) { data[o + 14] = e.flash.period; data[o + 15] = e.flash.phase; }
    data[o + 16] = BEAM_ORDER.indexOf(e.beam ?? "omni"); data[o + 17] = e.side ?? 0; data[o + 18] = SYSTEMS.indexOf(e.system ?? "runway");
  });
  return data;
}

function vertexArray(gl, prog, data, usage) {
  const vao = gl.createVertexArray(), buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, usage);
  [["a_pos", 3, 0], ["a_colA", 4, 3], ["a_colB", 4, 7], ["a_axis", 3, 11], ["a_flash", 2, 14], ["a_fix", 3, 16]].forEach(([name, size, at]) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, FLOATS * 4, at * 4);
  });
  gl.bindVertexArray(null);
  return { vao, buffer, count: data.length / FLOATS };
}

/**
 * The MALSR's runway alignment indicator lights, which aids.js does not place: five sequenced flashers on the
 * extended centreline at 1,600 to 2,400 ft, 200 ft apart, flashing towards the threshold twice a second (UFC 3-535-01
 * 3-5.3.3; the sequence rate as the MALSF's in aids.js). Runway frame of end k, as aids.js toRunway: x along the
 * approach from the threshold, negative before it.
 */
export function railLights(rw) {
  const out = [];
  rw.ends.forEach((e, k) => {
    if (e.approachLights !== "MALSR") return;
    for (let i = 0; i < 5; i++) {
      const x = e.threshold - (2400 - 200 * i) * FT;
      const s = k === 0 ? x : rw.length - x;
      out.push({ kind: "RAIL", s, c: 0, seen: k === 0 ? { a: "white", b: null } : { a: null, b: "white" }, flash: { period: 0.5, phase: -i * 0.5 / 5 } });
    }
  });
  return out;
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * The PAPI units of a world, placed: for each, the scene position of its ground point and of its light, its axes
 * (`out` horizontal towards the approach, `up`), its setting angle and its runway end. `ground(s, c, lift)` and
 * `latLon(s, c)` are a runwayPlacer's. Pure given those; lights.js and the tests use it.
 */
export function placePapi(rw, placer, upAt) {
  const units = [];
  rw.ends.forEach((end, k) => {
    papiUnits(rw, k).forEach((u, i) => {
      const up = upAt(...placer.latLon(u.s, u.c));
      // Towards the approach: back along the landing direction, made square to the unit's own vertical.
      const a = placer.axis.map((x) => (k === 0 ? -x : x)), dot = a[0] * up[0] + a[1] * up[1] + a[2] * up[2];
      const out = unit3([a[0] - dot * up[0], a[1] - dot * up[1], a[2] - dot * up[2]]), side = cross(out, up);
      const base = placer.at(u.s, u.c, 0);
      // The light leaves from the lenses in the front face (gfx/lha.js `source`: half the housing's length out, at lens height).
      const pos = [0, 1, 2].map((j) => base[j] + out[j] * PAPI_UNIT.length / 2 + up[j] * PAPI_UNIT.lens);
      units.push({ base, pos, out, up, side, aim: u.aim, end: end.id, index: i, k });
    });
  });
  return units;
}

export function lightLayer({ gl, frame, tile, manifest, water }) {
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const glitterProg = water ? program(gl, GLITTER_VS(GLITTER_INTENSITY), GLITTER_FS(GLITTER_INTENSITY)) : null;
  const steady = [], papis = [];
  const kinds = {};
  const upAt = (lat, lon) => { const m = relate(localFrame(lat, lon, 0), frame).rotation; return gl3([-m[2], -m[5], -m[8]]); };
  for (const airport of manifest.airports) for (const raw of airport.runways) {
    const rw = parseRunway(raw), placer = runwayPlacer(tile, frame, raw, rw.length);
    for (const l of [...runwayLights(rw), ...railLights(rw)]) {
      const kind = l.kind === "threshold" && l.brightness === BRIGHTNESS.approach ? "approach threshold" : l.kind;
      const fx = fixtureFor(kind, rw.edgeLights ?? "MED");
      const flush = kind === "centreline" || kind === "touchdown zone";
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      steady.push({ pos: placer.at(l.s, l.c, flush ? LIFT.flush : LIFT.elevated), a: l.seen.a, b: l.seen.b, axis: placer.axis, cd: fx.cd,
        beam: fx.beam, system: fx.system, side: kind === "edge" || kind === "touchdown zone" ? Math.sign(l.c) : 0, flash: l.flash, latLon: placer.latLon(l.s, l.c) });
    }
    for (const u of placePapi(rw, placer, upAt)) papis.push({ ...u, slot: u.k === 0 ? 3 : 7, axis: placer.axis });
  }
  const fixed = vertexArray(gl, prog, pack(steady), gl.STATIC_DRAW);
  // Steady lights' reflections at their night step (flashers left out: a flash's reflection lasts as long as the flash).
  const toGrid = ([lat, lon]) => ({ i: (lat - tile.south) / tile.step, j: (lon - tile.west) / tile.step });
  const glitter = glitterProg ? createGlitter(gl, glitterProg, water, tile, steady.filter((l) => !l.flash).map((l) => {
    const name = l.a ?? l.b, g = toGrid(l.latLon);
    return { ...g, pos: l.pos, colour: COLOURS[name], cd: (l.cd[name] ?? 0) * STEPS.night[l.system], kind: 0, lat: l.latLon[0], lon: l.latLon[1] };
  }), (body, l) => gl3(frame.toNed(l.lat, l.lon, water.levels[body]))[1]) : null;
  const papiData = pack(papis.map((p) => ({ ...p, a: null, b: null, beam: "given", system: "papi", side: 0 })));
  const papi = vertexArray(gl, prog, papiData, gl.DYNAMIC_DRAW);
  const seen = papis.map(() => ({ whiteness: 0, cd: 0, colour: COLOURS.red }));
  const drawables = [fixed, papi];
  const beamMain = new Float32Array(BEAM_ORDER.flatMap((b) => BEAMS[b].main)), beamTen = new Float32Array(BEAM_ORDER.flatMap((b) => BEAMS[b].ten));
  const beamOmni = new Float32Array(BEAM_ORDER.map((b) => BEAMS[b].omni)), steps = new Float32Array(SYSTEMS.length);

  // ---- The housings: one mesh of every unit, and the lenses with what each sends towards the eye ----
  const boxProg = program(gl, BOX_VS, BOX_FS), boxShadow = program(gl, BOX_SHADOW_VS, DEPTH_FS), lensProg = program(gl, LENS_VS, LENS_FS);
  const mesh = { p: [], n: [], c: [], i: [] }, lens = { p: [], uv: [], i: [], of: [] };
  papis.forEach((u, k) => {
    const m = lhaMesh(u.aim), at = (v) => [0, 1, 2].map((j) => u.base[j] + u.out[j] * v[0] + u.up[j] * v[1] + u.side[j] * v[2]);
    const turn = (v) => [0, 1, 2].map((j) => u.out[j] * v[0] + u.up[j] * v[1] + u.side[j] * v[2]);
    const base = mesh.p.length / 3;
    for (let v = 0; v < m.positions.length; v += 3) { mesh.p.push(...at(m.positions.slice(v, v + 3))); mesh.n.push(...turn(m.normals.slice(v, v + 3))); mesh.c.push(...m.colours.slice(v, v + 3)); }
    for (const i of m.indices) mesh.i.push(base + i);
    for (const l of m.lenses) {
      const b = lens.p.length / 3;
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        lens.p.push(...at([0, 1, 2].map((j) => l.centre[j] + l.radius * (x * l.right[j] + y * l.up[j])))); lens.uv.push(x, y); lens.of.push(k);
      }
      lens.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  });
  const attrib = (p, name, data, size, usage = gl.STATIC_DRAW) => {
    const buffer = gl.createBuffer(), loc = gl.getAttribLocation(p.p, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
    return buffer;
  };
  const indexed = (indices) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW); };
  const boxVao = gl.createVertexArray(), boxShadowVao = gl.createVertexArray(), lensVao = gl.createVertexArray();
  gl.bindVertexArray(boxVao);
  const boxPos = attrib(boxProg, "a_pos", new Float32Array(mesh.p), 3);
  attrib(boxProg, "a_normal", new Float32Array(mesh.n), 3); attrib(boxProg, "a_col", new Float32Array(mesh.c), 3); indexed(mesh.i);
  gl.bindVertexArray(boxShadowVao);
  { const loc = gl.getAttribLocation(boxShadow.p, "a_pos"); gl.bindBuffer(gl.ARRAY_BUFFER, boxPos); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0); indexed(mesh.i); }
  gl.bindVertexArray(lensVao);
  attrib(lensProg, "a_pos", new Float32Array(lens.p), 3); attrib(lensProg, "a_uv", new Float32Array(lens.uv), 2);
  const glow = new Float32Array(lens.of.length * 3), glowBuffer = attrib(lensProg, "a_glow", glow, 3, gl.DYNAMIC_DRAW); indexed(lens.i);
  gl.bindVertexArray(null);
  const area = lensArea();
  /** What every unit sends towards the eye of frame `f`, into `seen`, the sprite's buffer and the lenses' glow. */
  const look = (f) => {
    const step = stepFraction("papi", f.light.day);
    for (let i = 0; i < papis.length; i++) {
      const p = papis[i], o = i * FLOATS + p.slot;
      const s = seen[i] = papiTowards([f.eye[0] - p.pos[0], f.eye[1] - p.pos[1], f.eye[2] - p.pos[2]], p.out, p.up, p.aim);
      papiData.set(s.colour, o); papiData[o + 3] = s.cd;
      // The lens: its luminance towards the eye, cd/m2 by colour, at the setting the photocell holds.
      for (let v = 0; v < lens.of.length; v++) if (lens.of[v] === i) for (let j = 0; j < 3; j++) glow[v * 3 + j] = s.colour[j] * s.cd * step / area;
    }
  };
  /** The units' housings: opaque, drawn with the scene's surfaces (render.js calls this in the first phase). */
  const housings = {
    count: papis.length, vertices: mesh.p.length / 3,
    draw(f) {
      if (!papis.length) return;
      look(f);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.useProgram(boxProg.p); gl.bindVertexArray(boxVao); gl.drawElements(gl.TRIANGLES, mesh.i.length, gl.UNSIGNED_SHORT, 0);
      gl.useProgram(lensProg.p); gl.bindVertexArray(lensVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, glowBuffer); gl.bufferSubData(gl.ARRAY_BUFFER, 0, glow);
      gl.drawElements(gl.TRIANGLES, lens.i.length, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    },
    /** Into one shadow cascade, when any unit can fall inside it. Returns draw calls. */
    drawShadow(f, cascade) {
      const [cx, , cz] = cascade.centre, r = cascade.radius + 5;
      if (!papis.some((p) => Math.hypot(p.base[0] - cx, p.base[2] - cz) < r)) return 0;
      gl.useProgram(boxShadow.p); gl.uniformMatrix4fv(boxShadow.uniforms.u_lightVP, false, cascade.viewProj);
      gl.bindVertexArray(boxShadowVao); gl.drawElements(gl.TRIANGLES, mesh.i.length, gl.UNSIGNED_SHORT, 0); gl.bindVertexArray(null);
      return 1;
    },
  };
  let lastF = null;
  // Runway, approach and end-identifier lights by day: off unless asked for (photometry.js stepFraction).
  let byDay = false;

  return {
    id: "lights", label: "Lights", phase: "late", source: "FAA NASR lighting codes, AC 150/5340-30J, AC 150/5345-46F photometry, PAPI per AC 150/5345-28H",
    housings,
    /** Ask for the runway's lights by day (true), or leave them to the rule (false). Returns the setting. */
    byDay(on) { if (on !== undefined) byDay = !!on; return byDay; },
    /**
     * For checks: what each PAPI showed in the last frame drawn, inboard unit first (`papi`), and each unit as drawn
     * (`papiUnits`): its runway end, colour, whiteness, intensity towards the eye in cd at the frame's setting, its
     * distance in metres and where its light projects in CSS pixels (null behind the eye or off the screen). The
     * position is where the scene put it: nothing is moved or enlarged for the screen.
     */
    inspect() {
      const byEnd = {}, f = lastF, m = f?.viewProj;
      papis.forEach((p, i) => (byEnd[p.end] ??= []).push(papiColour(seen[i].whiteness)));
      const units = !f ? [] : papis.map((p, i) => {
        const [x, y, z] = p.pos, w = m[3] * x + m[7] * y + m[11] * z + m[15];
        const nx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w, ny = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
        const on = w > 0 && Math.abs(nx) <= 1 && Math.abs(ny) <= 1, cssW = f.target[0] / f.dpr, cssH = f.target[1] / f.dpr;
        return { end: p.end, index: p.index, colour: papiColour(seen[i].whiteness), whiteness: seen[i].whiteness, cd: seen[i].cd * stepFraction("papi", f.light.day),
          distance: Math.hypot(f.eye[0] - x, f.eye[1] - y, f.eye[2] - z), x: on ? (nx + 1) / 2 * cssW : null, y: on ? (1 - ny) / 2 * cssH : null };
      });
      return { papi: byEnd, papiUnits: units, housings: papis.length, lights: steady.length, kinds, steps: Object.fromEntries(SYSTEMS.map((s, i) => [s, steps[i]])), reflected: glitter?.count ?? 0 };
    },
    draw(f) {
      // PAPI colours and intensities for this eye position, written in place.
      look(f); lastF = f;
      gl.bindBuffer(gl.ARRAY_BUFFER, papi.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, papiData);
      SYSTEMS.forEach((s, i) => { steps[i] = stepFraction(s, f.light.day, byDay); });

      // The cockpit is already drawn, its window depth in [0, 0.0005] (layers/aircraft.js). A light's window depth is
      // near 1, so the airframe rejects the sprite. The halo does not write depth, or it would hide the ground behind it.
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      // The light adds; a core brighter than the display's white also covers what is behind it (glare.js).
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog.p);
      gl.uniform4fv(U["u_beamMain[0]"], beamMain); gl.uniform4fv(U["u_beamTen[0]"], beamTen);
      gl.uniform1fv(U["u_beamOmni[0]"], beamOmni); gl.uniform1fv(U["u_step[0]"], steps);
      for (const v of drawables) { gl.bindVertexArray(v.vao); gl.drawArrays(gl.POINTS, 0, v.count); }
      gl.blendFunc(gl.ONE, gl.ONE);
      if (f.light.day < 1) glitter?.draw(slopeVariance(WIND.speed), 1 - f.light.day);
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
  };
}
