//! Moist air: saturation vapour pressure, virtual temperature, relative humidity, the lifting condensation level.
//!
//! - Saturation vapour pressure over water, the form attributed to Bolton (1980), Mon. Wea. Rev. 108, 1046 (the paper
//!   itself not read; the same form is Allen 2006 eq. 8 and NCEP thetae.f90):
//!   e_s(T) = 6.112 exp(17.67 T / (T + 243.5)) hPa, T in degrees C (within 0.1 % from -35 to +35 C).
//! - Virtual temperature: T_v = T / (1 - (e / p)(1 - epsilon)), epsilon = R_d / R_v = 0.622 (any textbook; Wallace and
//!   Hobbs 2006, eq. 3.16). Moist air of temperature T and vapour pressure e has the density of dry air at T_v.
//! - Lifting condensation level: the height a surface parcel lifted dry-adiabatically saturates. The Espy rule
//!   z_LCL = 125 m per kelvin of dew-point spread (Lawrence 2005, BAMS 86, 225-233, eq. 22: within about 2 % for
//!   relative humidity 50 to 100 % and 0 to 30 C).
use crate::num::{self, Scalar};

/// Dry air over water vapour gas constants, R_d / R_v.
pub const EPSILON: f64 = 0.622;
/// Kelvin at 0 C.
pub const C0: f64 = 273.15;

/// Saturation vapour pressure over water, Pa, at temperature `t` K (Bolton 1980).
pub fn saturation_pressure<T: Scalar>(t: T) -> T {
    let c = t - C0;
    num::exp(c * 17.67 / (c + 243.5)) * 611.2
}

/// Virtual temperature, K, of air at temperature `t` K, dew point `td` K and pressure `p` Pa.
pub fn virtual_temperature<T: Scalar>(t: T, td: T, p: T) -> T {
    let e = saturation_pressure(td);
    t / (T::ONE - e / p * (1.0 - EPSILON))
}

/// Relative humidity over water, 0..1.
pub fn relative_humidity(t: f64, td: f64) -> f64 {
    (saturation_pressure(td) / saturation_pressure(t)).min(1.0)
}

/// Dew point, K, from temperature `t` K and relative humidity `rh` (0..1]: the inverse of Bolton's formula.
pub fn dew_point(t: f64, rh: f64) -> f64 {
    let e = saturation_pressure(t) * rh.clamp(1e-6, 1.0) / 611.2;
    let l = num::ln(e);
    C0 + 243.5 * l / (17.67 - l)
}

/// Height of the lifting condensation level above the parcel's start, m (Lawrence 2005 eq. 22).
pub fn lcl_height(t: f64, td: f64) -> f64 {
    125.0 * (t - td).max(0.0)
}
