//! The world as the core sees it. Every query takes the time and an inertial position,
//! so a rotating planet, weather that changes, or a second gravitating body need no new seams.
use crate::frames::{Inertial, Ned, Rot, V};
use crate::num::Angle;
use crate::time::Time;

/// Exhaustive: code that reads the air must also say what happens with no air.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Atmosphere {
    Vacuum,
    /// `velocity` is the motion of the air mass itself, including co-rotation with the planet.
    Gas {
        density: f64,
        speed_of_sound: f64,
        velocity: V<Inertial>,
    },
}

/// What is under a point. `depth > 0` means the point is below the surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceProbe {
    pub depth: f64,
    pub normal: V<Inertial>,
    /// Velocity of the ground at that point.
    pub velocity: V<Inertial>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GeoError {
    NotFinite,
    LatitudeOutOfRange,
    LongitudeOutOfRange,
}

/// A validated geodetic latitude and longitude.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geodetic {
    lat: Angle,
    lon: Angle,
}

impl Geodetic {
    /// Poles are excluded: north and east are undefined there.
    pub fn parse(lat_deg: f64, lon_deg: f64) -> Result<Geodetic, GeoError> {
        if !(lat_deg.is_finite() && lon_deg.is_finite()) {
            Err(GeoError::NotFinite)
        } else if lat_deg.abs() > 89.9 {
            Err(GeoError::LatitudeOutOfRange)
        } else if lon_deg.abs() > 180.0 {
            Err(GeoError::LongitudeOutOfRange)
        } else {
            Ok(Geodetic { lat: Angle::from_degrees(lat_deg), lon: Angle::from_degrees(lon_deg) })
        }
    }
    /// For environments reporting a position they computed themselves.
    pub fn from_angles(lat: Angle, lon: Angle) -> Geodetic {
        Geodetic { lat, lon }
    }
    pub fn lat(self) -> Angle {
        self.lat
    }
    pub fn lon(self) -> Angle {
        self.lon
    }
}

/// Where an inertial position is, in the planet's own terms.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Local {
    pub at: Geodetic,
    /// Height above the reference ellipsoid, metres.
    pub altitude: f64,
    /// Height of the geoid above the ellipsoid here; altitude above mean sea level is `altitude - geoid`.
    pub geoid: f64,
    pub ned: Rot<Ned, Inertial>,
    /// Velocity of the planet-fixed frame at this point; subtract it to get ground-relative velocity.
    pub frame_velocity: V<Inertial>,
    /// Angular velocity of the planet-fixed frame.
    pub frame_spin: V<Inertial>,
}

pub trait Env {
    /// Gravitational acceleration, m/s^2.
    fn gravity(&self, t: Time, pos: V<Inertial>) -> V<Inertial>;
    fn atmosphere(&self, t: Time, pos: V<Inertial>) -> Atmosphere;
    fn surface(&self, t: Time, pos: V<Inertial>) -> SurfaceProbe;
    fn locate(&self, t: Time, pos: V<Inertial>) -> Local;
    /// Inverse of `locate`.
    fn place(&self, t: Time, at: Geodetic, altitude: f64) -> V<Inertial>;
    /// Wind: velocity of the air relative to the planet-fixed frame at this point and time. An
    /// environment with weather overrides it and includes it in `Atmosphere::Gas::velocity`;
    /// the default is still air.
    fn wind(&self, _t: Time, _pos: V<Inertial>) -> V<Inertial> {
        V::ZERO
    }
}

pub const SEA_LEVEL_DENSITY: f64 = 1.225;
