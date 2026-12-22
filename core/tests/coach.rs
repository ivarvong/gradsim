//! The coach's rollout (core/src/c172/coach.rs): with no correction it flies the flight the session flies, and its
//! derivatives by each shape's size are the slopes central differences of its own values find.
use simcore::c172::coach::{self, Shape, NAMES, OUT};
use simcore::controls::Controls;
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::trajectory::Setup;
use simcore::world::Spawn;

fn session_in(scenario: &str) -> Session {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = Spawn::Airborne { height: 120.0, speed: 34.0 };
    setup.scenario = vec![scenario.to_string()];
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
    fly_in("trim glide", n)
}

fn fly_in(scenario: &str, n: usize) -> (Session, Vec<Controls>, Vec<simcore::snapshot::Snapshot>) {
    let start = session_in(scenario);
    let mut s = session_in(scenario);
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
    let shapes = [Shape { control: 0, centre: 240.0, half: 120.0, kind: coach::Kind::Hat }];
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
            s.alpha.radians(),
            f64::NAN,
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
    let shapes = [
        Shape { control: 0, centre: 120.0, half: 100.0, kind: coach::Kind::Hat },
        Shape { control: 0, centre: 360.0, half: 100.0, kind: coach::Kind::Hat },
        Shape { control: 1, centre: 240.0, half: 120.0, kind: coach::Kind::Hat },
        Shape { control: 4, centre: 200.0, half: 150.0, kind: coach::Kind::Hat },
    ];
    slopes("open loop", "trim glide", &shapes, &[0.02, -0.01, 0.03, 0.05]);
}

/// The pilot's corrections: a pitch attitude held higher, a bank, an earlier pitch-up (a lead in seconds) and, under
/// power (a glide's throttle is closed, where adding rpm has a corner), more rpm.
#[test]
fn the_derivatives_of_held_targets_are_the_slopes_of_the_values() {
    let shapes = [
        Shape { control: 0, centre: 120.0, half: 100.0, kind: coach::Kind::Hold },
        Shape { control: 0, centre: 360.0, half: 120.0, kind: coach::Kind::Lead },
        Shape { control: 1, centre: 240.0, half: 120.0, kind: coach::Kind::Hold },
        Shape { control: 4, centre: 200.0, half: 150.0, kind: coach::Kind::Hold },
    ];
    // 1° more nose-up, 0.3 s earlier, 2° of bank, 50 rpm more (in rad/s).
    slopes("held", "trim level", &shapes, &[0.0175, 0.3, 0.035, 5.0]);
    // With no correction the held flight is the recorded one: the law adds nothing.
    let (start, controls, snaps) = fly(480);
    let (veh, env, state, _) = start.c172_parts().unwrap();
    let track = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &[0.0; 4], start.dt()).unwrap();
    for (k, s) in snaps.iter().enumerate() {
        assert!(
            (track.values[k][7] - s.pitch.radians()).abs() < 1e-9,
            "tick {k}: pitch {} against {}",
            track.values[k][7],
            s.pitch.radians()
        );
    }
}

fn slopes(what: &str, scenario: &str, shapes: &[Shape], c: &[f64]) {
    let (start, controls, _) = fly_in(scenario, 480);
    let (veh, env, state, _) = start.c172_parts().unwrap();
    let c = c.to_vec();
    let at = coach::rollout(veh, env, start.anchor(), state, &controls, shapes, &c, start.dt()).unwrap();
    // Position differences of order 1e-8 m lose precision when subtracted
    // across hundreds of steps in Earth-centred coordinates.
    let h = 1e-4;
    // The derivative holds the discrete state (the engine's and systems' update, the flaps) on the values, as the
    // kernel's rollout Jacobian does (tests/gradients.rs); differences of the whole flight see that update too, so the
    // two agree to within what it moves. The worst disagreement is printed.
    let mut worst = (0.0, String::new());
    for i in 0..shapes.len() {
        let (mut up, mut down) = (c.clone(), c.clone());
        up[i] += h;
        down[i] -= h;
        let a = coach::rollout(veh, env, start.anchor(), state, &controls, shapes, &up, start.dt()).unwrap();
        let b = coach::rollout(veh, env, start.anchor(), state, &controls, shapes, &down, start.dt()).unwrap();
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
    println!("COACH {what} | worst disagreement with central differences: {:.2e} of the entry ({})", worst.0, worst.1);
    // Open loop the discrete state left out moves a derivative by a few per cent; a hold feeds the flight back into the
    // controls, so what it leaves out is fed back too (the engine's held update under a held rpm: about 15%). The
    // search only steers by these; every verdict is a real replay.
    assert!(worst.0 < 0.2, "{}", worst.1);
}

/// The values-only flight is the same flight: what the line search tries is what the derivatives were taken of.
#[test]
fn the_values_alone_are_the_same_flight() {
    let (start, controls, _) = fly_in("trim level", 480);
    let (veh, env, state, _) = start.c172_parts().unwrap();
    let shapes = [
        Shape { control: 0, centre: 240.0, half: 240.0, kind: coach::Kind::Hold },
        Shape { control: 0, centre: 300.0, half: 120.0, kind: coach::Kind::Lead },
        Shape { control: 4, centre: 200.0, half: 150.0, kind: coach::Kind::Hold },
        Shape { control: 2, centre: 200.0, half: 150.0, kind: coach::Kind::Hat },
    ];
    let c = [0.03, 0.4, 8.0, 0.05];
    let a = coach::rollout(veh, env, start.anchor(), state, &controls, &shapes, &c, start.dt()).unwrap();
    let b = coach::values(veh, env, start.anchor(), state, &controls, &shapes, &c, start.dt()).unwrap();
    assert_eq!(a.values, b.values);
    assert_eq!(a.applied, b.applied);
}
