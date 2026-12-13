//! A microburst: the analytic downburst of Vicroy (1991), NASA TM-104053 (DOT/FAA/RD-91/10), appendix eqs. A1 to A6,
//! the refinement of Oseguera and Bowles (1988, NASA TM-100632) that fixes their over-estimated outflow and
//! under-estimated downflow. Axisymmetric, steady, satisfying continuity; with x, y horizontal from the centre and
//! r^2 = x^2 + y^2, z height above the ground:
//!   u = (lambda x / 2) [e^(c1 z / zm) - e^(c2 z / zm)] e^((2 - (r^2 / rp^2)^alpha) / (2 alpha))      (v with y)
//!   w = -lambda {(zm / c1)[e^(c1 z / zm) - 1] - (zm / c2)[e^(c2 z / zm) - 1]}
//!       [1 - (r^2 / rp^2)^alpha / 2] e^((2 - (r^2 / rp^2)^alpha) / (2 alpha))
//!   lambda = 2 u_m / (rp (e^c1 - e^c2) e^(1 / (2 alpha))),  c1 = -0.22, c2 = -2.75, alpha = 2 (recommended).
//! Inputs: the radius of peak outflow rp, the height of peak outflow zm, the peak outflow u_m. w is positive up here
//! (the formula's sign as printed gives the downflow negative).
//!
//! A storm is not steady: the burst is switched on over `ramp` seconds from its start (a smoothstep in time, CHOSEN;
//! Vicroy's model is the mature state). It stands still over the ground.
use crate::num::{self, Scalar};

const C1: f64 = -0.22;
const C2: f64 = -2.75;
const ALPHA: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Microburst {
    /// Centre, local north and east, m.
    pub centre: [f64; 2],
    /// Peak horizontal outflow, m/s.
    pub peak: f64,
    /// Radius of the peak outflow, m.
    pub radius: f64,
    /// Height of the peak outflow above the ground, m.
    pub height: f64,
    /// Seconds into the flight when it starts, and how long it takes to develop.
    pub start: f64,
    pub ramp: f64,
}

impl Microburst {
    fn lambda(&self) -> f64 {
        2.0 * self.peak / (self.radius * (num::exp(C1) - num::exp(C2)) * num::exp(1.0 / (2.0 * ALPHA)))
    }

    /// Velocity of the air (north, east, up), m/s.
    pub fn at<T: Scalar>(&self, t: f64, north: T, east: T, agl: T) -> [T; 3] {
        let on = ((t - self.start) / self.ramp.max(1e-6)).clamp(0.0, 1.0);
        let on = on * on * (3.0 - 2.0 * on);
        if on <= 0.0 {
            return [T::ZERO; 3];
        }
        let x = north - self.centre[0];
        let y = east - self.centre[1];
        let z = agl.max(0.0);
        let s = (x * x + y * y) / (self.radius * self.radius);
        let s2 = s * s; // (r^2 / rp^2)^alpha, alpha = 2
        let shape = num::exp((T::from_f64(2.0) - s2) / (2.0 * ALPHA));
        let lam = self.lambda() * on;
        let zm = self.height;
        let a = num::exp(z * (C1 / zm));
        let b = num::exp(z * (C2 / zm));
        let radial = (a - b) * shape * (lam / 2.0);
        let w = -((a - 1.0) * (zm / C1) - (b - 1.0) * (zm / C2)) * (T::ONE - s2 * 0.5) * shape * lam;
        [x * radial, y * radial, w]
    }
}
