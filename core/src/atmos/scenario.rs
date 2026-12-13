//! The `wx` directives: the day's weather in a scenario, one directive per line beside the C172's own grammar
//! (`c172::scenario`), recorded in the log and hashed into a saved state like every other directive.
//!
//! ```text
//! wx station 134 1018.3 12.0 4.0 250 12    the station: elevation (m MSL), QNH (hPa), temperature and dew point (C),
//!                                          10 m wind from (degrees true) and speed (kt); optional roughness length (m)
//! wx level 1500 8.5 -2.0 270 25            a level aloft: height (m MSL), temperature, dew point (C), wind from, kt
//! wx gust 22                               the reported gust peak at 10 m, kt
//! wx turbulence 42 auto                    von Kármán turbulence field from a seed: auto (from the wind, the gust and
//!                                          the convective layer), light, moderate or severe
//! wx thermals 7 auto                       Allen updrafts from a seed: auto (the sun, the land and the sounding: needs
//!                                          wx time) or w* (m/s) and the mixed layer's depth (m above the ground)
//! wx land grass                            grass, crop, forest, urban, water, desert or snow (heating, roughness)
//! wx sky 0.3                               cloud fraction 0..1 (shades the sun)
//! wx microburst 2500 -400 20 1000 60 30    centre north and east of the start (m), peak outflow (m/s), radius of the
//!                                          peak outflow (m); optional height of the peak outflow (m, 60) and start (s, 0)
//! wx terrain                               the flow over the terrain around the start (linear mountain waves)
//! wx time 1765558800                       UTC at tick zero, seconds since 1970 (the sun's heating)
//! ```
//! Levels must rise. The station line is required when any `wx` line is given; at most one each of station, gust,
//! turbulence, thermals, land, sky and time; at most 4 microbursts. `wx` excludes the older `day` and `wind`
//! directives (one description of the air, not two).
use super::column::{Column, Level};
use super::microburst::Microburst;
use super::surface::{self, Land};
use super::thermals::{self, Thermals};
use super::turbulence::{self, Severity};
use super::Weather as World;
use crate::c172::scenario::{Scenario, ScenarioError};
use crate::env::Geodetic;
use crate::num;

const KT: f64 = 1852.0 / 3600.0;
const C0: f64 = 273.15;

/// The weather directives, parsed.
#[derive(Clone, Debug, PartialEq)]
pub struct Weather {
    pub station: Station,
    pub levels: Vec<Level>,
    /// Gust peak at 10 m, m/s.
    pub gust: Option<f64>,
    pub turbulence: Option<(u64, Option<Severity>)>,
    /// Seed, and w* (m/s) and z_i (m) if given (else from the sun).
    pub thermals: Option<(u64, Option<(f64, f64)>)>,
    pub land: Option<Land>,
    pub sky: Option<f64>,
    pub microbursts: Vec<Microburst>,
    /// The flow over the terrain (`wx terrain`).
    pub terrain: bool,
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
    /// Roughness length, m, if given (else from the land, else 0.03).
    pub roughness: Option<f64>,
}

/// Velocity (north, east) of a wind from `from` degrees true at `kt` knots.
pub fn velocity(from: f64, kt: f64) -> [f64; 2] {
    let toward = crate::num::Angle::from_degrees(from + 180.0);
    [kt * KT * toward.cos(), kt * KT * toward.sin()]
}

fn num(word: Option<&str>, line: usize, expected: &'static str) -> Result<f64, ScenarioError> {
    word.and_then(|w| w.parse::<f64>().ok()).filter(|x| x.is_finite()).ok_or(ScenarioError { line, expected })
}

fn seed(word: Option<&str>, line: usize) -> Result<u64, ScenarioError> {
    word.and_then(|s| s.parse::<u64>().ok()).ok_or(ScenarioError { line, expected: "a seed (unsigned integer)" })
}

fn once<T>(slot: &Option<T>, line: usize, expected: &'static str) -> Result<(), ScenarioError> {
    if slot.is_some() {
        Err(ScenarioError { line, expected })
    } else {
        Ok(())
    }
}

/// Is this directive (comment stripped, trimmed) a weather directive?
pub fn is_wx(content: &str) -> bool {
    content.split_whitespace().next() == Some("wx")
}

impl Weather {
    /// The `wx` lines of a scenario's text, or `None` if it has none. Line numbers count from 1 in `text`.
    pub fn parse(text: &str) -> Result<Option<Weather>, ScenarioError> {
        let mut station: Option<Station> = None;
        let mut out = Weather {
            station: Station { elevation: 0.0, qnh: 0.0, temperature: 0.0, dew_point: 0.0, wind: [0.0; 2], roughness: None },
            levels: Vec::new(),
            gust: None,
            turbulence: None,
            thermals: None,
            land: None,
            sky: None,
            microbursts: Vec::new(),
            terrain: false,
            utc: None,
        };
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
                    once(&station, line, "one wx station line")?;
                    let elevation = num(w.next(), line, "station elevation in m")?;
                    let qnh = num(w.next(), line, "QNH in hPa")? * 100.0;
                    let t = num(w.next(), line, "temperature in C")?;
                    let td = num(w.next(), line, "dew point in C")?;
                    let from = num(w.next(), line, "wind direction in degrees true")?;
                    let kt = num(w.next(), line, "wind speed in kt")?;
                    let roughness = match w.next() {
                        None => None,
                        s => Some(num(s, line, "roughness length in m")?),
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
                    if out.levels.last().is_some_and(|l| l.height >= h) {
                        return Err(ScenarioError { line, expected: "wx levels in increasing height" });
                    }
                    out.levels.push(Level { height: h, temperature: t + C0, dew_point: td + C0, wind: velocity(from, kt) });
                }
                Some("gust") => {
                    once(&out.gust, line, "one wx gust line")?;
                    let kt = num(w.next(), line, "gust peak in kt")?;
                    if !(0.0..=150.0).contains(&kt) {
                        return Err(ScenarioError { line, expected: "a gust peak 0..150 kt" });
                    }
                    out.gust = Some(kt * KT);
                }
                Some("turbulence") => {
                    once(&out.turbulence, line, "one wx turbulence line")?;
                    let s = seed(w.next(), line)?;
                    let level = match w.next() {
                        Some("auto") | None => None,
                        Some("light") => Some(Severity::Light),
                        Some("moderate") => Some(Severity::Moderate),
                        Some("severe") => Some(Severity::Severe),
                        _ => return Err(ScenarioError { line, expected: "auto, light, moderate or severe" }),
                    };
                    out.turbulence = Some((s, level));
                }
                Some("thermals") => {
                    once(&out.thermals, line, "one wx thermals line")?;
                    let s = seed(w.next(), line)?;
                    let given = match w.next() {
                        Some("auto") | None => None,
                        first => {
                            let wstar = num(first, line, "w* in m/s, or auto")?;
                            let zi = num(w.next(), line, "the mixed layer's depth in m")?;
                            if !(0.0..=8.0).contains(&wstar) || !(50.0..=5000.0).contains(&zi) {
                                return Err(ScenarioError { line, expected: "w* 0..8 m/s and a depth 50..5000 m" });
                            }
                            Some((wstar, zi))
                        }
                    };
                    out.thermals = Some((s, given));
                }
                Some("land") => {
                    once(&out.land, line, "one wx land line")?;
                    let land = w.next().and_then(Land::parse);
                    out.land = Some(land.ok_or(ScenarioError { line, expected: "grass, crop, forest, urban, water, desert or snow" })?);
                }
                Some("sky") => {
                    once(&out.sky, line, "one wx sky line")?;
                    let n = num(w.next(), line, "cloud fraction 0..1")?;
                    if !(0.0..=1.0).contains(&n) {
                        return Err(ScenarioError { line, expected: "cloud fraction 0..1" });
                    }
                    out.sky = Some(n);
                }
                Some("microburst") => {
                    if out.microbursts.len() >= 4 {
                        return Err(ScenarioError { line, expected: "at most 4 microbursts" });
                    }
                    let north = num(w.next(), line, "centre north of the start in m")?;
                    let east = num(w.next(), line, "centre east of the start in m")?;
                    let peak = num(w.next(), line, "peak outflow in m/s")?;
                    let radius = num(w.next(), line, "radius of the peak outflow in m")?;
                    let height = match w.next() {
                        None => 60.0,
                        s => num(s, line, "height of the peak outflow in m")?,
                    };
                    let start = match w.next() {
                        None => 0.0,
                        s => num(s, line, "start in s")?,
                    };
                    if !(0.0..=60.0).contains(&peak) || !(100.0..=5000.0).contains(&radius) || !(10.0..=500.0).contains(&height) {
                        return Err(ScenarioError { line, expected: "outflow 0..60 m/s, radius 100..5000 m, height 10..500 m" });
                    }
                    out.microbursts.push(Microburst { centre: [north, east], peak, radius, height, start, ramp: 60.0 });
                }
                Some("terrain") => {
                    if out.terrain {
                        return Err(ScenarioError { line, expected: "one wx terrain line" });
                    }
                    out.terrain = true;
                }
                Some("time") => {
                    once(&out.utc, line, "one wx time line")?;
                    out.utc = Some(num(w.next(), line, "UTC seconds since 1970")?);
                }
                _ => {
                    return Err(ScenarioError {
                        line,
                        expected: "wx station, level, gust, turbulence, thermals, land, sky, microburst, terrain or time",
                    })
                }
            }
        }
        if !any {
            return Ok(None);
        }
        out.station = station.ok_or(ScenarioError { line: 0, expected: "a wx station line" })?;
        if matches!(out.thermals, Some((_, None))) && out.utc.is_none() {
            return Err(ScenarioError { line: 0, expected: "wx time for wx thermals auto (the sun's heating)" });
        }
        let probe = Geodetic::parse(40.0, -75.0).expect("a place");
        out.build(probe)
            .map_err(|_| ScenarioError { line: 0, expected: "a physical column (temperatures 150..350 K, QNH 850..1100 hPa)" })?;
        Ok(Some(out))
    }

    /// The levels of the column: the station's own, then those given above it.
    fn column_levels(&self) -> Vec<Level> {
        let s = &self.station;
        let mut out = vec![Level { height: s.elevation, temperature: s.temperature, dew_point: s.dew_point, wind: s.wind }];
        out.extend(self.levels.iter().filter(|l| l.height > s.elevation + 1.0).copied());
        out
    }

    pub fn land(&self) -> Land {
        self.land.unwrap_or(Land::Grass)
    }

    /// The world's weather for a flight starting at `at` (the origin of its local coordinates, and the place the sun
    /// heats).
    pub fn build(&self, at: Geodetic) -> Result<World, super::column::ColumnError> {
        let s = &self.station;
        let land = self.land();
        let z0 = s.roughness.unwrap_or(if self.land.is_some() { land.properties().2 } else { 0.03 });
        let column = Column::new(&self.column_levels(), s.elevation, s.qnh, s.wind, z0)?;
        let mut world = World::new(column).anchored(at);
        world.utc = self.utc;
        // Thermals: w* and z_i given, or from the sun on this land and the sounding.
        let thermals = self.thermals.map(|(seed, given)| {
            let (wstar, zi) = match given {
                Some(g) => g,
                None => {
                    let col = &world.column;
                    let ground = col.sample(s.elevation);
                    let zi =
                        thermals::mixed_layer_depth(ground.virtual_temperature, 0.5, |z| col.sample(s.elevation + z).virtual_temperature);
                    let (lat, lon) = world.origin();
                    let sun = surface::sun_elevation(self.utc.unwrap_or(0.0), lat, lon);
                    let h = surface::sensible_heat(sun, self.sky.unwrap_or(0.0), ground.temperature, ground.pressure, land);
                    // Allen: no thermals when the surface wind exceeds 25 kt (12.87 m/s).
                    let calm = num::sqrt(s.wind[0] * s.wind[0] + s.wind[1] * s.wind[1]) < 12.87;
                    (if calm { surface::convective_velocity(h, ground.virtual_temperature, ground.density, zi) } else { 0.0 }, zi)
                }
            };
            let mid = world.column.wind(s.elevation + 0.5 * zi, 0.5 * zi);
            Thermals { seed, wstar, zi, drift: mid }
        });
        world.thermals = thermals.filter(|t| t.wstar > 0.0);
        world.microbursts = self.microbursts.clone();
        if let Some((seed, level)) = self.turbulence {
            // The wind at 20 ft from the 10 m wind on the logarithmic profile; a reported gust asks for at least the
            // turbulence whose 3 sigma_u at 20 ft is the gust's excess (sigma_u = 0.1 W20 / 0.1935^0.4 = 0.193 W20).
            let w10 = num::sqrt(s.wind[0] * s.wind[0] + s.wind[1] * s.wind[1]);
            let to20 = num::ln(6.096 / z0) / num::ln(10.0 / z0);
            let from_gust = self.gust.map_or(0.0, |g| (g - w10).max(0.0) * to20 / (3.0 * 0.193));
            let w20 = (w10 * to20).max(from_gust);
            let convective = world.thermals.map(|t| (t.wstar, t.zi));
            let severity = level.unwrap_or(Severity::Auto { w20, convective });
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
