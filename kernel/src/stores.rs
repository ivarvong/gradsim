//! Consumables and other slow internal states that a force model integrates alongside the motion:
//! fuel in tanks, propellant, an engine's spool. The force model supplies their rates; the kernel
//! integrates them with the same fourth-order Runge-Kutta stages as the motion, so mass and the forces
//! that depend on it stay consistent within a step.
//!
//! A vehicle with nothing to consume uses `[f64; 0]`: no arithmetic is added, so its history is
//! bit-for-bit what it was before stores existed.

use crate::num::Scalar;

/// A fixed-size vector of integrated values. Implemented for arrays of a scalar (`f64` unless the step is run on
/// numbers that carry derivatives).
pub trait Stores<T = f64>: Copy + core::fmt::Debug + PartialEq {
    /// `self + rate * h`, componentwise.
    fn advanced(&self, rate: &Self, h: f64) -> Self;
    /// The fourth-order Runge-Kutta mean rate `(k1 + 2 k2 + 2 k3 + k4) / 6`, in the motion's own operation order.
    fn mean(k1: &Self, k2: &Self, k3: &Self, k4: &Self) -> Self;
    fn is_finite(&self) -> bool;
    /// The exact bits of every value (derivatives are not part of them), for fingerprints.
    fn bits(&self) -> impl Iterator<Item = u64> + '_;
}

impl<T: Scalar, const N: usize> Stores<T> for [T; N] {
    fn advanced(&self, rate: &Self, h: f64) -> Self {
        core::array::from_fn(|i| self[i] + rate[i] * h)
    }
    fn mean(k1: &Self, k2: &Self, k3: &Self, k4: &Self) -> Self {
        core::array::from_fn(|i| (k1[i] + k2[i] * 2.0 + k3[i] * 2.0 + k4[i]) * (1.0 / 6.0))
    }
    fn is_finite(&self) -> bool {
        self.iter().all(|x| x.is_finite())
    }
    fn bits(&self) -> impl Iterator<Item = u64> + '_ {
        self.iter().map(|x| x.value().to_bits())
    }
}
