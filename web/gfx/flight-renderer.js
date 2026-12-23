import { trainingLayers } from "../training.js";
import { aircraftFor } from "../aircraft/fleet.js";
// The WebGPU world is authored for Westchester. Keep scenes that need WebGL-only
// features (including the checkride ghost) on the renderer that implements them.
export function wantsHero(scene, device, query, hash = "") {
  const { webgpu, webgpuDefault } = aircraftFor(scene.vehicle, scene.installation).cockpit;
  if (!webgpu) return false;
  if (query.has("r")) return query.get("r") === "2";
  if (!webgpuDefault) return false;
  if (device !== "desktop" || scene.place !== "hpn") return false;
  if (scene.wx || scene.wxs || scene.wet || !["calm", "xwind", "gusty"].includes(scene.scenario) || [...scene.hide, ...scene.show].some(id => id !== "clouds" && !trainingLayers.some(l => l.id === id))) return false;
  if (/[#&]c=/.test(hash) || ["mission", "report", "bench", "count", "ldr", "clouds"].some(k => query.has(k))) return false;
  return ["quality", "tier"].every(k => !query.has(k) || query.get(k) === "high");
}

// Authored presets use a surface wind and at most one upper level. The scenery
// takes m/s and a fractional gust strength. Cloud drift follows the upper wind.
export function sceneryWind(text) {
  const knots = 1852 / 3600;
  let dir = 0, speed = 0, peak = 0, upper;
  for (const line of text.split("\n")) {
    const [kind, level, from, kt] = line.trim().split(/\s+/);
    if (kind === "gusts") peak = Number(level);
    if (kind !== "wind") continue;
    if (level === "surface") { dir = Number(from); speed = Number(kt); }
    else upper = [Number(from), Number(kt) * knots];
  }
  return { surface: { dir, speed: speed * knots, gust: Math.max(0, (peak - speed) / Math.max(1, peak)) },
    aloft: upper ?? [dir, speed * knots] };
}
