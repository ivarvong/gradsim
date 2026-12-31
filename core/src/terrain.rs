//! Terrain as baked data: a regular latitude/longitude grid of heights above the ellipsoid,
//! plus a coarse lattice of geoid heights so displays can report altitude above mean sea level.
//! The file format is written by `bake/bake.py`; this module is its only reader in the core.
use crate::country::{Cell, Country};
use crate::num::Scalar;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TileError {
    TooShort,
    BadMagic,
    BadDimensions,
    BadGeometry,
    WrongLength {
        expected: usize,
        actual: usize,
    },
    /// The trailing fingerprint does not match the contents.
    Corrupt,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tile {
    rows: usize,
    cols: usize,
    /// Latitude of row 0 and longitude of column 0, degrees.
    south: f64,
    west: f64,
    /// Node spacing in degrees, the same in both directions.
    step: f64,
    scale: f64,
    offset: f64,
    /// Row-major from the south-west corner, encoded: metres = raw * scale + offset.
    heights: Vec<u16>,
    geoid_rows: usize,
    geoid_cols: usize,
    geoid: Vec<f32>,
    fingerprint: u64,
}

/// The ground at one point, in the scalar the point was given in: for a number carrying derivatives the bilinear
/// interpolant is differentiated within its cell (the slope of the cell the point is in; level outside the tile).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ground<T = f64> {
    /// Height above the ellipsoid, m.
    pub height: T,
    /// Change in height per degree of latitude and of longitude.
    pub per_degree_north: T,
    pub per_degree_east: T,
    /// Geoid height above the ellipsoid, m. Height above mean sea level is `height - geoid`.
    pub geoid: T,
}

const MAGIC: &[u8; 8] = b"SIMTILE1";
const HEADER: usize = 8 + 4 + 4 + 8 * 5 + 4 + 4;

pub(crate) fn fnv1a(bytes: &[u8]) -> u64 {
    fnv1a_from(0xcbf2_9ce4_8422_2325_u64, bytes)
}

fn fnv1a_from(start: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(start, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

/// A little-endian cursor over bytes whose length has already been checked.
pub(crate) struct Reader<'a>(pub(crate) &'a [u8]);

impl Reader<'_> {
    pub(crate) fn take<const N: usize>(&mut self) -> [u8; N] {
        let (head, rest) = self.0.split_at(N);
        self.0 = rest;
        let mut out = [0u8; N];
        out.copy_from_slice(head);
        out
    }
    pub(crate) fn u32(&mut self) -> usize {
        u32::from_le_bytes(self.take()) as usize
    }
    pub(crate) fn f64(&mut self) -> f64 {
        f64::from_le_bytes(self.take())
    }
    pub(crate) fn u64(&mut self) -> u64 {
        u64::from_le_bytes(self.take())
    }
}

/// Bilinear weights for a fractional index into `n` nodes, clamped to the grid.
fn cell<T: Scalar>(position: T, n: usize) -> (usize, T) {
    let clamped = position.clamp(0.0, (n - 1) as f64);
    let i = (clamped.value().floor() as usize).min(n - 2);
    (i, clamped - i as f64)
}

/// A lattice's value at a fractional row and column, held level past its edges.
pub(crate) fn bilinear<T: Scalar>(y: T, x: T, rows: usize, cols: usize, at: impl Fn(usize, usize) -> f64) -> T {
    let ((i, ty), (j, tx)) = (cell(y, rows), cell(x, cols));
    let one = T::ONE;
    ((one - tx) * at(i, j) + tx * at(i, j + 1)) * (one - ty) + ((one - tx) * at(i + 1, j) + tx * at(i + 1, j + 1)) * ty
}

impl Tile {
    pub fn parse(bytes: &[u8]) -> Result<Tile, TileError> {
        if bytes.len() < HEADER + 8 {
            return Err(TileError::TooShort);
        }
        let (body, tail) = bytes.split_at(bytes.len() - 8);
        let mut r = Reader(body);
        if &r.take::<8>() != MAGIC {
            return Err(TileError::BadMagic);
        }
        let (rows, cols) = (r.u32(), r.u32());
        let (south, west, step, scale, offset) = (r.f64(), r.f64(), r.f64(), r.f64(), r.f64());
        let (geoid_rows, geoid_cols) = (r.u32(), r.u32());
        let sane = |n: usize| (2..=20_000).contains(&n);
        if !(sane(rows) && sane(cols) && sane(geoid_rows) && sane(geoid_cols)) {
            return Err(TileError::BadDimensions);
        }
        let finite = [south, west, step, scale, offset].iter().all(|x| x.is_finite());
        if !(finite && step > 0.0 && scale > 0.0 && south.abs() <= 90.0 && west.abs() <= 180.0) {
            return Err(TileError::BadGeometry);
        }
        let expected = HEADER + geoid_rows * geoid_cols * 4 + rows * cols * 2 + 8;
        if bytes.len() != expected {
            return Err(TileError::WrongLength { expected, actual: bytes.len() });
        }
        let mut tail_bytes = [0u8; 8];
        tail_bytes.copy_from_slice(tail);
        let fingerprint = u64::from_le_bytes(tail_bytes);
        if fnv1a(body) != fingerprint {
            return Err(TileError::Corrupt);
        }
        let (geoid_bytes, height_bytes) = r.0.split_at(geoid_rows * geoid_cols * 4);
        let geoid: Vec<f32> = geoid_bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        if !geoid.iter().all(|g| g.is_finite()) {
            return Err(TileError::BadGeometry);
        }
        Ok(Tile {
            rows,
            cols,
            south,
            west,
            step,
            scale,
            offset,
            heights: height_bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect(),
            geoid_rows,
            geoid_cols,
            geoid,
            fingerprint,
        })
    }

    /// Identifies the exact terrain a flight was flown over.
    pub fn fingerprint(&self) -> u64 {
        self.fingerprint
    }

    /// The latitude and longitude of its south-west corner, degrees.
    pub fn corner(&self) -> (f64, f64) {
        (self.south, self.west)
    }

    fn height(&self, row: usize, col: usize) -> f64 {
        self.heights[row * self.cols + col] as f64 * self.scale + self.offset
    }

    /// Whether a point lies within the tile's grid (edges included).
    pub fn contains(&self, lat_deg: f64, lon_deg: f64) -> bool {
        let (y, x) = ((lat_deg - self.south) / self.step, (lon_deg - self.west) / self.step);
        (0.0..=(self.rows - 1) as f64).contains(&y) && (0.0..=(self.cols - 1) as f64).contains(&x)
    }

    /// Bilinear ground height and slope. Outside the tile the nearest edge is extended level.
    pub fn ground<T: Scalar>(&self, lat_deg: T, lon_deg: T) -> Ground<T> {
        let (y, x) = ((lat_deg - self.south) / self.step, (lon_deg - self.west) / self.step);
        let ((i, ty), (j, tx)) = (cell(y, self.rows), cell(x, self.cols));
        let (sw, se, nw, ne) = (self.height(i, j), self.height(i, j + 1), self.height(i + 1, j), self.height(i + 1, j + 1));
        let inside = y >= 0.0 && y <= (self.rows - 1) as f64 && x >= 0.0 && x <= (self.cols - 1) as f64;
        let slope = if inside { 1.0 / self.step } else { 0.0 };

        let gy = (lat_deg - self.south) / (self.step * (self.rows - 1) as f64) * (self.geoid_rows - 1) as f64;
        let gx = (lon_deg - self.west) / (self.step * (self.cols - 1) as f64) * (self.geoid_cols - 1) as f64;
        let ((gi, gty), (gj, gtx)) = (cell(gy, self.geoid_rows), cell(gx, self.geoid_cols));
        let g = |r: usize, c: usize| self.geoid[r * self.geoid_cols + c] as f64;
        let one = T::ONE;
        Ground {
            height: ((one - tx) * sw + tx * se) * (one - ty) + ((one - tx) * nw + tx * ne) * ty,
            per_degree_north: ((one - tx) * (nw - sw) + tx * (ne - se)) * slope,
            per_degree_east: ((one - ty) * (se - sw) + ty * (ne - nw)) * slope,
            geoid: ((one - gtx) * g(gi, gj) + gtx * g(gi, gj + 1)) * (one - gty)
                + ((one - gtx) * g(gi + 1, gj) + gtx * g(gi + 1, gj + 1)) * gty,
        }
    }
}

/// What the ground is made of. Exhaustive, so adding a streamed tile pyramid later is a compile-time tour.
#[derive(Clone, Debug, PartialEq)]
pub enum Terrain {
    /// The ellipsoid raised to one height everywhere, with no geoid model.
    Level { elevation: f64 },
    /// One tile; outside it the nearest edge is extended level (the original behaviour, kept for the
    /// recorded flights that depend on it).
    Tile(Tile),
    /// The fallback chain for vehicles that leave a tile in seconds: the first tile in `tiles` that contains
    /// the point (finest first, e.g. the 1 arc-second airport tile, then a coarse continental tile), else
    /// level ground `outside` metres above the ellipsoid with no geoid. Where a finer tile ends the ground
    /// steps to the coarser tile's value: the bake is expected to make them agree at the seam.
    Layered { tiles: Vec<Tile>, outside: f64 },
    /// The whole country, its tiles loaded as the flight needs them (`country`).
    Country(Country),
}

/// Which link of a `Terrain::Layered` chain answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Level,
    /// Index into the chain's tiles (0 is the finest).
    Tile(usize),
    Outside,
    /// A cell of the country.
    Country(Cell),
}

impl Terrain {
    /// One word that names this ground, for a saved state to be checked against (`fork`): the kind, each tile's
    /// fingerprint in the chain's order, and the level heights as bits, through FNV-1a.
    pub fn identity(&self) -> u64 {
        let mix = |h: u64, w: u64| fnv1a_from(h, &w.to_le_bytes());
        let start = 0xcbf2_9ce4_8422_2325_u64;
        match self {
            Terrain::Level { elevation } => mix(mix(start, 0), elevation.to_bits()),
            Terrain::Tile(tile) => mix(mix(start, 1), tile.fingerprint()),
            Terrain::Layered { tiles, outside } => mix(tiles.iter().fold(mix(start, 2), |h, t| mix(h, t.fingerprint())), outside.to_bits()),
            Terrain::Country(c) => c.coarse_fingerprint().into_iter().fold(mix(mix(start, 3), c.root()), mix),
        }
    }

    pub fn ground<T: Scalar>(&self, lat_deg: T, lon_deg: T) -> Ground<T> {
        self.ground_from(lat_deg, lon_deg).0
    }

    /// A cell that was asked for and is not loaded, if any: what was computed from it is not to be believed. Always
    /// `None` for ground that is all here.
    pub fn missing(&self) -> Option<Cell> {
        match self {
            Terrain::Country(c) => c.wanted().first().copied(),
            Terrain::Level { .. } | Terrain::Tile(_) | Terrain::Layered { .. } => None,
        }
    }

    /// The ground and which data it came from.
    pub fn ground_from<T: Scalar>(&self, lat_deg: T, lon_deg: T) -> (Ground<T>, Source) {
        let level = |h: f64| Ground { height: T::from_f64(h), per_degree_north: T::ZERO, per_degree_east: T::ZERO, geoid: T::ZERO };
        match self {
            Terrain::Level { elevation } => (level(*elevation), Source::Level),
            Terrain::Tile(tile) => (tile.ground(lat_deg, lon_deg), Source::Tile(0)),
            Terrain::Layered { tiles, outside } => {
                match tiles.iter().enumerate().find(|(_, t)| t.contains(lat_deg.value(), lon_deg.value())) {
                    Some((i, tile)) => (tile.ground(lat_deg, lon_deg), Source::Tile(i)),
                    None => (level(*outside), Source::Outside),
                }
            }
            Terrain::Country(c) => (c.ground(lat_deg, lon_deg), Source::Country(c.cell_at(lat_deg.value(), lon_deg.value()))),
        }
    }
}
