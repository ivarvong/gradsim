import { trainingLayers } from "../training.js";
import { aircraftFor } from "../aircraft/fleet.js";
// The WebGPU world is authored for Westchester. Keep scenes that need WebGL-only
// features (including the checkride ghost) on the renderer that implements them.
export function wantsHero(scene, device, query, hash = "") {
  if (!aircraftFor(scene.vehicle, scene.installation).cockpit.webgpu) return false;
  if (query.has("r")) return query.get("r") === "2";
  if (device !== "desktop" || scene.place !== "hpn") return false;
  if (scene.wx || scene.wxs || scene.wet || scene.scenario !== "calm" || [...scene.hide, ...scene.show].some(id => !trainingLayers.some(l => l.id === id))) return false;
  if (/[#&]c=/.test(hash) || ["mission", "report", "bench", "count", "ldr", "clouds"].some(k => query.has(k))) return false;
  return ["quality", "tier"].every(k => !query.has(k) || query.get(k) === "high");
}
