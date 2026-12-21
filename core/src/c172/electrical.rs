//! The 28-volt electrical system: a lead-acid battery, the engine-driven alternator and its regulator with the
//! over-voltage relay, the main and avionics buses, every load behind its breaker and switch, the starter, the
//! ammeter (battery current) and the low-voltage light. Solved once per tick as a circuit (`solve`) after the
//! integration; the battery's charge and each breaker's heat are its states.
//!
//! The circuit: the battery (open-circuit voltage by state of charge, an internal resistance) through its contactor
//! (MASTER, BAT) to the main bus; the alternator a current source limited by its speed, regulated to `REGULATED`
//! volts while it can (MASTER, ALT and the field breaker energise its field from the bus); the loads conductances at
//! their rated current at 28 V; the starter a DC motor (a resistance and a back e.m.f. in proportion to its speed).
//! The bus voltage is where the currents balance. A load takes current only with its breaker in and its switch on;
//! a breaker carries a heat that rises as the square of its current over its rating and trips (pops out) at 1.
//!
//! Every value is an ESTIMATE or FROM MEMORY unless said: the 172P's battery (24 V, 12.75 A h), its 60 A alternator,
//! its breaker ratings and the loads (README "Systems" lists them). The PHAK (FAA-H-8083-25C ch. 7, p. 7-31) is the
//! source of the behaviour checked: a failed alternator shows a discharge; a failed regulator a full charge; the
//! over-voltage relay removes the field and lights LOW VOLTAGE, and cycling MASTER, ALT resets it.
//!
//! Sources searched for public-domain numbers (12 December 2026; lab notebook gradsim-systems-2026-12-12): FAA TCDS
//! 3A12 gives only the 28-volt system (p. 24, note 5, serials 17269310-17276654); the 172P handbook (copyrighted
//! copies only; p. 7-24 28 V, p. 7-27 the combined high-low voltage control and a LOW VOLTAGE light with no
//! threshold, p. 3-9 the light at low rpm) gives behaviour, not values. No public-domain battery capacity,
//! alternator rating, breaker list, load currents or light threshold was found (the 60 A is a 172RG handbook's; the
//! 24.5 V a 172R-era figure; 31.5 V from secondary 172N sources). The values stay ESTIMATE / FROM MEMORY.
use super::panel::{id, Panel, ITEMS};
use crate::num;

/// Cells of the battery, and the open-circuit voltage per cell flat and full (lead-acid, about 1.95 and 2.12 V).
pub const CELLS: f64 = 12.0;
pub const CELL_FLAT: f64 = 1.95;
pub const CELL_FULL: f64 = 2.12;
/// Capacity, ampere-seconds (12.75 A h). FROM MEMORY, UNVERIFIED.
pub const CAPACITY: f64 = 12.75 * 3600.0;
/// Internal resistance warm, ohm, rising as the battery cools (per kelvin below 25 C). ESTIMATES.
pub const RESISTANCE: f64 = 0.025;
pub const RESISTANCE_COLD: f64 = 0.02;
/// Polarisation (the acid at the plates depleting under discharge, enriching under charge): a voltage that settles
/// to `POLARISATION_R` times the current over `POLARISATION_TAU` seconds. It is why a full battery reads 25.4 V
/// at rest yet falls under 24.5 V within half a minute of carrying the bus. ESTIMATES (lead-acid, Randles-type
/// equivalent circuit).
pub const POLARISATION_R: f64 = 0.1;
pub const POLARISATION_TAU: f64 = 20.0;
/// The regulator's set voltage, V. ESTIMATE (28.5 V is the usual setting for a 24 V system).
pub const REGULATED: f64 = 28.5;
/// The over-voltage relay opens the field above this, after `OVER_TIME` seconds. FROM MEMORY (about 31.75 V).
pub const OVER_VOLTAGE: f64 = 31.75;
pub const OVER_TIME: f64 = 1.0;
/// A failed regulator drives the field full: the bus rises toward this, V. ESTIMATE.
pub const RUNAWAY: f64 = 34.0;
/// The alternator: rated current, the pulley ratio, and its speed (rpm) where it starts to give current and where it
/// gives its rating. ESTIMATES.
pub const ALTERNATOR_RATING: f64 = 60.0;
pub const PULLEY: f64 = 3.2;
pub const ALTERNATOR_CUT_IN: f64 = 1_100.0;
pub const ALTERNATOR_FULL: f64 = 5_000.0;
/// The low-voltage light comes on below this bus voltage. FROM MEMORY (172P: about 24.5 V).
pub const LOW_VOLTAGE: f64 = 24.5;
/// The starter (referred to the crankshaft): resistance (ohm) and back e.m.f. constant (V s/rad, equal to its torque
/// constant in N m/A). With the engine model's stall torque of 120 N m and free speed of 420 rpm at `STARTER_VOLTS`:
/// k = 24 V / 44.0 rad/s = 0.546, stall current 220 A, resistance 0.109 ohm. DERIVED from those CHOSEN values.
pub const STARTER_VOLTS: f64 = 24.0;
pub const STARTER_K: f64 = STARTER_VOLTS / (420.0 / super::engine::RPM);
pub const STARTER_R: f64 = STARTER_VOLTS * STARTER_K / super::engine::STARTER_TORQUE;
/// A breaker's heat time constant, s: at twice its rating it trips in a third of this. CHOSEN.
pub const BREAKER_TAU: f64 = 10.0;
/// Below this the electric instruments and radios stop, V (ESTIMATE); the flap motor runs in proportion to voltage.
pub const DROPOUT: f64 = 18.0;

/// A load: its breaker, the switch that turns it on (`None`: always on with its breaker), which bus, and its
/// current at 28 V, A.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Load {
    pub name: &'static str,
    pub breaker: usize,
    pub switch: Option<usize>,
    pub avionics: bool,
    pub amps: f64,
}

/// Loads with fixed draw. The flap motor, the panel lights' dimmer, the turn coordinator's spin-up, the pitot heater
/// and the starter are added in `solve` by what they are doing. Currents are ESTIMATES at 28 V.
pub const LOADS: [Load; 14] = [
    Load { name: "instruments", breaker: id::CB_INSTRUMENTS, switch: None, avionics: false, amps: 0.6 },
    Load { name: "beacon", breaker: id::CB_BEACON, switch: Some(id::BEACON), avionics: false, amps: 2.0 },
    Load { name: "landing_light", breaker: id::CB_LANDING_LIGHT, switch: Some(id::LANDING_LIGHT), avionics: false, amps: 8.0 },
    Load { name: "taxi_light", breaker: id::CB_TAXI_LIGHT, switch: Some(id::TAXI_LIGHT), avionics: false, amps: 5.0 },
    Load { name: "nav_lights", breaker: id::CB_NAV_LIGHTS, switch: Some(id::NAV_LIGHTS), avionics: false, amps: 2.5 },
    Load { name: "strobe", breaker: id::CB_STROBE, switch: Some(id::STROBE), avionics: false, amps: 2.5 },
    Load { name: "dome_light", breaker: id::CB_PANEL_LIGHTS, switch: Some(id::DOME_LIGHT), avionics: false, amps: 1.0 },
    Load { name: "nav_com_1", breaker: id::CB_NAV_COM_1, switch: None, avionics: true, amps: 2.5 },
    Load { name: "nav_com_2", breaker: id::CB_NAV_COM_2, switch: None, avionics: true, amps: 2.5 },
    Load { name: "adf", breaker: id::CB_ADF, switch: None, avionics: true, amps: 0.6 },
    // Off draws nothing (`transponder_mode` 0); standby keeps it warm. ESTIMATE as the rest.
    Load { name: "transponder", breaker: id::CB_TRANSPONDER, switch: Some(id::TRANSPONDER_MODE), avionics: true, amps: 1.2 },
    Load { name: "audio", breaker: id::CB_AUDIO, switch: None, avionics: true, amps: 0.5 },
    // The autopilot's computer and servos, engaged. ESTIMATE.
    Load { name: "autopilot", breaker: id::CB_AUTOPILOT, switch: Some(id::AUTOPILOT), avionics: true, amps: 2.0 },
    // The DME. ESTIMATE.
    Load { name: "dme", breaker: id::CB_DME, switch: None, avionics: true, amps: 1.0 },
];
/// The variable loads' currents at 28 V: pitot heat, the flap motor running, panel lights at full, the turn
/// coordinator's gyro running and spinning up. ESTIMATES.
pub const PITOT_HEAT_AMPS: f64 = 7.0;
pub const FLAP_AMPS: f64 = 10.0;
pub const PANEL_LIGHT_AMPS: f64 = 2.0;
pub const TURN_COORDINATOR_AMPS: f64 = 0.4;
/// The bus's own draw with the battery contactor closed (its coil), A. ESTIMATE.
pub const CONTACTOR_AMPS: f64 = 0.5;

/// Faults the electrical system reads from the failure set.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Faults {
    /// The alternator gives nothing (a broken belt or diode).
    pub alternator: bool,
    /// The regulator drives the field full.
    pub regulator: bool,
    /// The battery's cells fail open (no battery).
    pub battery: bool,
    /// A short to ground behind a breaker (by index of the breaker item), drawing ten times its rating.
    pub short: Option<usize>,
}

/// The electrical system's state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Electrical {
    /// Battery charge, ampere-seconds.
    pub charge: f64,
    /// The last solve: main bus voltage (V), avionics bus voltage (V), battery current (A, + charging), alternator
    /// current (A), starter current (A).
    pub bus: f64,
    pub avionics: f64,
    pub battery_current: f64,
    pub alternator_current: f64,
    pub starter_current: f64,
    /// Seconds above the over-voltage threshold, and whether the over-voltage relay has opened (latched until MASTER,
    /// ALT is cycled).
    pub over_time: f64,
    pub over_tripped: bool,
    /// MASTER, ALT as last seen (to see it cycled).
    pub alternator_switch: bool,
    /// Heat of each breaker, by panel item index order of the breakers (`BREAKERS`); 1 trips.
    pub heat: [f64; BREAKERS],
    /// The battery's polarisation voltage, V (positive: below its open-circuit voltage, after discharging).
    pub polarisation: f64,
}

/// Number of breakers on the panel. (Counted from the panel: it was a written 18 when `cb_autopilot` made 19, so that
/// breaker had no heat and could not trip.)
pub const BREAKERS: usize = {
    let mut k = 0;
    let mut i = 0;
    while i < ITEMS.len() {
        if let super::panel::Kind::Breaker(_) = ITEMS[i].kind {
            k += 1;
        }
        i += 1;
    }
    k
};

/// The panel indices of the breakers, in order.
pub fn breakers() -> [usize; BREAKERS] {
    let mut out = [0usize; BREAKERS];
    let mut k = 0;
    for (i, item) in ITEMS.iter().enumerate() {
        if let super::panel::Kind::Breaker(_) = item.kind {
            if k < BREAKERS {
                out[k] = i;
            }
            k += 1;
        }
    }
    out
}

fn rating(item: usize) -> f64 {
    match ITEMS.get(item).map(|i| i.kind) {
        Some(super::panel::Kind::Breaker(a)) => a as f64,
        _ => 1.0,
    }
}

impl Electrical {
    pub const WORDS: usize = 10 + BREAKERS;
    pub fn new(charge_fraction: f64) -> Electrical {
        Electrical {
            charge: CAPACITY * charge_fraction.clamp(0.0, 1.0),
            bus: 0.0,
            avionics: 0.0,
            battery_current: 0.0,
            alternator_current: 0.0,
            starter_current: 0.0,
            over_time: 0.0,
            over_tripped: false,
            alternator_switch: true,
            heat: [0.0; BREAKERS],
            polarisation: 0.0,
        }
    }
    pub fn words(&self) -> [u64; Self::WORDS] {
        let mut w = [0u64; Self::WORDS];
        let head = [
            self.charge.to_bits(),
            self.bus.to_bits(),
            self.avionics.to_bits(),
            self.battery_current.to_bits(),
            self.alternator_current.to_bits(),
            self.starter_current.to_bits(),
            self.over_time.to_bits(),
            self.over_tripped as u64,
            self.alternator_switch as u64,
            self.polarisation.to_bits(),
        ];
        w[..10].copy_from_slice(&head);
        for (k, h) in self.heat.iter().enumerate() {
            w[10 + k] = h.to_bits();
        }
        w
    }
    pub fn from_words(w: &[u64; Self::WORDS]) -> Option<Electrical> {
        let f = |k: usize| f64::from_bits(w[k]);
        let flag = |k: usize| match w[k] {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
        Some(Electrical {
            charge: f(0),
            bus: f(1),
            avionics: f(2),
            battery_current: f(3),
            alternator_current: f(4),
            starter_current: f(5),
            over_time: f(6),
            over_tripped: flag(7)?,
            alternator_switch: flag(8)?,
            heat: core::array::from_fn(|k| f(10 + k)),
            polarisation: f(9),
        })
    }
    /// State of charge, 0..1.
    pub fn soc(&self) -> f64 {
        (self.charge / CAPACITY).clamp(0.0, 1.0)
    }
    /// The battery's open-circuit voltage.
    pub fn open_circuit(&self) -> f64 {
        CELLS * (CELL_FLAT + (CELL_FULL - CELL_FLAT) * self.soc())
    }
    /// Whether the main bus is powered enough for the electric instruments and motors.
    pub fn alive(&self) -> bool {
        self.bus >= DROPOUT
    }
    /// The starter's supply as `engine::Condition::starter`: its terminal voltage over `STARTER_VOLTS`.
    pub fn starter_supply(&self, panel: &Panel) -> f64 {
        if panel.on(id::MASTER_BATTERY) && self.bus > 0.0 {
            self.bus / STARTER_VOLTS
        } else {
            0.0
        }
    }
}

/// What the rest of the aircraft asks of the circuit this tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Demand {
    /// Crankshaft speed, rad/s, and whether the starter is engaged (ignition key at START).
    pub engine: f64,
    pub cranking: bool,
    /// The flap motor is running.
    pub flap_motor: bool,
    /// The turn coordinator's gyro speed, fraction of its running speed (it draws more while it spins up).
    pub turn_gyro: f64,
    /// Ambient temperature, K (the battery's resistance).
    pub temperature: f64,
}

/// One tick of the circuit: the bus voltages and currents from the battery's charge, the alternator's speed, the
/// switches and breakers, and the loads; then the battery's charge, the breakers' heat (and trips: the breaker's item
/// in `panel` set to 0) and the over-voltage relay.
pub fn solve(e: &Electrical, panel: &mut Panel, demand: &Demand, faults: &Faults, dt: f64) -> Electrical {
    let battery_in = panel.on(id::MASTER_BATTERY) && !faults.battery;
    let alt_switch = panel.on(id::MASTER_ALTERNATOR);
    // The over-voltage relay resets when MASTER, ALT is cycled (off, then on).
    let over_tripped = e.over_tripped && (e.alternator_switch || !alt_switch);
    let field = alt_switch && panel.on(id::CB_ALTERNATOR_FIELD) && !over_tripped && (e.bus > 0.0 || battery_in);
    let output = panel.on(id::CB_ALTERNATOR);
    let alt_rpm = demand.engine * super::engine::RPM * PULLEY;
    let capacity = if field && output && !faults.alternator {
        ALTERNATOR_RATING * ((alt_rpm - ALTERNATOR_CUT_IN) / (ALTERNATOR_FULL - ALTERNATOR_CUT_IN)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    // Conductances at 28 V of everything on the main bus, and the avionics bus behind its switch and breaker.
    let g = |amps: f64| amps / 28.0;
    let avionics_on = panel.on(id::AVIONICS_MASTER) && panel.on(id::CB_AVIONICS);
    let mut main = g(CONTACTOR_AMPS);
    let mut avionics = 0.0;
    for load in &LOADS {
        let on = panel.on(load.breaker) && load.switch.is_none_or(|s| panel.on(s));
        if on {
            if load.avionics {
                avionics += g(load.amps);
            } else {
                main += g(load.amps);
            }
        }
    }
    if panel.on(id::CB_PITOT_HEAT) && panel.on(id::PITOT_HEAT) {
        main += g(PITOT_HEAT_AMPS);
    }
    if panel.on(id::CB_FLAP) && demand.flap_motor {
        main += g(FLAP_AMPS);
    }
    if panel.on(id::CB_PANEL_LIGHTS) {
        main += g(PANEL_LIGHT_AMPS * panel.get(id::PANEL_LIGHTS) as f64 / 10.0);
    }
    if panel.on(id::CB_TURN_COORDINATOR) {
        main += g(TURN_COORDINATOR_AMPS * (1.0 + 2.0 * (1.0 - demand.turn_gyro).clamp(0.0, 1.0)));
    }
    if let Some(short) = faults.short {
        if panel.on(short) {
            main += g(10.0 * rating(short));
        }
    }
    let load_g = main + if avionics_on { avionics } else { 0.0 };
    // The starter: a resistance and a back e.m.f.; it is on the battery side of the contactor (key at START, battery in).
    let starting = demand.cranking && battery_in;
    let (gs, es) = if starting { (1.0 / STARTER_R, STARTER_K * demand.engine.max(0.0)) } else { (0.0, 0.0) };
    // The battery: open-circuit voltage and internal resistance; charging, it accepts less as it fills.
    let celsius = demand.temperature - 273.15;
    let r_dis = RESISTANCE + RESISTANCE_COLD * ((25.0 - celsius) / 25.0).max(0.0);
    let soc = e.soc();
    let r_chg = r_dis / (1.0 - soc).max(0.02);
    // The battery as a source: its open-circuit voltage less its polarisation.
    let ocv = e.open_circuit() - e.polarisation;
    // Bus voltage with the battery (resistance r on whichever side of its open-circuit voltage), loads and the
    // starter, and the alternator as a current `ia`: ia = (G + gs) V - gs es + (V - ocv) / r.
    let balance =
        |ia: f64, r: f64| (ia + gs * es + if battery_in { ocv / r } else { 0.0 }) / (load_g + gs + if battery_in { 1.0 / r } else { 0.0 });
    let voltage_at = |ia: f64| {
        if !battery_in {
            return if load_g + gs > 0.0 { (ia + gs * es) / (load_g + gs) } else { 0.0 };
        }
        let v = balance(ia, r_dis);
        if v > ocv {
            balance(ia, r_chg)
        } else {
            v
        }
    };
    let set = if faults.regulator { RUNAWAY } else { REGULATED };
    let (bus, alternator_current) = if capacity <= 0.0 {
        (voltage_at(0.0), 0.0)
    } else {
        // Current the alternator must give to hold the set voltage.
        let r = if set > ocv { r_chg } else { r_dis };
        let need = load_g * set + gs * (set - es) + if battery_in { (set - ocv) / r } else { 0.0 };
        if need <= capacity {
            (set, need.max(0.0))
        } else {
            (voltage_at(capacity), capacity)
        }
    };
    let bus = bus.max(0.0);
    let battery_current = if battery_in { (bus - ocv) / if bus > ocv { r_chg } else { r_dis } } else { 0.0 };
    let starter_current = if starting { gs * (bus - es).max(0.0) } else { 0.0 };
    let charge = (e.charge + battery_current * dt).clamp(0.0, CAPACITY);
    let avionics_bus = if avionics_on { bus } else { 0.0 };
    // Breakers: heat from their current over their rating.
    let list = breakers();
    let current_of = |item: usize| -> f64 {
        if !panel.on(item) {
            return 0.0;
        }
        let v = if LOADS.iter().any(|l| l.breaker == item && l.avionics) { avionics_bus } else { bus };
        let mut amps: f64 =
            LOADS.iter().filter(|l| l.breaker == item && l.switch.is_none_or(|s| panel.on(s))).map(|l| l.amps * v / 28.0).sum();
        if item == id::CB_PITOT_HEAT && panel.on(id::PITOT_HEAT) {
            amps += PITOT_HEAT_AMPS * v / 28.0;
        }
        if item == id::CB_FLAP && demand.flap_motor {
            amps += FLAP_AMPS * v / 28.0;
        }
        if item == id::CB_AVIONICS {
            amps = avionics * 28.0 * avionics_bus / 28.0;
        }
        if item == id::CB_ALTERNATOR {
            amps = alternator_current;
        }
        if faults.short == Some(item) {
            amps += 10.0 * rating(item) * v / 28.0;
        }
        amps
    };
    let currents = list.map(current_of);
    let mut heat = e.heat;
    for (k, item) in list.iter().enumerate() {
        let ratio = currents[k] / rating(*item);
        heat[k] = (heat[k] + (ratio * ratio - 1.0) * dt / BREAKER_TAU).max(0.0);
        if heat[k] >= 1.0 && panel.on(*item) {
            panel.values[*item] = 0;
        }
    }
    // Over-voltage: the relay opens the field after `OVER_TIME` above the threshold.
    let over_time = if bus > OVER_VOLTAGE { e.over_time + dt } else { 0.0 };
    let over_tripped = over_tripped || over_time >= OVER_TIME;
    let polarisation = if dt > 0.0 {
        e.polarisation + (-battery_current * POLARISATION_R - e.polarisation) * (1.0 - num::exp(-dt / POLARISATION_TAU))
    } else {
        e.polarisation
    };
    Electrical {
        polarisation,
        charge,
        bus,
        avionics: avionics_bus,
        battery_current,
        alternator_current,
        starter_current,
        over_time,
        over_tripped,
        alternator_switch: alt_switch,
        heat,
    }
}

/// A breaker pushed back in while still hot pops out again: it holds only below this heat. CHOSEN.
pub const RESET_HEAT: f64 = 0.6;

/// Whether breaker item `item` may be pushed in now.
pub fn may_reset(e: &Electrical, item: usize) -> bool {
    breakers().iter().position(|b| *b == item).is_none_or(|k| e.heat[k] < RESET_HEAT)
}
