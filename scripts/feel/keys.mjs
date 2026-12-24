// What the arrow keys do to the aircraft, tick by tick, through the real page code under node (test/support/page.mjs):
// the audit's latency table (lab notebook gradsim-audit-2026-12-12, section 2.5) without a browser's frame in it.
//   node scripts/feel/keys.mjs            the page's default (attitude hold on)
//   HOLD=0 node scripts/feel/keys.mjs     the sprung yoke (attitude hold off)
// One frame is one tick here (1/120 s), and a key event is heard on the next tick, so times are the law's and the
// aircraft's; a browser adds a frame of sampling and its own display latency.
const page = await import(new URL("../../test/support/page.mjs", import.meta.url).href);
const KT = 0.514444, DEG = Math.PI / 180, MS = 1000 / 120;
const sim = await page.boot("?mode=flight");
const g = (n) => sim.core.get(n);
const holdOn = process.env.HOLD !== "0";
const fresh = (where = "final") => {
  if (where === "final") sim.start("final"); else sim.view({ lat: 41.067, lon: -73.708, heading: 160, agl: 450, speed: 55 });
  sim.keyHold(holdOn); if (sim.paused()) page.press("Space");
  for (const c of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) page.keyUp(c);
};
const tick = (n = 1) => page.frames(n, MS);
const AXIS = { ArrowRight: ["roll", 1], ArrowLeft: ["roll", -1], ArrowDown: ["pitch", 1], ArrowUp: ["pitch", -1] };

/** A key held for `holdMs` after `settle` s of flight, then `after` s hands off. Attitude is relative to its trend before the key. */
export function trial(code, holdMs, { settle = 2.5, after = 2.5, where = "final" } = {}) {
  fresh(where); tick(Math.round(settle * 120));
  const [axis, sign] = AXIS[code];
  const a1 = g(axis); tick(24); const a0 = g(axis), trend = (a0 - a1) / 24, kias = g("indicated_airspeed") / KT;
  const dev = (k) => sign * (g(axis) - a0 - trend * k) / DEG;
  const out = { code, axis, holdMs, kias: +kias.toFixed(0), ms005: null, ms02: null, ms1: null, ms5: null };
  page.keyDown(code);
  const n = Math.round(holdMs / MS);
  let k = 0;
  const watch = () => { const d = dev(k), ms = +(k * MS).toFixed(0); for (const [name, lim] of [["ms005", 0.05], ["ms02", 0.2], ["ms1", 1], ["ms5", 5]]) if (out[name] === null && d > lim) out[name] = ms; };
  for (; k < n;) { tick(); k++; watch(); }
  out.stickAtUp = +sim.controls().flown[axis].toFixed(3);
  out.atUp = +dev(k).toFixed(2); out.rateAtUp = +(sign * g(axis + "_rate") / DEG).toFixed(1);
  page.keyUp(code);
  let peak = -1e9, last = 0;
  for (let j = 0; j < after * 120; j++) { tick(); k++; watch(); const d = dev(k); peak = Math.max(peak, d); last = d; if (j === 119) out.at1s = +d.toFixed(2); }
  out.runOn = +(peak - out.atUp).toFixed(2); out.end = +last.toFixed(2);
  return out;
}

/** Right held `ms`, then left at once: how long until the roll rate changes sign, and until the bank is 1 degree back from its peak. */
export function reversal(ms = 500) {
  fresh(); tick(300);
  page.keyDown("ArrowRight"); tick(Math.round(ms / MS)); page.keyUp("ArrowRight"); page.keyDown("ArrowLeft");
  const out = { rateAtReversal: +(g("roll_rate") / DEG).toFixed(1), bankAtReversal: +(g("roll") / DEG).toFixed(2), msRateSign: null, ms1Back: null };
  let peak = g("roll");
  for (let k = 1; k <= 120; k++) {
    tick(); peak = Math.max(peak, g("roll"));
    if (out.msRateSign === null && g("roll_rate") < 0) out.msRateSign = +(k * MS).toFixed(0);
    if (out.ms1Back === null && (peak - g("roll")) / DEG > 1) out.ms1Back = +(k * MS).toFixed(0);
  }
  page.keyUp("ArrowLeft");
  out.overshoot = +((peak) / DEG - out.bankAtReversal).toFixed(2);
  return out;
}

/** The audit's spiral: at 1,500 ft above the field, one right-arrow hold of 1.1 s, then hands off for `seconds`. */
export function handsOff(seconds = 30, holdMs = 1100) {
  fresh("air"); tick(240);
  page.keyDown("ArrowRight"); tick(Math.round(holdMs / MS)); page.keyUp("ArrowRight");
  const out = { bankAtUp: +(g("roll") / DEG).toFixed(1), samples: [] };
  for (let s = 1; s <= seconds; s++) { tick(120); if (s % 5 === 0) out.samples.push([s, +(g("roll") / DEG).toFixed(1), +(g("pitch") / DEG).toFixed(1), Math.round(g("indicated_airspeed") / KT), Math.round(g("agl") / 0.3048)]); if (g("status") !== 0) { out.ended = sim.message(); break; } }
  out.bank = +(g("roll") / DEG).toFixed(1); out.pitch = +(g("pitch") / DEG).toFixed(1); out.maxBank = Math.max(...out.samples.map((r) => Math.abs(r[1])));
  return out;
}

/** The nose held up with the down arrow from 70 KIAS at `throttle` until `seconds` after the warning, then the key let go. */
export function stall(throttle = 0, seconds = 8) {
  sim.view({ lat: 41.067, lon: -73.708, heading: 160, agl: 1000, speed: 36 }); sim.keyHold(holdOn); if (sim.paused()) page.press("Space");
  sim.input.throttle = 0.5; tick(240); sim.input.throttle = throttle; tick(120);
  page.keyDown("ArrowDown");
  const out = { throttle, warned: null, most: { alpha: 0, pitch: 0, stick: 0, bank: 0 }, least: 999, breaks: null };
  let k = 0, warned = null;
  for (; k < 60 * 120 && (warned === null || k - warned < seconds * 120); k++) {
    tick(); if (warned === null && g("stall_warning") > 0.5) { warned = k; out.warned = +(g("indicated_airspeed") / KT).toFixed(0); }
    const m = out.most; m.alpha = Math.max(m.alpha, g("alpha") / DEG); m.pitch = Math.max(m.pitch, g("pitch") / DEG); m.stick = Math.max(m.stick, sim.controls().flown.pitch); m.bank = Math.max(m.bank, Math.abs(g("roll")) / DEG);
    out.least = Math.min(out.least, g("indicated_airspeed") / KT);
  }
  const height = g("altitude_msl"); page.keyUp("ArrowDown");
  for (let j = 1; j <= 8 * 120; j++) { tick(); if (out.breaks === null && g("alpha") / DEG < 12) out.breaks = +(j * MS / 1000).toFixed(2); }
  out.after = { alpha: +(g("alpha") / DEG).toFixed(1), kias: +(g("indicated_airspeed") / KT).toFixed(0), bank: +(g("roll") / DEG).toFixed(1), lostFt: +((height - g("altitude_msl")) / 0.3048).toFixed(0), warning: g("stall_warning") > 0.5 };
  for (const n in out.most) out.most[n] = +out.most[n].toFixed(2);
  out.least = +out.least.toFixed(0);
  return out;
}

/** The right arrow held until `bank` degrees, then let go for `seconds`: the bank that stays. */
export function steepTurn(bank = 50, seconds = 10) {
  fresh("air"); sim.input.throttle = 0.75; tick(360);
  page.keyDown("ArrowRight"); let k = 0; while (g("roll") / DEG < bank && k++ < 1200) tick(); page.keyUp("ArrowRight");
  tick(120); let [lo, hi] = [999, -999];
  for (let j = 0; j < seconds * 120; j++) { tick(); const b = g("roll") / DEG; lo = Math.min(lo, b); hi = Math.max(hi, b); }
  return { bank, lo: +lo.toFixed(1), hi: +hi.toFixed(1) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`attitude hold ${holdOn ? "on" : "off"}, core ${sim.core.build}`);
  for (const code of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) console.log(JSON.stringify(trial(code, 700)));
  for (const code of ["ArrowRight", "ArrowDown"]) for (const ms of [70, 150, 300]) console.log("tap", JSON.stringify(trial(code, ms)));
  console.log("reversal", JSON.stringify(reversal()));
  console.log("hands off", JSON.stringify(handsOff()));
  for (const throttle of [0, 1]) console.log("stall", JSON.stringify(stall(throttle)));
  console.log("steep turn", JSON.stringify(steepTurn()));
}
