//! The coach's rollout (core/src/c172/coach.rs): with no correction it flies the flight the session flies, and its
//! derivatives by each shape's size are the slopes central differences of its own values find.
use simcore::c172::coach::{self, Shape, NAMES, OUT};
use simcore::controls::Controls;
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::trajectory::Setup;
use simcore::world::Spawn;

fn session() -> Session {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = Spawn::Airborne { height: 120.0, speed: 34.0 };
    setup.scenario = vec!["trim glide".to_string()];
    setup.open(Provenance::Integrated).unwrap()
}

/// Four seconds of a pilot easing the stick back and rolling a little: one wire row a tick.
fn wire(s: &Session, n: usize) -> Vec<Vec<i32>> {
    let held = s.held();
    (0..n)
        .map(|k| {
            let mut w = held.clone();
            w[0] = held[0] - (k as i32 * 150 / n as i32);
            w[1] = if k > n / 3 && k < 2 * n / 3 { 80 } else { 0 };
            w
        })
        .collect()
}

fn fly(n: usize) -> (Session, Vec<Controls>, Vec<simcore::snapshot::Snapshot>) {
    let start = session();
    let mut s = session();
    let rows = wire(&s, n);
    let mut controls = Vec::new();
    let mut snaps = Vec::new();
    for row in &rows {
        s.advance_wire(row, 1).unwrap();
        controls.push(*s.c172_parts().unwrap().3);
        snaps.push(s.snapshot());
    }
    (start, controls, snaps)
}

#[test]
fn with_no_correction_the_rollout_is_the_flight() {
    let (start, controls, snaps) = fly(480);
    let (veh, env, state, _) = start.c172_parts().unwrap();
    let shapes = [Shape { control: 0, centre: 240.0, half: 120.0 }];
    let track = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &[0.0], start.dt()).unwrap();
    for (k, s) in snaps.iter().enumerate() {
        let v = track.values[k];
        let want = [
            s.height_above_runway,
            s.runway_along,
            s.runway_across,
            s.vertical_speed,
            f64::NAN,
            f64::NAN,
            s.roll.radians(),
            s.pitch.radians(),
            s.heading.radians(),
            s.true_airspeed,
            s.altitude_msl,
        ];
        for o in 0..OUT {
            if want[o].is_nan() {
                continue;
            }
            let (a, b) = if NAMES[o] == "heading" { (v[o].rem_euclid(std::f64::consts::TAU), want[o]) } else { (v[o], want[o]) };
            assert!((a - b).abs() <= 1e-9 * (1.0 + b.abs()), "tick {k} {}: {a} against the session's {b}", NAMES[o]);
        }
    }
}

#[test]
fn the_derivatives_are_the_slopes_of_the_values() {
    let (start, controls, _) = fly(480);
    let (veh, env, state, _) = start.c172_parts().unwrap();
    let shapes = [
        Shape { control: 0, centre: 120.0, half: 100.0 },
        Shape { control: 0, centre: 360.0, half: 100.0 },
        Shape { control: 1, centre: 240.0, half: 120.0 },
        Shape { control: 4, centre: 200.0, half: 150.0 },
    ];
    let c = [0.02, -0.01, 0.03, 0.05];
    let at = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &c, start.dt()).unwrap();
    let h = 1e-6;
    // The derivative holds the discrete state (the engine's and systems' update, the flaps) on the values, as the
    // kernel's rollout Jacobian does (tests/gradients.rs); differences of the whole flight see that update too, so the
    // two agree to within what it moves. The worst disagreement is printed.
    let mut worst = (0.0, String::new());
    for i in 0..shapes.len() {
        let (mut up, mut down) = (c, c);
        up[i] += h;
        down[i] -= h;
        let a = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &up, start.dt()).unwrap();
        let b = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &down, start.dt()).unwrap();
        for o in 0..OUT {
            // Each error is measured against the largest the derivative of this quantity by this shape gets over the
            // stretch: an entry still small while the shape's effect builds is compared with its full size.
            let size = at.grads.iter().map(|g| g[o][i].abs()).fold(0.0, f64::max);
            for k in [100, 200, 300, 400, 479] {
                let slope = (a.values[k][o] - b.values[k][o]) / (2.0 * h);
                let exact = at.grads[k][o][i];
                let off = (slope - exact).abs() / size;
                if off > worst.0 {
                    worst = (off, format!("tick {k}, {} by shape {i}: exact {exact:+.5e}, central difference {slope:+.5e}", NAMES[o]));
                }
            }
        }
    }
    println!("COACH | worst disagreement with central differences: {:.2e} of the entry ({})", worst.0, worst.1);
    assert!(worst.0 < 0.1, "{}", worst.1);
}
