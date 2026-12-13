//! Continuous turbulence as a field in space: von Kármán spectra, frozen and carried by the wind.
//!
//! The field is a sum of random Fourier modes (Kraichnan 1970, "Diffusion by a random velocity field", Phys. Fluids
//! 13, 22; the "kinematic simulation" of Fung et al. 1992, J. Fluid Mech. 236, 281): for each mode a wavenumber
//! vector k, a phase phi and an amplitude vector a perpendicular to k (so each mode is divergence-free),
//!   u(x) = sum_n a_n cos(k_n . x + phi_n),
//! with |a_n|^2 / 2 = E(|k_n|) dk_n, E the isotropic von Kármán energy spectrum
//!   E(k) = C sigma^2 L (a k L)^4 / (1 + (a k L)^2)^(17/6),  a = 1.339,
//! whose one-dimensional longitudinal and transverse spectra are the von Kármán forms of MIL-HDBK-1797 (see
//! `spectrum_u`, `spectrum_w`; the test `atmos.rs` measures them on generated samples). C is fixed numerically
//! so that each component has variance sigma^2 in expectation. The energetic shells (k L < 3) carry four pairs of
//! modes each and their read-out variance is set to its expectation, so the intensity does not hang on a few
//! directions; the tail is left as drawn, which keeps its spectrum unbiased (normalising the whole set by its
//! sample variance biases the tail upward, Jensen's inequality: measured 1.5 to 1.9 times at 20 m).
//!
//! What this buys over shaping filters driven by noise (`c172::turbulence`):
//! - It is a function of position and time, not a state advanced by ticks: the same point at the same time gives
//!   the same air at any frame rate, under any integrator, in a replay, and in a scalar carrying derivatives.
//! - It is a field: the wing's tips, the tail and the nose meet different air, with the correlation the spectrum
//!   implies across the span (rolling and yawing gusts come from the geometry, not from separate gradient filters).
//! - Frozen turbulence (Taylor's hypothesis): the pattern moves with one advection velocity (the mean wind a little
//!   above the boundary layer at the origin), so an aircraft meets it at its airspeed.
//!
//! Anisotropy near the ground (MIL-HDBK-1797's low-altitude model: sigma_u = sigma_v > sigma_w, L_u = L_v > L_w)
//! is realised with one independent isotropic field per component, each with its own length parameter, read out
//! along the mean-wind axes (u along the wind, v across it, w vertical). Along the wind, which is where the
//! specification puts its spectra, each component's spectrum is exactly the specification's form.
//!
//! Length scales vary with height. Each component's field exists at a ladder of length parameters a factor sqrt(2)
//! apart; at a height the two rungs around the wanted parameter are mixed with weights cos and sin of the
//! fraction (independent fields: the variance is kept). Intensity is a smooth envelope sigma(h) on top.
use crate::num::{self, Scalar};

/// Von Kármán's constant in the spectra, 1.339 (= sqrt(pi) Gamma(1/3) / Gamma(5/6)).
pub const A: f64 = 1.339;
pub const FT: f64 = 0.3048;
const KT: f64 = 1852.0 / 3600.0;

/// SplitMix64: integer arithmetic only, the same bits on every target.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rng(pub u64);

impl Rng {
    pub fn draw(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform on [0, 1).
    pub fn uniform(&mut self) -> f64 {
        (self.draw() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }
}

/// One-sided longitudinal spectrum, per unit spatial frequency (rad/m): MIL-HDBK-1797 form,
/// Phi_u(Omega) = sigma^2 (2 L / pi) / (1 + (1.339 L Omega)^2)^(5/6).
pub fn spectrum_u(sigma: f64, l: f64, omega: f64) -> f64 {
    let x = A * l * omega;
    sigma * sigma * 2.0 * l / core::f64::consts::PI / num::pow(1.0 + x * x, 5.0 / 6.0)
}

/// One-sided transverse spectrum for the same isotropic field (length parameter `l` the longitudinal one):
/// Phi_w(Omega) = sigma^2 (L / pi) (1 + 8/3 (1.339 L Omega)^2) / (1 + (1.339 L Omega)^2)^(11/6). MIL-HDBK-1797 writes
/// it with L_w = L / 2 and 2.678 L_w.
pub fn spectrum_w(sigma: f64, l: f64, omega: f64) -> f64 {
    let x = A * l * omega;
    sigma * sigma * l / core::f64::consts::PI * (1.0 + 8.0 / 3.0 * x * x) / num::pow(1.0 + x * x, 11.0 / 6.0)
}

/// The shape of the three-dimensional energy spectrum for unit length, unnormalised: (a k)^4 / (1 + (a k)^2)^(17/6).
fn energy_shape(k: f64) -> f64 {
    let x = A * k;
    let x2 = x * x;
    x2 * x2 / num::pow(1.0 + x2, 17.0 / 6.0)
}

/// A mode for unit length: wavenumber vector (rad per unit length), phase, amplitude vector (unit variance field).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Mode {
    k: [f64; 3],
    phase: f64,
    a: [f64; 3],
}

/// Shells per decade of wavenumber and modes per shell.
const PER_DECADE: usize = 10;
const PER_SHELL: usize = 2;
/// Smallest wavelength resolved, m (a fraction of the C172's chord; the span is 11 m).
const SHORTEST: f64 = 1.0;
/// Lowest wavenumber, per unit length parameter.
const K_LOW: f64 = 0.02;

/// The integral of `energy_shape` over the shell [lo, hi] (Simpson's rule in log k, 16 intervals).
fn shell_energy(lo: f64, hi: f64) -> f64 {
    let n = 16;
    let (a, b) = (num::ln(lo), num::ln(hi));
    let h = (b - a) / n as f64;
    let f = |x: f64| {
        let k = num::exp(x);
        energy_shape(k) * k
    };
    let mut sum = f(a) + f(b);
    for i in 1..n {
        sum += f(a + h * i as f64) * if i % 2 == 1 { 4.0 } else { 2.0 };
    }
    sum * h / 3.0
}

/// The integral of `energy_shape` over all wavenumbers (1e-5 to 1e7, where it is all).
fn total_energy() -> f64 {
    (0..48).map(|i| shell_energy(1e-5 * num::pow(10.0, i as f64 / 4.0), 1e-5 * num::pow(10.0, (i + 1) as f64 / 4.0))).sum()
}

/// Below this k L the shells carry most of the variance: they get more modes, and their read-out variance is set to
/// its expectation (so a field's intensity does not hang on the luck of a few directions). Above it nothing is
/// rescaled, which keeps the spectrum's tail unbiased.
const K_ENERGETIC: f64 = 3.0;
const PAIRS_ENERGETIC: usize = 2;

/// The modes of one isotropic field of unit variance per component, length parameter `l` metres, wavenumbers in
/// rad/m, to be read out along the vertical (`vertical`) or along any horizontal direction.
fn modes(rng: &mut Rng, l: f64, vertical: bool) -> Vec<Mode> {
    let k_high = (2.0 * core::f64::consts::PI / SHORTEST * l).max(30.0);
    let decades = num::ln(k_high / K_LOW) / num::ln(10.0);
    let shells = ((decades * PER_DECADE as f64) as usize).max(8);
    let step = num::ln(k_high / K_LOW) / shells as f64;
    // The sum of |a|^2 / 2 over the whole spectrum is 3: unit variance in each of three components.
    let scale = 3.0 / total_energy();
    let mut out = Vec::with_capacity(shells * PER_SHELL);
    let mut energetic = 0;
    for s in 0..shells {
        let lo = K_LOW * num::exp(step * s as f64);
        let hi = lo * num::exp(step);
        let pairs = if hi <= K_ENERGETIC { PAIRS_ENERGETIC } else { PER_SHELL / 2 };
        let energy = shell_energy(lo, hi) * scale;
        for _ in 0..pairs {
            // One mode and its copy turned a quarter turn about the vertical, with its own phase: the pair's
            // horizontal variance is the same in every direction and its north-east covariance is zero, exactly.
            let k = lo * num::exp(step * rng.uniform());
            let cz = 2.0 * rng.uniform() - 1.0;
            let sz = num::sqrt((1.0 - cz * cz).max(0.0));
            let az = 2.0 * core::f64::consts::PI * rng.uniform();
            let dir = [sz * num::cos(az), sz * num::sin(az), cz];
            let helper = if cz.abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] };
            let e1 = unit(cross(dir, helper));
            let e2 = cross(dir, e1);
            let psi = 2.0 * core::f64::consts::PI * rng.uniform();
            let (c, sn) = (num::cos(psi), num::sin(psi));
            let amp = num::sqrt(energy / pairs as f64);
            let a = [amp * (c * e1[0] + sn * e2[0]), amp * (c * e1[1] + sn * e2[1]), amp * (c * e1[2] + sn * e2[2])];
            let kv = [dir[0] * k / l, dir[1] * k / l, dir[2] * k / l];
            out.push(Mode { k: kv, phase: 2.0 * core::f64::consts::PI * rng.uniform(), a });
            out.push(Mode { k: [-kv[1], kv[0], kv[2]], phase: 2.0 * core::f64::consts::PI * rng.uniform(), a: [-a[1], a[0], a[2]] });
        }
        if hi <= K_ENERGETIC {
            energetic = out.len();
        }
    }
    // The energetic shells' read-out variance to its expectation: a third of their energy.
    let group = &mut out[..energetic];
    let total: f64 = group.iter().map(|m| (m.a[0] * m.a[0] + m.a[1] * m.a[1] + m.a[2] * m.a[2]) / 2.0).sum();
    let read: f64 = group.iter().map(|m| if vertical { m.a[2] * m.a[2] / 2.0 } else { (m.a[0] * m.a[0] + m.a[1] * m.a[1]) / 4.0 }).sum();
    if read > 0.0 {
        let k = num::sqrt(total / 3.0 / read);
        for m in group.iter_mut() {
            for a in m.a.iter_mut() {
                *a *= k;
            }
        }
    }
    out
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn unit(a: [f64; 3]) -> [f64; 3] {
    let n = num::sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    [a[0] / n, a[1] / n, a[2] / n]
}

/// Rungs of the length ladder: L_j = L_MIN 2^(j / 2).
const L_MIN: f64 = 4.0;
const RUNGS: usize = 18;

pub fn rung_length(j: usize) -> f64 {
    L_MIN * num::pow(2.0, j as f64 / 2.0)
}

/// How strong the turbulence is: the specification's levels, or from the day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Severity {
    Light,
    Moderate,
    Severe,
    /// Low altitude: from the wind at 20 ft (m/s); above, the light level. Optionally a convective boundary layer:
    /// w* (m/s) and its depth z_i (m), whose own turbulence adds in variance (Lenschow et al. 1980).
    Auto {
        w20: f64,
        convective: Option<(f64, f64)>,
    },
}

/// Intensities (m/s) and length parameters (m) of u, v, w at `h` m above the ground. The length parameter is that of
/// the isotropic field each component is read from (for w, twice MIL-HDBK-1797's L_w).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scales {
    pub sigma: [f64; 3],
    pub length: [f64; 3],
}

/// Medium/high-altitude intensity, sigma (ft/s true airspeed) against altitude (ft), for probabilities of exceedance
/// 1e-2 (light), 1e-3 (moderate), 1e-5 (severe), and 2e-1 (the clear air above the boundary layer that `Auto` uses).
/// MIL-F-8785C para. 3.7.2.2 gives these only as a graph (fig. 7, p. 49);
/// the numbers are JSBSim's digitisation of that figure (src/models/atmosphere/FGWinds.cpp, "Figure 7 from p. 49 of
/// MIL-F-8785C", with its light / moderate / severe rows). SECONDARY: not re-read off the figure here.
const HIGH: [(f64, [f64; 4]); 12] = [
    (500.0, [6.6, 8.6, 15.6, 3.2]),
    (1_750.0, [6.9, 9.6, 17.6, 2.2]),
    (3_750.0, [7.4, 10.6, 23.0, 1.5]),
    (7_500.0, [6.7, 10.1, 23.6, 0.0]),
    (15_000.0, [4.6, 8.0, 22.1, 0.0]),
    (25_000.0, [2.7, 6.6, 20.0, 0.0]),
    (35_000.0, [0.4, 5.0, 16.0, 0.0]),
    (45_000.0, [0.0, 4.2, 15.1, 0.0]),
    (55_000.0, [0.0, 2.7, 12.1, 0.0]),
    (65_000.0, [0.0, 0.0, 7.9, 0.0]),
    (75_000.0, [0.0, 0.0, 6.2, 0.0]),
    (80_000.0, [0.0, 0.0, 5.1, 0.0]),
];

fn high_sigma(alt_ft: f64, column: usize) -> f64 {
    if alt_ft <= HIGH[0].0 {
        return HIGH[0].1[column] * FT;
    }
    for w in HIGH.windows(2) {
        if alt_ft <= w[1].0 {
            let f = (alt_ft - w[0].0) / (w[1].0 - w[0].0);
            return (w[0].1[column] + (w[1].1[column] - w[0].1[column]) * f) * FT;
        }
    }
    0.0
}

/// The specification's W20 for its named low-altitude levels: light 15 kt, moderate 30 kt, severe 45 kt.
pub fn w20_of(s: Severity) -> f64 {
    match s {
        Severity::Light => 15.0 * KT,
        Severity::Moderate => 30.0 * KT,
        Severity::Severe => 45.0 * KT,
        Severity::Auto { w20, .. } => w20,
    }
}

/// Scales at `h` m above the ground. Below 1,000 ft the low-altitude model; above 2,000 ft the high-altitude table
/// (L_u = 2,500 ft); linear between, as MIL-HDBK-1797 directs.
pub fn scales(severity: Severity, h: f64) -> Scales {
    let low = |h: f64| {
        let h_ft = h.max(10.0 * FT) / FT;
        let k = 0.177 + 0.000_823 * h_ft;
        let sigma_w = 0.1 * w20_of(severity);
        let r = 1.0 / num::pow(k, 0.4);
        let lu = h_ft / num::pow(k, 1.2) * FT;
        Scales { sigma: [sigma_w * r, sigma_w * r, sigma_w], length: [lu, lu, h_ft * FT] }
    };
    let column = match severity {
        Severity::Light => 0,
        Severity::Moderate => 1,
        Severity::Severe => 2,
        Severity::Auto { .. } => 3,
    };
    let high = |h: f64| {
        let s = high_sigma(h / FT, column);
        Scales { sigma: [s; 3], length: [2_500.0 * FT; 3] }
    };
    let (lo_top, hi_base) = (1_000.0 * FT, 2_000.0 * FT);
    let mut out = if h <= lo_top {
        low(h)
    } else if h >= hi_base {
        high(h)
    } else {
        let (a, b) = (low(lo_top), high(hi_base));
        let f = (h - lo_top) / (hi_base - lo_top);
        let f = f * f * (3.0 - 2.0 * f);
        let m = |x: f64, y: f64| x + (y - x) * f;
        Scales { sigma: core::array::from_fn(|i| m(a.sigma[i], b.sigma[i])), length: core::array::from_fn(|i| m(a.length[i], b.length[i])) }
    };
    if let Severity::Auto { convective: Some((wstar, zi)), .. } = severity {
        // Convective boundary layer (Lenschow, Wyngaard and Pennell 1980, J. Atmos. Sci. 37, 1313):
        // sigma_w^2 = 1.8 (z/zi)^(2/3) (1 - 0.8 z/zi)^2 w*^2, sigma_u = sigma_v about 0.6 w*; length scales of
        // order zi (Caughey and Palmer 1979). Added in variance; zero above zi.
        if wstar > 0.0 && zi > 0.0 && h < zi {
            let z = (h / zi).max(1e-3);
            let sw2 = 1.8 * num::pow(z, 2.0 / 3.0) * (1.0 - 0.8 * z) * (1.0 - 0.8 * z) * wstar * wstar;
            let su2 = 0.36 * wstar * wstar;
            let add = [su2, su2, sw2];
            let lc = [zi, zi, 2.0 * (1.8 * h).min(0.6 * zi).max(10.0)];
            for i in 0..3 {
                let (s0, s1) = (out.sigma[i] * out.sigma[i], add[i]);
                // The length of the sum: weighted by variance.
                out.length[i] = (out.length[i] * s0 + lc[i] * s1) / (s0 + s1).max(1e-12);
                out.sigma[i] = num::sqrt(s0 + s1);
            }
        }
    }
    // The ladder spans the lengths the field can realise.
    for l in out.length.iter_mut() {
        *l = l.clamp(rung_length(0), rung_length(RUNGS - 1));
    }
    out
}

/// The turbulence field.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub seed: u64,
    pub severity: Severity,
    /// Advection velocity of the frozen pattern, north, east (m/s).
    pub advection: [f64; 2],
    /// `ladder[component][rung]`: the modes.
    ladder: Vec<Vec<Vec<Mode>>>,
}

impl Field {
    pub fn new(seed: u64, severity: Severity, advection: [f64; 2]) -> Field {
        let mut rng = Rng(seed ^ 0xA7_05_70_0D_5E_ED_00_01);
        let ladder = (0..3).map(|c| (0..RUNGS).map(|j| modes(&mut rng, rung_length(j), c == 2)).collect()).collect();
        Field { seed, severity, advection, ladder }
    }

    /// Number of modes summed for one component at one rung (for the cost notes).
    pub fn modes_per_rung(&self) -> usize {
        self.ladder[0][RUNGS - 1].len()
    }

    /// One component, unit variance, at length parameter `l`, at field position `x` (m, north-east-down), read along
    /// the unit vector `e`.
    fn component<T: Scalar>(&self, c: usize, l: f64, x: [T; 3], e: [T; 3]) -> T {
        let f = (num::ln(l / L_MIN) / num::ln(2.0) * 2.0).clamp(0.0, (RUNGS - 1) as f64);
        let j = (f as usize).min(RUNGS - 2);
        let frac = f - j as f64;
        let w = [num::cos(frac * core::f64::consts::FRAC_PI_2), num::sin(frac * core::f64::consts::FRAC_PI_2)];
        let mut sum = T::ZERO;
        for (r, weight) in [j, j + 1].into_iter().zip(w) {
            if weight < 1e-12 {
                continue;
            }
            let mut part = T::ZERO;
            for m in &self.ladder[c][r] {
                let arg = x[0] * m.k[0] + x[1] * m.k[1] + x[2] * m.k[2] + m.phase;
                let proj = e[0] * m.a[0] + e[1] * m.a[1] + e[2] * m.a[2];
                part += num::cos(arg) * proj;
            }
            sum += part * weight;
        }
        sum
    }

    /// The gust velocity (north, east, down; m/s) at local position `north`, `east` (m from the weather's origin),
    /// `agl` m above the ground, time `t` s, where the mean wind points along `along` (north, east; any length; calm
    /// gives north).
    pub fn at<T: Scalar>(&self, t: f64, north: T, east: T, agl: T, along: [T; 2]) -> [T; 3] {
        let h = agl.value().max(0.0);
        let sc = scales(self.severity, h);
        let x = [north - self.advection[0] * t, east - self.advection[1] * t, -agl];
        let n = num::sqrt(along[0] * along[0] + along[1] * along[1]);
        let (cu, su) = if n.value() > 1e-6 { (along[0] / n, along[1] / n) } else { (T::ONE, T::ZERO) };
        let eu = [cu, su, T::ZERO];
        let ev = [-su, cu, T::ZERO];
        let ew = [T::ZERO, T::ZERO, T::ONE];
        // Smooth in height: the intensities are a function of the height in the scalar too.
        let envelope = if h > 0.5 { T::ONE } else { (agl * 2.0).clamp(0.0, 1.0) };
        let u = self.component(0, sc.length[0], x, eu) * sc.sigma[0] * envelope;
        let v = self.component(1, sc.length[1], x, ev) * sc.sigma[1] * envelope;
        let w = self.component(2, sc.length[2], x, ew) * sc.sigma[2] * envelope;
        [eu[0] * u + ev[0] * v, eu[1] * u + ev[1] * v, w]
    }
}
