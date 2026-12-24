// The spinning propeller's disc in the WebGPU renderer (web/lab/hero/aircraft/render.js fsProp), on the shader's own line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("a blade's smear is continuous right round the disc", () => {
  const wgsl = readFileSync(new URL("../web/lab/hero/aircraft/render.js", import.meta.url), "utf8");
  const line = wgsl.match(/let inSweep = (.*);/)[1];
  const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const inSweep = new Function("rel", "S", "e", "PI", "smoothstep", `const back = rel - 2.0 * PI; return ${line};`);
  const N = 20000, turn = 2 * Math.PI;
  for (const rpm of [450, 700, 1500, 2400]) for (const e of [0.1, 0.3, 1]) {
    const S = rpm / 60 * turn / 120, at = (k) => Math.min(1, inSweep((k % N) / N * turn, S, e, Math.PI, smoothstep));
    let step = 0, most = 0;
    for (let k = 0; k < N; k++) { step = Math.max(step, Math.abs(at(k + 1) - at(k))); most = Math.max(most, at(k)); }
    // The steepest slope a smoothstep 1.5 e wide has is 1 / e; twice that where two of them overlap.
    assert.ok(step < 2.1 * turn / N / e, `${rpm} rpm, e ${e}: a jump of ${step.toFixed(3)}`);
    assert.ok(most > 0.9 || S < 1.5 * e, `${rpm} rpm, e ${e}: covers ${most}`);
  }
});
