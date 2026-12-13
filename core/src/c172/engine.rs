//! The Lycoming O-320-D2J as a model: manifold pressure from the throttle's flow, indicated power from the
//! manifold pressure and intake temperature, pumping and friction, mixture, magnetos, carburettor heat and ice, the
//! starter. Its speed is a state (`c172::Stores`), driven by the torque balance with the propeller.
//!
//! The power is derived, not read from a manufacturer's chart (README, "The Cessna 172P", Engine):
//! - Rating: 160 hp at 2700 rpm (FAA TCDS 3A12 Rev. 89, Model 172P, `docs/sources/`). It sets the one power constant,
//!   `a0`, at full throttle, best-power mixture, sea level standard, static (`data::EngineData::parse`).
//! - Indicated work in proportion to the trapped charge: gross IMEP = a0 MAP q sqrt(T0 / T_inlet), with no speed term.
//!   NACA Report 108 (Gage, 1921, "Some Factors of Airplane Engine Performance"): at a given process of combustion the
//!   power is "directly proportional to the weight of charge", and "the work obtainable from unit weight of air is
//!   independent of speed"; volumetric efficiency rises with air temperature, so power falls more slowly than density
//!   when the air is warmed. sqrt(T0 / T) is the usual form of that correction (the standard engine-test temperature
//!   correction; FROM MEMORY). q = 1 - ((p_e / MAP)^(1/1.3) - 1) / (r - 1) is the fresh charge left beside the
//!   residual gas, which expands from exhaust to manifold pressure as p V^1.3 = const (NACA Report 108, part III; the
//!   ideal-cycle relation of Heywood, Internal Combustion Engine Fundamentals, ch. 6, has the same form) (`data::charge`).
//! - Brake MEP = gross IMEP f_mix f_mag - (p_exhaust - MAP) - FMEP(n), exhaust at ambient pressure. With friction
//!   independent of air density, the full-throttle power falls with height as Gagg and Farrar's relation has it,
//!   P / P0 = (sigma - 0.117) / 0.883 (SAE paper 340096, 1934, as commonly quoted; the paper was not obtained): the
//!   validation table compares the two.
//! - Friction: FMEP = k (0.97 + 0.15 n + 0.05 n^2) bar, n in 1000 rpm (the form of a spark-ignition correlation as in
//!   Heywood ch. 13; FROM MEMORY), k = `FRICTION_SCALE`, DERIVED from a mechanical efficiency of 0.90 at rated power
//!   (FAA-H-8083-32B, Powerplant Handbook, ch. 1: "Mechanical efficiency of the average aircraft reciprocating engine
//!   approaches 90 percent"). It sets part-power economy, the windmilling speed and the stopped-propeller glide.
//! - Mixture: `data::EngineData::mixture_power` and `egt_drop`, general relations from FAA-H-8083-32B ch. 2 and NACA
//!   Report 189 (`core/data/c172/engine.txt`).
//! - Throttle: a butterfly of open area A_idle + (A_max - A_idle)(1 - cos(pi t / 2)) (the shape is CHOSEN); the
//!   manifold pressure is where the throttle's compressible flow equals the engine's pumping (volumetric efficiency by
//!   the ideal-cycle relation (r - (p_e/p_i)^(1/gamma)) / (r - 1), Heywood ch. 6). A_max is an ESTIMATE (an effective
//!   bore of 40.5 mm, about 1.3 in. Hg below ambient at 2700 rpm full throttle), A_idle CALIBRATED to an idle of about
//!   650 rpm (FROM MEMORY).
//! - Displacement 319.8 cu in and compression ratio 8.5: the O-320-D2J's published specification.
use super::data::{linear, EngineData};
use crate::controls::{Inputs, Magnetos};
use crate::num::{self, Scalar};
use core::f64::consts::PI;

pub const INHG: f64 = 3_386.389;
/// Displacement, m^3 (319.8 cu in).
pub const DISPLACEMENT: f64 = 319.8 * 16.387_064e-6;
pub const COMPRESSION: f64 = 8.5;
pub const RATED_POWER: f64 = 160.0 * 745.699_9;
pub const RATED_RPM: f64 = 2700.0;
pub const RPM: f64 = 60.0 / (2.0 * PI);
/// Stoichiometric fuel-air ratio of gasoline.
pub const STOICHIOMETRIC: f64 = 0.0667;
/// Full-rich equivalence ratio at sea level, standard. CALIBRATED: with the rating anchored full rich (Lycoming
/// 60297-30 fig. 3-5 p. 3-13: 160 hp, 13.7 gal/h), to the mean of the POH 172P fig. 5-8 cruise fuel flows at the
/// recommended lean mixture (tests/c172_engine.rs).
pub const FULL_RICH: f64 = 1.36;
/// Carburettor heat temperature rise at full heat, K (90 F). FROM MEMORY, UNVERIFIED.
pub const CARB_HEAT_RISE: f64 = 50.0;
/// Power with one magneto, as a fraction of both (a slower burn). CHOSEN to give a 50-100 rpm drop at run-up
/// within the handbook's 125 rpm limit (FROM MEMORY).
pub const SINGLE_MAGNETO: f64 = 0.91;
/// Below this crankshaft speed the engine does not fire, rad/s (150 rpm). CHOSEN.
pub const FIRING_SPEED: f64 = 150.0 / RPM;
/// Starter: stall torque (N m) falling to zero at its free speed (rad/s). CHOSEN (cranks at about 250 rpm).
pub const STARTER_TORQUE: f64 = 120.0;
pub const STARTER_FREE: f64 = 420.0 / RPM;
/// Rotating inertia of crankshaft and propeller, kg m^2. ESTIMATE (from the blade mass, from memory).
pub const ROTOR_INERTIA: f64 = 2.3;

/// The air the engine breathes and what feeds it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Intake<T = f64> {
    /// Ambient static pressure, Pa, and temperature, K.
    pub pressure: T,
    pub temperature: T,
    /// Dynamic pressure at the carburettor inlet, Pa (ram recovery is applied here).
    pub qbar: T,
    /// Fuel reaches the carburettor.
    pub fuel: bool,
    /// The scenario has failed the engine (no combustion).
    pub failed: bool,
    /// Fraction of the throttle bore blocked by ice, 0..1.
    pub ice: f64,
    /// The engine's slow state as the combustion sees it this tick (`Condition::NORMAL`: a warm, healthy engine).
    pub condition: Condition,
}

/// What the engine's slow state (`powerplant`) makes of each combustion this tick: plain numbers, held over the
/// step, constants to a differentiation. At `NORMAL` every factor is exactly 1 or 0, so a warm, healthy engine
/// computes the same bits as the model had before these existed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Condition {
    /// Fraction of the carburettor's fuel that reaches the cylinders in a burnable form (1 when warm and turning
    /// faster than a crank; less when the intake is cold and the fuel wets its walls instead).
    pub vaporised: f64,
    /// Equivalence ratio added to the charge by liquid fuel on the intake's walls (the primer's spray, a flooded
    /// intake), drawn in with the air; 0 when the walls are dry.
    pub film: f64,
    /// Of each magneto's plugs, left and right, the fraction that fire (fouling and a failed magneto take it down).
    pub sparks: [f64; 2],
    /// Fraction of the cylinders making power (a stuck valve leaves three of four).
    pub cylinders: f64,
    /// Factor on the indicated power from damage (detonation, overheating).
    pub power: f64,
    /// Factor on friction (oil starvation raises it; a seized engine has it very large).
    pub friction: f64,
    /// The starter's supply as a fraction of a fully charged battery's open-circuit voltage at rest (0 with the
    /// battery off or flat): the starter's stall torque and free speed are in proportion to it.
    pub starter: f64,
}

impl Condition {
    pub const NORMAL: Condition =
        Condition { vaporised: 1.0, film: 0.0, sparks: [1.0, 1.0], cylinders: 1.0, power: 1.0, friction: 1.0, starter: 1.0 };

    /// The burn of all four cylinders with these magnetos, relative to both firing clean: a cylinder with both plugs
    /// firing burns at 1, one at `SINGLE_MAGNETO`, none at 0 (each cylinder has one plug fed by each magneto).
    pub fn ignition(&self, magnetos: Magnetos) -> f64 {
        let [l, r] = self.sparks;
        match magnetos {
            Magnetos::Off => 0.0,
            Magnetos::Left => SINGLE_MAGNETO * l,
            Magnetos::Right => SINGLE_MAGNETO * r,
            Magnetos::Both | Magnetos::Start => l * r + (l * (1.0 - r) + r * (1.0 - l)) * SINGLE_MAGNETO,
        }
    }

    /// How unevenly the cylinders fire, 0 (smooth) and up: the spread of the per-cylinder burn about its mean, over
    /// the mean, with the dead cylinders of a stuck valve counted. For sound and vibration; not a force.
    pub fn roughness(&self, magnetos: Magnetos) -> f64 {
        let [l, r] = self.sparks;
        // Per cylinder: both plugs fire (burn 1), one (SINGLE_MAGNETO), none (0).
        let (p2, p1) = match magnetos {
            Magnetos::Off => (0.0, 0.0),
            Magnetos::Left => (0.0, l),
            Magnetos::Right => (0.0, r),
            Magnetos::Both | Magnetos::Start => (l * r, l * (1.0 - r) + r * (1.0 - l)),
        };
        let live = self.cylinders.clamp(0.0, 1.0);
        let mean = live * (p2 + p1 * SINGLE_MAGNETO);
        let square = live * (p2 + p1 * SINGLE_MAGNETO * SINGLE_MAGNETO);
        if mean <= 1e-9 {
            return 0.0;
        }
        num::sqrt((square - mean * mean).max(0.0)) / mean
    }
}

/// What the engine does at one instant.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EngineOutput<T = f64> {
    /// Torque of the gases on the crankshaft (combustion less pumping), N m.
    pub gas_torque: T,
    /// Friction torque opposing rotation, N m (positive).
    pub friction_torque: T,
    pub starter_torque: T,
    /// Absolute manifold pressure, Pa.
    pub manifold_pressure: T,
    /// Fuel flow, kg/s, and equivalence ratio.
    pub fuel_flow: T,
    pub phi: T,
    /// Firing.
    pub running: bool,
    /// Brake power, W (gas torque less friction, times speed).
    pub brake_power: T,
    /// Exhaust gas temperature the engine is heading for, K (the gauge lags it).
    pub egt: T,
}

impl<T: Scalar> EngineOutput<T> {
    /// The crankshaft's net torque from the engine (before the propeller), N m.
    pub fn shaft_torque(&self) -> T {
        self.gas_torque - self.friction_torque + self.starter_torque
    }
}

/// Friction mean effective pressure, Pa, at crankshaft speed `w` (rad/s): the automotive correlation's form scaled
/// by `FRICTION_SCALE` for a slow-turning, large-bore aero engine (17.9 hp at 2700 rpm).
pub fn friction_mep<T: Scalar>(w: T) -> T {
    let n = w.abs() * RPM / 1000.0;
    (n * 0.15 + 0.97 + n * 0.05 * n) * FRICTION_SCALE * 1.0e5
}

/// Scale on the friction correlation. DERIVED: friction and pumping take 10 % of the indicated power at 160 hp, 2700
/// rpm, full throttle, sea level (a mechanical efficiency of 0.90, FAA-H-8083-32B ch. 1). At that point the
/// correlation's form gives 1.7395 bar times this scale; the losses are 17.78 hp, of which pumping across the open
/// throttle (1.33 in. Hg) is 0.71 hp, so friction is 17.07 hp, an FMEP of 1.0795 bar: 0.6206. The validation table
/// prints the mechanical efficiency the model then has.
pub const FRICTION_SCALE: f64 = 0.6206;

/// MEP to torque for a four-stroke engine: T = MEP V_d / (4 pi).
fn torque<T: Scalar>(mep: T) -> T {
    mep * DISPLACEMENT / (4.0 * PI)
}

/// The throttle's flow function and its slope: psi(r) for the pressure ratio `r` across the orifice (isentropic
/// compressible flow, choked below the critical ratio), and d psi / d r. The slope is infinite at r = 1.
fn flow_function<T: Scalar>(r: T) -> (T, T) {
    const G: f64 = 1.4;
    let critical = 0.528_28;
    if r <= critical {
        return (T::from_f64(0.684_7), T::ZERO);
    }
    let (a, b) = (num::pow(r, 2.0 / G), num::pow(r, (G + 1.0) / G));
    let k = 2.0 * G / (G - 1.0);
    let psi = num::sqrt(((a - b) * k).max(0.0));
    (psi, (a * (2.0 / G) - b * ((G + 1.0) / G)) * k / (r * 2.0 * psi))
}

/// Mass flow through an orifice of effective area `area` from total pressure `p0` (temperature `t0`) to `p`, and its
/// slope with `p`.
fn orifice<T: Scalar>(area: T, p0: T, t0: T, p: T) -> (T, T) {
    let r = (p / p0).clamp(0.0, 1.0);
    let (psi, slope) = flow_function(r);
    let k = area * p0 / num::sqrt(t0 * crate::air::R);
    (k * psi, if p > 0.0 && p < p0 { k * slope / p0 } else { T::ZERO })
}

/// Ideal-cycle volumetric efficiency for intake pressure `pi` and exhaust pressure `pe` (Heywood ch. 6), with an
/// empirical breathing efficiency `eta` (the airflow calibration), and its slope with `pi`.
fn volumetric<T: Scalar>(eta: f64, pi: T, pe: T) -> (T, T) {
    let raw = pe / pi.max(100.0);
    let ratio = raw.clamp(0.2, 20.0);
    let power = num::pow(ratio, 1.0 / 1.4);
    let free = (T::from_f64(COMPRESSION) - power) * eta / (COMPRESSION - 1.0);
    let inside = pi > 100.0 && raw > 0.2 && raw < 20.0 && free > 0.0 && free < 1.2;
    (free.clamp(0.0, 1.2), if inside { power * eta / (pi * 1.4 * (COMPRESSION - 1.0)) } else { T::ZERO })
}

/// How a manifold-pressure solve went, for the tests and the validation table.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ManifoldSolve {
    /// Absolute manifold pressure, Pa, and the engine's air mass flow there, kg/s.
    pub map: f64,
    pub air: f64,
    /// Throttle flow less engine demand at `map`, kg/s: zero at the exact solution.
    pub residual: f64,
    /// The slope of that residual with manifold pressure, kg/s per Pa (negative: the flow falls and the demand rises).
    pub slope: f64,
    /// Evaluations of the residual.
    pub evaluations: u32,
}

/// The lowest manifold pressure the solve considers, Pa.
pub const MANIFOLD_FLOOR: f64 = 500.0;
/// A manifold solve ends when its Newton step, as a pressure, is below this fraction (2^-49) of the inlet total
/// pressure: 1.8e-10 Pa at sea level, about a dozen units in the last place of the pressure.
pub const MANIFOLD_STEP: f64 = 1.0 / 562_949_953_421_312.0;
/// The most residual evaluations a manifold solve may take: a bound, so the loop provably ends. The most any solve
/// took in the tests' sweep is printed by `core/tests/solvers.rs`.
pub const MANIFOLD_EVALUATIONS: u32 = 120;

impl EngineData {
    /// The throttle's open area, m^2, at lever `t` (0..1) with a fraction `ice` of the bore blocked.
    pub fn throttle_area<T: Scalar>(&self, t: T, ice: f64) -> T {
        let open = (T::ONE - num::cos(t * (0.5 * PI))) * (self.throttle_max - self.throttle_idle) + self.throttle_idle;
        // Ice grows on the bore and the plate's edge and closes the gap around the plate: it takes an area from the
        // opening, not a fraction of it, so the same ice chokes a nearly closed throttle (glide power) where an open
        // one hardly notices it (the FAA's icing chart: worst at glide power). `ice` is the fraction of the bore's
        // full area it covers. With none the area is the opening's, bit for bit.
        if ice > 0.0 {
            // A leak past the plate stays until the bore is iced shut (ice 1).
            let ice = ice.clamp(0.0, 1.0);
            (open - self.throttle_max * ice).max(self.throttle_idle * 0.05 * (1.0 - ice))
        } else {
            open
        }
    }

    /// The engine's air mass flow (kg/s) at manifold pressure `map` and crankshaft speed `w`, and its slope with `map`.
    fn demand<T: Scalar>(&self, w: T, inlet_t: T, ambient: T, map: T) -> (T, T) {
        let (vol, slope) = volumetric(self.breathing, map, ambient);
        // Volumetric efficiency rises as sqrt(T / T0) (the same relation as the power's temperature correction, module
        // doc): the air taken per cycle, and so the fuel, goes as the power does, and the fuel per horsepower does not
        // depend on the air's temperature (the 172P's cruise table: about 0.111 gal/h per percent at every
        // temperature, fig. 5-8).
        let k = w * DISPLACEMENT / (inlet_t * (4.0 * PI * crate::air::R));
        let k = k * num::sqrt(inlet_t / crate::air::T0);
        (vol * map * k, (vol + map * slope) * k)
    }

    /// The manifold's mass balance at pressure `map`: throttle flow less engine demand (kg/s), and its slope.
    pub fn manifold_balance<T: Scalar>(&self, w: T, area: T, p0: T, inlet_t: T, ambient: T, map: T) -> (T, T) {
        let (flow, flow_slope) = orifice(area, p0, inlet_t, map);
        let (demand, demand_slope) = self.demand(w, inlet_t, ambient, map);
        (flow - demand, flow_slope - demand_slope)
    }

    /// Absolute manifold pressure (Pa) and the engine's air mass flow (kg/s) at crankshaft speed `w` (rad/s), throttle
    /// `t` (0..1), carburettor inlet total pressure `p0` and temperature `inlet_t`, exhausting to `ambient`: where the
    /// throttle's flow equals the engine's pumping.
    ///
    /// The solve runs on the values (`manifold_solve`), whatever the scalar. A number carrying derivatives gets the
    /// root's derivative from the implicit-function theorem, not from the iteration: with the balance R(MAP, x) = 0
    /// at the root, dMAP = -(dR/dx dx) / (dR/dMAP), the numerator being the balance evaluated once in the scalar with
    /// the manifold pressure held at the root, the denominator the slope the solve returns. At the floor of the
    /// bracket the pressure is the constant `MANIFOLD_FLOOR` (derivative zero); at its top it is the inlet pressure
    /// `p0`, and has `p0`'s derivative.
    pub fn manifold<T: Scalar>(&self, w: T, t: T, ice: f64, p0: T, inlet_t: T, ambient: T) -> (T, T) {
        let area = self.throttle_area(t, ice);
        let s = self.manifold_solve(w.value(), area.value(), p0.value(), inlet_t.value(), ambient.value());
        if T::PLAIN {
            return (T::from_f64(s.map), T::from_f64(s.air));
        }
        // The derivative is that of the branch the value took, selected by the solve's own comparisons and nothing
        // else (no blending, no second tolerance). `evaluations == 1`: `manifold_solve` returned at
        // `at_lo.0 <= 0.0`, the floor (a balance of exactly zero at the floor takes the floor: derivative zero).
        // `evaluations == 2`: it returned at `at_hi.0 >= 0.0`, the top (a balance of exactly zero at the inlet
        // pressure takes the top: the derivative of `p0`). Otherwise the root is inside and the theorem applies.
        let map = match s.evaluations {
            1 => T::from_f64(s.map),
            2 => p0.with_value(s.map),
            _ if s.slope.is_finite() && s.slope != 0.0 => {
                let (residual, _) = self.manifold_balance(w, area, p0, inlet_t, ambient, T::from_f64(s.map));
                (residual * (-1.0 / s.slope)).with_value(s.map)
            }
            // A vertical tangent: the root is at the inlet pressure.
            _ => p0.with_value(s.map),
        };
        (map, self.demand(w, inlet_t, ambient, map).0.with_value(s.air))
    }

    /// The manifold pressure by Newton's method inside a bracket (the throttle's flow falls with manifold pressure
    /// and the engine's demand rises, so the balance has one root between `MANIFOLD_FLOOR` and `p0`).
    ///
    /// Every iterate stays inside the bracket, and the bracket closes on the sign of the balance: a Newton step that
    /// would leave it, or that is converging slower than bisection, is replaced by a bisection. It ends when
    /// Newton's step is below `MANIFOLD_STEP` of the inlet pressure (under 2e-10 Pa; the 40 bisections this replaces
    /// stopped at 9e-8 Pa), when the balance is exactly zero, or when the bracket has no floating-point number strictly inside.
    /// The arithmetic is IEEE add, multiply, divide, square root and `num::pow` only, in one fixed order, so the
    /// iterates and their count are the same bits on every platform (`core/tests/solvers.rs`, and the gate's
    /// fingerprints in WebAssembly and native).
    pub fn manifold_solve(&self, w: f64, area: f64, p0: f64, inlet_t: f64, ambient: f64) -> ManifoldSolve {
        let f = |map: f64| self.manifold_balance(w, area, p0, inlet_t, ambient, map);
        let done = |map: f64, (residual, slope): (f64, f64), evaluations: u32| ManifoldSolve {
            map,
            air: self.demand(w, inlet_t, ambient, map).0,
            residual,
            slope,
            evaluations,
        };
        let (mut lo, mut hi) = (MANIFOLD_FLOOR, p0);
        // The ends: a throttle that passes less than the engine takes at the floor, an engine that takes nothing.
        let at_lo = f(lo);
        if at_lo.0 <= 0.0 || hi <= lo || at_lo.0.is_nan() {
            return done(lo, at_lo, 1);
        }
        let at_hi = f(hi);
        if at_hi.0 >= 0.0 || at_hi.0.is_nan() {
            return done(hi, at_hi, 2);
        }
        // The unknown is s = sqrt(p0 - MAP): the throttle's flow goes as the square root of the pressure drop near an
        // open throttle, so the balance is smooth in s where it has a vertical tangent in MAP. It rises with s.
        let f = |s: f64| {
            let (balance, slope) = f(p0 - s * s);
            (balance, -2.0 * s * slope)
        };
        (lo, hi) = (0.0, num::sqrt(hi - lo));
        let mut x = 0.5 * (lo + hi);
        let mut fx = f(x);
        let mut evaluations = 3;
        // The last step and the one before it.
        let (mut step, mut before) = (0.5 * (hi - lo), hi - lo);
        while evaluations < MANIFOLD_EVALUATIONS && fx.0 != 0.0 {
            if fx.0 < 0.0 {
                lo = x
            } else {
                hi = x
            }
            let newton = x - fx.0 / fx.1;
            // Done when Newton's step is below the tolerance as a pressure (d MAP = 2 s ds).
            if 2.0 * x * (newton - x).abs() <= p0 * MANIFOLD_STEP {
                if newton > lo && newton < hi {
                    x = newton;
                }
                break;
            }
            // Newton's step unless it leaves the bracket or the balance is falling slower than a bisection would
            // make it (twice the balance against the slope times the step before last: Press et al., Numerical
            // Recipes, `rtsafe`).
            let converging = (2.0 * fx.0).abs() <= (before * fx.1).abs();
            let next = if newton > lo && newton < hi && converging { newton } else { 0.5 * (lo + hi) };
            if !(next > lo && next < hi) {
                break;
            }
            before = step;
            step = (next - x).abs();
            x = next;
            fx = f(x);
            evaluations += 1;
        }
        let x = p0 - x * x;
        let fx = self.manifold_balance(w, area, p0, inlet_t, ambient, x);
        done(x, fx, evaluations)
    }

    /// The solver this module used before: 40 bisections of the same balance. Kept as the reference the tests and the
    /// validation table measure the Newton solve against; nothing flies on it.
    pub fn manifold_bisection(&self, w: f64, area: f64, p0: f64, inlet_t: f64, ambient: f64) -> ManifoldSolve {
        let f = |map: f64| self.manifold_balance(w, area, p0, inlet_t, ambient, map);
        let (mut lo, mut hi) = (MANIFOLD_FLOOR, p0);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if f(mid).0 > 0.0 {
                lo = mid
            } else {
                hi = mid
            }
        }
        let map = 0.5 * (lo + hi);
        let (residual, slope) = f(map);
        ManifoldSolve { map, air: self.demand(w, inlet_t, ambient, map).0, residual, slope, evaluations: 41 }
    }

    /// Gross indicated mean effective pressure of combustion at best-power mixture, both magnetos, Pa.
    pub fn gross_imep<T: Scalar>(&self, map: T, exhaust: T, inlet_t: T) -> T {
        map * self.a0 * super::data::charge(self.backflow, exhaust, map) * num::sqrt(T::from_f64(crate::air::T0) / inlet_t)
    }

    /// The engine at crankshaft speed `w` (rad/s) with the pilot's controls and the air it breathes.
    pub fn evaluate<T: Scalar>(&self, w: T, u: impl Into<Inputs<T>>, intake: &Intake<T>) -> EngineOutput<T> {
        let u: Inputs<T> = u.into();
        let w = w.max(0.0);
        // Carburettor heat warms the inlet air (and so lowers its density at the throttle).
        let inlet_t = intake.temperature + u.carb_heat * CARB_HEAT_RISE;
        let p0 = intake.pressure + intake.qbar * self.ram_recovery;
        let (map, air) = self.manifold(w, u.throttle, intake.ice, p0, inlet_t, intake.pressure);
        // Mixture: a float carburettor meters fuel by the venturi's pressure drop, so the fuel-air ratio rises as
        // the air thins: phi = full-rich phi x lever factor x sqrt(rho_0 / rho_inlet). Idle cut-off below 5 %.
        let rho_inlet = intake.pressure / (inlet_t * crate::air::R);
        let lever = u.mixture;
        let metering = if lever < 0.05 { T::ZERO } else { lever * 0.6 + 0.4 };
        let metered = metering * FULL_RICH * num::sqrt(T::from_f64(crate::air::RHO0) / rho_inlet);
        let fuel_flow = if intake.fuel { air * metered * STOICHIOMETRIC } else { T::ZERO };
        // The charge's equivalence ratio: what the carburettor meters and reaches the cylinders burnable, and what the
        // wet intake adds. Warm and dry (`Condition::NORMAL`) it is the metered ratio itself.
        let c = &intake.condition;
        let carried = if c.vaporised == 1.0 { metered } else { metered * c.vaporised };
        let carried = if intake.fuel { carried } else { T::ZERO };
        let phi = if c.film > 0.0 { carried + c.film } else { carried };
        let mixture = linear(&self.mixture_power, phi);
        let magnetos = c.ignition(u.magnetos);
        let lit = intake.fuel || c.film > 0.0;
        let running = lit && !intake.failed && magnetos > 0.0 && mixture > 0.0 && w > FIRING_SPEED;
        let gross = if running { (self.gross_imep(map, intake.pressure, inlet_t) * mixture * magnetos).max(0.0) } else { T::ZERO };
        let gross = if c.cylinders == 1.0 && c.power == 1.0 { gross } else { gross * (c.cylinders * c.power) };
        let pumping = intake.pressure - map;
        let gas_torque = torque(gross - pumping);
        let friction_torque = torque(friction_mep(w)) * num::tanh(w / 2.0);
        let friction_torque = if c.friction == 1.0 { friction_torque } else { friction_torque * c.friction };
        let starter_torque = match u.magnetos {
            Magnetos::Start => ((T::from_f64(c.starter) - w / STARTER_FREE) * STARTER_TORQUE).max(0.0),
            Magnetos::Off | Magnetos::Left | Magnetos::Right | Magnetos::Both => T::ZERO,
        };
        let brake_power = (gas_torque - friction_torque) * w;
        // EGT: a level that rises with power, and the mixture's shape around its peak.
        let egt = if running {
            intake.temperature
                + ((brake_power / RATED_POWER).clamp(0.0, 1.2) * 0.45 + 0.55) * self.egt_peak_rise
                + linear(&self.egt_drop, phi)
        } else {
            intake.temperature
        };
        EngineOutput { gas_torque, friction_torque, starter_torque, manifold_pressure: map, fuel_flow, phi, running, brake_power, egt }
    }
}
