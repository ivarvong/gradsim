// Region style records for world/buildings.js: everything regional about a building is DATA here, none of it is in a
// shader. A record says which archetype a footprint becomes (ordered rules over what the data knows: class, area,
// height, roof form, plan aspect, NLCD class), and per archetype the facade grid, the cladding mix, the roofing mix
// and the habits of the people inside (when the lights come on). Another region is another record: the code is the same.
//
// Colours are linear albedo. Mixes are [{ w: weight, ... }]. Materials are named; ids are in WALL / ROOF below.
export const ARCH = ["house", "outbuilding", "apartment", "office", "retail", "industrial", "institutional", "church"];
export const WALL = { lap: 0, brick: 1, stucco: 2, curtain: 3, corrugated: 4, panel: 5, stone: 6, shake: 7 };
export const ROOF = { asphalt: 0, seam: 1, membrane: 2, ballast: 3, tile: 4, sheet: 5 };
export const GROUND = { same: 0, storefront: 1, roller: 2, lobby: 3 };
export const MULLION = { none: 0, hung: 1, grid: 2, ribbon: 3, arched: 4 };

const WHITE = [0.72, 0.71, 0.68], CREAM = [0.66, 0.6, 0.47], GREY = [0.42, 0.43, 0.43], BLUEGREY = [0.3, 0.36, 0.42], SAGE = [0.36, 0.4, 0.31],
  TAN = [0.5, 0.42, 0.31], YELLOW = [0.68, 0.58, 0.3], BARN = [0.33, 0.09, 0.07], BROWN = [0.16, 0.11, 0.08], NAVY = [0.1, 0.14, 0.22],
  BRICK = [0.36, 0.15, 0.1], BRICK2 = [0.27, 0.15, 0.11], BUFF = [0.52, 0.4, 0.28], CONCRETE = [0.46, 0.45, 0.42], DARKGLASS = [0.05, 0.06, 0.07];
const SHINGLES = [[0.06, 0.06, 0.065], [0.14, 0.12, 0.1], [0.12, 0.13, 0.14], [0.11, 0.08, 0.06], [0.25, 0.25, 0.24], [0.08, 0.11, 0.08], [0.2, 0.1, 0.07]];
const CARS = [[0.6, 0.6, 0.6], [0.03, 0.03, 0.035], [0.75, 0.75, 0.74], [0.25, 0.26, 0.28], [0.35, 0.03, 0.03], [0.04, 0.08, 0.2], [0.08, 0.1, 0.1], [0.45, 0.42, 0.36], [0.12, 0.22, 0.14]];

// Facade grid per archetype. floorH, bay (m); win [width m, height as a share of the floor, sill as a share of the floor];
// recess, frame (m); depth of the room behind (m); ground: what the ground floor is; blank: share of bays with no window;
// mullion; night [share of rooms lit in the evening, late at night, how cool the lamps are 0 warm .. 1 cool, share with a television].
const FACADE = {
  house:         { floorH: 2.75, bay: 3.0, win: [0.95, 0.52, 0.31], recess: 0.07, frame: 0.09, depth: 4.2, ground: "same", blank: 0.18, mullion: "hung", night: [0.42, 0.06, 0.1, 0.12] },
  outbuilding:   { floorH: 2.6, bay: 4.0, win: [0.8, 0.35, 0.42], recess: 0.05, frame: 0.08, depth: 3.5, ground: "same", blank: 0.6, mullion: "hung", night: [0.04, 0.01, 0.3, 0] },
  apartment:     { floorH: 3.0, bay: 3.3, win: [1.5, 0.48, 0.3], recess: 0.1, frame: 0.07, depth: 4.5, ground: "same", blank: 0.06, mullion: "hung", night: [0.5, 0.1, 0.2, 0.15] },
  office:        { floorH: 3.9, bay: 1.5, win: [9, 0.56, 0.22], recess: 0.06, frame: 0.05, depth: 7, ground: "lobby", blank: 0, mullion: "grid", night: [0.62, 0.12, 0.9, 0] },
  retail:        { floorH: 4.6, bay: 3.0, win: [9, 0.5, 0.08], recess: 0.08, frame: 0.06, depth: 8, ground: "storefront", blank: 0, mullion: "grid", night: [0.8, 0.1, 0.8, 0] },
  industrial:    { floorH: 7.0, bay: 6.0, win: [3.6, 0.12, 0.72], recess: 0.04, frame: 0.05, depth: 10, ground: "roller", blank: 0.35, mullion: "ribbon", night: [0.25, 0.08, 1, 0] },
  institutional: { floorH: 3.7, bay: 2.6, win: [1.9, 0.5, 0.26], recess: 0.1, frame: 0.07, depth: 7, ground: "same", blank: 0.05, mullion: "grid", night: [0.18, 0.03, 0.8, 0] },
  church:        { floorH: 8.0, bay: 3.4, win: [0.9, 0.55, 0.2], recess: 0.15, frame: 0.1, depth: 9, ground: "same", blank: 0.1, mullion: "arched", night: [0.3, 0.02, 0, 0] },
};

const NORTHEAST = {
  name: "northeast-suburb",
  note: "Westchester / Fairfield: wood-frame colonials, capes and ranches in lap siding with asphalt shingles, brick apartment blocks, flat-roofed commercial strips, glass offices in the downtowns.",
  // First rule that matches wins. Fields: klass (the product's class), area [min, max] m2 of the whole building, h [min, max]
  // eave m, pitched (true / false), aspect [min, max] of the main part, rise [min, max] m (ridge - eave), nlcd [codes], p (share, by the building's seed).
  rules: [
    { arch: "industrial", klass: 2 },
    { arch: "outbuilding", area: [0, 48] },
    { arch: "church", klass: 1, pitched: true, area: [250, 1400], aspect: [1.7, 4], rise: [4.5, 30], h: [5, 30], p: 0.6 },
    { arch: "house", klass: 0, h: [0, 9.2] },
    { arch: "apartment", klass: 0 },
    { arch: "office", klass: 1, h: [13, 999], pitched: false, p: 0.6 },
    { arch: "apartment", klass: 1, h: [9, 999] },
    { arch: "industrial", klass: 1, area: [2500, 1e9], nlcd: [21, 22, 23, 31, 41, 42, 43, 52, 71, 81, 90, 95], pitched: false },
    { arch: "retail", klass: 1, area: [600, 1e9], h: [0, 9], pitched: false, p: 0.65 },
    { arch: "institutional", klass: 1, area: [900, 1e9] },
    { arch: "office", klass: 1, pitched: false, area: [300, 1e9], p: 0.5 },
    { arch: "house", klass: 1, pitched: true, area: [0, 700] },
    { arch: "retail", klass: 1, pitched: false },
    { arch: "apartment" },
  ],
  facade: FACADE,
  cladding: {
    house: [{ w: 30, mat: "lap", colours: [WHITE, WHITE, CREAM, GREY, BLUEGREY, SAGE, TAN, YELLOW, BARN, NAVY] }, { w: 5, mat: "shake", colours: [[0.3, 0.24, 0.17], GREY, BROWN] },
      { w: 7, mat: "brick", colours: [BRICK, BRICK2, [0.6, 0.58, 0.54]] }, { w: 5, mat: "stucco", colours: [WHITE, CREAM, [0.56, 0.5, 0.4]] }, { w: 2, mat: "stone", colours: [[0.38, 0.36, 0.33]] }],
    outbuilding: [{ w: 5, mat: "lap", colours: [WHITE, BARN, GREY, SAGE, BROWN] }, { w: 1, mat: "corrugated", colours: [GREY, [0.2, 0.3, 0.22]] }],
    apartment: [{ w: 6, mat: "brick", colours: [BRICK, BRICK2, BUFF] }, { w: 2, mat: "lap", colours: [CREAM, GREY, TAN] }, { w: 2, mat: "stucco", colours: [WHITE, CREAM] }],
    office: [{ w: 5, mat: "curtain", colours: [DARKGLASS, [0.07, 0.09, 0.1], [0.1, 0.1, 0.09]] }, { w: 3, mat: "panel", colours: [CONCRETE, [0.6, 0.58, 0.53]] }, { w: 2, mat: "brick", colours: [BRICK2, BUFF] }],
    retail: [{ w: 4, mat: "stucco", colours: [CREAM, [0.6, 0.56, 0.5], WHITE] }, { w: 3, mat: "brick", colours: [BRICK, BUFF] }, { w: 3, mat: "panel", colours: [CONCRETE, [0.55, 0.52, 0.47]] }],
    industrial: [{ w: 6, mat: "corrugated", colours: [[0.55, 0.56, 0.56], [0.62, 0.6, 0.52], [0.25, 0.33, 0.42], [0.3, 0.36, 0.3]] }, { w: 3, mat: "panel", colours: [CONCRETE] }, { w: 1, mat: "brick", colours: [BRICK2] }],
    hangar: [{ w: 1, mat: "corrugated", colours: [[0.33, 0.33, 0.315], [0.30, 0.27, 0.21], [0.25, 0.29, 0.33], [0.26, 0.26, 0.245], [0.40, 0.39, 0.36], [0.15, 0.20, 0.26], [0.35, 0.31, 0.24], [0.22, 0.25, 0.22]] }],   // factory paint, chalked and dusty: none is white
    institutional: [{ w: 7, mat: "brick", colours: [BRICK, BRICK2, BUFF] }, { w: 3, mat: "panel", colours: [CONCRETE, [0.6, 0.58, 0.53]] }],
    church: [{ w: 4, mat: "stone", colours: [[0.4, 0.38, 0.35], [0.33, 0.31, 0.3]] }, { w: 3, mat: "lap", colours: [WHITE] }, { w: 3, mat: "brick", colours: [BRICK] }],
  },
  trim: [[0.78, 0.77, 0.74], [0.78, 0.77, 0.74], [0.7, 0.66, 0.55], [0.06, 0.1, 0.07], [0.03, 0.03, 0.035]],
  doors: [[0.32, 0.04, 0.04], [0.03, 0.03, 0.035], [0.05, 0.09, 0.2], [0.75, 0.74, 0.7], [0.22, 0.12, 0.06], [0.07, 0.16, 0.1]],
  // Roofing: `photo` 1 keeps the imagery's own roof colour (clamped to what the material can be), 0 draws from `colours`.
  roofing: {
    pitched: [{ w: 88, mat: "asphalt", photo: 1, lum: [0.035, 0.26], colours: SHINGLES }, { w: 8, mat: "seam", photo: 1, lum: [0.06, 0.5], colours: [[0.25, 0.27, 0.28], [0.2, 0.08, 0.06], [0.1, 0.2, 0.14], [0.45, 0.46, 0.46]] },
      { w: 4, mat: "asphalt", photo: 0, colours: SHINGLES }],
    flat: [{ w: 5, mat: "membrane", photo: 1, lum: [0.04, 0.68] }, { w: 3, mat: "ballast", photo: 1, lum: [0.12, 0.4] }],
    industrial: [{ w: 6, mat: "seam", photo: 1, lum: [0.1, 0.6], colours: [[0.5, 0.5, 0.5]] }, { w: 4, mat: "membrane", photo: 1, lum: [0.04, 0.68] }],
  },
  overhang: { house: 0.38, outbuilding: 0.25, apartment: 0.3, church: 0.35, pitchedOther: 0.3 },
  parapet: { office: 0.9, retail: 0.8, industrial: 0.35, institutional: 0.6, apartment: 0.7, house: 0.15, outbuilding: 0.1 },
  derivedHouse: { kind: 1, pitch: 0.62 },           // a house whose roof form the lidar could not give: a gable, 32 degrees
  chimney: 0.55, porch: 0.4, dormer: 0.16, shutters: 0.35, colonialPanes: 0.45, attachedGarage: 0.55, steeple: 0.8,
  cars: { colours: CARS, driveway: 0.62, second: 0.3 },
  solar: 0.03,
};

// Three more regions, to show what changes: only numbers and names.
const MOUNTAIN_WEST = { ...NORTHEAST, name: "mountain-west", note: "Wyoming: log and board-and-batten, metal roofs for snow, few chimneys of brick.",
  cladding: { ...NORTHEAST.cladding, house: [{ w: 5, mat: "shake", colours: [[0.3, 0.2, 0.12], [0.22, 0.15, 0.1]] }, { w: 4, mat: "lap", colours: [TAN, SAGE, BROWN, GREY] }, { w: 1, mat: "stone", colours: [[0.38, 0.36, 0.33]] }] },
  roofing: { ...NORTHEAST.roofing, pitched: [{ w: 6, mat: "seam", photo: 1, lum: [0.06, 0.5], colours: [[0.2, 0.08, 0.06], [0.1, 0.2, 0.14], [0.3, 0.3, 0.3]] }, { w: 4, mat: "asphalt", photo: 1, lum: [0.035, 0.26], colours: SHINGLES }] },
  overhang: { ...NORTHEAST.overhang, house: 0.7 }, chimney: 0.35, shutters: 0.05, colonialPanes: 0.1, porch: 0.6 };
const CALIFORNIA = { ...NORTHEAST, name: "california", note: "Stucco ranches and Spanish revival under clay tile; low pitches, wide eaves, no basements.",
  cladding: { ...NORTHEAST.cladding, house: [{ w: 8, mat: "stucco", colours: [WHITE, CREAM, [0.6, 0.5, 0.4], [0.55, 0.45, 0.38]] }, { w: 2, mat: "lap", colours: [GREY, BLUEGREY, TAN] }] },
  roofing: { ...NORTHEAST.roofing, pitched: [{ w: 5, mat: "tile", photo: 1, lum: [0.1, 0.3], colours: [[0.42, 0.18, 0.1], [0.36, 0.2, 0.13]] }, { w: 5, mat: "asphalt", photo: 1, lum: [0.035, 0.26], colours: SHINGLES }] },
  derivedHouse: { kind: 2, pitch: 0.36 }, overhang: { ...NORTHEAST.overhang, house: 0.6 }, chimney: 0.2, shutters: 0.08, colonialPanes: 0.05, dormer: 0.02, solar: 0.25 };
const CARIBBEAN = { ...NORTHEAST, name: "caribbean", note: "Painted concrete block under hipped sheet-metal roofs; bright colours, shutters, verandas.",
  cladding: { ...NORTHEAST.cladding, house: [{ w: 8, mat: "stucco", colours: [[0.7, 0.55, 0.2], [0.2, 0.5, 0.55], [0.7, 0.4, 0.4], WHITE, [0.4, 0.6, 0.35], [0.55, 0.6, 0.72]] }, { w: 2, mat: "lap", colours: [WHITE, [0.3, 0.5, 0.6]] }] },
  roofing: { ...NORTHEAST.roofing, pitched: [{ w: 8, mat: "sheet", photo: 1, lum: [0.1, 0.6], colours: [[0.4, 0.12, 0.08], [0.55, 0.56, 0.56], [0.15, 0.3, 0.2]] }, { w: 2, mat: "tile", photo: 0, colours: [[0.42, 0.18, 0.1]] }] },
  derivedHouse: { kind: 2, pitch: 0.5 }, overhang: { ...NORTHEAST.overhang, house: 0.6 }, chimney: 0, shutters: 0.6, colonialPanes: 0, dormer: 0, porch: 0.7 };

const RED = [0.27, 0.165, 0.13], UMBER = [0.21, 0.15, 0.12], SAND = [0.44, 0.38, 0.3], STONE = [0.47, 0.44, 0.38], ASH = [0.38, 0.37, 0.35], SOOT = [0.26, 0.24, 0.22];   // a century of soot: duller than the suburb's
/** New York (world/city.js): masonry blocks and glass towers under flat roofs. Heights decide what a part is; the mixes are CHOSEN. */
export const NEW_YORK = { ...NORTHEAST, name: "new-york", note: "Brick walk-ups and row houses, brick and limestone apartment blocks, stone and curtain-wall towers; flat roofs.",
  rules: [
    { arch: "office", h: [150, 999], p: 0.72 }, { arch: "apartment", h: [150, 999] },
    { arch: "office", h: [45, 150], p: 0.45 }, { arch: "apartment", h: [45, 150] },
    { arch: "office", h: [24, 45], area: [900, 1e9], p: 0.4 }, { arch: "apartment", h: [13, 45] },
    { arch: "industrial", h: [0, 13], area: [2500, 1e9], p: 0.7 }, { arch: "retail", h: [0, 8], area: [450, 1e9], p: 0.7 }, { arch: "institutional", h: [0, 13], area: [1200, 1e9] },
    { arch: "house", area: [0, 260] }, { arch: "apartment" } ],
  facade: { ...FACADE,
    house: { ...FACADE.house, floorH: 3.0, bay: 2.1, blank: 0.04 },
    apartment: { ...FACADE.apartment, bay: 2.7, win: [1.3, 0.5, 0.28], blank: 0.03 },
    office: { ...FACADE.office, win: [9, 0.66, 0.16], night: [0.32, 0.12, 0.42, 0] },   // lamps left on, floor by floor, warmer than daylight
    retail: { ...FACADE.retail, night: [0.6, 0.1, 0.5, 0] }, industrial: { ...FACADE.industrial, night: [0.15, 0.06, 0.6, 0] }, institutional: { ...FACADE.institutional, night: [0.16, 0.04, 0.5, 0] } },
  cladding: { ...NORTHEAST.cladding,
    house: [{ w: 6, mat: "brick", colours: [RED, UMBER, UMBER, SAND] }, { w: 2, mat: "stucco", colours: [SAND, ASH] }, { w: 3, mat: "lap", colours: [CREAM, GREY, ASH, TAN] }],
    apartment: [{ w: 9, mat: "brick", colours: [RED, UMBER, SAND, SAND, STONE, ASH, SOOT] }, { w: 3, mat: "panel", colours: [STONE, ASH] }],
    office: [{ w: 5, mat: "curtain", colours: [DARKGLASS, [0.07, 0.09, 0.11], [0.1, 0.12, 0.13], [0.06, 0.08, 0.08]] }, { w: 4, mat: "panel", colours: [STONE, STONE, ASH, SOOT] }, { w: 1, mat: "brick", colours: [UMBER, SAND] }] },
  roofing: { ...NORTHEAST.roofing, flat: [{ w: 5, mat: "membrane", photo: 0, colours: [[0.12, 0.12, 0.12], [0.2, 0.2, 0.19], [0.34, 0.33, 0.31], [0.55, 0.55, 0.53]] }, { w: 3, mat: "ballast", photo: 0, colours: [[0.24, 0.23, 0.21], [0.3, 0.28, 0.25]] }],
    industrial: [{ w: 1, mat: "membrane", photo: 0, colours: [[0.15, 0.15, 0.15], [0.4, 0.4, 0.38], [0.6, 0.6, 0.58]] }] } };

export const STYLES = { [NORTHEAST.name]: NORTHEAST, [MOUNTAIN_WEST.name]: MOUNTAIN_WEST, [CALIFORNIA.name]: CALIFORNIA, [CARIBBEAN.name]: CARIBBEAN, [NEW_YORK.name]: NEW_YORK };

/** The region's record: `?bstyle=name`, else what the world manifest names (`world.region.buildingStyle`), else the first. */
export function styleFor(ctx) {
  const name = ctx.Q.get("bstyle") ?? ctx.world?.region?.buildingStyle ?? NORTHEAST.name;
  return STYLES[name] ?? NORTHEAST;
}

/** Weighted pick from a mix by a number in [0, 1). */
export const pick = (mix, r) => { let t = 0; for (const m of mix) t += m.w ?? 1; let x = r * t; for (const m of mix) { x -= m.w ?? 1; if (x < 0) return m; } return mix.at(-1); };

/** The first rule a building's features satisfy. f: { klass, area, h, pitched, aspect, rise, nlcd, seed }. */
export function archetypeOf(style, f) {
  const within = (v, r) => !r || (v >= r[0] && v <= r[1]);
  for (const r of style.rules) {
    if (r.klass !== undefined && r.klass !== f.klass) continue;
    if (r.pitched !== undefined && r.pitched !== f.pitched) continue;
    if (!within(f.area, r.area) || !within(f.h, r.h) || !within(f.aspect, r.aspect) || !within(f.rise, r.rise)) continue;
    if (r.nlcd && !r.nlcd.includes(f.nlcd)) continue;
    if (r.p !== undefined && f.seed >= r.p) continue;
    return ARCH.indexOf(r.arch);
  }
  return 0;
}

/** The facade table as the shader's uniform rows (8 archetypes x 16 floats). */
export function facadeRows(style) {
  const out = new Float32Array(ARCH.length * 16);
  ARCH.forEach((name, k) => {
    const f = style.facade[name];
    out.set([f.floorH, f.bay, f.win[0], f.win[1], f.win[2], f.recess, f.frame, f.depth, GROUND[f.ground], f.blank, MULLION[f.mullion], 0, ...f.night], k * 16);
  });
  return out;
}
