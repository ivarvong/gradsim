//! The `wx` directives: the day's weather in a scenario, one directive per line beside the C172's own grammar
//! (`c172::scenario`), recorded in the log and hashed into a saved state like every other directive.
//!
//! ```text
//! wx station 134 1018.3 12.0 4.0 250 12    the station: elevation (m MSL), QNH (hPa), temperature and dew point (C),
//!                                          10 m wind from (degrees true) and speed (kt); optional roughness length (m)
//! wx level 1500 8.5 -2.0 270 25            a level aloft: height (m MSL), temperature, dew point (C), wind from, kt
//! wx turbulence 42 auto                    von Kármán turbulence field from a seed: auto (from the wind, and the
//!                                          convective layer when thermals are given), light, moderate or severe
//! wx time 1765558800                       UTC at tick zero, seconds since 1970 (the sun's heating)
//! ```
//! Levels must rise. The station line is required when any `wx` line is given; at most one each of station,
//! turbulence and time. `wx` excludes the older `day` and `wind` directives (one description of the air, not two).
use super::column::{Column, Level};
use super::turbulence::{self, Severity};
use super::Weather as World;
use crate::c172::scenario::{Scenario, ScenarioError};

const KT: f64 = 1852.0 / 3600.0;
const C0: f64 = 273.15;

/// The weather directives, parsed.
#[derive(Clone, Debug, PartialEq)]
pub struct Weather {
    pub station: Station,
    pub levels: Vec<Level>,
    pub turbulence: Option<(u64, Option<Severity>)>,
    pub utc: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Station {
    pub elevation: f64,
    /// Pa.
    pub qnh: f64,
    /// K.
    pub temperature: f64,
    pub dew_point: f64,
    /// Velocity of the air at 10 m, north and east, m/s.
    pub wind: [f64; 2],
    pub roughness: f64,
}

/// Velocity (north, east) of a wind from `from` degrees true at `kt` knots.
pub fn velocity(from: f64, kt: f64) -> [f64; 2] {
    let toward = crate::num::Angle::from_degrees(from + 180.0);
    [kt * KT * toward.cos(), kt * KT * toward.sin()]
}

fn num(word: Option<&str>, line: usize, expected: &'static str) -> Result<f64, ScenarioError> {
    word.and_then(|w| w.parse::<f64>().ok()).filter(|x| x.is_finite()).ok_or(ScenarioError { line, expected })
}

/// Is this directive (comment stripped, trimmed) a weather directive?
pub fn is_wx(content: &str) -> bool {
    content.split_whitespace().next() == Some("wx")
}

impl Weather {
    /// The `wx` lines of a scenario's text, or `None` if it has none. Line numbers count from 1 in `text`.
    pub fn parse(text: &str) -> Result<Option<Weather>, ScenarioError> {
        let mut station: Option<Station> = None;
        let mut levels: Vec<Level> = Vec::new();
        let mut turb = None;
        let mut utc = None;
        let mut any = false;
        for (i, raw) in text.lines().enumerate() {
            let line = i + 1;
            let content = raw.split('#').next().unwrap_or("").trim();
            if !is_wx(content) {
                continue;
            }
            any = true;
            let mut w = content.split_whitespace().skip(1);
            match w.next() {
                Some("station") => {
                    if station.is_some() {
                        return Err(ScenarioError { line, expected: "one wx station line" });
                    }
                    let elevation = num(w.next(), line, "station elevation in m")?;
                    let qnh = num(w.next(), line, "QNH in hPa")? * 100.0;
                    let t = num(w.next(), line, "temperature in C")?;
                    let td = num(w.next(), line, "dew point in C")?;
                    let from = num(w.next(), line, "wind direction in degrees true")?;
                    let kt = num(w.next(), line, "wind speed in kt")?;
                    let roughness = match w.next() {
                        None => 0.03,
                        s => num(s, line, "roughness length in m")?,
                    };
                    if !(0.0..=150.0).contains(&kt) || td > t {
                        return Err(ScenarioError { line, expected: "wind 0..150 kt and the dew point at or below the temperature" });
                    }
                    station =
                        Some(Station { elevation, qnh, temperature: t + C0, dew_point: td + C0, wind: velocity(from, kt), roughness });
                }
                Some("level") => {
                    let h = num(w.next(), line, "level height in m MSL")?;
                    let t = num(w.next(), line, "temperature in C")?;
                    let td = num(w.next(), line, "dew point in C")?;
                    let from = num(w.next(), line, "wind direction in degrees true")?;
                    let kt = num(w.next(), line, "wind speed in kt")?;
                    if !(0.0..=400.0).contains(&kt) || td > t {
                        return Err(ScenarioError { line, expected: "wind 0..400 kt and the dew point at or below the temperature" });
                    }
                    if levels.last().is_some_and(|l| l.height >= h) {
                        return Err(ScenarioError { line, expected: "wx levels in increasing height" });
                    }
                    levels.push(Level { height: h, temperature: t + C0, dew_point: td + C0, wind: velocity(from, kt) });
                }
                Some("turbulence") => {
                    if turb.is_some() {
                        return Err(ScenarioError { line, expected: "one wx turbulence line" });
                    }
                    let seed = w
                        .next()
                        .and_then(|s| s.parse::<u64>().ok())
                        .ok_or(ScenarioError { line, expected: "a seed (unsigned integer)" })?;
                    let level = match w.next() {
                        Some("auto") | None => None,
                        Some("light") => Some(Severity::Light),
                        Some("moderate") => Some(Severity::Moderate),
                        Some("severe") => Some(Severity::Severe),
                        _ => return Err(ScenarioError { line, expected: "auto, light, moderate or severe" }),
                    };
                    turb = Some((seed, level));
                }
                Some("time") => {
                    let s = num(w.next(), line, "UTC seconds since 1970")?;
                    utc = Some(s);
                }
                _ => return Err(ScenarioError { line, expected: "wx station, level, turbulence or time" }),
            }
        }
        if !any {
            return Ok(None);
        }
        let station = station.ok_or(ScenarioError { line: 0, expected: "a wx station line" })?;
        let spec = Weather { station, levels, turbulence: turb, utc };
        spec.build().map_err(|_| ScenarioError { line: 0, expected: "a physical column (temperatures 150..350 K, QNH 850..1100 hPa)" })?;
        Ok(Some(spec))
    }

    /// The levels of the column: the station's own, then those given above it (a level at or below the station
    /// is kept only if it is below: soundings start at the surface and the station line is the better surface).
    fn column_levels(&self) -> Vec<Level> {
        let s = &self.station;
        let mut out = vec![Level { height: s.elevation, temperature: s.temperature, dew_point: s.dew_point, wind: s.wind }];
        out.extend(self.levels.iter().filter(|l| l.height > s.elevation + 1.0).copied());
        out
    }

    /// The world's weather (not yet anchored to a place).
    pub fn build(&self) -> Result<World, super::column::ColumnError> {
        let s = &self.station;
        let column = Column::new(&self.column_levels(), s.elevation, s.qnh, s.wind, s.roughness)?;
        let mut world = World::new(column);
        world.utc = self.utc;
        if let Some((seed, level)) = self.turbulence {
            // The wind at 20 ft from the 10 m wind on the logarithmic profile.
            let w10 = crate::num::sqrt(s.wind[0] * s.wind[0] + s.wind[1] * s.wind[1]);
            let z0 = s.roughness;
            let w20 = w10 * crate::num::ln(6.096 / z0) / crate::num::ln(10.0 / z0);
            let severity = level.unwrap_or(Severity::Auto { w20, convective: None });
            // The frozen pattern moves with the mean wind 300 m above the station.
            let adv = world.column.wind(s.elevation + 300.0, 300.0);
            world.turbulence = Some(turbulence::Field::new(seed, severity, adv));
        }
        Ok(world)
    }
}

/// A scenario's text with `wx` directives: the C172's grammar for the rest (each `wx` line blanked so line numbers
/// hold), the weather checked, and the scenario's recorded text the whole of it in order, so the log and the saved
/// state's hash carry the weather.
pub fn parse_scenario(text: &str) -> Result<Scenario, ScenarioError> {
    let weather = Weather::parse(text)?;
    let blanked: Vec<&str> = text.lines().map(|raw| if is_wx(raw.split('#').next().unwrap_or("").trim()) { "" } else { raw }).collect();
    let mut scenario = Scenario::parse(&blanked.join("\n"))?;
    if weather.is_some() {
        if let Some(line) = text.lines().position(|raw| {
            let first = raw.split('#').next().unwrap_or("").split_whitespace().next();
            matches!(first, Some("day") | Some("wind"))
        }) {
            return Err(ScenarioError { line: line + 1, expected: "wx directives, or day and wind, not both" });
        }
        scenario.text =
            text.lines().map(|raw| raw.split('#').next().unwrap_or("").trim()).filter(|c| !c.is_empty()).map(str::to_string).collect();
    }
    Ok(scenario)
}

/// The weather of a parsed scenario (from its recorded text), if it has any.
pub fn weather_of(scenario: &Scenario) -> Option<Weather> {
    Weather::parse(&scenario.text.join("\n")).ok().flatten()
}
