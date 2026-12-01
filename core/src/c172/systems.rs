//! The Cessna's systems beyond the airframe and engine, and what a scenario can break: the runway surface, scheduled
//! failures, the pitot-static and vacuum instruments, the electrical system, strikes, and the touchdown record.
//! All of it is discrete state, advanced once per tick (`C172::update`), never inside the integration.
//!
//! Sources: PHAK (FAA-H-8083-25C) chapter 8 for the pitot-static and gyro instruments (a blocked pitot with the drain
//! open reads zero; with the drain blocked it acts as an altimeter; a blocked static port freezes the altimeter and
//! the VSI and makes the airspeed read low in a climb; the VSI lags 6 to 9 s). Values marked ESTIMATE, CHOSEN or
//! FROM MEMORY are listed in the README.

/// Runway surface, from the scenario (`runway dry|wet|grass`); it scales the tyres' friction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Dry,
    Wet,
    Grass,
}

/// Friction of a surface: rolling resistance, extra friction under full braking, and the tyres' peak side friction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Friction {
    pub rolling: f64,
    pub braking: f64,
    pub side: f64,
}

impl Surface {
    pub const ALL: [Surface; 3] = [Surface::Dry, Surface::Wet, Surface::Grass];
    pub fn name(self) -> &'static str {
        match self {
            Surface::Dry => "dry",
            Surface::Wet => "wet",
            Surface::Grass => "grass",
        }
    }
    pub fn parse(word: &str) -> Option<Surface> {
        Surface::ALL.into_iter().find(|s| s.name() == word)
    }
    /// Dry paved: rolling 0.02 and peak side friction 0.7 (ESTIMATES, typical light-aircraft values). Braking 0.46 is
    /// an ESTIMATE in the same range, chosen so the maximum-braking landing roll stays within 15 % of the POH once
    /// the propeller is the measured blade, which drags less on the roll-out than the old estimated planform did.
    /// Wet: braking and side friction halved (ESTIMATE). Grass (short, dry, firm): rolling resistance CALIBRATED so the
    /// take-off ground roll grows by the PHAK's 15 % (figure 11-24's note), braking and side friction ESTIMATES.
    pub fn friction(self) -> Friction {
        match self {
            Surface::Dry => Friction { rolling: 0.02, braking: 0.46, side: 0.7 },
            Surface::Wet => Friction { rolling: 0.02, braking: 0.2, side: 0.35 },
            Surface::Grass => Friction { rolling: GRASS_ROLLING, braking: 0.3, side: 0.5 },
        }
    }
    pub fn code(self) -> u64 {
        Surface::ALL.iter().position(|s| *s == self).map_or(0, |i| i as u64)
    }
}

/// Rolling resistance on short dry grass. CALIBRATED (see `Surface::friction`).
pub const GRASS_ROLLING: f64 = 0.056;

/// What a scenario can make fail.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum System {
    /// The engine stops firing (it windmills or stops, as the airspeed allows).
    Engine,
    /// The flap drive on one side stops where it is: an asymmetric flap if the other side moves on.
    FlapLeft,
    FlapRight,
    /// The pitot tube's ram opening blocked, its drain open: the airspeed falls to zero (PHAK ch. 8).
    Pitot,
    /// Ram opening and drain both blocked: the pitot pressure is trapped and the airspeed indicator acts as an
    /// altimeter, reading higher in a climb (PHAK ch. 8).
    PitotAndDrain,
    /// The static port blocked: the altimeter freezes, the VSI goes to zero, the airspeed reads low in a climb and
    /// high in a descent (PHAK ch. 8).
    Static,
    /// The alternator stops charging: the battery carries the bus until it runs down.
    Alternator,
    /// The engine-driven vacuum pump fails: the attitude and heading indicators run down and drift.
    Vacuum,
}

impl System {
    pub const ALL: [System; 8] = [
        System::Engine,
        System::FlapLeft,
        System::FlapRight,
        System::Pitot,
        System::PitotAndDrain,
        System::Static,
        System::Alternator,
        System::Vacuum,
    ];
    pub fn name(self) -> &'static str {
        match self {
            System::Engine => "engine",
            System::FlapLeft => "flap_left",
            System::FlapRight => "flap_right",
            System::Pitot => "pitot",
            System::PitotAndDrain => "pitot_and_drain",
            System::Static => "static",
            System::Alternator => "alternator",
            System::Vacuum => "vacuum",
        }
    }
    pub fn parse(word: &str) -> Option<System> {
        System::ALL.into_iter().find(|s| s.name() == word)
    }
    pub fn bit(self) -> u32 {
        1 << System::ALL.iter().position(|s| *s == self).unwrap_or(0)
    }
    pub fn code(self) -> u64 {
        System::ALL.iter().position(|s| *s == self).map_or(0, |i| i as u64)
    }
}

/// When a scheduled failure happens.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Trigger {
    /// At this many seconds into the flight (0: from the start).
    At(f64),
    /// The first tick the aircraft is higher than this above the ground, m (an engine failure after take-off).
    Above(f64),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scheduled {
    pub system: System,
    pub trigger: Trigger,
}

/// At most this many failures a scenario.
pub const MAX_FAILURES: usize = 8;

/// Strikes: parts that touched the ground without ending the flight (bits of `Systems::strikes`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Strike {
    /// A propeller tip touched: the engine is failed (sudden stoppage is an inspection item; here it stops firing).
    Propeller,
    LeftWingtip,
    RightWingtip,
    /// The tail tie-down ring or tail cone: an over-rotation.
    Tail,
}

impl Strike {
    pub const ALL: [Strike; 4] = [Strike::Propeller, Strike::LeftWingtip, Strike::RightWingtip, Strike::Tail];
    pub fn name(self) -> &'static str {
        match self {
            Strike::Propeller => "propeller",
            Strike::LeftWingtip => "left_wingtip",
            Strike::RightWingtip => "right_wingtip",
            Strike::Tail => "tail",
        }
    }
    pub fn bit(self) -> u32 {
        1 << Strike::ALL.iter().position(|s| *s == self).unwrap_or(0)
    }
}

/// The wheel or point that touched first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wheel {
    Nose,
    Left,
    Right,
    Tail,
}

impl Wheel {
    /// In the order of the airframe's gear legs.
    pub const ALL: [Wheel; 4] = [Wheel::Nose, Wheel::Left, Wheel::Right, Wheel::Tail];
    pub fn name(self) -> &'static str {
        match self {
            Wheel::Nose => "nose",
            Wheel::Left => "left",
            Wheel::Right => "right",
            Wheel::Tail => "tail",
        }
    }
    pub fn code(self) -> u64 {
        Wheel::ALL.iter().position(|w| *w == self).map_or(0, |i| i as u64)
    }
}

/// The moment the aircraft last touched down after at least `MIN_AIR_TIME` in the air: where and how, in inertial
/// terms. The snapshot turns it into runway terms (sink rate, drift, crab, distance from the threshold and the
/// centreline) against the session's anchor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Touchdown {
    pub time: f64,
    pub pos: [f64; 3],
    pub vel: [f64; 3],
    /// Attitude quaternion, w x y z.
    pub att: [f64; 4],
    pub first: Wheel,
}

/// Seconds in the air before a contact counts as a touchdown. CHOSEN (a bounce of less is the same landing).
pub const MIN_AIR_TIME: f64 = 1.0;

/// The instruments' own state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Instruments {
    /// Pressure trapped in the pitot line (Pa) once both its openings are blocked.
    pub pitot_trapped: f64,
    /// Pressure trapped in the static line (Pa) once the port is blocked.
    pub static_trapped: f64,
    /// The VSI's reading, m/s (up), and the pressure altitude it saw last tick, m.
    pub vsi: f64,
    pub last_altitude: f64,
    /// Gyro rotor speed as a fraction of normal (the vacuum system's instruments).
    pub spin: f64,
    /// Errors of the attitude indicator (pitch, roll) and the heading indicator, rad.
    pub ai_error: [f64; 2],
    pub dg_error: f64,
    /// Battery charge, ampere-seconds.
    pub battery: f64,
}

/// VSI lag time constant, s: the PHAK's 6 to 9 s to settle is about three time constants. ESTIMATE.
pub const VSI_LAG: f64 = 2.5;
/// Gyro run-down time constant after a vacuum failure, s. FROM MEMORY, UNVERIFIED (air-driven gyros keep usable
/// indications for a few minutes).
pub const GYRO_RUNDOWN: f64 = 180.0;
/// Drift rates of a running-down gyro at zero rotor speed, rad/s: the attitude indicator's roll and pitch, the
/// heading indicator. CHOSEN (the direction of drift is arbitrary; these turn the indications into nonsense within
/// a few minutes, as instructors describe).
pub const AI_DRIFT: [f64; 2] = [0.004, 0.012];
pub const DG_DRIFT: f64 = 0.010;
/// Battery: 24 V, 12.75 A h (FROM MEMORY, UNVERIFIED for the 172P), the bus drawing 15 A with radios on (ESTIMATE).
pub const BATTERY_CAPACITY: f64 = 12.75 * 3600.0;
pub const BUS_LOAD: f64 = 15.0;
/// The alternator holds the bus at 28 V; on the battery alone it falls from 24 V toward 20 V as the charge goes, and
/// below `BUS_DEAD` the electric flap motor and fuel gauges stop. ESTIMATES.
pub const BUS_DEAD: f64 = 18.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Systems {
    pub surface: Surface,
    pub schedule: [Option<Scheduled>; MAX_FAILURES],
    /// Failed systems (bits of `System::bit`).
    pub failed: u32,
    pub instruments: Instruments,
    /// Strikes so far (bits of `Strike::bit`), latched for the flight.
    pub strikes: u32,
    /// Parts touching the ground this tick (bits of `Strike::bit`): a strike is an event when one starts to touch.
    pub touching: u32,
    /// The last strike event: its time (s; negative before any) and the parts that began touching then.
    pub strike_time: f64,
    pub strike_parts: u32,
    pub touchdown: Option<Touchdown>,
    /// Seconds since a wheel last touched.
    pub air_time: f64,
}

impl Systems {
    pub fn has(&self, s: System) -> bool {
        self.failed & s.bit() != 0
    }

    /// Bus voltage, V.
    pub fn bus_voltage(&self) -> f64 {
        if !self.has(System::Alternator) {
            28.0
        } else if self.instruments.battery <= 0.0 {
            0.0
        } else {
            20.0 + 4.0 * (self.instruments.battery / BATTERY_CAPACITY).clamp(0.0, 1.0)
        }
    }

    /// Battery current, A (positive charging).
    pub fn ammeter(&self) -> f64 {
        match (self.has(System::Alternator), self.instruments.battery > 0.0) {
            (false, _) => 2.0,
            (true, true) => -BUS_LOAD,
            (true, false) => 0.0,
        }
    }

    pub fn bus_alive(&self) -> bool {
        self.bus_voltage() >= BUS_DEAD
    }

    pub fn words(&self) -> impl Iterator<Item = u64> + '_ {
        let i = &self.instruments;
        let schedule = self.schedule.iter().flat_map(|s| match s {
            None => [0, 0, 0],
            Some(Scheduled { system, trigger: Trigger::At(t) }) => [1, system.code(), t.to_bits()],
            Some(Scheduled { system, trigger: Trigger::Above(h) }) => [2, system.code(), h.to_bits()],
        });
        let touchdown = self
            .touchdown
            .iter()
            .flat_map(|t| [t.time].into_iter().chain(t.pos).chain(t.vel).chain(t.att).map(f64::to_bits).chain([t.first.code()]));
        [
            self.surface.code(),
            self.failed as u64,
            self.strikes as u64,
            self.touching as u64,
            self.strike_time.to_bits(),
            self.strike_parts as u64,
            self.touchdown.is_some() as u64,
        ]
        .into_iter()
        .chain(schedule)
        .chain(
            [i.pitot_trapped, i.static_trapped, i.vsi, i.last_altitude, i.spin, i.ai_error[0], i.ai_error[1], i.dg_error, i.battery]
                .map(f64::to_bits),
        )
        .chain([self.air_time.to_bits()])
        .chain(touchdown)
    }
}
