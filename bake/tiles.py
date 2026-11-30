"""The one tile addressing scheme for the continental world: a geographic quadtree (equirectangular, WGS-84
latitude and longitude), the same in the bake and in the page (web/world/tiles.js mirrors this file; test/conus.test.mjs
checks both against each other through a table written by bake/verify.py).

Level z has 2^(z+1) x 2^z tiles of 180 / 2^z degrees: level 0 is the western and eastern hemispheres. Tile (z, x, y):
x eastwards from 180 W, y southwards from 90 N (the row order of GIBS's EPSG:4326 matrices and of most rasters), so
west = -180 + x s, north = 90 - y s with s = 180 / 2^z.

Why geographic and not a cube: every source here is a latitude-longitude grid (ETOPO 2022, Blue Marble, the GIBS
layers, NAIP as the regions bake it, the SIMTILE1 physics tiles), so a geographic tile is cut from a source without
resampling across projections, and a tile edge is a parallel or a meridian in every product. Its cost is that a tile
is narrower east-west than north-south by cos(latitude): over the conterminous US (24.5 to 49.4 N) a tile's aspect is
0.91 to 0.65 (a cube face's worst cell aspect is about 0.75 near its corners, and CONUS would straddle two or three
faces); its area per tile varies by the same factor (a quadrilateralised cube varies by under 1.4). The level of detail
uses the longer side, so the cost is at most 1 / 0.65 = 1.54 times the texels needed in the east-west direction at
49 N, and nothing at all at the equator. Figures: test/conus.test.mjs "distortion at CONUS latitudes".

Imagery and auxiliary tiles are 256 pixels with an 8-pixel gutter (240 cover the tile: the regional imagery's layout,
gfx/imagery.js). Terrain tiles are 65 x 65 posts on the tile's corners and edges (64 cells), so neighbours share their
edge posts exactly.
"""
import math

IMG, GUTTER = 256, 8
CONTENT = IMG - 2 * GUTTER
POSTS = 65


def size(z):
    return 180.0 / (1 << z)


def bounds(z, x, y):
    """(south, west, north, east) in degrees."""
    s = size(z)
    west = -180.0 + x * s
    north = 90.0 - y * s
    return north - s, west, north, west + s


def tile_at(z, lat, lon):
    s = size(z)
    x = min((1 << (z + 1)) - 1, max(0, int(math.floor((lon + 180.0) / s))))
    y = min((1 << z) - 1, max(0, int(math.floor((90.0 - lat) / s))))
    return x, y


def tiles_in(z, south, west, north, east):
    """Every tile of level z that overlaps the box (edges touching do not count)."""
    s = size(z)
    x0 = int(math.floor((west + 180.0) / s + 1e-9)); x1 = int(math.ceil((east + 180.0) / s - 1e-9))
    y0 = int(math.floor((90.0 - north) / s + 1e-9)); y1 = int(math.ceil((90.0 - south) / s - 1e-9))
    for y in range(max(0, y0), min(1 << z, y1)):
        for x in range(max(0, x0), min(1 << (z + 1), x1)):
            yield x, y


def pixel_grid(z, x, y, n=IMG, gutter=GUTTER):
    """Latitude and longitude of the centres of an n x n image's pixels (row 0 north), gutter included."""
    south, west, north, east = bounds(z, x, y)
    content = n - 2 * gutter
    d = (east - west) / content
    lons = [west + (j - gutter + 0.5) * d for j in range(n)]
    lats = [north - (i - gutter + 0.5) * d for i in range(n)]
    return lats, lons


def post_grid(z, x, y, n=POSTS):
    """Latitude and longitude of a terrain tile's posts (row 0 north): corners and edges included."""
    south, west, north, east = bounds(z, x, y)
    d = (east - west) / (n - 1)
    return [north - i * d for i in range(n)], [west + j * d for j in range(n)]


def key(z, x, y):
    return f"{z}/{x}/{y}"
