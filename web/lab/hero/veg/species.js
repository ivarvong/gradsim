// Vegetation as data: species (growth form, leaf, bark, pigments, phenology) and biomes (which species grow where).
// Nothing here is specific to one region: a biome is chosen from land cover, latitude and elevation, and a species'
// calendar is shifted by latitude and elevation (Hopkins' bioclimatic law: spring arrives about 4 days later per
// degree of latitude north and per 120 m of elevation; autumn correspondingly earlier). All numbers are CHOSEN from
// field-guide descriptions (silvics: USDA Agriculture Handbook 654, public domain) unless a comment says measured.
//
// Units: metres, degrees, day of year (1..365) at the reference latitude 41 N and 150 m elevation.

/**
 * Growth parameters (grow.js reads them):
 *   H            design height of the form (m); instances are scaled to their measured height within ~0.7..1.4
 *   crown        envelope: [base (fraction of H where the crown starts), radius / H, shape]; shape is one of
 *                "round" (decurrent hardwood dome), "oval", "column", "cone" (excurrent conifer), "plume" (pine:
 *                tiered whorls, flat top with age), "vase", "weep" (birch), "shrub"
 *   excurrent    1: one leader to the top; 0: the trunk dissolves into scaffold limbs at `fork` of H
 *   n1, n2, n3   branches per level (level 1 on the trunk, 2 on limbs, 3 twigs per metre of level 2)
 *   angle        [down angle at the crown base, at the top] degrees from the parent axis
 *   up           phototropic curvature (+ turns toward the sky along the branch; negative droops)
 *   opposite     1: opposite (decussate) branching and leaves (maple, ash, dogwood); 0 alternate (golden angle)
 *   planar       0..1: how strongly side shoots lie in horizontal planes (beech, hemlock, dogwood: layered sprays)
 *   wobble       random walk of a stem's direction (radians per segment): gnarled oak 0.25, straight tulip 0.06
 *   trunk        radius at breast height as a fraction of H (forest-grown: 0.012..0.02)
 * Foliage: spray = [length m, width / length], density = sprays per metre of twig, hang = how far the spray droops
 *   (0 held out flat/up, 1 hanging), leaf = the atlas painter's description (atlas.js), tuft: cross-cards (needles).
 * Pigments (leaf optics, WGSL below): chl, car = summer chlorophyll and carotenoid loads; anth = autumn anthocyanin
 *   (0 none: yellows only; 1 scarlet), brown = how brown the dead leaf is (tannins: oak, beech), wax = cuticle gloss.
 * Phenology at the reference: out = [bud burst, full leaf], fall = [onset of colour, chlorophyll gone, last leaf down].
 * MEASURED for red and sugar maple, red and white oak, beech and black birch: Harvard Forest HF003 (O'Keefe & VanScoy,
 * 2010-2024 means, CC0), shifted to 41 N / 150 m by hopkinsDays and fitted through leafPigments (veg notebook
 * spectra/timing.py: rms 8.4 -> 2.7 days); the rest (tulip, dogwood, shrub) CHOSEN as below. Autumn
 *   dates are for the lower Hudson valley (Westchester, 41 N, ~100 m): colour peaks in the last week of October
 *   (maples, birch, tulip tree about Oct 24-27, oaks and beech in the first half of November) and the maples are bare
 *   by mid-November (CHOSEN to agree with the usual timing in New York State's weekly foliage reports and USA-NPN
 *   leaf-colour observations, not fitted to them; real years vary by +-10 days),
 *   marc = marcescence (share of dead leaves held through winter: beech, young oak), evergreen.
 */
export const SPECIES = [
  { id: "red-oak", name: "Northern red oak (Quercus rubra)", H: 24, crown: [0.46, 0.30, "round"], excurrent: 0, fork: 0.5, n1: 9, n2: 7, n3: 2.2, angle: [62, 38], up: 0.10, opposite: 0, planar: 0.15, wobble: 0.22, trunk: 0.016,
    spray: [1.15, 0.85], density: 1.5, hang: 0.25, leaf: { kind: "oak", len: 0.17, lobes: 4, pointed: 1 }, bark: { kind: "furrow", albedo: [0.060, 0.052, 0.045], scale: 0.055 },
    pig: { chl: 1.42, car: 0.85, anth: 0.53, brown: 0.86, wax: 0.55 }, out: [124, 148], fall: [288, 327, 330], marc: 0.12, evergreen: 0 },
  { id: "white-oak", name: "White oak (Quercus alba)", H: 22, crown: [0.38, 0.38, "round"], excurrent: 0, fork: 0.42, n1: 9, n2: 7, n3: 2.2, angle: [78, 42], up: 0.06, opposite: 0, planar: 0.2, wobble: 0.28, trunk: 0.018,
    spray: [1.05, 0.9], density: 1.5, hang: 0.2, leaf: { kind: "oak", len: 0.15, lobes: 4, pointed: 0 }, bark: { kind: "plate", albedo: [0.105, 0.098, 0.088], scale: 0.05 },
    pig: { chl: 1.32, car: 0.8, anth: 0.55, brown: 0.76, wax: 0.4 }, out: [126, 150], fall: [278, 318, 321], marc: 0.2, evergreen: 0 },
  { id: "red-maple", name: "Red maple (Acer rubrum)", H: 20, crown: [0.42, 0.27, "oval"], excurrent: 0, fork: 0.55, n1: 10, n2: 7, n3: 2.6, angle: [52, 30], up: 0.16, opposite: 1, planar: 0.25, wobble: 0.10, trunk: 0.014,
    spray: [0.95, 0.95], density: 1.7, hang: 0.3, leaf: { kind: "maple", len: 0.10, lobes: 3, serrate: 1 }, bark: { kind: "plate", albedo: [0.085, 0.080, 0.075], scale: 0.04 },
    pig: { chl: 0.93, car: 0.9, anth: 1.0, brown: 0.81, wax: 0.35 }, out: [112, 134], fall: [267, 306, 309], marc: 0, evergreen: 0 },
  { id: "sugar-maple", name: "Sugar maple (Acer saccharum)", H: 23, crown: [0.40, 0.29, "oval"], excurrent: 0, fork: 0.5, n1: 10, n2: 8, n3: 2.6, angle: [48, 28], up: 0.18, opposite: 1, planar: 0.3, wobble: 0.09, trunk: 0.015,
    spray: [1.0, 1.0], density: 1.8, hang: 0.3, leaf: { kind: "maple", len: 0.13, lobes: 5, serrate: 0 }, bark: { kind: "furrow", albedo: [0.080, 0.074, 0.066], scale: 0.045 },
    pig: { chl: 0.96, car: 1.0, anth: 0.35, brown: 0.5, wax: 0.3 }, out: [118, 138], fall: [273, 312, 315], marc: 0, evergreen: 0 },
  { id: "beech", name: "American beech (Fagus grandifolia)", H: 22, crown: [0.34, 0.31, "oval"], excurrent: 0, fork: 0.62, n1: 12, n2: 8, n3: 3.0, angle: [80, 45], up: 0.05, opposite: 0, planar: 0.75, wobble: 0.08, trunk: 0.015,
    spray: [1.0, 0.95], density: 1.9, hang: 0.15, leaf: { kind: "ovate", len: 0.11, aspect: 0.48, serrate: 1, veins: 11 }, bark: { kind: "smooth", albedo: [0.20, 0.20, 0.19], scale: 0.2 },
    pig: { chl: 0.96, car: 1.05, anth: 0.05, brown: 0.8, wax: 0.45 }, out: [120, 140], fall: [289, 328, 332], marc: 0.45, evergreen: 0 },
  { id: "black-birch", name: "Black birch (Betula lenta)", H: 18, crown: [0.45, 0.22, "weep"], excurrent: 0, fork: 0.7, n1: 12, n2: 7, n3: 3.2, angle: [44, 26], up: 0.12, opposite: 0, planar: 0.1, wobble: 0.12, trunk: 0.011,
    spray: [0.9, 0.7], density: 1.8, hang: 0.7, leaf: { kind: "ovate", len: 0.085, aspect: 0.55, serrate: 2, veins: 9 }, bark: { kind: "lenticel", albedo: [0.050, 0.044, 0.040], scale: 0.03 },
    pig: { chl: 0.81, car: 1.15, anth: 0.0, brown: 0.95, wax: 0.3 }, out: [110, 130], fall: [273, 312, 315], marc: 0, evergreen: 0 },
  { id: "tulip", name: "Tulip tree (Liriodendron tulipifera)", H: 30, crown: [0.58, 0.19, "column"], excurrent: 1, n1: 16, n2: 6, n3: 2.0, angle: [58, 32], up: 0.14, opposite: 0, planar: 0.1, wobble: 0.06, trunk: 0.016,
    spray: [1.1, 0.9], density: 1.4, hang: 0.35, leaf: { kind: "tulip", len: 0.13 }, bark: { kind: "furrow", albedo: [0.105, 0.098, 0.085], scale: 0.035 },
    pig: { chl: 0.73, car: 1.2, anth: 0.0, brown: 0.5, wax: 0.4 }, out: [115, 138], fall: [282, 298, 318], marc: 0, evergreen: 0 },
  { id: "white-pine", name: "Eastern white pine (Pinus strobus)", H: 28, crown: [0.45, 0.20, "plume"], excurrent: 1, n1: 9, whorl: 5, n2: 6, n3: 2.4, angle: [88, 62], up: 0.10, opposite: 0, planar: 0.6, wobble: 0.07, trunk: 0.016,
    spray: [0.62, 0.9], density: 2.6, hang: 0.05, tuft: 1, leaf: { kind: "pine", len: 0.11 }, bark: { kind: "plate", albedo: [0.070, 0.058, 0.050], scale: 0.07 },
    pig: { chl: 1.25, car: 0.7, anth: 0, brown: 0.3, wax: 0.8 }, out: [130, 170], fall: [400, 400, 400], marc: 0, evergreen: 1 },
  { id: "hemlock", name: "Eastern hemlock (Tsuga canadensis)", H: 22, crown: [0.22, 0.21, "cone"], excurrent: 1, n1: 30, n2: 8, n3: 3.4, angle: [84, 60], up: -0.10, opposite: 0, planar: 0.9, wobble: 0.05, trunk: 0.016,
    spray: [0.8, 0.85], density: 2.4, hang: 0.3, leaf: { kind: "hemlock", len: 0.014 }, bark: { kind: "furrow", albedo: [0.075, 0.055, 0.045], scale: 0.05 },
    pig: { chl: 1.6, car: 0.7, anth: 0, brown: 0.3, wax: 0.7 }, out: [130, 165], fall: [400, 400, 400], marc: 0, evergreen: 1 },
  { id: "spruce", name: "Norway spruce (Picea abies, planted)", H: 24, crown: [0.12, 0.17, "cone"], excurrent: 1, n1: 36, n2: 8, n3: 3.0, angle: [86, 66], up: 0.08, opposite: 0, planar: 0.5, wobble: 0.04, trunk: 0.017,
    spray: [0.85, 0.6], density: 2.4, hang: 0.85, leaf: { kind: "spruce", len: 0.02 }, bark: { kind: "plate", albedo: [0.085, 0.062, 0.050], scale: 0.04 },
    pig: { chl: 1.7, car: 0.65, anth: 0, brown: 0.3, wax: 0.75 }, out: [132, 168], fall: [400, 400, 400], marc: 0, evergreen: 1 },
  { id: "dogwood", name: "Understory (flowering dogwood, saplings)", H: 6, crown: [0.3, 0.42, "vase"], excurrent: 0, fork: 0.35, n1: 6, n2: 6, n3: 3.4, angle: [60, 40], up: 0.08, opposite: 1, planar: 0.8, wobble: 0.14, trunk: 0.012,
    spray: [0.75, 0.95], density: 2.2, hang: 0.2, leaf: { kind: "ovate", len: 0.09, aspect: 0.6, serrate: 0, veins: 6 }, bark: { kind: "plate", albedo: [0.07, 0.062, 0.056], scale: 0.02 },
    pig: { chl: 0.95, car: 0.9, anth: 0.85, brown: 0.5, wax: 0.3 }, out: [116, 136], fall: [277, 293, 314], marc: 0, evergreen: 0 },
  { id: "shrub", name: "Shrub / hedge (privet, viburnum, spicebush)", H: 2.6, crown: [0.06, 0.52, "shrub"], excurrent: 0, fork: 0.1, n1: 9, n2: 6, n3: 5, angle: [40, 25], up: 0.2, opposite: 1, planar: 0.2, wobble: 0.2, trunk: 0.01,
    spray: [0.5, 0.9], density: 3.4, hang: 0.15, leaf: { kind: "ovate", len: 0.05, aspect: 0.5, serrate: 0, veins: 5 }, bark: { kind: "smooth", albedo: [0.08, 0.07, 0.06], scale: 0.02 },
    // Edge and understory shrubs of the lower Hudson in mid-October are mostly still green (privet, honeysuckle,
    // multiflora rose hold their leaves into November), a few red (burning bush, barberry: the red gene), some yellow
    // (spicebush). CHOSEN: senescence late and spread by each plant's lateness, anthocyanin high for the red-gene few.
    pig: { chl: 1.0, car: 0.95, anth: 0.9, brown: 0.5, wax: 0.4 }, out: [106, 126], fall: [300, 319, 338], marc: 0.05, evergreen: 0 },
  // Species for other biomes (same model; forms are grown only when a loaded biome asks for them).
  { id: "lodgepole", name: "Lodgepole pine / subalpine fir (montane conifer)", H: 22, crown: [0.35, 0.10, "cone"], excurrent: 1, n1: 34, n2: 6, n3: 3, angle: [80, 60], up: 0.05, opposite: 0, planar: 0.4, wobble: 0.04, trunk: 0.013,
    spray: [0.6, 0.7], density: 2.6, hang: 0.3, tuft: 1, leaf: { kind: "pine", len: 0.05 }, bark: { kind: "plate", albedo: [0.075, 0.06, 0.05], scale: 0.03 },
    pig: { chl: 1.5, car: 0.75, anth: 0, brown: 0.3, wax: 0.75 }, out: [150, 185], fall: [400, 400, 400], marc: 0, evergreen: 1 },
  { id: "aspen", name: "Quaking aspen (Populus tremuloides)", H: 16, crown: [0.5, 0.16, "column"], excurrent: 1, n1: 14, n2: 6, n3: 3, angle: [50, 30], up: 0.15, opposite: 0, planar: 0.1, wobble: 0.06, trunk: 0.011,
    spray: [0.7, 0.9], density: 1.9, hang: 0.5, leaf: { kind: "ovate", len: 0.05, aspect: 0.95, serrate: 1, veins: 5 }, bark: { kind: "smooth", albedo: [0.42, 0.42, 0.36], scale: 0.1 },
    pig: { chl: 0.85, car: 1.3, anth: 0.05, brown: 0.4, wax: 0.4 }, out: [135, 155], fall: [269, 283, 297], marc: 0, evergreen: 0 },
  { id: "redwood", name: "Coast redwood (Sequoia sempervirens)", H: 62, crown: [0.45, 0.09, "cone"], excurrent: 1, n1: 46, n2: 7, n3: 3, angle: [85, 65], up: -0.05, opposite: 0, planar: 0.8, wobble: 0.03, trunk: 0.022,
    spray: [0.9, 0.8], density: 2.4, hang: 0.4, leaf: { kind: "hemlock", len: 0.02 }, bark: { kind: "furrow", albedo: [0.11, 0.055, 0.035], scale: 0.12 },
    pig: { chl: 1.5, car: 0.7, anth: 0, brown: 0.3, wax: 0.7 }, out: [90, 150], fall: [400, 400, 400], marc: 0, evergreen: 1 },
  { id: "sagebrush", name: "Big sagebrush (Artemisia tridentata)", H: 1.1, crown: [0.1, 0.6, "shrub"], excurrent: 0, fork: 0.12, n1: 8, n2: 5, n3: 6, angle: [45, 30], up: 0.2, opposite: 0, planar: 0.1, wobble: 0.3, trunk: 0.02,
    spray: [0.3, 0.8], density: 4, hang: 0.1, leaf: { kind: "ovate", len: 0.025, aspect: 0.3, serrate: 0, veins: 0 }, bark: { kind: "furrow", albedo: [0.12, 0.10, 0.085], scale: 0.01 },
    pig: { chl: 0.55, car: 0.5, anth: 0, brown: 0.2, wax: 0.2, hair: 0.5 }, out: [90, 130], fall: [400, 400, 400], marc: 0, evergreen: 1 },
];
export const SPECIES_INDEX = Object.fromEntries(SPECIES.map((s, k) => [s.id, k]));

/**
 * Biomes: species mixes as functions of the site. Each entry: weights per species id for canopy trees, by site class
 * (moist lower slopes and coves, dry ridges, wet ground, yards/planted), the understory, and the ground covers.
 * `biomeOf` picks one from latitude, elevation and land cover; a region bake may also name its biome outright.
 * Sources for the mixes: USFS Forest Inventory and Analysis summaries (public domain) for the Northeastern
 * oak-hickory / northern hardwood types of the lower Hudson valley; the others from the silvics manual's range notes.
 */
export const BIOMES = {
  "ne-oak-hardwood": {
    note: "Lower Hudson / southern New England: oak-dominated upland, maple-beech-birch-tulip coves, hemlock ravines, white pine stands, planted spruce.",
    canopy: {
      upland: { "red-oak": 0.34, "white-oak": 0.14, "red-maple": 0.18, "sugar-maple": 0.08, "beech": 0.08, "black-birch": 0.10, "tulip": 0.08 },
      cove: { "tulip": 0.26, "sugar-maple": 0.2, "beech": 0.16, "red-maple": 0.14, "red-oak": 0.14, "black-birch": 0.10 },
      wet: { "red-maple": 0.62, "black-birch": 0.14, "tulip": 0.10, "white-oak": 0.14 },
      yard: { "red-maple": 0.22, "sugar-maple": 0.2, "red-oak": 0.2, "white-oak": 0.1, "tulip": 0.08, "beech": 0.05, "black-birch": 0.05, "dogwood": 0.1 },
      conifer: { "white-pine": 0.46, "hemlock": 0.30, "spruce": 0.24 },
    },
    understory: ["dogwood", "shrub"],
    ground: { forest: "litter", lawn: "lawn", meadow: "meadow", airport: "mown", crop: "crop" },
  },
  "montane-conifer": { note: "Rocky Mountain montane (Tetons): lodgepole, fir, aspen groves, sagebrush flats.",
    canopy: { upland: { "lodgepole": 0.85, "aspen": 0.15 }, cove: { "lodgepole": 0.6, "aspen": 0.4 }, wet: { "aspen": 0.7, "lodgepole": 0.3 }, yard: { "aspen": 0.6, "lodgepole": 0.4 }, conifer: { "lodgepole": 1 } },
    understory: ["sagebrush"], ground: { forest: "litter", lawn: "meadow", meadow: "steppe", airport: "mown", crop: "crop" } },
  "sagebrush-steppe": { note: "Intermountain basins: sagebrush with scattered conifers on north slopes.",
    canopy: { upland: { "lodgepole": 1 }, cove: { "aspen": 1 }, wet: { "aspen": 1 }, yard: { "aspen": 1 }, conifer: { "lodgepole": 1 } },
    understory: ["sagebrush"], ground: { forest: "steppe", lawn: "steppe", meadow: "steppe", airport: "mown", crop: "crop" } },
  "coast-redwood": { note: "California fog belt: redwood groves, oak woodland on dry slopes.",
    canopy: { upland: { "redwood": 0.6, "white-oak": 0.4 }, cove: { "redwood": 1 }, wet: { "redwood": 1 }, yard: { "white-oak": 1 }, conifer: { "redwood": 1 } },
    understory: ["shrub"], ground: { forest: "litter", lawn: "lawn", meadow: "meadow", airport: "mown", crop: "crop" } },
};
/** A biome id for a site: CHOSEN coarse rule until regions carry their own (planned: from EPA ecoregions, public domain). */
export function biomeOf({ lat, lon, elevation = 100 }) {
  if (lon > -85 && lat > 36 && lat < 46) return "ne-oak-hardwood";
  if (lon < -120 && lat > 35 && lat < 42 && elevation < 800) return "coast-redwood";
  if (lon < -100 && elevation > 1900) return "montane-conifer";
  if (lon < -100) return "sagebrush-steppe";
  return "ne-oak-hardwood";
}

/** Days by which the calendar is late at a site (Hopkins): positive = later spring, earlier autumn. */
export const hopkinsDays = (lat, elevation = 150) => 4 * (Math.abs(lat) - 41) + (elevation - 150) / 30;
/** Day of year (fractional) of an ISO date; southern-hemisphere sites are shifted by half a year. */
export function seasonDay(iso, lat = 41) {
  const d = iso ? new Date(iso) : new Date(Date.UTC(2026, 9, 18));
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  let day = (d.getTime() - start) / 86400000 + 1;
  if (lat < 0) day = ((day + 182.5 - 1) % 365) + 1;
  return day;
}

export const SP_FLOATS = 16;
/** The per-species shader table for a site (lat, elevation): four vec4 per species, see `Species` in PIGMENT_WGSL. */
export function speciesTable(lat = 41, elevation = 150) {
  const late = hopkinsDays(lat, elevation), out = new Float32Array(SPECIES.length * SP_FLOATS);
  SPECIES.forEach((s, k) => {
    const o = k * SP_FLOATS, p = s.pig;
    out.set([p.chl, p.car, p.anth, p.brown], o);
    out.set([s.fall[0] - late, s.fall[1] - late, s.fall[2] - late, s.evergreen], o + 4);
    out.set([s.out[0] + late, s.out[1] + late, s.marc, p.wax], o + 8);
    out.set([...s.bark.albedo, ["furrow", "plate", "smooth", "lenticel"].indexOf(s.bark.kind) + (p.hair ? 0.5 : 0)], o + 12);
  });
  return out;
}

// Leaf optics. A leaf is a scattering slab with absorbers: reflectance and transmittance both fall exponentially
// with pigment load (Beer-Lambert through the mesophyll; the PROSPECT model's structure, reduced to three bands).
// MEASURED (veg notebook spectra/, DATA.md "Leaf optics"): leaf-clip and integrating-sphere spectra of temperate
// broadleaf leaves (EcoSIS: NASA FFT, Blackhawk Island seasonal, scarlet oak seasonal; Kothari et al. 2024 litter)
// integrated to linear sRGB albedo under D65 with the CIE 1931 2-degree observer (Wyman, Sloan & Shirley 2013 fit),
// and the constants least-squares fitted to them. Medians, linear sRGB:
//   summer reflectance (2181 leaves)  (0.046, 0.072, 0.031)   model (0.046, 0.072, 0.031)   [was (0.069, 0.116, 0.040)]
//   summer transmittance (278)        (0.069, 0.099, 0.004)   model (0.069, 0.099, 0.004)   [was (0.083, 0.152, 0.029)]
//   full yellow, no chlorophyll (38)  (0.452, 0.304, 0.027)   model (0.450, 0.301, 0.033)
//   red maple, red (33)               (0.193, 0.035, 0.033)   model (0.193, 0.035, 0.033)
//   dead litter, intact (489)         (0.343, 0.205, 0.100)   model (0.353, 0.217, 0.113)   [was (0.199, 0.117, 0.057)]
// Blue sits at a floor of ~0.03 in every pigmented leaf (the first surface): K_CHL.b and K_ANTH.b are not
// identifiable from these data (CHOSEN). Not fitted: living oak leaves' russet (tannins before death).
export const PIGMENT_WGSL = /* wgsl */`
struct Species { pig: vec4f, fall: vec4f, spring: vec4f, bark: vec4f }
const K_CHL = vec3f(3.60, 1.21, 1.50);    // r, g: summer leaves; b CHOSEN (at the floor)
const K_CAR = vec3f(0.02, 1.40, 12.5);    // g, b: full-yellow autumn leaves (red-edge index < 0.1); r: carotenoids pass red
const K_ANTH = vec3f(0.97, 4.38, 0.0);    // red-maple red leaves (ARI >= 9); b at the floor
const K_BROWN = vec3f(0.64, 1.23, 1.66);  // intact litter, each species with its own brown load
// The leaf's first surface (cuticle, wax, epidermis) reflects a few per cent diffusely BEFORE light meets a pigment
// (PROSPECT's first interface): grey, the floor of blue in every pigmented leaf (median of summer, yellow and red).
const LEAF_RS = vec3f(0.031);
const LEAF_R0 = vec3f(0.552);             // red of full-yellow leaves less their residual chlorophyll; grey
const LEAF_T0 = vec3f(0.367);             // 0.95 - RS - R0 (about 5 % absorbed by dry matter: ASSUMED)
const LEAF_KT = vec3f(0.46, 0.50, 0.33);  // transmittance's share of the absorbance (integrating-sphere spectra)
struct Pig { load: vec4f, present: f32 }   // chlorophyll, carotenoid, anthocyanin, brown
/**
 * The pigment state of one leaf. day: day of year; treeOff: this tree's lateness in days (genetics, site);
 * sunny 0..1: how exposed the leaf is (sun leaves turn first and make more anthocyanin); lr: the leaf's (branch's)
 * own random number; gene: the tree's tendency to red (0..1); vigor: 0.7..1.3 chlorophyll load of the tree (from
 * the photograph's darkness).
 */
fn leafPigments(sp: Species, day: f32, treeOff: f32, sunny: f32, lr: f32, gene: f32, vigor: f32) -> Pig {
  var o: Pig;
  if (sp.fall.w > 0.5) {
    // Evergreen: old needles dark, the year's growth lighter until midsummer.
    let fresh = smoothstep(sp.spring.x, sp.spring.x + 12.0, day) * (1.0 - smoothstep(sp.spring.y, sp.spring.y + 40.0, day)) * step(0.6, lr);
    o.load = vec4f(sp.pig.x * vigor * (0.9 + 0.25 * lr) * (1.0 - 0.55 * fresh), sp.pig.y, 0.0, 0.12 * sp.pig.w);
    o.present = 1.0;
    return o;
  }
  // Within a tree, leaves (clusters: leafRand) turn over ~24 days from 10 to 90 % colour (Harvard Forest HF003), and
  // the sunlit upper crown up to two weeks before the shaded (Zahnd et al. 2023).
  let d = day + treeOff + (lr - 0.5) * 20.0 + sunny * 10.0;
  let spring = smoothstep(sp.spring.x, sp.spring.y, day - treeOff * 0.6 - (lr - 0.5) * 5.0);
  let sen = smoothstep(sp.fall.x, sp.fall.y, d);
  let dead = smoothstep(sp.fall.y - 1.0, sp.fall.y + 15.0, d);
  // 7 % of the chlorophyll is left at full colour (Lee, O'Keefe, Holbrook & Feild 2003, Ecol. Res. 18:677, Table 1:
  // 4-8 % at leaf fall; Blackhawk Island 2018: 4-15 %). Carotenoids fall as chlorophyll^0.27 (Lee 2003 Fig. 2: 43-46 %
  // left at leaf fall; they were kept whole until death). Anthocyanin is made only once chlorophyll is below ~70 % and
  // mostly in the sun (Lee 2003 Table 4: 1-2 on a 5-point scale in shade against 5 in sun).
  let keep = (1.0 - 0.93 * sen) * (1.0 - dead);
  // A leaf just out is thin and yellow-green, not orange: its two pigments come in together, from about a fifth of the summer's (CHOSEN).
  let chl = sp.pig.x * vigor * mix(0.22, 1.0, spring * sqrt(spring)) * keep;
  let car = sp.pig.y * mix(0.2, 1.0, spring) * pow(max(keep, 0.05), 0.27) * (1.0 - 0.9 * dead);
  let anth = sp.pig.z * (gene * smoothstep(0.3, 0.9, sen) * mix(0.15, 1.0, sunny) * (1.0 - 0.6 * dead) + (1.0 - spring) * 0.35 * step(0.01, spring));
  o.load = vec4f(chl, car, anth, dead * sp.pig.w);
  // Leaf fall: a leaf's own day in the fall window; marcescent species hold a share of their dead leaves.
  // Leaf fall begins ~12 days before the chlorophyll is gone (HF003: fall starts ~7 d before 90 % colour; 50 % fallen
  // at about 90 % coloured), a few early ones before that (the per-leaf jitter).
  let fallen = smoothstep(sp.fall.y - 12.0, sp.fall.z, d + (fract(lr * 7.31) - 0.5) * 12.0);
  let held = step(fract(lr * 13.7), sp.spring.z * (1.0 - 0.5 * sunny));
  let live = step(0.02, spring) * step(fallen, fract(lr * 3.17 + 0.37));
  // Held dead leaves: from leaf fall through winter until the buds push them off.
  let marc = held * max(step(0.5, fallen), step(day, sp.spring.x - 6.0));
  o.present = max(live, marc);
  if (marc > 0.5 && live < 0.5) { o.load = vec4f(0.0, sp.pig.y * 0.05, 0.0, sp.pig.w); }   // litter's blue (0.10) wants almost no carotenoid
  return o;
}
/**
 * A leaf's own random number from its card's (spray's) and its own (the atlas texel's). The card's number is its
 * cluster's (grow.js: every spray of a branch-level cluster carries nearly the same one), and the texel moves it only a
 * little, so a cluster turns together and clusters turn at different times. It used to be hashed with the texel
 * (fract(card 0.63 + texel 0.37 + card texel 3)): every leaf independent, which averaged to one colour per crown in the
 * impostor's mips (veg notebook r25).
 */
fn leafRand(card: f32, texel: f32) -> f32 { return clamp(card + (texel - 0.5) * 0.12, 0.0, 1.0); }
/**
 * How sun-exposed a leaf is, for its pigments (leafPigments' sunny): the sky it sees through its own crown (grow.js
 * occlusion: the outer and upper shell) and the side of the crown it is on: W +z is south (data/frame.js), the side
 * the sun stands on at these latitudes. outW: the leaf's direction from the crown's middle, world axes.
 */
const SUN_SIDE: f32 = 0.25;
fn leafExposure(sky: f32, outW: vec3f) -> f32 { let d = normalize(outW + vec3f(0.0, 1e-4, 0.0)); return clamp(sky + SUN_SIDE * d.z, 0.0, 1.0); }
fn leafAbsorb(p: vec4f) -> vec3f { return K_CHL * p.x + K_CAR * p.y + K_ANTH * p.z + K_BROWN * p.w; }
fn leafRefl(p: vec4f) -> vec3f { return LEAF_RS + LEAF_R0 * exp(-leafAbsorb(p)); }
fn leafTrans(p: vec4f) -> vec3f { return LEAF_T0 * exp(-LEAF_KT * leafAbsorb(p)) * (1.0 - 0.8 * sat(p.w)); }
/** The transmittance a leaf of albedo alb has (the Beer-Lambert pair of leafRefl): what lighting.js and pt.js derive. */
fn leafTransOf(alb: vec3f) -> vec3f { return LEAF_T0 * pow(max(alb - LEAF_RS, vec3f(1e-4)) / LEAF_R0, LEAF_KT); }
`;
