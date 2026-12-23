// Metadata only. Shared by link validation, the Worker and the flight host.
// Installation IDs are stable per airframe. Keep the default for legacy URLs.
// webgpu: the WebGPU renderer can draw this airframe (?r=2 asks for it). webgpuDefault: visitors get it without asking,
// where the scene allows (gfx/flight-renderer.js wantsHero).
export const fleet = [
  {
    id: "c172", name: "Cessna 172P", defaultInstallation: "analog",
    installations: [{ id: "analog", avionics: "six-pack", station: "left", webgpu: true, webgpuDefault: true }],
    scenarios: true, weather: true,
    starts: { runway: "Fly the Cessna 172" },
  },
  {
    id: "sr71", name: "SR-71A", defaultInstallation: "tdi",
    installations: [{ id: "tdi", avionics: "sr71-tdi", station: "front", webgpu: true, webgpuDefault: false }],
    scenarios: false, weather: false,
    starts: { runway: "Fly the SR-71A (parked, runway 16)", final: "SR-71A: Mach 3 at 75,000 ft" },
  },
];

export function aircraftFor(id, installation) {
  const aircraft = fleet.find(a => a.id === id);
  if (!aircraft) throw new RangeError("Unknown aircraft " + id);
  const selected = installation ?? aircraft.defaultInstallation;
  const cockpit = aircraft.installations.find(i => i.id === selected);
  if (!cockpit) throw new RangeError("Unknown installation " + selected + " for " + id);
  return { aircraft, cockpit };
}
