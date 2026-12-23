// The Cessna's panel, wing and roof against what was measured on photographs of real 172s (docs/c172-photogrammetry.md),
// and the panel's own order: nothing on its face overlaps, nothing hangs over its edge, every dial can be read.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as G from "../web/aircraft/c172-geometry.js";
import { YOKE, KNOBS } from "../web/aircraft/c172-cabin.js";
import * as L from "../web/lab/hero/aircraft/c172/cockpit/panel-layout.js";
import { radioFurniture } from "../web/aircraft/c172-radios.js";
import { FS, WL, X, Z, WING, wingXY, N2412, skinY, OPENINGS, Y, sectionAt } from "../web/lab/hero/aircraft/c172/lines.js";
import { cockpitFocal } from "../web/camera.js";

const { panel: M, roof: R } = JSON.parse(readFileSync(new URL("./fixtures/c172-nasa.json", import.meta.url), "utf8"));
const within = (value, [want, tolerance], what) => assert.ok(Math.abs(value - want) <= tolerance, `${what}: ${value.toFixed(2)}, measured ${want} +/- ${tolerance}`);
const at = (name) => L.instrument(name);

test("the panel stands where the real one does", () => {
  within(G.GLARE.lipWL, M.lipWL, "glareshield's lip");
  within(G.COMPASS.wl + G.COMPASS.half[2], M.compassTopWL, "compass");
  within(at("asi").wl, M.row1WL, "top row"); within(G.PANEL.bottomWL, M.footWL, "foot");
  // Distances on the panel's face are known better than its height over the floor.
  within(G.GLARE.lipWL - at("asi").wl, M.lipOverRow1, "lip over the top row");
  within(at("asi").wl - at("tc").wl, M.row1To2, "first to second row"); within(at("asi").wl - at("tach").wl, M.row1To3, "first to third row");
  within(at("attitude").bl - at("asi").bl, M.column, "columns 1 and 2"); within(at("alt").bl - at("attitude").bl, M.column, "columns 2 and 3"); within(at("cdi").bl - at("alt").bl, M.column, "columns 3 and 4");
  within(at("asi").wl - YOKE.wl, M.row1ToYoke, "control wheels' shafts"); within(2 * YOKE.bl, M.yokeSpacing, "between the shafts");
  within(at("asi").wl - KNOBS.throttle[1], M.row1ToThrottle, "throttle"); within(KNOBS.mixture[0] - KNOBS.throttle[0], M.throttleToMixture, "throttle to mixture");
  L.BREAKER_ROWS.forEach((row, k) => within(at("asi").wl - row.wl, M.row1ToBreakers[k], "breakers, row " + (k + 1)));
  within(L.RADIOS[0][1] + L.RADIOS[0][2] / 2 - at("asi").wl, M.radioTopOverRow1, "top of the radios");
  within((G.glareWL(20, 0) - G.glareWL(10, 0)) / 10, M.shelfSlope, "the shelf's fall to the glass");
  for (const [bl, drop] of M.crown) within(G.GLARE.lipWL - G.glareWL(G.GLARE.lipFS, bl), [drop, 0.2], "lip's drop at BL " + bl);
});

test("the wing and the roof stand where the real ones do", () => {
  const top = (station) => WL(Math.max(skinY(X(station), 0), wingXY(Z(20.5), ...N2412.at((station - WING.leFS) / WING.rootChord).upper)[1]));
  for (const [station, wl] of R.scanTop) within(top(station), [wl, 1.2], "roof at FS " + station);
  within(WL(wingXY(Z(20.5), 1, 0)[1]), R.trailingEdgeWL, "the wing root's trailing edge");
  within(G.CABIN.headWL - WL(Y(-11.7)), R.cabinHeight, "floor to headliner");
  // The windscreen ends under the wing's nose: glass above it would look into the open wing.
  let seen = 0;
  for (let station = 24; station < 33; station += 0.25) for (let bl = 0; bl < 20; bl += 0.5) {
    const p = [X(station), skinY(X(station), Z(bl)), Z(bl)], x = (station - WING.leFS) / WING.rootChord;
    if (p[1] === null || x < 0 || OPENINGS.windscreen.sd(p) > 0) continue;
    seen++; assert.ok(p[1] < wingXY(p[2], ...N2412.at(x).lower)[1], `glass above the wing's skin at FS ${station}, BL ${bl}`);
  }
  assert.ok(seen > 5);
  // The door's head stays under the wing.
  const door = (wl) => OPENINGS.door.sd([X(47), Y(wl), Z(21)]) < 0;
  let head = 20; while (door(head)) head += 0.1;
  within(head + 11.7, R.doorHeight, "door opening"); assert.ok(sectionAt(47).top > Y(head));
});

test("nothing on the panel's face overlaps and nothing hangs over its edge", () => {
  const items = [], disc = (name, bl, wl, r, on = "") => items.push({ name, bl, wl, hx: r, hy: r, round: true, on }), box = (name, b0, w0, b1, w1, on = "") => items.push({ name, bl: (b0 + b1) / 2, wl: (w0 + w1) / 2, hx: (b1 - b0) / 2, hy: (w1 - w0) / 2, on });
  for (const [n, b, w, r] of L.ALL_INSTRUMENTS) if (L.TWIN.names.includes(n)) box(n, b - L.TWIN.hw - 0.12, w - L.TWIN.hh - 0.12, b + L.TWIN.hw + 0.12, w + L.TWIN.hh + 0.12); else disc(n, b, w, r);
  disc("blank", L.BLANK.bl, L.BLANK.wl, L.BLANK.r);
  for (const s of [-1, 1]) disc("shaft " + s, s * YOKE.bl, YOKE.wl, 0.95);
  L.POST_LIGHTS.forEach(([b, w], k) => disc("post light " + k, b, w, 0.17));
  for (const n of ["alt", "dg", "cdi", "cdi2", "adf", "clock"]) disc(n + "'s knob", ...L.knobMount(n), 0.17, n);
  L.RADIOS.forEach(([n, w, h]) => { box(n, L.RADIO_BL - L.RADIO_HALF, w - h * 0.46, L.RADIO_BL + L.RADIO_HALF, w + h * 0.46); assert.ok(radioFurniture(n, h).knobs.every(([, y, r]) => Math.abs(y) + r < h * 0.46), n + "'s knobs stay on its face"); });
  for (const [n, , b, w] of L.SWITCHES) box(n, b - 0.33, w - 0.5, b + 0.33, w + 0.5, "strip");
  for (const row of L.BREAKER_ROWS) row.items.forEach(([n], k) => disc("breaker " + n, row.b0 + k * row.pitch, row.wl, 0.27, "strip"));
  disc("ignition", L.IGNITION.bl, L.IGNITION.wl, 0.56, "strip"); disc("primer", L.PRIMER.bl, L.PRIMER.wl, 0.31, "strip"); disc("dimmer", L.DIMMER.bl, L.DIMMER.wl, 0.36, "strip"); disc("alternate static", L.ALT_STATIC.bl, L.ALT_STATIC.wl, 0.28, "strip");
  for (const [n, { radius }] of Object.entries(L.PUSH_PULL)) disc(n, ...KNOBS[n], radius / G.IN, "strip");
  for (const [n, b, w] of L.CABIN_KNOBS) disc(n, b, w, 0.42, "strip"); for (const [n, b, w] of L.JACKS) disc(n, b, w, 0.27, "strip"); disc("socket", L.SOCKET.bl, L.SOCKET.wl, 0.52, "strip");
  box("flaps", L.FLAP.pointerBL - 0.1, L.FLAP.fullWL - 0.2, L.FLAP.leverBL + 0.45, L.FLAP.upWL + 0.2, "strip");
  box("hours", L.HOUR_METER.b0, L.HOUR_METER.w0, L.HOUR_METER.b1, L.HOUR_METER.w1); box("map door", L.MAP_DOOR.b0, L.MAP_DOOR.w0, L.MAP_DOOR.b1, L.MAP_DOOR.w1);
  for (const [n, b0, w0, b1, w1, kind] of L.PLATES) box(n, b0, w0, b1, w1, kind === "overlay" ? "overlay" : /Limits|Map/.test(n) ? "map door" : "");
  const gap = (a, b) => {
    const x = Math.abs(a.bl - b.bl) - (a.round ? 0 : a.hx) - (b.round ? 0 : b.hx), y = Math.abs(a.wl - b.wl) - (a.round ? 0 : a.hy) - (b.round ? 0 : b.hy), r = (a.round ? a.hx : 0) + (b.round ? b.hx : 0);
    return a.round && b.round ? Math.hypot(a.bl - b.bl, a.wl - b.wl) - r : Math.min(Math.max(x, y), 0) + Math.hypot(Math.max(x, 0), Math.max(y, 0)) - r;
  };
  items.forEach((a, i) => {
    for (const s of [-1, 0, 1]) { const k = a.round && s ? 0.707 : 1, room = G.panelTopWL(a.bl + s * a.hx * k) - (a.wl + a.hy * k); assert.ok(room > 0.02, `${a.name} runs ${(-room).toFixed(2)} in over the panel's top`); }
    assert.ok(a.wl - a.hy > G.PANEL.bottomWL && Math.abs(a.bl) + a.hx < G.PANEL.halfWidth, a.name + " is on the panel");
    if (a.on === "strip") assert.ok(items.some((p) => p.on === "overlay" && Math.abs(a.bl - p.bl) + a.hx <= p.hx && Math.abs(a.wl - p.wl) + a.hy <= p.hy), a.name + " stands on one overlay");
    for (const b of items.slice(i + 1)) {
      if (a.on === b.name || b.on === a.name || (a.on === "strip" && b.on === "overlay")) continue;
      assert.ok(gap(a, b) > 0.01, `${a.name} and ${b.name}: ${gap(a, b).toFixed(2)} in`);
    }
  });
});

test("every dial is large enough to read from the seat, on a desktop and on a phone", () => {
  const eye = G.EYE_STATION, px = (n, W, H, bottom = 0) => { const i = at(n); return 2 * i.r / Math.hypot(eye.fs - G.panelFS(i.wl), eye.wl - i.wl, eye.bl - i.bl) * cockpitFocal(W, H, 1, bottom); };
  for (const n of ["asi", "attitude", "alt", "tc", "dg", "vsi", "tach"]) { assert.ok(px(n, 1440, 900) > 85, n + " on a desktop"); assert.ok(px(n, 390, 844, 34) > 55, n + " on a phone held upright"); }
});

test("the phone's lighter model has the same tail and its own baked shading", async () => {
  const { c172Mesh, PART } = await import("../web/layers/aircraft.js"), { createHash } = await import("node:crypto");
  const { vertices: v } = c172Mesh(), n = v.length / 11, pos = new Float32Array(n * 3);
  let top = -Infinity, aft = -Infinity;
  for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) pos[i * 3 + k] = v[i * 11 + k]; if (v[i * 11 + 10] === PART.rudder) { top = Math.max(top, G.REF_WL - v[i * 11 + 2] / G.IN); aft = Math.max(aft, G.REF_FS - v[i * 11] / G.IN); } }
  assert.ok(Math.abs(top - G.TAIL.finTipWL) < 0.1 && Math.abs(aft - G.TAIL.rudderTe[1]) < 0.1, `rudder to WL ${top}, FS ${aft}`);
  const ao = JSON.parse(readFileSync(new URL("../web/aircraft/aircraft.json", import.meta.url), "utf8")).c172_ao;
  assert.equal(ao.vertices, n); assert.equal(createHash("sha256").update(Buffer.from(pos.buffer)).digest("hex"), ao.positions_sha256, "rerun bake/aircraft.py");
});
