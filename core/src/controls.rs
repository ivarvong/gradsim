//! Pilot inputs of the Cessna 172P. On the wire and in logs a control is an integer (thousandths of travel for
//! axes and levers, a position number for switches, hundredths of an inch of mercury for the altimeter), so a
//! recorded flight replays from exactly the values that flew it.
//!
//! The first six are the controls every earlier log carries (`LEGACY`); format 2 and 3 logs read with the
//! cockpit's other controls at their defaults (`Controls::NEUTRAL`) and the one brake applied to both wheels.
use crate::num::Scalar;

pub const SCALE: i32 = 1000;
pub const COUNT: usize = 13;
pub const NAMES: [&str; COUNT] = [
    "pitch",
    "roll",
    "yaw",
    "trim",
    "throttle",
    "brake_left",
    "brake_right",
    "flaps",
    "mixture",
    "carb_heat",
    "magnetos",
    "fuel_selector",
    "altimeter",
];
/// The controls of a format 2 or 3 log, in their order.
pub const LEGACY: [&str; 6] = ["pitch", "roll", "yaw", "trim", "throttle", "brake"];
/// Switch positions on the wire, in order, for hosts (the schema lists them).
pub const FLAP_POSITIONS: [&str; 4] = ["0", "10", "20", "30"];
pub const MAGNETO_POSITIONS: [&str; 5] = ["off", "right", "left", "both", "start"];
pub const FUEL_POSITIONS: [&str; 4] = ["off", "left", "both", "right"];
/// The altimeter's Kollsman window, hundredths of an inch of mercury (CHOSEN: 28.10 to 31.00, the range of a
/// typical light-aircraft altimeter; from memory, unverified).
pub const KOLLSMAN_RANGE: (i32, i32) = (2810, 3100);
pub const STANDARD_SETTING: i32 = 2992;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ControlError {
    OutOfRange { control: &'static str, value: i32 },
    NotFinite { control: &'static str },
}

/// A bidirectional axis in thousandths, guaranteed within [-1000, 1000].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Axis(i16);

/// A one-way lever in thousandths, guaranteed within [0, 1000].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lever(i16);

impl Axis {
    pub const CENTRE: Axis = Axis(0);
    pub(crate) fn parse(control: &'static str, value: i32) -> Result<Axis, ControlError> {
        if (-SCALE..=SCALE).contains(&value) {
            Ok(Axis(value as i16))
        } else {
            Err(ControlError::OutOfRange { control, value })
        }
    }
    pub fn get(self) -> f64 {
        self.0 as f64 / SCALE as f64
    }
    pub fn raw(self) -> i32 {
        self.0 as i32
    }
}

impl Lever {
    pub const OFF: Lever = Lever(0);
    pub const FULL: Lever = Lever(SCALE as i16);
    pub(crate) fn parse(control: &'static str, value: i32) -> Result<Lever, ControlError> {
        if (0..=SCALE).contains(&value) {
            Ok(Lever(value as i16))
        } else {
            Err(ControlError::OutOfRange { control, value })
        }
    }
    pub fn get(self) -> f64 {
        self.0 as f64 / SCALE as f64
    }
    pub fn raw(self) -> i32 {
        self.0 as i32
    }
}

/// The wing flap selector's detents (the 172P's flap lever has detents at 0, 10, 20 and 30 degrees).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlapLever {
    Up,
    Ten,
    Twenty,
    Thirty,
}

impl FlapLever {
    pub const ALL: [FlapLever; 4] = [FlapLever::Up, FlapLever::Ten, FlapLever::Twenty, FlapLever::Thirty];
    pub fn degrees(self) -> f64 {
        match self {
            FlapLever::Up => 0.0,
            FlapLever::Ten => 10.0,
            FlapLever::Twenty => 20.0,
            FlapLever::Thirty => 30.0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Magnetos {
    Off,
    Right,
    Left,
    Both,
    /// Both magnetos with the starter engaged (the key held past BOTH).
    Start,
}

impl Magnetos {
    pub const ALL: [Magnetos; 5] = [Magnetos::Off, Magnetos::Right, Magnetos::Left, Magnetos::Both, Magnetos::Start];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuelSelector {
    Off,
    Left,
    Both,
    Right,
}

impl FuelSelector {
    pub const ALL: [FuelSelector; 4] = [FuelSelector::Off, FuelSelector::Left, FuelSelector::Both, FuelSelector::Right];
}

/// An altimeter setting in hundredths of an inch of mercury, within the Kollsman window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kollsman(i16);

impl Kollsman {
    pub const STANDARD: Kollsman = Kollsman(STANDARD_SETTING as i16);
    pub(crate) fn parse(control: &'static str, value: i32) -> Result<Kollsman, ControlError> {
        if (KOLLSMAN_RANGE.0..=KOLLSMAN_RANGE.1).contains(&value) {
            Ok(Kollsman(value as i16))
        } else {
            Err(ControlError::OutOfRange { control, value })
        }
    }
    /// The setting in inches of mercury.
    pub fn inches(self) -> f64 {
        self.0 as f64 / 100.0
    }
    pub fn raw(self) -> i32 {
        self.0 as i32
    }
}

fn position<T: Copy>(all: &[T], control: &'static str, value: i32) -> Result<T, ControlError> {
    usize::try_from(value).ok().and_then(|i| all.get(i).copied()).ok_or(ControlError::OutOfRange { control, value })
}

fn index<T: PartialEq>(all: &[T], x: T) -> i32 {
    all.iter().position(|y| *y == x).map_or(0, |i| i as i32)
}

/// The controls as the force model reads them: every axis and lever a real number (axes -1..1, levers 0..1), the
/// switches as they are. The wire's integers become these at the boundary (`From<&Controls>`: exactly the value
/// `Axis::get` and `Lever::get` give), so a model can be trimmed and differentiated in controls that are not
/// multiples of a thousandth. The flap lever and the altimeter setting are not here: the forces read the flaps'
/// deflection from the vehicle's state.
///
/// The nine continuous controls are in a scalar `T`: `f64` for the simulator, a number carrying derivatives when
/// the model is differentiated in them. The two switches are positions, not numbers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Inputs<T = f64> {
    pub pitch: T,
    pub roll: T,
    pub yaw: T,
    pub trim: T,
    pub throttle: T,
    pub brake_left: T,
    pub brake_right: T,
    pub mixture: T,
    pub carb_heat: T,
    pub magnetos: Magnetos,
    pub fuel_selector: FuelSelector,
}

impl Inputs {
    /// The continuous controls, in the order of `Inputs::to_array`.
    pub const CONTINUOUS: [&'static str; 9] =
        ["pitch", "roll", "yaw", "trim", "throttle", "brake_left", "brake_right", "mixture", "carb_heat"];
}

impl<T: Scalar> Inputs<T> {
    /// The continuous controls as a vector (`Inputs::CONTINUOUS` names them).
    pub fn to_array(&self) -> [T; 9] {
        [self.pitch, self.roll, self.yaw, self.trim, self.throttle, self.brake_left, self.brake_right, self.mixture, self.carb_heat]
    }
    /// The inputs with these continuous controls and the given switches.
    pub fn from_array(u: [T; 9], magnetos: Magnetos, fuel_selector: FuelSelector) -> Inputs<T> {
        let [pitch, roll, yaw, trim, throttle, brake_left, brake_right, mixture, carb_heat] = u;
        Inputs { pitch, roll, yaw, trim, throttle, brake_left, brake_right, mixture, carb_heat, magnetos, fuel_selector }
    }
}

impl<T: Scalar> From<&Controls> for Inputs<T> {
    fn from(u: &Controls) -> Inputs<T> {
        Inputs {
            pitch: T::from_f64(u.pitch.get()),
            roll: T::from_f64(u.roll.get()),
            yaw: T::from_f64(u.yaw.get()),
            trim: T::from_f64(u.trim.get()),
            throttle: T::from_f64(u.throttle.get()),
            brake_left: T::from_f64(u.brake_left.get()),
            brake_right: T::from_f64(u.brake_right.get()),
            mixture: T::from_f64(u.mixture.get()),
            carb_heat: T::from_f64(u.carb_heat.get()),
            magnetos: u.magnetos,
            fuel_selector: u.fuel_selector,
        }
    }
}

impl<T: Scalar> From<&Inputs<T>> for Inputs<T> {
    fn from(u: &Inputs<T>) -> Inputs<T> {
        *u
    }
}

/// Sign convention: pitch + is nose up, roll + is right wing down, yaw + is nose right (right pedal).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Controls {
    pub pitch: Axis,
    pub roll: Axis,
    pub yaw: Axis,
    pub trim: Axis,
    pub throttle: Lever,
    pub brake_left: Lever,
    pub brake_right: Lever,
    pub flaps: FlapLever,
    /// Full forward (1000) is full rich; full aft (0) is idle cut-off.
    pub mixture: Lever,
    /// Carburettor heat: 0 cold, 1000 full hot.
    pub carb_heat: Lever,
    pub magnetos: Magnetos,
    pub fuel_selector: FuelSelector,
    pub altimeter: Kollsman,
}

impl Controls {
    /// Everything centred or off, mixture full rich, magnetos on both, fuel on both, flaps up, altimeter at 29.92.
    pub const NEUTRAL: Controls = Controls {
        pitch: Axis::CENTRE,
        roll: Axis::CENTRE,
        yaw: Axis::CENTRE,
        trim: Axis::CENTRE,
        throttle: Lever::OFF,
        brake_left: Lever::OFF,
        brake_right: Lever::OFF,
        flaps: FlapLever::Up,
        mixture: Lever::FULL,
        carb_heat: Lever::OFF,
        magnetos: Magnetos::Both,
        fuel_selector: FuelSelector::Both,
        altimeter: Kollsman::STANDARD,
    };

    /// Parse wire values in `NAMES` order. Out-of-range values are errors, never clamped.
    pub fn parse(raw: [i32; COUNT]) -> Result<Controls, ControlError> {
        Ok(Controls {
            pitch: Axis::parse(NAMES[0], raw[0])?,
            roll: Axis::parse(NAMES[1], raw[1])?,
            yaw: Axis::parse(NAMES[2], raw[2])?,
            trim: Axis::parse(NAMES[3], raw[3])?,
            throttle: Lever::parse(NAMES[4], raw[4])?,
            brake_left: Lever::parse(NAMES[5], raw[5])?,
            brake_right: Lever::parse(NAMES[6], raw[6])?,
            flaps: position(&FlapLever::ALL, NAMES[7], raw[7])?,
            mixture: Lever::parse(NAMES[8], raw[8])?,
            carb_heat: Lever::parse(NAMES[9], raw[9])?,
            magnetos: position(&Magnetos::ALL, NAMES[10], raw[10])?,
            fuel_selector: position(&FuelSelector::ALL, NAMES[11], raw[11])?,
            altimeter: Kollsman::parse(NAMES[12], raw[12])?,
        })
    }

    /// Parse the six controls of a format 2 or 3 log (`LEGACY` order): the one brake goes to both wheels and
    /// every other control takes its `NEUTRAL` position.
    pub fn parse_legacy(raw: [i32; 6]) -> Result<Controls, ControlError> {
        let brake = Lever::parse(LEGACY[5], raw[5])?;
        Ok(Controls {
            pitch: Axis::parse(LEGACY[0], raw[0])?,
            roll: Axis::parse(LEGACY[1], raw[1])?,
            yaw: Axis::parse(LEGACY[2], raw[2])?,
            trim: Axis::parse(LEGACY[3], raw[3])?,
            throttle: Lever::parse(LEGACY[4], raw[4])?,
            brake_left: brake,
            brake_right: brake,
            ..Controls::NEUTRAL
        })
    }

    /// Quantise analogue positions of the six legacy controls (pitch, roll, yaw, trim, throttle, both brakes);
    /// the rest at `NEUTRAL`. Saturation at the stops is what a physical control does; a non-finite position is a
    /// host bug and is reported.
    pub fn from_analog(raw: [f64; 6]) -> Result<Controls, ControlError> {
        let mut wire = [0i32; 6];
        for (i, x) in raw.iter().enumerate() {
            if !x.is_finite() {
                return Err(ControlError::NotFinite { control: LEGACY[i] });
            }
            let lo = if i < 4 { -1.0 } else { 0.0 };
            wire[i] = (x.clamp(lo, 1.0) * SCALE as f64).round() as i32;
        }
        Controls::parse_legacy(wire)
    }

    pub fn wire(&self) -> [i32; COUNT] {
        [
            self.pitch.raw(),
            self.roll.raw(),
            self.yaw.raw(),
            self.trim.raw(),
            self.throttle.raw(),
            self.brake_left.raw(),
            self.brake_right.raw(),
            index(&FlapLever::ALL, self.flaps),
            self.mixture.raw(),
            self.carb_heat.raw(),
            index(&Magnetos::ALL, self.magnetos),
            index(&FuelSelector::ALL, self.fuel_selector),
            self.altimeter.raw(),
        ]
    }
}
