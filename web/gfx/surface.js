// How every ground surface is lit: the terrain, the airport's ground and pavement, and the roads all go through
// `surfaceLight` (diffuse) and `surfaceSpecular` (the Sun's glossy lobe and the sky's reflection), so that anything
// that shades the ground from the Sun (cloud and terrain shadows here; object shadows from layers/objects.js) is
// applied in one place.
//
// OBJECT-SHADOW HOOK: multiply the Sun's visibility `vis.x` by the objects' shadow at p in `sunVisibility` below
// (one line); both functions read it.
//
// Sources: the irradiance model is gfx/shading.js's (Sun, Moon, sky, ground bounce). The specular lobe is GGX
// (Walter, Marschner, Li and Torrance 2007) with Smith's height-correlated masking (Heitz 2014) and Schlick's
// Fresnel (Schlick 1994), F0 = 0.04 for asphalt, concrete and paint binders (dielectrics, n about 1.5).
export const SURFACE_LIGHT_GLSL = `
/** The Sun's and Moon's visibility at p: terrain shadows (x Sun, y Moon). */
vec2 sunVisibility(vec3 p) {
  vec2 vis = terrainShadow(p);
  // (object shadows: vis.x *= objectShadow(p);)
  return vis;
}
/** Diffuse luminance (cd/m2, not yet exposed) of a surface of the given albedo and normal n at p. */
vec3 surfaceLight(vec3 albedo, vec3 n, vec3 p, float skyVis) {
  vec3 L = albedo / M_PI * irradiance(n, p, sunVisibility(p), skyVis);
  // From high up the region's photograph is a bright tile inside the globe's twilight umbra.
  // Far pixels in the deep shadow take the same horizon-ring fill the globe uses, so the tile
  // does not sit in the oval as a hole. Close ground (the cockpit's view) is unchanged.
  if (eclGeom.w > 0.5) {
    float o = eclipseOpen(p);
    float u = smoothstep(0.92, 1.0, 1.0 - o);
    float far = smoothstep(6.0, 30.0, length(fwidth(p)));
    vec3 fill = umbraE.rgb * UMBRA_SURFACE * 0.16 / M_PI;
    L = mix(L, fill, u * far);
  }
  return L;
}
/**
 * Specular luminance (cd/m2) towards the eye from a dielectric surface: the Sun's GGX lobe and the sky's reflection
 * (the sky-view table in the mirror direction, weighted by Fresnel and shrunk by roughness: a split-sum stand-in,
 * Karis 2013). rough: perceptual roughness (alpha = rough^2).
 */
vec3 surfaceSpecular(vec3 n, vec3 p, float rough, float f0) {
  vec3 v = normalize(eyeT.xyz - p);
  float nv = max(dot(n, v), 1e-3), a = max(rough * rough, 0.02), a2 = a * a;
  vec3 l = sunDir.xyz; vec3 h = normalize(l + v);
  float nl = max(dot(n, l), 0.0), nh = max(dot(n, h), 0.0), vh = max(dot(v, h), 0.0);
  float d = a2 / (M_PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float gv = nl * sqrt(nv * nv * (1.0 - a2) + a2), gl = nv * sqrt(nl * nl * (1.0 - a2) + a2);
  float vis = 0.5 / max(gv + gl, 1e-5);
  float F = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
  float cs = cloudShadow(p, l);
  vec3 sun = sunHere(p) * (d * vis * F * nl) * sunVisibility(p).x * cs;
  // Sky reflection: Fresnel at the view angle, damped by roughness (rough surfaces scatter the sky into a dull sheen).
  float Fv = f0 + (max(1.0 - rough, f0) - f0) * pow(1.0 - nv, 5.0);
  vec3 r = reflect(-v, n); r.y = max(r.y, 0.02);
  vec3 sky = skyLookup(normalize(r)) / max(exposure(), 1e-9);
  return sun + sky * Fv * (1.0 - 0.6 * rough);
}
`;
