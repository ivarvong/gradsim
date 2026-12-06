//! Vectors and rotations that carry their reference frame in the type.
//! Adding a body-frame vector to an inertial one is a compile error, not a flight-test finding.
use crate::num::{self, Scalar};
use core::marker::PhantomData;
use core::ops::{Add, Mul, Neg, Sub};

pub trait Frame: Copy + core::fmt::Debug + PartialEq + 'static {}

/// Planet-centred, non-rotating. The equations of motion are integrated here.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Inertial;
/// Local level at some point: x north, y east, z down.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ned;
/// Fixed to the vehicle at its centre of mass: x forward, y right, z down.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Body;

impl Frame for Inertial {}
impl Frame for Ned {}
impl Frame for Body {}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct V<F: Frame, T = f64> {
    pub x: T,
    pub y: T,
    pub z: T,
    frame: PhantomData<F>,
}

pub const fn v<F: Frame, T>(x: T, y: T, z: T) -> V<F, T> {
    V { x, y, z, frame: PhantomData }
}

impl<F: Frame> V<F> {
    /// The same vector as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(self) -> V<F, T> {
        v(T::from_f64(self.x), T::from_f64(self.y), T::from_f64(self.z))
    }
}

impl<F: Frame, T: Scalar> V<F, T> {
    pub const ZERO: V<F, T> = v(T::ZERO, T::ZERO, T::ZERO);
    /// The values, without their derivatives.
    pub fn value(self) -> V<F> {
        v(self.x.value(), self.y.value(), self.z.value())
    }
    pub fn dot(self, o: V<F, T>) -> T {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    pub fn cross(self, o: V<F, T>) -> V<F, T> {
        v(self.y * o.z - self.z * o.y, self.z * o.x - self.x * o.z, self.x * o.y - self.y * o.x)
    }
    pub fn norm(self) -> T {
        num::sqrt(self.dot(self))
    }
    /// Unit vector, or `None` when the input has no direction.
    pub fn unit(self) -> Option<V<F, T>> {
        let n = self.norm();
        (n > 0.0 && n.is_finite()).then(|| self * n.recip())
    }
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }
}

impl<F: Frame, T: Scalar> Add for V<F, T> {
    type Output = V<F, T>;
    fn add(self, o: V<F, T>) -> V<F, T> {
        v(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}
impl<F: Frame, T: Scalar> Sub for V<F, T> {
    type Output = V<F, T>;
    fn sub(self, o: V<F, T>) -> V<F, T> {
        v(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}
/// Scaling by the vector's own scalar or by an `f64`.
impl<F: Frame, K: Copy, T: Scalar + Mul<K, Output = T>> Mul<K> for V<F, T> {
    type Output = V<F, T>;
    fn mul(self, k: K) -> V<F, T> {
        v(self.x * k, self.y * k, self.z * k)
    }
}
impl<F: Frame, T: Scalar> Neg for V<F, T> {
    type Output = V<F, T>;
    fn neg(self) -> V<F, T> {
        v(-self.x, -self.y, -self.z)
    }
}

/// Bare quaternion arithmetic. Private to this module: outside it, rotations always carry frames.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Q<T> {
    w: T,
    x: T,
    y: T,
    z: T,
}

impl<T: Scalar> Q<T> {
    fn mul(self, o: Q<T>) -> Q<T> {
        Q {
            w: self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
            x: self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            y: self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            z: self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
        }
    }
    fn scale<K: Copy>(self, k: K) -> Q<T>
    where
        T: Mul<K, Output = T>,
    {
        Q { w: self.w * k, x: self.x * k, y: self.y * k, z: self.z * k }
    }
    fn add(self, o: Q<T>) -> Q<T> {
        Q { w: self.w + o.w, x: self.x + o.x, y: self.y + o.y, z: self.z + o.z }
    }
    fn normalized(self) -> Q<T> {
        self.scale(num::sqrt(self.w * self.w + self.x * self.x + self.y * self.y + self.z * self.z).recip())
    }
}

/// A rotation that takes vectors expressed in frame `A` to frame `B`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rot<A: Frame, B: Frame, T = f64> {
    q: Q<T>,
    frames: PhantomData<(A, B)>,
}

/// Time derivative of a rotation, as produced by `Rot::rate`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RotRate<A: Frame, B: Frame, T = f64> {
    q: Q<T>,
    frames: PhantomData<(A, B)>,
}

impl<A: Frame, B: Frame, T: Scalar> RotRate<A, B, T> {
    pub fn scale(self, k: f64) -> Self {
        RotRate { q: self.q.scale(k), frames: PhantomData }
    }
    pub fn plus(self, o: Self) -> Self {
        RotRate { q: self.q.add(o.q), frames: PhantomData }
    }
}

impl<A: Frame, B: Frame> Rot<A, B> {
    /// The same rotation as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(self) -> Rot<A, B, T> {
        let Q { w, x, y, z } = self.q;
        Rot::of(Q { w: T::from_f64(w), x: T::from_f64(x), y: T::from_f64(y), z: T::from_f64(z) })
    }
}

impl<A: Frame, B: Frame, T: Scalar> Rot<A, B, T> {
    fn of(q: Q<T>) -> Self {
        Rot { q, frames: PhantomData }
    }

    /// The values, without their derivatives.
    pub fn value(self) -> Rot<A, B> {
        Rot::of(Q { w: self.q.w.value(), x: self.q.x.value(), y: self.q.y.value(), z: self.q.z.value() })
    }

    pub fn apply(self, a: V<A, T>) -> V<B, T> {
        let u: V<B, T> = v(self.q.x, self.q.y, self.q.z);
        let p: V<B, T> = v(a.x, a.y, a.z);
        let t = u.cross(p) * 2.0;
        p + t * self.q.w + u.cross(t)
    }

    pub fn inverse(self) -> Rot<B, A, T> {
        Rot::of(Q { w: self.q.w, x: -self.q.x, y: -self.q.y, z: -self.q.z })
    }

    /// Compose: first this rotation, then `next`.
    pub fn then<C: Frame>(self, next: Rot<B, C, T>) -> Rot<A, C, T> {
        Rot::of(next.q.mul(self.q))
    }

    /// Build from the three axes of `A` expressed in `B`. The axes must be orthonormal.
    pub fn from_axes(ax: V<B, T>, ay: V<B, T>, az: V<B, T>) -> Rot<A, B, T> {
        let (m00, m01, m02) = (ax.x, ay.x, az.x);
        let (m10, m11, m12) = (ax.y, ay.y, az.y);
        let (m20, m21, m22) = (ax.z, ay.z, az.z);
        let tr = m00 + m11 + m22;
        let q = if tr > 0.0 {
            let s = num::sqrt(tr + 1.0) * 2.0;
            Q { w: s * 0.25, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s }
        } else if m00 > m11 && m00 > m22 {
            let s = num::sqrt(m00 + 1.0 - m11 - m22) * 2.0;
            Q { w: (m21 - m12) / s, x: s * 0.25, y: (m01 + m10) / s, z: (m02 + m20) / s }
        } else if m11 > m22 {
            let s = num::sqrt(m11 + 1.0 - m00 - m22) * 2.0;
            Q { w: (m02 - m20) / s, x: (m01 + m10) / s, y: s * 0.25, z: (m12 + m21) / s }
        } else {
            let s = num::sqrt(m22 + 1.0 - m00 - m11) * 2.0;
            Q { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: s * 0.25 }
        };
        Rot::of(q.normalized())
    }

    /// Rate of change given the angular velocity of `A` relative to `B`, expressed in `A`.
    pub fn rate(self, omega: V<A, T>) -> RotRate<A, B, T> {
        let o = Q { w: T::ZERO, x: omega.x, y: omega.y, z: omega.z };
        RotRate { q: self.q.mul(o).scale(0.5), frames: PhantomData }
    }

    /// First-order update, renormalised. Used for integrator stages and the final blend alike.
    pub fn advanced(self, rate: RotRate<A, B, T>, h: f64) -> Rot<A, B, T> {
        Rot::of(self.q.add(rate.q.scale(h)).normalized())
    }

    pub fn is_finite(self) -> bool {
        self.q.w.is_finite() && self.q.x.is_finite() && self.q.y.is_finite() && self.q.z.is_finite()
    }

    /// Quaternion components in w, x, y, z order.
    pub fn wxyz(self) -> [T; 4] {
        [self.q.w, self.q.x, self.q.y, self.q.z]
    }

    /// The rotation with exactly these quaternion components (w, x, y, z), as `wxyz` gave them: no normalisation,
    /// so a saved state comes back bit for bit. `None` unless they are finite and of unit length to 1e-9.
    pub fn from_wxyz(q: [T; 4]) -> Option<Rot<A, B, T>> {
        let [w, x, y, z] = q;
        let n = w * w + x * x + y * y + z * z;
        let unit = q.iter().all(|c| c.is_finite()) && (n - 1.0).abs() < 1e-9;
        unit.then_some(Rot::of(Q { w, x, y, z }))
    }

    /// The quaternion with exactly these components (w, x, y, z), with no check that they are a rotation. For
    /// derivative work alone, where the four components are varied as free numbers: `apply` and `rate` are then the
    /// same polynomials in them, and the step's renormalisation brings the result back to a rotation.
    pub fn from_wxyz_raw(q: [T; 4]) -> Rot<A, B, T> {
        let [w, x, y, z] = q;
        Rot::of(Q { w, x, y, z })
    }
}

impl Rot<Body, Ned> {
    /// Roll, pitch and heading in radians.
    pub fn euler(self) -> (f64, f64, f64) {
        let Q { w, x, y, z } = self.q;
        let roll = num::atan2(2.0 * (w * x + y * z), 1.0 - 2.0 * (x * x + y * y));
        let pitch = num::asin((2.0 * (w * y - z * x)).clamp(-1.0, 1.0));
        let yaw = num::atan2(2.0 * (w * z + x * y), 1.0 - 2.0 * (y * y + z * z));
        (roll, pitch, yaw)
    }
}
