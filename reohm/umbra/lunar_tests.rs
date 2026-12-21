mod gravity;
mod mission;
mod physics;
use gravity::*;
use mission::*;
use physics::*;
#[test]
fn lunar_finals() {
    assert!(LUNAR);
    for level in 0..3 {
        let mut m = Mission::new(level, false, false, true);
        assert!((m.orbit.altitude() - 111120.).abs() < 20.);
        assert!(m.orbit.earth_direction().0 > 0.9);
        let mut soft = 0;
        for _ in 0..5000 {
            m.step([0.; 4], V::default(), [0, 0]);
            if m.leg == Leg::SoftCapture {
                soft += 1;
                assert!(m.stack.is_none());
            }
            if m.result != Outcome::Flying {
                break;
            }
        }
        assert!((60..=600).contains(&soft));
        assert!(m.stack.is_some());
        assert!(m.orbit.relative().tip().len() < 0.025);
        assert_eq!(m.result, Outcome::Latched);
    }
}
#[test]
fn contact_rejects_roll_and_yaw() {
    let mut p = Orbit::new(0, false).relative();
    p.x = -1.9;
    for axis in [V(1., 0., 0.), V(0., 1., 0.)] {
        p.orientation = rigid::Q::exp(axis * 0.1);
        assert_eq!(p.outcome(), Outcome::Attitude);
    }
}
#[test]
fn paired_jets_and_empty_tanks() {
    let zero = V::default();
    for eagle in [false, true] {
        let craft = rigid::Rigid::new(eagle, 0.);
        for axis in [V(1., 0., 0.), V(0., 1., 0.), V(0., 0., 1.)] {
            let mut fuel = 1.;
            let (f, t) = craft.fire(zero, axis, DT, &mut fuel);
            assert!(f.len() == 0. && t.dot(axis) > 0. && fuel < 1.);
            let (f, t) = craft.fire(axis, zero, DT, &mut fuel);
            assert!(t.len() == 0. && f.dot(axis) > 0.);
            fuel = 0.;
            let (f, t) = craft.fire(axis, axis, DT, &mut fuel);
            assert_eq!(f.len() + t.len(), 0.);
        }
    }
}
