// Landings and ground cases with the keys, through the real page code under node (test/support/page.mjs).
//   node scripts/feel/landing.mjs           attitude hold on (the default);  HOLD=0 for the sprung yoke
// flare N: from the page's start on final, hands off to 20 ft above the runway, then power off (S held) and the pull
//   key on and off to bring the nose to N degrees, seeing the attitude 0.2 s late. noflare: nothing but the power off.
// aft: full power from rest with the pull key held throughout.
const page = await import(new URL("../../test/support/page.mjs", import.meta.url).href);
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const sim = await page.boot("?mode=flight");
const g = (n) => sim.core.get(n);
const holdOn = process.env.HOLD !== "0";

export function landing(noseDeg, { verbose = false } = {}) {
  sim.start("final"); sim.keyHold(holdOn); if (sim.paused()) page.press("Space");
  let down = false, cut = false, t = 0, touched = null;
  const key = (on) => { if (on !== down) { (on ? page.keyDown : page.keyUp)("ArrowDown"); down = on; } };
  const queue = [], m = { case: noseDeg === null ? "noflare" : `flare ${noseDeg}`, log: [] };
  for (let i = 0; i < 150 * 60; i++) {
    page.frames(1); t += 1 / 60;
    const wheels = (g("agl") - 1.2) / FT, pitch = g("pitch") / DEG, on = g("contacts") > 0;
    if (!cut && wheels < 20) { cut = true; page.keyDown("KeyS"); m.cutKias = +(g("indicated_airspeed") / KT).toFixed(1); }
    if (cut && noseDeg !== null && !on) { queue.push(pitch); const sees = queue.length > 12 ? queue.shift() : queue[0]; if (sees < noseDeg - 1) key(true); else if (sees > noseDeg) key(false); }
    if (on && touched === null) { touched = t; key(false); page.keyDown("KeyB"); }
    if (verbose && cut && i % 15 === 0) m.log.push(`${t.toFixed(1)} wheels ${wheels.toFixed(1)} ft kias ${(g("indicated_airspeed") / KT).toFixed(1)} pitch ${pitch.toFixed(1)} vs ${(g("vertical_speed") / FT * 60).toFixed(0)} yoke ${sim.controls().flown.pitch.toFixed(2)} ${on ? "GND" : ""}`);
    if (g("status") !== 0) { m.ended = sim.message().split("\n")[0]; break; }
    if (touched !== null && (g("ground_speed") < 1 || t > touched + 40)) break;
  }
  key(false); page.keyUp("KeyS"); page.keyUp("KeyB");
  const s = sim.core.snapshot();
  Object.assign(m, { status: s.status, sinkFpm: Math.round(s.touchdown_sink_rate / FT * 60), kt: Math.round(s.touchdown_ground_speed / KT), pitchDeg: +(s.touchdown_pitch / DEG).toFixed(1), wheel: sim.core.schema.c172_wheels?.[s.touchdown_wheel],
    alongFt: Math.round(s.runway_along / FT), acrossFt: Math.round(s.runway_across / FT), seconds: +t.toFixed(0) });
  return m;
}

export function aft() {
  sim.start("runway"); sim.keyHold(holdOn); if (sim.paused()) page.press("Space");
  page.keyDown("KeyW"); page.keyDown("ArrowDown");
  const standing = g("pitch") / DEG;                     // the attitude it stands at: the nose is up 2 degrees past it
  const m = { case: "aft stick from rest", noseUpKias: null, liftKias: null, pitchMax: 0, strikes: null };
  let was = true;
  for (let i = 0; i < 60 * 60; i++) {
    page.frames(1);
    const kias = g("indicated_airspeed") / KT, pitch = g("pitch") / DEG, on = g("contacts") > 0;
    m.pitchMax = Math.max(m.pitchMax, +pitch.toFixed(1));
    if (m.noseUpKias === null && pitch > standing + 2) m.noseUpKias = +kias.toFixed(1);
    if (was && !on) m.liftKias = +kias.toFixed(1);
    was = on;
    if (g("status") !== 0) { m.ended = `${sim.message().split("\n")[0]} at ${kias.toFixed(0)} KIAS`; break; }
    if (g("agl") > 60) break;
  }
  page.keyUp("KeyW"); page.keyUp("ArrowDown");
  m.status = g("status"); m.strikes = g("strikes");
  return m;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`attitude hold ${holdOn ? "on" : "off"}, core ${sim.core.build}`);
  for (const nose of [null, 3, 5, 7]) { const m = landing(nose, { verbose: !!process.env.VERBOSE }); const log = m.log; delete m.log; console.log(JSON.stringify(m)); if (process.env.VERBOSE) console.log(log.join("\n")); }
  console.log(JSON.stringify(aft()));
}
