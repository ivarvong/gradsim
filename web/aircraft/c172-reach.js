// Close looks keep the pilot's actual neck pivot and the live 3-D instruments.
// Positions are body metres. Only the selected group receives pointer input.
import { NECK } from "../camera.js";
import { SEAT, CORE_EYE, IN, PANEL, at } from "./c172-geometry.js";
import { onPanel, KNOBS } from "./c172-cabin.js";
import { RADIO_BL, RADIOS, radioFurniture } from "./c172-radios.js";
import { FLAP, PUSH_PULL, TRIM_WHEEL, knobMount } from "../lab/hero/aircraft/c172/cockpit/panel-layout.js";

const looks = {
  panel: { centre: onPanel(-7.7, 15.1), span: 0.49, height: 0.31 },
  power: { centre: onPanel(1.9, 5.6, 1.6), span: 0.45, height: 0.34 },
  radios: { centre: onPanel(1.1, 14.2), span: 0.38, height: 0.32 },
};

/** Where each close look is aimed, for finding the one a tap on the panel means (projectGrips). */
export const lookTargets = Object.entries(looks).map(([id, { centre, span }]) => ({ id, point: centre, radius: span / 2 }));

export function closeLook(name, view, width, height) {
  const { centre, span, height: vertical } = looks[name];
  const lean = view.lean ?? 0;
  // Duck and lean inboard to see the flap gate between the two control wheels.
  const seat = [...(view.seat ?? SEAT)];
  if (name === "power") { seat[1] += 0.14; seat[2] += 0.105; }
  const x = centre[0] - CORE_EYE[0] - seat[0] + NECK - lean, y = centre[1] - CORE_EYE[1] - seat[1];
  const z = centre[2] - CORE_EYE[2] - seat[2] + (view.seatHeight ?? 0) - lean * 0.2;
  const distance = Math.hypot(x, y, z) - NECK;
  return {
    seat, yaw: Math.atan2(y, x), pitch: -Math.atan2(z, Math.hypot(x, y)),
    focal: Math.min(width / span, height / vertical) * distance,
  };
}

const dial = (id, name) => ({ id, point: onPanel(...knobMount(name), 0.38 + 0.003 / IN), radius: 0.006 });
const obs = dial("obs", "cdi");
const [nav, wl, h] = RADIOS.find(([id]) => id === "navcom1");
const [x, y, radius] = radioFurniture(nav, h).knobs[1];
const fixed = {
  panel: [dial("altimeter", "alt"), dial("cageDg", "dg"), obs],
  radios: [obs, { id: "navStation", point: onPanel(RADIO_BL + x, wl + y * Math.cos(PANEL.lean), 0.0205 / IN), radius: radius * IN }],
};

export function gripPositions(name, controls) {
  if (fixed[name]) return fixed[name];
  const grips = Object.entries(PUSH_PULL).map(([id, { travel, inverted, grip, radius }]) => {
    const pull = inverted ? 1 - controls[id] : controls[id];
    return { id, point: onPanel(...KNOBS[id], 0.9 + travel * pull + grip / IN), radius };
  });
  const leverWL = FLAP.upWL + controls.flaps * (FLAP.fullWL - FLAP.upWL);
  grips.push({ id: "flaps", point: onPanel(FLAP.leverBL, leverWL, 0.035 / IN), radius: 0.011 });
  const [fs, bl, wl] = TRIM_WHEEL.hub;
  grips.push({ id: "trim", point: at(fs + TRIM_WHEEL.radius * 0.8, bl, wl + TRIM_WHEEL.radius * 0.6), radius: 0.017 });
  return grips;
}

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

// Use the exact camera after head motion, including aircraft bank, and CSS pixels even on Retina.
export function projectGrips(grips, body, cam, width, cy, focal) {
  return grips.map(({ id, point, radius }) => {
    const [x, y, z] = point.map((v, i) => v - CORE_EYE[i]);
    const d = [0, 1, 2].map(i => body.eye[i] - cam.eye[i] + body.fwd[i]*x + body.right[i]*y + body.down[i]*z);
    const scale = focal / dot(d, cam.fwd);
    return { id, x: width / 2 + scale * dot(d, cam.right), y: cy + scale * dot(d, cam.down), radius: radius * scale };
  });
}

export function gripAt(grips, x, y, touch = false) {
  let hit = null, best = Infinity;
  for (const grip of grips) {
    if (grip.radius <= 0) continue;
    const distance = Math.hypot(grip.x - x, grip.y - y);
    if (distance <= Math.max(touch ? 22 : 13, grip.radius + 4) && distance < best) {
      hit = grip.id;
      best = distance;
    }
  }
  return hit;
}
