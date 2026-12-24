// The nav radio and its CDI, drawn into the Cessna's radio well (aircraft/panel-layout.js RADIOS) and nowhere else.
//
// The geometry is the kernel's (core/src/nav.rs), called through sim-host.js `nav`. This module holds only what the
// pilot turns: the mode, the tuned station, the OBS and the GPS direct-to. The ident, frequency and waypoint list
// mirrors the kernel's database so the knob lands on a station the kernel knows; the kernel decides what the needle
// does.

const NM = 1852;

/** The VOR/DMEs, in the kernel's order (core/src/nav.rs VORS). lat, lon in degrees, for a GPS direct-to. */
export const VORS = [
  { ident: "CMK", freq: 116.6, lat: 41.2800894, lon: -73.5813264 },
  { ident: "DPK", freq: 117.7, lat: 40.7917667, lon: -73.3036775 },
  { ident: "MYV", freq: 110.8, lat: 39.0986447, lon: -121.5730575 },
];

/** The ILS approaches, in the kernel's order (APPROACHES). The waypoint is the runway threshold. */
export const APPROACHES = [
  { ident: "IHPN", runway: "HPN 16", freq: 109.7, lat: 41.07555311, lon: -73.71330558 },
  { ident: "IOJZ", runway: "HPN 34", freq: 109.7, lat: 41.06000083, lon: -73.70140236 },
  { ident: "IBAB", runway: "BAB 15", freq: 109.5, lat: 39.15171036, lon: -121.44335119 },
  { ident: "IMIZ", runway: "BAB 33", freq: 109.5, lat: 39.12049117, lon: -121.42982275 },
  { ident: "IJAC", runway: "JAC 19", freq: 109.1, path: { tch: 50 * 0.3048, angle: 3 }, lat: 43.61548002, lon: -110.73377713 },
];

const MODES = ["VOR", "ILS", "GPS"];

/**
 * The radio's state and the reading it shows. `read(core)` asks the kernel for the needle at the aircraft's position.
 * Returns null until a core with the radio is loaded.
 */
export function createRadio() {
  const state = { mode: 0, station: 0, approach: 0, obs: 0, from: null, waypoint: null };

  function tuned() {
    if (state.mode === 0) return VORS[state.station];
    if (state.mode === 1) return APPROACHES[state.approach];
    return state.waypoint;
  }

  return {
    state,
    /** Cycle the mode: 0 VOR, 1 ILS, 2 GPS. */
    mode(step) { state.mode = (state.mode + step + MODES.length) % MODES.length; },
    /** The next VOR, or the next approach. */
    step(d) {
      if (state.mode === 0) state.station = (state.station + d + VORS.length) % VORS.length;
      else if (state.mode === 1) state.approach = (state.approach + d + APPROACHES.length) % APPROACHES.length;
    },
    /** Move the OBS, degrees. */
    obs(d) { state.obs = (state.obs + d % 360 + 360) % 360; },
    /**
     * Engage a GPS direct-to. `here` is { lat, lon } in degrees, where it was engaged; the target is the selected
     * approach's runway threshold.
     */
    directTo(here) {
      const target = APPROACHES[state.approach];
      state.mode = 2;
      state.from = { lat: here.lat, lon: here.lon };
      state.waypoint = target;
    },
    /** The panel reading from the kernel, or null when the core has no radio. */
    read(core) {
      if (!core?.nav) return null;
      const t = tuned();
      const freq = state.mode === 2 ? 0 : t.freq;
      const r = core.nav(state.mode, freq, state.obs, state.from, state.waypoint);
      if (!r) return null;
      const resolved = state.mode === 0 ? VORS[r.index] : state.mode === 1 ? APPROACHES[r.index] : state.waypoint;
      return {
        mode: MODES[state.mode], ident: resolved?.ident ?? "---", runway: resolved?.runway ?? "",
        freq: state.mode === 2 ? 0 : (resolved?.freq ?? freq), obs: state.obs,
        valid: r.valid && (state.mode !== 1 || r.flag === 1), needle: r.needle, flag: r.flag, glideslope: r.glideslope, glideslopeValid: r.glideslopeValid,
        falseLobe: r.falseLobe, distance: r.distance, course: r.course,
      };
    },
  };
}

const FLAG = ["TO", "FR", ""];
