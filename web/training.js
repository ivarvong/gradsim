// Optional, read-only flight layers. Geometry uses the same displaced
// threshold, visual path and ellipsoid datum as the final-approach spawn.
import { APPROACHES } from "./nav.js";

const FT = 0.3048, KT = 1852 / 3600, DEG = Math.PI / 180;
const round = (value, digits = 0) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

export const trainingLayers = [
  { id: "approach", label: "Training · Approach geometry", source: "Runway-relative simulator geometry" },
  { id: "ils", label: "Training · ILS monitor", source: "Independent simulated receiver for the target runway" },
];

export function approachGeometry(s, [along, right], runway) {
  const { bearing, angle, crossing, elevation, name } = runway;
  if (![along, right, bearing, angle, crossing, elevation, s.altitude, s.ground_track, s.ground_speed, s.vertical_speed].every(Number.isFinite)
      || angle <= 0 || angle >= 90 || crossing < 0) return null;
  const slope = Math.tan(angle * DEG);
  // Virtual aiming point where the extended slope meets threshold level.
  // This is a fixed reference, not a touchdown prediction.
  const aim = crossing / slope, remaining = aim - along;
  const height = s.altitude - elevation;
  const track = s.ground_track - bearing * DEG;
  const closing = s.ground_speed * Math.cos(track), drift = s.ground_speed * Math.sin(track);
  const phase = s.contacts ? "ground" : remaining <= 0 ? "past" : closing <= 0 ? "outbound" : "inbound";
  const inbound = phase === "inbound";
  return {
    runway: name, phase, referenceDeg: round(angle, 2), aimPastThresholdFt: round(aim / FT),
    toAimFt: round(remaining / FT), lateralFt: round(right / FT), driftKt: round(drift / KT, 1),
    closingKt: round(closing / KT, 1),
    angleToAimDeg: inbound ? round(Math.atan2(height, Math.hypot(remaining, right)) / DEG, 2) : null,
    pathErrorFt: inbound ? round((height - remaining * slope) / FT) : null,
    pathErrorRateFpm: inbound ? round((s.vertical_speed + closing * slope) * 60 / FT) : null,
    pathRateFpm: inbound ? round(-closing * slope * 60 / FT) : null,
  };
}

// A second receiver. No knob or CDI on the aircraft is retuned. Reciprocal
// approaches can share a frequency, so require the resolved ident to match.
export function ilsMonitor(core, name) {
  const index = APPROACHES.findIndex(a => a.runway === name);
  const station = APPROACHES[index];
  const r = station && core.nav?.(1, station.freq, 0);
  const received = r?.index === index && r.valid;
  return {
    runway: name, ident: station?.ident ?? null, frequencyMHz: station?.freq ?? null,
    localizer: received ? round(r.needle, 2) : null,
    glideslope: received && r.glideslopeValid ? round(r.glideslope, 2) : null,
  };
}

const show = (id, value) => {
  const node = document.getElementById(id);
  if (node.textContent !== value) node.textContent = value;
};
const side = (value, unit, minus, plus) =>
  value === null ? "—" : [Math.abs(value), unit, value < 0 ? minus : value > 0 ? plus : ""].join(" ").trim();
const signal = (value, minus, plus) => value === null ? "FLAG" : side(Math.round(value * 100), "%", minus, plus);

export function displayTraining(data) {
  const a = data?.approach, r = data?.ils;
  document.getElementById("approachCard").hidden = !a;
  document.getElementById("ilsCard").hidden = !r;
  if (a) {
    show("pathTitle", a.runway + "  ·  " + a.referenceDeg.toFixed(2) + "°");
    show("aim", a.angleToAimDeg === null ? a.phase.toUpperCase() : a.angleToAimDeg.toFixed(2) + "°");
    show("rangeAim", a.toAimFt < 0 ? Math.abs(a.toAimFt) + " ft past" : a.toAimFt + " ft");
    show("aimOffset", "Aim +" + a.aimPastThresholdFt + " ft");
    show("lateral", side(a.lateralFt, "ft", "L", "R"));
    show("drift", side(a.driftKt, "kt", "L", "R"));
    show("pathError", side(a.pathErrorFt, "ft", "low", "high"));
    show("pathTrend", side(a.pathErrorRateFpm, "fpm", "↓", "↑"));
    show("closing", a.closingKt + " kt");
    show("pathRate", a.pathRateFpm === null ? "—" : a.pathRateFpm + " fpm");
  }
  if (r) {
    show("ilsTitle", r.ident ? r.ident + "  ·  " + r.frequencyMHz.toFixed(2) : r.runway + "  ·  NO ILS");
    show("locSignal", signal(r.localizer, "L", "R"));
    show("gsSignal", signal(r.glideslope, "↑", "↓"));
  }
}
