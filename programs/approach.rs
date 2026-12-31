//! Flies a final approach and lands, and does what the tower says. The pilot sets the airplane up on final and engages
//! it. It flies the published glide path to the nearest runway ahead, flares, brakes on the centreline, and lets go.
//! Told to go around, it goes around. It calls the tower itself, so it needs one, or a pilot who says "cleared to land".
mod gradsim;
use gradsim::*;

const EVERY: i32 = 4;
const DT: f64 = EVERY as f64 / 120.0;

#[derive(Clone, Copy, Default, PartialEq)]
enum Phase {
    #[default]
    Off,
    /// On the glide path; `cleared`: the tower has said so.
    Final { cleared: bool },
    Flare,
    Rollout,
    Around,
}

#[derive(Clone, Copy, Default)]
struct Approach {
    phase: Phase,
    runway: i32,
    /// The attitude and the power that hold the path and the speed, learnt as it flies.
    pitch: f64,
    power: f64,
}

/// Where the airplane is from the threshold, along the runway and right of it, and how high above it.
struct Sight {
    along: f64,
    across: f64,
    height: f64,
}

program!(Approach, fly_it);

fn fly_it(was: Approach) -> (Approach, i32) {
    let me = traffic::callsign(traffic::own());
    let heard = orders(&me);
    if read::engaged() == 0.0 {
        return (Approach::default(), EVERY);
    }
    let a = if was.phase == Phase::Off {
        match ahead() {
            Some(runway) if read::contacts() == 0.0 => {
                let sight = sight(runway);
                radio::say(&format!("Tower, {me}, {:.0} mile final, runway {}.", (-sight.along / 1852.0).max(1.0), number(runway)));
                Approach { phase: Phase::Final { cleared: false }, runway, pitch: read::pitch(), power: read::throttle() }
            }
            _ => {
                sim::note("Engage it in the air, lined up with a runway ahead.");
                sim::release();
                return (Approach::default(), EVERY);
            }
        }
    } else {
        was
    };
    let sight = sight(a.runway);
    let phase = match (a.phase, heard) {
        (Phase::Final { .. } | Phase::Flare, Some(Order::Around)) => {
            radio::say(&format!("{me}, going around."));
            Phase::Around
        }
        (Phase::Final { .. }, Some(Order::Land)) => {
            radio::say(&format!("{me}, cleared to land runway {}.", number(a.runway)));
            Phase::Final { cleared: true }
        }
        (Phase::Final { cleared: false }, _) if sight.height < 45.0 => {
            radio::say(&format!("{me}, no landing clearance, going around."));
            Phase::Around
        }
        (Phase::Final { cleared: true }, _) if read::agl() < 6.5 => Phase::Flare,
        (Phase::Flare, _) if read::contacts() >= 2.0 => Phase::Rollout,
        (phase, _) => phase,
    };
    let next = Approach { phase, ..a };
    (match phase {
        Phase::Off => next,
        Phase::Final { .. } => on_final(next, sight),
        Phase::Flare => flare(next, sight),
        Phase::Rollout => rollout(next, sight),
        Phase::Around => around(next),
    }, EVERY)
}

fn on_final(a: Approach, s: Sight) -> Approach {
    let slope = runway::glide_angle(a.runway).tan();
    let high = s.height - 1.2 - runway::crossing_height(a.runway) + s.along * slope;
    let sink = -read::ground_speed() * slope - (high * 0.12).clamp(-1.5, 1.5);
    let off = sink - read::vertical_speed();
    let pitch = (a.pitch + off * 0.004 * DT * 4.0).clamp(-0.12, 0.15);
    hold_pitch(pitch + off * 0.012);
    let slow = 65.0 * KT - read::indicated_airspeed();
    let power = (a.power + slow * 0.012 * DT).clamp(0.05, 0.9);
    fly::throttle((power + slow * 0.05).clamp(0.0, 1.0));
    fly::flaps(2.0);
    track(a.runway, s.across);
    Approach { pitch, power, ..a }
}

/// Close the throttle and raise the nose as the ground comes up, so that the sink dies with the speed.
fn flare(a: Approach, s: Sight) -> Approach {
    let wheels = (read::agl() - 1.2).max(0.0);
    let sink = -(0.35 + wheels * 0.33);
    let off = sink - read::vertical_speed();
    let pitch = (a.pitch + off * 0.05 * DT).clamp(-0.03, 0.13);
    hold_pitch(pitch + off * 0.02);
    fly::throttle((a.power * (wheels / 5.5)).clamp(0.0, 1.0));
    track(a.runway, s.across);
    Approach { pitch, ..a }
}

fn rollout(a: Approach, s: Sight) -> Approach {
    let line = runway::heading(a.runway) - (s.across * 0.01).clamp(-0.08, 0.08);
    fly::throttle(0.0);
    fly::roll(-read::roll());
    fly::pitch(0.0);
    fly::yaw((turn(read::heading(), line) * 3.0 - read::yaw_rate() * 1.5).clamp(-1.0, 1.0));
    let brakes = if read::ground_speed() < 22.0 { 0.45 } else { 0.0 };
    fly::brake_left(brakes);
    fly::brake_right(brakes);
    if read::ground_speed() < 0.3 {
        sim::note("Landed and stopped. You have the controls.");
        sim::release();
        return Approach::default();
    }
    a
}

/// Full power, the nose up, the flaps in when there is speed for it, on the runway's heading to 300 m and then it is the pilot's.
fn around(a: Approach) -> Approach {
    fly::throttle(1.0);
    fly::flaps(if read::indicated_airspeed() > 62.0 * KT { 0.0 } else { 1.0 });
    hold_pitch(((read::indicated_airspeed() - 68.0 * KT) * 0.02 + 0.1).clamp(0.0, 0.16));
    bank((turn(read::heading(), runway::heading(a.runway)) * 1.2).clamp(-0.3, 0.3));
    if read::altitude_msl() - runway::elevation(a.runway) > 300.0 {
        sim::note("Went around, climbing on the runway heading. You have the controls.");
        sim::release();
        return Approach::default();
    }
    a
}

fn hold_pitch(pitch: f64) {
    fly::pitch(((pitch - read::pitch()) * 4.0 - read::pitch_rate() * 1.2).clamp(-0.6, 0.8));
}

/// Bank to the track that brings the centreline back.
fn track(runway: i32, across: f64) {
    let want = runway::heading(runway) - (across * 0.004).clamp(-0.35, 0.35);
    bank((turn(read::ground_track(), want) * 1.4).clamp(-0.3, 0.3));
}

fn bank(bank: f64) {
    fly::roll(((bank - read::roll()) * 1.6 - read::roll_rate() * 0.5).clamp(-0.6, 0.6));
    fly::yaw((read::ball() * 1.5).clamp(-0.4, 0.4));
}

enum Order {
    Land,
    Around,
}

/// What the tower has told this airplane since the last look. The last order counts.
fn orders(me: &str) -> Option<Order> {
    std::iter::from_fn(radio::hear).filter(|line| line.starts_with(me)).filter_map(|line| match () {
        _ if line.contains("go around") => Some(Order::Around),
        _ if line.contains("cleared to land") => Some(Order::Land),
        _ => None,
    }).last()
}

/// The runway this airplane is lined up with: ahead within ten kilometres, the nearest to its nose.
fn ahead() -> Option<i32> {
    let angle = |row: i32| {
        let s = sight(row);
        (turn(read::ground_track(), runway::heading(row)).abs() + (s.across / s.along).abs(), s.along)
    };
    (0..runway::count()).filter(|row| angle(*row).1 < -300.0 && angle(*row).1 > -10_000.0 && angle(*row).0 < 0.5).min_by(|a, b| angle(*a).0.total_cmp(&angle(*b).0))
}

fn sight(runway: i32) -> Sight {
    let (north, east) = offset(runway::lat(runway), runway::lon(runway), read::lat(), read::lon());
    let (s, c) = runway::heading(runway).sin_cos();
    Sight { along: north * c + east * s, across: east * c - north * s, height: read::altitude_msl() - runway::elevation(runway) }
}

fn number(runway: i32) -> String {
    runway::name(runway).split(' ').nth(1).unwrap_or("").to_string()
}
