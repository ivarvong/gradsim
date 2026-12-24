// Diagnostic only. Trace the rest eye to the cover of each installed
// instrument through the same fixed parts that both renderers draw.
import { buildData } from "../lab/hero/aircraft/c172/build.js";
import { ALL_INSTRUMENTS, TWIN } from "../lab/hero/aircraft/c172/cockpit/panel-layout.js";
import { EYE_B, fromPage } from "../lab/hero/aircraft/c172/lines.js";
import { sub, cross, dot } from "../lab/hero/aircraft/geom/kernel.js";
import { onPanel, YOKE } from "./c172-cabin.js";

export function blockedInstruments(parts, eye = EYE_B) {
  // A round face at its middle and 0.6 of the way out; the fuel and oil windows at the middle and the ends of each gauge.
  const across = TWIN.gaugeX, probes = ALL_INSTRUMENTS.flatMap(([name, b, w, r]) =>
    (TWIN.names.includes(name) ? [-1, 1].flatMap(s => [-0.5, 0, 0.5].map(x => [s * across + x, 0.1])) : [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]].map(([x, y]) => [x * r, y * r]))
      .map(([x, y]) => ({ name, d: sub(fromPage(onPanel(b + x, w + y)), eye) })));
  const blocked = new Set();
  for (const part of parts) {
    if (part.group !== "interior" || part.transparent || part.anim || part.name === "pilot") continue;
    const { positions: v, indices } = part;
    const point = i => [v[3 * i], v[3 * i + 1], v[3 * i + 2]];
    for (let i = 0; i < indices.length; i += 3) {
      const a = point(indices[i]), b = point(indices[i + 1]), c = point(indices[i + 2]);
      if (Math.max(a[0], b[0], c[0]) <= eye[0]) continue;
      // Möller–Trumbore, with the end of each segment at the panel plane.
      const e = sub(b, a), f = sub(c, a), s = sub(eye, a), q = cross(s, e), num = dot(f, q), normal = cross(f, e);
      for (const { name, d } of probes) {
        const det = dot(d, normal);
        if (Math.abs(det) < 1e-14) continue;
        const t = num / det;
        if (t <= 0.0001 || t >= 0.999) continue;
        const u = dot(s, cross(d, f)) / det, v = dot(d, q) / det;
        if (u >= 0 && v >= 0 && u + v <= 1) blocked.add(name);
      }
    }
  }
  return [...blocked];
}

export function checkCockpitSight() {
  const blocked = {};
  for (const [device, detail] of [["desktop", 1], ["mobile", 0.5]]) {
    const { parts } = buildData({ detail, only: "^(panel|controls|cabin)$" });
    const names = blockedInstruments(parts);
    if (names.length) blocked[device] = names;
  }
  return { ok: !Object.keys(blocked).length, blocked };
}

// Rest-eye bounds in CSS pixels. The upright touch layout reserves these
// areas for the mesh and draws just the engine strip on the HUD. `eye`: body axes (pilot-eye.js), the design eye unless given.
export function primaryBounds(width, cy, focal, eye = null) {
  const from = eye ? fromPage(eye) : EYE_B;
  const names = { asi: "airspeed", attitude: "attitude", alt: "altimeter", tc: "turn", dg: "heading", vsi: "vsi" };
  const bounds = {};
  for (const [name, b, w, r] of ALL_INSTRUMENTS) {
    if (!(name in names)) continue;
    const [forward, up, right] = sub(fromPage(onPanel(b, w)), from);
    const scale = focal / forward, radius = r * 0.0254 * scale;
    bounds[names[name]] = { x: width / 2 + right * scale - radius, y: cy - up * scale - radius, w: 2 * radius, h: 2 * radius };
  }
  return bounds;
}

/** Where the panel ends for the page's own controls, in the same pixels: `bottom`, the lowest edge of any round dial, and `hub`, the
 *  middle of the pilot's yoke hub: [x, y], with nothing on it to read. */
export function dialsOnScreen(width, cy, focal, eye = null) {
  const from = eye ? fromPage(eye) : EYE_B;
  const at = (p) => { const [forward, up, right] = sub(fromPage(p), from), k = focal / forward; return [width / 2 + right * k, cy - up * k, 0.0254 * k]; };
  const bottom = Math.max(...ALL_INSTRUMENTS.map(([, b, w, r]) => { const [, y, inch] = at(onPanel(b, w)); return y + r * inch; }));
  return { bottom, hub: at(onPanel(-YOKE.bl, YOKE.wl, YOKE.out)).slice(0, 2) };
}
