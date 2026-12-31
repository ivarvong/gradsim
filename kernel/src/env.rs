//! The world as the core sees it. Every query takes the time and an inertial position,
//! so a rotating planet, weather that changes, or a second gravitating body need no new seams.
use crate::frames::{Body, Inertial, Ned, Rot, V};
use crate::num::{Angle, Scalar};
use crate::time::Time;

/// Exhaustive: code that reads the air must also say what happens with no air.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Atmosphere<T = f64> {
    Vacuum,
    /// `velocity` is the motion of the air mass itself, including co-rotation with the planet. `temperature` is the
    /// static (dry-bulb) air temperature, K: what a thermometer reads. In moist air it is below the virtual temperature
    /// the speed of sound and the gas law carry (p = rho a^2 / gamma holds either way), so read it here, never from
    /// a^2 / (gamma R).
    Gas {
        density: T,
        speed_of_sound: T,
        velocity: V<Inertial, T>,
        temperature: T,
    },
}

/// What is under a point. `depth > 0` means the point is below the surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceProbe<T = f64> {
    pub depth: T,
    pub normal: V<Inertial, T>,
    /// Velocity of the ground at that point.
    pub velocity: V<Inertial, T>,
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
pub struct Local<T = f64> {
    /// The latitude and longitude as plain numbers: a label of the place, without derivatives. Everything a force
    /// model computes with (`altitude`, `ned`, the frame's motion) is in the scalar.
    pub at: Geodetic,
    /// Height above the reference ellipsoid, metres.
    pub altitude: T,
    /// Height of the geoid above the ellipsoid here; altitude above mean sea level is `altitude - geoid`.
    pub geoid: T,
    pub ned: Rot<Ned, Inertial, T>,
    /// Velocity of the planet-fixed frame at this point; subtract it to get ground-relative velocity.
    pub frame_velocity: V<Inertial, T>,
    /// Angular velocity of the planet-fixed frame.
    pub frame_spin: V<Inertial, T>,
}

/// The world, answering in the scalar `T` it is asked in: `f64` for the simulator, a number carrying derivatives
/// for its gradients. `impl Env for X` is the `f64` world, as it always was.
pub trait Env<T: Scalar = f64> {
    /// Gravitational acceleration, m/s^2.
    fn gravity(&self, t: Time, pos: V<Inertial, T>) -> V<Inertial, T>;
    fn atmosphere(&self, t: Time, pos: V<Inertial, T>) -> Atmosphere<T>;
    fn surface(&self, t: Time, pos: V<Inertial, T>) -> SurfaceProbe<T>;
    fn locate(&self, t: Time, pos: V<Inertial, T>) -> Local<T>;
    /// `locate`'s local axes and the velocity of the planet-fixed frame: a question that asks nothing of the ground there.
    fn axes(&self, t: Time, pos: V<Inertial, T>) -> (Rot<Ned, Inertial, T>, V<Inertial, T>) {
        let local = self.locate(t, pos);
        (local.ned, local.frame_velocity)
    }
    /// Inverse of `locate`.
    fn place(&self, t: Time, at: Geodetic, altitude: T) -> V<Inertial, T>;
    /// Wind: velocity of the air relative to the planet-fixed frame at this point and time. An
    /// environment with weather overrides it and includes it in `Atmosphere::Gas::velocity`;
    /// the default is still air.
    fn wind(&self, _t: Time, _pos: V<Inertial, T>) -> V<Inertial, T> {
        V::ZERO
    }
    /// The wind's gradients over an airframe at `pos` with attitude `att`, `span` across and `length` along: dw/dy,
    /// dw/dx, dv/dx (1/s) in body axes levelled to the horizon. `None` (the default) where the world has no wind
    /// field that varies over an airframe; then a vehicle takes its gradients from elsewhere and nothing changes.
    /// Plain numbers: a constant of any differentiation, as a turbulence filter's gradients are.
    fn span_gradient(&self, _t: Time, _pos: V<Inertial>, _att: Rot<Body, Inertial>, _span: f64, _length: f64) -> Option<[f64; 3]> {
        None
    }
    /// The air's water vapour at `pos`: its mixing ratio, kg of water per kg of dry air. `None` (the default) where the
    /// world carries no humidity; then a vehicle takes it from its own scenario. Plain numbers, like the gradients.
    fn moisture(&self, _t: Time, _pos: V<Inertial>) -> Option<f64> {
        None
    }
    /// The Sun's elevation at `pos`, radians above the horizon. `None` (the default) where the world keeps no date and
    /// time; then nothing that depends on day and night (an ADF's night effect) acts. Plain numbers.
    fn sun_elevation(&self, _t: Time, _pos: V<Inertial>) -> Option<f64> {
        None
    }
}

pub const SEA_LEVEL_DENSITY: f64 = 1.225;
