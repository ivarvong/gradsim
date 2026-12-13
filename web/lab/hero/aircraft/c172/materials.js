// The aircraft's shared materials. baseColor is LINEAR reflectance (not sRGB). Physically plausible values:
// white polyurethane ~0.80, black rubber ~0.02..0.04, bare aluminium is metallic with F0 ~0.91.
//
// A material: { name, baseColor [r, g, b], metallic 0|1, roughness (perceptual), coat (clear-coat strength 0..1),
//   kind: "paint" (livery + skin charts + wear apply) | "metal" | "plain" | "glass" | "emissive" | "art" (textured from
//   the cockpit atlas by uv) | "cavity" (a hole's darkness),
//   grain: a procedural micro-detail the renderer adds ("orangepeel", "brushed", "cast", "leather", "vinyl", "fabric",
//     "carpet", "pebble" (textured plastic), "rubber", "tread", "anodised", "wrinkle" (wrinkle-finish paint), "heat"),
//   emissive: cd/m^2 when lit, f0cut: 0..1 lowers the dielectric reflectance (matte blacks) }.
// Each generator module may export its own MATERIALS array with more (unique names); build.js concatenates them.
export const MATERIALS = [
  // Paint. The livery (which areas are which colour) is laid by the renderer from body position (c172/livery.js):
  // generators only say "paint" for anything painted in the scheme, or a fixed colour below.
  { name: "paint", baseColor: [0.80, 0.80, 0.78], metallic: 0, roughness: 0.34, coat: 1, kind: "paint", grain: "orangepeel" },
  { name: "paintWhite", baseColor: [0.80, 0.80, 0.78], metallic: 0, roughness: 0.34, coat: 1, kind: "plain", grain: "orangepeel" },
  { name: "paintBlack", baseColor: [0.02, 0.02, 0.022], metallic: 0, roughness: 0.40, coat: 0.6, kind: "plain", grain: "orangepeel" },
  { name: "paintGrey", baseColor: [0.30, 0.31, 0.32], metallic: 0, roughness: 0.42, coat: 0.5, kind: "plain", grain: "orangepeel" },
  { name: "antiGlare", baseColor: [0.022, 0.022, 0.024], metallic: 0, roughness: 0.86, coat: 0, kind: "plain", f0cut: 0.5 },
  { name: "primer", baseColor: [0.33, 0.37, 0.18], metallic: 0, roughness: 0.6, coat: 0, kind: "plain" },   // zinc-chromate green: inside of skins
  // Painted composite (wing tips, fairings, nose bowl): livery applies, but no rivets and no oil-canning.
  { name: "fibreglass", baseColor: [0.80, 0.80, 0.78], metallic: 0, roughness: 0.38, coat: 0.8, kind: "paint", grain: "orangepeel" },
  // Metals.
  { name: "aluminium", baseColor: [0.91, 0.92, 0.92], metallic: 1, roughness: 0.32, coat: 0, kind: "metal", grain: "brushed" },
  { name: "aluminiumPolished", baseColor: [0.91, 0.92, 0.92], metallic: 1, roughness: 0.12, coat: 0, kind: "metal" },
  { name: "aluminiumCast", baseColor: [0.80, 0.81, 0.80], metallic: 1, roughness: 0.55, coat: 0, kind: "metal", grain: "cast" },
  { name: "anodisedBlack", baseColor: [0.03, 0.03, 0.035], metallic: 1, roughness: 0.45, coat: 0, kind: "metal", grain: "anodised" },
  { name: "steel", baseColor: [0.56, 0.57, 0.58], metallic: 1, roughness: 0.38, coat: 0, kind: "metal", grain: "brushed" },
  { name: "steelDark", baseColor: [0.20, 0.20, 0.21], metallic: 1, roughness: 0.5, coat: 0, kind: "metal" },   // cadmium / phosphate hardware
  { name: "chrome", baseColor: [0.55, 0.55, 0.55], metallic: 1, roughness: 0.06, coat: 0, kind: "metal" },
  { name: "stainlessHeat", baseColor: [0.48, 0.42, 0.36], metallic: 1, roughness: 0.42, coat: 0, kind: "metal", grain: "heat" },
  { name: "brass", baseColor: [0.89, 0.72, 0.36], metallic: 1, roughness: 0.3, coat: 0, kind: "metal" },
  // Rubber, plastics.
  { name: "rubber", baseColor: [0.025, 0.025, 0.027], metallic: 0, roughness: 0.82, coat: 0, kind: "plain", grain: "rubber" },
  { name: "tyre", baseColor: [0.028, 0.028, 0.03], metallic: 0, roughness: 0.88, coat: 0, kind: "plain", grain: "tread" },
  { name: "tyreWall", baseColor: [0.03, 0.03, 0.032], metallic: 0, roughness: 0.74, coat: 0, kind: "plain", grain: "rubber" },
  { name: "plasticBlack", baseColor: [0.025, 0.025, 0.027], metallic: 0, roughness: 0.55, coat: 0, kind: "plain", grain: "pebble" },
  { name: "plasticWhite", baseColor: [0.72, 0.71, 0.66], metallic: 0, roughness: 0.5, coat: 0, kind: "plain" },
  { name: "seal", baseColor: [0.02, 0.02, 0.02], metallic: 0, roughness: 0.7, coat: 0, kind: "plain", grain: "rubber" },   // window and door seals
  // Glass.
  { name: "glass", baseColor: [0.9, 0.95, 0.92], metallic: 0, roughness: 0.03, coat: 0, kind: "glass" },   // acrylic glazing
  { name: "lens", baseColor: [1, 1, 1], metallic: 0, roughness: 0.05, coat: 0, kind: "glass" },            // clear lamp covers
  { name: "lensRed", baseColor: [0.9, 0.04, 0.03], metallic: 0, roughness: 0.08, coat: 0, kind: "glass" },
  { name: "lensGreen", baseColor: [0.03, 0.75, 0.30], metallic: 0, roughness: 0.08, coat: 0, kind: "glass" },
  { name: "reflector", baseColor: [0.95, 0.95, 0.95], metallic: 1, roughness: 0.08, coat: 0, kind: "metal" },
  { name: "cavity", baseColor: [0.004, 0.004, 0.004], metallic: 0, roughness: 1, coat: 0, kind: "cavity", f0cut: 1 },
];
