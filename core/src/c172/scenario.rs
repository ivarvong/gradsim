//! A scenario: the recorded data a teacher's program sets a flight up with, applied at the start and at stated
//! ticks. It is parsed once into typed values; a log carries it line for line (`scenario <directive>`), so a replay
//! flies the same weather, loading and failures.
//!
//! One directive per line; `#` starts a comment.
//! ```text
//! day 1013.25 0             sea-level pressure (hPa) and temperature offset from standard (C)
//! wind surface 270 15       the wind at 20 ft: from (degrees true), speed (kt)
//! wind 3000 290 25          a wind aloft: height above the ground (ft), from, speed
//! gusts 25 7                gusts to a peak (kt) along the surface wind, from a seed
//! turbulence 42 moderate    Dryden turbulence from a seed: light, moderate, severe, or wind (from W20)
//! load 340 300 28 0         payload, lb: front seats, rear seats, baggage area 1, baggage area 2
//! fuel 21.5 21.5            fuel in the left and right tanks, US gallons (21.5 is full, 1.5 unusable)
//! engine stopped            start with the engine stopped (default: running)
//! carb_icing                carburettor icing conditions (ice grows with the heat off at part throttle)
//! runway grass              the runway surface: dry (default), wet or grass
//! fail engine above 400     a failure: engine, flap_left, flap_right, pitot, pitot_and_drain, static, alternator or
//! fail vacuum at 120        vacuum; from the start, `at` seconds into the flight, or `above` a height (ft) above
//!                           the ground (at most 8 failures)
//! trim level                an airborne start begins in steady flight at the spawn's speed (true airspeed), the
//!                           session holding the controls that keep it (`c172::trim`): level, climb [throttle %],
//!                           glide, descend <degrees>, or turn <bank degrees>
//! ```
use super::mass::{self, Loading, GALLON_KG, LB, TANK_CAPACITY_GAL};
use super::systems::{Instruments, Scheduled, Surface, System, Systems, Trigger, MAX_FAILURES};
use super::turbulence::{Gusts, Intensity, Turbulence};
use crate::air::Day;
use crate::weather::{Wind, KT};

/// How the engine is at the start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineStart {
    /// Running, warm, as after the run-up (the default).
    Running,
    /// Stopped and at the air's temperature (`engine stopped` or `engine cold`).
    Cold,
    /// Stopped just after a flight: oil about 85 C, heads about 190 C (`engine hot`).
    Hot,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Scenario {
    pub day: Day,
    pub wind: Wind,
    /// Gust peak (m/s, the speed the wind reaches in a gust) and seed.
    pub gusts: Option<(f64, u64)>,
    pub turbulence: Option<(u64, Intensity)>,
    pub loading: Loading,
    /// Fuel in each tank at the start, kg.
    pub fuel: [f64; 2],
    /// How the engine starts: running, or stopped cold or hot.
    pub engine: EngineStart,
    pub carb_icing: bool,
    /// The air's moisture: a dew point (K) or a relative humidity (0..1), if given.
    pub dew_point: Option<f64>,
    pub humidity: Option<f64>,
    /// Every switch off at the start (`cold_and_dark`).
    pub cold_and_dark: bool,
    /// Water in each tank's sump, kg; the battery's charge, 0..1; oil in the sump, US quarts.
    pub water: [f64; 2],
    pub battery: f64,
    pub oil_quarts: f64,
    pub surface: Surface,
    pub failures: Vec<Scheduled>,
    /// The steady flight condition an airborne start is trimmed to (the words after `trim`), if any.
    pub trim: Option<String>,
    /// The directives as given, for the log.
    pub text: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScenarioError {
    pub line: usize,
    pub expected: &'static str,
}

impl Default for Scenario {
    fn default() -> Scenario {
        Scenario {
            day: Day::STANDARD,
            wind: Wind::Calm,
            gusts: None,
            turbulence: None,
            loading: Loading::REFERENCE,
            fuel: [mass::full_tank(); 2],
            engine: EngineStart::Running,
            carb_icing: false,
            dew_point: None,
            humidity: None,
            cold_and_dark: false,
            water: [0.0; 2],
            battery: 1.0,
            oil_quarts: 6.0,
            surface: Surface::Dry,
            failures: Vec::new(),
            trim: None,
            text: Vec::new(),
        }
    }
}

const FT: f64 = 0.3048;

fn num(word: Option<&str>, line: usize, expected: &'static str) -> Result<f64, ScenarioError> {
    word.and_then(|w| w.parse::<f64>().ok()).filter(|x| x.is_finite()).ok_or(ScenarioError { line, expected })
}

fn seed(word: Option<&str>, line: usize) -> Result<u64, ScenarioError> {
    word.and_then(|w| w.parse::<u64>().ok()).ok_or(ScenarioError { line, expected: "a seed (unsigned integer)" })
}

/// The failures `random_failures` draws from by default: the in-flight failures a pilot is trained for (no
/// structural, no shorts that only trip a breaker).
pub const RANDOM_POOL: [System; 14] = [
    System::Engine,
    System::Pitot,
    System::Static,
    System::Alternator,
    System::Vacuum,
    System::MagnetoLeft,
    System::MagnetoRight,
    System::OilLeak,
    System::Regulator,
    System::FlapMotor,
    System::AttitudeIndicator,
    System::HeadingIndicator,
    System::TurnCoordinator,
    System::Nav1,
];

/// `count` distinct failures from `pool`, each at a time uniform between one minute and `within` seconds, from a
/// splitmix64 stream on `seed`: a function of the scenario's text alone, so the flight replays.
pub fn random_failures(count: usize, within: f64, seed: u64, pool: &[System]) -> Vec<Scheduled> {
    let mut state = seed;
    let mut next = || {
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    };
    let mut left: Vec<System> = pool.to_vec();
    let mut out = Vec::new();
    while out.len() < count && !left.is_empty() {
        let k = (next() % left.len() as u64) as usize;
        let system = left.remove(k);
        let u = (next() >> 11) as f64 / (1u64 << 53) as f64;
        out.push(Scheduled { system, trigger: Trigger::At(60.0 + u * (within - 60.0).max(0.0)) });
    }
    out
}

impl Scenario {
    /// Parse directives, one per line. Line numbers in errors count from 1.
    pub fn parse(text: &str) -> Result<Scenario, ScenarioError> {
        let mut out = Scenario::default();
        let mut surface: Option<(f64, f64)> = None;
        let mut aloft: Vec<(f64, f64, f64)> = Vec::new();
        let mut turbulence: Option<(u64, Option<Intensity>)> = None;
        for (i, raw) in text.lines().enumerate() {
            let line = i + 1;
            let content = raw.split('#').next().unwrap_or("").trim();
            if content.is_empty() {
                continue;
            }
            let mut w = content.split_whitespace();
            match w.next() {
                Some("day") => {
                    let hpa = num(w.next(), line, "sea-level pressure in hPa")?;
                    let dt = num(w.next(), line, "temperature offset in C")?;
                    out.day = Day::parse(hpa * 100.0, dt)
                        .map_err(|_| ScenarioError { line, expected: "a plausible day (850-1100 hPa, +-60 C)" })?;
                }
                Some("wind") => match w.next() {
                    Some("surface") => {
                        let from = num(w.next(), line, "wind direction in degrees true")?;
                        let kt = num(w.next(), line, "wind speed in kt")?;
                        surface = Some((from, kt));
                    }
                    height => {
                        let h = num(height, line, "surface, or a height above the ground in ft")?;
                        let from = num(w.next(), line, "wind direction in degrees true")?;
                        let kt = num(w.next(), line, "wind speed in kt")?;
                        aloft.push((h, from, kt));
                    }
                },
                Some("gusts") => {
                    let kt = num(w.next(), line, "gust peak in kt")?;
                    if !(0.0..=80.0).contains(&kt) {
                        return Err(ScenarioError { line, expected: "gust peak 0..80 kt" });
                    }
                    out.gusts = Some((kt * KT, seed(w.next(), line)?));
                }
                Some("turbulence") => {
                    let s = seed(w.next(), line)?;
                    let level = match w.next() {
                        Some("light") => Some(Intensity::Light),
                        Some("moderate") => Some(Intensity::Moderate),
                        Some("severe") => Some(Intensity::Severe),
                        Some("wind") => None,
                        _ => return Err(ScenarioError { line, expected: "light, moderate, severe or wind" }),
                    };
                    turbulence = Some((s, level));
                }
                Some("load") => {
                    let mut lb = [0.0; 4];
                    for slot in &mut lb {
                        *slot = num(w.next(), line, "four payload weights in lb: front, rear, baggage 1, baggage 2")?;
                    }
                    if lb.iter().any(|x| *x < 0.0) || lb[0] > 600.0 || lb[1] > 600.0 || lb[2] > 300.0 || lb[3] > 200.0 {
                        return Err(ScenarioError {
                            line,
                            expected: "payload within the cabin's physical room (0-600, 0-600, 0-300, 0-200 lb)",
                        });
                    }
                    out.loading = Loading { front: lb[0] * LB, rear: lb[1] * LB, baggage1: lb[2] * LB, baggage2: lb[3] * LB };
                }
                Some("fuel") => {
                    let l = num(w.next(), line, "left tank, US gallons")?;
                    let r = num(w.next(), line, "right tank, US gallons")?;
                    if !(0.0..=TANK_CAPACITY_GAL).contains(&l) || !(0.0..=TANK_CAPACITY_GAL).contains(&r) {
                        return Err(ScenarioError { line, expected: "fuel 0 to 21.5 gallons a tank" });
                    }
                    out.fuel = [l * GALLON_KG, r * GALLON_KG];
                }
                Some("engine") => {
                    out.engine = match w.next() {
                        Some("running") => EngineStart::Running,
                        Some("stopped") | Some("cold") => EngineStart::Cold,
                        Some("hot") => EngineStart::Hot,
                        _ => return Err(ScenarioError { line, expected: "running, stopped (cold) or hot" }),
                    }
                }
                Some("carb_icing") => out.carb_icing = true,
                Some("dewpoint") => {
                    let c = num(w.next(), line, "dew point in C")?;
                    if !(-60.0..=40.0).contains(&c) {
                        return Err(ScenarioError { line, expected: "dew point -60 to 40 C" });
                    }
                    out.dew_point = Some(c + 273.15);
                }
                Some("humidity") => {
                    let rh = num(w.next(), line, "relative humidity in percent")?;
                    if !(0.0..=100.0).contains(&rh) {
                        return Err(ScenarioError { line, expected: "relative humidity 0 to 100 percent" });
                    }
                    out.humidity = Some(rh / 100.0);
                }
                Some("cold_and_dark") => out.cold_and_dark = true,
                Some("water") => {
                    let l = num(w.next(), line, "water in the left tank's sump, kg")?;
                    let r = num(w.next(), line, "water in the right tank's sump, kg")?;
                    if !(0.0..=2.0).contains(&l) || !(0.0..=2.0).contains(&r) {
                        return Err(ScenarioError { line, expected: "water 0 to 2 kg a tank" });
                    }
                    out.water = [l, r];
                }
                Some("battery") => {
                    let pc = num(w.next(), line, "battery charge in percent")?;
                    if !(0.0..=100.0).contains(&pc) {
                        return Err(ScenarioError { line, expected: "battery charge 0 to 100 percent" });
                    }
                    out.battery = pc / 100.0;
                }
                Some("oil") => {
                    let qt = num(w.next(), line, "oil in the sump, US quarts")?;
                    if !(0.0..=7.0).contains(&qt) {
                        return Err(ScenarioError { line, expected: "oil 0 to 7 quarts" });
                    }
                    out.oil_quarts = qt;
                }
                Some("runway") => {
                    out.surface = w.next().and_then(Surface::parse).ok_or(ScenarioError { line, expected: "dry, wet or grass" })?;
                }
                Some("fail") => {
                    let system = w.next().and_then(System::parse).ok_or(ScenarioError {
                        line,
                        expected: "a failure named in the schema's c172_systems (engine, flap_left, alternator, vacuum, ...)",
                    })?;
                    let trigger = match w.next() {
                        None => Trigger::At(0.0),
                        Some("at") => Trigger::At(num(w.next(), line, "seconds into the flight")?.max(0.0)),
                        Some("above") => Trigger::Above(num(w.next(), line, "height above the ground in ft")? * FT),
                        Some(_) => return Err(ScenarioError { line, expected: "at <seconds> or above <ft>" }),
                    };
                    if out.failures.len() >= MAX_FAILURES {
                        return Err(ScenarioError { line, expected: "at most 8 failures" });
                    }
                    out.failures.push(Scheduled { system, trigger });
                }
                Some("random_failures") => {
                    // random_failures <count> within <minutes> seed <n> [from <name> <name> ...]
                    let count = num(w.next(), line, "how many failures")?;
                    let within = match (w.next(), num(w.next(), line, "minutes")) {
                        (Some("within"), Ok(m)) if m > 1.0 => m * 60.0,
                        _ => return Err(ScenarioError { line, expected: "within <minutes, more than 1>" }),
                    };
                    let seed = match (w.next(), w.next().and_then(|s| s.parse::<u64>().ok())) {
                        (Some("seed"), Some(n)) => n,
                        _ => return Err(ScenarioError { line, expected: "seed <integer>" }),
                    };
                    let pool: Vec<System> = match w.next() {
                        None => RANDOM_POOL.to_vec(),
                        Some("from") => w.map(System::parse).collect::<Option<Vec<_>>>().filter(|p| !p.is_empty()).ok_or(
                            ScenarioError { line, expected: "from <failure names in the schema's c172_systems>" },
                        )?,
                        Some(_) => return Err(ScenarioError { line, expected: "from <failure names>" }),
                    };
                    let count = count as usize;
                    if count == 0 || out.failures.len() + count > MAX_FAILURES {
                        return Err(ScenarioError { line, expected: "at least 1 and at most 8 failures in all" });
                    }
                    out.failures.extend(random_failures(count, within, seed, &pool));
                }
                Some("trim") => {
                    let words: Vec<&str> = w.collect();
                    if super::trim::Condition::parse(&words, 50.0).is_none() {
                        return Err(ScenarioError {
                            line,
                            expected: "level, climb [throttle %], glide, descend <degrees 0-30> or turn <bank degrees to 60>",
                        });
                    }
                    out.trim = Some(words.join(" "));
                }
                _ => {
                    return Err(ScenarioError {
                        line,
                        expected: "day, wind, gusts, turbulence, load, fuel, engine, carb_icing, dewpoint, humidity, cold_and_dark, water, battery, oil, runway, fail or trim",
                    })
                }
            }
            out.text.push(content.to_string());
        }
        if surface.is_some() || !aloft.is_empty() {
            let (from, kt) = surface.unwrap_or((0.0, 0.0));
            out.wind = Wind::parse(from, kt, &aloft)
                .map_err(|_| ScenarioError { line: 0, expected: "winds aloft above 20 ft in increasing height" })?;
        }
        let w20 = out.wind.surface().map_or(0.0, |w| w.speed);
        out.turbulence = turbulence.map(|(s, level)| (s, level.unwrap_or(Intensity::Wind(w20))));
        if let Some((peak, _)) = out.gusts {
            if peak < w20 {
                return Err(ScenarioError { line: 0, expected: "a gust peak at or above the surface wind" });
            }
        }
        Ok(out)
    }

    /// The systems this scenario starts with: its surface and failure schedule, the instruments working.
    pub fn systems(&self) -> Systems {
        let schedule = core::array::from_fn(|i| self.failures.get(i).copied());
        Systems {
            surface: self.surface,
            schedule,
            failed: 0,
            instruments: Instruments {
                pitot_trapped: 0.0,
                static_trapped: 0.0,
                vsi: 0.0,
                last_altitude: 0.0,
                spin: 1.0,
                ai_error: [0.0; 2],
                dg_error: 0.0,
                tc_spin: 1.0,
                tc_rate: 0.0,
                ball: 0.0,
                compass: [0.0; 2],
                pitot_ice: 0.0,
            },
            strikes: 0,
            touching: 0,
            strike_time: -1.0,
            strike_parts: 0,
            touchdown: None,
            air_time: 0.0,
            radios: Default::default(),
            brakes: [0.0; 2],
            autopilot: Default::default(),
        }
    }

    /// Whether the engine is running at the start.
    pub fn engine_running(&self) -> bool {
        matches!(self.engine, EngineStart::Running)
    }

    /// The air's water mixing ratio (kg/kg) at the start, from the dew point or relative humidity given, at the
    /// spawn's temperature `t` (K) and pressure `p` (Pa); `carb_icing` alone means saturated air; else dry. The ratio
    /// is held through the flight (well-mixed air: the relative humidity rises as the aircraft climbs into cooler
    /// air). INTERFACE for the atmosphere: when the air model carries humidity, `c172::powerplant` should read it there
    /// instead (`Powerplant::moisture`).
    pub fn moisture(&self, t: f64, p: f64) -> f64 {
        match (self.dew_point, self.humidity) {
            (Some(dew), _) => super::powerplant::ratio_at_dew_point(dew.min(t), p),
            (None, Some(rh)) => {
                let e = rh * super::powerplant::saturation_pressure(t);
                0.622 * e / (p - e).max(1.0)
            }
            (None, None) if self.carb_icing => super::powerplant::saturation_ratio(t, p),
            (None, None) => 0.0,
        }
    }

    /// The turbulence process this scenario starts with.
    pub fn turbulence(&self) -> Option<Turbulence> {
        self.turbulence.map(|(s, intensity)| Turbulence::new(s, intensity))
    }

    /// The discrete gusts this scenario starts with.
    pub fn gusts(&self) -> Option<Gusts> {
        let surface = self.wind.surface()?;
        let (peak, s) = self.gusts?;
        let toward = surface.velocity();
        let n = toward.norm();
        let dir = if n > 0.0 { [toward.x / n, toward.y / n] } else { [0.0, 0.0] };
        Some(Gusts::new(s, peak - surface.speed, dir))
    }
}
