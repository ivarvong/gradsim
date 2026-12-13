//! The cockpit's switches, knobs, circuit breakers and radio controls: every one an item of one table, with its range,
//! its position at a start and what it is (the tooltip a host shows). The pilot changes an item with a `set` (a host
//! call `Session::set`, a log line `set <tick> <item> <value>`), applied between ticks, so a flight replays with the
//! same switches thrown at the same ticks. The systems change items too: a breaker that trips pops out.
//!
//! The flying controls (yoke, pedals, throttle, mixture, carburettor heat, magnetos and starter, fuel selector, flap
//! lever, trim, brakes, altimeter setting) are not here: they are the per-tick `Controls` (`controls.rs`).
//!
//! Buttons (a radio's transfer key, the transponder's IDENT) are actions: setting one to 1 does it, and the item reads
//! 0 again at once. Frequencies are kHz, on the radio's channel spacing.
//!
//! The 172P's panel as listed here (switch names, breaker names and ratings) is FROM MEMORY of the 172P handbook's
//! section 7 and typical 1981 aircraft, UNVERIFIED against a handbook in the repository; the README's systems section
//! keeps the list of what is verified.

/// What kind of control an item is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Off (0) or on (1).
    Switch,
    /// A pull knob: in (0) or out (1); or a plunger.
    Knob,
    /// A circuit breaker: in (1, closed) or out (0, pulled or tripped). Its rating in amperes.
    Breaker(u16),
    /// A momentary action: set to 1 to press; it reads 0.
    Button,
    /// A position on a dial, an integer in its range (wraps for a heading knob).
    Dial,
    /// A frequency, kHz, a multiple of the step.
    Frequency(u16),
    /// A transponder code: four octal digits as the decimal number they read as (0000 to 7777).
    Code,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Switch => "switch",
            Kind::Knob => "knob",
            Kind::Breaker(_) => "breaker",
            Kind::Button => "button",
            Kind::Dial => "dial",
            Kind::Frequency(_) => "frequency",
            Kind::Code => "code",
        }
    }
}

/// One item of the panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Item {
    pub name: &'static str,
    pub kind: Kind,
    pub min: i32,
    pub max: i32,
    /// Position at a start with the engine running (the aircraft as a pilot has it after the run-up).
    pub running: i32,
    /// Position at a cold-and-dark start (`cold_and_dark` in the scenario).
    pub cold: i32,
    /// What it is, for a tooltip.
    pub tip: &'static str,
}

const fn switch(name: &'static str, running: i32, tip: &'static str) -> Item {
    Item { name, kind: Kind::Switch, min: 0, max: 1, running, cold: 0, tip }
}
const fn breaker(name: &'static str, amps: u16, tip: &'static str) -> Item {
    Item { name, kind: Kind::Breaker(amps), min: 0, max: 1, running: 1, cold: 1, tip }
}
const fn button(name: &'static str, tip: &'static str) -> Item {
    Item { name, kind: Kind::Button, min: 0, max: 1, running: 0, cold: 0, tip }
}
const fn com(name: &'static str, khz: i32, tip: &'static str) -> Item {
    Item { name, kind: Kind::Frequency(25), min: 118_000, max: 136_975, running: khz, cold: khz, tip }
}
const fn nav(name: &'static str, khz: i32, tip: &'static str) -> Item {
    Item { name, kind: Kind::Frequency(50), min: 108_000, max: 117_950, running: khz, cold: khz, tip }
}
const fn dial(name: &'static str, min: i32, max: i32, at: i32, tip: &'static str) -> Item {
    Item { name, kind: Kind::Dial, min, max, running: at, cold: at, tip }
}

/// Every item, in the order of their wire index. New items go at the end: the index is what a log's `set` line and
/// a host's `sim_set` name by position, and a saved state stores the values in this order.
pub const ITEMS: [Item; 67] = [
    // Electrical switches (the rocker row below the panel's left side).
    switch("master_battery", 1, "MASTER, battery half (BAT): connects the battery to the bus through the battery contactor"),
    switch("master_alternator", 1, "MASTER, alternator half (ALT): energises the alternator's field through the regulator"),
    switch("avionics_master", 1, "AVIONICS POWER: connects the avionics bus (radios, transponder) to the main bus"),
    switch("beacon", 1, "BCN: the red flashing beacon on the fin"),
    switch("landing_light", 0, "LAND: the landing light in the cowling"),
    switch("taxi_light", 0, "TAXI: the taxi light in the cowling"),
    switch("nav_lights", 0, "NAV: the position lights on the wingtips and tail"),
    switch("strobe", 0, "STROBE: the anti-collision strobes on the wingtips"),
    switch("pitot_heat", 0, "PITOT HT: electric heat for the pitot tube, against ice"),
    // Engine and instruments.
    Item {
        name: "primer",
        kind: Kind::Knob,
        min: 0,
        max: 1,
        running: 0,
        cold: 0,
        tip: "PRIMER: pull out (1) to fill the plunger with fuel, push in (0) to spray it into the intake; turn to lock when in",
    },
    Item {
        name: "alternate_static",
        kind: Kind::Knob,
        min: 0,
        max: 1,
        running: 0,
        cold: 0,
        tip: "ALT STATIC AIR: pull (1) to take static pressure from the cabin when the outside static port is blocked",
    },
    dial("panel_lights", 0, 10, 0, "PANEL LT: dimmer for the instrument and radio lighting, off to bright"),
    switch("dome_light", 0, "DOME LT: the cabin's overhead light"),
    dial("heading_knob", -180_000, 180_000, 0, "Heading indicator knob: push and turn to set the card (degrees turned, cumulative)"),
    dial("attitude_knob", -10, 10, 0, "Attitude indicator knob: raises or lowers the miniature aeroplane against the horizon bar"),
    // Circuit breakers.
    breaker("cb_alternator", 60, "ALT: the alternator's output breaker (push to reset)"),
    breaker("cb_alternator_field", 5, "ALT FLD: the alternator field and over-voltage sensor"),
    breaker("cb_flap", 15, "FLAP: the electric flap motor"),
    breaker("cb_instruments", 5, "INST: the fuel gauges, oil temperature gauge and low-voltage light"),
    breaker("cb_turn_coordinator", 5, "TURN COORD: the turn coordinator's electric gyro"),
    breaker("cb_beacon", 5, "BCN: the beacon"),
    breaker("cb_landing_light", 15, "LAND LT: the landing light"),
    breaker("cb_taxi_light", 10, "TAXI LT: the taxi light"),
    breaker("cb_nav_lights", 5, "NAV LT: the position lights"),
    breaker("cb_strobe", 5, "STROBE: the anti-collision strobes"),
    breaker("cb_pitot_heat", 10, "PITOT HT: the pitot heater"),
    breaker("cb_panel_lights", 5, "PANEL LT: instrument and dome lighting"),
    breaker("cb_avionics", 30, "AVIONICS: the avionics bus feed"),
    breaker("cb_nav_com_1", 5, "NAV/COM 1"),
    breaker("cb_nav_com_2", 5, "NAV/COM 2"),
    breaker("cb_adf", 3, "ADF"),
    breaker("cb_transponder", 3, "XPDR: the transponder"),
    breaker("cb_audio", 3, "AUDIO: the audio panel and marker receiver"),
    // Radios.
    com("com1_active", 121_500, "COM 1 active frequency (kHz); the frequency transmitted and heard"),
    com("com1_standby", 118_000, "COM 1 standby frequency (kHz); tune here, then transfer"),
    button("com1_transfer", "COM 1 transfer key: swaps active and standby"),
    nav("nav1_active", 116_600, "NAV 1 active frequency (kHz): VOR or localizer (and its paired glideslope)"),
    nav("nav1_standby", 109_700, "NAV 1 standby frequency (kHz)"),
    button("nav1_transfer", "NAV 1 transfer key"),
    com("com2_active", 121_500, "COM 2 active frequency (kHz)"),
    com("com2_standby", 118_000, "COM 2 standby frequency (kHz)"),
    button("com2_transfer", "COM 2 transfer key"),
    nav("nav2_active", 117_700, "NAV 2 active frequency (kHz)"),
    nav("nav2_standby", 116_600, "NAV 2 standby frequency (kHz)"),
    button("nav2_transfer", "NAV 2 transfer key"),
    dial("obs1", 0, 359, 0, "NAV 1 course selector (OBS), degrees"),
    dial("obs2", 0, 359, 0, "NAV 2 course selector (OBS), degrees"),
    Item { name: "adf_frequency", kind: Kind::Frequency(1), min: 190, max: 1799, running: 260, cold: 260, tip: "ADF frequency (kHz)" },
    dial("adf_mode", 0, 3, 1, "ADF mode: 0 off, 1 ADF (needle), 2 ANT (aural only), 3 BFO (beat-frequency oscillator)"),
    dial("adf_card", 0, 359, 0, "ADF rotatable compass card, degrees"),
    Item {
        name: "transponder_code",
        kind: Kind::Code,
        min: 0,
        max: 7777,
        running: 1200,
        cold: 1200,
        tip: "Transponder code (four octal digits; 1200 VFR)",
    },
    dial("transponder_mode", 0, 4, 3, "Transponder mode: 0 OFF, 1 SBY, 2 ON (mode A), 3 ALT (mode C), 4 TST"),
    button("transponder_ident", "Transponder IDENT: the special position pulse for 18 s"),
    dial(
        "audio",
        0,
        255,
        0b0000_0101,
        "Audio panel selections, bits: 1 COM 1, 2 COM 2, 4 NAV 1, 8 NAV 2, 16 ADF, 32 DME, 64 MKR, 128 speaker",
    ),
    dial("mic", 1, 2, 1, "Audio panel microphone selector: COM 1 or COM 2"),
    dial("marker", 0, 2, 1, "Marker beacon receiver: 0 LO sensitivity, 1 HI, 2 TEST (lamps lit)"),
    // Preflight: the fuel drains (a sample cup each press).
    button("sump_left", "Left tank sump drain: draws a sample from the bottom of the left tank (water settles there)"),
    button("sump_right", "Right tank sump drain"),
    button("sump_strainer", "Fuel strainer drain: draws a sample from the strainer's bowl, the system's lowest point"),
    // The autopilot (c172::avionics) and the heading indicator's bug.
    dial("heading_bug", 0, 359, 0, "Heading bug on the heading indicator, degrees on its card (the autopilot's HDG mode)"),
    switch("autopilot", 0, "Autopilot engage (AP): on engages it in the modes selected; it disconnects without power or turn gyro"),
    dial(
        "ap_lateral",
        0,
        3,
        0,
        "Autopilot lateral mode: 0 ROL (wings level), 1 HDG (the bug), 2 NAV (NAV 1), 3 APR (NAV 1 with glideslope)",
    ),
    dial("ap_vertical", 0, 1, 0, "Autopilot vertical mode: 0 VS (the selected vertical speed), 1 ALT (holds the altitude when selected)"),
    dial("ap_vs", -1500, 1500, 0, "Autopilot selected vertical speed, ft/min"),
    breaker("cb_autopilot", 5, "AUTOPILOT: the autopilot's computer and servos"),
    // The DME (c172::radios).
    dial("dme_source", 0, 2, 0, "DME channel: 0 NAV 1, 1 HOLD (keeps the channel it had), 2 NAV 2"),
    breaker("cb_dme", 3, "DME"),
];

/// Number of items.
pub const COUNT: usize = ITEMS.len();

/// Index of an item by name.
pub fn index(name: &str) -> Option<usize> {
    ITEMS.iter().position(|i| i.name == name)
}

/// A named item's index, for use inside the core (a missing name is a build defect, caught by the tests).
pub const fn at(name: &str) -> usize {
    let mut i = 0;
    while i < COUNT {
        if eq(ITEMS[i].name.as_bytes(), name.as_bytes()) {
            return i;
        }
        i += 1;
    }
    panic!("no such panel item")
}

const fn eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PanelError {
    /// No item with that name or index.
    Unknown,
    /// Out of the item's range, off its channel spacing, or a transponder code with a digit above 7.
    Value,
}

/// The positions of every item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Panel {
    pub values: [i32; COUNT],
}

impl Panel {
    /// The panel as a pilot leaves it with the engine running.
    pub fn running() -> Panel {
        Panel { values: ITEMS.map(|i| i.running) }
    }
    /// Cold and dark: every switch off, radios as last left.
    pub fn cold() -> Panel {
        Panel { values: ITEMS.map(|i| i.cold) }
    }
    pub fn get(&self, i: usize) -> i32 {
        self.values.get(i).copied().unwrap_or(0)
    }
    pub fn on(&self, i: usize) -> bool {
        self.get(i) != 0
    }
    /// Whether `value` is a position item `i` can take.
    pub fn valid(i: usize, value: i32) -> Result<(), PanelError> {
        let item = ITEMS.get(i).ok_or(PanelError::Unknown)?;
        if value < item.min || value > item.max {
            return Err(PanelError::Value);
        }
        match item.kind {
            Kind::Frequency(step) if (value - item.min) % step as i32 != 0 => Err(PanelError::Value),
            Kind::Code if [value / 1000, value / 100 % 10, value / 10 % 10, value % 10].iter().any(|d| *d > 7) => Err(PanelError::Value),
            _ => Ok(()),
        }
    }
    /// The words a fingerprint and a saved state carry.
    /// Words of the saved state and the fingerprint: each item's offset from its running position as an i32, two to
    /// a word (low half first). A panel as in a running aircraft is all zero words, which a state link's bitmap
    /// drops (web/state-url.js).
    pub const WORDS: usize = COUNT.div_ceil(2);
    pub fn words(&self) -> [u64; Self::WORDS] {
        let delta = |k: usize| self.values.get(k).map_or(0, |v| v.wrapping_sub(ITEMS[k].running)) as u32 as u64;
        core::array::from_fn(|i| delta(2 * i) | (delta(2 * i + 1) << 32))
    }
    /// The reverse of `words`; `None` when an item is out of its range or spacing, or the padding is not zero.
    pub fn from_words(w: &[u64; Self::WORDS]) -> Option<Panel> {
        let half = |k: usize| (w[k / 2] >> (32 * (k % 2))) as u32 as i32;
        if COUNT % 2 == 1 && half(COUNT) != 0 {
            return None;
        }
        let mut values = [0i32; COUNT];
        for (k, v) in values.iter_mut().enumerate() {
            *v = half(k).wrapping_add(ITEMS[k].running);
            Panel::valid(k, *v).ok()?;
        }
        Some(Panel { values })
    }
}

/// Named indices used by the systems.
pub mod id {
    use super::at;
    pub const MASTER_BATTERY: usize = at("master_battery");
    pub const MASTER_ALTERNATOR: usize = at("master_alternator");
    pub const AVIONICS_MASTER: usize = at("avionics_master");
    pub const BEACON: usize = at("beacon");
    pub const LANDING_LIGHT: usize = at("landing_light");
    pub const TAXI_LIGHT: usize = at("taxi_light");
    pub const NAV_LIGHTS: usize = at("nav_lights");
    pub const STROBE: usize = at("strobe");
    pub const PITOT_HEAT: usize = at("pitot_heat");
    pub const PRIMER: usize = at("primer");
    pub const ALTERNATE_STATIC: usize = at("alternate_static");
    pub const PANEL_LIGHTS: usize = at("panel_lights");
    pub const DOME_LIGHT: usize = at("dome_light");
    pub const HEADING_KNOB: usize = at("heading_knob");
    pub const ATTITUDE_KNOB: usize = at("attitude_knob");
    pub const CB_ALTERNATOR: usize = at("cb_alternator");
    pub const CB_ALTERNATOR_FIELD: usize = at("cb_alternator_field");
    pub const CB_FLAP: usize = at("cb_flap");
    pub const CB_INSTRUMENTS: usize = at("cb_instruments");
    pub const CB_TURN_COORDINATOR: usize = at("cb_turn_coordinator");
    pub const CB_BEACON: usize = at("cb_beacon");
    pub const CB_LANDING_LIGHT: usize = at("cb_landing_light");
    pub const CB_TAXI_LIGHT: usize = at("cb_taxi_light");
    pub const CB_NAV_LIGHTS: usize = at("cb_nav_lights");
    pub const CB_STROBE: usize = at("cb_strobe");
    pub const CB_PITOT_HEAT: usize = at("cb_pitot_heat");
    pub const CB_PANEL_LIGHTS: usize = at("cb_panel_lights");
    pub const CB_AVIONICS: usize = at("cb_avionics");
    pub const CB_NAV_COM_1: usize = at("cb_nav_com_1");
    pub const CB_NAV_COM_2: usize = at("cb_nav_com_2");
    pub const CB_ADF: usize = at("cb_adf");
    pub const CB_TRANSPONDER: usize = at("cb_transponder");
    pub const CB_AUDIO: usize = at("cb_audio");
    pub const COM1_ACTIVE: usize = at("com1_active");
    pub const COM1_STANDBY: usize = at("com1_standby");
    pub const COM1_TRANSFER: usize = at("com1_transfer");
    pub const NAV1_ACTIVE: usize = at("nav1_active");
    pub const NAV1_STANDBY: usize = at("nav1_standby");
    pub const NAV1_TRANSFER: usize = at("nav1_transfer");
    pub const COM2_ACTIVE: usize = at("com2_active");
    pub const COM2_STANDBY: usize = at("com2_standby");
    pub const COM2_TRANSFER: usize = at("com2_transfer");
    pub const NAV2_ACTIVE: usize = at("nav2_active");
    pub const NAV2_STANDBY: usize = at("nav2_standby");
    pub const NAV2_TRANSFER: usize = at("nav2_transfer");
    pub const OBS1: usize = at("obs1");
    pub const OBS2: usize = at("obs2");
    pub const ADF_FREQUENCY: usize = at("adf_frequency");
    pub const ADF_MODE: usize = at("adf_mode");
    pub const ADF_CARD: usize = at("adf_card");
    pub const TRANSPONDER_CODE: usize = at("transponder_code");
    pub const TRANSPONDER_MODE: usize = at("transponder_mode");
    pub const TRANSPONDER_IDENT: usize = at("transponder_ident");
    pub const AUDIO: usize = at("audio");
    pub const MIC: usize = at("mic");
    pub const MARKER: usize = at("marker");
    pub const SUMP_LEFT: usize = at("sump_left");
    pub const SUMP_RIGHT: usize = at("sump_right");
    pub const SUMP_STRAINER: usize = at("sump_strainer");
    pub const CB_AUTOPILOT: usize = at("cb_autopilot");
    pub const HEADING_BUG: usize = at("heading_bug");
    pub const AUTOPILOT: usize = at("autopilot");
    pub const AP_LATERAL: usize = at("ap_lateral");
    pub const AP_VERTICAL: usize = at("ap_vertical");
    pub const AP_VS: usize = at("ap_vs");
    pub const DME_SOURCE: usize = at("dme_source");
    pub const CB_DME: usize = at("cb_dme");
}
