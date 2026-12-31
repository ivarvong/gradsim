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

**The picture** (`web/lab/hero/data/near.js`): outside the regions, two boxes half a degree on a side about the airplane, from the same tiles and a Sentinel-2
image, faded into each other as it moves (a phone has room for one: the next is written over it, the same posts where both reach); an airport is built when it is 18 km away (`world/country-airport.js`). Its runways are the USGS transport
data's: where markings and lights are not known, basic markings are painted and no light is lit.

**Starts**: `?mode=flight&airport=KDXR` begins at any airport of `airports-*.json` whose square has been made, at the end of its longest runway; the picture
counts its metres from the nearest region. Programs aboard read the runways of that region and of the field they started from, not the whole
country's: a table of 8,000 is more than a program can go through (docs/programs.md), so a way to ask for a field by name is still to be made.

**A long flight's log** is too long for its link. `web/flight-history.js` keeps it on the device, found again by the state in the link.

**Fuel**: `set fuel.left 215` in the log (docs/systems-state.md); on the page, "Fill the tanks" in the SYS sheet, which says what the truck waits for until the propeller has stopped on the ground.

    python3 -I bake/country.py tiles <work> --cells cells.json      # made where missing, from USGS 3DEP
    python3 -I bake/country.py index <work> web/world/country       # country-<root>.simland; put its name in web/files.js
    python3 -I bake/country.py publish <work> web/world/country --cells cells.json
    node tools/cross-country/fly.mjs <work> <out> 1                 # a program flies a leg of tools/cross-country/route.json over them
