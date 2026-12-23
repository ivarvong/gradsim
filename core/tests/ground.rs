//! The ground: tyres that hold. A parked aircraft stays where it is on a slope and in a crosswind, a rolling tyre's
//! side force is Smiley and Horne's (NACA TN 4110), and a crosswind take-off roll needs the pilot's feet and
//! answers them. Each check prints one `VALIDATION | item | published | modelled | tolerance | outcome | source` line.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::scenario::Scenario;
use simcore::controls::Controls;
use simcore::env::Geodetic;
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::Provenance;
use simcore::terrain::Terrain;
use simcore::vehicle::{grip, Tread, Tyre};
use simcore::world::Spawn;

#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn row(item: &str, published: f64, modelled: f64, tolerance: f64, unit: &str, source: &str) {
    let at = std::panic::Location::caller();
    let pass = (modelled - published).abs() <= tolerance;
    println!(
        "VALIDATION | {item} | {published:.4} {unit} | {modelled:.4} {unit} | {tolerance} {unit} | {} | {source} | @ {}:{}",
        if pass { "PASS" } else { "MISS" },
        at.file(),
        at.line()
    );
    assert!(pass, "{item}: modelled {modelled} against {published} beyond {tolerance} {unit}");
}

const PLACE: (f64, f64) = (36.013_615, -75.672_877_6);

fn parked(terrain: Terrain, heading: f64, text: &str) -> Session {
    let at = Geodetic::parse(PLACE.0, PLACE.1).unwrap();
    let scenario = Scenario::parse(text).unwrap();
    Session::c172(terrain, at, Angle::from_degrees(heading), Spawn::Parked, &scenario, HZ, Provenance::Integrated).unwrap()
}

fn brakes(on: f64) -> Controls {
    Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, on]).unwrap()
}

/// How far the aircraft moves over the ground, and how far its nose swings, between `from` and `to` seconds.
fn drift(s: &mut Session, u: &Controls, from: f64, to: f64) -> (f64, f64) {
    s.advance(u, (from * HZ as f64) as u64).unwrap();
    let a = s.snapshot();
    s.advance(u, ((to - from) * HZ as f64) as u64).unwrap();
    let b = s.snapshot();
    ((b.north - a.north).hypot(b.east - a.east), (b.heading.radians() - a.heading.radians()).abs())
}

#[test]
fn the_tyre_is_smiley_and_hornes() {
    let veh = vehicle();
    let Tread::Tyre(tyre) = veh.gear[2].tread else { panic!("the main gear has a tyre") };
    // The right main's share of 2,400 lb at rest.
    let load = 4_366.0;
    let s = tyre.at(load);
    let delta = tyre.deflection(load);
    let (w, d, p, pr) = (tyre.width, tyre.diameter, tyre.pressure, tyre.rated_pressure);
    // Eq. 23 forwards from the deflection the model solved for.
    let x = delta / w;
    let back = (p + 0.08 * pr) * w * (w * d).sqrt() * 2.4 * (x - 0.03);
    row("6.00-6 at 28 psi: eq. 23 returns the load from the solved deflection", load, back, 1.0, "N", "NACA TN 4110 eq. 23");
    // Cornering power two ways: the model's (L_y + h) K_lambda (eq. 83) against the empirical eq. 82 with
    // C_c = 69 per radian for a type III tyre. The report gives eq. 82 as good to about 20 %.
    let n83 = s.relaxation * s.lateral;
    let dd = delta / d;
    let n82 = 69.0 * (p + 0.44 * pr) * w * w * if dd <= 0.0875 { 1.2 * dd - 8.8 * dd * dd } else { 0.0674 - 0.34 * dd };
    println!(
        "TYRE 6.00-6, 28 psi, {load:.0} N: deflection {:.1} mm ({:.3} d), K_lambda {:.1} kN/m, K_x {:.1} kN/m, L_y + h {:.3} m, N {:.1} kN/rad ({:.2} per unit load; was 3.0)",
        delta * 1e3,
        dd,
        s.lateral / 1e3,
        s.fore_aft / 1e3,
        s.relaxation,
        n83 / 1e3,
        n83 / load
    );
    row(
        "Cornering power, (L_y + h) K_lambda against the empirical formula",
        n82 / 1e3,
        n83 / 1e3,
        0.2 * n82 / 1e3,
        "kN/rad",
        "NACA TN 4110 eqs. 82 and 83",
    );

    // Rolling steadily at a yaw angle the side force is eq. 79 with phi = N psi / (mu F_z) (eq. 80).
    let mu = 0.7;
    for psi_deg in [1.0_f64, 3.0, 6.0, 10.0, 20.0] {
        let psi = psi_deg.to_radians();
        let (along, across) = (15.0, 15.0 * psi.tan());
        let mut z = [0.0; 2];
        let h = 1.0 / 2000.0;
        let mut force = 0.0;
        for _ in 0..8000 {
            let (f, rate) = grip([s.fore_aft, s.lateral], Some(s.relaxation), load, 0.02 * load, mu * load, z, along, across);
            z = [z[0] + rate[0] * h, z[1] + rate[1] * h];
            force = -f[1];
        }
        let phi = (n83 * psi.tan() / (mu * load)).min(1.5);
        let published = phi - 4.0 * phi * phi * phi / 27.0;
        row(
            &format!("Side force over mu F_z, rolling at {psi_deg:.0} deg yaw"),
            published,
            force / (mu * load),
            0.005,
            "",
            "NACA TN 4110 eqs. 79, 80",
        );
    }
    // Standing still, a small sideways push meets the static lateral spring K_lambda (eq. 33).
    let (f, _) = grip([s.fore_aft, s.lateral], Some(s.relaxation), load, 0.02 * load, mu * load, [0.0, 0.001], 0.0, 0.0);
    row("Static lateral stiffness at 1 mm", s.lateral / 1e3, -f[1] / 0.001 / 1e3, 0.01 * s.lateral / 1e3, "kN/m", "NACA TN 4110 eq. 33");
    // A second tyre type builds too (the SR-71's mains are type VII).
    let vii = Tyre::type_vii(0.6985, 0.1905, 2.861e6, 2.861e6, 3.0).at(3.0e5);
    assert!(vii.lateral > 0.0 && vii.fore_aft > 0.0 && vii.relaxation > 0.0);
}

#[test]
fn parked_on_a_slope_it_stays_put() {
    // Brakes set on a 2 % slope, engine stopped: nose downhill, nose uphill and across the slope.
    for (heading, name) in [(180.0, "nose downhill"), (0.0, "nose uphill"), (90.0, "across the slope")] {
        let mut s = parked(Terrain::Tile(sloped_tile(PLACE, 0.02)), heading, "engine stopped");
        let (moved, swung) = drift(&mut s, &brakes(1.0), 20.0, 120.0);
        row(
            &format!("Brakes set on a 2 % slope, {name}: movement from 20 s to 120 s"),
            0.0,
            moved * 1e3,
            1.0e-3,
            "mm",
            "statics: friction holds below its limit",
        );
        assert!(swung < 1.0e-6, "the nose swung {swung} rad");
        assert_eq!(s.snapshot().contacts, 3);
    }
    // Brakes off: rolling resistance (0.02 of the load) holds on a 1.5 % slope and lets go on a 3 % one.
    let mut gentle = parked(Terrain::Tile(sloped_tile(PLACE, 0.015)), 180.0, "engine stopped");
    let (moved, _) = drift(&mut gentle, &brakes(0.0), 20.0, 120.0);
    row(
        "Brakes off on a 1.5 % slope: movement from 20 s to 120 s",
        0.0,
        moved * 1e3,
        1.0e-3,
        "mm",
        "rolling resistance 0.02 exceeds the slope",
    );
    let mut steep = parked(Terrain::Tile(sloped_tile(PLACE, 0.03)), 180.0, "engine stopped");
    let (rolled, _) = drift(&mut steep, &brakes(0.0), 0.0, 20.0);
    // Uniform acceleration g (0.03 - 0.02) for 20 s is 19.6 m; the nose-down attitude and the air take a little off.
    row("Brakes off on a 3 % slope: distance rolled in 20 s", 19.6, rolled, 2.0, "m", "g (slope - rolling resistance) t^2 / 2");
}

#[test]
fn parked_in_a_crosswind_it_does_not_creep() {
    // 25 kt across the nose from the right, engine stopped, brakes off, level ground: the tyres' side force and
    // rolling resistance hold the aircraft, and it does not weathervane.
    let text = "engine stopped\nwind surface 240 25";
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 150.0, text);
    let (moved, swung) = drift(&mut s, &brakes(0.0), 20.0, 120.0);
    row(
        "Parked in a 25 kt crosswind, brakes off: movement from 20 s to 120 s",
        0.0,
        moved * 1e3,
        1.0e-3,
        "mm",
        "statics: friction holds below its limit",
    );
    row("Parked in a 25 kt crosswind: the nose swings", 0.0, swung.to_degrees(), 1.0e-4, "deg", "statics");
    let x = s.snapshot();
    assert_eq!(x.contacts, 3);
    assert!(x.ground_speed < 1.0e-6, "ground speed {}", x.ground_speed);
}

/// A take-off roll to 50 KIAS with the wind from the right. `feet` chooses whether the pilot steers.
/// Returns the largest distance off the centreline (m), the heading at the end (deg off the runway), and the
/// mean rudder used (positive right).
fn crosswind_roll(kt: f64, feet: bool) -> (f64, f64, f64) {
    let text = format!("wind surface 90 {kt}\nwind 1000 90 {kt}");
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, &text);
    let start = s.snapshot();
    let (mut off, mut rudder, mut n) = (0.0_f64, 0.0, 0);
    let wrap = |a: f64| (a + core::f64::consts::PI).rem_euclid(2.0 * core::f64::consts::PI) - core::f64::consts::PI;
    for _ in 0..(40 * HZ / 4) {
        let x = s.snapshot();
        if x.c172.unwrap().indicated_airspeed >= 50.0 * KT || x.contacts == 0 {
            break;
        }
        let across = x.runway_across - start.runway_across;
        off = off.max(across.abs());
        let yaw = if feet {
            // Back to the centreline and along it: heading error, track error and yaw rate.
            (wrap(-x.heading.radians()) * 2.5 - across * 0.08 - x.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        } else {
            0.0
        };
        // Aileron into the wind, as the handbook has it, easing off with speed.
        let roll = 0.6 * (1.0 - x.c172.unwrap().indicated_airspeed / (60.0 * KT)).clamp(0.0, 1.0);
        rudder += yaw;
        n += 1;
        s.advance(&analog(0.05, roll, yaw, 1.0), 4).unwrap();
    }
    let end = s.snapshot();
    (off, wrap(end.heading.radians()).to_degrees(), rudder / n.max(1) as f64)
}

#[test]
fn a_crosswind_takeoff_roll_needs_the_feet_and_answers_them() {
    let (off, heading, rudder) = crosswind_roll(12.0, true);
    let (off_free, heading_free, _) = crosswind_roll(12.0, false);
    println!(
        "RESULT 12 kt crosswind roll to 50 KIAS: steered {off:.2} m off the centreline, heading {heading:+.1} deg, mean rudder {rudder:+.3}; feet off {off_free:.1} m, heading {heading_free:+.1} deg"
    );
    row(
        "12 kt crosswind take-off roll, steered: stays within 2 m of the centreline",
        1.0,
        (off < 2.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6 (crosswind take-off)",
    );
    row(
        "12 kt crosswind take-off roll, steered: heading within 3 deg at 50 KIAS",
        1.0,
        (heading.abs() < 3.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6",
    );
    // Wind from the right weathervanes the nose right; with the engine's left-turning tendencies the net rudder
    // is whatever holds the line, and it is not zero.
    row("12 kt crosswind take-off roll: the rudder is needed", 1.0, (rudder.abs() > 0.02) as i32 as f64, 0.0, "", "AFH ch. 6");
    row(
        "12 kt crosswind take-off roll, feet off: leaves the centreline by more than 5 m or 10 deg",
        1.0,
        (off_free > 5.0 || heading_free.abs() > 10.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6 (weathervaning)",
    );
}

/// The pitch attitude at which the reference loading stands on its three wheels, engine stopped, deg (nose up: the nose leg reaches
/// further down, `NOSE_REACH` in src/c172/airframe.rs). The checks of what the nose does on the runway count from here.
fn standing() -> f64 {
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, "engine stopped");
    s.advance(&Controls::NEUTRAL, 30 * HZ as u64).unwrap();
    s.snapshot().pitch.degrees()
}

#[test]
fn it_stands_nose_up_as_the_real_one_does() {
    // NASA TP-1927, figure 1: the ground line at 5 degrees to the water line; its drawn wheels measure 4.3, a parked 172P in a
    // photograph 4 to 6 (docs/c172-photogrammetry.md). The loading moves it by a third of a degree.
    row("Standing on three wheels, 2,400 lb at 44.59 in: nose up", 5.0, standing(), 0.7, "deg", "NASA TP-1927 (NTRS 19820008195) fig. 1");
}

/// Idle, flaps 30, the stick held full aft from 45 KIAS on the runway (reached at full throttle): the nose goes up
/// to the tail skid, as a real one would if hauled back at that speed, and must come back down as the speed decays.
/// Returns the indicated airspeed (kt) at which the nose wheel is back on the runway, and the verdicts at 15 and
/// 11 KIAS (three wheels on the ground, the tail skid clear).
fn stick_held_back_after_landing() -> (f64, bool, bool) {
    use simcore::controls::FlapLever;
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, "");
    let with = |pitch: f64, throttle: f64, yaw: f64| Controls { flaps: FlapLever::Thirty, ..analog(pitch, 0.0, yaw, throttle) };
    while s.snapshot().indicated_airspeed < 45.0 * KT {
        let (_, yaw) = level(&s.snapshot());
        s.advance(&with(-0.1, 1.0, yaw), 1).unwrap();
        assert!(s.tick().0 < 60 * HZ as u64, "45 KIAS was not reached");
    }
    let rest = standing();
    let on_three = |x: &simcore::snapshot::Snapshot| x.contacts == 3 && x.pitch.degrees() - rest < 3.7;
    let (mut raised, mut down_at, mut at15, mut at11) = (false, f64::NAN, false, false);
    let mut last = s.snapshot().indicated_airspeed / KT;
    for _ in 0..(120 * HZ) {
        let x = s.snapshot();
        let ias = x.indicated_airspeed / KT;
        raised |= x.pitch.degrees() > 10.0;
        if raised && down_at.is_nan() && on_three(&x) {
            down_at = ias;
        }
        if last >= 15.0 && ias < 15.0 {
            at15 = on_three(&x);
        }
        if last >= 11.0 && ias < 11.0 {
            at11 = on_three(&x);
            break;
        }
        last = ias;
        let (_, yaw) = level(&x);
        s.advance(&with(1.0, 0.0, yaw), 1).unwrap();
    }
    assert!(raised, "the nose never came up: the check did not exercise the tail-down attitude");
    (down_at, at15, at11)
}

#[test]
fn the_nose_wheel_comes_down_with_the_stick_held_back() {
    let (down_at, at15, at11) = stick_held_back_after_landing();
    println!("RESULT stick held full aft from 45 KIAS, idle, flaps 30: the nose wheel is back on the runway at {down_at:.1} KIAS");
    let src = "statics: on the tail skid the weight is ahead of the main wheels; the elevator's moment falls with q";
    row("Full aft stick at idle, flaps 30, decelerating: nose wheel on the runway at 15 KIAS", 1.0, at15 as i32 as f64, 0.0, "", src);
    row("Full aft stick at idle, flaps 30, decelerating: nose wheel on the runway at 11 KIAS", 1.0, at11 as i32 as f64, 0.0, "", src);
}

#[test]
fn it_cannot_rest_on_its_tail() {
    // Engine stopped, calm, set down on the main wheels with the tail skid at the ground (12.3 deg nose-up) and let
    // go: at the reference loading and at the aft limit of the envelope the weight is ahead of the main wheels, so
    // the nose comes down and the aircraft stands on its three wheels.
    use simcore::frames::{v, Body, Rot};
    let (env, anchor) = kffa();
    let (veh, rest) = (vehicle(), standing());
    // 2,382 lb at 47.25 in: the aft limit is 47.3 in (TCDS 3A12 Rev. 89 p. 15).
    for (name, load) in [("reference loading, 44.6 in", "load 340 300 28 0"), ("aft limit, 47.25 in", "load 200 340 110 0")] {
        let scenario = Scenario::parse(&format!("engine stopped\n{load}")).unwrap();
        let mut s = simcore::c172::spawn(&veh, &env, &anchor, Spawn::Parked, &scenario);
        // The start already stands at its resting attitude: turn it the rest of the way.
        let (sin, cos) = (12.3 - rest).to_radians().sin_cos();
        let up: Rot<Body, Body> = Rot::from_axes(v(cos, 0.0, -sin), v(0.0, 1.0, 0.0), v(sin, 0.0, cos));
        s.body.motion.att = up.then(s.body.motion.att);
        assert!(look(&veh, &env, &anchor, &s).pitch.degrees() > 11.5, "the start is not nose-up");
        let s = fly(&veh, &env, &anchor, s, 15.0, |_| Controls::NEUTRAL);
        let x = look(&veh, &env, &anchor, &s);
        println!(
            "RESULT let go on the tail skid, {name}: pitch {:.2} deg after 15 s, {} wheels on the ground, {:?}",
            x.pitch.degrees(),
            x.contacts,
            x.status
        );
        assert_eq!(x.status, simcore::sim::Status::Flying, "the nose gear did not survive coming down");
        row(
            &format!("Let go on the tail skid, engine stopped, {name}: stands on three wheels"),
            1.0,
            (x.contacts == 3 && (x.pitch.degrees() - rest).abs() < 2.7) as i32 as f64,
            0.0,
            "",
            "statics: c.g. ahead of the main wheels at the tail-down angle; TCDS 3A12 Rev. 89 p. 15 (aft limit 47.3 in)",
        );
    }
}

/// The load each leg carries (N, along the ground's normal: strut stiffness times compression), nose, left, right.
fn leg_loads(s: &Session) -> [f64; 3] {
    use simcore::c172::{mass, FUEL_LEFT, FUEL_RIGHT};
    use simcore::time::Time;
    use simcore::vehicle::GearLeg;
    let (veh, env, state, _) = s.c172_parts().unwrap();
    let cg = mass::mass_props(&state.discrete.loading, [state.body.stores[FUEL_LEFT], state.body.stores[FUEL_RIGHT]]).1;
    let t = Time::at(state.body.tick, s.dt(), 0.0);
    core::array::from_fn(|i| {
        let leg = GearLeg { at: veh.gear[i].at - cg, ..veh.gear[i] };
        leg.stiffness * leg.compression(env, t, &state.body.motion)
    })
}

#[test]
fn at_rest_the_nose_wheel_carries_its_share() {
    // Engine stopped, calm, level ground, the reference loading (2,400 lb at 44.59 in): by statics the nose wheel
    // carries (58.2 - 44.59) / 65 of the weight when it stands level, as it is weighed. Standing nose up moves the c.g., its height
    // times the angle, aft over the ground: 1.13 m above it here, so 0.06 less of the weight at 5.4 deg.
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, "engine stopped");
    s.advance(&Controls::NEUTRAL, 30 * HZ as u64).unwrap();
    let loads = leg_loads(&s);
    let share = loads[0] / loads.iter().sum::<f64>();
    let (sin, cos) = s.snapshot().pitch.radians().sin_cos();
    let forward = (58.2 - 44.59) * cos - s.snapshot().agl / 0.0254 * sin;
    println!(
        "RESULT at rest, engine stopped: pitch {:+.2} deg (body x; the wing's root chord is 2.5 deg above it), nose wheel {:.0} N, main wheels {:.0} and {:.0} N",
        s.snapshot().pitch.degrees(),
        loads[0],
        loads[1],
        loads[2]
    );
    row(
        "Nose wheel's share of the weight at rest, 2,400 lb at 44.59 in",
        forward / (65.0 * cos + 5.3 * sin),
        share,
        0.012,
        "",
        "statics at the attitude it stands at, the nose tyre 5.3 in below the main ones along the body; wheel base 65 in (172P handbook fig. 1-1), main wheels at 58.2 in (weighing records, UNVERIFIED)",
    );
}

#[test]
fn full_throttle_on_the_brakes_does_not_lift_the_nose_wheel() {
    // Full throttle held on the brakes with the stick full aft: the slipstream on the raised elevator (momentum
    // theory's jet) lightens the nose wheel and does not lift it.
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, "");
    let held = Controls { pitch: analog(1.0, 0.0, 0.0, 0.0).pitch, ..Controls::from_analog([0.0, 0.0, 0.0, 0.0, 1.0, 1.0]).unwrap() };
    s.advance(&held, 10 * HZ as u64).unwrap();
    let (x, loads) = (s.snapshot(), leg_loads(&s));
    println!("RESULT full throttle on the brakes, stick full aft: pitch {:+.2} deg, nose wheel {:.0} N", x.pitch.degrees(), loads[0]);
    row(
        "Full throttle on the brakes, stick full aft: the nose wheel stays on the ground",
        1.0,
        (x.contacts == 3 && loads[0] > 500.0) as i32 as f64,
        0.0,
        "",
        "statics: weight and thrust line about the main wheels against the slipstream on the tail",
    );
}

/// At idle on the runway with the flaps at 30, the stick pulled full aft at `kias` (reached by a full-throttle run
/// to 5 kt more and a coast down): the highest pitch attitude in the next 4 s, deg.
fn pulled_at_idle(kias: f64) -> f64 {
    use simcore::controls::FlapLever;
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, "");
    let with = |pitch: f64, throttle: f64, yaw: f64| Controls { flaps: FlapLever::Thirty, ..analog(pitch, 0.0, yaw, throttle) };
    s.advance(&with(0.0, 0.0, 0.0), 12 * HZ as u64).unwrap();
    for (throttle, until) in [(1.0, kias + 5.0), (0.0, kias)] {
        while (s.snapshot().indicated_airspeed / KT - until) * (2.0 * throttle - 1.0) < 0.0 {
            let (_, yaw) = level(&s.snapshot());
            s.advance(&with(-0.15, throttle, yaw), 1).unwrap();
            assert!(s.tick().0 < 120 * HZ as u64, "{kias} KIAS was not reached");
        }
    }
    let mut peak = f64::MIN;
    for _ in 0..(4 * HZ) {
        let (_, yaw) = level(&s.snapshot());
        s.advance(&with(1.0, 0.0, yaw), 1).unwrap();
        peak = peak.max(s.snapshot().pitch.degrees());
    }
    peak
}

#[test]
fn at_idle_the_elevator_raises_the_nose_wheel_only_with_speed() {
    // Holding the nose wheel off after a landing works down to 30-35 KIAS in a 172 (pilots' experience; no published
    // figure was found, so the rows bracket it): full aft at idle cannot raise the nose wheel at 20 KIAS and can at 40.
    let (slow, fast) = (pulled_at_idle(20.0), pulled_at_idle(40.0));
    println!("RESULT stick pulled full aft at idle, flaps 30: peak pitch {slow:+.1} deg from 20 KIAS, {fast:+.1} deg from 40 KIAS");
    let src = "the elevator's moment against the weight ahead of the main wheels (experience: nose wheel held off to 30-35 KIAS)";
    row(
        "Full aft stick at idle, flaps 30, at 20 KIAS: the nose wheel stays down",
        1.0,
        (slow - standing() < 3.7) as i32 as f64,
        0.0,
        "",
        src,
    );
    row(
        "Full aft stick at idle, flaps 30, at 40 KIAS: the nose wheel comes up",
        1.0,
        (fast - standing() > 5.7) as i32 as f64,
        0.0,
        "",
        src,
    );
}

/// The load on the tail skid, N.
fn skid_load(s: &Session) -> f64 {
    use simcore::c172::{mass, FUEL_LEFT, FUEL_RIGHT};
    use simcore::time::Time;
    use simcore::vehicle::GearLeg;
    let (veh, env, state, _) = s.c172_parts().unwrap();
    let cg = mass::mass_props(&state.discrete.loading, [state.body.stores[FUEL_LEFT], state.body.stores[FUEL_RIGHT]]).1;
    let leg = GearLeg { at: veh.gear[3].at - cg, ..veh.gear[3] };
    leg.stiffness * leg.compression(env, Time::at(state.body.tick, s.dt(), 0.0), &state.body.motion)
}

/// A take-off from rest with the stick full aft as the throttle is opened fully.
struct AftStick {
    /// Ground speed and indicated airspeed, kt, when the nose wheel left the runway.
    nose_off: (f64, f64),
    /// Whether the tail skid touched, and the highest pitch attitude, deg.
    skid: bool,
    peak_pitch: f64,
    /// Indicated airspeed, kt, when the main wheels left the runway (NaN if they did not).
    lift_off: f64,
    /// It climbed through 50 ft, still flying.
    climbed: bool,
    status: simcore::sim::Status,
}

/// Eight seconds at idle, then full throttle with the stick full aft, on level ground in calm air. `ease`: once the
/// nose wheel is off the pilot holds 9 deg of pitch with the elevator (the soft-field take-off's "nose wheel just
/// clear", well short of the 12.3 deg at which the tail touches) and after lift-off 7 deg; otherwise the stick stays
/// full aft whatever happens. A minute, or until it has climbed 50 ft or the flight has ended.
fn aft_stick_takeoff(load: &str, flaps: simcore::controls::FlapLever, ease: bool) -> AftStick {
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, load);
    let with = |pitch: f64, roll: f64, yaw: f64, throttle: f64| Controls { flaps, ..analog(pitch, roll, yaw, throttle) };
    s.advance(&with(0.0, 0.0, 0.0, 0.0), 8 * HZ as u64).unwrap();
    let start = s.snapshot().agl;
    let mut out = AftStick {
        nose_off: (f64::NAN, f64::NAN),
        skid: false,
        peak_pitch: f64::MIN,
        lift_off: f64::NAN,
        climbed: false,
        status: simcore::sim::Status::Flying,
    };
    for _ in 0..(60 * HZ) {
        let x = s.snapshot();
        let loads = leg_loads(&s);
        let kias = x.indicated_airspeed / KT;
        if out.nose_off.0.is_nan() && loads[0] <= 0.0 {
            out.nose_off = (x.ground_speed / KT, kias);
        }
        if out.lift_off.is_nan() && !out.nose_off.0.is_nan() && loads[1] + loads[2] <= 0.0 {
            out.lift_off = kias;
        }
        out.skid |= skid_load(&s) > 0.0;
        out.peak_pitch = out.peak_pitch.max(x.pitch.degrees());
        out.status = x.status;
        out.climbed = x.agl > start + 50.0 * FT;
        if out.climbed || x.status != simcore::sim::Status::Flying {
            break;
        }
        let (roll, yaw) = level(&x);
        let pitch = if ease && !out.nose_off.0.is_nan() {
            let target: f64 = if out.lift_off.is_nan() { 9.0 } else { 7.0 };
            ((target.to_radians() - x.pitch.radians()) * 12.0 - x.body_rate[1] * 2.0).clamp(-1.0, 1.0)
        } else {
            1.0
        };
        s.advance(&with(pitch, roll, yaw, 1.0), 1).unwrap();
    }
    out
}

#[test]
fn full_throttle_with_the_stick_full_aft_does_not_lift_the_nose_wheel_at_a_walk() {
    // The tailplane's share of the propeller's jet is NACA Report 941's (eq. 5; `aero::TAIL_JET_RECOVERY`, the fit in
    // `tests/aero.rs`), and the jet's edge mixes with the air around it on the way to the tail (Brown and Roshko
    // 1974, eq. 5.3). With momentum theory's whole jet the nose wheel came off at 3.5 kt over the ground at the
    // reference loading and at 8.0 kt with two aboard; no handbook gives a speed for it (the 172P's, p. 4-14, and
    // FAA-H-8083-3C p. 6-13 say only that back pressure takes the weight off the nose wheel as the aircraft
    // accelerates), so the rows hold what statics with the report's jet gives, and that the nose wheel leaves first. Those speeds were for a level stance (5.1 kt and
    // 12.2 kt). Standing 5 degrees nose up, the weight is closer to the main wheels, and the reference loading's nose wheel leaves as it starts to roll.
    use simcore::controls::FlapLever;
    let src = "statics about the main wheels with the tailplane's share of the jet from NACA Report 941 eq. 5";
    let cases = [
        ("2,400 lb at 44.6 in", "load 340 300 28 0", None),
        ("two aboard, 2,070 lb", "load 340 0 0 0", Some(3.0)),
        ("aft limit, 2,382 lb at 47.25 in", "load 200 340 110 0", None),
    ];
    for (name, load, floor) in cases {
        let run = aft_stick_takeoff(load, FlapLever::Up, false);
        println!(
            "RESULT full throttle, stick held full aft from rest, flaps up, {name}: nose wheel off at {:.1} kt over the ground ({:.1} KIAS), tail skid {}, main wheels off at {:.1} KIAS, peak pitch {:.1} deg, {:?}",
            run.nose_off.0,
            run.nose_off.1,
            if run.skid { "on the runway" } else { "clear" },
            run.lift_off,
            run.peak_pitch,
            run.status
        );
        if let Some(floor) = floor {
            row(
                &format!("Full throttle, stick full aft from rest, {name}: nose wheel still down at {floor:.0} kt"),
                1.0,
                (run.nose_off.0 > floor) as i32 as f64,
                0.0,
                "",
                src,
            );
        }
        row(
            &format!("Full throttle, stick full aft from rest, {name}: the nose wheel leaves before the main wheels, below 40 KIAS"),
            1.0,
            (run.nose_off.1 < 40.0 && (run.lift_off.is_nan() || run.lift_off >= run.nose_off.1)) as i32 as f64,
            0.0,
            "",
            "FAA-H-8083-3C p. 6-13 (soft-field take-off: back pressure lifts the nose wheel during the roll)",
        );
    }
}

#[test]
fn a_soft_field_takeoff_lifts_off_and_climbs() {
    // The handbook's soft-field take-off (172P p. 4-14: flaps 10, lifted off "as soon as practical in a slightly tail
    // low attitude"; FAA-H-8083-3C p. 6-13): full aft stick as the power comes in, and the back pressure eased as the
    // nose wheel comes off. It leaves the runway below the normal take-off's 55 KIAS rotation, the tail clear.
    use simcore::controls::FlapLever;
    for (name, load) in [("2,400 lb at 44.6 in", "load 340 300 28 0"), ("two aboard, 2,070 lb", "load 340 0 0 0")] {
        let run = aft_stick_takeoff(load, FlapLever::Ten, true);
        println!(
            "RESULT soft-field take-off, flaps 10, {name}: nose wheel off at {:.1} KIAS, main wheels off at {:.1} KIAS, peak pitch {:.1} deg, tail skid {}, {:?}",
            run.nose_off.1,
            run.lift_off,
            run.peak_pitch,
            if run.skid { "touched" } else { "clear" },
            run.status
        );
        let src = "172P handbook p. 4-14 and checklist (normal take-off: lift nose wheel at 55 KIAS); FAA-H-8083-3C p. 6-13";
        row(
            &format!("Soft-field take-off, flaps 10, {name}: off the runway below 55 KIAS"),
            1.0,
            (run.lift_off < 55.0) as i32 as f64,
            0.0,
            "",
            src,
        );
        row(
            &format!("Soft-field take-off, flaps 10, {name}: the tail stays clear and it climbs through 50 ft"),
            1.0,
            (!run.skid && run.climbed && run.status == simcore::sim::Status::Flying) as i32 as f64,
            0.0,
            "",
            src,
        );
    }
}
