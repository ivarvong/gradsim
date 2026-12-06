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
use super::data::EngineData;
use crate::controls::{Inputs, Magnetos};
use crate::num;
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
/// Full-rich equivalence ratio at sea level, standard. CHOSEN (typical carburettor full-rich setting).
pub const FULL_RICH: f64 = 1.45;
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
pub struct Intake {
    /// Ambient static pressure, Pa, and temperature, K.
    pub pressure: f64,
    pub temperature: f64,
    /// Dynamic pressure at the carburettor inlet, Pa (ram recovery is applied here).
    pub qbar: f64,
    /// Fuel reaches the carburettor.
    pub fuel: bool,
    /// The scenario has failed the engine (no combustion).
    pub failed: bool,
    /// Fraction of the throttle bore blocked by ice, 0..1.
    pub ice: f64,
}

/// What the engine does at one instant.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EngineOutput {
    /// Torque of the gases on the crankshaft (combustion less pumping), N m.
    pub gas_torque: f64,
    /// Friction torque opposing rotation, N m (positive).
    pub friction_torque: f64,
    pub starter_torque: f64,
    /// Absolute manifold pressure, Pa.
    pub manifold_pressure: f64,
    /// Fuel flow, kg/s, and equivalence ratio.
    pub fuel_flow: f64,
    pub phi: f64,
    /// Firing.
    pub running: bool,
    /// Brake power, W (gas torque less friction, times speed).
    pub brake_power: f64,
    /// Exhaust gas temperature the engine is heading for, K (the gauge lags it).
    pub egt: f64,
}

impl EngineOutput {
    /// The crankshaft's net torque from the engine (before the propeller), N m.
    pub fn shaft_torque(&self) -> f64 {
        self.gas_torque - self.friction_torque + self.starter_torque
    }
}

/// Friction mean effective pressure, Pa, at crankshaft speed `w` (rad/s): the automotive correlation's form scaled
/// by `FRICTION_SCALE` for a slow-turning, large-bore aero engine (17.9 hp at 2700 rpm).
pub fn friction_mep(w: f64) -> f64 {
    let n = w.abs() * RPM / 1000.0;
    FRICTION_SCALE * (0.97 + 0.15 * n + 0.05 * n * n) * 1.0e5
}

/// Scale on the friction correlation. DERIVED: friction and pumping take 10 % of the indicated power at 160 hp, 2700
/// rpm, full throttle, sea level (a mechanical efficiency of 0.90, FAA-H-8083-32B ch. 1). At that point the
/// correlation's form gives 1.7395 bar times this scale; the losses are 17.78 hp, of which pumping across the open
/// throttle (1.33 in. Hg) is 0.71 hp, so friction is 17.07 hp, an FMEP of 1.0795 bar: 0.6206. The validation table
/// prints the mechanical efficiency the model then has.
pub const FRICTION_SCALE: f64 = 0.6206;

/// MEP to torque for a four-stroke engine: T = MEP V_d / (4 pi).
fn torque(mep: f64) -> f64 {
    mep * DISPLACEMENT / (4.0 * PI)
}

/// The throttle's flow function and its slope: psi(r) for the pressure ratio `r` across the orifice (isentropic
/// compressible flow, choked below the critical ratio), and d psi / d r. The slope is infinite at r = 1.
fn flow_function(r: f64) -> (f64, f64) {
    const G: f64 = 1.4;
    let critical = 0.528_28;
    if r <= critical {
        return (0.684_7, 0.0);
    }
    let (a, b) = (num::pow(r, 2.0 / G), num::pow(r, (G + 1.0) / G));
    let k = 2.0 * G / (G - 1.0);
    let psi = num::sqrt((k * (a - b)).max(0.0));
    (psi, k * ((2.0 / G) * a - ((G + 1.0) / G) * b) / (r * 2.0 * psi))
}

/// Mass flow through an orifice of effective area `area` from total pressure `p0` (temperature `t0`) to `p`, and its
/// slope with `p`.
fn orifice(area: f64, p0: f64, t0: f64, p: f64) -> (f64, f64) {
    let r = (p / p0).clamp(0.0, 1.0);
    let (psi, slope) = flow_function(r);
    let k = area * p0 / num::sqrt(crate::air::R * t0);
    (k * psi, if p > 0.0 && p < p0 { k * slope / p0 } else { 0.0 })
}

/// Ideal-cycle volumetric efficiency for intake pressure `pi` and exhaust pressure `pe` (Heywood ch. 6), with an
/// empirical breathing efficiency `eta` (the airflow calibration), and its slope with `pi`.
fn volumetric(eta: f64, pi: f64, pe: f64) -> (f64, f64) {
    let raw = pe / pi.max(100.0);
    let ratio = raw.clamp(0.2, 20.0);
    let power = num::pow(ratio, 1.0 / 1.4);
    let free = eta * (COMPRESSION - power) / (COMPRESSION - 1.0);
    let inside = pi > 100.0 && raw > 0.2 && raw < 20.0 && free > 0.0 && free < 1.2;
    (free.clamp(0.0, 1.2), if inside { eta * power / (1.4 * pi * (COMPRESSION - 1.0)) } else { 0.0 })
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
    pub fn throttle_area(&self, t: f64, ice: f64) -> f64 {
        let open = self.throttle_idle + (self.throttle_max - self.throttle_idle) * (1.0 - num::cos(0.5 * PI * t));
        open * (1.0 - ice.clamp(0.0, 1.0))
    }

    /// The engine's air mass flow (kg/s) at manifold pressure `map` and crankshaft speed `w`, and its slope with `map`.
    fn demand(&self, w: f64, inlet_t: f64, ambient: f64, map: f64) -> (f64, f64) {
        let (vol, slope) = volumetric(self.breathing, map, ambient);
        let k = DISPLACEMENT * w / (4.0 * PI * crate::air::R * inlet_t);
        (vol * map * k, (vol + map * slope) * k)
    }

    /// The manifold's mass balance at pressure `map`: throttle flow less engine demand (kg/s), and its slope.
    pub fn manifold_balance(&self, w: f64, area: f64, p0: f64, inlet_t: f64, ambient: f64, map: f64) -> (f64, f64) {
        let (flow, flow_slope) = orifice(area, p0, inlet_t, map);
        let (demand, demand_slope) = self.demand(w, inlet_t, ambient, map);
        (flow - demand, flow_slope - demand_slope)
    }

    /// Absolute manifold pressure (Pa) and the engine's air mass flow (kg/s) at crankshaft speed `w` (rad/s), throttle
    /// `t` (0..1), carburettor inlet total pressure `p0` and temperature `inlet_t`, exhausting to `ambient`: where the
    /// throttle's flow equals the engine's pumping.
    pub fn manifold(&self, w: f64, t: f64, ice: f64, p0: f64, inlet_t: f64, ambient: f64) -> (f64, f64) {
        let s = self.manifold_solve(w, self.throttle_area(t, ice), p0, inlet_t, ambient);
        (s.map, s.air)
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
    pub fn gross_imep(&self, map: f64, exhaust: f64, inlet_t: f64) -> f64 {
        self.a0 * map * super::data::charge(self.backflow, exhaust, map) * num::sqrt(crate::air::T0 / inlet_t)
    }

    /// The engine at crankshaft speed `w` (rad/s) with the pilot's controls and the air it breathes.
    pub fn evaluate(&self, w: f64, u: impl Into<Inputs>, intake: &Intake) -> EngineOutput {
        let u: Inputs = u.into();
        let w = w.max(0.0);
        // Carburettor heat warms the inlet air (and so lowers its density at the throttle).
        let inlet_t = intake.temperature + CARB_HEAT_RISE * u.carb_heat;
        let p0 = intake.pressure + self.ram_recovery * intake.qbar;
        let (map, air) = self.manifold(w, u.throttle, intake.ice, p0, inlet_t, intake.pressure);
        // Mixture: a float carburettor meters fuel by the venturi's pressure drop, so the fuel-air ratio rises as
        // the air thins: phi = full-rich phi x lever factor x sqrt(rho_0 / rho_inlet). Idle cut-off below 5 %.
        let rho_inlet = intake.pressure / (crate::air::R * inlet_t);
        let lever = u.mixture;
        let metering = if lever < 0.05 { 0.0 } else { 0.4 + 0.6 * lever };
        let phi = FULL_RICH * metering * num::sqrt(crate::air::RHO0 / rho_inlet);
        let fuel_flow = if intake.fuel { air * phi * STOICHIOMETRIC } else { 0.0 };
        let mixture = self.mixture_power.linear(phi);
        let magnetos = match u.magnetos {
            Magnetos::Off => 0.0,
            Magnetos::Left | Magnetos::Right => SINGLE_MAGNETO,
            Magnetos::Both | Magnetos::Start => 1.0,
        };
        let running = intake.fuel && !intake.failed && magnetos > 0.0 && mixture > 0.0 && w > FIRING_SPEED;
        let gross = if running { (self.gross_imep(map, intake.pressure, inlet_t) * mixture * magnetos).max(0.0) } else { 0.0 };
        let pumping = intake.pressure - map;
        let gas_torque = torque(gross - pumping);
        let friction_torque = torque(friction_mep(w)) * num::tanh(w / 2.0);
        let starter_torque = match u.magnetos {
            Magnetos::Start => (STARTER_TORQUE * (1.0 - w / STARTER_FREE)).max(0.0),
            Magnetos::Off | Magnetos::Left | Magnetos::Right | Magnetos::Both => 0.0,
        };
        let brake_power = (gas_torque - friction_torque) * w;
        // EGT: a level that rises with power, and the mixture's shape around its peak.
        let egt = if running {
            intake.temperature
                + self.egt_peak_rise * (0.55 + 0.45 * (brake_power / RATED_POWER).clamp(0.0, 1.2))
                + self.egt_drop.linear(phi)
        } else {
            intake.temperature
        };
        EngineOutput { gas_torque, friction_torque, starter_torque, manifold_pressure: map, fuel_flow, phi, running, brake_power, egt }
    }
}
