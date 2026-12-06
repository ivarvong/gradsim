//! The U.S. Standard Atmosphere, 1976 (NOAA-S/T 76-1562, NASA-TM-X-74335, October 1976), from its
//! defining constants and layer table to 86 km geometric altitude, plus the gas-dynamic helpers an
//! air-data system needs: Sutherland viscosity, total temperature and pressure, equivalent airspeed.
//!
//! Defining constants (NOAA-S/T 76-1562, part 1, tables 2 and 4): sea-level pressure 101 325 Pa and
//! temperature 288.15 K; g0 = 9.806 65 m/s^2; R* = 8 314.32 J/(kmol K); molar mass of air 28.9644 kg/kmol;
//! effective Earth radius for geopotential altitude r0 = 6 356 766 m; Sutherland's beta = 1.458e-6
//! kg/(s m K^0.5) and S = 110.4 K; gamma = 1.4. Layer base temperatures and lapse rates are the standard's
//! table 4; base pressures are derived from them here rather than copied, so the layers join exactly.
//! The checks in `tests/air.rs` compare with the standard's printed Table I.
use crate::num::{self, Scalar};

pub const P0: f64 = 101_325.0;
pub const T0: f64 = 288.15;
pub const G0: f64 = 9.806_65;
pub const R_STAR: f64 = 8_314.32;
pub const MOLAR_MASS: f64 = 28.964_4;
/// Specific gas constant of air, J/(kg K), R* / M0.
pub const R: f64 = R_STAR / MOLAR_MASS;
pub const GAMMA: f64 = 1.4;
pub const R0: f64 = 6_356_766.0;
pub const RHO0: f64 = P0 / (R * T0);
/// Sea-level speed of sound, m/s.
pub fn a0() -> f64 {
    num::sqrt(GAMMA * R * T0)
}
const SUTHERLAND_BETA: f64 = 1.458e-6;
const SUTHERLAND_S: f64 = 110.4;

/// Geopotential base altitude (m) and lapse rate (K/m) of each layer to 84.852 km geopotential (86 km geometric).
const LAYERS: [(f64, f64); 7] =
    [(0.0, -0.0065), (11_000.0, 0.0), (20_000.0, 0.001), (32_000.0, 0.0028), (47_000.0, 0.0), (51_000.0, -0.0028), (71_000.0, -0.002)];
pub const TOP_GEOPOTENTIAL: f64 = 84_852.0;
/// Geometric altitude of the standard's top layer boundary.
pub const TOP_GEOMETRIC: f64 = 86_000.0;

/// State of the air at one altitude, in the scalar the altitude was given in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Air<T = f64> {
    /// Kinetic temperature, K.
    pub temperature: T,
    /// Static pressure, Pa.
    pub pressure: T,
    /// Density, kg/m^3.
    pub density: T,
}

impl<T: Scalar> Air<T> {
    pub fn speed_of_sound(&self) -> T {
        num::sqrt(self.temperature * (GAMMA * R))
    }
}

impl Air {
    /// Dynamic viscosity by Sutherland's law, Pa s (the standard's equation 51).
    pub fn viscosity(&self) -> f64 {
        viscosity(self.temperature)
    }
}

pub fn viscosity(temperature: f64) -> f64 {
    SUTHERLAND_BETA * temperature * num::sqrt(temperature) / (temperature + SUTHERLAND_S)
}

/// Geopotential altitude for a geometric altitude, m (the standard's equation 18).
pub fn geopotential<T: Scalar>(z: T) -> T {
    z * R0 / (z + R0)
}

/// The atmosphere with each layer's base temperature and pressure worked out once from the layer table.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Standard {
    /// Geopotential base, lapse rate, base temperature, base pressure.
    bases: [(f64, f64, f64, f64); 7],
}

impl Default for Standard {
    fn default() -> Self {
        Standard::new()
    }
}

impl Standard {
    pub fn new() -> Standard {
        Standard { bases: bases() }
    }
    /// The standard atmosphere at geometric altitude `z` metres, or `None` above 86 km. Below sea level the
    /// lowest layer is extended (the standard itself tabulates to -5 km with the same law).
    pub fn at<T: Scalar>(&self, z: T) -> Option<Air<T>> {
        if !(z.is_finite() && z <= TOP_GEOMETRIC) {
            return None;
        }
        let h = geopotential(z);
        let (base, lapse, t, p) = self.bases.iter().rev().find(|(b, ..)| h >= *b).copied().unwrap_or(self.bases[0]);
        let (temperature, pressure) = within(lapse, t, p, h - base);
        Some(Air { temperature, pressure, density: pressure / (temperature * R) })
    }
}

fn bases() -> [(f64, f64, f64, f64); 7] {
    let mut out = [(0.0, 0.0, 0.0, 0.0); 7];
    let (mut t, mut p) = (T0, P0);
    for (i, (h, lapse)) in LAYERS.iter().enumerate() {
        out[i] = (*h, *lapse, t, p);
        let top = LAYERS.get(i + 1).map_or(TOP_GEOPOTENTIAL, |l| l.0);
        let (t1, p1) = within(*lapse, t, p, top - h);
        t = t1;
        p = p1;
    }
    out
}

/// Temperature and pressure `dh` metres of geopotential altitude above a layer base.
fn within<T: Scalar>(lapse: f64, t: f64, p: f64, dh: T) -> (T, T) {
    let k = G0 * MOLAR_MASS / R_STAR;
    if lapse == 0.0 {
        (T::from_f64(t), num::exp(dh * -k / t) * p)
    } else {
        let t1 = dh * lapse + t;
        (t1, num::pow(T::from_f64(t) / t1, k / lapse) * p)
    }
}

/// The day's weather at sea level: the pressure at mean sea level and a temperature offset from the standard
/// that holds at every pressure altitude (the "ISA + dT" convention of performance charts). Validated: both
/// finite, the pressure within the recorded extremes of sea-level pressure (about 870 to 1084 hPa) widened a
/// little, the offset within +-60 K.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Day {
    sea_level_pressure: f64,
    temperature_offset: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DayError {
    Pressure,
    Temperature,
}

impl Day {
    pub const STANDARD: Day = Day { sea_level_pressure: P0, temperature_offset: 0.0 };
    pub fn parse(sea_level_pressure: f64, temperature_offset: f64) -> Result<Day, DayError> {
        if !(sea_level_pressure.is_finite() && (85_000.0..=110_000.0).contains(&sea_level_pressure)) {
            Err(DayError::Pressure)
        } else if !(temperature_offset.is_finite() && temperature_offset.abs() <= 60.0) {
            Err(DayError::Temperature)
        } else {
            Ok(Day { sea_level_pressure, temperature_offset })
        }
    }
    pub fn sea_level_pressure(&self) -> f64 {
        self.sea_level_pressure
    }
    pub fn temperature_offset(&self) -> f64 {
        self.temperature_offset
    }
}

impl Standard {
    /// Standard temperature at geopotential pressure altitude `x`, K (the lowest layer extended below sea level).
    pub fn temperature_at<T: Scalar>(&self, x: T) -> T {
        let (base, lapse, t, _) = self.layer(x.value());
        (x - base) * lapse + t
    }

    /// Standard pressure at geopotential altitude `x`, Pa.
    pub fn pressure_at<T: Scalar>(&self, x: T) -> T {
        let (base, lapse, t, p) = self.layer(x.value());
        within(lapse, t, p, x - base).1
    }

    fn layer(&self, x: f64) -> (f64, f64, f64, f64) {
        self.bases.iter().rev().find(|(b, ..)| x >= *b).copied().unwrap_or(self.bases[0])
    }

    /// Pressure altitude (geopotential, m) of a static pressure: the standard altitude where the pressure is `p`.
    pub fn pressure_altitude(&self, p: f64) -> f64 {
        let k = G0 * MOLAR_MASS / R_STAR;
        let (base, lapse, t, pb) = self.bases.iter().rev().find(|(.., pb)| p <= *pb).copied().unwrap_or(self.bases[0]);
        if lapse == 0.0 {
            base - t / k * num::ln(p / pb)
        } else {
            base + t / lapse * (num::pow(p / pb, -lapse / k) - 1.0)
        }
    }

    /// The integral of 1/T over standard pressure altitude from 0 to `x`: the troposphere (extended below sea
    /// level) and the isothermal layer above it, continued isothermal past 20 km.
    fn inverse_temperature_integral<T: Scalar>(&self, x: T) -> T {
        let (_, lapse, t0, _) = self.bases[0];
        let (top, _, t1, _) = self.bases[1];
        if x <= top {
            num::ln((x * lapse + t0) / t0) / lapse
        } else {
            (x - top) / t1 + num::ln(t1 / t0) / lapse
        }
    }

    /// The air at geometric height `z` m above mean sea level on a non-standard day. Pressure altitude `x` follows
    /// from the hydrostatic equation with T = T_std(x) + dT: dH/dx = 1 + dT / T_std(x), from H = 0 where the
    /// pressure is the day's sea-level pressure; solved for x by Newton's method with a fixed number of steps.
    /// On the standard day this is `at(z)` to the bit. `None` above 86 km.
    ///
    /// In a scalar that carries derivatives the five Newton steps are differentiated as they run (the day is a
    /// constant): the derivative of the pressure altitude to the precision the iteration reaches.
    pub fn on_day<T: Scalar>(&self, day: &Day, z: T) -> Option<Air<T>> {
        if !(z.is_finite() && z <= TOP_GEOMETRIC) {
            return None;
        }
        let h = geopotential(z);
        let dt = day.temperature_offset;
        let x0 = self.pressure_altitude(day.sea_level_pressure);
        let g0 = self.inverse_temperature_integral(x0);
        let mut x = h + x0;
        for _ in 0..5 {
            let f = (x - x0) + (self.inverse_temperature_integral(x) - g0) * dt - h;
            x -= f / (T::from_f64(dt) / self.temperature_at(x) + 1.0);
        }
        let temperature = self.temperature_at(x) + dt;
        let pressure = self.pressure_at(x);
        Some(Air { temperature, pressure, density: pressure / (temperature * R) })
    }

    /// Density altitude (geopotential, m): the standard altitude with this density. Troposphere only.
    pub fn density_altitude(&self, density: f64) -> f64 {
        let n = G0 * MOLAR_MASS / (R_STAR * -LAYERS[0].1);
        T0 / -LAYERS[0].1 * (1.0 - num::pow(density / RHO0, 1.0 / (n - 1.0)))
    }
}

/// What an altimeter set to `setting` (Pa) reads for static pressure `p`: the difference of the two pressure
/// altitudes, metres (the standard altimeter relation; ICAO Doc 7488).
pub fn indicated_altitude(standard: &Standard, p: f64, setting: f64) -> f64 {
    standard.pressure_altitude(p) - standard.pressure_altitude(setting)
}

/// Pascals in an inch of mercury (the conventional value, 25.4 mm of mercury at 0 C and standard gravity).
pub const PA_PER_INHG: f64 = 3_386.389;

/// One-off lookup (builds the layer bases each call; hold a `Standard` for repeated use).
pub fn standard(z: f64) -> Option<Air> {
    Standard::new().at(z)
}

/// Ratio of total to static temperature for a perfect gas, `1 + (gamma - 1)/2 M^2`.
pub fn total_temperature_ratio(mach: f64) -> f64 {
    1.0 + 0.5 * (GAMMA - 1.0) * mach * mach
}

/// Ratio of total to static pressure, isentropic.
pub fn total_pressure_ratio(mach: f64) -> f64 {
    num::pow(total_temperature_ratio(mach), GAMMA / (GAMMA - 1.0))
}

/// Pitot pressure over static pressure as a pitot tube measures it: isentropic when subsonic, behind a normal
/// shock when supersonic (Rayleigh's pitot formula; NACA Report 1135, equation 100).
pub fn pitot_pressure_ratio(mach: f64) -> f64 {
    if mach <= 1.0 {
        return total_pressure_ratio(mach);
    }
    let g = GAMMA;
    let m2 = mach * mach;
    let a = num::pow((g + 1.0) * (g + 1.0) * m2 / (4.0 * g * m2 - 2.0 * (g - 1.0)), g / (g - 1.0));
    a * (1.0 - g + 2.0 * g * m2) / (g + 1.0)
}

/// Total-pressure ratio across a normal shock at Mach `mach` (1 when subsonic). NACA Report 1135, equation 99.
pub fn normal_shock_recovery(mach: f64) -> f64 {
    if mach <= 1.0 {
        return 1.0;
    }
    pitot_pressure_ratio(mach) / total_pressure_ratio(mach)
}

/// Equivalent airspeed, m/s: the sea-level speed with the same dynamic pressure.
pub fn equivalent_airspeed(density: f64, true_airspeed: f64) -> f64 {
    true_airspeed * num::sqrt(density / RHO0)
}

/// Reynolds number per metre.
pub fn reynolds_per_metre(air: &Air, speed: f64) -> f64 {
    air.density * speed / air.viscosity()
}
