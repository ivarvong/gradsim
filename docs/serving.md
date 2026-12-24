# Serving the continental base

The continental base (web/lab/hero/data/fartravel.js, web/world/conus.js) reads one tile scheme from two layouts made by the same bake
(`python3 -I bake/pipeline.py conus`, bake/conus_pack.py). Nothing here is deployed by this repository; this note says
what a host must do. No account, key or secret is needed or recorded.

## The tile scheme

A geographic quadtree (plate carree, WGS-84 latitude and longitude): level z has 2^(z+1) x 2^z tiles of 180 / 2^z
degrees; x counts east from 180 W, y south from 90 N (world/tiles.js, bake/tiles.py). Imagery tiles are 256 px (240
content + 8 px gutter each side), terrain tiles 65 x 65 posts (24-bit heights in lossless WebP RGB, h = v / 4 - 1000 m
above the ellipsoid), night tiles 128 px grey (4 px gutter). Over the conterminous US a texel's east-west size is 0.912
(24.5 N) to 0.653 (49.4 N) of its north-south size (README, "Tile scheme", for the comparison with Web Mercator).

## Layout 1: the published copy (`web/world/conus/`)

For a static host that publishes a limited number of files. Per layer (per month for colour):

| File | Content | Cache |
|---|---|---|
| `manifest.json` | depths, index file names and hashes, encodings, sources and terms, geoid grid, seams, physics tile | short (e.g. `max-age=300`): the one mutable name |
| `world.json` | the base-only place's region manifest (regions.json `conus`) | short |
| `<layer>.index.<sha12>.json` | every published level's tiles: `[sha16, min, max, pack, offset, length]` | `immutable, max-age=31536000` |
| `<layer>/p<n>.<sha12>.webp` | whole WebP tiles end to end, about 1.5 MB a pack; levels 0-3 (+4) share the first pack | `immutable, max-age=31536000` |
| `conus-<step>s-<sha12>.simtile.bin` | SIMTILE1 heights (the 180" physics tile; the base-only place's 600" tile) | `immutable, max-age=31536000` |

The page fetches a pack once (an HTTP range request is not needed; the pack is cached whole, world/stream.js
createByteCache, bounded per tier) and slices tiles out of it by offset and length; each tile's SHA-256 (first 16 hex
digits) is checked against the index before it is decoded. A text-only host gets the binary physics tiles wrapped in
base64 JSON by `bake/pack_text.py` (the packs are already `.webp`).

## Layout 2: a tile host (`?tiles=<base URL>`)

For a host that serves any path (an object store behind a CDN). The pipeline's tree (`bake/inputs/conus-tree/`, not in
git) is uploaded as it is:

| Path | Content | Cache |
|---|---|---|
| `tree.json` | levels and input fingerprints per layer | short |
| `<layer>/<z>/index.<sha12>.json` | the level's tiles `{ "x/y": [sha16, min, max] }` (the published manifest names these files) | `immutable` |
| `<layer>/<z>/<x>/<y>.<sha12>.webp` | one tile | `immutable` |

`?tiles=<URL>` makes the page read every level from the host, down to the host's depth (`manifest.json`
`layers.*.host_depth`); the published copy's manifest still says which index files to trust. The host must send
`Access-Control-Allow-Origin` for the page's origin (the tiles are fetched with `fetch`), `Content-Type: image/webp` for
tiles and `application/json` for indexes; it should answer 404 (not an HTML page) for a missing tile, which the page then
treats as absent (it draws the parent).

## What a Worker or R2 front would need (not built)

- A bucket holding the tree, public read; object names are content-addressed, so uploads never overwrite.
- A Worker (or the CDN's rules) adding the cache headers above by path pattern (`*.webp`, `index.*.json` immutable;
  `manifest.json`, `tree.json` short) and the CORS header; no other logic. Range requests are not used.
- Optional: a Worker that serves a pack's tile by `(pack, offset, length)` would let the published copy's packs live in
  the same bucket; the page does not need it.
- Compression: WebP tiles are sent as they are (no gzip); JSON indexes compress about 3:1 with gzip or brotli.

## Sizes

Per level, bytes of the tree's tiles (the tile host's layout; bake of 2026-11-28; the full table with every layer is
printed by `bake/conus_pack.py` into `manifest.json` `layers.*.tiles` and `published_bytes`):

| Layer | Level | Tile size | Tiles | Bytes |
|---|---|---|---|---|
| terrain | 0 | 180 deg, 313.09 km a post (north-south) | 2 | 9,624 |
| terrain | 1 | 90 deg, 156.54 km a post (north-south) | 8 | 33,024 |
| terrain | 2 | 45 deg, 78.27 km a post (north-south) | 32 | 111,306 |
| terrain | 3 | 22.5 deg, 39.14 km a post (north-south) | 12 | 43,134 |
| terrain | 4 | 11.25 deg, 19.57 km a post (north-south) | 28 | 93,728 |
| terrain | 5 | 5.625 deg, 9.78 km a post (north-south) | 98 | 315,388 |
| terrain | 6 | 2.8125 deg, 4.89 km a post (north-south) | 392 | 1,144,886 |
| terrain | 7 | 1.40625 deg, 2.45 km a post (north-south) | 1568 | 4,170,448 |
| color/11 | 0 | 180 deg, 83.49 km a pixel (north-south) | 2 | 13,866 |
| color/11 | 1 | 90 deg, 41.74 km a pixel (north-south) | 8 | 41,738 |
| color/11 | 2 | 45 deg, 20.87 km a pixel (north-south) | 32 | 128,788 |
| color/11 | 3 | 22.5 deg, 10.44 km a pixel (north-south) | 12 | 50,834 |
| color/11 | 4 | 11.25 deg, 5.22 km a pixel (north-south) | 28 | 162,044 |
| color/11 | 5 | 5.625 deg, 2.61 km a pixel (north-south) | 98 | 587,022 |
| color/11 | 6 | 2.8125 deg, 1.30 km a pixel (north-south) | 392 | 2,075,176 |
| color/11 | 7 | 1.40625 deg, 0.65 km a pixel (north-south) | 1568 | 6,780,046 |
| color/12 | 0 | 180 deg, 83.49 km a pixel (north-south) | 2 | 14,150 |
| color/12 | 1 | 90 deg, 41.74 km a pixel (north-south) | 8 | 42,840 |
| color/12 | 2 | 45 deg, 20.87 km a pixel (north-south) | 32 | 133,034 |
| color/12 | 3 | 22.5 deg, 10.44 km a pixel (north-south) | 12 | 59,304 |
| color/12 | 4 | 11.25 deg, 5.22 km a pixel (north-south) | 28 | 190,934 |
| color/12 | 5 | 5.625 deg, 2.61 km a pixel (north-south) | 98 | 676,382 |
| color/01 | 0 | 180 deg, 83.49 km a pixel (north-south) | 2 | 14,286 |
| color/01 | 1 | 90 deg, 41.74 km a pixel (north-south) | 8 | 43,394 |
| color/01 | 2 | 45 deg, 20.87 km a pixel (north-south) | 32 | 135,408 |
| color/01 | 3 | 22.5 deg, 10.44 km a pixel (north-south) | 12 | 62,722 |
| color/01 | 4 | 11.25 deg, 5.22 km a pixel (north-south) | 28 | 200,436 |
| night | 0 | 180 deg, 166.98 km a pixel (north-south) | 2 | 468 |
| night | 1 | 90 deg, 83.49 km a pixel (north-south) | 8 | 1,774 |
| night | 2 | 45 deg, 41.74 km a pixel (north-south) | 32 | 6,358 |
| night | 3 | 22.5 deg, 20.87 km a pixel (north-south) | 12 | 13,014 |
| night | 4 | 11.25 deg, 10.44 km a pixel (north-south) | 28 | 42,874 |
| night | 5 | 5.625 deg, 5.22 km a pixel (north-south) | 98 | 139,462 |
| night | 6 | 2.8125 deg, 2.61 km a pixel (north-south) | 392 | 474,456 |
| night | 7 | 1.40625 deg, 1.30 km a pixel (north-south) | 1568 | 1,746,898 |

Colour months 02-10 are like 01 (levels 0-4, 0.29-0.46 MB each). The tree's physics tile `conus-30s-3e66b03dbd2d.simtile.bin` (30", SIMTILE1) is 44,278,812 bytes.


The published copy (`--publish terrain:7,night:6,color11:7,color12:5,color*:4 --physics-publish 180`) is 48 files,
23,065,561 bytes: terrain 5,921,538 (6 packs), November colour 9,839,514 (9 packs), December 1,116,644, each other month
0.29-0.46 MB (one pack each), night 678,406, indexes, manifest and place manifest 0.36 MB, the 180" physics tile 1,326,812 and the
place's 600" tile 210,060. In the text-only packaging (`bake/pack_text.py`) the two tiles are base64 JSON (about a third
larger). With the Beale region (`web/world/kbab/`, its photo tiles in seven packs) the site grows from 169 files and
75,346,421 bytes to 239 files and 109,622,797 bytes (+34.3 MB), measured on the packaging of 2026-11-28.
