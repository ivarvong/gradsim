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
| Aerial imagery (in the repository: the fallback) | USDA National Agriculture Imagery Program (NAIP), NY 2019 and CT 2023, through USGS The National Map | public domain |
| Aerial imagery, 0.6 m (the ground pyramid, hosted outside the repository) | USDA NAIP, 4 bands, 0.6 m: New York 2024 (flown 2 July and 13 September 2024) and, in New York's hole east of 73.6236 W, Connecticut 2025 (4 July 2025); cloud-optimised GeoTIFF quarter-quads from Microsoft Planetary Computer (STAC collection `naip`, anonymous) | public domain; the files' own tag: "Imagery has been placed in the public domain ... Please credit 'NAIP imagery provided by USDA Farm Service Agency'" |
| Haze reference for that pyramid (no pixel of it is shipped: only a 250 m grid of dark-level offsets measured against it) | ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR annual composite (AWS Open Data `esa-worldcover-s2`) | CC BY 4.0: "(c) ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium" |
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

### The ground pyramid's photograph (`bake/ground_fetch.py`, `bake/ground_ref.py`, `bake/ground.py`)

- **What it is.** The most recent leaf-on NAIP: 25 quarter-quads cover the terrain tile (22 New York 2024, 3 Connecticut
  2025); 15 are baked at their full 0.6 m (73.8125-73.625 W, the tile's whole height), the rest from their 2.4 m
  overviews. Each quad's SHA-256 and size are in the pyramid's `bake.json`. New York 2021 is leaf-off and was not used.
- **What was done to it.** Resampled once to the tile's latitude-longitude grid (bicubic, linear light); a gain and an
  offset per quad and band so that overlapping quads agree (1.4 % left at worst, from 11.4 %); a haze offset on a
  250 m grid, measured against the Sentinel-2 composite's dark level; one gain per band over the whole mosaic so that
  its mean equals the repository's imagery (the albedo scale and the seam to the continental base were set against
  that); parked aircraft, vehicles and taxiway lines inpainted off the FAA taxiway and apron polygons, as before.
  Nothing else: no sharpening, no shadow removal.
- **The light in it is the photograph's, not the simulator's.** NAIP records the date of a flight, not the time
  (the catalogue's 16:00Z is a placeholder). Shadows in the New York frames fall to the north-west: a morning Sun
  in the south-east [seen in the frames; the azimuth was not measured]. Under the simulator's Sun at any other
  hour the photographed shadows of trees and buildings point the wrong way, and at night they are still there.
  The shader lifts photographed shadow a little (`layers/terrain.js`); it does not remove it.
- **It is not reflectance.** NAIP pixels are display values. The mean is set (0.10 albedo after the page's scale);
  colour ratios are the camera's.
- **Trees and buildings are in the photograph** as flat images (and lean: NAIP is not a true orthophoto). The 3D
  trees and buildings stand on top of their own pictures.

### Licences this project accepts

Public domain, or permissive with attribution only (CC BY 4.0, CDLA-Permissive, the Copernicus Sentinel and DEM
licences). Nothing share-alike (ODbL, CC BY-SA) and nothing non-commercial. **OpenStreetMap (ODbL) is not used
anywhere**: no bake script reads it and no product derives from it (roads are Census TIGER, buildings USA Structures,
water NHD). If it ever were, ODbL would require attribution and that any database derived from it be offered under
ODbL too.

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

- `basis_transcoder.js`, `basis_transcoder.wasm`: the Basis Universal transcoder (github.com/BinomialLLC/basis_universal,
  tag `v2_50`, `webgl/transcoder/build/`), **Apache-2.0** (`web/vendor/basis-LICENSE.txt`), unmodified. It turns the
  ground pyramid's KTX2 tiles into the GPU's own block format, in a worker, and is fetched only when a pyramid is
  configured. It is the one vendored module that is not MIT: Apache-2.0 is permissive (no copyleft; keep the licence
  and notices), but if the rule is MIT only, the alternative is to bake ASTC, BC7 and ETC2 tiles directly and ship
  no transcoder, at three times the storage. The bake-time encoder (`basisu`, same repository and licence) is a tool
  and is not distributed.

## No affiliation

gradsim is an independent project. It is not affiliated with, endorsed by or sponsored by Textron Aviation or Cessna,
Lockheed Martin, Lycoming Engines, or NASA. Product names are used only to identify the aircraft and engines modelled.
