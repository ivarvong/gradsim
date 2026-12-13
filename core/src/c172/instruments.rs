//! The flight instruments as instruments: what each one senses, how it errs, and how it fails. Advanced once a tick
//! after the integration (plain numbers; a constant of any differentiation), from the tick's motion and the systems
//! that drive them.
//!
//! - Vacuum: the engine-driven pump's suction, regulated (PHAK FAA-H-8083-25C ch. 8 p. 8-16: 4.5 to 5.5 in. Hg),
//!   spins the air-driven gyros; a rotor spins up and runs down on its own time.
//! - Attitude indicator: a free gyro whose spin axis holds its direction in inertial space. The Earth's rotation and
//!   the aircraft's travel turn the local vertical away from it; pendulous vanes erect it toward the apparent vertical
//!   (the specific force) at a limited rate. So it erects in minutes after a start, shows nose-up after a sustained
//!   acceleration and a small bank error after a long turn (IFH FAA-H-8083-15B ch. 5 p. 5-19), and tumbles past its
//!   gimbal stops (PHAK p. 8-19: 100 to 110 degrees of bank, 60 to 70 of pitch).
//! - Heading indicator: a free gyro with a horizontal spin axis: it drifts as the Earth turns under it (the vertical
//!   component of the Earth's rate and of the transport rate; IFH p. 5-20: up to 15 degrees an hour), precesses a
//!   little on its own, reads the two-gimbal geometry's error in a bank, and tumbles past about 55 degrees of pitch or
//!   bank (PHAK p. 8-22). The knob resets it.
//! - Turn coordinator: an electric rate gyro canted 30 degrees (IFH p. 5-21), so it senses yaw and roll rate; the
//!   inclinometer ball rides the apparent vertical in a fluid.
//! - Magnetic compass: the field from the World Magnetic Model at the aircraft (`crate::wmm`); the card is a
//!   pendulous magnet in fluid, so it tilts with the apparent vertical (to a limit) and points along the field's
//!   projection on its plane. Northerly turning and acceleration errors are what that geometry gives (IFH pp. 5-13,
//!   5-14), not added; the card swings as a damped second-order system.
//! - Pitot heat and icing; the alternate static source (the cabin's pressure, IFH pp. 5-2, 5-3).
//!
//! Values marked ESTIMATE, CHOSEN or FROM MEMORY are not from a published table for the 172P.
use super::systems::Instruments;
use crate::num;

/// Regulated suction, in. Hg (PHAK p. 8-16: 4.5 to 5.5). ESTIMATE of the setting: 5.0.
pub const SUCTION_REGULATED: f64 = 5.0;
/// The pump's suction per rpm below regulation, in. Hg: it reaches the regulated value at 1,100 rpm. ESTIMATE (the
/// POH's suction check is at run-up rpm).
pub const SUCTION_PER_RPM: f64 = SUCTION_REGULATED / 1100.0;
/// Air-driven rotor time constants, s: spinning up, and running down after the suction is lost. ESTIMATES (IFH
/// p. 5-19: erect within two to three minutes, up to five; usable for some minutes after a pump failure).
pub const ROTOR_SPIN_UP: f64 = 40.0;
pub const ROTOR_RUN_DOWN: f64 = 180.0;
/// The attitude gyro's erection rate at full rotor speed, rad/s (8 degrees a minute), and the tilt below which it
/// erects in proportion, rad (1 degree). ESTIMATES typical of pendulous-vane erection.
pub const ERECTION_RATE: f64 = 8.0 * core::f64::consts::PI / 180.0 / 60.0;
pub const ERECTION_LINEAR: f64 = core::f64::consts::PI / 180.0;
/// Gimbal stops of the attitude indicator, rad: past these it tumbles (PHAK p. 8-19: 100-110 deg bank, 60-70 deg
/// pitch; the middle of each range CHOSEN).
pub const AI_PITCH_STOP: f64 = 65.0 * core::f64::consts::PI / 180.0;
pub const AI_ROLL_STOP: f64 = 105.0 * core::f64::consts::PI / 180.0;
/// Where a tumble (or a rotor at rest) leaves the attitude gyro: its vertical tipped forward and to the right, as
/// tangents (about 14 and 9 degrees). CHOSEN.
pub const AI_TUMBLE: [f64; 2] = [0.25, 0.15];
/// The heading indicator's tumble limit, rad (PHAK p. 8-22: about 55 degrees of pitch and bank), and how fast its card
/// turns while it is tumbled, rad/s. CHOSEN.
pub const DG_STOP: f64 = 55.0 * core::f64::consts::PI / 180.0;
pub const DG_TUMBLE: f64 = 1.3;
/// The heading gyro's own precession (bearing friction), rad/s: 3 degrees an hour. ESTIMATE (IFH p. 5-20 has the
/// pilot check it against the compass every 15 minutes).
pub const DG_PRECESSION: f64 = 3.0 * core::f64::consts::PI / 180.0 / 3600.0;
/// Drift of a running-down gyro at zero rotor speed, rad/s: the attitude indicator's pitch and roll, the heading
/// indicator. CHOSEN (the indications become nonsense within a few minutes, as instructors describe).
pub const AI_DRIFT: [f64; 2] = [0.004, 0.012];
pub const DG_DRIFT: f64 = 0.010;
/// The miniature aeroplane's travel per knob unit, rad (1 degree). CHOSEN.
pub const AI_KNOB: f64 = core::f64::consts::PI / 180.0;

/// The turn coordinator's cant (IFH p. 5-21: about 30 degrees), its electric rotor's time constants (s, ESTIMATES),
/// the needle's damping time constant (s, ESTIMATE), and the bank at which its standard-rate mark is calibrated
/// (rad): a coordinated standard-rate turn at 100 KTAS banks about 15 degrees. CHOSEN calibration point.
pub const TC_CANT: f64 = 30.0 * core::f64::consts::PI / 180.0;
pub const TC_SPIN_UP: f64 = 20.0;
pub const TC_RUN_DOWN: f64 = 120.0;
pub const TC_LAG: f64 = 0.5;
pub const TC_CALIBRATION_BANK: f64 = 15.0 * core::f64::consts::PI / 180.0;
/// Standard rate, rad/s (3 degrees a second).
pub const STANDARD_RATE: f64 = 3.0 * core::f64::consts::PI / 180.0;
/// The inclinometer: the ball's travel limit (rad) and its damping time constant (s). ESTIMATES.
pub const BALL_LIMIT: f64 = 0.3;
pub const BALL_LAG: f64 = 0.4;
/// Bus voltage below which the turn coordinator's motor stops, V (the electrical system's dropout).
pub const TC_DROPOUT: f64 = super::electrical::DROPOUT;

/// The compass card: its tilt limit (rad; FROM MEMORY, about 18 degrees for a liquid-filled compass), its swing's
/// natural period (s) and damping ratio. ESTIMATES. Its residual deviation after compensation, A + B sin(h) + C
/// cos(h), rad: CHOSEN as a typical correction card's (1 and 2 degrees).
pub const CARD_TILT: f64 = 18.0 * core::f64::consts::PI / 180.0;
pub const CARD_PERIOD: f64 = 2.5;
pub const CARD_DAMPING: f64 = 0.5;
pub const DEVIATION: [f64; 3] = [0.0, 2.0 * core::f64::consts::PI / 180.0, -core::f64::consts::PI / 180.0];
/// The date the magnetic field is taken at, decimal year. CHOSEN (the core keeps no calendar date); the field moves
/// about a tenth of a degree a year here.
pub const FIELD_YEAR: f64 = 2026.5;

/// Pitot icing: the share of the opening covered per second in cloud at 0 to -20 C, at 50 m/s true airspeed (in
/// proportion to the speed); melted per second with the heat on; per second in air above freezing. ESTIMATES: an
/// unheated tube blocks in about two minutes in cloud at 100 kt; the heat clears it in half a minute.
pub const PITOT_ICING: f64 = 1.0 / 120.0;
pub const PITOT_MELT: f64 = 1.0 / 30.0;
pub const PITOT_THAW: f64 = 1.0 / 60.0;
/// The alternate static source: the cabin's pressure below the outside static's, as a share of the impact pressure.
/// ESTIMATE (the handbook's alternate-static tables read a few knots and some tens of feet high; IFH p. 5-3: the
/// altimeter reads slightly higher, the airspeed greater).
pub const CABIN_SUCTION: f64 = 0.06;

/// The Earth's rotation rate, rad/s.
const EARTH_RATE: f64 = 7.292_115e-5;
/// The mean Earth radius for the transport rate, m.
const EARTH_RADIUS: f64 = 6_371_000.0;

/// What the instruments sense in one tick, in the local north-east-down frame.
#[derive(Clone, Copy, Debug)]
pub struct Sensed {
    pub lat_deg: f64,
    pub lon_deg: f64,
    /// Height above the ellipsoid, m.
    pub height: f64,
    /// Velocity over the ground, north-east-down, m/s.
    pub velocity: [f64; 3],
    /// Specific force (acceleration less gravity) over the tick, north-east-down, m/s^2.
    pub specific_force: [f64; 3],
    /// The body axes x (nose), y (right wing), z (down), north-east-down.
    pub body: [[f64; 3]; 3],
    /// Body rates p, q, r, rad/s.
    pub rates: [f64; 3],
    pub rpm: f64,
    pub vacuum_failed: bool,
    /// Main bus voltage (V) and whether the turn coordinator's breaker is in.
    pub bus: f64,
    pub tc_breaker: bool,
    /// Pitot heat on and powered.
    pub pitot_heat: bool,
    /// Outside air temperature (K), static pressure (Pa), the air's water mixing ratio (kg/kg), true airspeed (m/s).
    pub temperature: f64,
    pub pressure: f64,
    pub moisture: f64,
    pub airspeed: f64,
    /// The attitude indicator's knob (miniature aeroplane), knob units.
    pub attitude_knob: f64,
    /// Gyro failures of their own: the attitude indicator, the heading indicator, the turn coordinator's motor.
    pub failed: [bool; 3],
}

/// What the instruments show.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Readout {
    pub suction: f64,
    /// Attitude indicator: pitch and bank, rad.
    pub attitude: [f64; 2],
    /// Heading indicator, rad 0..2 pi.
    pub heading: f64,
    /// Turn coordinator: the needle in standard rates (1: the standard-rate mark), and its OFF flag.
    pub turn: f64,
    pub turn_flag: bool,
    /// Inclinometer: the ball, rad, right positive.
    pub ball: f64,
    /// Magnetic compass, rad 0..2 pi; and the field here: variation (east positive) and dip (down positive), rad.
    pub compass: f64,
    pub variation: f64,
    pub dip: f64,
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn scale(a: [f64; 3], k: f64) -> [f64; 3] {
    [a[0] * k, a[1] * k, a[2] * k]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn unit(a: [f64; 3]) -> [f64; 3] {
    let n = num::sqrt(dot(a, a));
    if n > 0.0 {
        scale(a, 1.0 / n)
    } else {
        [0.0, 0.0, 1.0]
    }
}
/// An angle wrapped to (-pi, pi].
pub fn wrap(a: f64) -> f64 {
    let tau = core::f64::consts::TAU;
    let w = (a + core::f64::consts::PI).rem_euclid(tau) - core::f64::consts::PI;
    if w <= -core::f64::consts::PI {
        w + tau
    } else {
        w
    }
}
/// A vector of north-east-down in the body axes.
fn to_body(x: &Sensed, v: [f64; 3]) -> [f64; 3] {
    [dot(x.body[0], v), dot(x.body[1], v), dot(x.body[2], v)]
}

/// Pitch and bank of the body against a "down" direction (north-east-down), rad.
fn attitude_against(x: &Sensed, down: [f64; 3]) -> [f64; 2] {
    let d = to_body(x, unit(down));
    [num::asin((-d[0]).clamp(-1.0, 1.0)), num::atan2(d[1], d[2])]
}

/// True pitch, bank and heading, rad.
pub fn true_attitude(x: &Sensed) -> [f64; 3] {
    let [pitch, roll] = attitude_against(x, [0.0, 0.0, 1.0]);
    let nose = x.body[0];
    [pitch, roll, num::atan2(nose[1], nose[0]).rem_euclid(core::f64::consts::TAU)]
}

/// The rate at which the local north-east-down axes turn in inertial space, expressed in them, rad/s: the Earth's
/// rotation and the transport rate of travel over a sphere.
fn frame_rate(x: &Sensed) -> [f64; 3] {
    let rad = core::f64::consts::PI / 180.0;
    let (sl, cl) = (num::sin(x.lat_deg * rad), num::cos(x.lat_deg * rad));
    let r = EARTH_RADIUS + x.height;
    let [vn, ve, _] = x.velocity;
    let tan = if cl.abs() > 1e-6 { sl / cl } else { 0.0 };
    [EARTH_RATE * cl + ve / r, -vn / r, -EARTH_RATE * sl - ve * tan / r]
}

/// The direction the apparent vertical points, down, north-east-down (the specific force reversed); straight down
/// when there is no specific force (free fall: a pendulum has nothing to hang by).
fn apparent_down(x: &Sensed) -> [f64; 3] {
    let f = x.specific_force;
    if dot(f, f) > 1e-6 {
        unit(scale(f, -1.0))
    } else {
        [0.0, 0.0, 1.0]
    }
}

/// The attitude gyro's "down", north-east-down, from its tilt (north and east components of the tipped vertical).
fn gyro_down(tilt: [f64; 2]) -> [f64; 3] {
    unit([tilt[0], tilt[1], 1.0])
}

/// The two-gimbal heading indicator's reading for a spin axis at azimuth `alpha` (rad from true north): the card
/// turns with the outer gimbal about the body's z axis, which keeps the spin axis in its plane.
fn dg_reading(x: &Sensed, alpha: f64) -> f64 {
    let s = to_body(x, [num::cos(alpha), num::sin(alpha), 0.0]);
    (-num::atan2(s[1], s[0])).rem_euclid(core::f64::consts::TAU)
}

/// The compass card's heading: the field's projection on the card's plane against the lubber line's (rad 0..2 pi),
/// before deviation and the card's swing.
fn card_heading(x: &Sensed, field: [f64; 3]) -> f64 {
    // The card hangs square to the apparent vertical, within its tilt limit from the case's vertical.
    let body_down = x.body[2];
    let mut down = apparent_down(x);
    let tilt = num::atan2(num::sqrt(dot(cross(down, body_down), cross(down, body_down))), dot(down, body_down));
    if tilt > CARD_TILT {
        // Rotate from the case's down toward the apparent down by the limit only.
        let axis = unit(cross(body_down, down));
        let (s, c) = (num::sin(CARD_TILT), num::cos(CARD_TILT));
        down = unit(sub(scale(body_down, c), scale(cross(body_down, axis), s)));
    }
    let along = |v: [f64; 3]| sub(v, scale(down, dot(v, down)));
    let (b, nose) = (along(field), along(x.body[0]));
    num::atan2(dot(down, cross(b, nose)), dot(b, nose)).rem_euclid(core::f64::consts::TAU)
}

/// The suction (in. Hg) the vacuum system gives at this engine speed.
pub fn suction(x: &Sensed) -> f64 {
    if x.vacuum_failed {
        0.0
    } else {
        (x.rpm * SUCTION_PER_RPM).min(SUCTION_REGULATED)
    }
}

/// The field here, north-east-down nT.
pub fn field(model: &crate::wmm::Model, x: &Sensed) -> crate::wmm::Field {
    model.field(x.lat_deg, x.lon_deg, x.height / 1000.0, FIELD_YEAR)
}

/// The instruments after a tick of `dt` seconds.
pub fn advance(i: &Instruments, x: &Sensed, model: &crate::wmm::Model, dt: f64) -> Instruments {
    // The vacuum rotors: the air turbine's speed goes as the square root of the pressure drop across it.
    let target = num::sqrt((suction(x) / SUCTION_REGULATED).clamp(0.0, 1.0));
    let tau = if target > i.spin { ROTOR_SPIN_UP } else { ROTOR_RUN_DOWN };
    let spin = i.spin + (target - i.spin) * (dt / tau).min(1.0);
    let [pitch, roll, heading] = true_attitude(x);
    let w = frame_rate(x);
    // Attitude gyro: held in inertial space, so its tilt from the turning local vertical grows as -w x d.
    let mut tilt = i.ai_error;
    let (tn, te) = (tilt[0], tilt[1]);
    tilt[0] += (-w[1] + w[2] * te) * dt;
    tilt[1] += (w[0] - w[2] * tn) * dt;
    // Erection toward the apparent vertical at a limited rate, in proportion to the rotor's speed.
    let app = apparent_down(x);
    let want = [app[0] / app[2].max(0.2), app[1] / app[2].max(0.2)];
    let (en, ee) = (want[0] - tilt[0], want[1] - tilt[1]);
    let err = num::sqrt(en * en + ee * ee);
    if err > 0.0 {
        let rate = ERECTION_RATE * spin * (err / ERECTION_LINEAR).min(1.0);
        let k = (rate * dt / err).min(1.0);
        tilt[0] += en * k;
        tilt[1] += ee * k;
    }
    // A rotor running down loses its rigidity and wanders (in the heading's frame: pitch, then bank); one spinning up
    // is held by its erection. A failed gyro wanders as if stopped and no longer erects (the erection above is undone
    // by the wander's rate being the larger).
    let slack = if x.failed[0] { 1.0 } else { 1.0 - spin };
    if x.failed[0] {
        tilt = i.ai_error;
    }
    if slack > 0.0 && (target < spin || x.failed[0]) {
        let (sh, ch) = (num::sin(heading), num::cos(heading));
        let (fwd, right) = (-AI_DRIFT[0] * slack * dt, AI_DRIFT[1] * slack * dt);
        tilt[0] += fwd * ch - right * sh;
        tilt[1] += fwd * sh + right * ch;
    }
    // Past the gimbal stops it tumbles.
    let shown = attitude_against(x, gyro_down(tilt));
    if spin > 0.2 && (shown[0].abs() > AI_PITCH_STOP || shown[1].abs() > AI_ROLL_STOP) {
        let (sh, ch) = (num::sin(heading), num::cos(heading));
        tilt = [AI_TUMBLE[0] * ch - AI_TUMBLE[1] * sh, AI_TUMBLE[0] * sh + AI_TUMBLE[1] * ch];
    }
    // Heading gyro: the local north turns about the vertical at -w[2] (down positive), and the gyro does not, so the
    // card's level reading falls at that rate; plus its own precession and a run-down's wander.
    let wander = if x.failed[1] {
        DG_DRIFT
    } else if target < spin {
        DG_DRIFT * slack
    } else {
        0.0
    };
    let mut dg = i.dg_error + (w[2] + DG_PRECESSION + wander) * dt;
    if spin > 0.2 && (pitch.abs() > DG_STOP || roll.abs() > DG_STOP) {
        dg += DG_TUMBLE * dt;
    }
    let dg = wrap(dg);
    // Turn coordinator: an electric rotor, a canted rate gyro, a damped needle.
    let powered = x.tc_breaker && x.bus >= TC_DROPOUT && !x.failed[2];
    let tc_target = if powered { 1.0 } else { 0.0 };
    let tc_tau = if tc_target > i.tc_spin { TC_SPIN_UP } else { TC_RUN_DOWN };
    let tc_spin = i.tc_spin + (tc_target - i.tc_spin) * (dt / tc_tau).min(1.0);
    let sensed = (x.rates[2] * num::cos(TC_CANT) + x.rates[0] * num::sin(TC_CANT)) * tc_spin;
    let tc_rate = i.tc_rate + (sensed - i.tc_rate) * (dt / TC_LAG).min(1.0);
    // The ball hangs on the apparent vertical across the tube.
    let d = to_body(x, app);
    let ball_target = num::atan2(d[1], d[2]).clamp(-BALL_LIMIT, BALL_LIMIT);
    let ball = i.ball + (ball_target - i.ball) * (dt / BALL_LAG).min(1.0);
    // Compass: the card swings toward where the field's projection puts it.
    let f = field(model, x);
    let eq = card_heading(x, [f.north, f.east, f.down]);
    let eq = eq + DEVIATION[0] + DEVIATION[1] * num::sin(eq) + DEVIATION[2] * num::cos(eq);
    let wn = core::f64::consts::TAU / CARD_PERIOD;
    let mut rate = i.compass[1];
    let mut card = i.compass[0];
    // Two half ticks, semi-implicit: the card's period is a few tenths of a second's worth of ticks.
    for _ in 0..2 {
        let h = 0.5 * dt;
        rate += (wn * wn * wrap(eq - card) - 2.0 * CARD_DAMPING * wn * rate) * h;
        card += rate * h;
    }
    let card = card.rem_euclid(core::f64::consts::TAU);
    // Pitot icing: in cloud (saturated air) between 0 and -20 C the opening ices; the heat melts it; above freezing
    // it thaws.
    let freezing = x.temperature <= 273.15 && x.temperature >= 253.15;
    let cloud = x.moisture >= super::powerplant::saturation_ratio(x.temperature, x.pressure.max(1_000.0));
    let ice = if x.pitot_heat {
        i.pitot_ice - PITOT_MELT * dt
    } else if freezing && cloud {
        i.pitot_ice + PITOT_ICING * (x.airspeed / 50.0).max(0.0) * dt
    } else if x.temperature > 273.15 {
        i.pitot_ice - PITOT_THAW * dt
    } else {
        i.pitot_ice
    };
    Instruments { spin, ai_error: tilt, dg_error: dg, tc_spin, tc_rate, ball, compass: [card, rate], pitot_ice: ice.clamp(0.0, 1.0), ..*i }
}

/// What the instruments show for state `i` in motion `x`.
pub fn readout(i: &Instruments, x: &Sensed, model: &crate::wmm::Model) -> Readout {
    let shown = attitude_against(x, gyro_down(i.ai_error));
    // The spin axis lies along the card's zero line: true north less the card's error.
    let alpha = -i.dg_error;
    let level = dg_reading(x, alpha);
    let f = field(model, x);
    let rad = core::f64::consts::PI / 180.0;
    let k = 1.0 / (num::cos(TC_CALIBRATION_BANK) * num::cos(TC_CANT) * STANDARD_RATE);
    Readout {
        suction: suction(x),
        attitude: [shown[0] + x.attitude_knob * AI_KNOB, shown[1]],
        heading: level,
        turn: i.tc_rate * k,
        turn_flag: i.tc_spin < 0.5,
        ball: i.ball,
        compass: i.compass[0],
        variation: f.declination_deg * rad,
        dip: f.inclination_deg * rad,
    }
}

/// The static pressure the instruments see through the alternate source (the cabin), Pa.
pub fn cabin_static(static_true: f64, total_true: f64) -> f64 {
    static_true - CABIN_SUCTION * (total_true - static_true).max(0.0)
}

/// The share of the pitot's impact pressure that reaches the instrument with ice over the opening (drain open): all
/// of it below 80 % cover, none at full cover.
pub fn pitot_open(ice: f64) -> f64 {
    ((1.0 - ice) / 0.2).clamp(0.0, 1.0)
}

/// The instruments as they stand at a start: the compass card settled on its reading, the heading indicator set to
/// the magnetic heading (as a pilot sets it to the compass), the turn coordinator spinning if it has power; with the
/// engine stopped the vacuum gyros are at rest, the attitude gyro leaning on its stops.
pub fn at_start(i: &Instruments, x: &Sensed, model: &crate::wmm::Model, engine_running: bool) -> Instruments {
    let f = field(model, x);
    let eq = card_heading(x, [f.north, f.east, f.down]);
    let card = (eq + DEVIATION[0] + DEVIATION[1] * num::sin(eq) + DEVIATION[2] * num::cos(eq)).rem_euclid(core::f64::consts::TAU);
    let powered = x.tc_breaker && x.bus >= TC_DROPOUT;
    let (spin, ai_error) = if engine_running {
        (i.spin, i.ai_error)
    } else {
        let [_, _, heading] = true_attitude(x);
        let (sh, ch) = (num::sin(heading), num::cos(heading));
        (0.0, [AI_TUMBLE[0] * ch - AI_TUMBLE[1] * sh, AI_TUMBLE[0] * sh + AI_TUMBLE[1] * ch])
    };
    let dg_error = wrap(-f.declination_deg * core::f64::consts::PI / 180.0);
    Instruments { compass: [card, 0.0], tc_spin: if powered { 1.0 } else { 0.0 }, spin, ai_error, dg_error, ..*i }
}
