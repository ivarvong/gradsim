//! Simulation time. The authoritative clock is an integer tick count; seconds are derived.

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Tick(pub u64);

impl Tick {
    pub fn next(self) -> Tick {
        Tick(self.0 + 1)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TimeError {
    /// A timestep must be finite and strictly positive.
    BadTimestep,
}

/// A validated fixed timestep in seconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Dt(f64);

impl Dt {
    pub fn parse(seconds: f64) -> Result<Dt, TimeError> {
        if seconds.is_finite() && seconds > 0.0 {
            Ok(Dt(seconds))
        } else {
            Err(TimeError::BadTimestep)
        }
    }
    pub fn from_hz(hz: u32) -> Result<Dt, TimeError> {
        Dt::parse(1.0 / hz as f64)
    }
    pub fn seconds(self) -> f64 {
        self.0
    }
}

/// Seconds since the simulation epoch, as seen by the environment.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Time(f64);

impl Time {
    pub const EPOCH: Time = Time(0.0);
    /// The instant `fraction` of a step after `tick`.
    pub fn at(tick: Tick, dt: Dt, fraction: f64) -> Time {
        Time((tick.0 as f64 + fraction) * dt.seconds())
    }
    pub fn seconds(self) -> f64 {
        self.0
    }
}
