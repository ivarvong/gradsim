// What the validation emitter knows that the test lines do not say: which document a source string names (title,
// link, the copy kept in docs/sources), what kind of value a reference is, and which subsystem and scoreboard
// dimension a row belongs to. Data only; scripts/validation/emit.mjs applies it. Every entry is a claim a reader can
// check: a URL is given only where this project fetched the document from it.

/** The scoreboard's dimensions, in the page's order. Other tracks emit metrics into these (docs/validation.md). */
export const DIMENSIONS = [
  { id: "flight-dynamics", title: "Flight dynamics", what: "Aerodynamics, performance, stalls, spins, modes, ground handling, against flight and wind-tunnel data." },
  { id: "systems", title: "Systems", what: "Engine, propeller, fuel, electrics, instruments and failures." },
  { id: "weather", title: "Weather", what: "Atmosphere and altimetry, wind, gusts and turbulence." },
  { id: "rendering", title: "Rendering", what: "The picture against a path-traced reference and photographs." },
  { id: "world", title: "World", what: "The baked terrain, water, roads, land cover, imagery and objects against independent records." },
  { id: "sound", title: "Sound", what: "Engine, wind and ground sound; flyover noise against certification data." },
  { id: "sky", title: "Sky", what: "Sun, Moon, planets and stars against the ephemeris and almanacs; eclipses." },
  { id: "interface", title: "Interface", what: "Instruments, controls and input latency." },
  { id: "operations", title: "Operations", what: "Airports, procedures, navigation aids and charts against FAA data." },
  { id: "platform", title: "Platform", what: "Determinism, replay, gradients, frame time and load time." },
  { id: "trust", title: "Trust", what: "Provenance: cited, pinned and recalled references; what is calibrated." },
  { id: "aircraft", title: "Aircraft", what: "Geometry, mass, limits and cockpit of each aircraft against type data." },
];

/** Suites: one per aircraft or subsystem with its own rows. */
export const SUITES = [
  { id: "c172", title: "Cessna 172P", kind: "aircraft" },
  { id: "sr71", title: "Lockheed SR-71A", kind: "aircraft" },
  { id: "kernel", title: "Kernel (rigid-body integrator)", kind: "subsystem" },
  { id: "sky", title: "Sky and ephemeris", kind: "subsystem" },
  { id: "world", title: "Baked world", kind: "subsystem" },
];

/** The suite a test file belongs to. */
export function suiteOf(file) {
  if (/^core\/tests\/sr71/.test(file)) return "sr71";
  if (/^core\//.test(file)) return "c172";
  if (/^kernel\//.test(file)) return "kernel";
  if (/^bake\//.test(file)) return "world";
  return "sky";
}

// The NTSB docket management system's download links, as fetched (2026-12-12).
const NTSB = (id, ext, name) => `https://data.ntsb.gov/Docket/Document/docBLOB?ID=${id}&FileExtension=${ext}&FileName=${name}`;
const NTRS = (id) => `https://ntrs.nasa.gov/citations/${id}`;

/**
 * Documents. `match` is tested against a row's source text; `file` is a copy in docs/sources (its SHA-256 is read
 * from docs/sources/SHA256SUMS at emit time); `kind` is the value kind of the figures the document gives.
 */
export const DOCUMENTS = [
  { id: "faa-tcds-3a12", match: /TCDS 3A12/, title: "FAA Type Certificate Data Sheet 3A12, Revision 89 (15 September 2026)", file: "docs/sources/faa-tcds-3a12-rev89.pdf", url: "https://drs.faa.gov/api/content/alf/6570f548-f7a0-42dc-8bf5-d7941aee0fed", note: "the URL needs the guest cookie https://drs.faa.gov/guest/login sets", kind: "MEASURED" },
  { id: "c172p-poh-ntsb-40478291", match: /40478291/, title: "Cessna 172P Pilot's Operating Handbook pp. 1-4, 5-17 to 5-19 (figs. 5-7, 5-8, 5-9), as filed in NTSB docket item 40478291", file: "docs/sources/ntsb-docket-40478291-cessna-172p-poh-pp-1-4-5-17-5-19.pdf", note: "NTSB docket management system, item 40478291", kind: "MEASURED" },
  { id: "c172p-im-ntsb-40175286", match: /40175286/, title: "Cessna 1981 Model 172P Information Manual pp. ii (Performance - Specifications), 4-20, 4-21, as filed in NTSB docket item 40175286 (docket CHI02LA078)", file: "docs/sources/ntsb-docket-40175286-cessna-172p-information-manual-pp-ii-4-20-4-21.pdf", url: NTSB(40175286, ".PDF", "Cessna%20Information%20Manual-Master.PDF"), note: "the page says its figures are calculated values derived from flight tests", kind: "MEASURED" },
  { id: "c172p-poh-ntsb-7890077", match: /7890077/, title: "Cessna 172P Pilot's Operating Handbook pp. 3-4 (engine failure, forced landings) and 4-13 (magneto check), as filed in NTSB docket item 7890077 (docket WPR18LA034)", file: "docs/sources/ntsb-docket-7890077-cessna-172p-poh-pp-3-4-4-13.pdf", url: NTSB(7890077, "pdf", "Excerpts%20from%20Pilots%20Operating%20Handbook-Rel.pdf"), kind: "MEASURED" },
  { id: "c172p-poh-ntsb-40423206", match: /40423206/, title: "Cessna 172P Pilot's Operating Handbook pp. 3-16, 3-17 (rough engine, electrical malfunctions), as filed in NTSB docket item 40423206 (docket WPR14LA147)", file: "docs/sources/ntsb-docket-40423206-cessna-172p-poh-pp-3-16-3-17.pdf", url: NTSB(40423206, ".PDF", "Pilot%20Operating%20Handbook%20Excerpts-Master.PDF"), kind: "MEASURED" },
  { id: "c172p-poh-recalled", match: /\bPOH\b[^;]*recalled|POH \(recalled|recalled[^;]*POH/i, title: "Cessna 172P Pilot's Operating Handbook: the page cited was not obtained; the figure is from memory, unverified", kind: "MEASURED", recalled: true },
  { id: "c172p-handbook", match: /172P handbook p\. 4-14|handbook fig\. 1-1/, title: "Cessna 172P Pilot's Operating Handbook (page cited by the test; not kept in this repository)", kind: "MEASURED" },
  { id: "faa-h-8083-25c", match: /PHAK|FAA-H-8083-25C/, title: "FAA-H-8083-25C, Pilot's Handbook of Aeronautical Knowledge", url: "https://www.faa.gov/regulations_policies/handbooks_manuals/aviation/faa-h-8083-25c.pdf", note: "fig. 11-24 does not name its airplane; it is the 2,400 lb, flaps 10 chart the 172P's handbook has", kind: "MEASURED" },
  { id: "faa-h-8083-3", match: /AFH|FAA-H-8083-3/, title: "FAA-H-8083-3, Airplane Flying Handbook", url: "https://www.faa.gov/sites/faa.gov/files/regulations_policies/handbooks_manuals/aviation/airplane_handbook/00_afh_full.pdf", kind: "MEASURED" },
  { id: "faa-h-8083-32b", match: /FAA-H-8083-32B/, title: "FAA-H-8083-32B, Aviation Maintenance Technician Handbook - Powerplant", url: "https://www.faa.gov/sites/faa.gov/files/03_amtp_ch1.pdf", kind: "MEASURED" },
  { id: "lycoming-60297-30", match: /Lycoming 60297-30/, title: "Lycoming O-320 Operator's Manual 60297-30 (three fuel-flow figures read as reference values; not kept here)", kind: "MEASURED" },
  { id: "gagg-farrar", match: /Gagg and Farrar/, title: "Gagg and Farrar, SAE paper 340096 (1934): P/P0 = (sigma - 0.117)/0.883, as commonly quoted (the paper was not obtained)", kind: "DERIVED" },
  { id: "naca-r-941", match: /NACA Report 941/, title: "NACA Report 941 (Weil and Sleeman, 1949), eq. 5 and fig. 10: tail effectiveness with power, 27 powered models", kind: "DERIVED" },
  { id: "naca-tn-4110", match: /NACA TN 4110|TN 4110/, title: "NACA TN 4110 (Smiley and Horne, 1958), mechanical properties of pneumatic tires", file: "docs/sources/naca-tn-4110-smiley-horne-1958.pdf", url: NTRS("19930084870"), kind: "DERIVED" },
  { id: "naca-tr-640", match: /NACA TR 640|TR 640/, title: "NACA TR 640 (Hartman and Biermann, 1938), full-scale propellers: C_T, C_P, static thrust", file: "docs/sources/naca-tr-640-hartman-biermann-1938.pdf", url: NTRS("19930091715"), kind: "MEASURED" },
  { id: "naca-tn-1044", match: /TN 1044/, title: "NACA TN 1044 (Spreiter and Steffen, 1946), maximum lift against Mach number", file: "docs/sources/naca-tn-1044-spreiter-steffen-1946.pdf", url: NTRS("19930084610"), kind: "MEASURED" },
  { id: "nasa-tm-80163", match: /TM-80163/, title: "NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated modes of a light high-wing single (airplane not named)", file: "docs/sources/nasa-tm-80163.pdf", kind: "MEASURED" },
  { id: "nasa-spin-19870007382", match: /19870007382/, title: "NASA light-airplane spin flight tests (NTRS 19870007382)", url: NTRS("19870007382"), kind: "MEASURED" },
  { id: "dryden-20190000875", match: /20190000875/, title: "Dryden turbulence model verification (NTRS 20190000875)", url: NTRS("20190000875"), kind: "DERIVED" },
  { id: "mil-f-8785c", match: /MIL-F-8785C/, title: "MIL-F-8785C turbulence intensities, through Moorhouse and Heffley (NTRS 19870012922)", url: NTRS("19870012922"), kind: "DERIVED" },
  { id: "roskam-recalled", match: /Roskam/, title: "Roskam, Airplane Flight Dynamics, Cessna 172 cruise table: RECALLED, UNVERIFIED (the book was not obtained)", kind: "DERIVED", recalled: true },
  { id: "etkin-reid", match: /Etkin and Reid/, title: "Etkin and Reid, Dynamics of Flight, 3rd ed. (not open; a textbook relation)", kind: "DERIVED" },
  { id: "chen-unverified", match: /Chen's static pull/, title: "A static pull test of a 172 (ZS-MWL) as cited in propeller.rs; UNVERIFIED here", kind: "MEASURED", recalled: true },
  { id: "faa-nasr", match: /FAA NASR/, title: "FAA National Airspace System Resources (NASR), 28-day subscription", url: "https://www.faa.gov/air_traffic/flight_info/aeronav/aero_data/NASR_Subscription/", kind: "MEASURED" },
  { id: "sr71-flight-manual", match: /T\.O\. SR-71A-1|T\.O\. sec/, title: "T.O. SR-71A-1, SR-71A Flight Manual (Issue E, 1986, change 2, 1989): a scan on archive.org, not authenticated, not redistributed", url: "https://archive.org/details/0003756-lockheed-sr-71-03", kind: "MEASURED" },
  { id: "nasa-tp-2002-210718", match: /TP-2002-210718|TP-2002 fig/, title: "Moes and Iliff, NASA/TP-2002-210718, SR-71 stability and control flight test results", url: NTRS("20020057965"), kind: "MEASURED" },
  { id: "nasa-tm-1998-206565", match: /TM-1998-206565/, title: "Moes et al., NASA/TM-1998-206565, LASRE SR-71 flight results", url: NTRS("19980217098"), kind: "MEASURED" },
  { id: "nasa-tm-104330", match: /TM-104330/, title: "Conners, NASA TM-104330, predicted performance of a thrust-enhanced SR-71", url: NTRS("19970019923"), kind: "DERIVED" },
  { id: "merlin-2009", match: /Merlin/, title: "Merlin, AIAA 2009-1522, Design and Development of the Blackbird (quotes the manual's range charts)", url: NTRS("20090007797"), kind: "MEASURED" },
  { id: "kloesel-20110013567", match: /20110013567/, title: "Kloesel, Ratnayake and Clark, SR-71 based trajectory modeling (J58 thrust)", url: NTRS("20110013567"), kind: "DERIVED" },
  { id: "yf12-cp001", match: /CP-001/, title: "NASA CP-001, YF-12 Experiments Symposium (YF-12, not SR-71)", url: NTRS("19770011063"), kind: "MEASURED" },
  { id: "yf12-19770011073", match: /19770011073/, title: "Albers and Olinger, YF-12 propulsion research (CP-001)", url: NTRS("19770011073"), kind: "MEASURED" },
  { id: "yf12-tp-1107", match: /TP-1107/, title: "Powers, NASA TP-1107, phugoid of a YF-12 at Mach 2.9 (YF-12, not SR-71)", url: NTRS("19780004157"), kind: "MEASURED" },
  { id: "kernel-analytic", match: /Kepler|vis-viva|Hohmann|Tsiolkovsky|Newton's second law|Euler's equations/, title: "Classical mechanics: an analytic result the integrator must reproduce", kind: "DERIVED" },
  { id: "ephem-api", match: /ephem API/, title: "The ephem API (JPL DE440), values recorded from it", url: "https://ephem.ivar.workers.dev/docs", kind: "DERIVED" },
  { id: "bennett-1982", match: /Bennett/, title: "Bennett (1982), The calculation of astronomical refraction in marine navigation, Journal of Navigation 35", kind: "DERIVED" },
  { id: "jpl-horizons", match: /JPL Horizons/, title: "JPL Horizons (DE441), the queries and replies kept in test/fixtures/almanac/horizons.json", url: "https://ssd.jpl.nasa.gov/horizons/", kind: "DERIVED" },
  { id: "gsfc-canon", match: /Five Millennium Canon/, title: "Espenak and Meeus, Five Millennium Canon of Solar and Lunar Eclipses (NASA GSFC), rows 1501-2700 kept in test/fixtures/almanac/gsfc.json", url: "https://eclipse.gsfc.nasa.gov/eclipse.html", kind: "DERIVED" },
  { id: "gsfc-eclipse", match: /NASA GSFC \(Espenak\)/, title: "NASA GSFC eclipse pages (Espenak): Besselian elements and path tables of 28 central eclipses, kept in test/fixtures/almanac/gsfc.json", url: "https://eclipse.gsfc.nasa.gov/eclipse.html", kind: "DERIVED" },
  { id: "usno-aa", match: /USNO Astronomical Applications/, title: "USNO Astronomical Applications API (rise, set, twilight, Moon phases, sidereal time), replies kept in test/fixtures/almanac/usno.json", url: "https://aa.usno.navy.mil/data/api", kind: "DERIVED" },
  { id: "schaefer-1990", match: /Schaefer 1990/, title: "Schaefer (1990), Telescopic limiting magnitudes, PASP 102, 212 (magnitude zero point)", kind: "DERIVED" },
  { id: "meeus-1998", match: /Meeus,|Meeus \(1998\)|Astronomical Algorithms/, title: "Meeus, Astronomical Algorithms, 2nd ed. (1998)", kind: "DERIVED" },
  { id: "archinal-2011", match: /Archinal/, title: "Archinal et al. (2011), Report of the IAU Working Group on Cartographic Coordinates and Rotational Elements: 2009", kind: "DERIVED" },
  { id: "bake-verify", match: /^bake\/verify\.py$/, title: "bake/verify.py: the baked world against independent records (the comment above each check names its record)", kind: "MEASURED" },
];

/**
 * The value kind of a row's reference when the source text says more than its document's kind. First match wins.
 * MEASURED: a measurement or a published figure from tests or surveys. DERIVED: computed from a law, a formula or a
 * model. CHOSEN: a criterion this project set. ILLUSTRATIVE: not data (no validation row should be).
 */
export const KIND_RULES = [
  { match: /CHOSEN|criterion|this test|in this test|experience:|what the model does/i, kind: "CHOSEN", basis: "the reference is a criterion this project chose, not a published figure" },
  { match: /definition of|standard relation|consistency|wind triangle|^statics|level statics|g \(slope|rule|scenario semantics|snapshot failed_systems|eq\.|eqs\.|equation|relation/i, kind: "DERIVED", basis: "the reference is computed from a stated relation" },
];

/** Subsystems by test function (Rust) or test name (node), with their scoreboard dimension. First match wins. */
export const SUBSYSTEMS = [
  { match: /atmosphere|altimeter|density_altitude|temperature_error/, subsystem: "Atmosphere and altimetry", dimension: "weather" },
  { match: /crosswind_gives|turbulence|gust|wind/, subsystem: "Wind and turbulence", dimension: "weather" },
  { match: /ground_effect/, subsystem: "Aerodynamics", dimension: "flight-dynamics" },
  { match: /stall|spin/, subsystem: "Stalls and spins", dimension: "flight-dynamics" },
  { match: /flap/, subsystem: "Flaps", dimension: "flight-dynamics" },
  { match: /engine|propeller_and_engine|carb|magneto|power/, subsystem: "Engine", dimension: "systems" },
  { match: /propeller|prop_/, subsystem: "Propeller", dimension: "systems" },
  { match: /landing|takeoff|take_off|climb|level_speed|glide|performance|cruise|range/, subsystem: "Performance", dimension: "flight-dynamics" },
  { match: /mode|short_period|phugoid|dutch|spiral|linear|tm_80163/, subsystem: "Dynamic modes", dimension: "flight-dynamics" },
  { match: /failure|failures|pitot|vacuum|alternator|fuel|electr|systems/, subsystem: "Systems and failures", dimension: "systems" },
  { match: /weight|balance|category|loading|cg/, subsystem: "Weight and balance", dimension: "aircraft" },
  { match: /ground|tyre|tire|brake|parked|nose_wheel|wheel|tail|roll_on|taxi/, subsystem: "Ground handling", dimension: "flight-dynamics" },
  { match: /aero|slipstream|derivative|tail|lift|drag/, subsystem: "Aerodynamics", dimension: "flight-dynamics" },
];

/** SR-71 rows by test function. */
export const SR71_SUBSYSTEMS = [
  { match: /atmosphere/, subsystem: "Atmosphere", dimension: "weather" },
  { match: /inlet|unstart|spike|engine|thrust|j58|afterburn/, subsystem: "Propulsion and inlets", dimension: "systems" },
  { match: /fuel|tank|cg|weight|mass/, subsystem: "Fuel and balance", dimension: "aircraft" },
  { match: /range|cruise|climb|takeoff|take_off|landing|performance|specific/, subsystem: "Performance", dimension: "flight-dynamics" },
  { match: /dutch|short_period|phugoid|mode|sas|stability|derivative|static_margin/, subsystem: "Stability and control", dimension: "flight-dynamics" },
  { match: /limit|load|structure/, subsystem: "Limits", dimension: "aircraft" },
];
