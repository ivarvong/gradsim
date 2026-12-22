//! Shared helpers for the headless tests.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
#![allow(dead_code)]
use simcore::c172::aero::Flow;
use simcore::c172::{self, State, C172};
use simcore::controls::Controls;
use simcore::earth::Earth;
use simcore::env::Geodetic;
use simcore::frames::{v, Body, V};
use simcore::num::Angle;
use simcore::snapshot::{observe, Provenance, Snapshot};
use simcore::time::Dt;
use simcore::world::{Anchor, Spawn};

pub const KT: f64 = 0.514_444;
pub const FT: f64 = 0.3048;
pub const HZ: u32 = 120;
pub const RHO: f64 = 1.225;
pub const G: f64 = 9.798;
pub const LB: f64 = 0.453_592_37;
/// Reference geometry used to nondimensionalise (JSBSim c172p metrics).
pub const S: f64 = 16.17;
pub const B: f64 = 10.91;
pub const C: f64 = 1.494;

/// First Flight Airport (lat, lon), the reference place; its level ground is 3.54 m above the ellipsoid.
pub const KFFA: (f64, f64) = (36.013_615, -75.672_877_6);

/// Level ground at First Flight Airport: the reference world for aerodynamics and performance.
pub fn kffa() -> (Earth, Anchor) {
    let env = Earth::level(3.54);
    let at = Geodetic::parse(KFFA.0, KFFA.1).unwrap();
    let anchor = Anchor::on_ground(&env, at, Angle::from_degrees(15.0));
    (env, anchor)
}

/// A plane of ground rising to the north at `grade` (rise over run), as a terrain tile around `at`.
pub fn sloped_tile(at: (f64, f64), grade: f64) -> simcore::terrain::Tile {
    let step = 0.01_f64;
    let (south, west) = (at.0 - step / 2.0, at.1 - step / 2.0);
    // Metres along the meridian for `step` degrees at this latitude (WGS-84).
    let (a, e2) = (6_378_137.0_f64, 0.006_694_379_990_14_f64);
    let s = at.0.to_radians().sin();
    let north_m = a * (1.0 - e2) / (1.0 - e2 * s * s).powf(1.5) * step.to_radians();
    let rise = grade * north_m;
    let scale = 0.001;
    let raw = (rise / scale).round() as u16;
    let mut body = Vec::new();
    body.extend_from_slice(b"SIMTILE1");
    body.extend_from_slice(&2u32.to_le_bytes());
    body.extend_from_slice(&2u32.to_le_bytes());
    for x in [south, west, step, scale, 100.0] {
        body.extend_from_slice(&x.to_le_bytes());
    }
    body.extend_from_slice(&2u32.to_le_bytes());
    body.extend_from_slice(&2u32.to_le_bytes());
    for _ in 0..4 {
        body.extend_from_slice(&0.0f32.to_le_bytes());
    }
    // Row-major from the south-west corner: the south row low, the north row high.
    for h in [0u16, 0, raw, raw] {
        body.extend_from_slice(&h.to_le_bytes());
    }
    let print = body.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3));
    body.extend_from_slice(&print.to_le_bytes());
    simcore::terrain::Tile::parse(&body).expect("the slope tile parses")
}

/// The baked terrain tile around Westchester County Airport (run bake/bake.py to produce it).
pub fn hpn_tile() -> simcore::terrain::Tile {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/world");
    let path = std::fs::read_dir(&dir)
        .expect("web/world is missing: run bake/bake.py")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.to_string_lossy().ends_with(".simtile.bin"))
        .expect("no terrain tile in web/world");
    simcore::terrain::Tile::parse(&std::fs::read(path).unwrap()).expect("baked tile should parse")
}

pub fn dt() -> Dt {
    Dt::from_hz(HZ).unwrap()
}

pub fn look(veh: &C172, env: &Earth, anchor: &Anchor, s: &State) -> Snapshot {
    observe(veh, env, anchor, dt(), s, &Controls::NEUTRAL, Provenance::Integrated)
}

/// Fly `seconds` under a control law that sees the current snapshot.
pub fn fly(veh: &C172, env: &Earth, anchor: &Anchor, mut s: State, seconds: f64, law: impl Fn(&Snapshot) -> Controls) -> State {
    for _ in 0..(seconds * HZ as f64) as u64 {
        let u = law(&look(veh, env, anchor, &s));
        s = c172::step(veh, env, &s, &u, dt()).unwrap();
    }
    s
}

pub fn analog(pitch: f64, roll: f64, yaw: f64, throttle: f64) -> Controls {
    Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap()
}

/// Aerodynamic coefficients of the airframe alone (surfaces and fuselage) in a prescribed flow.
#[derive(Clone, Copy, Debug)]
pub struct Coeffs {
    pub lift: f64,
    pub drag: f64,
    pub side: f64,
    pub roll: f64,
    pub pitch: f64,
    pub yaw: f64,
}

pub fn coeffs(veh: &C172, speed: f64, alpha: f64, beta: f64, omega: V<Body>, u: &Controls) -> Coeffs {
    let flow = Flow {
        density: RHO,
        velocity: v(speed * alpha.cos() * beta.cos(), speed * beta.sin(), speed * alpha.sin() * beta.cos()),
        omega,
        up: v(0.0, 0.0, -1.0),
        shear: V::ZERO,
        gust_gradient: [0.0; 3],
        height: 1.0e6,
        slipstream: None,
    };
    let (w, _, _) = veh.airframe_wrench(&flow, u, [0.0; 2]);
    let q = 0.5 * RHO * speed * speed;
    Coeffs {
        lift: (-w.force.z * alpha.cos() + w.force.x * alpha.sin()) / (q * S),
        drag: (-w.force.x * alpha.cos() - w.force.z * alpha.sin()) / (q * S),
        side: w.force.y / (q * S),
        roll: w.moment.x / (q * S * B),
        pitch: w.moment.y / (q * S * C),
        yaw: w.moment.z / (q * S * B),
    }
}

pub fn clean(veh: &C172, speed: f64, alpha: f64) -> Coeffs {
    coeffs(veh, speed, alpha, 0.0, V::ZERO, &Controls::NEUTRAL)
}

/// Stability and control derivatives by central difference about a flight condition.
pub struct Derivatives {
    pub lift_alpha: f64,
    pub pitch_alpha: f64,
    pub pitch_q: f64,
    pub pitch_elevator: f64,
    pub side_beta: f64,
    pub roll_beta: f64,
    pub yaw_beta: f64,
    pub roll_p: f64,
    pub yaw_p: f64,
    pub roll_r: f64,
    pub yaw_r: f64,
    pub roll_aileron: f64,
    pub yaw_aileron: f64,
    pub yaw_rudder: f64,
}

pub fn derivatives(veh: &C172, speed: f64, alpha: f64) -> Derivatives {
    let n = Controls::NEUTRAL;
    let d = 0.01;
    let at = |a: f64, b: f64, o: V<Body>, u: &Controls| coeffs(veh, speed, a, b, o, u);
    let diff = |hi: Coeffs, lo: Coeffs, pick: fn(&Coeffs) -> f64, span: f64| (pick(&hi) - pick(&lo)) / span;
    let (a_hi, a_lo) = (at(alpha + d, 0.0, V::ZERO, &n), at(alpha - d, 0.0, V::ZERO, &n));
    let (b_hi, b_lo) = (at(alpha, d, V::ZERO, &n), at(alpha, -d, V::ZERO, &n));
    // Rates: perturb by a nondimensional rate of +-d.
    let (p, q, r) = (2.0 * speed * d / B, 2.0 * speed * d / C, 2.0 * speed * d / B);
    let (p_hi, p_lo) = (at(alpha, 0.0, v(p, 0.0, 0.0), &n), at(alpha, 0.0, v(-p, 0.0, 0.0), &n));
    let (q_hi, q_lo) = (at(alpha, 0.0, v(0.0, q, 0.0), &n), at(alpha, 0.0, v(0.0, -q, 0.0), &n));
    let (r_hi, r_lo) = (at(alpha, 0.0, v(0.0, 0.0, r), &n), at(alpha, 0.0, v(0.0, 0.0, -r), &n));
    // Controls: +-0.1 of full travel, reported per unit of full control.
    let ctl = |p: f64, r: f64, y: f64| at(alpha, 0.0, V::ZERO, &analog(p, r, y, 0.0));
    Derivatives {
        lift_alpha: diff(a_hi, a_lo, |c| c.lift, 2.0 * d),
        pitch_alpha: diff(a_hi, a_lo, |c| c.pitch, 2.0 * d),
        pitch_q: diff(q_hi, q_lo, |c| c.pitch, 2.0 * d),
        pitch_elevator: diff(ctl(0.1, 0.0, 0.0), ctl(-0.1, 0.0, 0.0), |c| c.pitch, 0.2),
        side_beta: diff(b_hi, b_lo, |c| c.side, 2.0 * d),
        roll_beta: diff(b_hi, b_lo, |c| c.roll, 2.0 * d),
        yaw_beta: diff(b_hi, b_lo, |c| c.yaw, 2.0 * d),
        roll_p: diff(p_hi, p_lo, |c| c.roll, 2.0 * d),
        yaw_p: diff(p_hi, p_lo, |c| c.yaw, 2.0 * d),
        roll_r: diff(r_hi, r_lo, |c| c.roll, 2.0 * d),
        yaw_r: diff(r_hi, r_lo, |c| c.yaw, 2.0 * d),
        roll_aileron: diff(ctl(0.0, 0.1, 0.0), ctl(0.0, -0.1, 0.0), |c| c.roll, 0.2),
        yaw_aileron: diff(ctl(0.0, 0.1, 0.0), ctl(0.0, -0.1, 0.0), |c| c.yaw, 0.2),
        yaw_rudder: diff(ctl(0.0, 0.0, 0.1), ctl(0.0, 0.0, -0.1), |c| c.yaw, 0.2),
    }
}

/// Largest lift coefficient the clean airframe reaches, and the body angle of attack where it does.
pub fn cl_max(veh: &C172) -> (f64, f64) {
    (0..300).map(|i| i as f64 * 0.001).map(|a| (clean(veh, 30.0, a).lift, a)).fold((0.0, 0.0), |b, x| if x.0 > b.0 { x } else { b })
}

/// Body angle of attack and pitch control for unaccelerated level flight at `speed`, by bisection.
pub fn level_trim(veh: &C172, speed: f64, mass: f64) -> (f64, f64) {
    let weight = mass * G;
    let q = 0.5 * RHO * speed * speed;
    let pitch_for = |alpha: f64| {
        let (mut lo, mut hi) = (-1.0, 1.0);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            // More nose-up control gives more nose-up moment.
            if coeffs(veh, speed, alpha, 0.0, V::ZERO, &analog(mid, 0.0, 0.0, 0.0)).pitch > 0.0 {
                hi = mid
            } else {
                lo = mid
            }
        }
        0.5 * (lo + hi)
    };
    let (mut lo, mut hi) = (-0.1, 0.3);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        let c = coeffs(veh, speed, mid, 0.0, V::ZERO, &analog(pitch_for(mid), 0.0, 0.0, 0.0));
        if c.lift * q * S > weight {
            hi = mid
        } else {
            lo = mid
        }
    }
    let alpha = 0.5 * (lo + hi);
    (alpha, pitch_for(alpha))
}

pub fn vehicle() -> C172 {
    C172::build().expect("the C172's data files parse")
}

/// The state at tick zero.
pub fn spawn(veh: &C172, env: &Earth, anchor: &Anchor, how: Spawn) -> State {
    c172::spawn(veh, env, anchor, how, &simcore::c172::scenario::Scenario::default())
}

/// The state at tick zero with the engine stopped (for tests of the airframe at rest).
pub fn spawn_stopped(veh: &C172, env: &Earth, anchor: &Anchor, how: Spawn) -> State {
    let scenario = simcore::c172::scenario::Scenario::parse("engine stopped").unwrap();
    c172::spawn(veh, env, anchor, how, &scenario)
}

/// One tick with the given controls.
pub fn step(veh: &C172, env: &Earth, s: &State, u: &Controls) -> State {
    c172::step(veh, env, s, u, dt()).unwrap()
}

/// A pilot's feet and hands for straight flight: aileron to hold the wings level and rudder to centre the ball
/// (zero sideslip), as the handbook's performance figures are flown. On the ground the rudder holds the heading.
pub fn level(s: &Snapshot) -> (f64, f64) {
    let roll = (-s.roll.radians() * 2.0 - s.body_rate[0] * 0.5).clamp(-0.6, 0.6);
    // On the ground a steady left-turning moment (torque, P-factor, slipstream) is balanced by rudder.
    // Rate feedback alone leaves a residual rate, and the heading walks off the runway; the along-track
    // distance then under-reads the roll. The gain is high so that residual is a fraction of a degree
    // per second. In the air the feet centre the ball, as before.
    let yaw = if s.contacts > 0 {
        (-s.body_rate[2] * 12.0).clamp(-1.0, 1.0)
    } else {
        (s.beta.radians() * 4.0 - s.body_rate[2] * 1.0).clamp(-1.0, 1.0)
    };
    (roll, yaw)
}

/// Trim before measuring instruments in cruise. With the measured stabilizer
/// incidence, zero elevator and zero trim at 100 kt pitch the C172 into a stall.
pub fn cruise_trim(veh: &C172, env: &Earth, s: &State) -> (State, Controls) {
    use simcore::c172::trim::{trim, Condition};
    let t = trim(veh, env, s, &Controls::NEUTRAL, &Condition::level(100.0 * KT), dt()).unwrap();
    (t.state, t.controls)
}

/// A validation flight on tape: where and how it started, and every control the test held, tick for tick, so the
/// validation page can fly it again in a visitor's browser on the shipped WebAssembly core and read the same
/// numbers (`web/validation/fly.js`). Recording does not touch the flight: `advance` is the session's own.
/// Written to `out/validation/flights/<name>.json`; `scripts/validation.mjs` copies the ones a row names.
pub struct Tape {
    name: String,
    setup: String,
    /// Runs of ticks under one set of wire controls.
    rows: Vec<(u64, [i32; simcore::controls::COUNT])>,
    readings: Vec<String>,
    /// False when the start cannot be said in the page's terms (a scenario struct that is not its own text).
    on: bool,
    /// The session's tick when the first control was held (its spawn), and the final tick and fingerprint.
    start: Option<u64>,
    end: Option<(u64, u64)>,
}

/// One term of a reading: `field@tick * mul / div` (snapshot field names as the wire schema has them).
pub struct Term<'a> {
    pub field: &'a str,
    pub tick: u64,
    pub mul: f64,
    pub div: f64,
}

impl Tape {
    /// A C172 started by `Session::c172` over level ground at `elevation` m, at `at` (lat, lon), heading in degrees,
    /// parked (`airborne` None) or airborne (height m, speed m/s), with `scenario`.
    pub fn c172_level(
        name: &str,
        elevation: f64,
        at: (f64, f64),
        heading: f64,
        airborne: Option<(f64, f64)>,
        scenario: &simcore::c172::scenario::Scenario,
    ) -> Tape {
        let text = scenario.text.join("\n");
        let on = simcore::c172::scenario::Scenario::parse(&text).is_ok_and(|s| s == *scenario);
        let spawn = match airborne {
            Some((h, v)) => format!("{{\"kind\":\"airborne\",\"height\":{h:?},\"speed\":{v:?}}}"),
            None => "{\"kind\":\"parked\"}".to_string(),
        };
        let setup = format!(
            "\"vehicle\":\"c172\",\"hz\":{HZ},\"terrain\":{{\"kind\":\"level\",\"elevation\":{elevation:?}}},\"at\":{{\"lat\":{:?},\"lon\":{:?},\"heading\":{heading:?}}},\"spawn\":{spawn},\"scenario\":{}",
            at.0,
            at.1,
            json_string(&text)
        );
        Tape { name: name.to_string(), setup, rows: Vec::new(), readings: Vec::new(), on, start: None, end: None }
    }

    /// Advance the session and note the controls.
    pub fn advance(&mut self, session: &mut simcore::session::Session, u: &Controls, ticks: u64) {
        self.start.get_or_insert(session.tick().0);
        session.advance(u, ticks).unwrap();
        let wire = u.wire();
        match self.rows.last_mut() {
            Some((n, last)) if *last == wire => *n += ticks,
            _ => self.rows.push((ticks, wire)),
        }
    }

    /// Note how the test computed one row's measured value from the flight: the sum of the terms, or with `op`
    /// "hypot" the root of the sum of their squares. The test's own value goes with it, so the page can show both
    /// and the node suite can check the page's arithmetic is the test's.
    pub fn reading(&mut self, item: &str, value: f64, op: &str, terms: &[Term]) {
        let terms: Vec<String> = terms
            .iter()
            .map(|t| format!("{{\"field\":{},\"tick\":{},\"mul\":{:?},\"div\":{:?}}}", json_string(t.field), t.tick, t.mul, t.div))
            .collect();
        self.readings.push(format!(
            "{{\"item\":{},\"value\":{},\"op\":{},\"terms\":[{}]}}",
            json_string(item),
            if value.is_finite() { format!("{value:?}") } else { "null".to_string() },
            json_string(op),
            terms.join(",")
        ));
    }

    /// The flight is over: keep its final tick and fingerprint.
    pub fn finish(&mut self, session: &simcore::session::Session) {
        self.end = Some((session.tick().0, session.fingerprint()));
    }

    /// The session's tick now (the tick a reading taken from its snapshot is at).
    pub fn tick(session: &simcore::session::Session) -> u64 {
        session.tick().0
    }

    /// Write the tape (after `finish`).
    pub fn save(&self) {
        let Some((tick, fingerprint)) = self.end else {
            panic!("tape {} saved before finish", self.name);
        };
        if !self.on {
            return;
        }
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../out/validation/flights");
        std::fs::create_dir_all(&dir).unwrap();
        let rows: Vec<String> =
            self.rows.iter().map(|(n, w)| format!("[{n},{}]", w.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","))).collect();
        let names: Vec<String> = simcore::controls::NAMES.iter().map(|n| json_string(n)).collect();
        let text = format!(
            "{{\"schema\":\"gradsim.tape/1\",\"name\":{},{},\"controls\":[{}],\"start\":{{\"tick\":{}}},\"rows\":[{}],\"end\":{{\"tick\":{},\"fingerprint\":\"{:016x}\"}},\"readings\":[{}]}}\n",
            json_string(&self.name),
            self.setup,
            names.join(","),
            self.start.unwrap_or(tick),
            rows.join(","),
            tick,
            fingerprint,
            self.readings.join(",")
        );
        std::fs::write(dir.join(format!("{}.json", self.name)), text).unwrap();
    }
}

fn json_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Publish qualitative system checks in the same column order as the numeric flight checks.
#[track_caller]
pub fn systems_row(system: &str, name: &str, source: &str, expected: &str, got: String, pass: bool) {
    let at = std::panic::Location::caller();
    let outcome = if pass { "PASS" } else { "MISS" };
    println!("VALIDATION | {system}: {name} | {expected} | {got} | as specified | {outcome} | {source} | @ {}:{}", at.file(), at.line());
}
