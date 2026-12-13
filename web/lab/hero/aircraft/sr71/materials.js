// The SR-71's materials. baseColor is LINEAR reflectance. The format is c172/materials.js's (render.js reads it), so
// the hero renderer can draw this table unchanged; the lab shades the SR-71-specific finishes (the iron-ball paint's
// panel-to-panel variation, the corrugated wing skin, heat tint on the ejectors) in sr71/lab-entry.js by material name.
//
// The paint [SRC: Merlin & Moes / NASA TP-2000-209023 via research notes in lines.js SOURCES]: a high-emissivity black
// over the titanium skin (its job is to radiate heat at Mach 3; it carries ferrite, "iron ball", in its radar-absorbing
// areas: the chines' and the wing edges' wedges). It is not a gloss: a satin black, a little warm in grazing light,
// panels from different batches and touch-ups a shade apart. Values [E] from public-domain NASA photographs
// (Dryden EC94-42883-*, EC97-44165-*: the airframe in sun on the ramp): albedo 0.028-0.036, a broad satin lobe.
export const MATERIALS = [
  // The airframe's black: the default for every skin. `kind: "paint"` so the hero renderer lays its markings on it.
  { name: "ironBall", baseColor: [0.030, 0.029, 0.031], metallic: 0, roughness: 0.48, coat: 0.18, kind: "paint", grain: "orangepeel" },
  // The radar-absorbing wedges along the chines and the wing's leading edges (a plastic honeycomb under the paint;
  // flatter, a touch browner) [E, photographs: the chine edges read as a separate, duller band].
  { name: "ramEdge", baseColor: [0.026, 0.024, 0.024], metallic: 0, roughness: 0.62, coat: 0.05, kind: "paint", grain: "orangepeel" },
  // Corrugated wing skin: the same paint; the lab lays the corrugations' normals on it by name.
  { name: "ironBallCorr", baseColor: [0.030, 0.029, 0.031], metallic: 0, roughness: 0.48, coat: 0.18, kind: "paint", grain: "orangepeel" },
  // Bare titanium (B-120VCA, Ti-13V-11Cr-3Al) where it is not painted: the inside of the inlet lip, the spike's
  // bleed band, the ejector's outer ring. Grey, a little warm, brushed [E].
  { name: "titanium", baseColor: [0.54, 0.50, 0.46], metallic: 1, roughness: 0.36, coat: 0, kind: "metal", grain: "brushed" },
  // The ejectors and the afterburner nozzle: metal that has been at red heat. Straw, bronze, blue bands, sooted [E].
  { name: "ejector", baseColor: [0.36, 0.30, 0.26], metallic: 1, roughness: 0.52, coat: 0, kind: "metal", grain: "heat" },
  { name: "nozzle", baseColor: [0.20, 0.17, 0.15], metallic: 1, roughness: 0.6, coat: 0, kind: "metal", grain: "heat" },
  { name: "soot", baseColor: [0.012, 0.011, 0.011], metallic: 0, roughness: 0.9, coat: 0, kind: "plain" },
  // Gear: legs and wheels bare / silver-painted steel; the tyres' rubber is aluminium-filled (silver grey) to reflect
  // heat in the wells [E: NASA photographs show silver tyres].
  { name: "gearMetal", baseColor: [0.62, 0.62, 0.63], metallic: 1, roughness: 0.32, coat: 0, kind: "metal", grain: "brushed" },
  { name: "chromeOleo", baseColor: [0.6, 0.6, 0.6], metallic: 1, roughness: 0.06, coat: 0, kind: "metal" },
  { name: "tyreSilver", baseColor: [0.30, 0.30, 0.30], metallic: 0.6, roughness: 0.62, coat: 0, kind: "plain", grain: "tread" },
  { name: "wheelHub", baseColor: [0.55, 0.56, 0.57], metallic: 1, roughness: 0.4, coat: 0, kind: "metal", grain: "cast" },
  { name: "wellWhite", baseColor: [0.55, 0.55, 0.53], metallic: 0, roughness: 0.55, coat: 0, kind: "plain" },
  // Glazing and its frames.
  { name: "glass", baseColor: [0.88, 0.92, 0.90], metallic: 0, roughness: 0.03, coat: 0, kind: "glass" },
  { name: "frame", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.45, coat: 0.1, kind: "paint" },
  { name: "seal", baseColor: [0.02, 0.02, 0.02], metallic: 0, roughness: 0.7, coat: 0, kind: "plain", grain: "rubber" },
  { name: "cockpitDark", baseColor: [0.035, 0.036, 0.038], metallic: 0, roughness: 0.7, coat: 0, kind: "plain" },
  { name: "cavity", baseColor: [0.004, 0.004, 0.004], metallic: 0, roughness: 1, coat: 0, kind: "cavity", f0cut: 1 },
  { name: "lens", baseColor: [1, 1, 1], metallic: 0, roughness: 0.05, coat: 0, kind: "glass" },
  { name: "lensRed", baseColor: [0.9, 0.04, 0.03], metallic: 0, roughness: 0.08, coat: 0, kind: "glass" },
  { name: "lensGreen", baseColor: [0.03, 0.75, 0.30], metallic: 0, roughness: 0.08, coat: 0, kind: "glass" },
  { name: "steelDark", baseColor: [0.20, 0.20, 0.21], metallic: 1, roughness: 0.5, coat: 0, kind: "metal" },
];
