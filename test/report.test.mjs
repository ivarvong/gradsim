// The device report's and the HUD status readout's pure parts (web/gfx/report.js, web/hud-status.js), and the
// layouts' engine block (web/panel.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { uaClass, reportLines, precisionBits } from "../web/gfx/report.js";
import { annunciator, engineRows, systemAlerts, statusText, drawAnnunciationLine, ANNUNCIATE_MS } from "../web/hud-status.js";
import { layoutPanel, overlaps } from "../web/panel.js";

test("device report: the user agent says device, OS and browser, and whether it is an app's web view", () => {
  const web = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  assert.equal(uaClass(web), "iPhone iOS 18.1 app web view");
  assert.equal(uaClass(safari), "iPhone iOS 18.1 Safari");
  assert.match(uaClass("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"), /^Mac Chrome 142/);
  assert.match(uaClass("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36"), /^Android 15 phone Chrome 140/);
});

test("device report: every line fits a phone held upright, and the facts that explain a picture are there", () => {
  const F = {
    when: "2026-11-29T09:00Z", ua: "iPhone iOS 18.1 app web view", device: "phone", gpu: "Apple GPU", dpr: 3, css: [440, 835], canvas: [1320, 2505],
    scene: { size: [880, 1670], format: "RGBA16F", density: 2, asked: 4, obtained: 4, upscale: "catmull-rom" }, maxSamples: 4, maxTexture: 16384, hdr: true,
    ext: { cbf: true, cbh: true, ftl: false, aniso: 16, timer: false },
    precision: { fsHigh: { rangeMin: 127, rangeMax: 127, precision: 23 }, fsMed: { rangeMin: 15, rangeMax: 15, precision: 10 }, fsLow: { rangeMin: 15, rangeMax: 15, precision: 10 }, vsMed: { rangeMin: 127, rangeMax: 127, precision: 23 } },
    tier: "medium", governor: { index: 2, steps: 5, label: "+ fewer shadows, trees, houses", decisions: 2, lastMedian: 24.3 },
    clouds: { mode: "volume", target: [220, 418], history: [440, 836], steps: 24, lightSteps: 3 }, shadows: { cascades: 2, size: 1536 }, bloom: 4,
    imagery: { resident: 70, layers: 72, wanted: 90, finestResident: 8 }, frame: { median: 16.7, p95: 18.2, p99: 33.1, n: 240 },
    memory: { textures: 1e8, renderbuffers: 7e7, buffers: 3e7, total: 2e8 }, draws: { drawCalls: 120, vertices: 900000 },
  };
  const L = reportLines(F);
  for (const l of L) assert.ok(l.length <= 50, l);
  const all = L.join("\n");
  for (const want of ["app web view", "dpr 3", "1320x2505", "880x1670 RGBA16F", "asked 4 got 4", "catmull-rom", "fLinear no", "med 10b", "rung 3/5", "24.3", "220x418", "finest L8", "16.7", "p99 33.1"]) assert.ok(all.includes(want), want);
  assert.equal(precisionBits(null), "?");
  assert.ok(reportLines({}).length > 10, "missing facts do not throw");
});

test("status: warnings are annunciations with a time, they clear, and come back when the condition does", () => {
  const a = annunciator(1000), w = [{ key: "strike:tail", text: "TAIL STRIKE", level: "warning" }];
  assert.equal(a.update(0, w)[0].age, 0);
  assert.equal(a.update(999, w).length, 1);
  assert.equal(a.update(1000, w).length, 0, "it clears while the condition lasts");
  assert.equal(a.update(1500, []).length, 0);
  assert.equal(a.update(1600, w)[0].age, 0, "announced again when it returns");
  assert.ok(ANNUNCIATE_MS >= 4000 && ANNUNCIATE_MS <= 10000);
  const y = { rpm: 2314, manifold: 27.66, fuelGal: [20.9, 20.86], egtF: 1172, oilF: 135.2, oilPsi: 73.4, volts: 28.04, amps: 2.2, running: true, lowVoltage: true, limits: [], strikes: ["tail"], failed: [], flapSplit: 0 };
  assert.deepEqual(engineRows(y).map(([k]) => k), ["MP", "FUEL", "EGT", "OIL", "BUS"], "no RPM: the tachometer shows it");
  assert.deepEqual(engineRows(y)[1], ["FUEL", "20.9 20.9"]);
  assert.deepEqual(systemAlerts(y, false).map((x) => x.text), ["LOW VOLTS", "TAIL STRIKE"]);
  const st = statusText({ agl: 1222.4, onGround: false, time: "14:05Z", paused: false, ap: { on: true, headingDeg: 154.2, pitchDeg: 6 } });
  assert.equal(st.text, "1222 ft AGL  14:05Z"); assert.deepEqual(st.flags, ["AP HDG 154 P+6"]);
});


test("the touchdown line fits a phone: whole where there is room, its short form at 390 px, never cut off", () => {
  const y = { touchdown: { sinkFpm: 216.3, acrossFt: -3.9, alongFt: 1590.2, first: "right" } };
  const [td] = systemAlerts(y, true);
  assert.equal(td.text, "TOUCHDOWN 216 fpm, 4 ft L, 1590 ft in, right first");
  assert.equal(td.short, "216 fpm, 4 ft L, 1590 ft in, right first");
  // A canvas that measures as the phone's did: 700 13 px text about 7.2 px a character, in proportion to the size.
  const drawn = (maxW, item) => {
    const said = [], ctx = { font: "", save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arcTo() {}, quadraticCurveTo() {}, arc() {}, closePath() {}, fill() {}, stroke() {}, roundRect() {},
      measureText(t) { return { width: String(t).length * 7.2 * Number(/(\d+)px/.exec(this.font)[1]) / 13 }; }, fillText(t) { said.push([t, this.font]); } };
    const [r] = drawAnnunciationLine(ctx, { x: 195, y: 60 }, [{ ...item, age: 1000 }], maxW);
    return { text: said[0][0], px: Number(/(\d+)px/.exec(said[0][1])[1]), w: r.w };
  };
  assert.deepEqual(drawn(400, td).text, td.text, "with room, the whole line");
  // At 390 px wide the slot is 340 (fly.js annunciationSlot): the line was drawn as "... 9004 ft in, right f...".
  const phone = drawn(340, td);
  assert.equal(phone.text, td.short); assert.ok(phone.w <= 340 && phone.px === 13, JSON.stringify(phone));
  // The longest it gets (four-figure sink, three-figure offset, five figures in): a size smaller before anything is cut.
  const [long] = systemAlerts({ touchdown: { sinkFpm: 1432, acrossFt: -151, alongFt: 10377, first: "right" } }, true);
  const tight = drawn(340, long);
  assert.equal(tight.text, long.short, "not cut"); assert.ok(tight.w <= 340 && tight.px >= 11, JSON.stringify(tight));
  // A line with no short form is cut with an ellipsis, as before.
  assert.match(drawn(120, { key: "x", text: "PROPELLER STRIKE AND MORE", level: "warning" }).text, /…$/);
});
