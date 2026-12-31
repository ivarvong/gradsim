//! The SR-71's stability augmentation (SAS) and a basic autopilot. The page ships it and engages it at the start of a
//! flight, as the airplane has it; it is a program like any other, with the imports a visitor's program has.
//!
//! Structure from the flight manual (T.O. SR-71A-1 section I) and NASA/TP-2002-210718: pitch SAS on high-passed and
//! lagged pitch rate, 6.5 deg trailing edge up and 2.5 deg down of authority; roll SAS on roll rate, 4 deg of
//! differential elevon; yaw SAS on yaw rate and lateral acceleration, 8 deg of rudder each way, with 30 deg of rudder
//! per g of lateral acceleration (the report's equation 1). Gains and filter times are CHOSEN: tuned so the Dutch roll
//! at Mach 3 with SAS on is near the YF-12's (1.36 rad/s, damping 0.43). Autopilot: heading by bank (30 deg limit,
//! inside the manual's 45), pitch attitude hold, and Mach hold by pitch.
//!
//! The arithmetic is tape/sr71.tape's, operation for operation, so the two give the same bits (test/programs-builtin.test.mjs).
mod gradsim;
use gradsim::*;

const EVERY: i32 = 4; // ticks: the filters assume thirty calls a second
const DT: f64 = 1.0 / 30.0;
const G: f64 = 9.80665;
const DEG: f64 = 57.29577951308232;

/// The rate filters' memory.
#[derive(Clone, Copy, Default)]
struct Filter {
    q_in: f64,
    washed: f64,
    lagged: f64,
}

#[derive(Clone, Copy)]
enum Nose {
    Attitude(f64),
    /// Mach hold: the pitch reference moves slowly with the Mach error.
    Mach { target: f64, reference: f64 },
}

/// What the autopilot holds, and the integral of the pitch error.
#[derive(Clone, Copy)]
struct Hold {
    heading: f64,
    nose: Nose,
    integral: f64,
}

#[derive(Clone, Copy, Default)]
struct Sas {
    filter: Filter,
    hold: Option<Hold>,
}

program!(Sas, fly_it);

fn fly_it(was: Sas) -> (Sas, i32) {
    let asked = knob!("autopilot", was.hold.is_some() as i32 as f64, 0.0, 1.0, 1.0) > 0.5;
    let hold = match (asked, was.hold) {
        (false, _) => None,
        (true, None) if read::contacts() > 0.0 => refuse("The autopilot engages once you are airborne."),
        (true, Some(_)) if read::contacts() > 0.0 => refuse("Autopilot off: on the ground."),
        (true, None) => Some(engage()),
        (true, held) => held,
    }
    .map(|h| if read::engaged() == 1.0 { moved(h) } else { h });
    let next = if read::engaged() == 0.0 {
        Sas::default()
    } else if read::roll().abs() > 1.2 {
        // Past this bank the airplane is outside what this was built for: the pilot's own hands, until it is back.
        if was.filter.q_in != 0.0 || hold.is_some() {
            sim::note("The SAS let go: banked past 69 degrees.");
        }
        fly::pitch(pilot::pitch());
        fly::roll(pilot::roll());
        fly::yaw(pilot::yaw());
        return (Sas::default(), 1);
    } else {
        steer(was.filter, hold)
    };
    let (heading, pitch, mach) = match next.hold {
        None => (f64::NAN, f64::NAN, f64::NAN),
        Some(Hold { heading, nose: Nose::Attitude(pitch), .. }) => (heading, pitch, f64::NAN),
        Some(Hold { heading, nose: Nose::Mach { target, reference }, .. }) => (heading, reference, target),
    };
    publish!("heading_bug", heading);
    publish!("pitch_bug", pitch);
    publish!("mach_bug", mach);
    (next, EVERY)
}

fn refuse(why: &str) -> Option<Hold> {
    sim::note(why);
    None
}

/// Holds what the airplane is doing: its heading, and its Mach number (supersonic) or its attitude.
fn engage() -> Hold {
    let nose = if read::mach() > 1.2 { Nose::Mach { target: read::mach(), reference: read::pitch() } } else { Nose::Attitude(clamp(read::pitch(), -0.05, 0.2)) };
    Hold { heading: read::heading(), nose, integral: 0.0 }
}

/// The pilot's stick and the knobs move what is held.
fn moved(h: Hold) -> Hold {
    let around = 2.0 * std::f64::consts::PI;
    let shown = (h.heading * DEG).rem_euclid(360.0);
    let turned = knob!("heading", shown, -1000.0, 1000.0, 1.0);
    let heading = if turned == shown { h.heading } else { turned / DEG };
    let heading = (heading + pilot::roll() * DT * 0.1 + around) % around;
    let nose = match h.nose {
        Nose::Mach { target, reference } => Nose::Mach { target: clamp(knob!("mach", target, 1.3, 3.2, 0.01) + pilot::pitch() * DT * 0.05, 1.3, 3.2), reference },
        Nose::Attitude(p) => {
            let turned = knob!("pitch", p * DEG, -6.0, 14.0, 0.5);
            Nose::Attitude(clamp((if turned == p * DEG { p } else { turned / DEG }) + pilot::pitch() * DT * 0.05, -0.1, 0.25))
        }
    };
    Hold { heading, nose, ..h }
}

fn steer(m: Filter, hold: Option<Hold>) -> Sas {
    let (p, q, r) = (read::roll_rate(), read::pitch_rate(), read::yaw_rate());
    let (roll, pitch, tas) = (read::roll(), read::pitch(), clamp(read::true_airspeed(), 50.0, 2000.0));
    let sas = |x: f64| if pilot::sas() == 1.0 { x } else { 0.0 };
    // Rate gains scaled with 1 / equivalent airspeed about 150 m/s, 0.4 to 2.5 times.
    let k = clamp(150.0 / clamp(read::equivalent_airspeed(), 50.0, 400.0), 0.4, 2.5);
    let washed = 1.5 / (1.5 + DT) * (m.washed + q - m.q_in);
    let lagged = m.lagged + DT / (2.0 + DT) * (q - m.lagged);
    let elevon = sas(clamp(k * (1.6 * washed + 0.25 * lagged) * DEG, -6.5, 2.5));
    let aileron = sas(clamp(-k * 0.15 * p * DEG, -4.0, 4.0));
    let coordinated = G * sine(roll) / tas;
    let rudder = sas(clamp(k * 2.2 * (r - coordinated) * DEG + 30.0 * read::specific_force_y() / G, -8.0, 8.0));
    // With the autopilot on, the stick moves its targets; off, it is the stick.
    let (stick_pitch, stick_roll) = if hold.is_some() { (0.0, 0.0) } else { (pilot::pitch(), pilot::roll()) };
    let ap_roll = hold.map_or(0.0, |h| {
        let bank = clamp(turn(read::heading(), h.heading) * tas / 196.133, -0.5236, 0.5236);
        clamp(2.0 * (bank - roll) - 2.0 * p, -0.4, 0.4)
    });
    let (ap_pitch, hold) = match hold {
        None => (0.0, None),
        Some(h) => {
            let mach = read::mach();
            let (nose, command) = match h.nose {
                Nose::Attitude(p) => (h.nose, p),
                Nose::Mach { target, reference } => {
                    let reference = clamp(reference + 0.1 * (mach - target) * DT, -0.1, 0.35);
                    (Nose::Mach { target, reference }, reference + clamp(2.0 * (mach - target), -0.04, 0.04))
                }
            };
            let error = command - pitch;
            let integral = clamp(h.integral + 0.3 * error * DT, -0.5, 0.5);
            (clamp(3.0 * error + integral, -0.6, 0.6), Some(Hold { nose, integral, ..h }))
        }
    };
    fly::pitch(stick(stick_pitch + ap_pitch - elevon / 24.0));
    fly::roll(stick(stick_roll + ap_roll + aileron / 14.0));
    fly::yaw(stick(pilot::yaw() - rudder / 20.0));
    Sas { filter: Filter { q_in: q, washed, lagged }, hold }
}

/// sin by its Taylor series to the 9th power: within 4e-6 to 90 deg.
fn sine(x: f64) -> f64 {
    let x2 = x * x;
    x * (1.0 - x2 / 6.0 * (1.0 - x2 / 20.0 * (1.0 - x2 / 42.0 * (1.0 - x2 / 72.0))))
}

fn clamp(x: f64, low: f64, high: f64) -> f64 {
    if x < low { low } else if x > high { high } else { x }
}

/// A position within full travel, to the thousandth the controls are recorded in, halves away from zero.
fn stick(position: f64) -> f64 {
    let x = clamp(position, -1.0, 1.0) * 1000.0;
    (if x >= 0.0 { x + 0.5 } else { x - 0.5 }).trunc() / 1000.0
}
