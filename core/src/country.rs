//! The whole country's ground, in tiles that arrive as the flight needs them.
//!
//! The ground is a function of the place and of one number, the country's `root`: the fingerprint of an index that names
//! every tile by its own fingerprint. Which tiles happen to be loaded is not part of the answer. A question about ground
//! that is not loaded gives no answer: it is noted (`wanted`), the step that asked it is thrown away (`Session::advance`,
//! `SimError::GroundWanted`) and the same step is flown again once the tile is there. So a flight is the same flight, bit
//! for bit, over a fast connection, a slow one, and in a replay a year later, and nothing is ever flown over a guess.
//!
//! The index file (`bake/country.py` writes it, this module is its only reader in the core), little-endian:
//! ```text
//! 0   "SIMLAND1"
//! 8   u32 cells per degree; u32 n, the number of tiles
//! 16  f64 x 3: the geoid lattice's south, west and step (degrees); u32 x 2: its rows, columns
//! 48  f32 x rows x columns: height of the geoid above the ellipsoid, m, row-major from the south-west corner
//!     n x { i16 row, i16 column, u64 fingerprint }, ascending: the tile whose south-west corner is at
//!     latitude row / per degree, longitude column / per degree
//!     u64 FNV-1a of every byte before it: the root
//! ```
//! A fingerprint of 0 is land whose tile has not been made. The coarse tile of the whole country (`with_coarse`: 3 minutes
//! of arc a post, right to some 40 m) is the ground there: good enough to fly over and not to land on, and part of the
//! ground's name, as the index is. Without one a flight stops there as over any ground that is not loaded. A cell the index does not name is open water at mean sea level: it is the ocean, or outside the country.
use crate::num::Scalar;
use crate::terrain::{bilinear, fnv1a, Ground, Reader, Tile, TileError};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, RwLock};

const MAGIC: &[u8; 8] = b"SIMLAND1";

/// A tile's place in the grid: its south-west corner is at (row, column) / cells per degree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Cell {
    pub row: i16,
    pub column: i16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CountryError {
    /// Not an index: its magic, its lengths or its fingerprint.
    Index,
    Tile(TileError),
    /// The index names no such tile: not at this place, or not with these contents.
    Unlisted,
}

#[derive(Debug)]
struct Index {
    root: u64,
    per_degree: u32,
    geoid: Lattice,
    tiles: BTreeMap<Cell, u64>,
}

#[derive(Debug)]
struct Lattice {
    south: f64,
    west: f64,
    step: f64,
    rows: usize,
    columns: usize,
    heights: Vec<f32>,
}

/// What has arrived, and what has been asked for and had not.
#[derive(Debug, Default)]
struct Loaded {
    tiles: BTreeMap<Cell, Arc<Tile>>,
    wanted: BTreeSet<Cell>,
}

/// The country's ground. A clone is the same country: what is loaded into one is loaded into both.
#[derive(Clone, Debug)]
pub struct Country {
    index: Arc<Index>,
    loaded: Arc<RwLock<Loaded>>,
    coarse: Option<Arc<Tile>>,
}

/// Two countries are equal when they are the same ground, whatever is loaded of them.
impl PartialEq for Country {
    fn eq(&self, other: &Country) -> bool {
        self.index.root == other.index.root && self.coarse_fingerprint() == other.coarse_fingerprint()
    }
}

impl Country {
    pub fn parse(bytes: &[u8]) -> Result<Country, CountryError> {
        const HEAD: usize = 8 + 4 + 4 + 8 * 3 + 4 + 4;
        if bytes.len() < HEAD + 8 {
            return Err(CountryError::Index);
        }
        let (body, tail) = bytes.split_at(bytes.len() - 8);
        let root = Reader(tail).u64();
        let mut r = Reader(body);
        if &r.take::<8>() != MAGIC || fnv1a(body) != root {
            return Err(CountryError::Index);
        }
        let (per_degree, n) = (r.u32(), r.u32());
        let (south, west, step, rows, columns) = (r.f64(), r.f64(), r.f64(), r.u32(), r.u32());
        let sane = (1..=60).contains(&per_degree)
            && n <= 1_000_000
            && [rows, columns].iter().all(|k| (2..=5_000).contains(k))
            && [south, west, step].iter().all(|x| x.is_finite())
            && step > 0.0;
        if !sane || body.len() != HEAD + 4 * rows * columns + 12 * n {
            return Err(CountryError::Index);
        }
        let heights: Vec<f32> = (0..rows * columns).map(|_| f32::from_le_bytes(r.take())).collect();
        let tiles: BTreeMap<Cell, u64> =
            (0..n).map(|_| (Cell { row: i16::from_le_bytes(r.take()), column: i16::from_le_bytes(r.take()) }, r.u64())).collect();
        if tiles.len() != n || !heights.iter().all(|h| h.is_finite()) {
            return Err(CountryError::Index);
        }
        let geoid = Lattice { south, west, step, rows, columns, heights };
        Ok(Country { index: Arc::new(Index { root, per_degree: per_degree as u32, geoid, tiles }), loaded: Arc::default(), coarse: None })
    }

    /// The one number that says which ground this is, with the coarse tile's where there is one.
    pub fn root(&self) -> u64 {
        self.index.root
    }

    /// The same country with `tile` for the ground of the cells that have not been made.
    pub fn with_coarse(self, tile: Tile) -> Country {
        Country { coarse: Some(Arc::new(tile)), ..self }
    }

    pub fn coarse_fingerprint(&self) -> Option<u64> {
        self.coarse.as_ref().map(|t| t.fingerprint())
    }

    /// The cell a point is in, by its south and west edges.
    pub fn cell_at(&self, lat_deg: f64, lon_deg: f64) -> Cell {
        let k = self.index.per_degree as f64;
        Cell { row: (lat_deg * k).floor() as i16, column: (lon_deg * k).floor() as i16 }
    }

    /// The fingerprint of the tile a cell should hold, or `None` for open water.
    pub fn fingerprint_of(&self, cell: Cell) -> Option<u64> {
        self.index.tiles.get(&cell).copied()
    }

    /// Take in a tile. It must be one the index names, at the place it names it.
    pub fn load(&self, bytes: &[u8]) -> Result<Cell, CountryError> {
        self.insert(Tile::parse(bytes).map_err(CountryError::Tile)?)
    }

    pub fn insert(&self, tile: Tile) -> Result<Cell, CountryError> {
        let k = self.index.per_degree as f64;
        let (south, west) = tile.corner();
        let cell = Cell { row: (south * k).round() as i16, column: (west * k).round() as i16 };
        if self.fingerprint_of(cell) != Some(tile.fingerprint()) {
            return Err(CountryError::Unlisted);
        }
        let mut loaded = self.write();
        loaded.wanted.remove(&cell);
        loaded.tiles.insert(cell, Arc::new(tile));
        Ok(cell)
    }

    /// Let go of the tiles farther than `keep` cells (rows or columns) from a point. They can be loaded again: this
    /// changes the memory used and never the flight.
    pub fn keep_near(&self, lat_deg: f64, lon_deg: f64, keep: i16) {
        self.keep_around(self.cell_at(lat_deg, lon_deg), keep);
    }

    /// `keep_near`, by the cell. The neighbours always stay: wheels on both sides of an edge need two tiles in one step,
    /// four at a corner, and a loader that kept fewer would fetch them in turn for ever.
    pub fn keep_around(&self, at: Cell, keep: i16) {
        let keep = keep.max(1);
        self.write().tiles.retain(|c, _| (c.row - at.row).abs() <= keep && (c.column - at.column).abs() <= keep);
    }

    /// The cells whose ground has been asked for and is not here, in order. A cell leaves the list when it is loaded.
    pub fn wanted(&self) -> Vec<Cell> {
        self.read().wanted.iter().copied().collect()
    }

    /// Start a new list: what an earlier session asked for does not hold up this one.
    pub fn forget_wanted(&self) {
        self.write().wanted.clear();
    }

    pub fn loaded(&self) -> usize {
        self.read().tiles.len()
    }

    /// The ground at a point. Where the tile is not here the answer is level sea, and the cell is noted as wanted: the
    /// caller asks `wanted` before it believes anything it computed.
    pub fn ground<T: Scalar>(&self, lat_deg: T, lon_deg: T) -> Ground<T> {
        let cell = self.cell_at(lat_deg.value(), lon_deg.value());
        if let Some(fingerprint) = self.index.tiles.get(&cell) {
            if let (0, Some(coarse)) = (*fingerprint, &self.coarse) {
                return coarse.ground(lat_deg, lon_deg);
            }
            let here = self.read().tiles.get(&cell).cloned();
            match here {
                Some(tile) => return tile.ground(lat_deg, lon_deg),
                None => {
                    self.write().wanted.insert(cell);
                }
            }
        }
        let geoid = self.index.geoid.at(lat_deg, lon_deg);
        Ground { height: geoid, per_degree_north: T::ZERO, per_degree_east: T::ZERO, geoid }
    }

    // A poisoned lock means another thread panicked while it held a tile map: the maps are still whole.
    fn read(&self) -> std::sync::RwLockReadGuard<'_, Loaded> {
        self.loaded.read().unwrap_or_else(|e| e.into_inner())
    }
    fn write(&self) -> std::sync::RwLockWriteGuard<'_, Loaded> {
        self.loaded.write().unwrap_or_else(|e| e.into_inner())
    }
}

impl Lattice {
    fn at<T: Scalar>(&self, lat_deg: T, lon_deg: T) -> T {
        let (y, x) = ((lat_deg - self.south) / self.step, (lon_deg - self.west) / self.step);
        bilinear(y, x, self.rows, self.columns, |r, c| self.heights[r * self.columns + c] as f64)
    }
}
