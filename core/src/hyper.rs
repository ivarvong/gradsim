//! Second-order numbers: a value, its derivatives along `N` directions, its derivative along one more direction
//! `e`, and the mixed second derivatives along each of the `N` and `e` together. Run a function on `Hyper<N>` and
//! `d` is its gradient over the `N` directions, `e` its derivative along the other, and `de` the derivative of that
//! gradient along `e`: exactly, with no step. It is a dual number whose parts are themselves dual numbers in `e`,
//! truncated to what that product needs.
//!
//! Its use here: the state matrix A of a trimmed flight is the gradient of the flight's rates over the 13 flight
//! coordinates, and how A changes when a model parameter moves (the trim moving with it) is the derivative of that
//! gradient along one direction. With it, an eigenvalue's derivative with respect to a parameter is exact
//! (`c172::ident`): w^T (dA/dp) v / w^T v.
//!
//! The value part of every operation is the `f64` operation the simulator performs, and the conventions at
//! corners are `simkernel::dual`'s: the derivative is that of the branch the value took (`max`, `min`, `clamp`,
//! `abs`), zero where `dual` puts zero (`sqrt`, `asin`, `atan2` at their singular points), and second derivatives
//! follow the same branch.
use crate::num::{self, Scalar};
use core::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};

#[derive(Clone, Copy, Debug)]
pub struct Hyper<const N: usize> {
    pub v: f64,
    pub d: [f64; N],
    pub e: f64,
    pub de: [f64; N],
}

impl<const N: usize> Hyper<N> {
    #[inline]
    pub const fn constant(v: f64) -> Hyper<N> {
        Hyper { v, d: [0.0; N], e: 0.0, de: [0.0; N] }
    }
    /// The function with value `f`, first derivative `f1` and second `f2` at `self.v`, applied by the chain rule.
    #[inline]
    fn chain(self, f: f64, f1: f64, f2: f64) -> Hyper<N> {
        Hyper { v: f, d: self.d.map(|x| f1 * x), e: f1 * self.e, de: core::array::from_fn(|i| f1 * self.de[i] + f2 * self.d[i] * self.e) }
    }
    /// A function of two arguments with partials (fx, fy) and second partials (fxx, fxy, fyy).
    #[inline]
    fn chain2(x: Hyper<N>, y: Hyper<N>, f: f64, (fx, fy): (f64, f64), (fxx, fxy, fyy): (f64, f64, f64)) -> Hyper<N> {
        Hyper {
            v: f,
            d: core::array::from_fn(|i| fx * x.d[i] + fy * y.d[i]),
            e: fx * x.e + fy * y.e,
            de: core::array::from_fn(|i| {
                fx * x.de[i] + fy * y.de[i] + fxx * x.d[i] * x.e + fxy * (x.d[i] * y.e + y.d[i] * x.e) + fyy * y.d[i] * y.e
            }),
        }
    }
}

impl<const N: usize> PartialEq for Hyper<N> {
    fn eq(&self, o: &Hyper<N>) -> bool {
        self.v == o.v && self.d == o.d && self.e == o.e && self.de == o.de
    }
}
impl<const N: usize> PartialEq<f64> for Hyper<N> {
    fn eq(&self, o: &f64) -> bool {
        self.v == *o && self.e == 0.0 && self.d.iter().chain(self.de.iter()).all(|x| *x == 0.0)
    }
}
impl<const N: usize> PartialOrd for Hyper<N> {
    fn partial_cmp(&self, o: &Hyper<N>) -> Option<core::cmp::Ordering> {
        self.v.partial_cmp(&o.v)
    }
}
impl<const N: usize> PartialOrd<f64> for Hyper<N> {
    fn partial_cmp(&self, o: &f64) -> Option<core::cmp::Ordering> {
        self.v.partial_cmp(o)
    }
}
impl<const N: usize> From<f64> for Hyper<N> {
    fn from(v: f64) -> Hyper<N> {
        Hyper::constant(v)
    }
}
impl<const N: usize> Add for Hyper<N> {
    type Output = Hyper<N>;
    fn add(self, o: Hyper<N>) -> Hyper<N> {
        Hyper {
            v: self.v + o.v,
            d: core::array::from_fn(|i| self.d[i] + o.d[i]),
            e: self.e + o.e,
            de: core::array::from_fn(|i| self.de[i] + o.de[i]),
        }
    }
}
impl<const N: usize> Sub for Hyper<N> {
    type Output = Hyper<N>;
    fn sub(self, o: Hyper<N>) -> Hyper<N> {
        self + (-o)
    }
}
impl<const N: usize> Neg for Hyper<N> {
    type Output = Hyper<N>;
    fn neg(self) -> Hyper<N> {
        Hyper { v: -self.v, d: self.d.map(|x| -x), e: -self.e, de: self.de.map(|x| -x) }
    }
}
#[allow(clippy::suspicious_arithmetic_impl)] // the product rule, to second order
impl<const N: usize> Mul for Hyper<N> {
    type Output = Hyper<N>;
    fn mul(self, o: Hyper<N>) -> Hyper<N> {
        Hyper::chain2(self, o, self.v * o.v, (o.v, self.v), (0.0, 1.0, 0.0))
    }
}
#[allow(clippy::suspicious_arithmetic_impl)] // the quotient rule
impl<const N: usize> Div for Hyper<N> {
    type Output = Hyper<N>;
    fn div(self, o: Hyper<N>) -> Hyper<N> {
        self * o.recip()
    }
}
impl<const N: usize> Add<f64> for Hyper<N> {
    type Output = Hyper<N>;
    fn add(self, o: f64) -> Hyper<N> {
        Hyper { v: self.v + o, ..self }
    }
}
impl<const N: usize> Sub<f64> for Hyper<N> {
    type Output = Hyper<N>;
    fn sub(self, o: f64) -> Hyper<N> {
        Hyper { v: self.v - o, ..self }
    }
}
impl<const N: usize> Mul<f64> for Hyper<N> {
    type Output = Hyper<N>;
    fn mul(self, o: f64) -> Hyper<N> {
        Hyper { v: self.v * o, d: self.d.map(|x| x * o), e: self.e * o, de: self.de.map(|x| x * o) }
    }
}
impl<const N: usize> Div<f64> for Hyper<N> {
    type Output = Hyper<N>;
    fn div(self, o: f64) -> Hyper<N> {
        Hyper { v: self.v / o, d: self.d.map(|x| x / o), e: self.e / o, de: self.de.map(|x| x / o) }
    }
}
impl<const N: usize> AddAssign for Hyper<N> {
    fn add_assign(&mut self, o: Hyper<N>) {
        *self = *self + o;
    }
}
impl<const N: usize> SubAssign for Hyper<N> {
    fn sub_assign(&mut self, o: Hyper<N>) {
        *self = *self - o;
    }
}

impl<const N: usize> Scalar for Hyper<N> {
    const PLAIN: bool = false;
    const ZERO: Hyper<N> = Hyper::constant(0.0);
    const ONE: Hyper<N> = Hyper::constant(1.0);
    fn from_f64(x: f64) -> Hyper<N> {
        Hyper::constant(x)
    }
    fn value(self) -> f64 {
        self.v
    }
    fn with_value(self, v: f64) -> Hyper<N> {
        Hyper { v, ..self }
    }
    fn sin(self) -> Hyper<N> {
        let (s, c) = (num::sin(self.v), num::cos(self.v));
        self.chain(s, c, -s)
    }
    fn cos(self) -> Hyper<N> {
        let (s, c) = (num::sin(self.v), num::cos(self.v));
        self.chain(c, -s, -c)
    }
    fn atan2(self, x: impl Into<Hyper<N>>) -> Hyper<N> {
        let x: Hyper<N> = x.into();
        let (y0, x0) = (self.v, x.v);
        let r2 = x0 * x0 + y0 * y0;
        let f = num::atan2(y0, x0);
        if r2 > 0.0 {
            let r4 = r2 * r2;
            // f(y, x): f_y = x / r2, f_x = -y / r2; f_yy = -2xy / r4, f_xx = 2xy / r4, f_xy = (y^2 - x^2) / r4.
            Hyper::chain2(self, x, f, (x0 / r2, -y0 / r2), (-2.0 * x0 * y0 / r4, (y0 * y0 - x0 * x0) / r4, 2.0 * x0 * y0 / r4))
        } else {
            Hyper::constant(f)
        }
    }
    fn asin(self) -> Hyper<N> {
        let c2 = 1.0 - self.v * self.v;
        if c2 > 0.0 {
            let c = c2.sqrt();
            self.chain(num::asin(self.v), 1.0 / c, self.v / (c2 * c))
        } else {
            self.chain(num::asin(self.v), 0.0, 0.0)
        }
    }
    fn exp(self) -> Hyper<N> {
        let e = num::exp(self.v);
        self.chain(e, e, e)
    }
    fn ln(self) -> Hyper<N> {
        self.chain(num::ln(self.v), 1.0 / self.v, -1.0 / (self.v * self.v))
    }
    fn pow(self, y: f64) -> Hyper<N> {
        let p = num::pow(self.v, y);
        if self.v != 0.0 {
            self.chain(p, y * p / self.v, y * (y - 1.0) * p / (self.v * self.v))
        } else if y < 1.0 {
            self.chain(p, 0.0, 0.0)
        } else {
            self.chain(p, y * num::pow(self.v, y - 1.0), if y >= 2.0 { y * (y - 1.0) * num::pow(self.v, y - 2.0) } else { 0.0 })
        }
    }
    fn tanh(self) -> Hyper<N> {
        let t = num::tanh(self.v);
        self.chain(t, 1.0 - t * t, -2.0 * t * (1.0 - t * t))
    }
    fn sqrt(self) -> Hyper<N> {
        let s = self.v.sqrt();
        if self.v == 0.0 {
            self.chain(s, 0.0, 0.0)
        } else {
            self.chain(s, 0.5 / s, -0.25 / (s * self.v))
        }
    }
    fn abs(self) -> Hyper<N> {
        let sign = if self.v > 0.0 {
            1.0
        } else if self.v < 0.0 {
            -1.0
        } else {
            0.0
        };
        self.chain(self.v.abs(), sign, 0.0)
    }
    fn signum(self) -> Hyper<N> {
        Hyper::constant(self.v.signum())
    }
    fn min(self, o: impl Into<Hyper<N>>) -> Hyper<N> {
        let o: Hyper<N> = o.into();
        if o.v < self.v || self.v.is_nan() {
            o
        } else {
            self
        }
    }
    fn max(self, o: impl Into<Hyper<N>>) -> Hyper<N> {
        let o: Hyper<N> = o.into();
        if o.v > self.v || self.v.is_nan() {
            o
        } else {
            self
        }
    }
    fn clamp(self, lo: impl Into<Hyper<N>>, hi: impl Into<Hyper<N>>) -> Hyper<N> {
        let (lo, hi): (Hyper<N>, Hyper<N>) = (lo.into(), hi.into());
        if self.v < lo.v {
            lo
        } else if self.v > hi.v {
            hi
        } else {
            self
        }
    }
    fn recip(self) -> Hyper<N> {
        let r = 1.0 / self.v;
        self.chain(r, -r * r, 2.0 * r * r * r)
    }
}
