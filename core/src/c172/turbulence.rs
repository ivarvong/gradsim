//! Continuous turbulence and discrete gusts, generated deterministically from a recorded seed.
//!
//! Turbulence: the Dryden spectra (NASA NTRS 20190000875, "Verifying Implementation of the Dryden Turbulence Model
//! and MIL-F-8785 Gust Gradient", equations 1 to 3 and 6 to 8; the forms of MIL-F-8785C para. 3.7.3.4), in body
//! axes levelled to the horizon (u along the aircraft's heading, v to its right, w down):
//!   longitudinal  Phi_u(w) = sigma_u^2 (2 L_u / (pi V)) / (1 + (L_u w / V)^2)
//!   transverse    Phi_v,w(w) = sigma^2 (L / (pi V)) (1 + 3 (L w / V)^2) / (1 + (L w / V)^2)^2
//! realised as shaping filters driven by unit white noise (one-sided spectrum of the output = |H|^2 / pi):
//!   H_u = sigma_u sqrt(2 L_u / V) / (1 + tau s),   H_v,w = sigma sqrt(L / V) (1 + sqrt(3) tau s) / (1 + tau s)^2,  tau = L / V.
//! Gust gradients over the span b, from the same report (the MIL-F-8785 forms): dw/dy with the spectrum
//! (sigma_w^2 / L_w) 0.8 (pi L_w / 4b)^(1/3) / (1 + (4 b W / pi)^2) (spatial frequency W), dw/dx = (s / V) / (1 + 4b s / (pi V)) w,
//! dv/dx = (s / V) / (1 + 3b s / (pi V)) v. The airframe applies them as a linear gust field across its strips.
//!
//! Scales and intensities, MIL-F-8785C low-altitude model (h in feet above ground, below 1,000 ft):
//!   sigma_w = 0.1 W20,  sigma_u / sigma_w = sigma_v / sigma_w = 1 / (0.177 + 0.000823 h)^0.4,
//!   L_w = h,  L_u = L_v = h / (0.177 + 0.000823 h)^1.2.
//! FROM MEMORY, UNVERIFIED: the specification itself was not obtained. NTRS 20190000875 confirms sigma_w = 0.1 W20 in the
//! boundary layer, L = 1,750 ft in the free atmosphere above 2,000 ft and the gap between 1,000 and 2,000 ft, which this
//! model fills by linear interpolation (as that report's reference 9 does), holding the 1,000 ft intensities.
//! The intensity named by a scenario sets W20 for this purpose: light 15 kt, moderate 30 kt, severe 45 kt (the
//! specification's low-altitude values; FROM MEMORY, UNVERIFIED), or the scenario's own surface wind.
//!
//! Discrete gusts: half-period "1 - cosine" pulses along the mean wind (the discrete gust shape of MIL-F-8785C; NTRS
//! 19870012922), to the reported gust peak above the mean wind. Their spacing (8 to 20 s) and length (2 to 5 s) are
//! CHOSEN; nothing published gives them for a surface report like 15G25.
//!
//! Random numbers: SplitMix64 (integer arithmetic), uniforms on 53 bits, normals as the sum of twelve uniforms less
//! six (Irwin-Hall; unit variance, tails cut at 6 sigma). No platform random source; the same seed gives the same bits.
use crate::num;

pub const FT: f64 = 0.3048;
const KT: f64 = 1852.0 / 3600.0;
const FREE_SCALE: f64 = 1750.0 * FT;
const LOW_TOP: f64 = 1000.0 * FT;
const FREE_BASE: f64 = 2000.0 * FT;
/// Below this the scales are held (the formulas go to zero at the ground).
const MIN_HEIGHT: f64 = 10.0 * FT;

/// The intensity a scenario asks for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Intensity {
    Light,
    Moderate,
    Severe,
    /// From the scenario's own surface wind (W20), m/s.
    Wind(f64),
}

impl Intensity {
    /// The W20 that sets sigma_w = 0.1 W20, m/s.
    pub fn w20(self) -> f64 {
        match self {
            Intensity::Light => 15.0 * KT,
            Intensity::Moderate => 30.0 * KT,
            Intensity::Severe => 45.0 * KT,
            Intensity::Wind(w) => w,
        }
    }
}

/// SplitMix64: a 64-bit generator in integer arithmetic only.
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
    /// Approximately standard normal (Irwin-Hall, twelve uniforms).
    pub fn normal(&mut self) -> f64 {
        let mut sum = 0.0;
        for _ in 0..12 {
            sum += self.uniform();
        }
        sum - 6.0
    }
}

/// Scales (m) and intensities (m/s) at a height above the ground.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scales {
    pub sigma: [f64; 3],
    pub length: [f64; 3],
}

pub fn scales(height: f64, w20: f64) -> Scales {
    let low = |h: f64| {
        let h_ft = h.max(MIN_HEIGHT) / FT;
        let k = 0.177 + 0.000_823 * h_ft;
        let sigma_w = 0.1 * w20;
        let ratio = 1.0 / num::pow(k, 0.4);
        let lw = h_ft * FT;
        let luv = h_ft / num::pow(k, 1.2) * FT;
        Scales { sigma: [sigma_w * ratio, sigma_w * ratio, sigma_w], length: [luv, luv, lw] }
    };
    if height <= LOW_TOP {
        low(height)
    } else {
        let top = low(LOW_TOP);
        let f = ((height - LOW_TOP) / (FREE_BASE - LOW_TOP)).clamp(0.0, 1.0);
        let lerp = |a: f64, b: f64| a + (b - a) * f;
        let sigma_w = top.sigma[2];
        Scales {
            sigma: [lerp(top.sigma[0], sigma_w), lerp(top.sigma[1], sigma_w), sigma_w],
            length: [lerp(top.length[0], FREE_SCALE), lerp(top.length[1], FREE_SCALE), lerp(top.length[2], FREE_SCALE)],
        }
    }
}

/// The turbulence and gust state carried from tick to tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Turbulence {
    pub rng: Rng,
    pub intensity: Intensity,
    /// Filter states: u, then two stages each for v and w, then the lags behind w and v for dw/dx, dv/dx, and dw/dy.
    pub state: [f64; 8],
    /// The gust field this tick: linear u, v, w (m/s, levelled body axes) and gradients dw/dy, dw/dx, dv/dx (1/s).
    pub gust: Gust,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gust {
    /// Air velocity of the gust, levelled body axes (x along the heading, y right, z down), m/s.
    pub linear: [f64; 3],
    /// dw/dy, dw/dx, dv/dx, 1/s.
    pub gradient: [f64; 3],
}

impl Gust {
    pub const NONE: Gust = Gust { linear: [0.0; 3], gradient: [0.0; 3] };
}

impl Turbulence {
    pub fn new(seed: u64, intensity: Intensity) -> Turbulence {
        Turbulence { rng: Rng(seed), intensity, state: [0.0; 8], gust: Gust::NONE }
    }

    /// Advance one tick of `dt` seconds at true airspeed `speed` (m/s), `height` above the ground (m), for a wing of span `b`.
    pub fn advance(&self, speed: f64, height: f64, b: f64, dt: f64) -> Turbulence {
        let mut next = *self;
        let v = speed.max(5.0);
        let sc = scales(height, self.intensity.w20());
        let [lu, lv, lw] = sc.length;
        let [su, sv, sw] = sc.sigma;
        let rng = &mut next.rng;
        // A first-order stage tau x' = -x + k n with unit white noise n, advanced exactly over dt; its stationary
        // variance is k^2 / (2 tau).
        let first = |x: f64, tau: f64, k: f64, rng: &mut Rng| {
            let phi = num::exp(-dt / tau);
            phi * x + k * num::sqrt((1.0 - phi * phi) / (2.0 * tau)) * rng.normal()
        };
        // A lag stage tau y' = -y + x, x held over the step.
        let lag = |y: f64, x: f64, tau: f64| {
            let phi = num::exp(-dt / tau);
            phi * y + (1.0 - phi) * x
        };
        let s = &mut next.state;
        // u: tau x' = -x + K n with K = sigma_u sqrt(2 L_u / V), so H = K / (1 + tau s) and the variance is sigma_u^2.
        let tau_u = lu / v;
        s[0] = first(s[0], tau_u, su * num::sqrt(2.0 * lu / v), rng);
        // v and w: two stages, then the numerator (1 + sqrt(3) tau s) as x2 + sqrt(3) (x1 - x2).
        let mut transverse = |i: usize, l: f64, sigma: f64, rng: &mut Rng| {
            let tau = l / v;
            let x1 = first(s[i], tau, sigma * num::sqrt(l / v), rng);
            let x2 = lag(s[i + 1], s[i], tau);
            s[i] = x1;
            s[i + 1] = x2;
            x2 + num::sqrt(3.0) * (x1 - x2)
        };
        let gv = transverse(1, lv, sv, rng);
        let gw = transverse(3, lw, sw, rng);
        // dw/dx and dv/dx: high-pass differences (s / V) / (1 + tau s) as (x - lag) / (V tau).
        let tq = 4.0 * b / (core::f64::consts::PI * v);
        let tr = 3.0 * b / (core::f64::consts::PI * v);
        let wlag = lag(s[5], gw, tq);
        let vlag = lag(s[6], gv, tr);
        s[5] = wlag;
        s[6] = vlag;
        let dwdx = (gw - wlag) / (v * tq);
        let dvdx = (gv - vlag) / (v * tr);
        // dw/dy: first order with time constant 4b / (pi V) and the variance of its spectrum,
        // sigma_p^2 = (sigma_w^2 / L_w) 0.8 (pi L_w / 4b)^(1/3) pi^2 / (8 b) per unit of V^0 (spatial to temporal: same variance).
        let var_p = sw * sw / lw
            * 0.8
            * num::pow(core::f64::consts::PI * lw / (4.0 * b), 1.0 / 3.0)
            * core::f64::consts::PI
            * core::f64::consts::PI
            / (8.0 * b);
        let phi = num::exp(-dt / tq);
        s[7] = phi * s[7] + num::sqrt(var_p * (1.0 - phi * phi)) * rng.normal();
        next.gust = Gust { linear: [s[0], gv, gw], gradient: [s[7], dwdx, dvdx] };
        next
    }

    pub fn words(&self) -> impl Iterator<Item = u64> + '_ {
        core::iter::once(self.rng.0).chain(self.state.iter().map(|x| x.to_bits()))
    }
}

/// Discrete gusts to a reported peak: pulses of 1 - cos shape along the mean wind.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gusts {
    pub rng: Rng,
    /// Gust amplitude above the mean wind, m/s.
    pub amplitude: f64,
    /// The mean surface wind's direction (where the air goes), north and east components of a unit vector.
    pub toward: [f64; 2],
    /// Seconds until the next gust starts, or into the current one (negative while a gust blows).
    pub clock: f64,
    /// Length (s) and peak (m/s) of the gust being blown, or the next one.
    pub length: f64,
    pub peak: f64,
}

impl Gusts {
    pub fn new(seed: u64, amplitude: f64, toward: [f64; 2]) -> Gusts {
        let mut rng = Rng(seed ^ 0x6A09_E667_F3BC_C908);
        let clock = 4.0 + 8.0 * rng.uniform();
        let (length, peak) = (2.0 + 3.0 * rng.uniform(), amplitude * (0.6 + 0.4 * rng.uniform()));
        Gusts { rng, amplitude, toward, clock, length, peak }
    }

    /// The gust's speed along the mean wind now, as a fraction of the mean wind direction's unit vector, m/s.
    pub fn speed(&self) -> f64 {
        if self.clock >= 0.0 {
            0.0
        } else {
            let into = -self.clock / self.length;
            0.5 * self.peak * (1.0 - num::cos(2.0 * core::f64::consts::PI * into))
        }
    }

    pub fn advance(&self, dt: f64) -> Gusts {
        let mut next = *self;
        if next.clock >= 0.0 {
            next.clock -= dt;
            if next.clock < 0.0 {
                next.clock = -1e-9;
            }
        } else {
            next.clock -= dt;
            if -next.clock >= next.length {
                next.clock = 8.0 + 12.0 * next.rng.uniform();
                next.length = 2.0 + 3.0 * next.rng.uniform();
                next.peak = next.amplitude * (0.6 + 0.4 * next.rng.uniform());
            }
        }
        next
    }

    pub fn words(&self) -> impl Iterator<Item = u64> {
        [self.rng.0, self.clock.to_bits(), self.length.to_bits(), self.peak.to_bits()].into_iter()
    }
}
