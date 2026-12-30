// The daylight film (web/lab/hero/camera.js DAY_FILM): there by day, gone by night, and out of the way of a city's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_FILM, filmOf } from "../web/lab/hero/camera.js";
const plain = { ev: 0, contrast: 1, colour: 1, warm: 0, green: 0 };
test("no film of its own once the sun is down", () => { for (const el of [-90, -10, -4]) assert.deepEqual(filmOf(el), plain); });
test("a stop or so by day, and no step anywhere on the way", () => {
  assert.ok(filmOf(14).ev > 0.9 && filmOf(90).ev === DAY_FILM.at(-1)[1]);
  for (let el = -6, last = filmOf(-6.1); el < 90; el += 0.1) { const f = filmOf(el); for (const k in f) assert.ok(Math.abs(f[k] - last[k]) < 0.02, `${k} at ${el}`); last = f; }
});
test("over a city the film is the city's", () => {
  const N = { air: 1, ev: 0.8, contrast: 1.6, colour: 1.1, warm: -0.1, green: 0.03 }, f = filmOf(40, N);
  for (const k of ["ev", "contrast", "colour", "warm", "green"]) assert.ok(Math.abs(f[k] - N[k]) < 1e-12, k);
});
