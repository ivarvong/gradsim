//! Every transcendental function the core uses, routed through one pure-Rust implementation
//! so native and WebAssembly builds produce identical bits. Never call `f64::sin` and friends directly.
pub fn sin(x: f64) -> f64 {
    libm::sin(x)
}
pub fn cos(x: f64) -> f64 {
    libm::cos(x)
}
pub fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}
pub fn asin(x: f64) -> f64 {
    libm::asin(x)
}
pub fn exp(x: f64) -> f64 {
    libm::exp(x)
}
/// Natural logarithm.
pub fn ln(x: f64) -> f64 {
    libm::log(x)
}
pub fn pow(x: f64, y: f64) -> f64 {
    libm::pow(x, y)
}
pub fn tanh(x: f64) -> f64 {
    libm::tanh(x)
}
/// IEEE 754 requires a correctly rounded square root, so the intrinsic is already portable.
pub fn sqrt(x: f64) -> f64 {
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
