//! The Cessna's autopilot: holds a heading by banking toward it, and a pitch attitude. The page ships it, and it is a
//! program like any other: everything it does goes through the imports a visitor's program has.
//!
//! It engages on the heading and the nose as they are. After that the pilot's stick moves what it holds, and so do its
//! two knobs. Past 60 degrees of bank it is outside what it was built for: it lets go and says so.
mod gradsim;
use gradsim::*;

#[derive(Default, Clone, Copy)]
enum Autopilot {
    #[default]
    Off,
    Holding {
        heading: f64,
        pitch: f64,
    },
}
use Autopilot::*;

const EVERY: i32 = 4; // ticks: thirty times a second
const DEG: f64 = std::f64::consts::PI / 180.0;

program!(Autopilot, fly_it);

fn fly_it(was: Autopilot) -> (Autopilot, i32) {
    let next = if read::engaged() == 0.0 {
        Off
    } else if read::contacts() > 0.0 {
        let said = if matches!(was, Off) { "The autopilot engages once you are airborne." } else { "Autopilot off: on the ground." };
        let_go(said)
    } else if read::roll().abs() > 1.05 {
        let_go("The autopilot let go: banked past 60 degrees.")
    } else {
        let (heading, pitch) = match was {
            Off => (read::heading(), read::pitch().clamp(-0.05, 0.2)),
            Holding { heading, pitch } => (heading, pitch),
        };
        let held = targets(heading, pitch);
        steer(held.0, held.1);
        Holding { heading: held.0, pitch: held.1 }
    };
    let (heading, pitch) = match next {
        Off => (f64::NAN, f64::NAN),
        Holding { heading, pitch } => (heading, pitch),
    };
    publish!("heading_bug", heading);
    publish!("pitch_bug", pitch);
    (next, EVERY)
}

fn let_go(why: &str) -> Autopilot {
    sim::note(why);
    sim::release();
    Off
}

/// What is held, after the pilot's stick and the knobs (magnetic, as a pilot sets a heading) have moved it.
fn targets(heading: f64, pitch: f64) -> (f64, f64) {
    let dt = EVERY as f64 / 120.0;
    let variation = read::magnetic_variation();
    let shown = ((heading - variation) / DEG).rem_euclid(360.0);
    let turned = knob!("heading", shown, -1000.0, 1000.0, 1.0);
    let heading = if turned == shown { heading } else { turned * DEG + variation };
    let shown = pitch / DEG;
    let turned = knob!("pitch", shown, -6.0, 14.0, 0.5);
    let pitch = if turned == shown { pitch } else { turned * DEG };
    let around = 2.0 * std::f64::consts::PI;
    ((heading + pilot::roll() * dt * 0.35 + around) % around, (pitch + pilot::pitch() * dt * 0.05).clamp(-0.1, 0.25))
}

/// Pitch in proportion to the error; bank in proportion to the turn wanted, never more than 20 degrees; rudder to match
/// the roll, with the pilot's feet on top; and no trim, because the pitch law assumes a centred one.
fn steer(heading: f64, pitch: f64) {
    let elevator = stick((pitch - read::pitch()) * 4.0 + 0.1, -0.5, 0.6);
    let bank = (turn(read::heading(), heading) * 1.2).clamp(-0.35, 0.35);
    let aileron = stick((bank - read::roll()) * 1.5, -0.4, 0.4);
    fly::pitch(elevator);
    fly::roll(aileron);
    fly::yaw(aileron * 0.4 + pilot::yaw());
    fly::trim(0.0);
}

/// A position within its limits, to the thousandth the controls are recorded in.
fn stick(position: f64, low: f64, high: f64) -> f64 {
    (position.clamp(low, high) * 1000.0).round() / 1000.0
}
