mod gravity;
mod mission;
mod physics;
use gravity::*;
use mission::*;
use physics::*;
const ZERO: V = V(0., 0., 0.);

fn press(m: &mut Mission, keys: [i32; 2]) {
    m.step([0.; 4], ZERO, keys)
}
fn until(m: &mut Mission, leg: Leg) {
    for _ in 0..6000 {
        if m.leg == leg {
            return;
        }
        if m.result != Outcome::Flying {
            break;
        }
        press(m, [0, 0]);
    }
    panic!(
        "wanted {leg:?}, got {:?} {:?} at {:?}, {} kg",
        m.leg,
        m.result,
        m.orbit.relative(),
        m.orbit.fuel
    );
}

#[test]
fn all_starts_and_docked_momentum() {
    for level in 0..3 {
        for practice in [false, true] {
            let mut m = Mission::new(level, false, practice, true);
            if !practice {
                assert!((m.orbit.altitude() - 399400.).abs() < 0.001);
                until(&mut m, Leg::Raise);
                until(&mut m, Leg::Coast);
                let fuel = m.orbit.fuel;
                until(&mut m, Leg::Match);
                assert_eq!(fuel, m.orbit.fuel);
                assert!((m.orbit.relative().gap() - 250.).abs() < 2.);
            }
            until(&mut m, Leg::Captured);
            assert_eq!(m.result, Outcome::Latched);
            assert!(m.orbit.relative().gap().abs() < 1e-6);
            let [_, _, _, a, b] = m.orbit.system.0;
            let c = m.stack.unwrap().0[3];
            assert!((c.v * c.mu - a.v * a.mu - b.v * b.mu).len() < 1e-15);
            press(&mut m, [0, 0]);
            assert!((m.stack.unwrap().0[3].p - c.p).len() > 120.);
        }
    }
}

#[test]
fn retreat_requires_fresh_clearances() {
    let mut m = Mission::new(2, true, false, false);
    for pass in 0..2 {
        for gate in [Leg::OuterHold, Leg::InnerHold] {
            until(&mut m, gate);
            assert_eq!(m.release, [false, false]);
            press(&mut m, [1, 0]);
            for _ in 0..180 {
                press(&mut m, [0, 0]);
            }
            assert_eq!(m.leg, gate);
            assert_eq!(m.release, [true, false]);
            press(&mut m, [0, 1]);
            assert_ne!(m.leg, gate);
        }
        if pass == 0 {
            press(&mut m, [0, 64]);
            assert_eq!(m.leg, Leg::Retreat);
        }
    }
    press(&mut m, [4, 0]);
    until(&mut m, Leg::Captured);
}

#[test]
fn contact_uses_both_transverse_axes() {
    let p = Relative {
        orientation: rigid::Q::ID,
        rates: ZERO,
        x: -2.,
        y: 0.,
        z: 0.,
        angle: 0.,
        spin: 0.,
        u: 0.1,
        v: 0.,
        w: 0.,
    };
    assert_eq!(p.outcome(), Outcome::Latched);
    assert_eq!(
        Relative {
            z: 0.15,
            y: 0.15,
            ..p
        }
        .outcome(),
        Outcome::Miss
    );
    assert_eq!(
        Relative {
            v: 0.07,
            w: 0.05,
            ..p
        }
        .outcome(),
        Outcome::Speed
    );
    assert_eq!(Relative { spin: 0.02, ..p }.outcome(), Outcome::Attitude);
    assert!(Relative { z: 7., ..p }.laser().is_none());
    assert!(Relative { x: -43., ..p }.laser().is_none());
    assert!(Relative { x: -32., ..p }.laser().is_some());
}

#[test]
fn empty_tanks_cannot_accelerate() {
    let mut q = Orbit::new(0, true);
    q.fuel = 0.;
    q.reserve = 0.;
    let mut clone = q;
    clone.advance(DT, Burn::default(), ZERO);
    q.advance(DT, Burn::manual([1.; 4], 0.), V(1., 1., 1.));
    for (a, b) in q.system.0.iter().zip(clone.system.0) {
        assert_eq!((a.v - b.v).len(), 0.);
    }
}

#[test]
fn circular_binary_one_period() {
    // Equal masses, opposite velocities about their barycentre.
    let a = Body {
        p: V(1., 0., 0.),
        v: V(0., 0., 1.),
        mu: 4.,
    };
    let b = Body {
        p: a.p * (-1.),
        v: a.v * (-1.),
        mu: a.mu,
    };
    let mut s = System([a, b]);
    for _ in 0..1400 {
        s.step(std::f64::consts::TAU / 1400., [ZERO; 2]);
    }
    let [x, y] = s.0;
    assert!((x.p - a.p).len() < 1e-9);
    assert!((x.v - a.v).len() < 1e-9);
    assert!((x.p + y.p).len() < 1e-13);
    assert!((x.p.cross(x.v) - a.p.cross(a.v)).len() < 1e-11);
}

#[test]
fn unequal_masses_conserve_momentum() {
    let mut s = System([
        Body {
            mu: 1.,
            p: ZERO,
            v: ZERO,
        },
        Body {
            mu: 2.,
            p: V(3., 1., 0.),
            v: ZERO,
        },
        Body {
            mu: 3.,
            p: V(-1., 0., 5.),
            v: ZERO,
        },
    ]);
    for _ in 0..100 {
        s.step(0.01, [ZERO; 3]);
    }
    assert!(s.0.iter().all(|b| b.v.len() > 0.01));
    assert!(s.0.iter().fold(ZERO, |p, b| p + b.v * b.mu).len() < 1e-13);
}
