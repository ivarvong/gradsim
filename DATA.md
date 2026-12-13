# Data provenance and licences

The code in this repository is MIT-licensed (`LICENSE`). This file covers everything else: the baked world under
`web/world/`, the aircraft geometry under `web/aircraft/`, the vendored modules under `web/vendor/`, and the documents
the physics cites. README.md has the full detail for each product (dates, services, resolutions, checks); this is the
summary of where things come from and on what terms.

The rule the project keeps: **real public data only**. Every baked dataset is a US-government work or is published by
a US-government agency for unrestricted use. There is no OpenStreetMap data and no commercial data. New York State
orthoimagery was not used (its terms are a disclaimer, not a licence).

## The world (`web/world/`)

Works of the US Government are not subject to copyright in the United States (17 U.S.C. 105). The products below are
public domain or published for unrestricted use; credits are given as the publishers ask.

| Data | Source | Terms |
|---|---|---|
| Terrain (regions) | USGS 3D Elevation Program (3DEP): 1/3", 1" and 1 m DEMs; NOAA NGS GEOID18 | public domain |
| Trees and canopy | USGS 3DEP lidar point clouds (Entwine Point Tiles, AWS Open Data `usgs-lidar-public`) | public domain |
| Aerial imagery | USDA National Agriculture Imagery Program (NAIP), through USGS The National Map | public domain |
| Water | USGS National Hydrography Dataset (NHD) | public domain |
| Land cover | MRLC Annual NLCD (Collection 1.2, 2025) | public domain |
| Roads and streets | US Census Bureau TIGER/Line 2025 | public domain |
| Buildings | USA Structures, FEMA with Oak Ridge National Laboratory (ORNL) | US-government data, public |
| Airports | FAA NASR (runway ends, widths, markings, lighting codes); FAA Aeronautical Information Services Airport Mapping (runway, taxiway and apron outlines); FAA advisory circulars for marking and lighting geometry | public domain |
| Sun, Moon and planets | NASA JPL DE440 planetary ephemeris (through `@ephem/core`) | public domain |
| Stars | Yale Bright Star Catalogue, 5th ed., from NASA HEASARC | public |
| Relief and geoid (CONUS base) | NOAA NCEI ETOPO 2022 Global Relief Model (doi 10.25921/fd45-gt74) | NOAA: not subject to copyright in the US; CC0 1.0 |
| Colour by month (CONUS base) | NASA Blue Marble: Next Generation (Stockli et al. 2005) | NASA media guidelines; credit **"NASA Earth Observatory"** (shown in the page's About panel) |
| Night lights (CONUS base) | NASA Black Marble, VIIRS VNP46A2, through NASA GIBS | GIBS acknowledgement (in `web/world/conus/manifest.json`) |
| Water mask (CONUS base) | MODIS/SRTM MOD44W, through NASA GIBS | GIBS acknowledgement |

`bake/` rebuilds every product from these sources; `bake/verify.py` checks the result against independent facts.

### The hero renderer's world (`web/lab/hero/world/`)

Small bakes live in git under `web/lab/hero/world/baked/` (the ground class table, the TIGER/FAA infrastructure
index). Products over a few MB stay out of git in `gradsim-data` (reached through the `web/lab/hero/world/data`
symlink); each has a JSON manifest next to it (bounds, content hash, encoding) and is rebuilt by the command below.
All come from the sources in the table above; nothing from OpenStreetMap (ODbL) or any copyleft or stock asset.

| Product (gradsim-data) | Size | From | Rebuild |
|---|---|---|---|
| `ground/ground-42f71189f2b5` (+ `.json`): the 0.6 m ground photograph, 8-level KTX2 (ETC1S) pyramid, 16,405 tiles | 817 MB | NAIP 0.6 m 4-band quarter-quads | `python -I bake/ground_fetch.py web/world <data>`, then `python -I bake/ground.py web/world <data> --basisu <basisu>` (branch `ground-06m`) |
| `world/materials-1cd1f3e30c04` (+ `.json`): ground material ids, wetness and de-shadowed albedo tiles | 300 MB | NAIP RGB+NIR, NLCD, 3DEP lidar canopy, USA Structures, FAA pavement, TIGER | `python -I bake/world_materials.py web/world <data>` (stages `preview`, `sun`, full) |
| `world/roofs-22451be3359f` | 1 MB | 3DEP lidar point clouds over USA Structures footprints | `nice -n 15 python -I bake/world_buildings.py web/world <data>/world --lib <laspy dir>` |
| `baked/infra-*.json` (in git) | small | TIGER/Line roads and rail, FAA NASR | `python bake/world_infra.py --south 40.95 --west -73.85 --north 41.20 --east -73.60 --states NY,CT` |

`world/ground.json` and `world/materials.json` name the live product; a rebake writes a new hashed directory and
moves the pointer.

## Leaf optics and phenology (`web/lab/hero/veg/species.js`)

No data file is in the repository: the leaf colour constants (`K_CHL`, `K_CAR`, `K_ANTH`, `K_BROWN`, `LEAF_RS`,
`LEAF_R0`, `LEAF_T0`, `LEAF_KT`) are least-squares fits to measured leaf spectra integrated to linear sRGB (D65, CIE
1931 2-degree observer), and the autumn dates (`fall`) and curve shapes in `leafPigments` are fitted to or read from
the phenology records below. The scripts and the small derived tables are in the vegetation lab notebook
(`lab_notebook/gradsim-veg-2026-12-12/spectra/`). All retrieved 2026-12-12; licence pages checked on that date.

| Data | Source | Licence | Used for |
|---|---|---|---|
| NASA FFT Project leaf reflectance (Serbin & Townsend 2014) | [EcoSIS](https://ecosis.org/package/nasa-fft-project-leaf-reflectance-morphology-and-biochemistry-for-northern-temperate-forests) | CC-BY ([terms](https://opendefinition.org/licenses/cc-by/)) | 454 broadleaf leaf-clip spectra: summer reflectance |
| NASA FFT Project leaf transmittance | [EcoSIS](https://ecosis.org/package/nasa-fft-project-leaf-transmittance-morphology-and-biochemistry-for-northern-temperate-forests) | ODC-BY 1.0 ([terms](https://opendatacommons.org/licenses/by/1-0/)) | 278 integrating-sphere spectra: transmittance (`LEAF_KT`) |
| Seasonal fresh leaf spectra and traits, Blackhawk Island, WI (Chlus & Townsend) | [EcoSIS](https://ecosis.org/package/seasonal-fresh-leaf-spectra-and-traits--blackhawk-island--wi) | ODC PDDL 1.0 ([terms](https://opendatacommons.org/licenses/pddl/1-0/)) | 3,248 spectra May-Oct 2018 with chlorophyll a: summer, yellow and red states; chlorophyll left at full colour |
| Seasonal photosynthesis and leaf traits in scarlet oak (Burnett et al. 2019, doi 10.21232/ujBYNxhm) | [EcoSIS](https://ecosis.org/package/seasonal-measurements-of-photosynthesis-and-leaf-traits-in-scarlet-oak) | CC-BY | 48 spectra May-Oct (an oak at 40.9 N) |
| Intact- and ground-leaf litter spectra, Cedar Creek and Minneapolis (Kothari, Hobbie & Cavender-Bares 2024, doi 10.5061/dryad.hdr7sqvrk) | [EcoSIS](https://ecosis.org/package/intact--and-ground-leaf-litter-spectra-from-cedar-creek-and-minneapolis) | CC-BY | intact dead leaves: `K_BROWN`, dead-leaf colour |
| HF003 Phenology of Woody Species at Harvard Forest since 1990 (O'Keefe & VanScoy 2024, v.37) | [Harvard Forest Data Archive](https://harvardforest.fas.harvard.edu/exist/apps/datasets/showData.html?id=hf003) | CC0 1.0 ("released to the public under Creative Commons CC0 1.0 (No Rights Reserved)"; acknowledgement requested) | `hf003-04-fall.csv`, 2010-2024: autumn dates of six species |
| CIE 1931 colour-matching functions | Wyman, Sloan & Shirley 2013, JCGT 2(2), analytic multi-lobe fit (formulas from the paper) | facts (no CIE data file used: the CIE's files are CC BY-SA) | spectra to XYZ |
| D65 illuminant | published 10 nm table, Judd, MacAdam & Wyszecki 1964, JOSA 54:1031 | facts | the illuminant |

Published values cited, no data taken: Lee, O'Keefe, Holbrook & Feild 2003, Ecol. Res. 18:677-694 (pigment contents
through autumn, sun and shade); Anderson & Ryser 2015, Plants 4:505 (CC BY 4.0); Zahnd et al. 2023, Agric. For.
Meteorol., doi 10.1016/j.agrformet.2023.109340 (upper-crown senescence lead).

Not used, licence unclear or copyleft: LOPEX93 and ANGERS on EcoSIS ("Other (Open)", no terms); Wheeler, Levia &
Vargas autumn spectra and Yang, Tang & Mustard Harvard Forest spectra (no licence stated); the CABO herbarium sets,
the Dessain project and the 2018 Cedar Creek pressed leaves (CC BY-SA); the Cedar Creek FAB and oak savanna spectra
(GFDL); PROSPECT-D's coefficients (Feret et al. 2017: the article is under Elsevier's text-and-data-mining licence;
the authors' `prospect` R package is GPL-3, `prosail` GPL-3, `ccrtm` GPL >= 2).

## Aircraft and physics sources

- **Cessna 172P.** The FAA Type Certificate Data Sheet 3A12 (`docs/sources/faa-tcds-3a12-rev89.pdf`) is a US-government
  work, kept in the repository with its SHA-256 (`docs/sources/SHA256SUMS`, checked by `check.sh`). Figures from the
  172P Pilot's Operating Handbook are not copied from it: the handbook has no official public host, so the few
  handbook values the validation compares against are labelled "(recalled)", from memory and unverified. The
  airframe geometry is built in code (`bake/aircraft.py`), not taken from a commercial model.
- **Lycoming O-320 engine.** The engine's power is a derived model (README, "The Cessna 172P", and
  `core/src/c172/engine.rs`): the 160 hp at 2700 rpm rating from the TCDS, NACA Reports 108 and 189 (NASA NTRS), the
  FAA Aviation Maintenance Technician Handbook - Powerplant (FAA-H-8083-32B), and Gagg and Farrar's altitude relation
  as a check. No chart or table from Lycoming's operator's manual is reproduced; three published fuel-flow figures and
  the engine's specification (displacement, compression) are cited as reference values.
- **SR-71A.** Numbers come from NASA technical reports (NTRS) and the *SR-71A-1 Flight Manual*, a declassified USAF
  document. The copy used is a scan on archive.org (marked Public Domain Mark 1.0), used only for numeric reference
  (dimensions, capacities, limits, procedures); it is not redistributed here. Proportions not in the manual were read
  from NASA photographs (NASA Image and Video Library; NASA media guidelines). The aircraft is built in code.
- **FAA handbooks** (Pilot's Handbook of Aeronautical Knowledge, Airplane Flying Handbook, Powerplant Handbook) and
  **NASA/NACA reports** are US-government works.
- `oracle/ref.json` holds reference outputs computed by running JSBSim (`oracle/jsbsim_ref.py`) for comparison
  in tests; no JSBSim files are included.

## Vendored code (`web/vendor/`)

- `ephem-core.js`: `@ephem/core` (github.com/ivarvong/ephem), MIT, `web/vendor/ephem-LICENSE.txt`.
- `tape-host.js`: the Tape host (github.com/ivarvong/tape), MIT, `web/vendor/tape-LICENSE.txt`.

Both are bundled unmodified; `bake/vendor_ephem.sh` and `tape/build.sh` regenerate them.

## No affiliation

gradsim is an independent project. It is not affiliated with, endorsed by or sponsored by Textron Aviation or Cessna,
Lockheed Martin, Lycoming Engines, or NASA. Product names are used only to identify the aircraft and engines modelled.
