//! The SR-71A's controls. On the wire and in logs every control is an integer, thousandths for the continuous
//! ones and a small index for the switches, in `NAMES` order; parsing rejects anything out of range.
use crate::controls::{Axis, ControlError, Lever, SCALE};

pub const COUNT: usize = 12;
pub const NAMES: [&str; COUNT] =
    ["pitch", "roll", "yaw", "trim", "power_left", "power_right", "brake", "gear", "chute", "unstart_test", "restart", "sas"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GearLever {
    Up,
    Down,
}

/// The drag chute handle: stowed, pulled to deploy, pushed forward to jettison.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChuteHandle {
    Stowed,
    Deploy,
    Jettison,
}

/// Commands an inlet unstart on one side, for tests and training. Recorded like any other control, so a
/// flight with a commanded unstart replays exactly. The manual prohibits intentional unstarts (section V).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnstartTest {
    None,
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Switch {
    Off,
    On,
}

/// Sign conventions as the C172's: pitch + nose up, roll + right wing down, yaw + nose right.
/// `restart` is the inlet restart switches (both inlets to the restart configuration while on).
/// `sas` records whether the pilot had the stability augmentation engaged. It has no effect inside the core:
/// the SAS is an extension whose surface commands arrive in pitch, roll and yaw (see README).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Controls {
    pub pitch: Axis,
    pub roll: Axis,
    pub yaw: Axis,
    pub trim: Axis,
    pub power: [Lever; 2],
    pub brake: Lever,
    pub gear: GearLever,
    pub chute: ChuteHandle,
    pub unstart: UnstartTest,
    pub restart: Switch,
    pub sas: Switch,
}

fn pick<T: Copy>(control: &'static str, value: i32, options: &[T]) -> Result<T, ControlError> {
    usize::try_from(value).ok().and_then(|i| options.get(i).copied()).ok_or(ControlError::OutOfRange { control, value })
}

impl Controls {
    /// Parked: idle power, brakes on, gear down, everything else neutral.
    pub const PARKED: Controls = Controls {
        pitch: Axis::CENTRE,
        roll: Axis::CENTRE,
        yaw: Axis::CENTRE,
        trim: Axis::CENTRE,
        power: [Lever::OFF, Lever::OFF],
        brake: Lever::OFF,
        gear: GearLever::Down,
        chute: ChuteHandle::Stowed,
        unstart: UnstartTest::None,
        restart: Switch::Off,
        sas: Switch::Off,
    };

    pub fn parse(raw: [i32; COUNT]) -> Result<Controls, ControlError> {
        Ok(Controls {
            pitch: Axis::parse(NAMES[0], raw[0])?,
            roll: Axis::parse(NAMES[1], raw[1])?,
            yaw: Axis::parse(NAMES[2], raw[2])?,
            trim: Axis::parse(NAMES[3], raw[3])?,
            power: [Lever::parse(NAMES[4], raw[4])?, Lever::parse(NAMES[5], raw[5])?],
            brake: Lever::parse(NAMES[6], raw[6])?,
            gear: pick(NAMES[7], raw[7], &[GearLever::Up, GearLever::Down])?,
            chute: pick(NAMES[8], raw[8], &[ChuteHandle::Stowed, ChuteHandle::Deploy, ChuteHandle::Jettison])?,
            unstart: pick(NAMES[9], raw[9], &[UnstartTest::None, UnstartTest::Left, UnstartTest::Right])?,
            restart: pick(NAMES[10], raw[10], &[Switch::Off, Switch::On])?,
            sas: pick(NAMES[11], raw[11], &[Switch::Off, Switch::On])?,
        })
    }

    pub fn wire(&self) -> [i32; COUNT] {
        let gear = match self.gear {
            GearLever::Up => 0,
            GearLever::Down => 1,
        };
        let chute = match self.chute {
            ChuteHandle::Stowed => 0,
            ChuteHandle::Deploy => 1,
            ChuteHandle::Jettison => 2,
        };
        let unstart = match self.unstart {
            UnstartTest::None => 0,
            UnstartTest::Left => 1,
            UnstartTest::Right => 2,
        };
        let switch = |s: Switch| match s {
            Switch::Off => 0,
            Switch::On => 1,
        };
        [
            self.pitch.raw(),
            self.roll.raw(),
            self.yaw.raw(),
            self.trim.raw(),
            self.power[0].raw(),
            self.power[1].raw(),
            self.brake.raw(),
            gear,
            chute,
            unstart,
            switch(self.restart),
            switch(self.sas),
        ]
    }

    /// The largest value each control accepts on the wire (the smallest is -SCALE for axes, 0 otherwise).
    pub const MAX: [i32; COUNT] = [SCALE, SCALE, SCALE, SCALE, SCALE, SCALE, SCALE, 1, 2, 2, 1, 1];
}
