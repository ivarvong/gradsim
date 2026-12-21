// Optional, read-only flight layers. Geometry uses the same displaced
// threshold, visual path and ellipsoid datum as the final-approach spawn.
import { APPROACHES } from "./nav.js";

const FT = 0.3048, KT = 1852 / 3600, DEG = Math.PI / 180;
const round = (value, digits = 0) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

export const trainingLayers = [
  { id: "energy", label: "Training · Energy height", source: "Air-relative energy at the 1,000 ft target" },
  { id: "pattern", label: "Training · Circuit and landings", source: "Runway-relative ground track and touchdown records" },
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
  const received = r?.index === index && r.valid && r.flag !== 0;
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
  const e = data?.energy, p = data?.pattern;
  document.getElementById("energyCard").hidden = !e;
  document.getElementById("patternCard").hidden = !p;
  if (e) {
    show("energyTotal", Math.round(e.totalFt) + " ft");
    show("energyRate", e.rateFpm === null ? "—" : side(Math.round(e.rateFpm), "fpm", "↓", "↑"));
    show("energyParts", Math.round(e.heightFt) + " + " + Math.round(e.speedFt) + " ft");
  }
  if (p) drawPattern(p);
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

function drawPattern(p) {
  show("circuitTitle", p.runway + "  ·  " + p.phase.toUpperCase());
  show("circuitHeight", Math.round(p.heightFt) + " ft");
  show("circuitOffset", side(Math.round(p.rightFt), "ft", "L", "R"));
  show("circuitCount", String(p.landings));
  const td = p.history[0];
  show("lastLanding", td ? (td.onRunway ? side(Math.round(td.targetErrorFt), "ft", "short", "long") : "Off runway")
    + " · " + side(Math.round(td.acrossFt), "ft", "L", "R") : "Target +" + p.targetFt + " ft");
  const poor = td && (!td.onRunway || td.first === "nose" || td.sinkFpm >= 510);
  const accurate = td && td.targetErrorFt >= 0 && td.targetErrorFt <= 200 && Math.abs(td.acrossFt) <= 15
    && Math.abs(td.crabDeg) < 5 && Math.abs(td.driftKt) < 3 && td.sinkFpm < 350;
  document.getElementById("lastLanding").dataset.level = poor ? "poor" : accurate ? "good" : "fair";
  show("lastContact", td ? Math.round(td.sinkFpm) + " fpm · " + td.first + " first" : "Runway up");
  show("lastAlignment", td ? "Crab " + side(Math.round(td.crabDeg), "°", "L", "R")
    + " · Drift " + side(round(td.driftKt, 1), "kt", "L", "R") : "");
  const c = document.getElementById("circuitMap").getContext("2d");
  const len = p.lengthFt * FT, target = p.targetFt * FT;
  const span = Math.max(len / 2 + 1000, Math.abs(p.alongFt * FT - len / 2), Math.abs(p.rightFt * FT));
  const scale = 118 / span, x = right => 184 + right * scale, y = along => 140 - (along - len / 2) * scale;
  c.fillStyle = "#0a1720"; c.fillRect(0, 0, 368, 280);
  c.strokeStyle = "#24414f"; c.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    c.beginPath(); c.arc(184, y(target), (i + 1) * 0.5 * 1852 * scale, 0, 2 * Math.PI); c.stroke();
  }
  c.fillStyle = "#758695"; c.fillRect(178, y(len), 12, len * scale);
  c.setLineDash([6, 6]); c.strokeStyle = "#d4e1e7"; c.beginPath(); c.moveTo(184, y(len)); c.lineTo(184, 280); c.stroke(); c.setLineDash([]);
  c.strokeStyle = "#5cdaff"; c.lineWidth = 3; c.beginPath();
  for (const [right, along] of p.trail) c.lineTo(x(right), y(along));
  c.lineTo(x(p.rightFt * FT), y(p.alongFt * FT)); c.stroke();
  c.fillStyle = "#ffca78"; c.fillRect(162, y(target) - 2, 44, 4);
  c.font = "500 18px system-ui"; c.fillStyle = "#a9bcc9"; c.fillText("0.5 NM rings", 10, 268);
  c.save(); c.translate(x(p.rightFt * FT), y(p.alongFt * FT)); c.rotate(p.trackDeg * DEG);
  c.fillStyle = "#fff"; c.beginPath(); c.moveTo(0, -14); c.lineTo(10, 10); c.lineTo(0, 6); c.lineTo(-10, 10); c.closePath(); c.fill(); c.restore();
}
