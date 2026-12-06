//! The steady wind: a field of horizontal wind by height above the ground, as a scenario gives it.
//!
//! - Below 1,000 ft above the ground the wind follows the logarithmic profile of the planetary boundary layer of
//!   MIL-F-8785C, para. 3.7.3.1: W(h) = W20 ln(h / z0) / ln(20 / z0), h in feet, from the wind at 20 ft (W20) and its
//!   direction, with z0 = 0.15 ft (the specification's value for approach and landing; FROM MEMORY, UNVERIFIED: the
//!   specification itself was not obtained; NASA NTRS 19870012922, Moorhouse and Heffley, confirms that it specifies
//!   "a mean wind having a logarithmic variation with height").
//! - Above the boundary layer (or above the lowest wind given aloft, if lower), the wind is interpolated linearly in
//!   its north and east components between the winds given aloft, and held above the highest.
//! - Below z0 the air is still.
//!
//! Gusts and turbulence are not here: they are random processes with state, advanced once per tick by the vehicle
//! that meets them (`c172::turbulence`), from a seed the scenario records.
use crate::frames::{v, Ned, V};
use crate::num::{self, Angle, Scalar};

pub const KT: f64 = 1852.0 / 3600.0;
pub const FT: f64 = 0.3048;
/// Roughness length of the boundary-layer profile, m (0.15 ft).
pub const Z0: f64 = 0.15 * FT;
/// The reference height of the surface wind, m (20 ft).
pub const H20: f64 = 20.0 * FT;
/// Top of the logarithmic profile, m (1,000 ft).
pub const BOUNDARY_TOP: f64 = 1000.0 * FT;

/// A wind given at a height: where it blows FROM (degrees true) and its speed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WindAt {
    /// Height above the ground, m.
    pub height: f64,
    pub from: Angle,
    /// m/s.
    pub speed: f64,
}

impl WindAt {
    /// The wind as a velocity of the air (toward where it blows) in north-east-down axes.
    pub fn velocity(&self) -> V<Ned> {
        let toward = self.from.radians() + core::f64::consts::PI;
        v(self.speed * num::cos(toward), self.speed * num::sin(toward), 0.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindError {
    NotFinite,
    Negative,
    /// Winds aloft must be given in increasing height, above the 20 ft reference.
    NotAscending,
}

/// The steady wind field. `Calm` costs nothing and keeps still-air flights bit for bit what they were.
#[derive(Clone, Debug, PartialEq)]
pub enum Wind {
    Calm,
    Field { surface: WindAt, aloft: Vec<WindAt> },
}

impl Wind {
    /// A wind field from the surface wind (at 20 ft) and winds aloft (height above ground, from, speed).
    pub fn parse(surface_from_deg: f64, surface_kt: f64, aloft: &[(f64, f64, f64)]) -> Result<Wind, WindError> {
        let at = |h: f64, from: f64, kt: f64| -> Result<WindAt, WindError> {
            if !(h.is_finite() && from.is_finite() && kt.is_finite()) {
                return Err(WindError::NotFinite);
            }
            if kt < 0.0 || h < 0.0 {
                return Err(WindError::Negative);
            }
            Ok(WindAt { height: h, from: Angle::from_degrees(from), speed: kt * KT })
        };
        let surface = at(H20, surface_from_deg, surface_kt)?;
        let aloft = aloft.iter().map(|(h, from, kt)| at(h * FT, *from, *kt)).collect::<Result<Vec<_>, _>>()?;
        if aloft.windows(2).any(|w| w[1].height <= w[0].height) || aloft.first().is_some_and(|w| w.height <= H20) {
            return Err(WindError::NotAscending);
        }
        Ok(Wind::Field { surface, aloft })
    }

    /// The surface wind (at 20 ft), m/s, and where it is from.
    pub fn surface(&self) -> Option<WindAt> {
        match self {
            Wind::Calm => None,
            Wind::Field { surface, .. } => Some(*surface),
        }
    }

    /// The wind (velocity of the air in north-east-down axes, m/s) at `h` metres above the ground.
    pub fn at<T: Scalar>(&self, h: T) -> V<Ned, T> {
        match self {
            Wind::Calm => V::ZERO,
            Wind::Field { surface, aloft } => {
                let top = aloft.first().map_or(BOUNDARY_TOP, |w| w.height.min(BOUNDARY_TOP));
                let log = |h: T| {
                    if h <= Z0 {
                        V::ZERO
                    } else {
                        surface.velocity().lift::<T>() * (num::ln(h / Z0) / num::ln(H20 / Z0))
                    }
                };
                if h <= top {
                    return log(h);
                }
                // Linear between the top of the profile and each wind aloft; held above the last.
                let mut below = (top, log(T::from_f64(top)));
                for w in aloft.iter().filter(|w| w.height > top) {
                    if h <= w.height {
                        let f = (h - below.0) / (w.height - below.0);
                        return below.1 + (w.velocity().lift::<T>() - below.1) * f;
                    }
                    below = (w.height, w.velocity().lift());
                }
                below.1
            }
        }
    }
}
