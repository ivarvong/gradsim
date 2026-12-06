//! Dual numbers: a value and its derivatives along `N` directions, carried through every operation by the chain
//! rule (forward-mode differentiation). Run the dynamics on `Dual<N>` instead of `f64` and the result's `d` holds
//! exact derivatives of the arithmetic that ran: no step size, no truncation error.
//!
//! The value part of every operation is the `f64` operation the simulator performs, so a dual run follows the
//! same branches as the plain one.
//!
//! Where a function has a corner or no derivative, the derivative is defined here, in one place:
//!
//! | operation | at the corner | derivative taken |
//! |---|---|---|
//! | `max(a, b)`, `min(a, b)` | `a == b` | of `a`, the first operand; otherwise of the operand selected |
//! | `clamp(lo, hi)` | `x < lo` or `x > hi` | of the bound (zero for a constant bound); at `x == lo` or `x == hi`, of `x` |
//! | `abs` | `x == 0` | zero; elsewhere `sign(x)` |
//! | `signum` | everywhere | zero (the jump at zero is not differentiated) |
//! | `sqrt` | `x == 0` | zero, not infinity |
//! | `asin` | `abs(x) >= 1` | zero, not infinity |
//! | `atan2(y, x)` | `x == y == 0` | zero |
//! | `pow(x, p)` | `x == 0` | zero when `p < 1`; otherwise the limit `p x^(p-1)` |
//! | `ln`, `/`, `recip` | `x == 0` | the IEEE result (infinite or NaN): no convention hides a division by zero |
//!
//! Comparisons (`<`, `>`, `<=`, `>=`) are of values alone. Equality (`==`) is identity of the value and of every
//! derivative: `x == 0.0` is true only for a zero that is constant, so code that skips work "when x is exactly
//! zero" keeps the derivative of an x that merely passes through zero.
use crate::num::Scalar;
use core::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};

/// A value `v` and its derivatives `d` along `N` directions.
#[derive(Clone, Copy, Debug)]
pub struct Dual<const N: usize> {
    pub v: f64,
    pub d: [f64; N],
}

impl<const N: usize> Dual<N> {
    /// A constant.
    #[inline]
    pub const fn constant(v: f64) -> Dual<N> {
        Dual { v, d: [0.0; N] }
    }
    /// The independent variable number `i`: value `v`, derivative one along direction `i`.
    #[inline]
    pub fn variable(v: f64, i: usize) -> Dual<N> {
        let mut d = [0.0; N];
        d[i] = 1.0;
        Dual { v, d }
    }
    /// The value `v` carried with the derivative `dv` of a function of it: the chain rule for one argument.
    #[inline]
    fn chain(self, v: f64, dv: f64) -> Dual<N> {
        Dual { v, d: self.d.map(|x| x * dv) }
    }
}

impl<const N: usize> PartialEq for Dual<N> {
    fn eq(&self, o: &Dual<N>) -> bool {
        self.v == o.v && self.d == o.d
    }
}
impl<const N: usize> PartialEq<f64> for Dual<N> {
    fn eq(&self, o: &f64) -> bool {
        self.v == *o && self.d.iter().all(|x| *x == 0.0)
    }
}
impl<const N: usize> PartialOrd for Dual<N> {
    fn partial_cmp(&self, o: &Dual<N>) -> Option<core::cmp::Ordering> {
        self.v.partial_cmp(&o.v)
    }
}
impl<const N: usize> PartialOrd<f64> for Dual<N> {
    fn partial_cmp(&self, o: &f64) -> Option<core::cmp::Ordering> {
        self.v.partial_cmp(o)
    }
}
impl<const N: usize> From<f64> for Dual<N> {
    #[inline]
    fn from(v: f64) -> Dual<N> {
        Dual::constant(v)
    }
}

impl<const N: usize> Add for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn add(self, o: Dual<N>) -> Dual<N> {
        Dual { v: self.v + o.v, d: core::array::from_fn(|i| self.d[i] + o.d[i]) }
    }
}
impl<const N: usize> Sub for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn sub(self, o: Dual<N>) -> Dual<N> {
        Dual { v: self.v - o.v, d: core::array::from_fn(|i| self.d[i] - o.d[i]) }
    }
}
#[allow(clippy::suspicious_arithmetic_impl)] // the product rule
impl<const N: usize> Mul for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn mul(self, o: Dual<N>) -> Dual<N> {
        Dual { v: self.v * o.v, d: core::array::from_fn(|i| self.d[i] * o.v + self.v * o.d[i]) }
    }
}
#[allow(clippy::suspicious_arithmetic_impl)] // the quotient rule
impl<const N: usize> Div for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn div(self, o: Dual<N>) -> Dual<N> {
        let v = self.v / o.v;
        let r = 1.0 / o.v;
        Dual { v, d: core::array::from_fn(|i| (self.d[i] - v * o.d[i]) * r) }
    }
}
impl<const N: usize> Neg for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn neg(self) -> Dual<N> {
        Dual { v: -self.v, d: self.d.map(|x| -x) }
    }
}
impl<const N: usize> Add<f64> for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn add(self, o: f64) -> Dual<N> {
        Dual { v: self.v + o, d: self.d }
    }
}
impl<const N: usize> Sub<f64> for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn sub(self, o: f64) -> Dual<N> {
        Dual { v: self.v - o, d: self.d }
    }
}
impl<const N: usize> Mul<f64> for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn mul(self, o: f64) -> Dual<N> {
        Dual { v: self.v * o, d: self.d.map(|x| x * o) }
    }
}
impl<const N: usize> Div<f64> for Dual<N> {
    type Output = Dual<N>;
    #[inline]
    fn div(self, o: f64) -> Dual<N> {
        Dual { v: self.v / o, d: self.d.map(|x| x / o) }
    }
}
impl<const N: usize> AddAssign for Dual<N> {
    #[inline]
    fn add_assign(&mut self, o: Dual<N>) {
        *self = *self + o;
    }
}
impl<const N: usize> SubAssign for Dual<N> {
    #[inline]
    fn sub_assign(&mut self, o: Dual<N>) {
        *self = *self - o;
    }
}

impl<const N: usize> Scalar for Dual<N> {
    const PLAIN: bool = false;
    const ZERO: Dual<N> = Dual::constant(0.0);
    const ONE: Dual<N> = Dual::constant(1.0);
    #[inline]
    fn from_f64(x: f64) -> Dual<N> {
        Dual::constant(x)
    }
    #[inline]
    fn value(self) -> f64 {
        self.v
    }
    #[inline]
    fn with_value(self, v: f64) -> Dual<N> {
        Dual { v, d: self.d }
    }
    fn sin(self) -> Dual<N> {
        self.chain(libm::sin(self.v), libm::cos(self.v))
    }
    fn cos(self) -> Dual<N> {
        self.chain(libm::cos(self.v), -libm::sin(self.v))
    }
    fn atan2(self, x: impl Into<Dual<N>>) -> Dual<N> {
        let x: Dual<N> = x.into();
        let r2 = x.v * x.v + self.v * self.v;
        // d atan2(y, x) = (x dy - y dx) / (x^2 + y^2); nothing at the origin.
        let (gy, gx) = if r2 > 0.0 { (x.v / r2, -self.v / r2) } else { (0.0, 0.0) };
        Dual { v: libm::atan2(self.v, x.v), d: core::array::from_fn(|i| gy * self.d[i] + gx * x.d[i]) }
    }
    fn asin(self) -> Dual<N> {
        let c2 = 1.0 - self.v * self.v;
        self.chain(libm::asin(self.v), if c2 > 0.0 { 1.0 / c2.sqrt() } else { 0.0 })
    }
    fn exp(self) -> Dual<N> {
        let e = libm::exp(self.v);
        self.chain(e, e)
    }
    fn ln(self) -> Dual<N> {
        self.chain(libm::log(self.v), 1.0 / self.v)
    }
    fn pow(self, y: f64) -> Dual<N> {
        let p = libm::pow(self.v, y);
        let slope = if self.v != 0.0 {
            y * p / self.v
        } else if y < 1.0 {
            0.0
        } else {
            y * libm::pow(self.v, y - 1.0)
        };
        self.chain(p, slope)
    }
    fn tanh(self) -> Dual<N> {
        let t = libm::tanh(self.v);
        self.chain(t, 1.0 - t * t)
    }
    fn sqrt(self) -> Dual<N> {
        let s = self.v.sqrt();
        self.chain(s, if self.v == 0.0 { 0.0 } else { 0.5 / s })
    }
    fn abs(self) -> Dual<N> {
        let sign = if self.v > 0.0 {
            1.0
        } else if self.v < 0.0 {
            -1.0
        } else {
            0.0
        };
        self.chain(self.v.abs(), sign)
    }
    fn signum(self) -> Dual<N> {
        Dual::constant(self.v.signum())
    }
    fn min(self, o: impl Into<Dual<N>>) -> Dual<N> {
        let o: Dual<N> = o.into();
        let from = if o.v < self.v || self.v.is_nan() { o } else { self };
        Dual { v: self.v.min(o.v), d: from.d }
    }
    fn max(self, o: impl Into<Dual<N>>) -> Dual<N> {
        let o: Dual<N> = o.into();
        let from = if o.v > self.v || self.v.is_nan() { o } else { self };
        Dual { v: self.v.max(o.v), d: from.d }
    }
    fn clamp(self, lo: impl Into<Dual<N>>, hi: impl Into<Dual<N>>) -> Dual<N> {
        let (lo, hi): (Dual<N>, Dual<N>) = (lo.into(), hi.into());
        let from = if self.v < lo.v {
            lo
        } else if self.v > hi.v {
            hi
        } else {
            self
        };
        Dual { v: self.v.clamp(lo.v, hi.v), d: from.d }
    }
    fn recip(self) -> Dual<N> {
        let r = 1.0 / self.v;
        self.chain(r, -r * r)
    }
}
