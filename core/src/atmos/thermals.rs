//! Thermals: the updraft model of Allen (2006), "Updraft Model for Development of Autonomous Soaring Uninhabited Air
//! Vehicles", AIAA 2006-1510 (NTRS 20060004052), in the form of its own Appendix B code where the printed text and
//! the code differ (the shape's k4 column; see the notebook), placed by a deterministic hash of cells.
//!
//! With w* the convective velocity scale, z_i the mixed layer's depth and z the height above the ground:
//!   mean updraft      w_bar = w* (z / z_i)^(1/3) (1 - 1.1 z / z_i)                    (eq. 11, after Lenschow)
//!   outer radius      r2 = max(10, 0.102 (z / z_i)^(1/3) (1 - 0.25 z / z_i) z_i)      (eq. 12)
//!   core ratio        r1 / r2 = 0.0011 r2 + 0.14 (r2 < 600 m), else 0.8                (eq. 13)
//!   peak              w_peak = 3 w_bar (r2^3 - r2^2 r1) / (r2^3 - r1^3)                 (eq. 15)
//!   shape             w_s = 1 / (1 + (k1 |r / r2 + k3|)^k2) + k4 r / r2, at least 0  (code form of eq. 16)
//!   downdraft         w1 = (pi / 6) sin(pi r / r2) for r1 < r < 2 r2; w_D = 2.5 w1 (z / z_i - 0.5) for
//!                     0.5 < z / z_i < 0.9, at most 0                                    (eqs. 17, 18)
//!   updraft           w2 = w_s w_peak + w_D w_bar
//!   sink              w_e = -(n pi r2^2 w_bar (1 - s_wd)) / (1 - n pi r2^2), at most 0, s_wd = 2.5 (z/z_i - 0.5)
//!                     for 0.5 < z/z_i <= 0.9                                            (eq. 21, per unit area)
//!   outside r1        w = w2 (1 - w_e / w_peak) + w_e                                   (eq. 23)
//! The k constants are interpolated linearly in r1 / r2 between the rows of Allen's table 3 (the code picks the
//! nearest row; interpolating keeps the field continuous in height, which the gradients need).
//!
//! Number of updrafts per unit area, eq. 20: N = 0.6 X Y / (z_i r2), with r2 taken at z / z_i = 0.4 so the pattern is
//! the same at every height: n = 0.6 / (z_i r2(0.4 z_i)). Allen's check case (w* 2.56 m/s, z_i 1401 m) gives 5 per
//! square kilometre; this gives 4.5 (r2 at 0.4 z_i is the larger radius of mid-layer).
//!
//! Placement: square cells of side 1 / sqrt(n) in a frame carried by the mixed layer's mean wind; one updraft per
//! cell at a hashed position anywhere in it (uniform: they may crowd across a boundary, as real ones do), with a hashed strength factor 0.6 to 1.4 (mean 1). Each lives 20 minutes (Allen holds
//! positions for 20 minutes; real ones last 5 to 30) from a hashed phase, rising and fading over its first and last
//! tenth (smoothstep), and is born again elsewhere in its cell: a field that is a function of place and time alone.
//! The hash is spelled out in `cell_hash` so the cloud renderer can put a cumulus on each updraft from the same
//! numbers (`centres`).
use super::turbulence::Rng;
use crate::num::{self, Scalar};

/// Allen's table 3 by r1 / r2: k1, k2, k3, and k4 from his code's column 4.
const K: [(f64, [f64; 4]); 7] = [
    (0.14, [1.5352, 2.5826, -0.0113, -0.1950]),
    (0.25, [1.5265, 3.6054, -0.0176, -0.1265]),
    (0.36, [1.4866, 4.8356, -0.0320, -0.0818]),
    (0.47, [1.2042, 7.7904, 0.0848, -0.0445]),
    (0.58, [0.8816, 13.9720, 0.3404, -0.0216]),
    (0.69, [0.7067, 23.9940, 0.5689, -0.0099]),
    (0.80, [0.6189, 42.7965, 0.7157, -0.0033]),
];

/// Lifetime of one updraft, s.
pub const LIFE: f64 = 1200.0;
/// Fraction of the life spent growing, and fading.
const RAMP: f64 = 0.1;

fn shape_k(ratio: f64) -> [f64; 4] {
    if ratio <= K[0].0 {
        return K[0].1;
    }
    for w in K.windows(2) {
        if ratio <= w[1].0 {
            let f = (ratio - w[0].0) / (w[1].0 - w[0].0);
            return core::array::from_fn(|i| w[0].1[i] + (w[1].1[i] - w[0].1[i]) * f);
        }
    }
    K[6].1
}

/// The outer radius at `z` above the ground, m (eq. 12).
pub fn outer_radius(z: f64, zi: f64) -> f64 {
    let r = (z / zi).max(1e-6);
    (0.102 * num::pow(r, 1.0 / 3.0) * (1.0 - 0.25 * r) * zi).max(10.0)
}

/// The hash of a cell in a life: SplitMix64 of the seed and the cell's integer coordinates and epoch.
pub fn cell_hash(seed: u64, i: i64, j: i64, epoch: i64) -> u64 {
    let mut r = Rng(seed
        ^ (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (j as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
        ^ (epoch as u64).wrapping_mul(0x1656_67B1_9E37_79F9));
    r.draw()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Thermals {
    pub seed: u64,
    /// Convective velocity scale (m/s) and mixed-layer depth (m).
    pub wstar: f64,
    pub zi: f64,
    /// Velocity of the frame the pattern rides in (north, east), m/s: the mixed layer's mean wind.
    pub drift: [f64; 2],
}

/// One updraft at a time: centre (local north, east, m, at the ground), strength factor (0..1.4 with its life).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Updraft {
    pub centre: [f64; 2],
    pub strength: f64,
}

impl Thermals {
    /// Updrafts per square metre.
    pub fn density(&self) -> f64 {
        0.6 / (self.zi * outer_radius(0.4 * self.zi, self.zi))
    }
    /// Side of a cell, m.
    pub fn cell(&self) -> f64 {
        1.0 / num::sqrt(self.density())
    }

    /// The updraft of cell (i, j) at time `t`.
    pub fn updraft(&self, i: i64, j: i64, t: f64) -> Updraft {
        let d = self.cell();
        let mut phase = Rng(cell_hash(self.seed, i, j, i64::MIN));
        let age = t / LIFE + phase.uniform();
        let epoch = age.floor();
        let frac = age - epoch;
        let mut r = Rng(cell_hash(self.seed, i, j, epoch as i64));
        let (u, v, k) = (r.uniform(), r.uniform(), r.uniform());
        let ramp = |x: f64| {
            let x = x.clamp(0.0, 1.0);
            x * x * (3.0 - 2.0 * x)
        };
        let life = ramp(frac / RAMP) * ramp((1.0 - frac) / RAMP);
        // Mean of the life envelope is 1 - RAMP (two smoothstep ramps of RAMP each): divide it out.
        let strength = (0.6 + 0.8 * k) * life / (1.0 - RAMP);
        let drift = [self.drift[0] * t, self.drift[1] * t];
        Updraft { centre: [(i as f64 + u) * d + drift[0], (j as f64 + v) * d + drift[1]], strength }
    }

    /// The updrafts whose cells meet a box (local north and east bounds, m) at time `t`: for the cloud renderer.
    pub fn centres(&self, t: f64, north: [f64; 2], east: [f64; 2]) -> Vec<Updraft> {
        let d = self.cell();
        let (dn, de) = (self.drift[0] * t, self.drift[1] * t);
        let i0 = ((north[0] - dn) / d).floor() as i64;
        let i1 = ((north[1] - dn) / d).floor() as i64;
        let j0 = ((east[0] - de) / d).floor() as i64;
        let j1 = ((east[1] - de) / d).floor() as i64;
        let mut out = Vec::new();
        for i in i0..=i1 {
            for j in j0..=j1 {
                out.push(self.updraft(i, j, t));
            }
        }
        out
    }

    /// Vertical velocity of the air (m/s, up) at local `north`, `east`, `agl` m above the ground, time `t`.
    pub fn at<T: Scalar>(&self, t: f64, north: T, east: T, agl: T) -> T {
        let zi = self.zi;
        let z = agl.value();
        if self.wstar <= 0.0 || z <= 0.0 || z >= zi {
            return T::ZERO;
        }
        let d = self.cell();
        let (dn, de) = (self.drift[0] * t, self.drift[1] * t);
        let (ci, cj) = (((north.value() - dn) / d).floor() as i64, ((east.value() - de) / d).floor() as i64);
        // The nearest updraft among the cell and its neighbours.
        let mut best: Option<(f64, Updraft)> = None;
        for i in ci - 1..=ci + 1 {
            for j in cj - 1..=cj + 1 {
                let u = self.updraft(i, j, t);
                let (dx, dy) = (north.value() - u.centre[0], east.value() - u.centre[1]);
                let dist2 = dx * dx + dy * dy;
                if best.is_none_or(|(b, _)| dist2 < b) {
                    best = Some((dist2, u));
                }
            }
        }
        let Some((_, up)) = best else { return T::ZERO };
        let zr = agl / zi;
        let zr_v = z / zi;
        let wbar = num::pow(zr, 1.0 / 3.0) * (T::ONE - zr * 1.1) * self.wstar * up.strength;
        let r2 = outer_radius(z, zi);
        let ratio = if r2 < 600.0 { 0.0011 * r2 + 0.14 } else { 0.8 };
        let r1 = ratio * r2;
        let wpeak = wbar * (3.0 * (r2 * r2 * r2 - r2 * r2 * r1) / (r2 * r2 * r2 - r1 * r1 * r1));
        let [k1, k2, k3, k4] = shape_k(ratio);
        let (x, y) = (north - up.centre[0], east - up.centre[1]);
        let r = num::sqrt(x * x + y * y + 1e-9);
        let rr = r / r2;
        let ws = (T::ONE / (T::ONE + num::pow((rr + k3).abs() * k1, k2)) + rr * k4).max(0.0);
        let inside_ring = r.value() > r1 && r.value() < 2.0 * r2;
        let w1 = if inside_ring { num::sin(rr * core::f64::consts::PI) * (core::f64::consts::PI / 6.0) } else { T::ZERO };
        let wd = if zr_v > 0.5 && zr_v < 0.9 { (w1 * (zr - 0.5) * 2.5).min(0.0) } else { T::ZERO };
        let w2 = ws * wpeak + wd * wbar;
        if r.value() <= r1 {
            return w2;
        }
        // The environment sinks between the updrafts to balance their mass (per unit area, eq. 21).
        let swd = if zr_v > 0.5 && zr_v <= 0.9 { 2.5 * (zr_v - 0.5) } else { 0.0 };
        let cover = self.density() * core::f64::consts::PI * r2 * r2;
        let we = (-(wbar * cover * (1.0 - swd)) / (1.0 - cover).max(0.05)).min(0.0);
        if wpeak.value().abs() < 1e-9 {
            return w2 + we;
        }
        w2 * (T::ONE - we / wpeak) + we
    }
}

/// The mixed layer's depth from a sounding: where a surface parcel `excess` K warmer than the air, rising on the dry
/// adiabat (9.76 K/km), first meets the environment (Allen 2006 sec. II: the dry adiabat from the surface temperature
/// against the morning sounding). `profile(z)` is the environment's virtual temperature `z` m above the ground.
pub fn mixed_layer_depth(surface: f64, excess: f64, profile: impl Fn(f64) -> f64) -> f64 {
    let gamma = 9.806_65 / 1004.67;
    let mut z = 10.0;
    while z < 5000.0 {
        if surface + excess - gamma * z < profile(z) {
            return z;
        }
        z += 10.0;
    }
    5000.0
}
