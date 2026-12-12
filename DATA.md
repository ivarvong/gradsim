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

## Real weather (`GET /wx`, `worker/wx.js`; `web/wx/`)

Fetched on demand and cached per station and hour; nothing is baked. Requests carry the User-Agent `wx-client/1.0`
and nothing else about the site or the reader.

- **METAR and TAF, last 29 days**: NOAA Aviation Weather Center Data API (aviationweather.gov/data/api), a US
  Government work.
- **METAR and TAF archive**: Iowa Environmental Mesonet, Iowa State University (mesonet.agron.iastate.edu). Its
  disclaimer: "in the public domain and may be used freely by anyone for any lawful purpose"; attribution appreciated.
- **Profiles**: NOAA NCEP GFS 0.25° through the NOMADS grib filter (US Government work), or radiosonde soundings from
  the IEM RAOB archive; the list of US radiosonde sites in `worker/wx.js` is from IEM's RAOB network list.
- **Methods cited in `web/wx/map.js`**: Lawrence (2005), BAMS 86, eq. 22 (LCL); FAA-H-8083-28B and AC 00-45H (METAR
  and TAF codes, test examples); UK CAA Safety Sense 14 (carburettor icing chart, digitised by eye).
- `test/fixtures/wx/` are small responses recorded once from those services for the tests.

## Vendored code (`web/vendor/`)

- `ephem-core.js`: `@ephem/core` (github.com/ivarvong/ephem), MIT, `web/vendor/ephem-LICENSE.txt`.
- `tape-host.js`: the Tape host (github.com/ivarvong/tape), MIT, `web/vendor/tape-LICENSE.txt`.

Both are bundled unmodified; `bake/vendor_ephem.sh` and `tape/build.sh` regenerate them.

## No affiliation

gradsim is an independent project. It is not affiliated with, endorsed by or sponsored by Textron Aviation or Cessna,
Lockheed Martin, Lycoming Engines, or NASA. Product names are used only to identify the aircraft and engines modelled.
