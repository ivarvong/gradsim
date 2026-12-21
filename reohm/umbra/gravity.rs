// Simultaneous Newtonian point masses. Positions in m, velocities in m/s,
// gravitational parameters in m^3/s^2. No fixed primary or reference orbit.
use std::ops::{Add, Mul, Sub};
#[derive(Debug, Clone, Copy, Default)]
pub struct V(pub f64, pub f64, pub f64);
impl Add for V {
    type Output = Self;
    fn add(self, r: Self) -> Self {
        V(self.0 + r.0, self.1 + r.1, self.2 + r.2)
    }
}
impl Sub for V {
    type Output = Self;
    fn sub(self, r: Self) -> Self {
        V(self.0 - r.0, self.1 - r.1, self.2 - r.2)
    }
}
impl Mul<f64> for V {
    type Output = Self;
    fn mul(self, r: f64) -> Self {
        V(self.0 * r, self.1 * r, self.2 * r)
    }
}
impl V {
    pub fn dot(self, b: Self) -> f64 {
        self.0 * b.0 + self.1 * b.1 + self.2 * b.2
    }
    pub fn cross(self, b: Self) -> Self {
        V(
            self.1 * b.2 - self.2 * b.1,
            self.2 * b.0 - self.0 * b.2,
            self.0 * b.1 - self.1 * b.0,
        )
    }
    pub fn len(self) -> f64 {
        self.dot(self).sqrt()
    }
    pub fn unit(self) -> Self {
        self * (1. / self.len())
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Body {
    pub p: V,
    pub v: V,
    pub mu: f64,
}
#[derive(Clone, Copy)]
pub struct System<const N: usize>(pub [Body; N]);
impl<const N: usize> System<N> {
    fn derivative(&self, mut a: [V; N]) -> [Body; N] {
        for i in 0..N {
            for j in i + 1..N {
                let r = self.0[j].p - self.0[i].p;
                let rr = r.dot(r);
                let g = r * (1. / (rr * rr.sqrt()));
                a[i] = a[i] + g * self.0[j].mu;
                a[j] = a[j] - g * self.0[i].mu;
            }
        }
        std::array::from_fn(|i| Body {
            p: self.0[i].v,
            v: a[i],
            mu: 0.,
        })
    }
    fn shifted(&self, d: &[Body; N], h: f64) -> Self {
        Self(std::array::from_fn(|i| Body {
            p: self.0[i].p + d[i].p * h,
            v: self.0[i].v + d[i].v * h,
            mu: self.0[i].mu,
        }))
    }
    pub fn step(&mut self, dt: f64, thrusters: [V; N]) {
        let a = self.derivative(thrusters);
        let b = self.shifted(&a, dt / 2.).derivative(thrusters);
        let c = self.shifted(&b, dt / 2.).derivative(thrusters);
        let d = self.shifted(&c, dt).derivative(thrusters);
        for i in 0..N {
            let q = &mut self.0[i];
            q.p = q.p + (a[i].p + (b[i].p + c[i].p) * 2. + d[i].p) * (dt / 6.);
            q.v = q.v + (a[i].v + (b[i].v + c[i].v) * 2. + d[i].v) * (dt / 6.);
        }
    }
}
