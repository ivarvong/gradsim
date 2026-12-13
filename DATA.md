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
| Sky per-channel coefficients (hero `shaders/common.js` medium(): Rayleigh and ozone per sRGB channel) | fitted offline to a spectral model built from the tables in E. Bruneton, precomputed_atmospheric_scattering `atmosphere/demo/demo.cc` (ASTM G-173 solar spectrum binned; Serdyuchenko et al. 2014 ozone cross sections at 233 K, binned) and the CIE 1931 2 degree observer (via the colour-science package); only the six fitted numbers are in the repository (the fit: lead notebook `spec/fit2.py`) | BSD-3-Clause (Bruneton demo); ASTM G-173 and the ozone data are published reference spectra; CIE 1931 CMFs freely usable |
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
| `world/roofmat-6ec16af26dcd` (+ `world/roofmat.json`): per-roof material class, confidence, median RGB/NIR, texture, condition; 8-byte records 1:1 with `roofs.bin` (renderer: buildings-data.js loadRoofMat) | 0.7 MB | USDA NAIP 2024/2025 4-band 0.6 m quarter-quads (public domain; Planetary Computer STAC, ids in the manifest), USA Structures footprints via SIMBLD1 (U.S. Government Works), 3DEP lidar roof refit (public domain). Rules tuned on 144 parts labelled by eye; blind 41/58 (71 %); solar never emitted | `nice -n 15 python -I bake/world_roofs_naip.py bake web/world <gradsim-data> <gradsim-data>/world` |
| `baked/infra-*.json` (in git) | small | TIGER/Line roads and rail, FAA NASR | `python bake/world_infra.py --south 40.95 --west -73.85 --north 41.20 --east -73.60 --states NY,CT` |

`world/ground.json` and `world/materials.json` name the live product; a rebake writes a new hashed directory and
moves the pointer.

| `baked/parking-*.png` + `parking-*.json` (in git; pointer `parking.json`): 3,106 parking lots (frame, stall pitch) and their 308,102 stalls (painted, accessible, access aisle, wear, oil) | 3.5 MB | derived: the material map above, TIGER roads/streets, USA Structures, FAA airport pavement, NAIP 0.6 m (lot direction), USGS 3DEP lidar (AWS `usgs-lidar-public`, NY_FEMAR2_Central_B1_2018 and CT_Statewide_B1_2016: roofs the footprints miss); stall geometry from US practice (90-degree stalls, 2.74 m pitch, 5.5 m depth, 7 m aisle) and the ADA 2010 Standards (208, 502: accessible stall counts, access aisles; public domain, US DOJ) | `nice python -I bake/world_parking.py web/world <gradsim-data> --lib <laspy dir> --lib <lazrs dir>` |
| `baked/apron-naip-*.png` (in git, 0.7 MB) + `apron-naip.json`: the airport pavement as the photograph shows it (concrete or asphalt per 1 m, tone, slab-joint grids per FAA polygon, stands where aircraft stood, yellow apron lines) | 0.7 MB | NAIP 2024 0.6 m 4-band (ny_m_4107359_nw/sw, 2024-07-02), FAA Airport Mapping polygons (bake/airport.py) | `nice python -I bake/world_apron.py <gradsim-data> web/world web/lab/hero/world/baked` |
| `baked/water-naip-*.png` (in git, 1.3 MB) + `water-naip.json`: land evidence inside the NHD water mask | 1.3 MB | NAIP 2024 4-band (dec4 2.4 m), NHD bounds | `python -I bake/world_water_naip.py <gradsim-data> web/world web/lab/hero/world/baked` |

No stall- or lot-level dataset with a usable licence covers the region: Westchester County's planimetric parking-lot
layer (2023) publishes no licence (a credit line only), OpenStreetMap is ODbL, and no federal product maps stalls, so
the lots and stalls are inferred (bake/world_parking.py says how).

**Where the page finds the out-of-git products.** The world module reads them from one base URL: `opts.worldData`
given to `createHeroRenderer` (passed to the parts as `shared.data`), else `web/lab/hero/world/data/` beside the module.
In a working copy that path is a symlink, `ln -s <gradsim-data>/world web/lab/hero/world/data` (and
`<gradsim-data>/world/ground -> ../ground`). Without it the page still runs: the ground falls back to the in-git WebP
imagery with no material map, roofs keep the wide product's forms; nothing 404s except `ground.json`/`roofs.json`.
**Hosting for a deploy (not set up; no Cloudflare resource was created):** 1.12 GB in 18,603 files (16,405 KTX2 photo
tiles, 2,194 material PNGs, 2 roof files, 4 pointer JSONs; the largest file is under 1 MB). That is over the 20,000-file
budget of one Workers static-assets version once the site's own files are counted, so it needs either (a) an R2
bucket (or any static host with CORS) mapped to one URL and given to the page as `worldData`, or (b) the pyramids
packed into a few hundred <= 25 MiB bundles with a byte-range index and a bundle reader in `world/ground-tiles.js`.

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
