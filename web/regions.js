// Regions: the world as a set of named places, each its own baked manifest, loaded on demand. Pure (no DOM).
//
// web/world/regions.json lists them: { format, default, regions: [{ id, name, bounds, modes, manifest, tz, focus }],
// presets: [...] }. A region is data plus a manifest (world.json format 3): whatever products it lists are drawn,
// and a layer whose product is absent draws nothing. The default region (Westchester, the flight region) is loaded
// exactly as before when the URL names no place: regions.json is then fetched only after the first frame, for the menu.
//
// Terrestrial refraction in the scene: a ray grazing the ground curves down with the Earth, about k = 0.13 times as
// much (A. T. Young 2006, "Understanding astronomical refraction", The Observatory 126; k as the ephem API's sea
// horizon). The scene keeps the true geometry and lifts every vertex by k d^2 / 2R, d its horizontal distance from the
// eye: the apparent shape of the curved Earth, the dip of the sea horizon included (test/observer.test.mjs). Flight
// mode leaves k at 0, as before.

export const EARTH_RADIUS = 6371000;
/** The apparent lift (m) of a point d metres from the eye by terrestrial refraction k (the shaders' BEND_GLSL). */
export const bendDrop = (d, k) => k * d * d / (2 * EARTH_RADIUS);
export const BEND_GLSL = `
/** Terrestrial refraction (regions.js bendDrop): lift a scene point by k d^2 / 2R, d its horizontal distance from the eye. */
vec3 bend(vec3 p) { vec2 d = p.xz - eyeT.xz; return vec3(p.x, p.y + observer.x * dot(d, d) / (2.0 * 6371000.0), p.z); }
`;

/** The region with `id`, or the default one. */
export function regionOf(regions, id) {
  return regions.regions.find((r) => r.id === id) ?? regions.regions.find((r) => r.id === regions.default);
}
export const presetsOf = (regions) => regions.presets ?? [];
/** Whether a region supports a mode ("flight" or "observe"). */
export const supports = (region, mode) => (region.modes ?? []).includes(mode);
/** The directory (URL prefix) of a region's products, from the world directory's URL. */
export function regionBase(worldBase, region) {
  const k = region.manifest.lastIndexOf("/");
  return k < 0 ? worldBase : worldBase + region.manifest.slice(0, k + 1);
}
