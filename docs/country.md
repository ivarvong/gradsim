# The country's ground

A Cessna's flight is over the ground of the lower 48 states, wherever that has been made: `core/src/country.rs` decides what the ground
is, `web/country.js` brings it, `bake/country*.py` make it.

**The rule.** The ground is a function of place and one name, the root of the index of all tiles. A step that needs a tile which is
not loaded is refused (`GroundWanted`) and flown when it is, so a flight never depends on the network: the same log over the same root
ends on the same bits in the page and in `core/target/release/replay <log> --country <index> <directory of tiles>`.

- **Tiles**: 0.25 degree squares, 901 by 901 posts an arc second apart, 0.1 m steps, ellipsoid heights with a geoid lattice (SIMTILE1, as a region's).
- **The index** (SIMLAND1): every square of land with its tile's fingerprint. Not listed: open water, at the geoid. Fingerprint 0: land not made yet; the
  continent's 3' tile is the ground there, and its fingerprint is then part of the ground's name.
- **Names**: every file is named by its content and cached for ever. `web/files.js` COUNTRY says which index a flight begins over. A new bake is a
  new index beside the old one: keep the old file and its tiles for as long as logs and links flown over it should replay.
- **What is here**: the squares around HPN, enough to fly to Danbury, Bridgeport, New Haven's edge or Teterboro. The rest is coarse.
- **Regions**: a checkride, a mission, the SR-71 and any flight whose link was saved over a region's own tile keep that tile.

What the page does with it: brings the squares around the airplane ahead of time, at low priority, and lets go of those behind; at most
25 stay in the page, the core holds what it was given within two squares. The start waits for one: the one the Cessna stands on.

**What is drawn.** Inside a baked region, the region. Two kilometres before its edge its roads, houses, water and photograph are let go of, and the land is a square a quarter of a
degree on a side about the airplane, made in a worker (`web/lab/hero/data/made.js`) from four files a cell and moved on every 5 km (`web/lab/hero/follow.js`):

| File | From | Gives |
|---|---|---|
| `.land.gz` | USGS 3DEP | the ground the wheels feel, drawn from the same posts |
| `.cover.gz` (`bake/country_cover.py`) | ESA WorldCover 2021 | a byte an arc second: the share under trees, and what the rest is. Woods tree by tree, fields, grass, lakes, where a town is |
| `.webp` (`bake/country_colour.py`) | Sentinel-2, 22 by 39 m | the ground's colour, here and out to 20 km (`data/near.js`) |
| `.roads.gz` (`bake/country_roads.py`) | USGS National Transportation Dataset | roads, drawn into the ground as wide as they are (`data/road-map.js`) |

Cells are numbered on the whole globe and a tree, a house or a road comes from its cell's number, so a move changes nothing but the far edge. The houses are not the
real ones: they stand along the real local roads where the cover says built-up (`data/houses.js`). Heights of woods, and how much of a wood is evergreen, are by region, chosen.
Everything is drawn on a flat chart true at its origin; the origin goes along every 40 km (`follow.js` moveOrigin), with the trees, clouds and airport on it. An airport is built when it is
18 km away (`world/country-airport.js`). Its runways are the USGS transport data's: where markings and lights are not known, basic markings are painted and no light is lit.
A phone keeps the picture about the aircraft whole in the texture that held the region's photograph (`web/lab/hero/near-tier.js`), and no layer for the country is made before a flight
leaves its region. Brush on open ground is made up, by the land cover (`data/made.js` BRUSH). The autopilot holds a height and a heading and looks at neither: ground ahead that it would
pass less than 500 ft over is said, and time goes back to the pilot's own pace (`web/cruise.js` risingGround).
Land and airports come in by the rules for short jobs ([lost graphics](lost-graphics.md)): between two whole frames, never while one is still going over in
pieces. A frame with something never drawn before (the first square, each airport) is not shown, and each of its pipelines draws in a job of its own; the
frames after a further square are shown and go over in pieces. What a frame may draw with is given back once the chip has caught up. A failure meanwhile is
reported as `at=land`. `scripts/cd/safari.py` looks at three places away from HPN, one of them in Utah, whose land comes from the other host.

Farther out the far field moves as it does for the SR-71 (`data/fartravel.js`). Where a square's files are missing the last square stays, and beyond it the far field alone.

**Where the files are.** The 30 squares around HPN come with the site. The other 754 of the route to the Pacific are on a host of their own, `https://gradsim-land.ivar.workers.dev/`,
public and kept for a year by every cache, since a file's name is its content ([land/README.md](../land/README.md): how they are made, checked and sent). `web/files.js` COUNTRY
has the two addresses and `web/country.js` landAt picks. The index and the lists come with the site, so a release says which files it wants.

**Starts**: `?mode=flight&airport=KDXR` begins at any airport of `airports-*.json` whose square has been made, at the end of its longest runway; the picture
counts its metres from the nearest region. Programs aboard read the runways of that region and of the field they started from, not the whole
country's: a table of 8,000 is more than a program can go through (docs/programs.md), so a way to ask for a field by name is still to be made.

**A long flight's log** is too long for its link. `web/flight-history.js` keeps it on the device, found again by the state in the link.

**By touch** (`web/airports.js`): Start, Another airport, and Going to, on the Flight sheet, list every field whose square has been made (identifier, name
where the file has one, town; the nearest first). Going to one puts its magnetic bearing, distance, time and fuel left there between the buttons
at the top, by the ground speed and fuel flow of the moment; standing still they are a plan at the crossing's mean and carry a "~".

**A long leg with no hands** (`web/cruise.js`): the Systems sheet, and the Q key, work the airplane's own autopilot (docs/systems-state.md), the only one the Cessna comes with: a heading, or the course to the field,
and a height it climbs or descends to and holds, giving way under 70 kt. Its knobs are turned as `set` lines of the log, only when something changes. Under it,
or any program that has the stick, time runs 2, 4 or 8 times as fast: more ticks a frame, the same ticks. It is back to 1 the moment a hand moves the
stick, the autopilot lets go, the airplane is under 1,000 ft over the ground, the ground ahead is late, the engine stops, 10 NM are left, or the flight is paused.

**Coming back.** Every three seconds of flying, and at every pause, hidden page and page left, the flight is kept on the device: the changes since the last time, then one
record with the instant, the hands and what the programs remember. The plain address then offers it: Go on with your flight, paused where it was, the same to the bit.
Lost at most: three seconds of the pilot's time (at 8 times, 24 of the flight's) when the page ends without a word, nothing otherwise. A flight whose device has no
room flies on and says so once. Safari deletes what a page has kept after seven days of its own use without a visit to the page: the offer is then gone, and only an
address of the flight (a tab still open at it, a copied link) opens it, at its instant and without its log.

**Fuel**: `set fuel.left 215` in the log (docs/systems-state.md); on the page, "Fill the tanks" in the SYS sheet, which says what the truck waits for until the propeller has stopped on the ground.

    python3 -I bake/country.py tiles <work> --cells cells.json      # made where missing, from USGS 3DEP
    python3 -I bake/country.py index <work> web/world/country       # country-<root>.simland; put its name in web/files.js
    python3 -I bake/country.py publish <work> web/world/country --cells cells.json
    python3 -I bake/country_cover.py <cover> --cells cells.json
    python3 -I bake/country_colour.py <pictures> --cells cells.json --pick 2022 2023 2024
    python3 -I bake/country_roads.py <roads> --cells cells.json --states TRAN_*_State_Shape.zip
    python3 -I bake/country_picture.py web/world/country --pictures <pictures> --cover <cover> --roads <roads>      # picture-<sum>.json; its name too in web/files.js
    node tools/cross-country/touch.mjs [leg]      # a leg on the page by pointer events alone, at a phone's size, nothing drawn
    node tools/cross-country/fields.mjs [KBKL]    # every airport of the route, or one, chosen by touch from the plain address
    node tools/cross-country/fly.mjs <work> <out> 1                 # a program flies a leg of tools/cross-country/route.json over them
