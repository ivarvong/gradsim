//! The SR-71 stability augmentation and autopilot law, as the extension `tape/sr71.tape` computes it, written
//! a third time here (after Tape and the JavaScript twin in `tape/sr71-flight.ts`) so the Rust validation tests
//! can fly the aircraft with SAS on. The three are checked against each other: `tape/sr71-law.json` holds
//! inputs and the outputs the Tape program gave; `law_vectors_match_the_tape_program` replays them here.
//! Arithmetic only (sine by its Taylor series), in the same order, so the three agree to the bit.
#![allow(dead_code)]
// The constants are written as the Tape program writes them (0.5236 rad is the 30 deg bank limit, not pi / 6).
#![allow(clippy::approx_constant)]

pub const DT: f64 = 1.0 / 30.0;
const G: f64 = 9.806_65;
const DEG: f64 = 57.295_779_513_082_32;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    Off,
    Attitude,
    MachHold,
    Climb,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Memory {
    pub q_in: f64,
    pub q_washed: f64,
    pub q_lagged: f64,
    pub pitch_integral: f64,
    pub pitch_ref: f64,
    pub holding: bool,
}

impl Memory {
    pub const ZERO: Memory = Memory { q_in: 0.0, q_washed: 0.0, q_lagged: 0.0, pitch_integral: 0.0, pitch_ref: 0.0, holding: false };
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flying {
    pub p: f64,
    pub q: f64,
    pub r: f64,
    pub ay: f64,
    pub roll: f64,
    pub pitch: f64,
    pub heading: f64,
    pub tas: f64,
    pub mach: f64,
    pub keas: f64,
    pub stick_pitch: f64,
    pub stick_roll: f64,
    pub pedal: f64,
    pub sas: bool,
    pub mode: Mode,
    pub heading_hold: bool,
    pub target_heading: f64,
    pub target_pitch: f64,
    pub target_mach: f64,
    pub memory: Memory,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Answer {
    pub pitch: i64,
    pub roll: i64,
    pub yaw: i64,
    pub memory: Memory,
}

fn clamp(x: f64, low: f64, high: f64) -> f64 {
    if x < low {
        low
    } else if x > high {
        high
    } else {
        x
    }
}

/// sin by its Taylor series to the 9th power: within 4e-6 to 90 deg, and the same bits everywhere.
pub fn sine(x: f64) -> f64 {
    let x2 = x * x;
    x * (1.0 - x2 / 6.0 * (1.0 - x2 / 20.0 * (1.0 - x2 / 42.0 * (1.0 - x2 / 72.0))))
}

fn stick(x: f64) -> i64 {
    let y = clamp(x, -1.0, 1.0) * 1000.0;
    if y >= 0.0 {
        (y + 0.5).trunc() as i64
    } else {
        (y - 0.5).trunc() as i64
    }
}

/// The shorter turn from one heading to another, -pi..pi.
fn turn(from: f64, to: f64) -> f64 {
    let tau = 6.283_185_307_179_586;
    let d = (to - from) % tau;
    if d > 3.141_592_653_589_793 {
        d - tau
    } else if d < -3.141_592_653_589_793 {
        d + tau
    } else {
        d
    }
}

/// Gains: rate feedback scaled with 1 / equivalent airspeed about 150 m/s (291 KEAS), 0.4 to 2.5 times.
fn schedule(keas: f64) -> f64 {
    clamp(150.0 / clamp(keas, 50.0, 400.0), 0.4, 2.5)
}

/// Equivalent airspeed for the climb: 450 KEAS to Mach 2.6, then 10 KEAS less per 0.1 Mach
/// (T.O. SR-71A-1 section II, "KEAS bleed").
pub fn climb_keas(mach: f64) -> f64 {
    let knots = if mach <= 2.6 { 450.0 } else { 450.0 - 100.0 * (mach - 2.6) };
    knots * 0.514_444_444_444_444_4
}

/// Mach hold by pitch: the reference moves 0.1 rad per unit Mach error per second, the command adds 2 rad per
/// unit (within 0.04 rad). Higher integral gains drive the phugoid unstable at Mach 3 (a 0.5 rad gain overstressed
/// the aircraft in a turn: see `tape/sr71-flight.ts`).
fn mach_hold(start: f64, m: &Flying) -> (f64, f64) {
    let e = m.mach - m.target_mach;
    let r = clamp(start + 0.1 * e * DT, -0.1, 0.35);
    (r, r + clamp(2.0 * e, -0.04, 0.04))
}

pub fn fly(m: &Flying) -> Answer {
    let k = schedule(m.keas);
    // Pitch SAS: washed-out (1.5 s) pitch rate for damping plus lagged (2 s) pitch rate for a little stability.
    let a = 1.5 / (1.5 + DT);
    let washed = a * (m.memory.q_washed + m.q - m.memory.q_in);
    let lagged = m.memory.q_lagged + DT / (2.0 + DT) * (m.q - m.memory.q_lagged);
    let (elevon, aileron, rudder) = if m.sas {
        // Authority: pitch 6.5 deg up and 2.5 deg down, roll 4 deg differential, yaw 8 deg each way (manual).
        let elevon = clamp(k * (1.6 * washed + 0.25 * lagged) * DEG, -6.5, 2.5);
        let aileron = clamp(-k * 0.15 * m.p * DEG, -4.0, 4.0);
        let coordinated = G * sine(m.roll) / clamp(m.tas, 50.0, 2000.0);
        // Lateral acceleration: 30 deg of rudder per g (NASA/TP-2002-210718 equation 1).
        let rudder = clamp(k * 2.2 * (m.r - coordinated) * DEG + 30.0 * m.ay / G, -8.0, 8.0);
        (elevon, aileron, rudder)
    } else {
        (0.0, 0.0, 0.0)
    };
    // Autopilot: heading by bank (30 deg limit), the bank for a 20 s heading time constant at the true airspeed
    // (g * 20 s = 196.133 m/s), and pitch attitude by mode with an integrator.
    let bank =
        if m.heading_hold { clamp(turn(m.heading, m.target_heading) * clamp(m.tas, 50.0, 2000.0) / 196.133, -0.5236, 0.5236) } else { 0.0 };
    // Bank held with roll-rate damping of its own: without it the roll-in overshot 30 deg by 10 at Mach 3.
    let ap_roll = if m.heading_hold { clamp(2.0 * (bank - m.roll) - 2.0 * m.p, -0.4, 0.4) } else { 0.0 };
    // Outer loops set a pitch-attitude reference (taken from the current attitude when a mode engages, then moved
    // slowly by the Mach or speed error); the inner loop holds it, with an integrator for trim.
    let engaged = !matches!(m.mode, Mode::Off);
    let start = if m.memory.holding { m.memory.pitch_ref } else { m.pitch };
    let (pitch_ref, command) = match m.mode {
        Mode::Off => (m.pitch, m.pitch),
        Mode::Attitude => (m.target_pitch, m.target_pitch),
        Mode::MachHold => mach_hold(start, m),
        Mode::Climb => {
            if m.mach >= m.target_mach {
                mach_hold(start, m)
            } else {
                let e = m.keas - climb_keas(m.mach);
                let r = clamp(start + 0.0004 * e * DT, -0.1, 0.35);
                (r, r + clamp(0.002 * e, -0.05, 0.05))
            }
        }
    };
    let error = command - m.pitch;
    let integral = if engaged { clamp(m.memory.pitch_integral + 0.3 * error * DT, -0.5, 0.5) } else { 0.0 };
    let ap_pitch = if engaged { clamp(3.0 * error + integral, -0.6, 0.6) } else { 0.0 };
    Answer {
        pitch: stick(m.stick_pitch + ap_pitch - elevon / 24.0),
        roll: stick(m.stick_roll + ap_roll + aileron / 14.0),
        yaw: stick(m.pedal - rudder / 20.0),
        memory: Memory { q_in: m.q, q_washed: washed, q_lagged: lagged, pitch_integral: integral, pitch_ref, holding: engaged },
    }
}
