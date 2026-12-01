// Light layer: runway, approach and PAPI lights decided by aids.js from the NASR codes, drawn as photometric point
// sources. Each light carries the colour and intensity seen from either end of its runway; the vertex shader picks one
// by where the eye is, applies the fixture's beam (gfx/photometry.js, AC 150/5345-46F) and the circuit's brightness
// step (JO 7110.65), and the air's transmittance; the sprite is the eye's point-spread function (gfx/glare.js).
// PAPI colours come from aids.js's PAPI model and the actual eye position, every frame.
import { program, runwayPlacer, gl3 } from "../render.js";
import { COMMON_GLSL } from "../gfx/shading.js";
import { SPRITE_VS_GLSL, SPRITE_FS_GLSL } from "../gfx/glare.js";
import { BEAMS, BEAM_ORDER, BEAM_GLSL, SYSTEMS, fixtureFor, stepFraction, FIXTURES } from "../gfx/photometry.js";
import { localFrame, relate } from "../world.js";
import { GLITTER_VS, GLITTER_FS, createGlitter } from "../gfx/glitter.js";
import { slopeVariance, WIND } from "./water.js";
import { STEPS } from "../gfx/photometry.js";

// Reflections in water: the share of the main-beam intensity sent just below the horizontal, towards water in front,
// CHOSEN 0.3 (between the main beam and its 10 % curve, which reaches 2.5 degrees below it: AC 150/5345-46F Table 3-2).
const GLITTER_INTENSITY = `float glitterIntensity(vec3 Lw, float kind) { return 0.3; }`;
import { parseRunway, runwayLights, papiUnits, papiWhiteness, elevationAngle, BRIGHTNESS } from "../aids.js";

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
export const INTENSITY = { day: FIXTURES.edge.HIGH.cd.white, night: FIXTURES.edge.HIGH.cd.white * 0.0016 };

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
void main() { o = finish(pointSpriteColour(), 1.0); }`;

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

export function lightLayer({ gl, frame, tile, manifest, water }) {
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const glitterProg = water ? program(gl, GLITTER_VS(GLITTER_INTENSITY), GLITTER_FS(GLITTER_INTENSITY)) : null;
  const steady = [], papis = [];
  const kinds = {};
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
    rw.ends.forEach((end, k) => {
      for (const u of papiUnits(rw, k)) {
        const [lat, lon] = placer.latLon(u.s, u.c), m = relate(localFrame(lat, lon, 0), frame).rotation;
        // The unit's own vertical, in scene coordinates: its beam angles are measured from its local horizontal.
        papis.push({ pos: placer.at(u.s, u.c, LIFT.elevated), up: gl3([-m[2], -m[5], -m[8]]), aim: u.aim, slot: k === 0 ? 3 : 7, axis: placer.axis, end: end.id });
      }
    });
  }
  const fixed = vertexArray(gl, prog, pack(steady), gl.STATIC_DRAW);
  // Steady lights' reflections at their night step (flashers left out: a flash's reflection lasts as long as the flash).
  const toGrid = ([lat, lon]) => ({ i: (lat - tile.south) / tile.step, j: (lon - tile.west) / tile.step });
  const glitter = glitterProg ? createGlitter(gl, glitterProg, water, tile, steady.filter((l) => !l.flash).map((l) => {
    const name = l.a ?? l.b, g = toGrid(l.latLon);
    return { ...g, pos: l.pos, colour: COLOURS[name], cd: (l.cd[name] ?? 0) * STEPS.night[l.system], kind: 0, lat: l.latLon[0], lon: l.latLon[1] };
  }), (body, l) => gl3(frame.toNed(l.lat, l.lon, water.levels[body]))[1]) : null;
  const papiData = pack(papis.map((p) => ({ ...p, a: null, b: null, beam: "omni", system: "papi" })));
  const papi = vertexArray(gl, prog, papiData, gl.DYNAMIC_DRAW);
  const whiteness = new Float32Array(papis.length);
  const drawables = [fixed, papi];
  const beamMain = new Float32Array(BEAM_ORDER.flatMap((b) => BEAMS[b].main)), beamTen = new Float32Array(BEAM_ORDER.flatMap((b) => BEAMS[b].ten));
  const beamOmni = new Float32Array(BEAM_ORDER.map((b) => BEAMS[b].omni)), steps = new Float32Array(SYSTEMS.length);
  const P = FIXTURES.PAPI.cd;

  return {
    id: "lights", label: "Lights", phase: "late", source: "FAA NASR lighting codes, AC 150/5340-30J, AC 150/5345-46F photometry, PAPI per AC 150/5345-28H",
    /** For checks: what each PAPI showed in the last frame drawn, inboard unit first. */
    inspect() {
      const byEnd = {};
      papis.forEach((p, i) => (byEnd[p.end] ??= []).push(whiteness[i] === 0 ? "red" : whiteness[i] === 1 ? "white" : "transition"));
      return { papi: byEnd, lights: steady.length, kinds, steps: Object.fromEntries(SYSTEMS.map((s, i) => [s, steps[i]])), reflected: glitter?.count ?? 0 };
    },
    draw(f) {
      // PAPI colours for this eye position, written in place; intensity follows the colour (red filters pass less).
      for (let i = 0; i < papis.length; i++) {
        const p = papis[i], o = i * FLOATS + p.slot;
        const dx = f.eye[0] - p.pos[0], dy = f.eye[1] - p.pos[1], dz = f.eye[2] - p.pos[2];
        const up = dx * p.up[0] + dy * p.up[1] + dz * p.up[2];
        const across = Math.sqrt(Math.max(dx * dx + dy * dy + dz * dz - up * up, 0));
        const w = papiWhiteness(p.aim, elevationAngle(up, across));
        whiteness[i] = w;
        for (let j = 0; j < 3; j++) papiData[o + j] = COLOURS.red[j] + (COLOURS.white[j] - COLOURS.red[j]) * w;
        papiData[o + 3] = P.red + (P.white - P.red) * w;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, papi.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, papiData);
      SYSTEMS.forEach((s, i) => { steps[i] = stepFraction(s, f.light.day); });

      // The cockpit is already drawn, its window depth in [0, 0.0005] (layers/aircraft.js). A light's window depth is
      // near 1, so the airframe rejects the sprite. The halo does not write depth, or it would hide the ground behind it.
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(prog.p);
      gl.uniform4fv(U["u_beamMain[0]"], beamMain); gl.uniform4fv(U["u_beamTen[0]"], beamTen);
      gl.uniform1fv(U["u_beamOmni[0]"], beamOmni); gl.uniform1fv(U["u_step[0]"], steps);
      for (const v of drawables) { gl.bindVertexArray(v.vao); gl.drawArrays(gl.POINTS, 0, v.count); }
      if (f.light.day < 1) glitter?.draw(slopeVariance(WIND.speed), 1 - f.light.day);
      gl.disable(gl.BLEND); gl.depthMask(true);
    },
  };
}
