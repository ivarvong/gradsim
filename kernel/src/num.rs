//! Every transcendental function the core uses, routed through one pure-Rust implementation
//! so native and WebAssembly builds produce identical bits. Never call `f64::sin` and friends directly.
//!
//! The functions are generic over a `Scalar`: `f64` (the simulator, where each is exactly the `libm` call it
//! always was) or a number that carries derivatives with it (`dual::Dual`). Generic code is monomorphised, so
//! the `f64` instantiation is the same machine arithmetic as code written for `f64`.
use core::fmt::Debug;
use core::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};

/// A real number the dynamics can be written in.
///
/// Arithmetic is with another scalar or with an `f64` on the right (`x * 2.0`); an `f64` on the left is spelled
/// `T::from_f64(1.0) - x` or with the operands swapped where the operation commutes. Comparisons are of values
/// (`x > 0.0`, `x < y`). Equality is exact identity: for a number carrying derivatives, `x == 0.0` holds only when
/// the value and every derivative are zero, so a shortcut taken "when x is exactly zero" never drops a derivative.
///
/// `min`, `max`, `clamp` and `atan2` take anything that converts into the scalar, so `x.max(0.0)` reads the same
/// in generic code as it does for `f64`. For `f64` every method is the function this module always exported.
pub trait Scalar:
    Copy
    + Debug
    + PartialEq
    + PartialOrd
    + PartialEq<f64>
    + PartialOrd<f64>
    + From<f64>
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
    + Neg<Output = Self>
    + Add<f64, Output = Self>
    + Sub<f64, Output = Self>
    + Mul<f64, Output = Self>
    + Div<f64, Output = Self>
    + AddAssign
    + SubAssign
{
    /// True for `f64` alone: code may take a path that exists only to save work there (a memo keyed on bits).
    const PLAIN: bool;
    const ZERO: Self;
    const ONE: Self;
    /// A constant: the value with no derivative.
    fn from_f64(x: f64) -> Self;
    /// The value, without its derivatives.
    fn value(self) -> f64;
    /// The derivatives of `self` carried on another value: `v` for `f64`. For results whose value comes from
    /// elsewhere (a converged solve, a table) and whose derivatives are worked out separately.
    fn with_value(self, v: f64) -> Self;
    fn sin(self) -> Self;
    fn cos(self) -> Self;
    /// `atan2(self, x)`: the angle of the point (x, self).
    fn atan2(self, x: impl Into<Self>) -> Self;
    fn asin(self) -> Self;
    fn exp(self) -> Self;
    /// Natural logarithm.
    fn ln(self) -> Self;
    /// `self` to a constant power.
    fn pow(self, y: f64) -> Self;
    fn tanh(self) -> Self;
    fn sqrt(self) -> Self;
    fn abs(self) -> Self;
    /// The sign as `f64::signum` gives it, a constant.
    fn signum(self) -> Self;
    fn min(self, o: impl Into<Self>) -> Self;
    fn max(self, o: impl Into<Self>) -> Self;
    fn clamp(self, lo: impl Into<Self>, hi: impl Into<Self>) -> Self;
    /// `1 / self`.
    fn recip(self) -> Self;
    fn is_finite(self) -> bool {
        self.value().is_finite()
    }
    fn is_nan(self) -> bool {
        self.value().is_nan()
    }
}

impl Scalar for f64 {
    const PLAIN: bool = true;
    const ZERO: f64 = 0.0;
    const ONE: f64 = 1.0;
    #[inline(always)]
    fn from_f64(x: f64) -> f64 {
        x
    }
    #[inline(always)]
    fn value(self) -> f64 {
        self
    }
    #[inline(always)]
    fn with_value(self, v: f64) -> f64 {
        v
    }
    #[inline(always)]
    fn sin(self) -> f64 {
        libm::sin(self)
    }
    #[inline(always)]
    fn cos(self) -> f64 {
        libm::cos(self)
    }
    #[inline(always)]
    fn atan2(self, x: impl Into<f64>) -> f64 {
        libm::atan2(self, x.into())
    }
    #[inline(always)]
    fn asin(self) -> f64 {
        libm::asin(self)
    }
    #[inline(always)]
    fn exp(self) -> f64 {
        libm::exp(self)
    }
    #[inline(always)]
    fn ln(self) -> f64 {
        libm::log(self)
    }
    #[inline(always)]
    fn pow(self, y: f64) -> f64 {
        libm::pow(self, y)
    }
    #[inline(always)]
    fn tanh(self) -> f64 {
        libm::tanh(self)
    }
    /// IEEE 754 requires a correctly rounded square root, so the intrinsic is already portable.
    #[inline(always)]
    fn sqrt(self) -> f64 {
        f64::sqrt(self)
    }
    #[inline(always)]
    fn abs(self) -> f64 {
        f64::abs(self)
    }
    #[inline(always)]
    fn signum(self) -> f64 {
        f64::signum(self)
    }
    #[inline(always)]
    fn min(self, o: impl Into<f64>) -> f64 {
        f64::min(self, o.into())
    }
    #[inline(always)]
    fn max(self, o: impl Into<f64>) -> f64 {
        f64::max(self, o.into())
    }
    #[inline(always)]
    fn clamp(self, lo: impl Into<f64>, hi: impl Into<f64>) -> f64 {
        f64::clamp(self, lo.into(), hi.into())
    }
    #[inline(always)]
    fn recip(self) -> f64 {
        1.0 / self
    }
    #[inline(always)]
    fn is_finite(self) -> bool {
        f64::is_finite(self)
    }
    #[inline(always)]
    fn is_nan(self) -> bool {
        f64::is_nan(self)
    }
}

#[inline(always)]
pub fn sin<T: Scalar>(x: T) -> T {
    x.sin()
}
#[inline(always)]
pub fn cos<T: Scalar>(x: T) -> T {
    x.cos()
}
#[inline(always)]
pub fn atan2<T: Scalar>(y: T, x: T) -> T {
    y.atan2(x)
}
#[inline(always)]
pub fn asin<T: Scalar>(x: T) -> T {
    x.asin()
}
#[inline(always)]
pub fn exp<T: Scalar>(x: T) -> T {
    x.exp()
}
/// Natural logarithm.
#[inline(always)]
pub fn ln<T: Scalar>(x: T) -> T {
    x.ln()
}
#[inline(always)]
pub fn pow<T: Scalar>(x: T, y: f64) -> T {
    x.pow(y)
}
#[inline(always)]
pub fn tanh<T: Scalar>(x: T) -> T {
    x.tanh()
}
/// IEEE 754 requires a correctly rounded square root, so the intrinsic is already portable.
#[inline(always)]
pub fn sqrt<T: Scalar>(x: T) -> T {
    x.sqrt()
}

/// An angle. Radians inside, but callers must say which unit they are holding.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Angle(f64);

impl Angle {
    pub const ZERO: Angle = Angle(0.0);
    pub const fn from_radians(r: f64) -> Angle {
        Angle(r)
    }
    pub fn from_degrees(d: f64) -> Angle {
        Angle(d * core::f64::consts::PI / 180.0)
    }
    pub const fn radians(self) -> f64 {
        self.0
    }
    pub fn degrees(self) -> f64 {
        self.0 * 180.0 / core::f64::consts::PI
    }
    pub fn sin(self) -> f64 {
        sin(self.0)
    }
    pub fn cos(self) -> f64 {
        cos(self.0)
    }
    pub fn tan(self) -> f64 {
        sin(self.0) / cos(self.0)
    }
}
