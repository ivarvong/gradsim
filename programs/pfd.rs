//! A primary flight display: attitude, airspeed, altitude, vertical speed, heading and the slip ball on one glass
//! instrument. It moves nothing. It shows what the aircraft's own sensors say, so a failed gyro or a blocked port is
//! wrong here too, and the bugs of whichever autopilot is flying.
mod gradsim;
use gradsim::*;

const DEG: f64 = std::f64::consts::PI / 180.0;
const SKY: i32 = 0x1c62b8;
const GROUND: i32 = 0x6b4423;
const WHITE: i32 = 0xffffff;
const DIM: i32 = 0xa9bac6;
const GLASS: i32 = 0x10161c;
const YELLOW: i32 = 0xffd21f;
const MAGENTA: i32 = 0xff4fd8;
const GREEN: i32 = 0x35d06a;
const RED: i32 = 0xff4545;

/// The picture is 400 by 320; the attitude's centre is here, and a degree of pitch is this high.
const X: f64 = 200.0;
const Y: f64 = 138.0;
const PER_DEGREE: f64 = 5.5;

program!((), step_once);

fn step_once(_: ()) -> ((), i32) {
    draw::frame(400.0, 320.0);
    attitude(read::attitude_pitch() / DEG, read::attitude_roll());
    speed_tape(read::indicated_airspeed() / KT);
    altitude_tape(read::altimeter_altitude() / FT, read::vsi() / FT * 60.0);
    heading_strip(read::heading_indicator() - read::magnetic_variation(), bus!("heading_bug") - read::magnetic_variation());
    slip(read::ball() / DEG);
    ((), 4)
}

fn attitude(pitch: f64, roll: f64) {
    draw::push();
    draw::clip(0.0, 0.0, 400.0, 276.0);
    draw::shift(X, Y);
    draw::turn(-roll);
    let horizon = pitch * PER_DEGREE;
    draw::color(SKY);
    draw::rect(-420.0, -900.0, 840.0, 900.0 + horizon);
    draw::color(GROUND);
    draw::rect(-420.0, horizon, 840.0, 900.0);
    draw::color(WHITE);
    draw::line(-420.0, horizon, 420.0, horizon, 1.5);
    draw::push();
    draw::clip(-70.0, -78.0, 140.0, 170.0);
    let first = ((pitch - 18.0) / 2.5).ceil() as i32;
    for k in first..first + 15 {
        let degrees = k as f64 * 2.5;
        let y = horizon - degrees * PER_DEGREE;
        let half = if k % 4 == 0 { 34.0 } else if k % 2 == 0 { 20.0 } else { 9.0 };
        if k != 0 {
            draw::line(-half, y, half, y, 1.4);
        }
        if k != 0 && k % 4 == 0 {
            draw::number(degrees.abs(), 0, 1, -half - 5.0, y, 10.0, 1);
            draw::number(degrees.abs(), 0, 1, half + 5.0, y, 10.0, -1);
        }
    }
    draw::pop();
    // The bank scale turns with the horizon; the pointer stays with the aircraft.
    draw::arc(0.0, 0.0, 104.0, -60.0 * DEG, 60.0 * DEG, 1.4);
    for degrees in [-60.0, -45.0, -30.0, -20.0, -10.0, 10.0, 20.0, 30.0, 45.0, 60.0f64] {
        draw::push();
        draw::turn(degrees * DEG);
        draw::line(0.0, -104.0, 0.0, if degrees.abs() % 30.0 == 0.0 { -115.0 } else { -110.0 }, 1.4);
        draw::pop();
    }
    draw::triangle(0.0, -104.0, -6.0, -114.0, 6.0, -114.0);
    draw::pop();
    draw::color(YELLOW);
    draw::triangle(X, Y - 103.0, X - 6.0, Y - 92.0, X + 6.0, Y - 92.0);
    draw::rect(X - 78.0, Y - 2.0, 34.0, 4.0);
    draw::rect(X + 44.0, Y - 2.0, 34.0, 4.0);
    draw::rect(X - 2.5, Y - 2.5, 5.0, 5.0);
}

/// The Cessna's speeds in knots: stall flaps down, stall flaps up, flaps' limit, rough air, never exceed.
fn speed_tape(kt: f64) {
    let y = |v: f64| Y - (v - kt) * 3.0;
    glass(8.0, 62.0);
    draw::clip(8.0, 24.0, 62.0, 228.0);
    for (color, from, to, wide) in [(WHITE, 33.0, 85.0, 3.0), (GREEN, 44.0, 127.0, 6.0), (YELLOW, 127.0, 158.0, 6.0), (RED, 158.0, 260.0, 6.0)] {
        let left = if color == WHITE { 60.0 } else { 64.0 };
        draw::color(color);
        draw::rect(left, y(to), wide, y(from) - y(to));
    }
    draw::color(WHITE);
    let first = (((kt - 40.0) / 10.0).ceil() as i32).max(0);
    for v in (first..first + 9).map(|k| k as f64 * 10.0) {
        draw::line(50.0, y(v), 58.0, y(v), 1.4);
        draw::number(v, 0, 1, 45.0, y(v), 12.0, 1);
    }
    draw::pop();
    readout(8.0, 50.0, kt.max(0.0), 0, 40.0);
    draw::color(DIM);
    draw::text("KT", 12.0, 14.0, 10.0, -1);
}

fn altitude_tape(ft: f64, fpm: f64) {
    let y = |h: f64| Y - (h - ft) * 0.3;
    glass(318.0, 60.0);
    draw::clip(318.0, 24.0, 60.0, 228.0);
    draw::color(WHITE);
    let first = ((ft - 380.0) / 100.0).ceil() as i32;
    for h in (first..first + 9).map(|k| k as f64 * 100.0) {
        draw::line(318.0, y(h), 326.0, y(h), 1.4);
        draw::number(h, 0, 1, 372.0, y(h), 12.0, 1);
    }
    draw::pop();
    readout(318.0, 60.0, (ft / 10.0).round() * 10.0, 0, 372.0);
    draw::color(DIM);
    draw::text("FT", 374.0, 14.0, 10.0, 1);
    // Vertical speed: a bar from the middle, 1,000 ft/min to 57 units.
    let bar = (fpm / 1000.0).clamp(-2.0, 2.0) * 57.0;
    draw::color(GLASS);
    draw::rect(381.0, 24.0, 12.0, 228.0);
    draw::color(DIM);
    for mark in [-2.0, -1.0, 0.0, 1.0, 2.0f64] {
        draw::line(381.0, Y - mark * 57.0, 385.0, Y - mark * 57.0, 1.2);
    }
    draw::color(GREEN);
    draw::rect(386.0, Y - bar.max(0.0), 6.0, bar.abs());
}

fn heading_strip(heading: f64, bug: f64) {
    let shown = (heading / DEG).rem_euclid(360.0);
    let x = |degrees: f64| X + degrees * 5.0;
    draw::color(GLASS);
    draw::rect(0.0, 276.0, 400.0, 44.0);
    draw::push();
    draw::clip(80.0, 276.0, 240.0, 44.0);
    draw::color(WHITE);
    let first = ((shown - 26.0) / 5.0).ceil() as i32;
    for k in first..first + 11 {
        let at = x(k as f64 * 5.0 - shown);
        let whole = k.rem_euclid(72);
        draw::line(at, 278.0, at, if k % 2 == 0 { 286.0 } else { 282.0 }, 1.4);
        match whole {
            0 => draw::text("N", at, 294.0, 13.0, 0),
            18 => draw::text("E", at, 294.0, 13.0, 0),
            36 => draw::text("S", at, 294.0, 13.0, 0),
            54 => draw::text("W", at, 294.0, 13.0, 0),
            _ if whole % 2 == 0 => draw::number(whole as f64 / 2.0, 0, 1, at, 294.0, 11.0, 0),
            _ => {}
        }
    }
    if bug.is_finite() {
        let at = x((turn(heading, bug) / DEG).clamp(-23.0, 23.0));
        draw::color(MAGENTA);
        draw::triangle(at, 285.0, at - 7.0, 277.0, at + 7.0, 277.0);
    }
    draw::pop();
    draw::color(YELLOW);
    draw::line(X, 276.0, X, 287.0, 2.0);
    draw::number(shown.round() % 360.0, 0, 3, X, 310.0, 15.0, 0);
}

/// The ball rides in its tube under the horizon: step on it.
fn slip(degrees: f64) {
    draw::color(GLASS);
    draw::rect(X - 36.0, 255.0, 72.0, 13.0);
    draw::color(WHITE);
    draw::circle(X + (degrees / 12.0).clamp(-1.0, 1.0) * 29.0, 261.5, 5.0);
    draw::color(DIM);
    draw::line(X - 7.0, 255.0, X - 7.0, 268.0, 1.2);
    draw::line(X + 7.0, 255.0, X + 7.0, 268.0, 1.2);
}

/// The dark strip a tape runs on; what follows is clipped to it until pop.
fn glass(x: f64, wide: f64) {
    draw::color(GLASS);
    draw::rect(x, 24.0, wide, 228.0);
    draw::push();
}

fn readout(x: f64, wide: f64, value: f64, decimals: i32, right: f64) {
    draw::color(0);
    draw::rect(x, Y - 12.0, wide, 24.0);
    draw::color(WHITE);
    draw::number(value, decimals, 1, right, Y, 17.0, 1);
}
