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
use crate::air::{Day, Standard};
use crate::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use crate::frames::{v, Frame, Inertial, Ned, Rot, V};
use crate::num::{self, Angle};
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
struct Fix {
    lat: f64,
    lon: f64,
    altitude: f64,
    ned: Rot<Ned, Inertial>,
}

const FIXES: usize = 16;

/// A memo of `Fix` by the exact bits of the time and position asked. One force evaluation asks for the same
/// point several times (the air, the ground under it, the wind, each strut twice), and the tick's end is the next
/// tick's start; the geodetic iteration and its trigonometry are the cost of every one of those questions. An
/// answer found here is the answer that would have been computed, bit for bit, so two Earths are equal whatever
/// their memos hold, and a clone may share or lose the entries freely.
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
            AirModel::Msl { standard, .. } | AirModel::Us1976(standard) => standard,
        };
        Earth { air: AirModel::Msl { standard, day }, ..self }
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
        }
    }

    /// The standard atmosphere's layer table, for air-data computations.
    pub fn standard(&self) -> &Standard {
        match &self.air {
            AirModel::Msl { standard, .. } | AirModel::Us1976(standard) => standard,
        }
    }

    /// The same planet with the 1976 standard atmosphere.
    pub fn with_us1976(self) -> Earth {
        Earth { air: AirModel::Us1976(Box::default()), ..self }
    }

    fn spin() -> V<Inertial> {
        v(0.0, 0.0, Self::SPIN)
    }

    /// How far the planet has turned since the epoch.
    fn turned(t: Time) -> (f64, f64) {
        let angle = Self::SPIN * t.seconds();
        (num::sin(angle), num::cos(angle))
    }
    /// Between the inertial and the planet-fixed frame, given the sine and cosine of the angle turned.
    fn to_fixed(p: V<Inertial>, (s, c): (f64, f64)) -> V<Fixed> {
        v(p.x * c + p.y * s, p.y * c - p.x * s, p.z)
    }
    fn to_inertial(p: V<Fixed>, (s, c): (f64, f64)) -> V<Inertial> {
        v(p.x * c - p.y * s, p.x * s + p.y * c, p.z)
    }

    /// The point's place on the ellipsoid and its local axes, from the memo when this exact question was asked
    /// before.
    fn fix(&self, t: Time, pos: V<Inertial>) -> Fix {
        let key = [t.seconds().to_bits(), pos.x.to_bits(), pos.y.to_bits(), pos.z.to_bits()];
        if let Some(fix) = self.fixes.get(key) {
            return fix;
        }
        let turned = Self::turned(t);
        let (lat, lon, altitude) = Self::geodetic(Self::to_fixed(pos, turned));
        let (sl, cl) = (num::sin(lat), num::cos(lat));
        let (so, co) = (num::sin(lon), num::cos(lon));
        let north = Self::to_inertial(v(-sl * co, -sl * so, cl), turned);
        let east = Self::to_inertial(v(-so, co, 0.0), turned);
        let down = Self::to_inertial(v(-cl * co, -cl * so, -sl), turned);
        let fix = Fix { lat, lon, altitude, ned: Rot::from_axes(north, east, down) };
        self.fixes.put(key, fix);
        fix
    }

    /// Geodetic latitude, longitude and height of a planet-fixed position.
    /// Fixed iteration count, so the cost and the bits are the same every call.
    fn geodetic(fixed: V<Fixed>) -> (f64, f64, f64) {
        let p = num::sqrt(fixed.x * fixed.x + fixed.y * fixed.y);
        let lon = num::atan2(fixed.y, fixed.x);
        let mut lat = num::atan2(fixed.z, p * (1.0 - Self::E2));
        let mut h = 0.0;
        for _ in 0..6 {
            let s = num::sin(lat);
            let n = Self::A / num::sqrt(1.0 - Self::E2 * s * s);
            h = p / num::cos(lat) - n;
            lat = num::atan2(fixed.z, p * (1.0 - Self::E2 * n / (n + h)));
        }
        (lat, lon, h)
    }
}

impl Env for Earth {
    fn gravity(&self, _t: Time, pos: V<Inertial>) -> V<Inertial> {
        let r2 = pos.dot(pos);
        let r = num::sqrt(r2);
        let k = 1.5 * Self::J2 * Self::A * Self::A / r2;
        let z2 = 5.0 * pos.z * pos.z / r2;
        let g = -Self::MU / (r2 * r);
        v(g * pos.x * (1.0 + k * (1.0 - z2)), g * pos.y * (1.0 + k * (1.0 - z2)), g * pos.z * (1.0 + k * (3.0 - z2)))
    }

    fn atmosphere(&self, t: Time, pos: V<Inertial>) -> Atmosphere {
        let Fix { lat, lon, altitude: h, .. } = self.fix(t, pos);
        match self.air {
            AirModel::Msl { ref standard, day } => {
                let geoid = self.terrain.ground(Angle::from_radians(lat).degrees(), Angle::from_radians(lon).degrees()).geoid;
                match standard.on_day(&day, h - geoid) {
                    None => Atmosphere::Vacuum,
                    Some(air) => {
                        let wind = self.wind(t, pos);
                        let still = Self::spin().cross(pos);
                        let velocity = if wind == V::ZERO { still } else { still + wind };
                        Atmosphere::Gas { density: air.density, speed_of_sound: air.speed_of_sound(), velocity }
                    }
                }
            }
            AirModel::Us1976(ref standard) => match standard.at(h) {
                None => Atmosphere::Vacuum,
                Some(air) => {
                    let wind = self.wind(t, pos);
                    let still = Self::spin().cross(pos);
                    let velocity = if wind == V::ZERO { still } else { still + wind };
                    Atmosphere::Gas { density: air.density, speed_of_sound: air.speed_of_sound(), velocity }
                }
            },
        }
    }

    fn surface(&self, t: Time, pos: V<Inertial>) -> SurfaceProbe {
        let local = self.locate(t, pos);
        let ground = self.terrain.ground(local.at.lat().degrees(), local.at.lon().degrees());
        // Metres per degree along the meridian and the parallel at this latitude.
        let s = local.at.lat().sin();
        let w = num::sqrt(1.0 - Self::E2 * s * s);
        let per_degree = core::f64::consts::PI / 180.0;
        let north_m = Self::A * (1.0 - Self::E2) / (w * w * w) * per_degree;
        let east_m = Self::A / w * local.at.lat().cos() * per_degree;
        let tilt = v(-ground.per_degree_north / north_m, -ground.per_degree_east / east_m, -1.0);
        SurfaceProbe {
            depth: ground.height - local.altitude,
            normal: local.ned.apply(tilt).unit().unwrap_or(-local.ned.apply(v(0.0, 0.0, 1.0))),
            velocity: local.frame_velocity,
        }
    }

    fn locate(&self, t: Time, pos: V<Inertial>) -> Local {
        let Fix { lat, lon, altitude, ned } = self.fix(t, pos);
        Local {
            at: Geodetic::from_angles(Angle::from_radians(lat), Angle::from_radians(lon)),
            altitude,
            geoid: self.terrain.ground(Angle::from_radians(lat).degrees(), Angle::from_radians(lon).degrees()).geoid,
            ned,
            frame_velocity: Self::spin().cross(pos),
            frame_spin: Self::spin(),
        }
    }

    /// The steady wind at a point: the field's wind at the point's height above the ground under it.
    fn wind(&self, t: Time, pos: V<Inertial>) -> V<Inertial> {
        match self.wind {
            Wind::Calm => V::ZERO,
            Wind::Field { .. } => {
                let local = self.locate(t, pos);
                let ground = self.terrain.ground(local.at.lat().degrees(), local.at.lon().degrees()).height;
                local.ned.apply(self.wind.at(local.altitude - ground))
            }
        }
    }

    fn place(&self, t: Time, at: Geodetic, altitude: f64) -> V<Inertial> {
        let (sl, cl) = (at.lat().sin(), at.lat().cos());
        let n = Self::A / num::sqrt(1.0 - Self::E2 * sl * sl);
        let fixed = v((n + altitude) * cl * at.lon().cos(), (n + altitude) * cl * at.lon().sin(), (n * (1.0 - Self::E2) + altitude) * sl);
        Self::to_inertial(fixed, Self::turned(t))
    }
}
