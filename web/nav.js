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

/**
 * The nav face for the instrument atlas (panel.js createInstrumentAtlas), drawn into the radio well. `readings.nav`
 * is the radio's reading; without it the well shows a blank radio.
 */
export const NAV_FACE = {
  FACES: {
    nav(c, r) {
      c.fillStyle = "#16181c";
      c.fillRect(-r, -r, r * 2, r * 2);
      // The deviation scale: a centre line and five dots each side, two degrees a dot on a VOR.
      c.strokeStyle = "#3c4148";
      c.lineCap = "round";
      c.lineWidth = r * 0.012;
      c.beginPath();
      c.moveTo(0, -r * 0.42);
      c.lineTo(0, r * 0.34);
      c.stroke();
      c.fillStyle = "#8b929a";
      for (const side of [-1, 1]) for (let i = 1; i <= 5; i++) {
        c.beginPath();
        c.arc(side * i * r * 0.13, 0, r * 0.02, 0, 2 * Math.PI);
        c.fill();
      }
      // The centre index, at the top of the scale.
      c.fillStyle = "#d7dbe0";
      c.beginPath();
      c.moveTo(0, -r * 0.5);
      c.lineTo(-r * 0.045, -r * 0.42);
      c.lineTo(r * 0.045, -r * 0.42);
      c.closePath();
      c.fill();
    },
  },
  LIVE: {
    nav(c, r, _p, readings) {
      const n = readings.nav;
      c.textAlign = "center";
      c.textBaseline = "middle";
      if (!n) {
        c.fillStyle = "#8b929a";
        c.font = `600 ${Math.round(r * 0.16)}px sans-serif`;
        c.fillText("NAV", 0, -r * 0.72);
        return;
      }
      // The tuned station and the selected course.
      c.fillStyle = "#6ee7a8";
      c.font = `600 ${Math.round(r * 0.15)}px monospace`;
      const who = n.mode === "GPS" ? "GPS" : `${n.mode}  ${n.ident}`;
      c.fillText(who, 0, -r * 0.8);
      c.fillStyle = "#d7dbe0";
      c.font = `500 ${Math.round(r * 0.12)}px monospace`;
      const course = n.mode === "VOR" ? `OBS ${String(Math.round(n.obs)).padStart(3, "0")}` : n.mode === "ILS" ? (n.runway || n.ident) : "DIRECT";
      c.fillText(n.freq ? `${n.freq.toFixed(2)}   ${course}` : course, 0, -r * 0.62);

      if (!n.valid) {
        c.fillStyle = "#c4524a";
        c.font = `600 ${Math.round(r * 0.2)}px sans-serif`;
        c.fillText("FLAG", 0, r * 0.06);
        return;
      }
      // The course deviation needle. Positive is fly right, so it deflects to the right.
      const x = Math.max(-1, Math.min(1, n.needle)) * r * 0.65;
      c.strokeStyle = n.flag === 2 ? "#c4524a" : "#e8edf2";
      c.lineCap = "round";
      c.lineWidth = r * 0.03;
      c.beginPath();
      c.moveTo(x, -r * 0.36);
      c.lineTo(x, r * 0.28);
      c.stroke();
      // The glideslope needle, on an ILS. Positive is above the path, so it deflects downward: fly down.
      if (n.mode === "ILS" && n.glideslopeValid) {
        const y = Math.max(-1, Math.min(1, n.glideslope)) * r * 0.3;
        c.strokeStyle = n.falseLobe ? "#e0a15a" : "#6ee7a8";
        c.lineCap = "round";
        c.lineWidth = r * 0.03;
        c.beginPath();
        c.moveTo(-r * 0.5, y);
        c.lineTo(r * 0.5, y);
        c.stroke();
      }
      // The to/from flag, and the distance.
      c.fillStyle = "#d7dbe0";
      c.font = `600 ${Math.round(r * 0.13)}px sans-serif`;
      const flag = n.mode === "VOR" ? (n.flag === 2 ? "OFF" : FLAG[n.flag] ?? "") : n.mode === "ILS" ? (n.falseLobe ? "FALSE GS" : "GS") : "";
      c.fillText(flag, 0, r * 0.5);
      c.fillStyle = "#8b929a";
      c.font = `500 ${Math.round(r * 0.12)}px monospace`;
      const nm = n.distance / NM;
      c.fillText(`${nm.toFixed(1)} NM`, 0, r * 0.72);
    },
  },
  KEYS: {
    nav: (v) => {
      const n = v.nav;
      if (!n) return "0";
      return [n.mode, n.ident, Math.round(n.obs), n.valid ? 1 : 0, Math.round(n.needle * 50), n.flag,
        Math.round((n.glideslope ?? 0) * 50), n.glideslopeValid ? 1 : 0, n.falseLobe ? 1 : 0, Math.round(n.distance / 100)].join("|");
    },
  },
};
