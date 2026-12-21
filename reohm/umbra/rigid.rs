// Both aligned frames use Columbia-forward, up, right. Eagle looks down -X.
// These coordinates are a reflection of the world triad. Keep angular quantities
// in this basis throughout and map only polar vectors into the gravity solver.
use super::*;
pub const X: V = V(1., 0., 0.);
const Y: V = V(0., 1., 0.);
const Z: V = V(0., 0., 1.);
#[derive(Clone, Copy, Debug)]
pub struct Q(pub f64, pub V);
impl Q {
    pub const ID: Q = Q(1., ZERO);
    pub fn inv(self) -> Self {
        Q(self.0, self.1 * (-1.))
    }
    pub fn compose(self, b: Self) -> Self {
        let w = self.0 * b.0 - self.1.dot(b.1);
        let v = self.1 * b.0 + b.1 * self.0 + self.1.cross(b.1);
        let k = w.signum() / (w * w + v.dot(v)).sqrt();
        Q(w * k, v * k)
    }
    pub fn exp(a: V) -> Self {
        let r = a.len();
        if r < 1e-15 {
            return Self::ID;
        }
        let (s, c) = (r * 0.5).sin_cos();
        Q(c, a * (s / r))
    }
    pub fn rotate(self, v: V) -> V {
        let t = self.1.cross(v) * 2.;
        v + t * self.0 + self.1.cross(t)
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Rigid {
    pub pose: Q,
    // Absolute body angular velocity and principal moments (kg m²).
    pub rate: V,
    inertia: V,
    arm: f64,
    jet: f64,
}
impl Rigid {
    pub fn new(eagle: bool, omega: f64) -> Self {
        let (inertia, arm, jet) = if eagle {
            (V(3900., 4400., 4900.), 1.12, 220.)
        } else {
            (V(31000., 86000., 91000.), 1.85, 880.)
        };
        Self {
            pose: Q::ID,
            rate: Z * (-omega),
            inertia,
            arm,
            jet,
        }
    }
    pub fn torque_command(self, stick: V, omega: f64, target: Option<Q>) -> V {
        let relative = self.rate + self.pose.inv().rotate(Z * omega);
        let desired = match target {
            Some(goal) => self.pose.inv().compose(goal).1 * 1.65,
            None => stick * 0.095,
        };
        let a = (desired - relative) * 3.6;
        let cap = self.arm * self.jet * 2.;
        let demand = |acc: f64, i: f64| (acc * i / cap).clamp(-1., 1.);
        V(
            demand(a.0, self.inertia.0),
            demand(a.1, self.inertia.1),
            demand(a.2, self.inertia.2),
        )
    }
    fn angular_accel(self, w: V, t: V) -> V {
        let i = self.inertia;
        let a = t - w.cross(V(i.0 * w.0, i.1 * w.1, i.2 * w.2));
        V(a.0 / i.0, a.1 / i.1, a.2 / i.2)
    }
    pub fn integrate(&mut self, h: f64, t: V, omega: f64) {
        let mid = self.rate + self.angular_accel(self.rate, t) * (h * 0.5);
        self.rate = self.rate + self.angular_accel(mid, t) * h;
        self.pose = Q::exp(Z * (omega * h))
            .compose(self.pose)
            .compose(Q::exp(mid * h));
    }
    // Six independently metered, reversible jet pairs. Common-mode firing
    // translates, differential firing rotates. Saturate the shared pair together.
    pub fn fire(self, translation: V, rotation: V, h: f64, fuel: &mut f64) -> (V, V) {
        let (mut force, mut torque, mut flow) = (ZERO, ZERO, 0.);
        for (axis, arm, linear, angular) in [
            (X, Y, translation.0, -rotation.2),
            (Y, Z, translation.1, -rotation.0),
            (Z, X, translation.2, -rotation.1),
        ] {
            let scale = self.jet / (linear.abs() + angular.abs()).max(1.);
            for sign in [-1., 1.] {
                let thrust = (linear + sign * angular) * scale;
                let f = axis * thrust;
                force = force + f;
                torque = torque + (arm * (sign * self.arm)).cross(f);
                flow += thrust.abs();
            }
        }
        let need = flow * h / EXHAUST;
        let k = if need > *fuel { *fuel / need } else { 1. };
        *fuel -= need.min(*fuel);
        (force * k, torque * k)
    }
}

#[cfg(all(test, apollo))]
#[test]
fn free_rotation_conserves_inertial_angular_momentum() {
    let mut r = Rigid::new(false, 0.);
    r.rate = V(0.08, -0.04, 0.06);
    let momentum = |r: Rigid| {
        let V(i, j, k) = r.inertia;
        let V(x, y, z) = r.rate;
        r.pose.rotate(V(i * x, j * y, k * z))
    };
    let initial = momentum(r);
    for _ in 0..3600 {
        r.integrate(DT, ZERO, 0.);
    }
    assert!((momentum(r) - initial).len() / initial.len() < 1e-6);
}
