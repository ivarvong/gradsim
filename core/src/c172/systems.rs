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

/// Rolling resistance on short dry grass. CALIBRATED (see `Surface::friction`): 0.053 gives 1.150 on the merged model
/// (fd-frontier 96d029f alone wanted 0.046; its aerodynamics with this branch's engine refit roll 811 ft paved, 933 ft
/// grass). fd-highalpha 644560f, with slipstream scrubbing drag, wants 0.043: refit when that model is merged.
pub const GRASS_ROLLING: f64 = 0.053;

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
    /// A magneto fails (its plugs stop firing): the engine runs on the other, rougher; on that magneto alone it stops.
    MagnetoLeft,
    MagnetoRight,
    /// An oil line leaks: the sump empties at about a quart a minute; the pressure falls, the bearings starve.
    OilLeak,
    /// An exhaust valve sticks open: one cylinder of four makes no power, the engine runs rough.
    StuckValve,
    /// The induction is blocked (air box collapsed, filter iced or clogged): a partial power loss.
    Induction,
    /// The voltage regulator fails high: the bus over-voltage trips the alternator's field.
    Regulator,
    /// The battery fails open: no battery on the bus.
    Battery,
    /// A fuel tank's vent is blocked: the tank stops feeding as a vacuum forms.
    VentLeft,
    VentRight,
    /// A short to ground behind a breaker: it trips.
    ShortLandingLight,
    ShortPitotHeat,
    /// The flap motor fails: both flaps stay where they are.
    FlapMotor,
    /// The attitude indicator's gyro fails (a bearing seizes): it stops erecting and wanders, whatever the suction.
    AttitudeIndicator,
    /// The heading indicator's gyro fails likewise: the card wanders.
    HeadingIndicator,
    /// The turn coordinator's motor fails: its rotor runs down, its flag shows (and the autopilot disconnects).
    TurnCoordinator,
    /// A nav receiver fails: its flag shows.
    Nav1,
    Nav2,
    /// The electric trim runs away nose down while it has power (the autopilot's breaker stops it).
    TrimRunaway,
    /// A brake loses its fluid: no braking on that side.
    BrakeLeft,
    BrakeRight,
    /// The DME fails: its display blanks.
    Dme,
    /// The transponder fails: no replies.
    Transponder,
    /// The altitude encoder fails: the transponder replies without its altitude (mode C lost).
    Encoder,
    /// The ADF fails: its needle stops where it was.
    Adf,
}

impl System {
    /// In the order of their bits; new failures go at the end.
    pub const ALL: [System; 32] = [
        System::Engine,
        System::FlapLeft,
        System::FlapRight,
        System::Pitot,
        System::PitotAndDrain,
        System::Static,
        System::Alternator,
        System::Vacuum,
        System::MagnetoLeft,
        System::MagnetoRight,
        System::OilLeak,
        System::StuckValve,
        System::Induction,
        System::Regulator,
        System::Battery,
        System::VentLeft,
        System::VentRight,
        System::ShortLandingLight,
        System::ShortPitotHeat,
        System::FlapMotor,
        System::AttitudeIndicator,
        System::HeadingIndicator,
        System::TurnCoordinator,
        System::Nav1,
        System::Nav2,
        System::TrimRunaway,
        System::BrakeLeft,
        System::BrakeRight,
        System::Dme,
        System::Transponder,
        System::Encoder,
        System::Adf,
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
            System::MagnetoLeft => "magneto_left",
            System::MagnetoRight => "magneto_right",
            System::OilLeak => "oil_leak",
            System::StuckValve => "stuck_valve",
            System::Induction => "induction",
            System::Regulator => "regulator",
            System::Battery => "battery",
            System::VentLeft => "vent_left",
            System::VentRight => "vent_right",
            System::ShortLandingLight => "short_landing_light",
            System::ShortPitotHeat => "short_pitot_heat",
            System::FlapMotor => "flap_motor",
            System::AttitudeIndicator => "attitude_indicator",
            System::HeadingIndicator => "heading_indicator",
            System::TurnCoordinator => "turn_coordinator",
            System::Nav1 => "nav1",
            System::Nav2 => "nav2",
            System::TrimRunaway => "trim_runaway",
            System::BrakeLeft => "brake_left",
            System::BrakeRight => "brake_right",
            System::Dme => "dme",
            System::Transponder => "transponder",
            System::Encoder => "encoder",
            System::Adf => "adf",
        }
    }
    pub fn parse(word: &str) -> Option<System> {
        System::ALL.into_iter().find(|s| s.name() == word)
    }
    pub fn bit(self) -> u64 {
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

/// The brakes (Cleveland single-disc, one a main wheel): the heat the disc and its linings hold, J/K (a steel disc of
/// about 1.4 kg at 460 J/kg K plus the linings and caliper's share). ESTIMATE: no 172P figure is public.
pub const BRAKE_HEAT_CAPACITY: f64 = 800.0;
/// The disc's cooling time constant parked, s, shortened by the air past it: tau / (1 + v / BRAKE_COOLING_SPEED).
/// ESTIMATES (a hot brake takes some ten minutes to cool on the ramp).
pub const BRAKE_COOLING: f64 = 600.0;
pub const BRAKE_COOLING_SPEED: f64 = 15.0;
/// Fade: organic linings hold their friction to about 250 K above the air (about 265 C) and lose half by 450 K
/// above. ESTIMATES typical of organic linings.
pub const BRAKE_FADE_ONSET: f64 = 250.0;
pub const BRAKE_FADE_FULL: f64 = 450.0;
pub const BRAKE_FADE_LOSS: f64 = 0.5;

/// The share of its friction a brake keeps at `rise` K above the air.
pub fn brake_fade(rise: f64) -> f64 {
    1.0 - BRAKE_FADE_LOSS * ((rise - BRAKE_FADE_ONSET) / (BRAKE_FADE_FULL - BRAKE_FADE_ONSET)).clamp(0.0, 1.0)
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
    /// The vacuum gyros' rotor speed as a fraction of normal.
    pub spin: f64,
    /// The attitude gyro's vertical, tipped from the local vertical: its north and east components over its down
    /// component (`c172::instruments`). Zero when erect.
    pub ai_error: [f64; 2],
    /// The heading indicator's level reading less the true heading, rad (the card's error: the Earth's rate, its own
    /// precession, the knob).
    pub dg_error: f64,
    /// The turn coordinator's electric rotor speed as a fraction of normal, and its needle's sensed rate, rad/s.
    pub tc_spin: f64,
    pub tc_rate: f64,
    /// The inclinometer ball, rad, right positive.
    pub ball: f64,
    /// The compass card's reading (rad) and its rate of turn (rad/s).
    pub compass: [f64; 2],
    /// Share of the pitot tube's opening covered by ice.
    pub pitot_ice: f64,
}

/// VSI lag time constant, s: the PHAK's 6 to 9 s to settle is about three time constants. ESTIMATE.
pub const VSI_LAG: f64 = 2.5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Systems {
    pub surface: Surface,
    pub schedule: [Option<Scheduled>; MAX_FAILURES],
    /// Failed systems (bits of `System::bit`).
    pub failed: u64,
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
    /// Each main wheel's brake disc above the outside air, K (left, right): zero when cold.
    pub brakes: [f64; 2],
    pub autopilot: super::avionics::Autopilot,
    /// The DME and the transponder (`radios`).
    pub radios: super::radios::Radios,
}

impl Systems {
    pub fn has(&self, s: System) -> bool {
        self.failed & s.bit() != 0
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
            self.failed,
            self.strikes as u64,
            self.touching as u64,
            self.strike_time.to_bits(),
            self.strike_parts as u64,
            self.touchdown.is_some() as u64,
        ]
        .into_iter()
        .chain(schedule)
        .chain(
            [
                i.pitot_trapped,
                i.static_trapped,
                i.vsi,
                i.last_altitude,
                i.spin,
                i.ai_error[0],
                i.ai_error[1],
                i.dg_error,
                i.tc_spin,
                i.tc_rate,
                i.ball,
                i.compass[0],
                i.compass[1],
                i.pitot_ice,
            ]
            .map(f64::to_bits),
        )
        .chain([self.air_time.to_bits()])
        .chain(touchdown)
        .chain(self.brakes.map(f64::to_bits))
        .chain(self.autopilot.words())
        .chain(self.radios.words())
    }
}
