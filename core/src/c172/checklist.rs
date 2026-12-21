//! Abnormal and emergency checklists for the 172P's systems, in the order of the handbook's section 3 procedures,
//! written here in our own words (the actions are the type's, the wording is not the handbook's). Each step is an
//! action, and where the action is a panel item's position, the item and the value: a host can show which steps the
//! panel already satisfies (`done`), and tests apply the steps and check that they cure or contain the failure
//! (tests/c172_failures.rs).
use super::panel::{id, Panel};

/// One step: what to do, and the panel item and value it means, if it is one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Step {
    pub action: &'static str,
    pub set: Option<(usize, i32)>,
}

/// A checklist: its name, when it applies, its steps in order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Checklist {
    pub name: &'static str,
    pub when: &'static str,
    pub steps: &'static [Step],
}

const fn act(action: &'static str) -> Step {
    Step { action, set: None }
}
const fn set(action: &'static str, item: usize, value: i32) -> Step {
    Step { action, set: Some((item, value)) }
}

pub const CHECKLISTS: &[Checklist] = &[
    Checklist {
        name: "over_voltage",
        when: "the ammeter shows a high charge, or the over-voltage relay has opened (low-voltage light)",
        steps: &[
            set("MASTER: both halves OFF", id::MASTER_ALTERNATOR, 0),
            set("(battery half)", id::MASTER_BATTERY, 0),
            set("MASTER: both halves ON (resets the over-voltage relay)", id::MASTER_BATTERY, 1),
            set("(alternator half)", id::MASTER_ALTERNATOR, 1),
            act("If it trips again: MASTER ALT OFF, reduce the electrical load, land as soon as practical"),
        ],
    },
    Checklist {
        name: "alternator_failure",
        when: "the ammeter shows a discharge; the low-voltage light",
        steps: &[
            set("ALT FLD breaker: check IN", id::CB_ALTERNATOR_FIELD, 1),
            set("ALT breaker: check IN", id::CB_ALTERNATOR, 1),
            set("MASTER ALT: OFF", id::MASTER_ALTERNATOR, 0),
            set("MASTER ALT: ON (one reset)", id::MASTER_ALTERNATOR, 1),
            act("If the discharge continues: MASTER ALT OFF and shed load"),
            set("Landing light OFF", id::LANDING_LIGHT, 0),
            set("Taxi light OFF", id::TAXI_LIGHT, 0),
            set("Strobes OFF", id::STROBE, 0),
            set("Beacon OFF", id::BEACON, 0),
            set("Pitot heat OFF unless in icing", id::PITOT_HEAT, 0),
            act("Land as soon as practical"),
        ],
    },
    Checklist {
        name: "pitot_icing",
        when: "the airspeed falls toward zero in visible moisture below freezing",
        steps: &[
            set("PITOT HT: ON", id::PITOT_HEAT, 1),
            set("PITOT HT breaker: check IN", id::CB_PITOT_HEAT, 1),
            act("Fly attitude and power until the airspeed returns"),
        ],
    },
    Checklist {
        name: "static_blocked",
        when: "the altimeter freezes and the VSI reads zero in a climb or descent",
        steps: &[
            set("ALT STATIC AIR: PULL ON", id::ALTERNATE_STATIC, 1),
            act("Expect the altimeter to read a little high and the airspeed a little fast (cabin pressure)"),
        ],
    },
    Checklist {
        name: "vacuum_failure",
        when: "the suction gauge below the green arc; the attitude and heading indicators wander",
        steps: &[
            act("Cover the attitude and heading indicators; fly partial panel on the turn coordinator, airspeed and altimeter"),
            act("Turn by the compass and the clock (standard rate, 3 deg/s)"),
        ],
    },
    Checklist {
        name: "trim_runaway",
        when: "the trim drives on its own (the nose pitches and the yoke loads)",
        steps: &[
            set("AUTOPILOT: disengage", id::AUTOPILOT, 0),
            set("AUTOPILOT breaker: PULL", id::CB_AUTOPILOT, 0),
            act("Hold the attitude by hand and retrim manually"),
        ],
    },
    Checklist {
        name: "electrical_fire",
        when: "the smell of burning insulation",
        steps: &[
            set("MASTER: OFF", id::MASTER_BATTERY, 0),
            set("(alternator half)", id::MASTER_ALTERNATOR, 0),
            set("AVIONICS POWER: OFF", id::AVIONICS_MASTER, 0),
            act("All other switches OFF (ignition stays ON); vents closed until the fire is out"),
        ],
    },
    Checklist {
        name: "carburettor_ice",
        when: "a rough engine and a loss of rpm (fixed-pitch propeller) in moist air",
        steps: &[
            act("CARB HEAT: full ON"),
            act("Throttle: full; mixture for the smoothest running"),
            act("Expect the roughness to worsen briefly as the ice melts"),
        ],
    },
];

/// The checklist named `name`.
pub fn named(name: &str) -> Option<&'static Checklist> {
    CHECKLISTS.iter().find(|c| c.name == name)
}

/// For each step, whether the panel already shows it (`None` for steps that are not a panel position).
pub fn done<'a>(c: &'a Checklist, panel: &Panel) -> impl Iterator<Item = Option<bool>> + 'a {
    let panel = *panel;
    c.steps.iter().map(move |s| s.set.map(|(item, value)| panel.get(item) == value))
}
