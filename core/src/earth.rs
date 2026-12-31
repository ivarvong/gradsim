//! Earth: WGS84 ellipsoid, rotating, gravity with the J2 oblateness term, standard atmosphere.
//! Terrain comes from a baked tile or a level stub. Surface depth is measured vertically rather than along the
//! normal (exact on level ground).
//!
//! Two atmospheres, chosen per world (`AirModel`), both the U.S. Standard Atmosphere 1976 (`air`):
//! - `Msl`: referenced to mean sea level, i.e. to the geoid the terrain carries (NOAA GEOID18 in the baked
//!   tiles), on a given day (`air::Day`: sea-level pressure and a temperature offset). An altimeter set to 29.92
//!   reads pressure altitude, and on a standard day field elevation. The Cessna 172 flies in this one.
//! - `Us1976`: the standard day referenced to the ellipsoid, as the SR-71's recorded flights were flown (at Mach 3
//!   the 32 m of geoid at Westchester are immaterial); kept bit for bit for them.
//! - `Weather`: the day's real air (`atmos`): a column of levels referenced to mean sea level and anchored at the
//!   station by its QNH, with the wind field (mean, turbulence, thermals, microbursts) a function of place and time.
//!   Only a scenario with `wx` directives selects it.
use crate::air::{Day, Standard};
use crate::atmos::Weather;
use crate::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use crate::frames::{v, Body, Frame, Inertial, Ned, Rot, V};
use crate::num::{self, Angle, Scalar};
use crate::terrain::Terrain;
use crate::time::Time;
use crate::weather::Wind;
use core::cell::Cell;

/// Earth-centred, Earth-fixed. Private: the rest of the core never sees planet-fixed vectors.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Fixed;
impl Frame for Fixed {}

/// Which standard atmosphere the world uses. See the module notes.
#[derive(Clone, Debug, PartialEq)]
pub enum AirModel {
    Msl { standard: Box<Standard>, day: Day },
    Us1976(Box<Standard>),
    Weather { standard: Box<Standard>, weather: Box<Weather> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Earth {
    pub terrain: Terrain,
    pub air: AirModel,
    /// The steady wind by height above the ground (`weather`). Calm unless a scenario gives one.
    pub wind: Wind,
    /// The last few answers of the ellipsoid's geometry (`Fixes`). Not state: it never changes an answer.
    pub fixes: Fixes,
}

/// Where an inertial position is on the rotating ellipsoid at a time: latitude and longitude (rad), height (m) and
/// the local north-east-down axes. A function of the time and the position alone (no terrain, no weather).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Fix<T = f64> {
    lat: T,
    lon: T,
    altitude: T,
    ned: Rot<Ned, Inertial, T>,
}

impl Fix {
    /// The same fix as constants of another scalar (for `f64`, itself).
    fn lift<T: Scalar>(self) -> Fix<T> {
        Fix { lat: T::from_f64(self.lat), lon: T::from_f64(self.lon), altitude: T::from_f64(self.altitude), ned: self.ned.lift() }
    }
}

/// Radians as degrees, the arithmetic of `Angle::degrees`.
fn degrees<T: Scalar>(radians: T) -> T {
    radians * 180.0 / core::f64::consts::PI
}

const FIXES: usize = 16;

/// A memo of `Fix` by the exact bits of the time and position asked. One force evaluation asks for the same
/// point several times (the air, the ground under it, the wind, each strut twice), and the tick's end is the next
/// tick's start; the geodetic iteration and its trigonometry are the cost of every one of those questions. An
/// answer found here is the answer that would have been computed, bit for bit, so two Earths are equal whatever
/// their memos hold, and a clone may share or lose the entries freely.
///
/// Only the `f64` world uses it: asked in a scalar that carries derivatives, the Earth works the fix out each time,
/// derivatives with it (the key is the value's bits, which say nothing of them).
#[derive(Clone, Debug, Default)]
pub struct Fixes {
    keys: [Cell<[u64; 4]>; FIXES],
    found: [Cell<Option<Fix>>; FIXES],
    next: Cell<usize>,
}

impl PartialEq for Fixes {
    fn eq(&self, _: &Fixes) -> bool {
        true
    }
}

impl Fixes {
    fn get(&self, key: [u64; 4]) -> Option<Fix> {
        self.keys.iter().zip(&self.found).find(|(k, _)| k.get() == key).and_then(|(_, f)| f.get())
    }
    fn put(&self, key: [u64; 4], fix: Fix) {
        let i = self.next.get();
        self.keys[i].set(key);
        self.found[i].set(Some(fix));
        self.next.set((i + 1) % FIXES);
    }
}

impl Earth {
    pub const A: f64 = 6_378_137.0;
    pub const F: f64 = 1.0 / 298.257_223_563;
    pub const E2: f64 = Self::F * (2.0 - Self::F);
    pub const MU: f64 = 3.986_004_418e14;
    pub const J2: f64 = 1.082_626_68e-3;
    pub const SPIN: f64 = 7.292_115e-5;

    /// An Earth with level ground at one height above the ellipsoid, on a standard day.
    pub fn level(elevation: f64) -> Earth {
        Earth::over(Terrain::Level { elevation })
    }

    /// An Earth over the given terrain with the standard atmosphere referenced to mean sea level.
    pub fn over(terrain: Terrain) -> Earth {
        Earth { terrain, air: AirModel::Msl { standard: Box::default(), day: Day::STANDARD }, wind: Wind::Calm, fixes: Fixes::default() }
    }

    /// The same planet on another day (the atmosphere referenced to mean sea level).
    pub fn on_day(self, day: Day) -> Earth {
        let standard = match self.air {
            AirModel::Msl { standard, .. } | AirModel::Us1976(standard) | AirModel::Weather { standard, .. } => standard,
        };
        Earth { air: AirModel::Msl { standard, day }, ..self }
    }

    /// The same planet in the day's real air (`atmos`): its column and its wind field. The steady `wind` is not used.
    pub fn with_weather(self, weather: Weather) -> Earth {
        Earth { air: AirModel::Weather { standard: Box::default(), weather: Box::new(weather) }, wind: Wind::Calm, ..self }
    }

    /// The day's weather, if the world has one.
    pub fn weather(&self) -> Option<&Weather> {
        match &self.air {
            AirModel::Weather { weather, .. } => Some(weather),
            _ => None,
        }
    }

    /// The same planet with a steady wind field.
    pub fn with_wind(self, wind: Wind) -> Earth {
        Earth { wind, ..self }
    }

    /// The day the atmosphere is on (standard for `Us1976`).
    pub fn day(&self) -> Day {
        match self.air {
            AirModel::Msl { day, .. } => day,
            AirModel::Us1976(_) => Day::STANDARD,
            // The nearest "ISA + dT" day: the QNH and the station's deviation. Only for callers that want one number.
            AirModel::Weather { ref weather, .. } => Day::parse(weather.column.qnh, 0.0).unwrap_or(Day::STANDARD),
        }
    }

    /// The standard atmosphere's layer table, for air-data computations.
    pub fn standard(&self) -> &Standard {
        match &self.air {
            AirModel::Msl { standard, .. } | AirModel::Us1976(standard) | AirModel::Weather { standard, .. } => standard,
        }
    }

    /// The same planet with the 1976 standard atmosphere.
    pub fn with_us1976(self) -> Earth {
        Earth { air: AirModel::Us1976(Box::default()), ..self }
    }

    fn spin<T: Scalar>() -> V<Inertial, T> {
        v(T::ZERO, T::ZERO, T::from_f64(Self::SPIN))
    }

    /// How far the planet has turned since the epoch.
    fn turned(t: Time) -> (f64, f64) {
        let angle = Self::SPIN * t.seconds();
        (num::sin(angle), num::cos(angle))
    }
    /// Between the inertial and the planet-fixed frame, given the sine and cosine of the angle turned.
    fn to_fixed<T: Scalar>(p: V<Inertial, T>, (s, c): (f64, f64)) -> V<Fixed, T> {
        v(p.x * c + p.y * s, p.y * c - p.x * s, p.z)
    }
    fn to_inertial<T: Scalar>(p: V<Fixed, T>, (s, c): (f64, f64)) -> V<Inertial, T> {
        v(p.x * c - p.y * s, p.x * s + p.y * c, p.z)
    }

    /// The point's place on the ellipsoid and its local axes: for `f64`, from the memo when this exact question was
    /// asked before.
    fn fix<T: Scalar>(&self, t: Time, pos: V<Inertial, T>) -> Fix<T> {
        if !T::PLAIN {
            return Self::fix_of(t, pos);
        }
        let pos = pos.value();
        let key = [t.seconds().to_bits(), pos.x.to_bits(), pos.y.to_bits(), pos.z.to_bits()];
        if let Some(fix) = self.fixes.get(key) {
            return fix.lift();
        }
        let fix = Self::fix_of(t, pos);
        self.fixes.put(key, fix);
        fix.lift()
    }

    /// The fix, computed.
    fn fix_of<T: Scalar>(t: Time, pos: V<Inertial, T>) -> Fix<T> {
        let turned = Self::turned(t);
        let (lat, lon, altitude) = Self::geodetic(Self::to_fixed(pos, turned));
        let (sl, cl) = (num::sin(lat), num::cos(lat));
        let (so, co) = (num::sin(lon), num::cos(lon));
        let north = Self::to_inertial(v(-sl * co, -sl * so, cl), turned);
        let east = Self::to_inertial(v(-so, co, T::ZERO), turned);
        let down = Self::to_inertial(v(-cl * co, -cl * so, -sl), turned);
        Fix { lat, lon, altitude, ned: Rot::from_axes(north, east, down) }
    }

    /// Geodetic latitude, longitude and height of a planet-fixed position.
    /// Fixed iteration count, so the cost and the bits are the same every call. In a scalar that carries
    /// derivatives the six passes are differentiated as they run.
    fn geodetic<T: Scalar>(fixed: V<Fixed, T>) -> (T, T, T) {
        let p = num::sqrt(fixed.x * fixed.x + fixed.y * fixed.y);
        let lon = num::atan2(fixed.y, fixed.x);
        let mut lat = num::atan2(fixed.z, p * (1.0 - Self::E2));
        let mut h = T::ZERO;
        for _ in 0..6 {
            let s = num::sin(lat);
            let n = T::from_f64(Self::A) / num::sqrt(T::ONE - s * Self::E2 * s);
            h = p / num::cos(lat) - n;
            lat = num::atan2(fixed.z, p * (T::ONE - n * Self::E2 / (n + h)));
        }
        (lat, lon, h)
    }
}

impl<T: Scalar> Env<T> for Earth {
    fn span_gradient(&self, t: Time, pos: V<Inertial>, att: Rot<Body, Inertial>, span: f64, length: f64) -> Option<[f64; 3]> {
        self.weather()?;
        Some(crate::atmos::span_gradient::<Earth>(self, t, pos, &att, span, length))
    }
    fn moisture(&self, t: Time, pos: V<Inertial>) -> Option<f64> {
        // The column's dew point at this height, as a mixing ratio at its pressure.
        let weather = self.weather()?;
        let Fix { lat, lon, altitude: h, .. } = self.fix(t, pos);
        let geoid = self.terrain.ground(degrees(lat), degrees(lon)).geoid;
        let s = weather.column.sample(h - geoid);
        let e = crate::atmos::moist::saturation_pressure(s.dew_point.min(s.temperature));
        Some(crate::atmos::moist::EPSILON * e / (s.pressure - e).max(1.0))
    }
    fn sun_elevation(&self, t: Time, pos: V<Inertial>) -> Option<f64> {
        // The weather's valid time (`wx time`) at tick zero, and the flight's time since.
        let utc = self.weather()?.utc?;
        let Fix { lat, lon, .. } = self.fix(t, pos);
        Some(crate::atmos::surface::sun_elevation(utc + t.seconds(), lat, lon))
    }
    fn gravity(&self, _t: Time, pos: V<Inertial, T>) -> V<Inertial, T> {
        let r2 = pos.dot(pos);
        let r = num::sqrt(r2);
        let k = T::from_f64(1.5 * Self::J2 * Self::A * Self::A) / r2;
        let z2 = pos.z * 5.0 * pos.z / r2;
        let g = T::from_f64(-Self::MU) / (r2 * r);
        let one = T::ONE;
        v(g * pos.x * (k * (one - z2) + 1.0), g * pos.y * (k * (one - z2) + 1.0), g * pos.z * (k * (T::from_f64(3.0) - z2) + 1.0))
    }

    fn atmosphere(&self, t: Time, pos: V<Inertial, T>) -> Atmosphere<T> {
        let Fix { lat, lon, altitude: h, .. } = self.fix(t, pos);
        match self.air {
            AirModel::Msl { ref standard, day } => {
                let geoid = self.terrain.ground(degrees(lat), degrees(lon)).geoid;
                match standard.on_day(&day, h - geoid) {
                    None => Atmosphere::Vacuum,
                    Some(air) => {
                        let wind = self.wind(t, pos);
                        let still = Self::spin().cross(pos);
                        let velocity = if wind == V::ZERO { still } else { still + wind };
                        Atmosphere::Gas {
                            density: air.density,
                            speed_of_sound: air.speed_of_sound(),
                            velocity,
                            temperature: air.temperature,
                        }
                    }
                }
            }
            AirModel::Weather { ref weather, .. } => {
                let geoid = self.terrain.ground(degrees(lat), degrees(lon)).geoid;
                match weather.column.air(h - geoid) {
                    None => Atmosphere::Vacuum,
                    Some(air) => {
                        let velocity = Self::spin().cross(pos) + self.wind(t, pos);
                        // The column's `air` carries the virtual temperature (right for the gas law and the speed of
                        // sound); a thermometer reads the dry-bulb one, below it by the moisture's share.
                        let sample = weather.column.sample((h - geoid).value());
                        let temperature = air.temperature * (sample.temperature / sample.virtual_temperature);
                        Atmosphere::Gas { density: air.density, speed_of_sound: air.speed_of_sound(), velocity, temperature }
                    }
                }
            }
            AirModel::Us1976(ref standard) => match standard.at(h) {
                None => Atmosphere::Vacuum,
                Some(air) => {
                    let wind = self.wind(t, pos);
                    let still = Self::spin().cross(pos);
                    let velocity = if wind == V::ZERO { still } else { still + wind };
                    Atmosphere::Gas { density: air.density, speed_of_sound: air.speed_of_sound(), velocity, temperature: air.temperature }
                }
            },
        }
    }

    fn surface(&self, t: Time, pos: V<Inertial, T>) -> SurfaceProbe<T> {
        let Fix { lat, lon, altitude, ned } = self.fix(t, pos);
        let ground = self.terrain.ground(degrees(lat), degrees(lon));
        // Metres per degree along the meridian and the parallel at this latitude.
        let s = num::sin(lat);
        let w = num::sqrt(T::ONE - s * Self::E2 * s);
        let per_degree = core::f64::consts::PI / 180.0;
        let north_m = T::from_f64(Self::A * (1.0 - Self::E2)) / (w * w * w) * per_degree;
        let east_m = T::from_f64(Self::A) / w * num::cos(lat) * per_degree;
        let tilt = v(-ground.per_degree_north / north_m, -ground.per_degree_east / east_m, -T::ONE);
        SurfaceProbe {
            depth: ground.height - altitude,
            normal: ned.apply(tilt).unit().unwrap_or(-ned.apply(v(T::ZERO, T::ZERO, T::ONE))),
            velocity: Self::spin().cross(pos),
        }
    }

    fn axes(&self, t: Time, pos: V<Inertial, T>) -> (Rot<Ned, Inertial, T>, V<Inertial, T>) {
        (self.fix(t, pos).ned, Self::spin().cross(pos))
    }

    fn locate(&self, t: Time, pos: V<Inertial, T>) -> Local<T> {
        let Fix { lat, lon, altitude, ned } = self.fix(t, pos);
        Local {
            at: Geodetic::from_angles(Angle::from_radians(lat.value()), Angle::from_radians(lon.value())),
            altitude,
            geoid: self.terrain.ground(degrees(lat), degrees(lon)).geoid,
            ned,
            frame_velocity: Self::spin().cross(pos),
            frame_spin: Self::spin(),
        }
    }

    /// The steady wind at a point: the field's wind at the point's height above the ground under it.
    fn wind(&self, t: Time, pos: V<Inertial, T>) -> V<Inertial, T> {
        if let AirModel::Weather { ref weather, .. } = self.air {
            let Fix { lat, lon, altitude, ned } = self.fix(t, pos);
            let ground = self.terrain.ground(degrees(lat), degrees(lon));
            let [north, east] = weather.local(lat, lon);
            let w = weather.wind(t.seconds(), north, east, altitude - ground.geoid, altitude - ground.height);
            return ned.apply(v(w[0], w[1], w[2]));
        }
        match self.wind {
            Wind::Calm => V::ZERO,
            Wind::Field { .. } => {
                let Fix { lat, lon, altitude, ned } = self.fix(t, pos);
                let ground = self.terrain.ground(degrees(lat), degrees(lon)).height;
                ned.apply(self.wind.at(altitude - ground))
            }
        }
    }

    fn place(&self, t: Time, at: Geodetic, altitude: T) -> V<Inertial, T> {
        let (sl, cl) = (at.lat().sin(), at.lat().cos());
        let n = Self::A / num::sqrt(1.0 - Self::E2 * sl * sl);
        let fixed = v((altitude + n) * cl * at.lon().cos(), (altitude + n) * cl * at.lon().sin(), (altitude + n * (1.0 - Self::E2)) * sl);
        Self::to_inertial(fixed, Self::turned(t))
    }
}
