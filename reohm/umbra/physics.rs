#[path = "rigid.rs"]
pub mod rigid;
use crate::gravity::*;
use rigid::*;
use std::f64::consts::PI;
pub const DT: f64 = 1. / 60.;
pub const G: f64 = 6.67430e-11;
pub const LUNAR: bool = cfg!(apollo);
const EARTH_MU: f64 = 3.986004418e14;
const MOON_MU: f64 = 4.902800118e12;
pub const MU: f64 = if LUNAR { MOON_MU } else { EARTH_MU };
const SURFACE: f64 = if LUNAR { 1_737_400. } else { 6_378_137. };
const TILT: f64 = if LUNAR { -0.224 } else { 0. };
pub const R: f64 = SURFACE + if LUNAR { 60. * 1852. } else { 400_000. };
pub const NOSE: f64 = 2.;
pub const PORT: f64 = if LUNAR { 1.45 } else { 6. };
const DRY: f64 = if LUNAR { 16_000. } else { 1200. };
const BASE: f64 = if LUNAR { 2400. } else { 420_000. };
const EXHAUST: f64 = 220. * 9.80665;
pub const FORCE: f64 = if LUNAR { 1760. } else { 480. };
const BASE_FORCE: f64 = if LUNAR { 440. } else { 5000. };
const LOAD: f64 = if LUNAR { 60. } else { 10. };
const COUPLE: f64 = 96.;
const PRIMARY: usize = 0;
const HUB: usize = 3;
const SHIP: usize = 4;
const ZERO: V = V(0., 0., 0.);

#[derive(Clone, Copy, Default, Debug)]
pub struct Burn {
    pub forward: f64,
    pub up: f64,
    pub side: f64,
    pub torque: f64,
    pub rotation: V,
}
impl Burn {
    pub fn manual(a: [f64; 4], spin: f64) -> Self {
        Self {
            rotation: ZERO,
            forward: a[0],
            up: a[1],
            side: a[3],
            torque: if a[2] != 0. {
                a[2]
            } else {
                (-spin * 38.).clamp(-1., 1.)
            },
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Relative {
    pub orientation: Q,
    pub rates: V,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub u: f64,
    pub v: f64,
    pub w: f64,
    pub angle: f64,
    pub spin: f64,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Outcome {
    Flying,
    Latched,
    Miss,
    Speed,
    Attitude,
    Departed,
}
impl Relative {
    pub fn axis(self) -> V {
        if LUNAR {
            self.orientation.rotate(X)
        } else {
            V(self.angle.cos(), self.angle.sin(), 0.)
        }
    }
    pub fn tip(self) -> V {
        V(self.x, self.y, self.z) + self.axis() * NOSE
    }
    pub fn velocity(self) -> V {
        let rates = if LUNAR {
            self.rates
        } else {
            V(0., 0., self.spin)
        };
        V(self.u, self.v, self.w) + rates.cross(self.axis() * NOSE)
    }
    pub fn gap(self) -> f64 {
        -self.tip().0
    }
    pub fn offset(self) -> f64 {
        self.tip().1
    }
    pub fn closing(self) -> f64 {
        self.velocity().0
    }
    pub fn drift(self) -> f64 {
        self.velocity().1
    }
    pub fn laser(self) -> Option<(f64, f64)> {
        let V(c, s, side) = self.axis();
        if c <= 0. || self.gap() < 0. {
            return None;
        }
        let d = self.gap() / c;
        let h = self.offset() + s * d;
        (h.hypot(self.tip().2 + side * d) <= 6. && d <= 40.).then_some((d, h))
    }
    pub fn outcome(self) -> Outcome {
        if self.x < -20_000. || self.y.hypot(self.z) > 5_000. {
            return Outcome::Departed;
        }
        let (s, c) = self.angle.sin_cos();
        let extent = (NOSE * c)
            .max(1.5 * c.abs() + 0.8 * s.abs())
            .max(-1.95 * c + 0.4 * s.abs());
        let extent = if LUNAR {
            let axis = self.axis().0;
            (NOSE * axis).max(1.5 * axis.abs() + 0.8 * (1. - axis * axis).max(0.).sqrt())
        } else {
            extent
        };
        if self.x + extent < 0. {
            return Outcome::Flying;
        }
        if (LUNAR
            && (self.orientation.1.len() > (1.5f64.to_radians()).sin()
                || self.rates.len() > 0.6f64.to_radians()))
            || self.angle.abs() > 3f64.to_radians()
            || self.spin.abs() > 0.6f64.to_radians()
        {
            Outcome::Attitude
        } else if self.offset().hypot(self.tip().2) > 0.18 {
            Outcome::Miss
        } else if !(0.0..=0.20).contains(&self.closing())
            || self.drift().hypot(self.velocity().2) > 0.08
        {
            Outcome::Speed
        } else {
            Outcome::Latched
        }
    }
    // PD control in local coordinates, projected onto the actual body axes.
    pub fn guide(self, goal: f64, max_speed: f64, mass: f64) -> Burn {
        let err = self.gap() - goal;
        let speed = if LUNAR && goal == 0. {
            (err.max(0.) * 0.13 + 0.008).sqrt().clamp(0.105, 0.54)
        } else if goal == 0. {
            (err * 0.36).clamp(0.10, max_speed)
        } else {
            err.signum()
                * (err.abs() * 0.28)
                    .min(((if LUNAR { 0.13 } else { 0.39 }) * err.abs()).sqrt())
                    .min(max_speed)
        };
        let ax = (speed - self.u) * 1.3;
        let ay = -0.38 * self.y - 1.12 * self.v;
        let az = -0.38 * self.z - 1.12 * self.w;
        let (s, c) = self.angle.sin_cos();
        let jet = |a: f64| (a * mass / FORCE).clamp(-1., 1.);
        if LUNAR {
            let V(x, y, z) = self.orientation.inv().rotate(V(ax, ay, az));
            return Burn {
                forward: jet(x),
                up: jet(y),
                side: jet(z),
                ..Burn::default()
            };
        }
        Burn {
            rotation: ZERO,
            forward: jet(ax * c + ay * s),
            up: jet(-ax * s + ay * c),
            side: jet(az),
            torque: (-10. * self.angle - 19. * self.spin).clamp(-1., 1.),
        }
    }
}
struct Frame {
    along: V,
    up: V,
    normal: V,
    omega: f64,
}
impl Frame {
    fn local(&self, v: V) -> V {
        V(v.dot(self.along), v.dot(self.up), v.dot(self.normal))
    }
    fn world(&self, v: V) -> V {
        self.along * v.0 + self.up * v.1 + self.normal * v.2
    }
}
#[derive(Clone, Copy)]
pub struct Orbit {
    pub system: System<5>,
    pub pilot: Rigid,
    pub eagle: Rigid,
    pub controls: [V; 2],
    pub guided: bool,
    pub soft: bool,
    pub station_force: V,
    pub fuel: f64,
    pub reserve: f64,
    pub elapsed: f64,
    // Absolute pitch rate about the local orbit normal, positive nose-up.
    spin: f64,
    angle: f64,
}
impl Orbit {
    pub fn new(level: usize, practice: bool) -> Self {
        let speed = (MU / R).sqrt();
        let hub = Body {
            p: V(R, 0., 0.),
            v: V(0., speed, 0.),
            mu: G * (BASE + 80.),
        };
        let below = 600.;
        let behind = 3200. + level as f64 * 400.;
        let (s, c) = (-behind / R).sin_cos();
        let r = R - below;
        let speed2 = (MU / r).sqrt();
        let ship = Body {
            p: V(r * c, r * s, 3. + level as f64 * 2.),
            v: V(-speed2 * s, speed2 * c, 0.),
            mu: G * (DRY + LOAD),
        };
        // Synthetic initial epoch, Earth initially at rest. The Sun and Moon
        // also move. Nearby positions keep metre-scale separations well resolved.
        let mut q = Self {
            pilot: Rigid::new(false, speed / R),
            eagle: Rigid::new(true, speed / R),
            controls: [ZERO; 2],
            guided: false,
            soft: false,
            station_force: ZERO,
            system: System([
                Body {
                    p: ZERO,
                    v: ZERO,
                    mu: MU,
                },
                Body {
                    p: V(384_400_000., 0., 0.),
                    v: V(0., 1014., 91.),
                    mu: if LUNAR { EARTH_MU } else { MOON_MU },
                },
                Body {
                    p: V(0., 149_597_870_700., 0.),
                    v: V(-29784.7, 0., 0.),
                    mu: 1.32712440018e20,
                },
                hub,
                ship,
            ]),
            fuel: LOAD,
            reserve: 80.,
            elapsed: 0.,
            angle: 0.,
            spin: -speed / R,
        };
        if LUNAR {
            // Lunar origin. Earth is near the approach sight line. The port faces 12.8 degrees below horizontal.
            let toward = V(-0.067, 0.949, -0.308).unit();
            q.system.0[1].p = toward * 384_400_000.;
            q.system.0[1].v = toward.cross(V(0., 0., 1.)).unit() * 1022.;
            q.system.0[2].p = V(0.46, -0.12, 0.88).unit() * 149_597_870_700.;
            q.system.0[2].v = q.system.0[2].p.cross(V(1., 0., 0.)).unit() * 29784.;
            let (gap, y, z, u) = match level {
                0 => (16., 0.12, -0.17, 0.29),
                1 => (21., -0.27, 0.25, 0.38),
                _ => (26., 0.33, 0.28, 0.44),
            };
            let frame = q.frame();
            let x = -gap - NOSE - PORT;
            q.system.0[SHIP].p = hub.p + frame.world(V(x, y, z));
            q.system.0[SHIP].v = hub.v + frame.world(V(u + y * frame.omega, -x * frame.omega, 0.));
        } else if practice {
            let (gap, y, u, v, a, w) = match level {
                0 => (19., 0.8, 0.55, -0.025, -3., 0.),
                1 => (15., -3., 0.95, 0.18, 12., -0.6),
                _ => (12., 3.2, 1.45, -0.42, -17., 2.),
            };
            let x = -gap - NOSE - PORT;
            q.system.0[SHIP].p = hub.p + V(y, x, 0.);
            q.system.0[SHIP].v = hub.v + V(v - x * speed / R, u + y * speed / R, 0.);
            q.angle = a * PI / 180.;
            q.spin += w * PI / 180.;
        }
        q
    }
    fn frame(&self) -> Frame {
        let earth = self.system.0[PRIMARY];
        let hub = self.system.0[HUB];
        let r = hub.p - earth.p;
        let v = hub.v - earth.v;
        let up = r.unit();
        let h = r.cross(v);
        let normal = h.unit();
        let along = normal.cross(up);
        let (s, c) = TILT.sin_cos();
        Frame {
            up: up * c - along * s,
            along: along * c + up * s,
            normal,
            omega: h.len() / r.dot(r),
        }
    }
    pub fn relative(&self) -> Relative {
        let f = self.frame();
        let hub = self.system.0[HUB];
        let ship = self.system.0[SHIP];
        let p = f.local(ship.p - hub.p);
        let v = f.local(ship.v - hub.v);
        if LUNAR {
            let inv = self.eagle.pose.inv();
            let orientation = inv.compose(self.pilot.pose);
            let rates = orientation.rotate(self.pilot.rate) - self.eagle.rate;
            let p = inv.rotate(p);
            let v = inv.rotate(v) - self.eagle.rate.cross(p);
            let axis = orientation.rotate(X);
            return Relative {
                orientation,
                rates,
                x: p.0 + PORT,
                y: p.1,
                z: p.2,
                u: v.0,
                v: v.1,
                w: v.2,
                angle: axis.1.atan2(axis.0),
                spin: rates.2,
            };
        }
        Relative {
            orientation: Q::ID,
            rates: ZERO,
            x: p.0 + PORT,
            y: p.1,
            z: p.2,
            u: v.0 - f.omega * p.1,
            v: v.1 + f.omega * p.0,
            w: v.2,
            angle: self.angle,
            spin: self.spin + f.omega,
        }
    }
    pub fn earth_direction(&self) -> V {
        self.frame()
            .local(self.system.0[1].p - self.system.0[SHIP].p)
            .unit()
    }
    pub fn altitude(&self) -> f64 {
        (self.system.0[SHIP].p - self.system.0[PRIMARY].p).len() - SURFACE
    }
    pub fn mass(&self) -> f64 {
        DRY + self.fuel
    }
    fn lunar_step(&mut self, h: f64, mut b: Burn, base: V) -> Burn {
        let frame = self.frame();
        let mut forces = [ZERO; 5];
        let (m1, m2) = (self.mass(), BASE + self.reserve);
        let (thrust, torque, hub, reaction);
        if self.soft {
            // A damped capture spring links the moving probe and drogue. Apply
            // equal and opposite loads at the joints and resist relative twist.
            let q = self.relative();
            let force = self
                .eagle
                .pose
                .rotate(q.tip() * (-3800.) - q.velocity() * 4400.);
            let twist = self
                .eagle
                .pose
                .rotate(q.orientation.1 * (-12000.) - q.rates * 6500.);
            thrust = self.pilot.pose.inv().rotate(force);
            hub = self.eagle.pose.inv().rotate(force * (-1.));
            torque = (X * NOSE).cross(thrust) + self.pilot.pose.inv().rotate(twist);
            reaction = (X * (-PORT)).cross(hub) - self.eagle.pose.inv().rotate(twist);
        } else {
            let cmd = self.pilot.torque_command(
                self.controls[0],
                frame.omega,
                self.guided.then_some(self.eagle.pose),
            );
            let station = self
                .eagle
                .torque_command(self.controls[1], frame.omega, None);
            (thrust, torque) = self
                .pilot
                .fire(V(b.forward, b.up, b.side), cmd, h, &mut self.fuel);
            (hub, reaction) = self.eagle.fire(base, station, h, &mut self.reserve);
        }
        self.station_force = if self.soft { ZERO } else { hub };
        b.rotation = torque * (1. / (FORCE * 1.85));
        b.torque = b.rotation.2;
        b.forward = thrust.0 / FORCE;
        b.up = thrust.1 / FORCE;
        b.side = thrust.2 / FORCE;
        forces[SHIP] = frame.world(self.pilot.pose.rotate(thrust)) * (2. / (m1 + self.mass()));
        forces[HUB] = frame.world(self.eagle.pose.rotate(hub)) * (2. / (m2 + BASE + self.reserve));
        self.system.step(h, forces);
        self.system.0[SHIP].mu = self.mass() * G;
        self.system.0[HUB].mu = (BASE + self.reserve) * G;
        let omega = (frame.omega + self.frame().omega) * 0.5;
        self.pilot.integrate(h, torque, omega);
        self.eagle.integrate(h, reaction, omega);
        self.elapsed += h;
        b
    }
    fn propagate(&mut self, h: f64, mut b: Burn, base: V) -> Burn {
        if LUNAR {
            return self.lunar_step(h, b, base);
        }
        let f = self.frame();
        let need =
            (FORCE * (b.forward.abs() + b.up.abs() + b.side.abs()) + COUPLE * b.torque.abs()) * h
                / EXHAUST;
        if need > self.fuel {
            let k = self.fuel / need;
            b.forward *= k;
            b.up *= k;
            b.torque *= k;
            b.side *= k;
        }
        let loss = need.min(self.fuel);
        let base_need = BASE_FORCE * (base.0.abs() + base.1.abs() + base.2.abs()) * h / EXHAUST;
        let k = if base_need > self.reserve {
            self.reserve / base_need
        } else {
            1.
        };
        let mut thrust = [ZERO; 5];
        thrust[HUB] = f.world(base) * (k * BASE_FORCE / (BASE + self.reserve - k * base_need / 2.));
        self.reserve = (self.reserve - k * base_need).max(0.);
        let (s, c) = self.angle.sin_cos();
        thrust[SHIP] = f.world(V(
            c * b.forward - s * b.up,
            s * b.forward + c * b.up,
            b.side,
        )) * (FORCE / (self.mass() - loss / 2.));
        self.system.step(h, thrust);
        self.fuel -= loss;
        self.system.0[SHIP].mu = self.mass() * G;
        self.system.0[HUB].mu = (BASE + self.reserve) * G;
        let dspin = b.torque * COUPLE * 1.5 / 1800. * h;
        self.angle += (self.spin + 0.5 * (dspin + f.omega + self.frame().omega)) * h;
        self.spin += dspin;
        if self.angle.abs() > PI {
            self.angle = self.angle.sin().atan2(self.angle.cos());
        }
        self.elapsed += h;
        b
    }
    pub fn advance(&mut self, h: f64, b: Burn, base: V) -> Burn {
        let start = *self;
        let actual = self.propagate(h, b, base);
        if !self.soft
            && self.relative().outcome() != Outcome::Flying
            && start.relative().outcome() == Outcome::Flying
        {
            let (mut lo, mut hi) = (0., h);
            for _ in 0..23 {
                let mid = (lo + hi) / 2.;
                let mut probe = start;
                probe.propagate(mid, b, base);
                if probe.relative().outcome() == Outcome::Flying {
                    lo = mid
                } else {
                    *self = probe;
                    hi = mid;
                }
            }
        }
        actual
    }
    // Perfectly inelastic hard capture. Keep the combined barycentre in orbit.
    pub fn dock(self) -> System<4> {
        let [earth, moon, sun, hub, ship] = self.system.0;
        let mu = hub.mu + ship.mu;
        let w = ship.mu / mu;
        System([
            earth,
            moon,
            sun,
            Body {
                mu,
                p: hub.p + (ship.p - hub.p) * w,
                v: hub.v + (ship.v - hub.v) * w,
            },
        ])
    }
}
