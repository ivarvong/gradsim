//! What the equations of motion act on, and what acts on it.
use crate::frames::{v, Body, Inertial, Rot, V};
use crate::num::Scalar;

/// The integrated part of the state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Motion<T = f64> {
    pub pos: V<Inertial, T>,
    pub vel: V<Inertial, T>,
    pub att: Rot<Body, Inertial, T>,
    /// Angular velocity relative to inertial space, expressed in the body frame, rad/s.
    pub omega: V<Body, T>,
}

impl Motion {
    /// The same motion as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(&self) -> Motion<T> {
        Motion { pos: self.pos.lift(), vel: self.vel.lift(), att: self.att.lift(), omega: self.omega.lift() }
    }
}

impl<T: Scalar> Motion<T> {
    /// The values, without their derivatives.
    pub fn value(&self) -> Motion {
        Motion { pos: self.pos.value(), vel: self.vel.value(), att: self.att.value(), omega: self.omega.value() }
    }
}

/// The inertia tensor about the centre of mass, in body axes. Exhaustive, so a vehicle says which kind it has.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Inertia<T = f64> {
    /// Principal moments about body x, y and z, kg m^2: the axes are principal axes.
    Principal(V<Body, T>),
    /// A vehicle symmetric about its x-z plane: moments about x, y, z plus the product of inertia
    /// `xz` = integral of x z dm, kg m^2 (the tensor's off-diagonal entries are -xz; Stevens, Lewis and
    /// Johnson, Aircraft Control and Simulation, 3rd ed., section 1.7, use the same sign).
    Symmetric { moments: V<Body, T>, xz: T },
}

impl<T: Scalar> Inertia<T> {
    /// The values, without their derivatives.
    pub fn value(&self) -> Inertia {
        match *self {
            Inertia::Principal(i) => Inertia::Principal(i.value()),
            Inertia::Symmetric { moments, xz } => Inertia::Symmetric { moments: moments.value(), xz: xz.value() },
        }
    }
    /// Angular acceleration from the moment about the centre of mass (Euler's equations, rigid body):
    /// I dw/dt = M - w x (I w). The `Principal` arm is the original arithmetic, operation for operation.
    pub fn angular_acceleration(&self, moment: V<Body, T>, o: V<Body, T>) -> V<Body, T> {
        match *self {
            Inertia::Principal(i) => {
                let torque = moment - o.cross(v(i.x * o.x, i.y * o.y, i.z * o.z));
                v(torque.x / i.x, torque.y / i.y, torque.z / i.z)
            }
            Inertia::Symmetric { moments: i, xz } => {
                let h = v(i.x * o.x - xz * o.z, i.y * o.y, i.z * o.z - xz * o.x);
                let t = moment - o.cross(h);
                let gamma = i.x * i.z - xz * xz;
                v((i.z * t.x + xz * t.z) / gamma, t.y / i.y, (xz * t.x + i.x * t.z) / gamma)
            }
        }
    }
    pub fn is_finite(&self) -> bool {
        match *self {
            Inertia::Principal(i) => i.is_finite(),
            Inertia::Symmetric { moments, xz } => moments.is_finite() && xz.is_finite(),
        }
    }
}

impl Inertia {
    /// The words a fingerprint covers, in a fixed order. `Principal` gives exactly the three moments.
    pub fn words(&self) -> ([f64; 4], usize) {
        match *self {
            Inertia::Principal(i) => ([i.x, i.y, i.z, 0.0], 3),
            Inertia::Symmetric { moments: i, xz } => ([i.x, i.y, i.z, xz], 4),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MassProps<T = f64> {
    pub mass: T,
    pub inertia: Inertia<T>,
}

impl<T: Scalar> MassProps<T> {
    /// The values, without their derivatives.
    pub fn value(&self) -> MassProps {
        MassProps { mass: self.mass.value(), inertia: self.inertia.value() }
    }
}

/// Force and moment about the centre of mass.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Wrench<T = f64> {
    pub force: V<Body, T>,
    pub moment: V<Body, T>,
}

impl<T: Scalar> Wrench<T> {
    pub const ZERO: Wrench<T> = Wrench { force: V::ZERO, moment: V::ZERO };
    pub fn plus(self, o: Wrench<T>) -> Wrench<T> {
        Wrench { force: self.force + o.force, moment: self.moment + o.moment }
    }
    /// A force applied at a point other than the centre of mass.
    pub fn at(point: V<Body, T>, force: V<Body, T>) -> Wrench<T> {
        Wrench { force, moment: point.cross(force) }
    }
}
