//! Dual numbers on their own, and the kernel's step run on them: a toy world and a toy vehicle written once for
//! every scalar give the step's Jacobian, checked against central differences of the `f64` step.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simkernel::body::{Inertia, MassProps, Motion, Wrench};
use simkernel::dual::Dual;
use simkernel::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use simkernel::frames::{v, Body, Inertial, Rot, V};
use simkernel::num::{self, Angle, Scalar};
use simkernel::step::{step, Forces, Load, RigidBody};
use simkernel::time::{Dt, Tick, Time};

type D1 = Dual<1>;

fn x(v: f64) -> D1 {
    Dual::variable(v, 0)
}

/// Value and derivative of `f` at `at` against the analytic pair.
fn check(name: &str, f: impl Fn(D1) -> D1, at: f64, value: f64, slope: f64) {
    let y = f(x(at));
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-14 * (1.0 + b.abs());
    assert!(close(y.v, value) && close(y.d[0], slope), "{name} at {at}: got ({}, {}), want ({value}, {slope})", y.v, y.d[0]);
}

#[test]
fn arithmetic_follows_the_chain_rule() {
    let a = 0.7_f64;
    check("x + x*x", |x| x + x * x, a, a + a * a, 1.0 + 2.0 * a);
    check("x - 3", |x| x - 3.0, a, a - 3.0, 1.0);
    check("x * 3 / x", |x| x * 3.0 / x, a, 3.0, 0.0);
    check(
        "(x*x + 1) / (x + 2)",
        |x| (x * x + 1.0) / (x + 2.0),
        a,
        (a * a + 1.0) / (a + 2.0),
        (a * a + 4.0 * a - 1.0) / ((a + 2.0) * (a + 2.0)),
    );
    check("-x / 4", |x| -x / 4.0, a, -a / 4.0, -0.25);
    check("recip", |x| x.recip(), a, 1.0 / a, -1.0 / (a * a));
    check("sin", num::sin, a, a.sin(), a.cos());
    check("cos", num::cos, a, a.cos(), -a.sin());
    check("exp", num::exp, a, a.exp(), a.exp());
    check("ln", num::ln, a, a.ln(), 1.0 / a);
    check("sqrt", num::sqrt, a, a.sqrt(), 0.5 / a.sqrt());
    check("tanh", num::tanh, a, a.tanh(), 1.0 - a.tanh() * a.tanh());
    check("asin", num::asin, a, a.asin(), 1.0 / (1.0 - a * a).sqrt());
    check("pow 2.5", |x| num::pow(x, 2.5), a, a.powf(2.5), 2.5 * a.powf(1.5));
    check("atan2(x, 2)", |x| x.atan2(2.0), a, a.atan2(2.0), 2.0 / (4.0 + a * a));
    check("atan2(2, x)", |x| D1::from_f64(2.0).atan2(x), a, 2.0_f64.atan2(a), -2.0 / (4.0 + a * a));
    let mut y = x(a);
    y += x(a) * 2.0;
    y -= D1::from_f64(1.0);
    assert_eq!((y.v, y.d[0]), (3.0 * a - 1.0, 3.0));
}

#[test]
fn several_directions_are_carried_at_once() {
    // f(a, b) = a sin(b) + b / a at (2, 0.5): the gradient is (sin b - b / a^2, a cos b + 1 / a).
    let (a, b) = (Dual::<2>::variable(2.0, 0), Dual::<2>::variable(0.5, 1));
    let f = a * num::sin(b) + b / a;
    assert!((f.v - (2.0 * 0.5_f64.sin() + 0.25)).abs() < 1e-15);
    assert!((f.d[0] - (0.5_f64.sin() - 0.125)).abs() < 1e-15);
    assert!((f.d[1] - (2.0 * 0.5_f64.cos() + 0.5)).abs() < 1e-15);
}

#[test]
fn corners_have_the_documented_derivatives() {
    let c = |v: f64| D1::from_f64(v);
    // max and min: the selected operand's derivative; a tie goes to the first.
    assert_eq!(x(2.0).max(1.0).d[0], 1.0);
    assert_eq!(x(0.5).max(1.0).d[0], 0.0);
    assert_eq!(x(1.0).max(1.0).d[0], 1.0);
    assert_eq!(c(1.0).max(x(1.0)).d[0], 0.0);
    assert_eq!(x(2.0).min(1.0).d[0], 0.0);
    assert_eq!(x(1.0).min(1.0).d[0], 1.0);
    assert_eq!(x(2.0).min(x(3.0) * 2.0).d[0], 1.0);
    assert_eq!(x(7.0).min(x(3.0) * 2.0).d[0], 2.0);
    // clamp: the bound's derivative outside, the argument's inside and on the bounds.
    assert_eq!(x(0.5).clamp(0.0, 1.0).d[0], 1.0);
    assert_eq!(x(1.5).clamp(0.0, 1.0), c(1.0));
    assert_eq!(x(-0.5).clamp(0.0, 1.0), c(0.0));
    assert_eq!(x(1.0).clamp(0.0, 1.0).d[0], 1.0);
    assert_eq!(x(3.0).clamp(0.0, x(1.0) * 5.0).d[0], 1.0);
    assert_eq!(x(9.0).clamp(0.0, x(1.0) * 5.0).d[0], 5.0);
    // abs, signum, sqrt, asin, atan2, pow at their corners.
    assert_eq!((x(-2.0).abs().d[0], x(2.0).abs().d[0], x(0.0).abs().d[0]), (-1.0, 1.0, 0.0));
    assert_eq!(x(-2.0).signum(), c(-1.0));
    assert_eq!(num::sqrt(x(0.0)), c(0.0));
    assert_eq!(num::asin(x(1.0)).d[0], 0.0);
    assert_eq!(x(0.0).atan2(x(0.0)).d[0], 0.0);
    assert_eq!(num::pow(x(0.0), 0.5).d[0], 0.0);
    assert_eq!(num::pow(x(0.0), 1.0).d[0], 1.0);
    assert_eq!(num::pow(x(0.0), 2.0).d[0], 0.0);
    // Comparisons are of values; equality also needs every derivative equal.
    assert!(x(1.0) > 0.5 && x(1.0) < c(2.0) && x(1.0) <= c(1.0) && x(1.0) >= 1.0);
    assert!(x(0.0) != 0.0 && c(0.0) == 0.0 && x(1.0) != c(1.0) && x(1.0) == x(1.0));
    assert!(x(1.0).is_finite() && !(x(1.0) / 0.0).is_finite() && num::sqrt(x(-1.0)).is_nan());
    const { assert!(!D1::PLAIN && f64::PLAIN) };
}

const MU: f64 = 3.986_004_418e14;
const RADIUS: f64 = 6_378_137.0;

/// A point-mass planet with an exponential atmosphere at rest, written once for every scalar.
struct Planet;
impl<T: Scalar> Env<T> for Planet {
    fn gravity(&self, _: Time, pos: V<Inertial, T>) -> V<Inertial, T> {
        let r = pos.norm();
        pos * (-(r * r * r).recip() * MU)
    }
    fn atmosphere(&self, _: Time, pos: V<Inertial, T>) -> Atmosphere<T> {
        let h = pos.norm() - RADIUS;
        Atmosphere::Gas {
            density: num::exp(-h / 8000.0) * 1.2,
            speed_of_sound: T::from_f64(340.0),
            velocity: V::ZERO,
            temperature: T::from_f64(287.7),
        }
    }
    fn surface(&self, _: Time, pos: V<Inertial, T>) -> SurfaceProbe<T> {
        SurfaceProbe { depth: -(pos.norm() - RADIUS), normal: pos.unit().unwrap_or(v(T::ZERO, T::ZERO, T::ONE)), velocity: V::ZERO }
    }
    fn locate(&self, _: Time, pos: V<Inertial, T>) -> Local<T> {
        Local {
            at: Geodetic::from_angles(Angle::ZERO, Angle::ZERO),
            altitude: pos.norm() - RADIUS,
            geoid: T::ZERO,
            ned: Rot::from_axes(v(T::ONE, T::ZERO, T::ZERO), v(T::ZERO, T::ONE, T::ZERO), v(T::ZERO, T::ZERO, T::ONE)),
            frame_velocity: V::ZERO,
            frame_spin: V::ZERO,
        }
    }
    fn place(&self, _: Time, _: Geodetic, altitude: T) -> V<Inertial, T> {
        v(altitude + RADIUS, T::ZERO, T::ZERO)
    }
}

/// A dart: drag on its speed through the air, a restoring moment that turns its nose into the wind, a thruster the
/// control commands along body x, and a tank it burns from. Enough to couple every state to every other.
struct Dart;
impl<T: Scalar> Forces<T> for Dart {
    type Controls = T;
    type Stores = [T; 1];
    fn mass(&self, s: &[T; 1]) -> MassProps<T> {
        MassProps {
            mass: s[0] + 50.0,
            inertia: Inertia::Symmetric { moments: v(s[0] * 0.1 + 4.0, s[0] * 0.2 + 30.0, s[0] * 0.2 + 31.0), xz: T::from_f64(1.5) },
        }
    }
    fn load<E: Env<T>>(&self, t: Time, m: &Motion<T>, _: &[T; 1], thrust: &T, env: &E) -> Load<[T; 1], T> {
        let Atmosphere::Gas { density, velocity, .. } = env.atmosphere(t, m.pos) else {
            return Load { wrench: Wrench::ZERO, flow: [T::ZERO] };
        };
        let air = m.att.inverse().apply(m.vel - velocity);
        let q = density * air.norm() * 0.5;
        let drag = air * (-q * 0.3);
        let restoring = v(T::ZERO, air.z * q * -0.8, air.y * q * 0.8) - m.omega * (q * 2.0);
        Load { wrench: Wrench { force: drag + v(*thrust, T::ZERO, T::ZERO), moment: restoring }, flow: [-thrust.abs() / 2500.0] }
    }
}

const N: usize = 15;

fn pack(b: &RigidBody<[f64; 1]>, thrust: f64) -> [f64; N] {
    let (m, q) = (&b.motion, b.motion.att.wxyz());
    [m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, q[0], q[1], q[2], q[3], m.omega.x, m.omega.y, m.omega.z, b.stores[0], thrust]
}

/// One step from the packed state and control, in any scalar. The quaternion is taken as given (not normalised).
fn advance<T: Scalar>(x: &[T; N]) -> [T; N - 1] {
    let att: Rot<Body, Inertial, T> = Rot::from_wxyz_raw([x[6], x[7], x[8], x[9]]);
    let motion = Motion { pos: v(x[0], x[1], x[2]), vel: v(x[3], x[4], x[5]), att, omega: v(x[10], x[11], x[12]) };
    let stores = [x[13]];
    let body = RigidBody { tick: Tick(7), motion, stores, mass: <Dart as Forces<T>>::mass(&Dart, &stores) };
    let next = step(&Dart, &Planet, &body, &x[14], Dt::from_hz(50).unwrap()).unwrap();
    let (m, q) = (&next.motion, next.motion.att.wxyz());
    [m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, q[0], q[1], q[2], q[3], m.omega.x, m.omega.y, m.omega.z, next.stores[0]]
}

#[test]
fn the_step_on_duals_is_the_f64_step_and_its_jacobian() {
    let att: Rot<Body, Inertial> = Rot::from_axes(v(0.6, 0.8, 0.0), v(-0.8, 0.6, 0.0), v(0.0, 0.0, 1.0));
    let motion = Motion { pos: v(RADIUS + 3000.0, 100.0, -50.0), vel: v(20.0, 180.0, 60.0), att, omega: v(0.1, -0.2, 0.3) };
    let body = RigidBody { tick: Tick(7), motion, stores: [12.0], mass: <Dart as Forces>::mass(&Dart, &[12.0]) };
    let x0 = pack(&body, 400.0);
    // The dual run's values are the f64 run's bits.
    let seeded: [Dual<N>; N] = core::array::from_fn(|i| Dual::variable(x0[i], i));
    let dual = advance(&seeded);
    let plain = advance(&x0);
    for (d, p) in dual.iter().zip(&plain) {
        assert_eq!(d.v.to_bits(), p.to_bits());
    }
    // Each column against a central difference of the f64 step. The quaternion's columns perturb its components
    // freely, off the unit sphere (`Rot::from_wxyz_raw`).
    let mut worst: f64 = 0.0;
    for j in 0..N {
        // Steps: 5 cm in position (the air's density has a scale height of 8 km, so a step of a millionth of the
        // planet's radius would leave a truncation error of 1e-7), a millionth of the value elsewhere.
        let h = if j < 3 { 0.05 } else { 1e-6 * x0[j].abs().max(1.0) };
        let (mut hi, mut lo) = (x0, x0);
        hi[j] += h;
        lo[j] -= h;
        let (f_hi, f_lo) = (advance(&hi), advance(&lo));
        for i in 0..N - 1 {
            let fd = (f_hi[i] - f_lo[i]) / (hi[j] - lo[j]);
            // Rounding of the difference: the result's size times 2^-52 over the step, with a margin for the sums
            // inside the step that are larger than their result (the height is a difference of two radii, and the
            // moments are divided by a small inertia): the worst entry comes to a quarter of this.
            let noise = 256.0 * f64::EPSILON * plain[i].abs().max(1.0) / h;
            let err = (dual[i].d[j] - fd).abs();
            assert!(
                err <= noise + 1e-7 * fd.abs(),
                "d out[{i}] / d in[{j}]: dual {} against difference {fd} (noise {noise:e})",
                dual[i].d[j]
            );
            worst = worst.max(err / (noise + 1e-7 * fd.abs()));
        }
    }
    println!("Step Jacobian on duals against central differences, {N} columns: worst error {worst:.3} of its tolerance.");
}
