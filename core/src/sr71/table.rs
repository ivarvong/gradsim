//! One-dimensional data tables read from the cited text files under `core/data/sr71`, validated once and
//! interpolated with a monotone cubic (Fritsch and Carlson, SIAM J. Numer. Anal. 17(2), 1980).
//!
//! Continuity: the interpolant is C1 (value and slope continuous) and never overshoots the data, so the
//! Runge-Kutta stages see a smooth function of Mach and a tabulated bump cannot ring. Outside the table the
//! end values are held (slope zero at the ends). Only `+ - * /` are used: the result is bit-identical on
//! every target.

#[derive(Clone, Debug, PartialEq)]
pub enum TableError {
    /// A data row before any `[name]` header.
    RowOutsideTable {
        line: usize,
    },
    Malformed {
        line: usize,
    },
    NotIncreasing {
        line: usize,
    },
    TooShort {
        table: String,
    },
    Duplicate {
        table: String,
    },
    Missing {
        table: &'static str,
    },
    Unknown {
        table: String,
    },
}

/// A validated table: at least two points, strictly increasing abscissae, all finite.
#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    x: Vec<f64>,
    y: Vec<f64>,
    /// Hermite slopes at each point.
    m: Vec<f64>,
}

impl Table {
    pub fn new(points: &[(f64, f64)]) -> Option<Table> {
        let ok =
            points.len() >= 2 && points.iter().all(|(x, y)| x.is_finite() && y.is_finite()) && points.windows(2).all(|w| w[1].0 > w[0].0);
        if !ok {
            return None;
        }
        let x: Vec<f64> = points.iter().map(|p| p.0).collect();
        let y: Vec<f64> = points.iter().map(|p| p.1).collect();
        let n = x.len();
        let delta: Vec<f64> = (0..n - 1).map(|i| (y[i + 1] - y[i]) / (x[i + 1] - x[i])).collect();
        let mut m = vec![0.0; n];
        for i in 1..n - 1 {
            let (a, b) = (delta[i - 1], delta[i]);
            // Harmonic-mean slope where the data are monotone, zero at a local extremum.
            m[i] = if a * b <= 0.0 {
                0.0
            } else {
                let (h0, h1) = (x[i] - x[i - 1], x[i + 1] - x[i]);
                let (w1, w2) = (2.0 * h1 + h0, h1 + 2.0 * h0);
                (w1 + w2) / (w1 / a + w2 / b)
            };
        }
        // End slopes zero: the held extrapolation joins with a continuous slope.
        Some(Table { x, y, m })
    }

    /// The table's points, in order.
    pub fn points(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        self.x.iter().copied().zip(self.y.iter().copied())
    }

    /// Linearly interpolated value at `at`, the end values beyond the ends (for tables read as a pilot reads them).
    pub fn linear(&self, at: f64) -> f64 {
        let (x, y) = (&self.x, &self.y);
        if at.partial_cmp(&x[0]) != Some(core::cmp::Ordering::Greater) {
            return y[0];
        }
        if at >= x[x.len() - 1] {
            return y[y.len() - 1];
        }
        let i = x.windows(2).position(|w| at < w[1]).unwrap_or(x.len() - 2);
        y[i] + (y[i + 1] - y[i]) * (at - x[i]) / (x[i + 1] - x[i])
    }

    /// Interpolated value at `at`, the end values beyond the ends.
    pub fn at(&self, at: f64) -> f64 {
        let (x, y, m) = (&self.x, &self.y, &self.m);
        let (first, last) = (x[0], x[x.len() - 1]);
        if at.partial_cmp(&first) != Some(core::cmp::Ordering::Greater) {
            return y[0];
        }
        if at >= last {
            return y[y.len() - 1];
        }
        let i = x.windows(2).position(|w| at < w[1]).unwrap_or(x.len() - 2);
        let h = x[i + 1] - x[i];
        let t = (at - x[i]) / h;
        let (t2, t3) = (t * t, t * t * t);
        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        h00 * y[i] + h10 * h * m[i] + h01 * y[i + 1] + h11 * h * m[i + 1]
    }
}

/// Parse every `[name]` table in a data file. The caller asks for each name it needs through `take`,
/// then calls `finish`, so a misspelt or unused table is an error rather than a silent default.
pub struct TableFile {
    tables: Vec<(String, Table)>,
}

impl TableFile {
    pub fn parse(text: &str) -> Result<TableFile, TableError> {
        type Raw = (String, Vec<(f64, f64)>, usize);
        let mut tables: Vec<Raw> = Vec::new();
        for (i, raw) in text.lines().enumerate() {
            let line = i + 1;
            let content = raw.split('#').next().unwrap_or("").trim();
            if content.is_empty() {
                continue;
            }
            if let Some(rest) = content.strip_prefix('[') {
                let name = rest.split(']').next().unwrap_or("").trim().to_string();
                if name.is_empty() || !rest.contains(']') {
                    return Err(TableError::Malformed { line });
                }
                if tables.iter().any(|(n, ..)| *n == name) {
                    return Err(TableError::Duplicate { table: name });
                }
                tables.push((name, Vec::new(), line));
                continue;
            }
            let Some((_, rows, _)) = tables.last_mut() else {
                return Err(TableError::RowOutsideTable { line });
            };
            let mut words = content.split_whitespace().map(|w| w.parse::<f64>());
            let (Some(Ok(x)), Some(Ok(y)), None) = (words.next(), words.next(), words.next()) else {
                return Err(TableError::Malformed { line });
            };
            if !(x.is_finite() && y.is_finite()) {
                return Err(TableError::Malformed { line });
            }
            if rows.last().is_some_and(|(px, _)| x <= *px) {
                return Err(TableError::NotIncreasing { line });
            }
            rows.push((x, y));
        }
        let tables = tables
            .into_iter()
            .map(|(name, rows, _)| match Table::new(&rows) {
                Some(t) => Ok((name, t)),
                None => Err(TableError::TooShort { table: name }),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(TableFile { tables })
    }

    pub fn take(&mut self, name: &'static str) -> Result<Table, TableError> {
        let i = self.tables.iter().position(|(n, _)| n == name).ok_or(TableError::Missing { table: name })?;
        Ok(self.tables.swap_remove(i).1)
    }

    /// Every table must have been taken.
    pub fn finish(self) -> Result<(), TableError> {
        match self.tables.into_iter().next() {
            None => Ok(()),
            Some((name, _)) => Err(TableError::Unknown { table: name }),
        }
    }
}
