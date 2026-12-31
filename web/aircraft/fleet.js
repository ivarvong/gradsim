// Metadata only. Shared by link validation, the Worker and the flight host.
// Installation IDs are stable per airframe. Keep the default for legacy URLs.
// `starts`: the ways to begin that the Flight sheet offers, in words (null: the runway, which the field names).
// `systems`: it has a Systems sheet. Every airframe here is drawn by the WebGPU renderer (lab/hero/aircraft/index.js): there is no other.
export const fleet = [
  {
    id: "c172", name: "Cessna 172P", defaultInstallation: "analog",
    installations: [{ id: "analog", avionics: "six-pack", station: "left" }],
    scenarios: true, weather: true, systems: true,
    starts: { runway: null, final: "on final" },
  },
  {
    id: "sr71", name: "SR-71A", defaultInstallation: "tdi",
    installations: [{ id: "tdi", avionics: "sr71-tdi", station: "front" }],
    scenarios: false, weather: false,
    starts: { runway: null, final: "Mach 3 at 75,000 ft" },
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
