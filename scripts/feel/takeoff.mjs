// A keyboard take-off the way a visitor flies it, through the real page code under node (test/support/page.mjs), on
// the current core or an archived one:
//   CORE=d427253a VERBOSE=1 [EVERY=frames between log lines, 30] node scripts/feel/takeoff.mjs [technique ...]
// Techniques: tap09 (the audit's: pull 0.9 s at 55 KIAS and let go), hold (the pull key held from 55 KIAS to 50 ft),
// pitch8 / pitch10 (pull at 55, then the key on and off to hold that many degrees, seeing the attitude 0.2 s late),
// handsoff (no pitch key at all).
const page = await import(new URL("../../test/support/page.mjs", import.meta.url).href);
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const want = process.env.CORE;

async function start() {
  const booting = page.boot("?mode=flight");       // installs the stub browser (and its fetch) before its first await
  if (want) { const real = globalThis.fetch; globalThis.fetch = async (url) => real(String(url) === "sim.wasm" ? `cores/${want}.wasm` : url); }
  return booting;
}
const sim = await start();
const g = (n) => sim.core.get(n);

export function takeoff(technique, { verbose = false, trim = null, every = 30 } = {}) {
  sim.start("runway"); if (sim.paused()) page.press("Space");
  if (trim !== null) sim.input.trim = trim;
  const n0 = g("north"), e0 = g("east"), z0 = g("altitude_msl");
  const m = { technique, core: sim.core.build, standing: +(g("pitch") / DEG).toFixed(1), noseUpKias: null, liftKias: null, rollFt: null, liftS: null, pitchMaxGround: 0, pitchMax: 0, at50ftKias: null, at50ftS: null, at50ftDist: null, touchedAgain: 0, stall: false, status: 0, log: [] };
  page.keyDown("KeyW");
  let pulled = false, t = 0, down = false, pullT = 0, wasOn = true, first = null;
  const queue = [];
  const key = (on) => { if (on !== down) { (on ? page.keyDown : page.keyUp)("ArrowDown"); down = on; } };
  for (let i = 0; i < 90 * 60; i++) {
    page.frames(1); t += 1 / 60;
    const kias = g("indicated_airspeed") / KT, pitch = g("pitch") / DEG, on = g("contacts") > 0, h = (g("altitude_msl") - z0) / FT;
    const dist = Math.hypot(g("north") - n0, g("east") - e0) / FT;
    if (!pulled && kias >= 55) { pulled = true; pullT = t; }
    if (pulled) {
      if (technique === "tap09") key(t - pullT < 0.9);
      else if (technique === "hold") key(h < 50);
      else if (technique.startsWith("pitch")) {
        const target = Number(technique.slice(5));
        queue.push(pitch); const sees = queue.length > 12 ? queue.shift() : queue[0];
        if (sees < target - 1) key(true); else if (sees > target) key(false);
      }
    }
    if (on) m.pitchMaxGround = Math.max(m.pitchMaxGround, pitch);
    m.pitchMax = Math.max(m.pitchMax, pitch);
    if (m.noseUpKias === null && pitch > m.standing + 2 && on) m.noseUpKias = +kias.toFixed(1);
    // Lift-off: the last time the wheels leave the ground; a touch after the first lift-off is counted.
    if (wasOn && !on) { m.liftKias = +kias.toFixed(1); m.rollFt = Math.round(dist); m.liftS = +t.toFixed(1); first ??= { kias: m.liftKias, rollFt: m.rollFt }; }
    if (!wasOn && on) m.touchedAgain++;
    wasOn = on;
    if (sim.controls().stall) m.stall = true;
    if (h > 50 && m.at50ftKias === null) { m.at50ftKias = +kias.toFixed(1); m.at50ftS = +t.toFixed(1); m.at50ftDist = Math.round(dist); }
    if (verbose && i % every === 0) m.log.push(`${t.toFixed(1).padStart(5)} kias ${kias.toFixed(1).padStart(5)} pitch ${pitch.toFixed(1).padStart(5)} h ${h.toFixed(0).padStart(4)} ${on ? "GND" : "air"} yoke ${sim.controls().flown.pitch.toFixed(2)} dist ${dist.toFixed(0)} bank ${(g("roll") / DEG).toFixed(1)}`);
    m.status = g("status");
    if (m.status !== 0) { m.ended = `${sim.message().split("\n")[0]} at ${t.toFixed(1)} s, ${kias.toFixed(0)} KIAS`; break; }
    if (h > 300 || (m.at50ftS !== null && t > m.at50ftS + 8)) break;
  }
  key(false); page.keyUp("KeyW");
  m.firstLift = first;
  m.pitchMaxGround = +m.pitchMaxGround.toFixed(1); m.pitchMax = +m.pitchMax.toFixed(1);
  return m;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const list = process.argv.slice(2).length ? process.argv.slice(2) : ["tap09", "hold", "pitch8", "pitch10", "handsoff"];
  for (const tech of list) {
    const m = takeoff(tech, { verbose: !!process.env.VERBOSE, trim: process.env.TRIM ? Number(process.env.TRIM) : null, every: Number(process.env.EVERY ?? 30) });
    const log = m.log; delete m.log;
    console.log(JSON.stringify(m));
    if (process.env.VERBOSE) console.log(log.join("\n"));
  }
}
