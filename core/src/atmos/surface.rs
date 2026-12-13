//! The sun and the ground: how hard the surface heats the air, which sets the convective boundary layer.
//!
//! - Sun elevation: the NOAA solar calculator's low-precision equations (declination and equation of time from the
//!   fractional year; NOAA Global Monitoring Laboratory, "General Solar Position Calculations"), good to a few tenths
//!   of a degree: ample for heating.
//! - Incoming short-wave and net radiation, Holtslag and van Ulden (1983), J. Climate Appl. Meteor. 22, 517, eqs. 14,
//!   15 (as implemented in the open dmit/vanulden.py; the paper itself was not read): K = (a1 sin(phi) + a2)
//!   (1 + b1 N^b2), a1 = 1041, a2 = -69 W/m^2, b1 = -0.75, b2 = 3.4; Q* = ((1 - r) K + c1 T^6 - sigma T^4 + c2 N) /
//!   (1 + c3), c1 = 5.31e-13, c2 = 60, c3 = 0.12; soil heat G = 0.1 Q*.
//! - Sensible heat, the modified Priestley-Taylor partition (de Rooy and Holtslag 1999, J. Appl. Meteor. 38, 533;
//!   De Bruin and Holtslag 1982): H = ((1 - alpha) + gamma/s) / (1 + gamma/s) (Q* - G) - beta, beta = 20 W/m^2.
//! - Convective velocity scale, Deardorff: w* = (g / T  H / (rho c_p)  z_i)^(1/3) (Allen 2006, eq. 9).
//!
//! Land kinds carry an albedo, a Priestley-Taylor alpha (how wet: 1 for well-watered grass) and a roughness length.
//! These are typical textbook values, CHOSEN, not taken from one table: grass and crop well watered (alpha 1), forest
//! (alpha 1, dark, rough), city (alpha 0.5), desert (alpha 0.1, bright), water (no sensible heat to speak of by day),
//! snow (bright, cold).
use crate::num;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Land {
    Grass,
    Crop,
    Forest,
    Urban,
    Water,
    Desert,
    Snow,
}

impl Land {
    pub fn parse(s: &str) -> Option<Land> {
        Some(match s {
            "grass" => Land::Grass,
            "crop" => Land::Crop,
            "forest" => Land::Forest,
            "urban" => Land::Urban,
            "water" => Land::Water,
            "desert" => Land::Desert,
            "snow" => Land::Snow,
            _ => return None,
        })
    }
    /// Albedo, Priestley-Taylor alpha, roughness length (m).
    pub fn properties(self) -> (f64, f64, f64) {
        match self {
            Land::Grass => (0.23, 1.0, 0.03),
            Land::Crop => (0.20, 1.0, 0.1),
            Land::Forest => (0.12, 1.0, 1.0),
            Land::Urban => (0.18, 0.5, 1.0),
            Land::Water => (0.08, 1.3, 0.0002),
            Land::Desert => (0.30, 0.1, 0.005),
            Land::Snow => (0.80, 1.0, 0.001),
        }
    }
}

/// Sun elevation, radians, at `utc` seconds since 1970 for latitude and longitude in radians.
pub fn sun_elevation(utc: f64, lat: f64, lon: f64) -> f64 {
    let days = utc / 86_400.0;
    // Day of year and hour (UTC) from the Unix epoch: whole days since 1970-01-01, years by the Gregorian rule.
    let mut day = days.floor() as i64;
    let hour = (days - days.floor()) * 24.0;
    let mut year = 1970;
    loop {
        let len = if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 { 366 } else { 365 };
        if day < len {
            break;
        }
        day -= len;
        year += 1;
    }
    let len = if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 { 366.0 } else { 365.0 };
    let g = 2.0 * core::f64::consts::PI / len * (day as f64 + (hour - 12.0) / 24.0);
    let decl = 0.006918 - 0.399912 * num::cos(g) + 0.070257 * num::sin(g) - 0.006758 * num::cos(2.0 * g) + 0.000907 * num::sin(2.0 * g)
        - 0.002697 * num::cos(3.0 * g)
        + 0.00148 * num::sin(3.0 * g);
    let eqtime =
        229.18 * (0.000075 + 0.001868 * num::cos(g) - 0.032077 * num::sin(g) - 0.014615 * num::cos(2.0 * g) - 0.040849 * num::sin(2.0 * g));
    let minutes = hour * 60.0 + eqtime + 4.0 * lon * 180.0 / core::f64::consts::PI;
    let ha = (minutes / 4.0 - 180.0) * core::f64::consts::PI / 180.0;
    let cos_zenith = num::sin(lat) * num::sin(decl) + num::cos(lat) * num::cos(decl) * num::cos(ha);
    num::asin(cos_zenith.clamp(-1.0, 1.0))
}

/// Surface sensible heat flux, W/m^2, for a sun elevation (rad), cloud fraction (0..1), air temperature (K), pressure
/// (Pa) and land kind. Zero or negative by night (the stable layer: no thermals).
pub fn sensible_heat(elevation: f64, cloud: f64, t: f64, p: f64, land: Land) -> f64 {
    let (albedo, alpha, _) = land.properties();
    let n = cloud.clamp(0.0, 1.0);
    let k = ((1041.0 * num::sin(elevation) - 69.0) * (1.0 - 0.75 * num::pow(n, 3.4))).max(0.0);
    let t3 = t * t * t;
    let q = ((1.0 - albedo) * k + 5.31e-13 * t3 * t3 - 5.670_374e-8 * t3 * t + 60.0 * n) / 1.12;
    let g = 0.1 * q;
    // gamma / s: the psychrometric constant over the slope of the saturation specific humidity.
    let c = t - 273.15;
    let es = 611.2 * num::exp(17.67 * c / (c + 243.5));
    let des = es * 17.67 * 243.5 / ((c + 243.5) * (c + 243.5));
    let s = 0.622 * des / p;
    let gamma = 1004.67 / 2.501e6;
    let r = gamma / s;
    let h = ((1.0 - alpha) + r) / (1.0 + r) * (q - g) - 20.0;
    if land == Land::Water {
        return h.min(10.0);
    }
    h
}

/// Deardorff's convective velocity scale, m/s, for a sensible heat flux `h` (W/m^2), temperature `t` (K), density
/// `rho` and the mixed layer's depth `zi` (m). Zero for a downward flux.
pub fn convective_velocity(h: f64, t: f64, rho: f64, zi: f64) -> f64 {
    if h <= 0.0 || zi <= 0.0 {
        return 0.0;
    }
    num::pow(9.806_65 / t * h / (rho * 1004.67) * zi, 1.0 / 3.0)
}
