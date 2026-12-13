//! The world's wind gradients over the airframe (`Env::span_gradient`, from `atmos` when a scenario has `wx` lines)
//! reach the strips: a spanwise gradient of vertical wind dw/dy rolls the aircraft as a roll rate p = -dw/dy does
//! (the wing sees the same antisymmetric upwash y p = -y dw/dy; `aero::Flow::at`), and with no field nothing moves.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::c172::Command;
use simcore::controls::Inputs;
use simcore::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use simcore::frames::{v, Body, Inertial, Rot, V};
use simcore::num::Scalar;
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::time::Time;
use simcore::trajectory::Setup;
use simcore::world::Spawn;

/// A world that is `E` with a given wind gradient over every airframe.
struct Gradient<'a, E>(&'a E, Option<[f64; 3]>);

impl<T: Scalar, E: Env<T>> Env<T> for Gradient<'_, E> {
    fn gravity(&self, t: Time, pos: V<Inertial, T>) -> V<Inertial, T> {
        self.0.gravity(t, pos)
    }
    fn atmosphere(&self, t: Time, pos: V<Inertial, T>) -> Atmosphere<T> {
        self.0.atmosphere(t, pos)
    }
    fn surface(&self, t: Time, pos: V<Inertial, T>) -> SurfaceProbe<T> {
        self.0.surface(t, pos)
    }
    fn locate(&self, t: Time, pos: V<Inertial, T>) -> Local<T> {
        self.0.locate(t, pos)
    }
    fn place(&self, t: Time, at: Geodetic, altitude: T) -> V<Inertial, T> {
        self.0.place(t, at, altitude)
    }
    fn wind(&self, t: Time, pos: V<Inertial, T>) -> V<Inertial, T> {
        self.0.wind(t, pos)
    }
    fn span_gradient(&self, _: Time, _: V<Inertial>, _: Rot<Body, Inertial>, _: f64, _: f64) -> Option<[f64; 3]> {
        self.1
    }
}

#[test]
fn a_spanwise_gradient_of_vertical_wind_rolls_the_aircraft_as_a_roll_rate_does() {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = Spawn::Airborne { height: 1000.0, speed: 50.0 };
    let s: Session = setup.open(Provenance::Integrated).unwrap();
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let t = Time::at(state.body.tick, s.dt(), 0.0);
    let cmd = Command { inputs: Inputs::from(controls), discrete: state.discrete };
    let m = state.body.motion;
    let moment = |gradient: Option<[f64; 3]>, p: f64| {
        let mut m = m;
        m.omega = m.omega + v(p, 0.0, 0.0);
        veh.evaluate(t, &m, &state.body.stores, &cmd, &Gradient(env, gradient)).wrench.moment
    };
    let still = moment(None, 0.0);
    let zero = moment(Some([0.0; 3]), 0.0);
    assert_eq!(still, zero, "a zero gradient changes nothing");
    let g = 0.05; // 1/s: 0.27 m/s of vertical wind at each wing tip
    let gust = moment(Some([g, 0.0, 0.0]), 0.0).x - still.x;
    let rate = moment(None, -g).x - still.x;
    println!("SPAN | dw/dy {g} 1/s: rolling moment {gust:+.1} N m; a roll rate of {:+.2} rad/s: {rate:+.1} N m", -g);
    // The roll rate also moves the fin and tail sideways (-p z): the wing's share must agree to a few per cent.
    assert!(gust.abs() > 100.0, "the gradient rolls the aircraft: {gust} N m");
    assert!(((gust - rate) / rate).abs() < 0.1, "{gust} against {rate}");
}
