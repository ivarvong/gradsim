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
| Sky per-channel coefficients (`web/lab/hero/shaders/common.js` medium(): Rayleigh and ozone per sRGB channel) | fitted offline to a spectral model built from the tables in E. Bruneton, precomputed_atmospheric_scattering `atmosphere/demo/demo.cc` (ASTM G-173 solar spectrum binned; Serdyuchenko et al. 2014 ozone cross sections at 233 K, binned) and the CIE 1931 2 degree observer (via the colour-science package); only the six fitted numbers are in the repository (the fit: lead notebook `spec/fit2.py`) | BSD-3-Clause (Bruneton demo); ASTM G-173 and the ozone data are published reference spectra; CIE 1931 CMFs freely usable |
| Terrain (regions) | USGS 3D Elevation Program (3DEP): 1/3", 1" and 1 m DEMs; NOAA NGS GEOID18 | public domain |
| Terrain (the country, `web/world/country/*.land.gz`, docs/country.md) | USGS 3DEP 1/3" DEM, averaged to 1" posts; heights of sea level from NOAA ETOPO 2022's EGM2008 geoid, shifted to GEOID18 near the regions | public domain; CC0 1.0 |
| Colour between the airports (`web/world/country/*.webp`) | Copernicus Sentinel-2 level 2A, 18 October 2024 about Westchester, elsewhere the clearest passes of September and October 2022 to 2024 (AWS Open Data `sentinel-cogs`) | free and open (Copernicus Sentinel data terms); credit **"contains modified Copernicus Sentinel data 2021 to 2024"** (shown in the page's About panel) |
| Woods, fields, towns and water between the regions (`web/world/country/*.cover.gz`) | ESA WorldCover 2021 v200, 10 m (AWS Open Data `esa-worldcover`), counted to an arc second | CC BY 4.0; credit **"© ESA WorldCover project / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium"** (shown in the page's About panel) |
| Roads between the regions (`web/world/country/*.roads.gz`) | USGS National Transportation Dataset (The National Map, by state), whose lines are the Census Bureau's TIGER/Line | public domain |
| Runways between the regions (`web/world/country/airports-*.json`) | USGS National Transportation Dataset, airport runway polygons (from the FAA) | public domain |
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
| Stars | Yale Bright Star Catalogue, 5th ed., from NASA HEASARC | distributed for scientific research; no licence granted (see "Stars: what may be ingested") |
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

## The almanac (`web/almanac/`, `web/world/de440/`, `web/world/eclipses/`, `test/fixtures/almanac/`)

Code under `web/almanac/` is MIT and written for this repository. The data it uses and the references it is tested
against (`docs/almanac.md` has the design and the results):

| Data | Source | Terms | Where |
|---|---|---|---|
| Planetary and lunar ephemeris 1550-2650 | NASA JPL DE440, `linux_p1550p2650.440` (102,272,352 bytes, SHA-256 `29915576...ad062`), ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/ | US-government work, public domain | manifest `web/world/de440/manifest.json` (`base` `/blobs/de440/`); 188 sample blocks (1.5 MB) in `test/fixtures/almanac/de440-sample/`; the 785 shards are not in git (uploaded with `scripts/upload-de440.mjs`) |
| Earth orientation (UT1-UTC, polar motion) 1973-2027 | USNO/IERS Rapid Service `finals2000A.all` (maia.usno.navy.mil) | US-government work, public domain | `web/almanac/data/eop.js` (SHA-256 and Last-Modified in its header) |
| Leap seconds | IERS Bulletin C | public facts | `web/almanac/time.js` |
| Delta T outside the EOP era | Espenak & Meeus polynomials, NASA GSFC (eclipse.gsfc.nasa.gov/SEcat5/deltatpoly.html) | published formulas, cited | `web/almanac/time.js` |
| Reference positions (tests only) | JPL Horizons API, 72 queries, URLs kept | US-government service, public | `test/fixtures/almanac/horizons.json` |
| Eclipse references (tests only) | NASA GSFC, Five Millennium Canons and Besselian-element and path pages, "Eclipse Predictions by Fred Espenak, NASA's GSFC" | NASA web content; credit as the site asks | `test/fixtures/almanac/gsfc.json` |
| Rise/set, phases, sidereal time, local eclipse circumstances (tests only) | US Naval Observatory Astronomical Applications API (aa.usno.navy.mil/api) | US-government work, public domain | `test/fixtures/almanac/usno.json` |
| Eclipse catalogue 1550-2650 | computed here from DE440 (`bake/almanac/eclipse_catalogue.mjs`) | ours, MIT | `web/world/eclipses/` (1.1 MB index, 9.7 MB paths) |
| Photometric constants | Bessell, Castelli & Plez 1998; Schaefer 1990; Mallama & Hilton 2018; Allen 1976; Leinert et al. 1998; Benn & Ellison 1998; Ballesteros 2012; Buratti et al. 1996 | published values and formulas, cited in `web/almanac/nightsky.js` | code constants |
| Star-place check (tests only) | Meeus, *Astronomical Algorithms* (1998), examples 21.b and 23.a: one star's published numbers | cited figures | `test/almanac-stars.test.mjs` |

Stellarium and Celestia (GPL) were not used as a source of code or data, nor run as a benchmark.

## Stars: what may be ingested

- **Yale Bright Star Catalogue, 5th revised ed.** (Hoffleit & Warren 1991), as now used. Its distributor, NASA
  HEASARC (heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html), says it "provides this catalog as a resource to
  the astronomical community solely for the purposes of scientific research", that it "does not own the copyright"
  and so does not control licensing for commercial use, and that Yale University Observatory "and/or the authors"
  may still retain the copyright on the 5th edition (the printed 4th edition is Yale's). CDS VizieR, the other
  distributor, describes its catalogues as "essentially dedicated to a scientific usage" and says "the commercial
  usage of the data is subject to rules depending of the origin". **Finding:** no open licence is granted by anyone;
  the 9,110 positions and magnitudes are facts measured over a century and the edition is a NASA-funded compilation
  distributed by NASA, which is why the project has used it; but "public" in the table above is the distributor's
  scientific-use statement, not a licence. A strictly open replacement for the bright stars is the Hipparcos-free
  route below. This is a call for the owner.
- **Gaia, Hipparcos, Tycho-2: not to be ingested.** ESA: "Gaia data are distributed under the CC BY-NC 3.0 IGO
  license" (cosmos.esa.int/web/gaia-users/license), and "Data hosted in the ESA Space Science Archives are distributed
  under the CC BY-NC 3.0 IGO licence. ... Prior to any commercial use by the User of any Data or Data Product, ... a
  detailed request for authorisation/licence shall be made" (cosmos.esa.int/web/esdc/terms-and-conditions), which
  covers Hipparcos and Tycho in the ESA archives. Non-commercial is not open data under this project's rule.

## A deeper star field and the Milky Way: the open route (proposed, not ingested)

- **Stars to about V = 16: UCAC4** (Zacharias et al. 2013, US Naval Observatory): produced by a US-government
  agency, 113 million stars with proper motions from USNO's own CCD astrometry. Two things to check before ingesting,
  not yet checked: its reductions use Tycho-2/Hipparcos stars as the reference frame (a dependence, not a copy of
  those rows), and its B, V, g, r, i magnitudes come from APASS (AAVSO), whose own terms need reading.
- **Milky Way panorama: NASA SVS "Deep Star Maps 2020"** (svs.gsfc.nasa.gov/4851): plate carree up to 64K, celestial or
  galactic, OpenEXR. SVS: "All of our content is in the public domain (unless otherwise noted)" (svs.gsfc.nasa.gov/help).
  Credit: "NASA/Goddard Space Flight Center Scientific Visualization Studio. Gaia DR2: ESA/Gaia/DPAC". Caveat for the
  owner: the map is built from Hipparcos-2, Tycho-2 and Gaia DR2 (CC BY-NC); SVS states the product is public domain
  and names no exception, but a derived image of NC data is the one judgement here. The separate "Milky Way
  background" layer of the same release is the safer piece (diffuse light, no catalogue stars).
- **Low-resolution, unambiguous alternative: COBE/DIRBE** all-sky maps (NASA LAMBDA, lambda.gsfc.nasa.gov),
  US-government data, open with acknowledgement; about 0.7 degree resolution in the near infrared, enough for the
  galaxy's band at naked-eye scale.
- Not open: the Mellinger panorama (all rights reserved); ESO's panorama is CC BY 4.0 ("ESO/S. Brunier"), open but
  attribution-bound and not a US-government source.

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
  Photographed shadow is not removed.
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
  172P Pilot's Operating Handbook are not copied from it: the handbook has no official public host. Pages of 172P
  handbooks filed as exhibits in NTSB accident dockets (public records, kept in `docs/sources/` with their SHA-256)
  give the performance tables, the 1981 Information Manual's specifications page and the emergency and run-up
  procedures the validation cites by page. Handbook values not found in a docket are labelled "(recalled)", from
  memory and unverified; gradsim.com/validation lists them ("Recalled only"). The
  airframe geometry is built in code (`bake/aircraft.py`), not taken from a commercial model.
  The detailed model's side view, tail and windows are measured on NASA's public-domain laser scan, photograph and three-view of
  real 172s (NTRS 20170001234, 20170007187, 20160005895, 19820008195; `docs/c172-photogrammetry.md`). No photograph or drawing is stored; the
  measured points are in `test/fixtures/c172-nasa.json`.
- **Lycoming O-320 engine.** The engine's power is a derived model (README, "The Cessna 172P", and
  `core/src/c172/engine.rs`): the 160 hp at 2700 rpm rating from the TCDS, NACA Reports 108 and 189 (NASA NTRS), the
  FAA Aviation Maintenance Technician Handbook - Powerplant (FAA-H-8083-32B), and Gagg and Farrar's altitude relation
  as a check. No chart or table from Lycoming's operator's manual is reproduced; three published fuel-flow figures and
  the engine's specification (displacement, compression) are cited as reference values.
- **SR-71A.** Numbers come from NASA technical reports (NTRS) and the *SR-71A-1 Flight Manual*, a declassified USAF
  document. The copy used is a scan on archive.org (marked Public Domain Mark 1.0), used only for numeric reference
  (dimensions, capacities, limits, procedures); it is not redistributed here. Proportions not in the manual were read
  from NASA photographs (NASA Image and Video Library; NASA media guidelines). The aircraft is built in code.
  It is one airframe inside and out, 61-7976 (National Museum of the U.S. Air Force, Dayton), measured
  from photographs by the museum and Lyle Jansma, James St. John, Clemens Vasters, Valder137, Dsdugan and Judson McCranie: [docs/sr71-photogrammetry.md](docs/sr71-photogrammetry.md) lists each with its author and licence, the method, the
  errors and what no photograph shows. **No photograph and none of its pixels is in this repository**; only numbers read from them are.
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

## Jackson Hole

The KJAC region uses USGS 3DEP terrain sampled at one arcsecond, GEOID18, FAA NASR airport and runway records and USDA NAIP imagery from Wyoming flown in July 2022. The [manifest](web/world/kjac/world.json) records the hashes and the measured 3.15 m imagery offset at the runway 19 end. The region was baked with `python bake/pipeline.py region KJAC --cycle 26_Nov_2026 --size 0.34 --skip-surroundings`. Vector surroundings and detailed airport pavement polygons were unavailable. Runway geometry comes from NASR.

The simulated final uses the [FAA NASR ILS records](https://nfdc.faa.gov/webContent/28DaySub/extra/26_Nov_2026_ILS_CSV.zip) and [FAA ILS Z or LOC Z RWY 19 chart, cycle 2612](https://aeronav.faa.gov/d-tpp/2612/00504IZLZ19.PDF). The localizer course width is estimated at six degrees. The model applies a right-side sector restriction. The 50 ft ILS crossing height and the 53 ft visual crossing height are separate references. The exercise covers the final segment only. These are fixed simulation inputs for education and experimentation, unsuitable for navigation.

## New York (`web/world/nyc/`, `bake/city*.py`, `bake/nyc_*.py`)

| Data | Source | Terms |
|---|---|---|
| Buildings (`skyline-*.simsky.bin`), far shadows (`cityheight-*`), street-level sky (`citysky-*`), trees (`objects-*`, `canopy-*`), roofs and streets in the ground picture's light and dark | 2017 New York City Topobathymetric Lidar (New York City Office of Technology and Innovation, flown 3 May to 26 July 2017), as NOAA's Office for Coastal Management distributes it on AWS Open Data | public domain |
| Which cells belong to which building; New Jersey's buildings | FEMA / ORNL USA Structures, NGA 2013 outlines and heights | US Government work |
| The ground picture's colour (`imagery-*`) | USDA NAIP natural colour; over the New Jersey shore the New Jersey 2025 High Resolution Orthophotography. **Source: NJ Office of Information Technology, Office of GIS.** It was resampled, colour-matched and joined with the lidar's intensity (`bake/nyc_ground.py`): a derivative product, not NJOIT's own data | NAIP: US Government work. New Jersey: free for public and commercial use with that credit, derivatives named as such |
| Streets, highways and their widths (`streetkind-*`) | US Census Bureau TIGER/Line 2025; widths measured on the lidar | public domain |
| Known towers (`bake/nyc_towers.json`): heights, years, setbacks, what they are clad in, and the 127 that stand there since the lidar was flown or lie beyond its edge | written by hand from published facts; each entry names its source. Places come from the lidar, or from the lot on it, and were checked on photographs | facts; no geometry was copied |
| The great bridges (`bake/nyc_bridges.json`) | drawn from published dimensions (spans, tower heights, cable sags), placed on the lidar | facts |
| Windows, materials, lamps and traffic | inferred or CHOSEN, as `bake/city_style.py` and `web/lab/hero/world/city-streets.js` say, against the photographs below | |

The photographs that the pictures are judged by (`docs/city-picture.md`) are not in the repository. What is there of them is a measurement of each: the directions
of its edges in 8 pixel cells. OpenStreetMap ships nowhere here; some of the photographs' cameras were found with the help of its building outlines, and
some hand-made towers were then moved by a few metres to agree with what those cameras see. No outline or height of it is in any file of this repository.
