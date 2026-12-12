//! What the column means to a pilot: pressure and density altitude, the altimeter's error, true against calibrated
//! airspeed, the stall's true speed, and the carburettor's icing risk.
//!
//! - Calibrated airspeed from impact pressure (subsonic, St Venant): V_c = a0 sqrt(5 ((q_c / p0 + 1)^(2/7) - 1)),
//!   q_c = p ((1 + 0.2 M^2)^3.5 - 1) (NACA Report 1135 eq. 44 with gamma 1.4; FAA AC 43-6 / the airspeed indicator's
//!   calibration law).
//! - An airplane stalls at its calibrated (to first order, equivalent) airspeed; its true speed at the stall is that
//!   over sqrt(sigma), sigma = rho / rho0 (PHAK FAA-H-8083-25C ch. 11: indicated stall speed does not change with
//!   altitude, true stall speed rises with density altitude).
use super::column::Column;
use crate::air::{self, Standard, GAMMA, P0, R, RHO0};
use crate::num;

/// Air data at a height in a column.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AirData {
    /// Pressure altitude, m (standard geopotential altitude of the static pressure).
    pub pressure_altitude: f64,
    /// Density altitude, m.
    pub density_altitude: f64,
    /// What an altimeter set to the column's QNH reads, m; minus the true height MSL.
    pub altimeter_error: f64,
    /// Temperature (K), dew point (K), relative humidity (0..1), the deviation from the standard at this pressure
    /// altitude (K).
    pub temperature: f64,
    pub dew_point: f64,
    pub humidity: f64,
    pub isa_deviation: f64,
    /// Density ratio to sea level standard.
    pub sigma: f64,
}

pub fn at(column: &Column, msl: f64) -> AirData {
    let std = Standard::new();
    let s = column.sample(msl);
    let pa = std.pressure_altitude(s.pressure);
    let da = std.density_altitude(s.density);
    let indicated = air::indicated_altitude(&std, s.pressure, column.qnh);
    let msl_geo = air::geopotential(msl);
    AirData {
        pressure_altitude: pa,
        density_altitude: da,
        altimeter_error: indicated - msl_geo,
        temperature: s.temperature,
        dew_point: s.dew_point,
        humidity: super::moist::relative_humidity(s.temperature, s.dew_point),
        isa_deviation: s.temperature - std.temperature_at(pa),
        sigma: s.density / RHO0,
    }
}

/// Calibrated airspeed (m/s) for true airspeed `tas` in air of pressure `p` and temperature `t`.
pub fn calibrated(tas: f64, p: f64, t: f64) -> f64 {
    let a = num::sqrt(GAMMA * R * t);
    let m = tas / a;
    let qc = p * (num::pow(1.0 + 0.2 * m * m, 3.5) - 1.0);
    air::a0() * num::sqrt(5.0 * (num::pow(qc / P0 + 1.0, 2.0 / 7.0) - 1.0))
}

/// True airspeed (m/s) for calibrated `cas` in air of pressure `p` and temperature `t`: the inverse.
pub fn true_airspeed(cas: f64, p: f64, t: f64) -> f64 {
    let a0 = air::a0();
    let qc = P0 * (num::pow(1.0 + 0.2 * (cas / a0) * (cas / a0), 3.5) - 1.0);
    let m = num::sqrt(5.0 * (num::pow(qc / p + 1.0, 2.0 / 7.0) - 1.0));
    m * num::sqrt(GAMMA * R * t)
}

/// True airspeed at the stall for a calibrated stall speed `vs_cas` at `msl` in the column, m/s.
pub fn stall_true_airspeed(column: &Column, msl: f64, vs_cas: f64) -> f64 {
    let s = column.sample(msl);
    true_airspeed(vs_cas, s.pressure, s.virtual_temperature)
}
