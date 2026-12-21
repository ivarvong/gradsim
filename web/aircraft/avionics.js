// Project only indications shown at this station. The page supplies the same
// sampled readings used to paint each display, including instrument failures.
// Read the panel's indicated quantities including altimeter setting and instrument lag.
// Limit resolution to what a pilot can reasonably read. Keep HUD height separate.
function sixPack({ readings: r }) {
  if (!r) return null;
  const round = (n, step = 1) => Number.isFinite(n) ? Number((Math.round(n / step) * step).toFixed(2)) : null;
  return {
    ...(r.nav ? { nav: { mode: r.nav.mode, frequencyMHz: r.nav.freq || null, obs: r.nav.obs,
      needle: r.nav.valid ? round(r.nav.needle, 0.05) : null,
      glideSlope: r.nav.glideslopeValid ? round(r.nav.glideslope, 0.05) : null } } : {}),
    kias: round(r.airspeed), altitudeFt: round(r.altitude, 10), settingInHg: round(r.setting, 0.01),
    vsiFpm: round(r.vsi, 50), pitchDeg: round(r.pitch, 0.5), bankDeg: round(r.bank, 0.5),
    headingDeg: round(r.heading), compassDeg: round(r.compass), headingRef: r.headingRef,
    turnDegSec: round(r.turnRate, 0.5), ballDeg: round(r.ball, 0.5), rpm: round(r.rpm, 25), flapsDeg: round(r.flaps),
  };
}

function tdi({ jet: r, sas }) {
  if (!r) return null;
  const shown = (v, digits = 0) => Number.isFinite(v) ? Number(v.toFixed(digits)) : null;
  return {
    mach: shown(r.tdi.mach, 2), keas: shown(r.tdi.keas), altitudeFt: Number.isFinite(r.tdi.altitude) ? shown(r.tdi.altitude / 1000, 1) * 1000 : null,
    kias: shown(r.kias), loadG: shown(r.g, 2), gear: r.gear, chute: r.chute, sas,
    fuelKlb: shown(r.fuel.total / 1000, 1), flowKlbHour: shown(r.fuel.flow / 1000, 1),
    cgPct: shown(r.cg, 1), targetCgPct: shown(r.cgTarget, 1), warnings: [...r.warnings],
    afterburner: r.engines.some(e => e.afterburner),
    engines: r.engines.map(e => ({ powerPct: shown(e.power * 100), citC: shown(e.cit),
      cipPsi: shown(e.cip, 1), spikeIn: shown(e.spike, 1), inlet: e.inlet })),
  };
}

const suites = new Map([["six-pack", sixPack], ["sr71-tdi", tdi]]);
export function indicationsFor(id) {
  if (!suites.has(id)) throw new Error("Missing avionics " + id);
  return suites.get(id);
}
