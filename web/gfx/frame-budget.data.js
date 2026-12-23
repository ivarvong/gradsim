export default {
  "version": 1,
  "about": "The frame budget: one line for every feature, read by the game (gfx/frame-budget.js), the checks (test/frame-budget.test.mjs, tools/baseline.py) and lab/hero/tools/budget.py. Everything between the outer braces is strict JSON. A feature, pass or module that is not here fails test/frame-budget.test.mjs.",
  "status": {
    "measured": "read from a run, with its date and machine",
    "derived": "computed from a measured or proposed number by the rule named beside it",
    "proposed": "a target nobody has measured against yet"
  },
  "reference": { "machine": "the lead's Mac (M3 Max)", "output": [2560, 1600], "note": "GPU ms are for this machine and output size. A slower GPU keeps the same share of the frame, not the same picture: that is what the lower tiers are for." },
  "frame": {
    "30": { "frameMs": 33.333, "gpuMs": 30.0, "cpuMs": 16.0 },
    "60": { "frameMs": 16.667, "gpuMs": 15.0, "cpuMs": 8.0 },
    "120": { "frameMs": 8.333, "gpuMs": 7.5, "cpuMs": 4.0 },
    "note": "gpuMs leaves 10 % of the frame for the browser's compositor and clock changes. cpuMs leaves half the main thread for the browser, garbage collection and input. Both are proposed."
  },
  "tiers": {
    "ultra": { "scale": 1, "rates": [30], "note": "the lab page's judged tier; not offered on the flight page" },
    "high": { "scale": 1, "rates": [60, 120] },
    "medium": { "scale": 0.8, "rates": [60, 120] },
    "low": { "scale": 0.55, "rates": [60, 120] },
    "rule": "medium and low are derived: budget(high) x (fixed + (1 - fixed) x scale^2). fixed is the share of a feature's GPU time that does not shrink with the scene's resolution (vertices, shadow maps, fixed-size volumes, passes at output size). What a tier's sum leaves under gpuMs is how much slower a GPU may be and still hold the rate."
  },
  "features": {
    "sky":        { "label": "Sky and air", "passes": ["sky-lut", "aerial", "env"], "code": ["lab/hero/atmosphere.js"] },
    "clouds":     { "label": "Clouds", "passes": ["weather0", "weather1", "weather2", "cloud-shadow", "cloud-volume", "cloud-march", "cloud-resolve", "cloud-composite"], "code": ["lab/hero/clouds/"] },
    "terrain":    { "label": "Terrain and far field", "passes": ["far-shadow", "outer-shadow", "sky-visibility", "shB:base"], "drawers": ["terrain"], "code": ["lab/hero/terrain.js", "lab/hero/globe.js", "lab/hero/skyvis.js", "lab/hero/clip-grid.js", "lab/hero/data/world.js", "lab/hero/data/farfield.js"] },
    "vegetation": { "label": "Trees and grass", "passes": ["stand-splat", "stand-probe", "grass-height", "grass-cull", "tree-cull"], "drawers": ["veg"], "code": ["lab/hero/veg/"] },
    "water":      { "label": "Water", "passes": ["ocean", "water", "water-sky"], "code": ["lab/hero/world/water.js", "lab/hero/world/water-data.js", "lab/hero/world/water-waves.js"] },
    "surface":    { "label": "Ground, roads, buildings, airport", "passes": ["lamps:world"], "drawers": ["world"], "code": ["lab/hero/world/"] },
    "scenery":    { "label": "Box buildings (fallback)", "passes": [], "drawers": ["scenery"], "code": ["lab/hero/scenery.js", "lab/hero/trees.js", "lab/hero/data/objects.js"] },
    "aircraft":   { "label": "Aircraft", "passes": ["aircraft-shadow"], "drawers": ["aircraft"], "code": ["lab/hero/aircraft/", "lab/hero/data/aircraft.js", "aircraft/"] },
    "lighting":   { "label": "Lighting and ambient occlusion", "passes": ["hiz", "ao", "ao-blur", "lighting"], "code": ["lab/hero/lighting.js", "lab/hero/hiz.js"] },
    "lights":     { "label": "Airport lights, glass, propeller", "passes": ["forward"], "code": ["lab/hero/lights.js"] },
    "post":       { "label": "Antialiasing, bloom, tone", "passes": ["taa", "dof-pre", "dof-gather", "dof-fill", "dof-comp", "mb", "meter", "ltm", "bloom", "lens", "final"], "code": ["lab/hero/post.js", "lab/hero/dof.js", "lab/hero/camera.js"] },
    "panel":      { "label": "Instruments and HUD", "passes": ["glass-v", "glass-h"], "code": ["lab/hero/control-glass.js", "panel.js", "pfd.js", "instruments.js", "hud-status.js", "fly.js"] },
    "flight":     { "label": "Flight physics and controls", "passes": [], "code": ["sim-host.js", "sim.wasm", "autopilot.js", "pilot.js", "feel.js", "gamepad.js", "keys.js", "wx/"] },
    "frame":      { "label": "Frame set-up and shared targets", "passes": [], "code": ["lab/hero/renderer.js", "lab/hero/gpu.js", "flight-page.js"] },
    "profiler":   { "label": "This recorder", "passes": ["plant"], "code": ["gfx/recorder.js", "gfx/slo.js", "gfx/frame-budget.js", "gfx/gpu-ledger.js", "gfx/budget-view.js", "gfx/otlp.js", "gfx/plant.js"] }
  },
  "shared": {
    "passes": ["gbuffer", "shadow0", "shadow1", "shadow2", "shadow3"],
    "note": "One pass drawn by several features. On a split frame (renderer.splitNext) each gets its own pass and its own time. On the others the pass is divided by the last split frame's shares, or before the first one by these.",
    "shares": { "vegetation": 0.814, "terrain": 0.085, "aircraft": 0.065, "surface": 0.034, "scenery": 0.002 },
    "status": "derived: chase, high, 2026-12-12 (measured below), each drawer over the sum of the drawers"
  },
  "gpu": {
    "status": "proposed: the 2026-12-12 lines (core 6.0, terrain 2.0, veg 3.5, world 2.0, scenery 0.7, aircraft 1.0, clouds 2.5) added up to 17.7 ms against a 16.7 ms frame; these fit with headroom, and core is divided between the features in it. 120 is new.",
    "high": {
      "60":  { "sky": 0.6, "clouds": 2.5, "terrain": 1.9, "vegetation": 3.5, "water": 0.7, "surface": 0.9, "scenery": 0.1, "aircraft": 1.3, "lighting": 1.7, "lights": 0.2, "post": 1.4, "panel": 0.1, "flight": 0, "frame": 0, "profiler": 0.1 },
      "120": { "sky": 0.3, "clouds": 1.2, "terrain": 1.0, "vegetation": 1.6, "water": 0.35, "surface": 0.5, "scenery": 0.05, "aircraft": 0.7, "lighting": 0.8, "lights": 0.1, "post": 0.8, "panel": 0.05, "flight": 0, "frame": 0, "profiler": 0.05 }
    },
    "ultra": {
      "30":  { "sky": 1.2, "clouds": 5.0, "terrain": 3.5, "vegetation": 7.0, "water": 1.6, "surface": 2.0, "scenery": 0.3, "aircraft": 2.3, "lighting": 3.4, "lights": 0.5, "post": 2.8, "panel": 0.2, "flight": 0, "frame": 0, "profiler": 0.2 }
    },
    "fixed": { "sky": 0.9, "clouds": 0.3, "terrain": 0.4, "vegetation": 0.5, "water": 0.4, "surface": 0.4, "scenery": 0.5, "aircraft": 0.4, "lighting": 0.05, "lights": 0.3, "post": 0.8, "panel": 1, "flight": 1, "frame": 1, "profiler": 1 },
    "fixedStatus": "proposed: read from which passes run at the scene's resolution, not measured"
  },
  "vehicles": {
    "sr71": { "gpu": { "60": { "aircraft": 1.9, "vegetation": 2.9 }, "120": { "aircraft": 1.0, "vegetation": 1.3 } }, "note": "About 3x the C172's screen area (1.55 ms measured in chase, 2026-12-12). It takes the time from the trees, which are far below it." }
  },
  "cpu": {
    "status": "proposed: no per-feature main-thread time has been measured on the reference Mac. The same at every tier, because encoding a pass does not depend on its resolution.",
    "60":  { "sky": 0.1, "clouds": 0.4, "terrain": 0.5, "vegetation": 0.4, "water": 0.2, "surface": 0.6, "scenery": 0.1, "aircraft": 0.6, "lighting": 0.1, "lights": 0.1, "post": 0.1, "panel": 2.0, "flight": 1.5, "frame": 1.2, "profiler": 0.1 },
    "120": { "sky": 0.05, "clouds": 0.2, "terrain": 0.25, "vegetation": 0.2, "water": 0.1, "surface": 0.3, "scenery": 0.05, "aircraft": 0.3, "lighting": 0.05, "lights": 0.05, "post": 0.05, "panel": 1.0, "flight": 0.75, "frame": 0.55, "profiler": 0.1 }
  },
  "memory": {
    "status": "gpuMB proposed: what each feature allocates today (counted below) and about 10 % more, so that it can only grow on purpose. jsMB proposed, and ground, roads and buildings are over theirs today: they hold what they made after the GPU has it. The flight core's wasm memory is on the flight line. The same at every tier and rate.",
    "features": {
      "sky": { "gpuMB": 3, "jsMB": 1 },
      "clouds": { "gpuMB": 295, "jsMB": 2 },
      "terrain": { "gpuMB": 285, "jsMB": 5 },
      "vegetation": { "gpuMB": 180, "jsMB": 5 },
      "water": { "gpuMB": 345, "jsMB": 2 },
      "surface": { "gpuMB": 105, "jsMB": 150 },
      "scenery": { "gpuMB": 15, "jsMB": 3 },
      "aircraft": { "gpuMB": 250, "jsMB": 50 },
      "lighting": { "gpuMB": 45, "jsMB": 2 },
      "lights": { "gpuMB": 1, "jsMB": 1 },
      "post": { "gpuMB": 90, "jsMB": 2 },
      "panel": { "gpuMB": 5, "jsMB": 30 },
      "flight": { "gpuMB": 0, "jsMB": 40 },
      "frame": { "gpuMB": 220, "jsMB": 10 },
      "profiler": { "gpuMB": 1, "jsMB": 2 }
    },
    "counted": { "date": "2026-12-23", "commit": "d699cd6 with the ledger", "output": [2560, 1600], "tier": "high", "how": "tools/webgpu/check.mjs: every buffer and texture as created, not what the driver adds",
      "gpuMB": {"frame": 199, "sky": 1.6, "terrain": 257.2, "scenery": 11, "lights": 0.1, "lighting": 38.2, "surface": 95.1, "clouds": 265.7, "aircraft": 227.5, "water": 312.3, "vegetation": 162.9, "post": 77.5},
      "note": "1,648 MB in all. With the SR-71 the aircraft line is 343 MB, because the C172 stays loaded. A change of resolution leaves about 90 MB of old targets until the browser collects them.",
      "jsMB": { "surface": 450, "aircraft": 44, "terrain": 2.6, "vegetation": 2, "scenery": 1.3, "frame": 1 },
      "jsNote": "Counted in Node after a collection, so it is held, not garbage. The page makes buildings and roads on its main thread too, so expect the same there; the aircraft, water and trees come from a worker. Typed arrays (969 MB there) are outside the JS heap and known only in total." }
  },
  "measured": [
    { "date": "2026-12-12", "machine": "the lead's Mac (M3 Max)", "commit": "08a54fa", "output": [2560, 1600], "what": "GPU ms a frame, lab page, split, every cascade redrawn (lab/hero/tools/budget-baseline.json)",
      "groups": { "core": ["sky", "water", "lighting", "lights", "post", "panel"], "terrain": ["terrain"], "vegetation": ["vegetation"], "surface": ["surface"], "scenery": ["scenery"], "aircraft": ["aircraft"], "clouds": ["clouds"] },
      "note": "core was not divided then; it also held the aircraft's own shadow layer and the water passes. The renderer has changed since (20 and 21 December).",
      "high": {
        "chase":   { "core": 5.338, "terrain": 1.49, "scenery": 0.043, "surface": 0.593, "vegetation": 14.32, "aircraft": 1.143 },
        "cockpit": { "core": 5.427, "terrain": 1.45, "scenery": 0.041, "surface": 0.701, "vegetation": 15.191, "aircraft": 0.622 },
        "alt3k":   { "core": 5.562, "terrain": 1.776, "scenery": 0.039, "surface": 0.649, "vegetation": 6.637, "aircraft": 0.801 },
        "clouds":  { "core": 8.085, "clouds": 57.992, "terrain": 2.781, "scenery": 0.403, "surface": 0.51, "vegetation": 20.283, "aircraft": 1.008 }
      } }
  ]
}
