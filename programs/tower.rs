//! Westchester Tower: one controller, one runway at a time. It looks out of the window (the traffic list), looks at the
//! wind, and talks on the radio. It moves nothing: whoever flies does what it says, or doesn't.
//!
//! One rule keeps the airplanes apart: the runway belongs to one aircraft. Whoever has it cleared, or is on it, has it;
//! nobody else is cleared until it is free, and one who gets to half a mile without a clearance is sent around.
mod gradsim;
use gradsim::*;
use std::collections::BTreeMap;

const AIRPORT: &str = "HPN";
const NAME: &str = "Westchester Tower";
const DEG: f64 = std::f64::consts::PI / 180.0;
const NM: f64 = 1852.0;

/// Where an aircraft is, seen from the runway in use.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Place {
    /// On the runway, or low over it.
    Runway { stopped: bool, airborne: bool },
    /// Inbound on the extended centreline, this far from the threshold.
    Final { miles: f64 },
    Elsewhere,
}

/// What an aircraft was last told, and so what it may do.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
enum Told {
    #[default]
    Nothing,
    Hold,
    Continue,
    Takeoff,
    Land,
    Around,
    Landed,
}

#[derive(Default)]
struct Tower {
    runway: Option<i32>,
    told: BTreeMap<String, Told>,
    /// When each was last spoken to, in ticks: a call that crosses an instruction needs no second one.
    spoke: BTreeMap<String, f64>,
}

program!(Tower, watch);

fn watch(mut tower: Tower) -> (Tower, i32) {
    let Some(runway) = tower.runway.or_else(into_wind) else {
        sim::note("No runway here is this tower's.");
        return (tower, 1200);
    };
    tower.runway = Some(runway);
    let seen: Vec<(String, Place)> = (0..traffic::count()).map(|row| (traffic::callsign(row), place(row, runway))).collect();
    // Whoever calls hears again what they were told, or gets an answer: say it anew.
    while let Some(line) = radio::hear() {
        for (callsign, _) in &seen {
            let lately = tower.spoke.get(callsign).is_some_and(|at| read::tick() - at < 1200.0);
            if line.contains(callsign.as_str()) && !lately && !matches!(tower.told.get(callsign), Some(Told::Land | Told::Around | Told::Landed)) {
                tower.told.remove(callsign);
            }
        }
    }
    for (callsign, here) in &seen {
        let was = tower.told.get(callsign).copied().unwrap_or_default();
        let busy = seen.iter().find(|(other, there)| other != callsign && has_the_runway(*there, tower.told.get(other).copied().unwrap_or_default()));
        let next = decide(*here, was, busy.is_some());
        if next != was {
            if let Some(words) = phrase(next, *here, runway, busy.map(|(other, _)| other.as_str())) {
                radio::say(&format!("{callsign}, {NAME}, {words}."));
                tower.spoke.insert(callsign.clone(), read::tick());
            }
            tower.told.insert(callsign.clone(), next);
        }
    }
    (tower, 60)
}

/// What to tell an aircraft next, from where it is, what it was told, and whether somebody else has the runway.
fn decide(here: Place, was: Told, busy: bool) -> Told {
    match (here, was) {
        (Place::Final { miles }, Told::Land) if busy && miles < 0.6 => Told::Around,
        (Place::Final { .. }, Told::Land | Told::Around) => was,
        (Place::Final { miles }, _) if busy && miles < 0.6 => Told::Around,
        (Place::Final { miles }, _) if busy => if miles < 4.0 { Told::Continue } else { was },
        (Place::Final { miles }, _) => if miles < 4.0 { Told::Land } else { was },
        (Place::Runway { stopped: false, airborne: false }, Told::Land) => Told::Landed,
        (Place::Runway { airborne: true, .. }, _) | (_, Told::Landed | Told::Takeoff) if here != Place::Elsewhere => was,
        (Place::Runway { stopped: true, .. }, _) => if busy { Told::Hold } else { Told::Takeoff },
        (Place::Runway { .. }, _) => was,
        (Place::Elsewhere, _) => Told::Nothing,
    }
}

fn has_the_runway(there: Place, told: Told) -> bool {
    matches!(there, Place::Runway { .. }) || matches!((there, told), (Place::Final { .. }, Told::Land))
}

fn phrase(told: Told, here: Place, runway: i32, other: Option<&str>) -> Option<String> {
    let name = runway::name(runway);
    let number = name.split(' ').nth(1).unwrap_or("").to_string();
    let other = other.unwrap_or("traffic");
    Some(match told {
        Told::Takeoff => format!("{}, runway {number}, cleared for takeoff", wind(runway)),
        Told::Land => format!("{}, runway {number}, cleared to land", wind(runway)),
        Told::Continue => format!("runway {number}, continue, {other} is on the runway or ahead of you"),
        Told::Hold => format!("runway {number}, line up and wait, {other} is landing"),
        Told::Around => match here {
            Place::Final { .. } => format!("go around, {other} is on the runway, fly runway heading"),
            _ => return None,
        },
        Told::Landed => "exit the runway when able".into(),
        Told::Nothing => return None,
    })
}

/// "wind 270 at 8", magnetic and in knots, as a tower gives it.
fn wind(runway: i32) -> String {
    let kt = (read::wind_speed() / KT).round();
    if kt < 3.0 {
        return "wind calm".into();
    }
    let from = ((read::wind_from() - runway::magnetic_variation(runway)) / DEG / 10.0).round() * 10.0;
    format!("wind {:03.0} at {kt:.0}", if from.rem_euclid(360.0) == 0.0 { 360.0 } else { from.rem_euclid(360.0) })
}

/// The longest of the airport's runways that the wind doesn't push from behind.
fn into_wind() -> Option<i32> {
    let behind = |row: i32| -(turn(read::wind_from(), runway::heading(row))).cos() * read::wind_speed();
    (0..runway::count())
        .filter(|row| runway::name(*row).split(' ').next() == Some(AIRPORT))
        .filter(|row| behind(*row) < 2.0)
        .max_by(|a, b| runway::length(*a).total_cmp(&runway::length(*b)).then(b.cmp(a)))
}

fn place(row: i32, runway: i32) -> Place {
    let (north, east) = offset(runway::lat(runway), runway::lon(runway), traffic::lat(row), traffic::lon(row));
    let (s, c) = runway::heading(runway).sin_cos();
    let (along, across) = (north * c + east * s, east * c - north * s);
    let height = traffic::altitude_msl(row) - runway::elevation(runway);
    let on_the_ground = traffic::contacts(row) > 0.0;
    let coming = turn(traffic::ground_track(row), runway::heading(runway)).abs() < 45.0 * DEG;
    if across.abs() < runway::width(runway).max(30.0) && (-120.0..runway::length(runway)).contains(&along) && height < 20.0 {
        Place::Runway { stopped: on_the_ground && traffic::ground_speed(row) < 3.0, airborne: !on_the_ground }
    } else if !on_the_ground && along < 0.0 && along > -8.0 * NM && across.abs() < 200.0 - along * 0.15 && height < 900.0 && coming {
        Place::Final { miles: -along / NM }
    } else {
        Place::Elsewhere
    }
}
