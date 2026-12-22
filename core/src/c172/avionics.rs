//! The avionics: the two nav receivers as the panel tunes and powers them, and a two-axis autopilot.
//!
//! Receivers (`crate::nav` gives the signal in space): a VOR is received within radio line of sight (AIM 1-1-8:
//! reception is line of sight; 1.23 sqrt(h ft) nm to the horizon from each end) and inside its standard service volume
//! (130 nm high altitude class, the largest); a localizer within its service volume (AIM 1-1-9: 18 nm within 10
//! degrees of the course, 10 nm within 35), a glideslope within 10 nm and 8 degrees of the localizer course (AIM 1-1-9).
//! Outside these, or without power, the flag shows.
//!
//! Autopilot: original code, a rate-based two-axis design of the kind fitted to light aircraft (the roll axis
//! senses turn rate through the turn coordinator's canted gyro, so it fails with it; the pitch axis senses static
//! pressure). Lateral modes ROL (zero turn rate), HDG (the heading bug, on the heading indicator), NAV (NAV 1's
//! needle), APR (NAV 1's localizer, and its glideslope once captured); vertical modes VS (the selected vertical
//! speed) and ALT (the altitude held when ALT was selected). Servos drive the ailerons and elevator with limited
//! authority and rate; the pitch servo's sustained load runs the trim (auto-trim). It disconnects without power, its
//! breaker or the turn coordinator, and when the switch is off; the trim stays where the servo left it.
//!
//! Gains and limits are CHOSEN for this airframe (tuned in tests/c172_avionics.rs), not from any product's data.
use super::panel::{id, Panel};
use crate::nav;
use crate::num;

/// Feet per metre and the knot.
const FT: f64 = 0.3048;
const NM: f64 = 1852.0;
const DEG: f64 = core::f64::consts::PI / 180.0;

/// The largest VOR standard service volume, m (AIM 1-1-8, high altitude class, above 18,000 ft).
pub const VOR_RANGE: f64 = 130.0 * NM;
/// Localizer service volume (AIM 1-1-9): 18 nm within 10 deg of the course, 10 nm within 35 deg; glideslope 10 nm
/// within 8 deg.
pub const LOC_NEAR: (f64, f64) = (18.0 * NM, 10.0);
pub const LOC_WIDE: (f64, f64) = (10.0 * NM, 35.0);
pub const GS_VOLUME: (f64, f64) = (10.0 * NM, 8.0);
/// The VOR antenna's height above its ground, m. ESTIMATE.
pub const VOR_ANTENNA: f64 = 5.0;

/// Radio line of sight between heights above the ground at each end, m (AIM's 1.23 sqrt(h ft) nm each end).
pub fn line_of_sight(h1: f64, h2: f64) -> f64 {
    1.23 * (num::sqrt((h1 / FT).max(0.0)) + num::sqrt((h2 / FT).max(0.0))) * NM
}

/// A nav receiver's indication.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Receiver {
    /// The CDI needle, -1..1, positive: fly right; and its flag (0 TO, 1 FROM, 2 OFF).
    pub needle: f64,
    pub flag: u8,
    /// Whether a localizer is tuned; the glideslope needle (-1..1, positive: above the path, fly down) and whether
    /// it is valid.
    pub localizer: bool,
    pub glideslope: f64,
    pub glideslope_valid: bool,
    /// The course the needle is against, degrees magnetic: the OBS for a VOR, the localizer's inbound course.
    pub course: f64,
    /// The tuned approach's glide path angle, deg (0 for a VOR).
    pub glide: f64,
}

impl Receiver {
    pub const OFF: Receiver =
        Receiver { needle: 0.0, flag: 2, localizer: false, glideslope: 0.0, glideslope_valid: false, course: 0.0, glide: 0.0 };
}

/// Where the receiver is: latitude, longitude (deg), altitude above mean sea level (m), height above the ground (m),
/// the magnetic variation here (deg, east positive).
#[derive(Clone, Copy, Debug)]
pub struct Position {
    pub lat: f64,
    pub lon: f64,
    pub altitude: f64,
    pub height: f64,
    pub variation: f64,
}

/// Whether `mhz` is a localizer channel: 108.10 to 111.95 with an odd tenths digit.
pub fn is_localizer(mhz: f64) -> bool {
    let tenths = (mhz * 10.0 + 0.5).floor() as i64;
    (1081..=1119).contains(&tenths) && tenths % 2 == 1
}

/// NAV `k` (0 or 1) as tuned on the panel, powered or not.
pub fn receiver(panel: &Panel, k: usize, powered: bool, at: &Position) -> Receiver {
    let (freq, obs) = if k == 0 { (id::NAV1_ACTIVE, id::OBS1) } else { (id::NAV2_ACTIVE, id::OBS2) };
    let mhz = panel.get(freq) as f64 / 1000.0;
    let obs = panel.get(obs) as f64;
    if !powered {
        return Receiver { course: obs, ..Receiver::OFF };
    }
    if is_localizer(mhz) {
        let Some((ap, r)) = nav::ils_on(mhz, at.lat, at.lon, at.altitude) else {
            return Receiver { localizer: true, course: obs, ..Receiver::OFF };
        };
        // Angle off the course, seen from the localizer antenna.
        let (n, e) = nav::offset_from(ap.localizer_lat, ap.localizer_lon, at.lat, at.lon);
        let bearing = num::atan2(e, n) / DEG;
        let off = wrap_signed(bearing - (ap.inbound_true + 180.0)).abs();
        let range = num::sqrt(n * n + e * e);
        let in_volume = r.localizer_valid && ((off <= LOC_NEAR.1 && range <= LOC_NEAR.0) || (off <= LOC_WIDE.1 && range <= LOC_WIDE.0));
        let sight = range <= line_of_sight(at.height, VOR_ANTENNA);
        let gs = in_volume && sight && r.glideslope_valid && off <= GS_VOLUME.1 && range <= GS_VOLUME.0;
        let course = wrap360(ap.inbound_true - at.variation);
        if !(in_volume && sight) {
            return Receiver { localizer: true, course, glide: ap.glide_deg, ..Receiver::OFF };
        }
        return Receiver {
            needle: r.localizer,
            flag: 1,
            localizer: true,
            glideslope: if gs { r.glideslope } else { 0.0 },
            glideslope_valid: gs,
            course,
            glide: ap.glide_deg,
        };
    }
    let Some(station) = nav::vor_on(mhz) else {
        return Receiver { course: obs, ..Receiver::OFF };
    };
    let r = nav::vor(station, at.lat, at.lon, at.altitude, obs);
    let station_height = VOR_ANTENNA;
    let in_range = r.distance_m <= VOR_RANGE.min(line_of_sight(at.height, station_height));
    let flag = match (in_range, r.flag) {
        (false, _) | (_, nav::Flag::Off) => 2,
        (true, nav::Flag::To) => 0,
        (true, nav::Flag::From) => 1,
    };
    Receiver { needle: if flag == 2 { 0.0 } else { r.needle }, flag, course: obs, ..Receiver::OFF }
}

fn wrap360(d: f64) -> f64 {
    d.rem_euclid(360.0)
}
fn wrap_signed(d: f64) -> f64 {
    let w = wrap360(d);
    if w > 180.0 {
        w - 360.0
    } else {
        w
    }
}

/// Lateral modes (the `ap_lateral` dial).
pub const ROL: i32 = 0;
pub const HDG: i32 = 1;
pub const NAV: i32 = 2;
pub const APR: i32 = 3;
/// Vertical modes (the `ap_vertical` dial).
pub const VS: i32 = 0;
pub const ALT: i32 = 1;

/// Servo authority (share of full control travel) and rate (travel per second): roll, pitch. CHOSEN.
pub const AUTHORITY: [f64; 2] = [0.3, 0.35];
pub const SERVO_RATE: [f64; 2] = [0.25, 0.2];
/// Bank-free turn rate limit (standard rate), rad/s, and the heading loop's gain, 1/s (standard rate at 30 deg off).
pub const MAX_RATE: f64 = 3.0 * DEG;
pub const HEADING_GAIN: f64 = 0.1;
/// The roll loop on the sensed turn rate: proportional (per rad/s) and integral (per rad) gains. CHOSEN.
pub const RATE_P: f64 = 4.0;
pub const RATE_I: f64 = 0.6;
/// NAV and APR: the intercept angle per full-scale needle (deg) and its limit (deg); the needle's integral gain
/// (deg per full-scale second) for a crosswind. CHOSEN.
pub const INTERCEPT: f64 = 45.0;
pub const INTERCEPT_MAX: f64 = 45.0;
pub const NAV_I: f64 = 0.5;
/// The glideslope captures when the needle comes within this share of full scale of the centre. CHOSEN.
pub const GS_CAPTURE: f64 = 0.15;
/// ALT: the vertical speed per metre off (1/s) and its limit (m/s, 500 ft/min). CHOSEN.
pub const ALT_GAIN: f64 = 0.08;
pub const ALT_RATE: f64 = 500.0 * FT / 60.0;
/// The pitch loop on vertical speed: proportional (per m/s) and integral (per m) gains. CHOSEN.
/// Keep the loop below the short-period pitch response so trim can unload the servo without hunting.
pub const VS_P: f64 = 0.018;
pub const VS_I: f64 = 0.004;
/// The glideslope: vertical speed per full-scale needle, m/s. CHOSEN.
pub const GS_GAIN: f64 = 3.0;
/// A runaway trim's rate, share of full trim per second. CHOSEN (full nose down in about 20 s).
pub const RUNAWAY_RATE: f64 = 0.05;
/// Auto-trim: the trim's rate per unit of pitch servo held, 1/s. CHOSEN (a few seconds to unload the servo).
pub const TRIM_GAIN: f64 = 0.15;

/// The autopilot's state; all zero when it has never been engaged.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Autopilot {
    /// Engaged (1) or not (0).
    pub engaged: f64,
    /// Servo positions, roll and pitch, as shares of full travel added to the pilot's.
    pub servo: [f64; 2],
    /// Integrators: roll (rad of turn), pitch (m of altitude), the nav needle (deg s).
    pub integral: [f64; 3],
    /// The trim the auto-trim has run in, added to the pilot's trim; stays after disconnect.
    pub trim: f64,
    /// The altitude held in ALT, m (pressure altitude); the vertical mode last tick + 1 (0: not engaged), so a change
    /// to ALT captures; whether the glideslope is captured.
    pub held: f64,
    pub vertical: f64,
    pub glideslope: f64,
}

impl Autopilot {
    pub const WORDS: usize = 10;
    pub fn words(&self) -> [u64; Self::WORDS] {
        [
            self.engaged,
            self.servo[0],
            self.servo[1],
            self.integral[0],
            self.integral[1],
            self.integral[2],
            self.trim,
            self.held,
            self.vertical,
            self.glideslope,
        ]
        .map(f64::to_bits)
    }
    pub fn from_words(w: &[u64; Self::WORDS]) -> Autopilot {
        let f = w.map(f64::from_bits);
        Autopilot {
            engaged: f[0],
            servo: [f[1], f[2]],
            integral: [f[3], f[4], f[5]],
            trim: f[6],
            held: f[7],
            vertical: f[8],
            glideslope: f[9],
        }
    }

    /// The pilot's continuous inputs with the servos and auto-trim added (none added when there is nothing to add,
    /// so a flight that never engages it is bit-identical).
    pub fn apply(&self, u: &crate::controls::Inputs) -> crate::controls::Inputs {
        if self.servo == [0.0; 2] && self.trim == 0.0 {
            return *u;
        }
        crate::controls::Inputs {
            roll: (u.roll + self.servo[0]).clamp(-1.0, 1.0),
            pitch: (u.pitch + self.servo[1]).clamp(-1.0, 1.0),
            trim: (u.trim + self.trim).clamp(-1.0, 1.0),
            ..*u
        }
    }
}

/// What the autopilot senses.
#[derive(Clone, Copy, Debug)]
pub struct Sensed {
    /// Powered (its breaker, the avionics bus) and the turn coordinator running (its flag down).
    pub powered: bool,
    pub turn_gyro: bool,
    /// The turn coordinator's sensed rate, rad/s (right positive); the heading indicator, deg.
    pub turn_rate: f64,
    pub heading: f64,
    /// Pressure altitude (m) from the static source, now and a tick ago.
    pub altitude: f64,
    pub last_altitude: f64,
    /// Ground speed, m/s (for the glideslope's descent rate).
    pub ground_speed: f64,
    pub nav1: Receiver,
}

/// The autopilot after a tick of `dt` s.
pub fn advance(a: &Autopilot, panel: &Panel, x: &Sensed, dt: f64) -> Autopilot {
    let engage = panel.on(id::AUTOPILOT) && panel.on(id::CB_AUTOPILOT) && x.powered && x.turn_gyro;
    if !engage {
        // Disconnected: the servos release; the trim stays where it was run.
        return Autopilot { trim: a.trim, ..Autopilot::default() };
    }
    let lateral = panel.get(id::AP_LATERAL);
    let vertical = panel.get(id::AP_VERTICAL);
    // Lateral: the turn rate wanted.
    let mut integral = a.integral;
    let rate = match lateral {
        HDG => HEADING_GAIN * wrap_signed(panel.get(id::HEADING_BUG) as f64 - x.heading) * DEG,
        NAV | APR if x.nav1.flag != 2 => {
            // The needle in degrees of course (a VOR's 10 deg full scale; a localizer's needle as if the same).
            let off = x.nav1.needle;
            integral[2] = (integral[2] + off * dt).clamp(-60.0, 60.0);
            let intercept = (INTERCEPT * off + NAV_I * integral[2]).clamp(-INTERCEPT_MAX, INTERCEPT_MAX);
            // Flying TO a VOR the needle's sense is the course's; FROM too (the receiver folds it).
            let want = x.nav1.course + intercept;
            HEADING_GAIN * wrap_signed(want - x.heading) * DEG
        }
        _ => 0.0,
    }
    .clamp(-MAX_RATE, MAX_RATE);
    let rate_error = rate - x.turn_rate;
    integral[0] = (integral[0] + rate_error * dt).clamp(-0.3, 0.3);
    let roll = (RATE_P * rate_error + RATE_I * integral[0]).clamp(-AUTHORITY[0], AUTHORITY[0]);
    // Vertical: the vertical speed wanted.
    let climb = if dt > 0.0 { (x.altitude - x.last_altitude) / dt } else { 0.0 };
    let captured = vertical == ALT && a.vertical != (ALT + 1) as f64;
    let held = if captured { x.altitude } else { a.held };
    let gs = x.nav1.glideslope_valid && lateral == APR;
    let glideslope = gs && (a.glideslope != 0.0 || x.nav1.glideslope.abs() <= GS_CAPTURE);
    let want = if glideslope {
        // The path's descent at this ground speed (the tuned approach's angle: Beale 15's is 2.75 deg), and the needle
        // (positive: above, so descend more).
        let g = x.nav1.glide * DEG;
        -x.ground_speed * num::sin(g) / num::cos(g) - GS_GAIN * x.nav1.glideslope
    } else if vertical == ALT {
        (ALT_GAIN * (held - x.altitude)).clamp(-ALT_RATE, ALT_RATE)
    } else {
        panel.get(id::AP_VS) as f64 * FT / 60.0
    };
    let vs_error = want - climb;
    // A fresh engagement starts its integrator where the elevator already is.
    integral[1] = (integral[1] + vs_error * dt).clamp(-AUTHORITY[1] / VS_I, AUTHORITY[1] / VS_I);
    let pitch = (VS_P * vs_error + VS_I * integral[1]).clamp(-AUTHORITY[1], AUTHORITY[1]);
    // The servos move at their rates.
    let step = |from: f64, to: f64, rate: f64| from + (to - from).clamp(-rate * dt, rate * dt);
    let servo = [step(a.servo[0], roll, SERVO_RATE[0]), step(a.servo[1], pitch, SERVO_RATE[1])];
    // Auto-trim runs the trim to unload the pitch servo; the integrator gives back what the trim takes.
    let dtrim = TRIM_GAIN * servo[1] * dt;
    integral[1] -= dtrim / VS_I;
    let trim = (a.trim + dtrim).clamp(-1.0, 1.0);
    Autopilot { engaged: 1.0, servo, integral, trim, held, vertical: (vertical + 1) as f64, glideslope: if glideslope { 1.0 } else { 0.0 } }
}
