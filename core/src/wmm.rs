//! The World Magnetic Model 2025: the Earth's main field at a place and a date, from the model's Gauss coefficients
//! (`core/data/wmm/`, a U.S. Government work in the public domain; notice there).
//!
//! Original code from the equations of the WMM2025 Technical Report (NOAA NCEI and BGS, doi:10.25923/prbc-s316,
//! section 1.2): geodetic to geocentric spherical coordinates on WGS 84 (eqs. 7-8); the coefficients carried to the
//! date by their secular variation (eq. 9); the field in spherical coordinates as the gradient of the potential,
//! with Schmidt semi-normalised associated Legendre functions (eqs. 10-12); and the rotation back to the geodetic
//! frame (eq. 17). Declination, inclination and the intensities follow (eq. 19). Checked against the 12 published
//! test values (`core/tests/wmm.rs`).
//!
//! Everything is `f64` through `num` (one implementation on every target), and nothing here is differentiated: the
//! field is a slow function of position that the instruments read once a tick.
use crate::num;

/// Maximum degree and order of the model.
pub const DEGREE: usize = 12;
/// The model's reference radius, km (the report's a = 6371.2 km).
pub const REFERENCE_RADIUS: f64 = 6371.2;
/// WGS 84 semi-major axis (km) and flattening.
const WGS84_A: f64 = 6378.137;
const WGS84_F: f64 = 1.0 / 298.257_223_563;

const COF: &str = include_str!("../data/wmm/WMM2025.COF");

/// Gauss coefficients at the epoch and their secular variation, nT and nT/yr, indexed [n][m].
#[derive(Clone, Debug, PartialEq)]
pub struct Model {
    pub epoch: f64,
    pub g: [[f64; DEGREE + 1]; DEGREE + 1],
    pub h: [[f64; DEGREE + 1]; DEGREE + 1],
    pub g_dot: [[f64; DEGREE + 1]; DEGREE + 1],
    pub h_dot: [[f64; DEGREE + 1]; DEGREE + 1],
}

/// The field at a point, geodetic north-east-down, nT; and its derived angles, degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Field {
    pub north: f64,
    pub east: f64,
    pub down: f64,
    pub horizontal: f64,
    pub total: f64,
    /// Dip, positive down.
    pub inclination_deg: f64,
    /// Variation, positive east.
    pub declination_deg: f64,
}

impl Model {
    /// WMM2025, parsed from its coefficient file.
    pub fn wmm2025() -> Model {
        Model::parse(COF).expect("the WMM2025 coefficient file parses")
    }

    /// The coefficient file's format: a header line with the epoch, then `n m g h g_dot h_dot` lines, then a line
    /// of nines.
    pub fn parse(text: &str) -> Option<Model> {
        let mut lines = text.lines();
        let epoch: f64 = lines.next()?.split_whitespace().next()?.parse().ok()?;
        let zero = [[0.0; DEGREE + 1]; DEGREE + 1];
        let mut model = Model { epoch, g: zero, h: zero, g_dot: zero, h_dot: zero };
        let mut count = 0;
        for line in lines {
            if line.starts_with("9999") {
                break;
            }
            let w: Vec<&str> = line.split_whitespace().collect();
            if w.len() < 6 {
                continue;
            }
            let (n, m): (usize, usize) = (w[0].parse().ok()?, w[1].parse().ok()?);
            if n > DEGREE || m > n {
                return None;
            }
            let v: Vec<f64> = w[2..6].iter().map(|x| x.parse().ok()).collect::<Option<_>>()?;
            model.g[n][m] = v[0];
            model.h[n][m] = v[1];
            model.g_dot[n][m] = v[2];
            model.h_dot[n][m] = v[3];
            count += 1;
        }
        // Degrees 1 to 12: (12 x 15) / 2 - 1 + ... = 90 coefficient lines.
        (count == DEGREE * (DEGREE + 3) / 2).then_some(model)
    }

    /// The field at geodetic latitude and longitude (degrees), height above the WGS 84 ellipsoid (km), and decimal
    /// year `year`.
    pub fn field(&self, lat_deg: f64, lon_deg: f64, height_km: f64, year: f64) -> Field {
        let rad = core::f64::consts::PI / 180.0;
        let (lat, lon) = (lat_deg * rad, lon_deg * rad);
        // Geodetic to geocentric (report eq. 7-8).
        let e2 = WGS84_F * (2.0 - WGS84_F);
        let (sl, cl) = (num::sin(lat), num::cos(lat));
        let rc = WGS84_A / num::sqrt(1.0 - e2 * sl * sl);
        let p = (rc + height_km) * cl;
        let z = (rc * (1.0 - e2) + height_km) * sl;
        let r = num::sqrt(p * p + z * z);
        let lat_c = num::asin(z / r);
        // Associated Legendre functions of mu = sin(geocentric latitude), Schmidt semi-normalised, and their
        // derivatives with the latitude.
        let (mu, cos_c) = (num::sin(lat_c), num::cos(lat_c));
        let (p_nm, dp_nm) = legendre(mu, cos_c);
        let dt = year - self.epoch;
        let ratio = REFERENCE_RADIUS / r;
        let (mut x, mut y, mut zc) = (0.0, 0.0, 0.0);
        let mut power = ratio * ratio; // (a/r)^(n+2) at n = 0
        for n in 1..=DEGREE {
            power *= ratio;
            for m in 0..=n {
                let g = self.g[n][m] + dt * self.g_dot[n][m];
                let h = self.h[n][m] + dt * self.h_dot[n][m];
                let (sm, cm) = (num::sin(m as f64 * lon), num::cos(m as f64 * lon));
                let a = g * cm + h * sm;
                let b = g * sm - h * cm;
                x -= power * a * dp_nm[n][m];
                y += power * m as f64 * b * p_nm[n][m];
                zc -= (n as f64 + 1.0) * power * a * p_nm[n][m];
            }
        }
        // Y' carries 1 / cos(latitude) (report eq. 10); at a pole the field's east component is taken as zero.
        let y = if cos_c.abs() > 1e-12 { y / cos_c } else { 0.0 };
        // Back to the geodetic frame (eq. 17).
        let psi = lat_c - lat;
        let (sp, cp) = (num::sin(psi), num::cos(psi));
        let north = x * cp - zc * sp;
        let down = x * sp + zc * cp;
        let horizontal = num::sqrt(north * north + y * y);
        let total = num::sqrt(horizontal * horizontal + down * down);
        Field {
            north,
            east: y,
            down,
            horizontal,
            total,
            inclination_deg: num::atan2(down, horizontal) / rad,
            declination_deg: num::atan2(y, north) / rad,
        }
    }
}

/// Schmidt semi-normalised associated Legendre functions P[n][m](mu) and their derivatives with the latitude,
/// for mu = sin(latitude) and `c` = cos(latitude) (no Condon-Shortley phase). Built by the standard recursions on
/// the unnormalised functions, then normalised by S(n, m) = sqrt((2 - delta_m0) (n - m)! / (n + m)!).
fn legendre(mu: f64, c: f64) -> ([[f64; DEGREE + 1]; DEGREE + 1], [[f64; DEGREE + 1]; DEGREE + 1]) {
    let mut p = [[0.0; DEGREE + 1]; DEGREE + 1];
    let mut dp = [[0.0; DEGREE + 1]; DEGREE + 1];
    // Unnormalised: P(m, m) = (2m - 1)!! c^m; P(m + 1, m) = (2m + 1) mu P(m, m);
    // P(n, m) = ((2n - 1) mu P(n - 1, m) - (n + m - 1) P(n - 2, m)) / (n - m).
    // Their latitude derivatives: dP(n, m)/dlat = (n + m) P(n - 1, m) / c - n mu P(n, m) / c, written without the
    // division for m = n (dP(m, m)/dlat = -m mu c^(m - 1) (2m - 1)!!) so the poles stay finite.
    for m in 0..=DEGREE {
        let mut pmm = 1.0;
        for k in 1..=m {
            pmm *= (2 * k - 1) as f64 * c;
        }
        p[m][m] = pmm;
        let mut cm1 = 1.0;
        for k in 1..=m {
            cm1 *= (2 * k - 1) as f64;
        }
        for _ in 1..m {
            cm1 *= c;
        }
        dp[m][m] = if m == 0 { 0.0 } else { -(m as f64) * mu * cm1 };
        if m < DEGREE {
            p[m + 1][m] = (2 * m + 1) as f64 * mu * pmm;
            // d/dlat of (2m + 1) mu P(m, m): (2m + 1) (c P(m, m) + mu dP(m, m)).
            dp[m + 1][m] = (2 * m + 1) as f64 * (c * pmm + mu * dp[m][m]);
        }
        for n in m + 2..=DEGREE {
            let (a, b) = ((2 * n - 1) as f64, (n + m - 1) as f64);
            let d = (n - m) as f64;
            p[n][m] = (a * mu * p[n - 1][m] - b * p[n - 2][m]) / d;
            // d/dlat of the recursion: d(mu) = c.
            dp[n][m] = (a * (c * p[n - 1][m] + mu * dp[n - 1][m]) - b * dp[n - 2][m]) / d;
        }
    }
    // Schmidt normalisation.
    for n in 0..=DEGREE {
        for m in 0..=n {
            let mut ratio = 1.0; // (n - m)! / (n + m)!
            for k in (n - m + 1)..=(n + m) {
                ratio /= k as f64;
            }
            let s = num::sqrt(if m == 0 { 1.0 } else { 2.0 } * ratio);
            p[n][m] *= s;
            dp[n][m] *= s;
        }
    }
    (p, dp)
}
