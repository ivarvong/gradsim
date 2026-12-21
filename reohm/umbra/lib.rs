mod gravity;
mod mission;
use gravity::V;
use mission::*;
mod physics;
use physics::*;
use std::cell::RefCell;
#[link(wasm_import_module = "r")]
extern "C" {
    fn cockpit(data: *const f64);
}
#[no_mangle]
pub extern "C" fn fpv_v3() {}
#[cfg(apollo)]
#[no_mangle]
pub extern "C" fn lunar_v1() {}
#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Ready,
    Active,
    Paused,
    End(Outcome),
}
struct Flight {
    m: Mission,
    practice: bool,
    phase: Phase,
    level: usize,
}
impl Flight {
    fn new(level: usize) -> Self {
        Self {
            m: Mission::new(level, false, false, false),
            practice: false,
            level,
            phase: Phase::Ready,
        }
    }
    fn step(&mut self, one: i32, a: i32, two: i32, b: i32) -> i32 {
        let f = a | b;
        if f & 16 != 0 {
            *self = Self::new(0);
            return 0;
        }
        match self.phase {
            Phase::Ready | Phase::End(_) => {
                if f & (if LUNAR { 37 } else { 165 }) != 0 {
                    let level = if self.phase == Phase::End(Outcome::Latched) {
                        (self.level + 1) % 3
                    } else {
                        self.level
                    };
                    let crew = self.m.crew || f & 32 != 0;
                    self.practice = !LUNAR && (f & 128 != 0 || self.practice);
                    self.level = level;
                    self.m = Mission::new(level, crew, self.practice, f & 4 != 0 && !crew);
                    self.phase = Phase::Active;
                    return 4;
                }
                if self.phase == Phase::End(Outcome::Latched) {
                    self.m.step([0.; 4], V::default(), [0; 2]);
                }
                return 0;
            }
            Phase::Paused => {
                if f & 3 != 0 {
                    self.phase = Phase::Active;
                }
                return 0;
            }
            Phase::Active => {
                if f & 10 != 0 {
                    self.phase = Phase::Paused;
                    return 0;
                }
            }
        }
        let axes = |s: i32| {
            s.to_le_bytes()
                .map(|v| (v as i8 as f64 / 127.).clamp(-1., 1.))
        };
        let [x, y, yaw, z] = axes(one);
        let [x2, y2, pitch2, z2] = axes(two);
        let rotation = |sticks: i32, keys: i32, pitch: f64| {
            if keys & 128 == 0 {
                return V(0., 0., -pitch);
            }
            let n = sticks.to_le_bytes()[2] as i32;
            let axis = |k: i32| (k % 3 - 1) as f64;
            V(axis(n / 9), -axis(n / 3), axis(n))
        };
        if LUNAR {
            let V(r, yaw2, p) = rotation(two, b, pitch2);
            self.m.orbit.controls = [
                rotation(one, a, yaw),
                if self.m.crew {
                    V(-r, yaw2, -p)
                } else {
                    V::default()
                },
            ];
        }
        let base = if LUNAR {
            V(-x2, -y2, z2)
        } else {
            V(x2, -y2, -z2)
        };
        self.m.step([x, -y, -yaw, -z], base, [a, b]);
        let outcome = self.m.result;
        if outcome != Outcome::Flying {
            self.phase = Phase::End(outcome);
            return if outcome == Outcome::Latched { 4 } else { 3 };
        }
        if self.m.orbit.relative().gap() < 3.
            && (self.m.orbit.elapsed * 60.).round() as u64 % 60 == 0
        {
            1
        } else {
            0
        }
    }
    fn draw(&self) {
        let m = &self.m;
        let mut p = m.orbit.relative();
        // After the inelastic merge the two ports are stationary in the stack frame.
        if LUNAR && m.stack.is_some() {
            p.u = 0.;
            p.v = 0.;
            p.w = 0.;
            p.rates = V::default();
            p.spin = 0.;
        }
        let (range, hit) = p.laser().unwrap_or((-1., 0.));
        let phase = match self.phase {
            Phase::Ready => 0,
            Phase::Active => 1,
            Phase::Paused => 2,
            Phase::End(outcome) => match outcome {
                Outcome::Flying => 1,
                Outcome::Latched => 3,
                Outcome::Miss => 4,
                Outcome::Speed => 5,
                Outcome::Attitude => 6,
                Outcome::Departed => 7,
            },
        };
        let earth = m.orbit.earth_direction();
        let rigid::Q(w, V(i, j, k)) = p.orientation;
        let rigid::Q(cw, V(ci, cj, ck)) = m.orbit.pilot.pose;
        let rigid::Q(ew, V(ei, ej, ek)) = m.orbit.eagle.pose;
        // p is measured from Eagle’s port. Place the reverse camera behind that same port.
        let reverse = p.orientation.inv().rotate(V(-p.x, -p.y, -p.z)) - rigid::X * NOSE;
        let state: [f64; 48] = [
            p.x,
            p.y,
            p.angle,
            p.spin,
            m.orbit.fuel,
            p.closing(),
            p.drift(),
            p.offset(),
            range,
            hit,
            phase as f64,
            self.level as f64,
            m.orbit.elapsed * 60.,
            m.auto as i32 as f64,
            m.crew as i32 as f64,
            m.burn.forward,
            m.burn.up,
            m.burn.torque,
            m.leg as u8 as f64,
            p.z,
            p.velocity().2,
            m.warp,
            if LUNAR { earth.0 } else { m.countdown() },
            if LUNAR && !matches!(m.leg, Leg::InnerHold | Leg::OuterHold) {
                earth.1
            } else {
                m.release[0] as i32 as f64
            },
            if LUNAR && !matches!(m.leg, Leg::InnerHold | Leg::OuterHold) {
                earth.2
            } else {
                m.release[1] as i32 as f64
            },
            m.orbit.reserve,
            m.orbit.altitude(),
            if LUNAR {
                2.
            } else {
                self.practice as i32 as f64
            },
            m.burn.side,
            p.tip().len(),
            w,
            i,
            j,
            k,
            cw,
            ci,
            cj,
            ck,
            ew,
            ei,
            ej,
            ek,
            0.,
            -reverse.0,
            reverse.1,
            -reverse.2,
            p.tip().2,
            m.orbit.station_force.len() / 440.,
        ];
        unsafe { cockpit(state.as_ptr()) }
    }
}
thread_local! {static SIM:RefCell<Flight>=RefCell::new(Flight::new(0));}
#[no_mangle]
pub extern "C" fn tick(sticks: i32, buttons: i32, best: i32) -> i64 {
    tick2(sticks, buttons, 0, 0, best)
}
#[no_mangle]
pub extern "C" fn tick2(one: i32, a: i32, two: i32, b: i32, _best: i32) -> i64 {
    SIM.with(|game| {
        let mut g = game.borrow_mut();
        let sound = g.step(one, a, two, b);
        g.draw();
        let points = if g.phase == Phase::End(Outcome::Latched) {
            (g.m.orbit.fuel * 1000.) as i64
        } else {
            0
        };
        (points << 32) | ((g.m.crew as i64) << 8) | sound as i64
    })
}
