// Samplers: a WebGL 2 fragment shader is sure of 16 texture units, and a program over that does not link. The page
// holds every program to SAMPLER_LIMIT (the gate counts linked programs: budget_check.py). Here: the counters themselves,
// and the shared GLSL's own samplers, which every scene program that lights a surface carries before it adds its own.
import test from "node:test";
import assert from "node:assert/strict";
import { samplersOf, declaredSamplers, SAMPLER_LIMIT, UNITS } from "../web/gfx/gl.js";
import { COMMON_GLSL } from "../web/gfx/shading.js";
import { GROUND_GLSL } from "../web/layers/terrain.js";

test("samplersOf counts sampler uniforms, an array once per element, and nothing else", () => {
  const SAMPLER_2D = 0x8b5e, SAMPLER_2D_ARRAY = 0x8dc1, UNSIGNED_INT_SAMPLER_2D = 0x8dd2, SAMPLER_2D_SHADOW = 0x8b62, FLOAT_VEC4 = 0x8b52;
  const names = samplersOf([{ name: "u_a", type: SAMPLER_2D, size: 1 }, { name: "u_v", type: FLOAT_VEC4, size: 1 }, { name: "u_b[0]", type: SAMPLER_2D_ARRAY, size: 3 },
    { name: "u_c", type: UNSIGNED_INT_SAMPLER_2D, size: 1 }, { name: "u_d", type: SAMPLER_2D_SHADOW, size: 1 }]);
  assert.deepEqual(names, ["u_a", "u_b[0]", "u_b[0]", "u_b[0]", "u_c", "u_d"]);
});

test("declaredSamplers reads declarations with and without a precision, and skips comments", () => {
  const src = "uniform sampler2D u_a; uniform highp usampler2D u_b;\n// uniform sampler2D u_no;\n/* uniform sampler2D u_no2; */ uniform highp sampler2DArray u_c; uniform vec4 u_v;";
  assert.deepEqual(declaredSamplers(src), ["u_a", "u_b", "u_c"]);
});

test("the shared GLSL leaves a scene program room for its own samplers", () => {
  const common = declaredSamplers(COMMON_GLSL), ground = declaredSamplers(GROUND_GLSL).filter((n) => !common.includes(n));
  // RECORDED 6 December 2026: 9 shared (two of them, u_trans and u_sceneDepth, used by few programs), 2 more for the ground.
  // Raising either number takes a sampler from every program: merge a texture into one of these instead
  // (docs/render-buffers.md, "Samplers").
  assert.ok(common.length <= 9, `COMMON_GLSL declares ${common.length} samplers: ${common.join(" ")}`);
  assert.ok(common.length + ground.length <= SAMPLER_LIMIT - 1, `the ground's programs start at ${common.length + ground.length} of ${SAMPLER_LIMIT}`);
  // Every shared sampler has a unit, and no two share one.
  for (const n of common) assert.ok(UNITS[n] !== undefined, `${n} has no unit in gfx/gl.js UNITS`);
  assert.equal(new Set(Object.values(UNITS)).size, Object.keys(UNITS).length);
});
