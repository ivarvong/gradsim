// A stop for fuel with nothing but a finger on a phone held upright, 400 x 800: rolling to a stop, the brakes left on, the engine cut, the
// tanks filled, the engine started, off the brakes, round and back down the runway, and away again. No key is pressed and no
// control is moved from a script: every one is a touch on what the screen has. And everything it has is a finger wide.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as page from "./support/page.mjs";
import { layoutPanel } from "../web/panel.js";
import { touchControls } from "../web/fly.js";
import { fingerSteer } from "../web/pilot.js";
import { parseLog, Replay } from "../web/sim-host.js";

const skip = page.supported ? false : "this node cannot replace a module (module.registerHooks)", { $, fly, frames } = page, DEG = Math.PI / 180, KT = 0.514444;
const sim = page.supported ? await page.boot("?mode=flight", { width: 400, height: 800, coarse: true }) : null, get = (n) => sim.core.get(n);
const finger = (id, x, y) => ({ pointerId: id, clientX: x, clientY: y, button: 0, pointerType: "touch" }), row = (id, v) => $(id).querySelectorAll("button").find((b) => b.dataset.v === v);
const kt = () => get("ground_speed") / KT, shown = () => sim.annunciationsShown().map((a) => a.text).join("; ");
/** A thumb on the lever, up or down until the throttle is there. */
function lever(to) {
  const r = sim.layout().lever, x = r.x + r.w / 2; let y = r.y + r.h / 2;
  $("c").fire("pointerdown", finger(9, x, y));
  for (let i = 0; i < 400 && Math.abs(sim.input.throttle - to) > 0.01; i++) { y += sim.input.throttle < to ? -2 : 2; $("c").fire("pointermove", finger(9, x, y)); frames(1); }
  $("c").fire("pointerup", finger(9, x, y));
}
/** A sideways drag until the nose points `to` degrees true. */
function turn(to) {
  $("c").fire("pointerdown", finger(1, 150, 640));
  for (let i = 0; i < 90 * 60; i++) { const d = ((to - get("heading") / DEG) % 360 + 540) % 360 - 180; if (Math.abs(d) < 4) break; $("c").fire("pointermove", finger(1, 150 + 70 * Math.sign(d) * Math.min(1, Math.abs(d) / 20 + 0.3), 640)); frames(1); }
  $("c").fire("pointerup", finger(1, 150, 640));
}

test("a whole stop by touch alone, and the log of it flies again to the same bits", { skip }, async () => {
  $("fly").fire("click"); lever(0.5); fly(6); assert.ok(kt() > 15); lever(0);
  // One finger, held through the stop: a second after it the brakes stay on by themselves, and the finger is free for the next thing.
  $("brake").fire("pointerdown"); fly(12); $("brake").fire("pointerup"); assert.equal(sim.controls().parkingBrake, true); assert.match(shown(), /BRAKES STAY ON/);
  lever(0.6); fly(60); assert.ok(kt() < 0.2, "against some power too"); lever(0);
  $("sysBtn").fire("pointerdown"); assert.ok($("systems").classList.contains("open"));
  $("fillTanks").fire("click"); fly(0.5); assert.match(shown(), /mixture to Cut-off/, "it says what the truck waits for");
  row("sMix", "0").fire("click"); fly(15); assert.ok(get("engine_rpm") < 1);
  const had = get("fuel_left"); $("fillTanks").fire("click"); fly(1); assert.ok(get("fuel_left") > had + 0.1 && Math.abs(get("fuel_left") - 58.5) < 0.1);
  assert.equal($("startRow").hidden, false, "the engine stands: the starter is there"); row("sMix", "1").fire("click"); $("sStart").fire("pointerdown"); fly(4); $("sStart").fire("pointerup"); fly(3); assert.ok(get("engine_running") > 0.5 && get("engine_rpm") > 500);
  $("sysClose").fire("click"); assert.ok(kt() < 0.2, "and it has not moved");
  $("brake").fire("pointerdown"); fly(0.2); $("brake").fire("pointerup"); assert.equal(sim.controls().parkingBrake, false);
  // Round, back, and round again on the runway's own width.
  const heading = get("heading") / DEG; let across = [Infinity, -Infinity];
  const watch = () => { across = [Math.min(across[0], get("runway_across")), Math.max(across[1], get("runway_across"))]; };
  lever(0.15); fly(3); turn(heading + 180); watch(); fly(15); watch(); assert.ok(kt() > 8 && kt() < 25, `${kt()} kt`);
  // (Slowed for the turn, as any taxi is: at 15 knots the tyres need 45 m for it, at 6 not 20.)
  $("brake").fire("pointerdown"); while (kt() > 5) fly(0.1); $("brake").fire("pointerup"); turn(heading + 360); watch(); fly(12); watch();
  assert.ok(across[1] - across[0] < 45, `it took ${(across[1] - across[0]).toFixed(0)} m of the runway's 46`); assert.equal(get("status"), 0);
  assert.ok(Math.abs(((get("heading") / DEG - heading) % 360 + 540) % 360 - 180) < 6, "let go, the auto-rudder has the centreline again");
  lever(1); $("c").fire("pointerdown", finger(1, 150, 640));
  for (let i = 0; i < 60 * 60 && !(get("agl") > 60); i++) { const up = get("indicated_airspeed") / KT > 55 ? Math.max(-20, Math.min(40, 14 + 300 * (0.13 - get("pitch")))) : 0; $("c").fire("pointermove", finger(1, 150 - (get("contacts") ? 0 : 200 * get("roll")), 640 + up)); frames(1); }
  $("c").fire("pointerup", finger(1, 150, 640)); assert.equal(get("status"), 0); assert.ok(get("agl") > 60 && get("contacts") === 0, "and it flies");
  const text = sim.log(), log = parseLog(text); assert.equal(log.sets.length, 2, "the two tanks"); sim.pause(true); assert.equal(new Replay(sim.core, log).finish(), "match");
});

test("a sideways drag steers slowly and leaves the take-off roll to the ailerons", () => {
  assert.equal(fingerSteer(1, 0), 1); assert.equal(fingerSteer(-1, 7), -1); assert.ok(fingerSteer(1, 13) > 0.4 && fingerSteer(1, 13) < 0.6); assert.equal(fingerSteer(1, 18), 0); assert.equal(fingerSteer(1, 40), 0); assert.equal(fingerSteer(0, 0), 0);
});

test("on a phone held upright nothing a finger needs is under 44 points or on top of anything else, with and without a place to go to", { skip }, () => {
  for (const [width, height, inset] of [[400, 800, { top: 0, right: 0, bottom: 0, left: 0 }], [393, 852, { top: 59, right: 0, bottom: 34, left: 0 }], [375, 667, { top: 20, right: 0, bottom: 0, left: 0 }], [430, 932, { top: 59, right: 0, bottom: 34, left: 0 }]]) for (const sill of [null, height * 0.55]) for (const going of [false, true]) {
    const l = layoutPanel({ width, height, inset, systems: true, sill, going }), all = { quick: l.quick, topright: l.topright, lever: l.lever, trim: l.trim, ...(({ brake, flaps }) => ({ brake, flaps }))(touchControls(l, width, height)) };
    if (going) { const x = l.quick.x + l.quick.w + 8, strip = l.items.headingStrip; if (strip) assert.ok(strip.y >= l.quick.y + 44, "the heading strip makes room"); all.going = { x, y: l.quick.y, w: Math.min(168, l.topright.x - 8 - x), h: 44 }; assert.ok(all.going.w >= 104, `${width}: ${all.going.w}`); }
    for (const [name, r] of Object.entries(all)) {
      assert.ok(r.w >= 44 && r.h >= 44, `${name} at ${width}: ${r.w} x ${r.h}`); assert.ok(r.x >= 0 && r.y >= inset.top && r.x + r.w <= width && r.y + r.h <= height - inset.bottom, `${name} is on the screen`);
      for (const [other, q] of Object.entries(all)) if (other !== name) assert.ok(r.x + r.w <= q.x || q.x + q.w <= r.x || r.y + r.h <= q.y || q.y + q.h <= r.y, `${name} over ${other} at ${width} x ${height}`);
    }
  }
  // What the style sheet says of a button anywhere: none smaller, but for the segments of a row, which share its width.
  const css = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(css, /\n  button \{[^}]*min-width: 44px; min-height: 44px/); assert.match(css, /\.line button\.value \{ min-width: 44px; \}/); assert.match(css, /#airportList button \{[^}]*min-height: 56px/);
});
