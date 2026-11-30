//! Vectors and rotations that carry their reference frame in the type.
//! Adding a body-frame vector to an inertial one is a compile error, not a flight-test finding.
use crate::num;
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
pub struct V<F: Frame> {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    frame: PhantomData<F>,
}

pub const fn v<F: Frame>(x: f64, y: f64, z: f64) -> V<F> {
    V { x, y, z, frame: PhantomData }
}

impl<F: Frame> V<F> {
    pub const ZERO: V<F> = v(0.0, 0.0, 0.0);
    pub fn dot(self, o: V<F>) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    pub fn cross(self, o: V<F>) -> V<F> {
        v(self.y * o.z - self.z * o.y, self.z * o.x - self.x * o.z, self.x * o.y - self.y * o.x)
    }
    pub fn norm(self) -> f64 {
        num::sqrt(self.dot(self))
    }
    /// Unit vector, or `None` when the input has no direction.
    pub fn unit(self) -> Option<V<F>> {
        let n = self.norm();
        (n > 0.0 && n.is_finite()).then(|| self * (1.0 / n))
    }
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }
}

impl<F: Frame> Add for V<F> {
    type Output = V<F>;
    fn add(self, o: V<F>) -> V<F> {
        v(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}
impl<F: Frame> Sub for V<F> {
    type Output = V<F>;
    fn sub(self, o: V<F>) -> V<F> {
        v(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}
impl<F: Frame> Mul<f64> for V<F> {
    type Output = V<F>;
    fn mul(self, k: f64) -> V<F> {
        v(self.x * k, self.y * k, self.z * k)
    }
}
impl<F: Frame> Neg for V<F> {
    type Output = V<F>;
    fn neg(self) -> V<F> {
        v(-self.x, -self.y, -self.z)
    }
}

/// Bare quaternion arithmetic. Private to this module: outside it, rotations always carry frames.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Q {
    w: f64,
    x: f64,
    y: f64,
    z: f64,
}

impl Q {
    fn mul(self, o: Q) -> Q {
        Q {
            w: self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
            x: self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            y: self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            z: self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
        }
    }
    fn scale(self, k: f64) -> Q {
        Q { w: self.w * k, x: self.x * k, y: self.y * k, z: self.z * k }
    }
    fn add(self, o: Q) -> Q {
        Q { w: self.w + o.w, x: self.x + o.x, y: self.y + o.y, z: self.z + o.z }
    }
    fn normalized(self) -> Q {
        self.scale(1.0 / num::sqrt(self.w * self.w + self.x * self.x + self.y * self.y + self.z * self.z))
    }
}

/// A rotation that takes vectors expressed in frame `A` to frame `B`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rot<A: Frame, B: Frame> {
    q: Q,
    frames: PhantomData<(A, B)>,
}

/// Time derivative of a rotation, as produced by `Rot::rate`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RotRate<A: Frame, B: Frame> {
    q: Q,
    frames: PhantomData<(A, B)>,
}

impl<A: Frame, B: Frame> RotRate<A, B> {
    pub fn scale(self, k: f64) -> Self {
        RotRate { q: self.q.scale(k), frames: PhantomData }
    }
    pub fn plus(self, o: Self) -> Self {
        RotRate { q: self.q.add(o.q), frames: PhantomData }
    }
}

impl<A: Frame, B: Frame> Rot<A, B> {
    fn of(q: Q) -> Self {
        Rot { q, frames: PhantomData }
    }

    pub fn apply(self, a: V<A>) -> V<B> {
        let u: V<B> = v(self.q.x, self.q.y, self.q.z);
        let p: V<B> = v(a.x, a.y, a.z);
        let t = u.cross(p) * 2.0;
        p + t * self.q.w + u.cross(t)
    }

    pub fn inverse(self) -> Rot<B, A> {
        Rot::of(Q { w: self.q.w, x: -self.q.x, y: -self.q.y, z: -self.q.z })
    }

    /// Compose: first this rotation, then `next`.
    pub fn then<C: Frame>(self, next: Rot<B, C>) -> Rot<A, C> {
        Rot::of(next.q.mul(self.q))
    }

    /// Build from the three axes of `A` expressed in `B`. The axes must be orthonormal.
    pub fn from_axes(ax: V<B>, ay: V<B>, az: V<B>) -> Rot<A, B> {
        let (m00, m01, m02) = (ax.x, ay.x, az.x);
        let (m10, m11, m12) = (ax.y, ay.y, az.y);
        let (m20, m21, m22) = (ax.z, ay.z, az.z);
        let tr = m00 + m11 + m22;
        let q = if tr > 0.0 {
            let s = num::sqrt(tr + 1.0) * 2.0;
            Q { w: 0.25 * s, x: (m21 - m12) / s, y: (m02 - m20) / s, z: (m10 - m01) / s }
        } else if m00 > m11 && m00 > m22 {
            let s = num::sqrt(1.0 + m00 - m11 - m22) * 2.0;
            Q { w: (m21 - m12) / s, x: 0.25 * s, y: (m01 + m10) / s, z: (m02 + m20) / s }
        } else if m11 > m22 {
            let s = num::sqrt(1.0 + m11 - m00 - m22) * 2.0;
            Q { w: (m02 - m20) / s, x: (m01 + m10) / s, y: 0.25 * s, z: (m12 + m21) / s }
        } else {
            let s = num::sqrt(1.0 + m22 - m00 - m11) * 2.0;
            Q { w: (m10 - m01) / s, x: (m02 + m20) / s, y: (m12 + m21) / s, z: 0.25 * s }
        };
        Rot::of(q.normalized())
    }

    /// Rate of change given the angular velocity of `A` relative to `B`, expressed in `A`.
    pub fn rate(self, omega: V<A>) -> RotRate<A, B> {
        let o = Q { w: 0.0, x: omega.x, y: omega.y, z: omega.z };
        RotRate { q: self.q.mul(o).scale(0.5), frames: PhantomData }
    }

    /// First-order update, renormalised. Used for integrator stages and the final blend alike.
    pub fn advanced(self, rate: RotRate<A, B>, h: f64) -> Rot<A, B> {
        Rot::of(self.q.add(rate.q.scale(h)).normalized())
    }

    pub fn is_finite(self) -> bool {
        self.q.w.is_finite() && self.q.x.is_finite() && self.q.y.is_finite() && self.q.z.is_finite()
    }

    /// Quaternion components in w, x, y, z order.
    pub fn wxyz(self) -> [f64; 4] {
        [self.q.w, self.q.x, self.q.y, self.q.z]
    }

    /// The rotation with exactly these quaternion components (w, x, y, z), as `wxyz` gave them: no normalisation,
    /// so a saved state comes back bit for bit. `None` unless they are finite and of unit length to 1e-9.
    pub fn from_wxyz(q: [f64; 4]) -> Option<Rot<A, B>> {
        let [w, x, y, z] = q;
        let n = w * w + x * x + y * y + z * z;
        let unit = q.iter().all(|c| c.is_finite()) && (n - 1.0).abs() < 1e-9;
        unit.then_some(Rot::of(Q { w, x, y, z }))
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
