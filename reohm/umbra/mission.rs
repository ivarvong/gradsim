use crate::{gravity::*, physics::*};
use std::f64::consts::PI;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Leg {
    Phase,
    Raise,
    Coast,
    Match,
    Acquire,
    OuterHold,
    Approach,
    InnerHold,
    Final,
    Retreat,
    Captured,
    SoftCapture,
}
pub struct Mission {
    pub orbit: Orbit,
    pub leg: Leg,
    pub warp: f64,
    pub burn: Burn,
    pub auto: bool,
    pub crew: bool,
    pub release: [bool; 2],
    pub result: Outcome,
    pub stack: Option<System<4>>,
    remaining: f64,
    entered: f64,
    ticks: u32,
}
impl Mission {
    pub fn new(level: usize, crew: bool, practice: bool, auto: bool) -> Self {
        Self {
            orbit: Orbit::new(level, practice),
            leg: if practice || LUNAR {
                Leg::Final
            } else {
                Leg::Phase
            },
            warp: 1.,
            burn: Burn::default(),
            auto,
            crew,
            release: [false; 2],
            result: Outcome::Flying,
            stack: None,
            remaining: 0.,
            entered: 0.,
            ticks: 0,
        }
    }
    fn enter(&mut self, leg: Leg) {
        self.leg = leg;
        self.entered = self.orbit.elapsed;
        self.release = [false; 2];
        self.ticks = 0;
    }
    pub fn coast_time() -> f64 {
        PI * ((R - 300.).powi(3) / MU).sqrt()
    }
    pub fn countdown(&self) -> f64 {
        match self.leg {
            Leg::Phase => {
                // Phase angle for a half-ellipse raising the chaser from R-600 to R.
                let lead = (PI - (MU / R.powi(3)).sqrt() * Self::coast_time()) * R;
                let q = self.orbit.relative();
                (-q.x - NOSE - 250. - lead) / q.u.max(0.01)
            }
            Leg::Coast => Self::coast_time() - (self.orbit.elapsed - self.entered),
            Leg::Raise | Leg::Match => self.remaining * self.orbit.mass() / FORCE,
            _ => 0.,
        }
    }
    pub fn step(&mut self, axes: [f64; 4], station: V, keys: [i32; 2]) {
        if let Some(stack) = &mut self.stack {
            stack.step(DT, [V::default(); 4]);
            return;
        }
        if self.result != Outcome::Flying {
            return;
        }
        if self.leg == Leg::SoftCapture {
            self.orbit.advance(DT, Burn::default(), V::default());
            self.burn = Burn::default();
            self.ticks += 1;
            let q = self.orbit.relative();
            if self.ticks >= 60
                && q.tip().len() < 0.025
                && q.velocity().len() < 0.025
                && q.orientation.1.len() < 0.01
                && q.rates.len() < 0.02
            {
                self.stack = Some(self.orbit.dock());
                self.result = Outcome::Latched;
                self.enter(Leg::Captured);
            } else if self.ticks > 600 || q.tip().len() > 0.3 {
                self.result = Outcome::Miss;
            }
            return;
        }
        let q = self.orbit.relative();
        let mut base = V::default();
        let mut b = Burn::default();
        let mut h = DT;
        if (keys[0] | keys[1]) & 64 != 0
            && matches!(self.leg, Leg::Final | Leg::InnerHold | Leg::Approach)
        {
            self.enter(Leg::Retreat);
            self.auto = false;
        }
        match self.leg {
            Leg::Phase | Leg::Coast => {
                let t = self.countdown();
                if t <= 0.001 {
                    let raise = self.leg == Leg::Phase;
                    let r = if raise { R - 600. } else { R };
                    let circular = (MU / r).sqrt();
                    let transfer = (MU * (2. / r - 1. / (R - 300.))).sqrt();
                    self.remaining = (transfer - circular).abs();
                    self.enter(if raise { Leg::Raise } else { Leg::Match });
                    return;
                }
                h = t.min(4.);
            }
            Leg::Raise | Leg::Match => {
                let delta = self.remaining.min(FORCE * DT / self.orbit.mass());
                b.forward = delta * self.orbit.mass() / (FORCE * DT);
                self.remaining -= delta;
            }
            Leg::Acquire | Leg::Approach | Leg::OuterHold | Leg::InnerHold | Leg::Retreat => {
                let outer = matches!(self.leg, Leg::Acquire | Leg::OuterHold | Leg::Retreat);
                let goal = if outer { 250. } else { 30. };
                let settled = (q.gap() - goal).abs() < 0.3
                    && q.y.hypot(q.z) < 0.18
                    && q.u.hypot(q.v).hypot(q.w) < 0.04;
                let hold = matches!(self.leg, Leg::InnerHold | Leg::OuterHold);
                if !hold && settled {
                    self.enter(if outer {
                        Leg::OuterHold
                    } else {
                        Leg::InnerHold
                    });
                }
                if hold {
                    if keys[0] & 1 != 0 {
                        self.release[0] = true;
                    }
                    if keys[1] & 5 != 0 {
                        self.release[1] = true;
                    }
                    if !self.crew {
                        self.release[1] = true;
                        if self.auto && self.ticks >= 90 {
                            self.release[0] = true;
                        }
                    }
                    if settled && self.release == [true, true] {
                        self.enter(if outer { Leg::Approach } else { Leg::Final });
                        return;
                    }
                }
                if self.crew {
                    base = station;
                }
                if !hold && base.len() == 0. {
                    h = DT * 12.;
                }
                b = q.guide(goal, 1.8, self.orbit.mass());
            }
            Leg::Final => {
                if self.crew {
                    base = station;
                }
                if keys[0] & 4 != 0 {
                    self.auto = !self.auto;
                }
                if axes.iter().any(|x| x.abs() > 0.05) || self.orbit.controls[0].len() > 0.05 {
                    self.auto = false;
                }
                b = if self.auto {
                    q.guide(0., 1.3, self.orbit.mass())
                } else {
                    Burn::manual(axes, q.spin)
                };
            }
            Leg::Captured | Leg::SoftCapture => unreachable!(),
        }
        self.orbit.guided = self.auto || self.leg != Leg::Final;
        if LUNAR && self.orbit.controls[1].len() > 0. {
            h = DT
        }
        self.warp = h / DT;
        self.burn = self.orbit.advance(h, b, base);
        self.ticks += 1;
        self.result = self.orbit.relative().outcome();
        if LUNAR && self.result == Outcome::Latched {
            self.result = Outcome::Flying;
            self.orbit.soft = true;
            self.enter(Leg::SoftCapture);
            self.warp = 1.;
        } else if self.result == Outcome::Latched {
            self.stack = Some(self.orbit.dock());
            self.enter(Leg::Captured);
            self.warp = 1.;
        }
        if self.remaining <= 0. {
            match self.leg {
                Leg::Raise => self.enter(Leg::Coast),
                Leg::Match => self.enter(Leg::Acquire),
                _ => {}
            }
        }
    }
}
