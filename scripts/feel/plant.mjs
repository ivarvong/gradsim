// The aircraft's own response to a step of the stick, through the page (a controller's axis is a direct position):
// what the key law has to work with. node scripts/feel/plant.mjs
const page = await import(new URL("../../test/support/page.mjs", import.meta.url).href);
const KT = 0.514444, DEG = Math.PI / 180;
const sim = await page.boot("?mode=flight");
const g = (n) => sim.core.get(n);
// A thumbstick's binding has a dead zone and a curve: find the raw axis that gives the stick wanted.
function axisFor(want, which) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    page.pads[0] = page.standardPad({ axes: which === "roll" ? [mid, 0, 0, 0] : [0, mid, 0, 0] });
    page.frames(2, 1000 / 120);
    if (Math.abs(sim.controls().flown[which]) < want) lo = mid; else hi = mid;
  }
  return hi;
}
page.pads.push(page.standardPad());
page.windowEvent("gamepadconnected", { gamepad: page.pads[0] });
for (const [name, setup] of [["final 65 kt flaps 20", () => sim.start("final")], ["clean 95 kt", () => sim.view({ lat: 41.067, lon: -73.708, heading: 160, agl: 600, speed: 95 * KT })]]) {
  for (const [which, amount] of [["roll", 0.3], ["pitch", 0.15]]) {
    setup(); if (sim.paused()) page.press("Space");
    sim.assist(true);
    page.pads[0] = page.standardPad(); page.frames(120, 1000 / 120);
    const raw = axisFor(amount, which);
    page.pads[0] = page.standardPad(); page.frames(240, 1000 / 120);
    const a0 = g(which), r0 = g(which + "_rate"), kias = g("indicated_airspeed") / KT;
    page.pads[0] = page.standardPad({ axes: which === "roll" ? [raw, 0, 0, 0] : [0, raw, 0, 0] });
    const rows = [];
    for (let k = 1; k <= 180; k++) { page.frames(1, 1000 / 120); rows.push([k / 120, (g(which) - a0) / DEG, (g(which + "_rate") - r0) / DEG, sim.controls().flown[which]]); }
    page.pads[0] = page.standardPad();
    const at = (t) => rows[Math.round(t * 120) - 1];
    const peak = rows.reduce((m, r) => (Math.abs(r[2]) > Math.abs(m[2]) ? r : m));
    console.log(`${name}, ${kias.toFixed(0)} KIAS, ${which} step ${at(0.5)[3].toFixed(3)}: rate deg/s at 0.05 ${at(0.05)[2].toFixed(1)}, 0.1 ${at(0.1)[2].toFixed(1)}, 0.2 ${at(0.2)[2].toFixed(1)}, 0.4 ${at(0.4)[2].toFixed(1)}, 0.8 ${at(0.8)[2].toFixed(1)}, 1.5 ${at(1.5)[2].toFixed(1)}; peak ${peak[2].toFixed(1)} at ${peak[0].toFixed(2)} s; attitude deg at 0.1 ${at(0.1)[1].toFixed(2)}, 0.2 ${at(0.2)[1].toFixed(2)}, 0.5 ${at(0.5)[1].toFixed(2)}, 1.0 ${at(1)[1].toFixed(2)}`);
  }
}
