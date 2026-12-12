//! The air mass over a place: a column of levels (height, temperature, dew point, wind), anchored to the surface by
//! the altimeter setting, integrated hydrostatically.
//!
//! - Temperature (and virtual temperature) is linear in geopotential height between levels, as the 1976 standard's
//!   own layers are, so each segment's pressure is closed form: p = p_b (T_v / T_v,b)^(-g0 / (R Gamma)), or
//!   p_b exp(-g0 dH / (R T_v)) when isothermal (NOAA-S/T 76-1562 eqs. 33a, 33b, with T_v for T). Inversions,
//!   isothermal layers and superadiabatic surface layers are just segments with that lapse rate.
//! - Density is that of moist air: rho = p / (R T_v). The speed of sound is sqrt(gamma R T_v) (moist air's, to
//!   within 0.1 % at these humidities), so a vehicle that recovers T from it reads T_v.
//! - The column is anchored at the station: its pressure is what an altimeter set to QNH reads as the field's
//!   elevation, p_s = p0 ((QNH / p0)^(1/n) - 0.0065 H_s / 288.15)^n, n = g0 / (R 0.0065) = 5.25588: the altimeter
//!   setting relation (NOAA/NWS "altimeter setting" definition; the inverse of the standard altimeter's shifted
//!   scale, `air::indicated_altitude`). On the
//!   ground with the altimeter at QNH the needles read field elevation, exactly as in the real aircraft; aloft they
//!   err by the column's departure from the standard (cold air: the aircraft is lower than the altimeter says).
//! - Above the highest level the column continues with the standard's lapse rates at the top level's temperature
//!   offset (the performance-chart ISA + dT convention), to 86 km. Below the lowest level, the standard's 6.5 K/km.
//!
//! Wind: the free-atmosphere wind is linear in height between levels (north and east components), held above and
//! below. Near the ground it follows the logarithmic surface layer from the 10 m wind and the roughness length,
//! blended to the free wind over the boundary layer by a smoothstep in height above ground (so the field and its
//! height derivative are continuous). Turbulence, thermals and the rest are added by `atmos::Weather`.
use super::moist;
use crate::air::{geopotential, Air, Standard, G0, GAMMA, R};
use crate::num::{self, Scalar};

/// One level of a sounding as given.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Level {
    /// Geometric height above mean sea level, m.
    pub height: f64,
    /// Temperature, K.
    pub temperature: f64,
    /// Dew point, K (at or below the temperature).
    pub dew_point: f64,
    /// Velocity of the air, north and east, m/s.
    pub wind: [f64; 2],
}

/// A node of the integrated column: geopotential height, temperature, dew point, virtual temperature, pressure.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Node {
    h: f64,
    t: f64,
    td: f64,
    tv: f64,
    p: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    nodes: Vec<Node>,
    /// Geopotential height and wind (north, east) of each given level.
    winds: Vec<(f64, [f64; 2])>,
    /// The station: elevation (m above mean sea level) and QNH (Pa).
    pub elevation: f64,
    pub qnh: f64,
    /// Surface wind at 10 m above the ground (north, east, m/s), and the roughness length (m).
    pub surface_wind: [f64; 2],
    pub roughness: f64,
    /// Depth of the blend from the surface layer to the free wind, m above the ground.
    pub blend: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColumnError {
    NotFinite,
    /// Heights must increase from level to level.
    NotAscending,
    /// Temperature between 150 and 350 K, dew point not above it, QNH 850..1100 hPa.
    OutOfRange,
    Empty,
}

/// The standard's base heights above which the column is continued (geopotential, m).
const STANDARD_BASES: [f64; 7] = [11_000.0, 20_000.0, 32_000.0, 47_000.0, 51_000.0, 71_000.0, 84_852.0];
/// Station pressure for QNH: p_s = QNH (1 - L z / T0)^(g0 / (R L)).
pub fn station_pressure(qnh: f64, elevation: f64) -> f64 {
    let n = G0 / (R * 0.0065);
    let p0 = crate::air::P0;
    p0 * num::pow(num::pow(qnh / p0, 1.0 / n) - 0.0065 * geopotential(elevation) / 288.15, n)
}

/// Pressure `dh` above a node, closed form for a linear virtual temperature.
fn rise<T: Scalar>(p: f64, tv: f64, lapse: f64, dh: T) -> T {
    if lapse.abs() < 1e-9 {
        num::exp(dh * (-G0 / (R * tv))) * p
    } else {
        num::pow((dh * lapse + tv) / tv, -G0 / (R * lapse)) * p
    }
}

impl Column {
    /// A column from levels (in increasing height), the station's elevation and QNH (Pa), the 10 m wind and the
    /// roughness length.
    pub fn new(levels: &[Level], elevation: f64, qnh: f64, surface_wind: [f64; 2], roughness: f64) -> Result<Column, ColumnError> {
        if levels.is_empty() {
            return Err(ColumnError::Empty);
        }
        let finite = |x: f64| x.is_finite();
        let levels_finite =
            levels.iter().all(|l| finite(l.height) && finite(l.temperature) && finite(l.dew_point) && l.wind.iter().all(|w| finite(*w)));
        let station_finite = finite(elevation) && finite(qnh) && surface_wind.iter().all(|w| finite(*w)) && finite(roughness);
        if !(levels_finite && station_finite) {
            return Err(ColumnError::NotFinite);
        }
        if levels.windows(2).any(|w| w[1].height <= w[0].height) {
            return Err(ColumnError::NotAscending);
        }
        if levels.iter().any(|l| !(150.0..=350.0).contains(&l.temperature) || l.dew_point > l.temperature + 1e-9 || l.dew_point < 100.0)
            || !(85_000.0..=110_000.0).contains(&qnh)
            || !(1e-5..=5.0).contains(&roughness)
            || !(-500.0..=9_000.0).contains(&elevation)
        {
            return Err(ColumnError::OutOfRange);
        }
        let std = Standard::new();
        // Nodes: one below the lowest level on the standard lapse, the levels, the standard's bases above the top.
        let first = levels[0];
        let h0 = geopotential(first.height);
        let spread0 = first.temperature - first.dew_point;
        let bottom = (-1000.0f64).min(h0 - 1000.0);
        let t_bottom = first.temperature + 0.0065 * (h0 - bottom);
        let mut nodes = vec![Node { h: bottom, t: t_bottom, td: t_bottom - spread0, tv: 0.0, p: 0.0 }];
        for l in levels {
            nodes.push(Node { h: geopotential(l.height), t: l.temperature, td: l.dew_point, tv: 0.0, p: 0.0 });
        }
        let top = *nodes.last().unwrap();
        let offset = top.t - std.temperature_at(top.h);
        let spread = top.t - top.td;
        for b in STANDARD_BASES.iter().filter(|b| **b > top.h + 1.0) {
            let t = std.temperature_at(*b) + offset;
            // The dew point keeps the top's spread but never rises above the top's own: the air above is dry.
            nodes.push(Node { h: *b, t, td: (t - spread).min(top.td), tv: 0.0, p: 0.0 });
        }
        let p_station = station_pressure(qnh, elevation);
        let h_station = geopotential(elevation);
        // Twice: dry, then with the vapour at the pressures the dry pass found.
        for pass in 0..3 {
            for n in nodes.iter_mut() {
                n.tv = if pass == 0 { n.t } else { moist::virtual_temperature(n.t, n.td.min(n.t), n.p.max(1.0)) };
            }
            // Relative pressures from the bottom, then scaled to the station's.
            nodes[0].p = 1.0;
            for i in 1..nodes.len() {
                let (a, b) = (nodes[i - 1], nodes[i]);
                let lapse = (b.tv - a.tv) / (b.h - a.h);
                nodes[i].p = rise(a.p, a.tv, lapse, b.h - a.h);
            }
            let rel = Self::pressure_in(&nodes, h_station);
            let k = p_station / rel;
            for n in nodes.iter_mut() {
                n.p *= k;
            }
        }
        let winds = levels.iter().map(|l| (geopotential(l.height), l.wind)).collect();
        Ok(Column { nodes, winds, elevation, qnh, surface_wind, roughness, blend: 600.0 })
    }

    /// The 1976 standard atmosphere as a column (QNH 1013.25 hPa, still air): the identity the tests check.
    pub fn standard() -> Column {
        let std = Standard::new();
        let levels: Vec<Level> = [0.0, 11_000.0]
            .iter()
            .map(|h| {
                let z = h * crate::air::R0 / (crate::air::R0 - h);
                let t = std.temperature_at(*h);
                Level { height: z, temperature: t, dew_point: 100.0, wind: [0.0; 2] }
            })
            .collect();
        Column::new(&levels, 0.0, crate::air::P0, [0.0; 2], 0.03).expect("the standard column")
    }

    fn segment(nodes: &[Node], h: f64) -> usize {
        match nodes.iter().rposition(|n| n.h <= h) {
            Some(i) => i.min(nodes.len() - 2),
            None => 0,
        }
    }

    fn pressure_in(nodes: &[Node], h: f64) -> f64 {
        let i = Self::segment(nodes, h);
        let (a, b) = (nodes[i], nodes[i + 1]);
        rise(a.p, a.tv, (b.tv - a.tv) / (b.h - a.h), h - a.h)
    }

    /// The air at geometric height `z` m above mean sea level: pressure, virtual temperature (as `temperature`) and
    /// density. `None` above 86 km. Differentiable in `z` within each segment.
    pub fn air<T: Scalar>(&self, z: T) -> Option<Air<T>> {
        if !(z.is_finite() && z <= crate::air::TOP_GEOMETRIC) {
            return None;
        }
        let h = geopotential(z);
        let i = Self::segment(&self.nodes, h.value());
        let (a, b) = (self.nodes[i], self.nodes[i + 1]);
        let lapse = (b.tv - a.tv) / (b.h - a.h);
        let dh = h - a.h;
        let tv = dh * lapse + a.tv;
        let pressure = rise(a.p, a.tv, lapse, dh);
        Some(Air { temperature: tv, pressure, density: pressure / (tv * R) })
    }

    /// Temperature and dew point (K) and pressure (Pa) at `z` m above mean sea level, plain numbers.
    pub fn sample(&self, z: f64) -> Sample {
        let h = geopotential(z);
        let i = Self::segment(&self.nodes, h);
        let (a, b) = (self.nodes[i], self.nodes[i + 1]);
        let f = (h - a.h) / (b.h - a.h);
        let lapse = (b.tv - a.tv) / (b.h - a.h);
        let pressure = rise(a.p, a.tv, lapse, h - a.h);
        let tv = a.tv + lapse * (h - a.h);
        let t = a.t + (b.t - a.t) * f;
        let td = (a.td + (b.td - a.td) * f).min(t);
        Sample { temperature: t, dew_point: td, virtual_temperature: tv, pressure, density: pressure / (R * tv) }
    }

    /// Speed of sound at `z`, m/s.
    pub fn speed_of_sound<T: Scalar>(air: &Air<T>) -> T {
        num::sqrt(air.temperature * (GAMMA * R))
    }

    /// The free-atmosphere wind (north, east, m/s) at geopotential height `h`: linear between levels, held outside.
    fn free_wind<T: Scalar>(&self, h: T) -> [T; 2] {
        let w = &self.winds;
        let lift = |x: [f64; 2]| [T::from_f64(x[0]), T::from_f64(x[1])];
        if h <= w[0].0 {
            return lift(w[0].1);
        }
        for pair in w.windows(2) {
            let ((h0, a), (h1, b)) = (pair[0], pair[1]);
            if h <= h1 {
                let f = (h - h0) / (h1 - h0);
                return [f * (b[0] - a[0]) + a[0], f * (b[1] - a[1]) + a[1]];
            }
        }
        lift(w[w.len() - 1].1)
    }

    /// The mean wind (north, east, m/s) at geometric height `z` above mean sea level, `agl` above the ground.
    pub fn wind<T: Scalar>(&self, z: T, agl: T) -> [T; 2] {
        let free = self.free_wind(geopotential(z));
        let z0 = self.roughness;
        let log = if agl <= z0 { T::ZERO } else { num::ln(agl / z0) / num::ln(10.0 / z0) };
        let s = (agl / self.blend).clamp(0.0, 1.0);
        let s = s * s * (T::from_f64(3.0) - s * 2.0);
        let near = [log * self.surface_wind[0], log * self.surface_wind[1]];
        [near[0] + (free[0] - near[0]) * s, near[1] + (free[1] - near[1]) * s]
    }

    /// Height (m MSL) of the lowest and highest given level.
    pub fn span(&self) -> (f64, f64) {
        let z = |h: f64| h * crate::air::R0 / (crate::air::R0 - h);
        (z(self.winds[0].0), z(self.winds[self.winds.len() - 1].0))
    }
}

/// The air at a height, plain numbers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    pub temperature: f64,
    pub dew_point: f64,
    pub virtual_temperature: f64,
    pub pressure: f64,
    pub density: f64,
}
