// The load budget: what a flight may ask for, download, compile and hand to the graphics chip before its FIRST picture (the
// sim:frame1 mark) and before the flight can begin (sim:fly: the same moment, since nothing that comes later is waited for), at the default address with nothing in the cache. Everything else comes in behind that picture
// (lab/hero/renderer.js finish()). test/load-budget.test.mjs starts the real page on a device that only counts and fails when a line is
// passed; it also fails when a file meant for afterwards is asked for before.
//
// A line is what was counted on 24 December 2026 plus about 5 %. To raise one, say here what visitors get for the wait. The
// figures are counts, so they are the same on every machine; what they cost in time is in the notes beside `wait`.
export default {
  version: 1,
  measured: "counted, 2026-12-24, on the commit that added this file; `was` is 6588ddf, where nothing was drawn until all of it was ready",
  first: {
    files:    { max: 34, was: 43, unit: "data files", note: "the world, the core, the autopilot; since 31 December the country's index, its coarse tile and the tile the Cessna stands on (1.4 MB over the wire, one more file than the line had), for which a flight can leave its region" },
    fileMB:   { max: 18.3, was: 35.8, unit: "MB as they lie on the disk", note: "the same three, 2.1 MB; the coarse tile, 1.3 of them, goes when the whole country has been made" },
    modules:  { max: 208, was: 211, unit: "JavaScript modules", note: "31 December: country.js and flight-history.js, the ground of a long flight and its log" },
    moduleKB: { max: 1350, was: 1390, unit: "kB, brotli" },
    pipelines:{ max: 85, was: 133, unit: "render and compute pipelines" },
    shaders:  { max: 73, was: 105, unit: "shader modules" },
    uploadMB: { max: 415, was: 992, unit: "MB written to the graphics chip" },
  },
  /** Fly, pressed on the first picture: the pictures drawn before the flight's first tick, and every line above still holds at that tick.
   *  `was` waited for the whole world: at 50 Mbps the 10.8 s to 21.3 s of first-load.md's run, half of the wait. */
  fly: { pictures: { max: 2, was: "every one until the last tree", unit: "pictures after Fly" } },
  /** How many waves of files may come one after another before the last that the first picture waits for is asked for; each costs a round trip.
   *  Two are the manifests (the test's stand-in for index.html reads them in turn, the page together), then what they name. */
  chain: { max: 5, was: 22 },
  /** The wait those counts are for: a target, not a measurement. No visitor's WebGPU start had been recorded when it was set. */
  wait: { status: "proposed", desktopMs: 5000, phoneMs: 8000, at: "median of cold starts, sim:frame1 (scripts/telemetry.sh)" },
};
