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
use crate::controls::{Controls, Magnetos};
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

/// Mass flow through an orifice of effective area `area` from total pressure `p0` (temperature `t0`) to `p`: the
/// isentropic compressible flow, choked below the critical ratio.
fn orifice(area: f64, p0: f64, t0: f64, p: f64) -> f64 {
    const G: f64 = 1.4;
    let r = (p / p0).clamp(0.0, 1.0);
    let critical = 0.528_28;
    let psi = if r <= critical {
        0.684_7
    } else {
        num::sqrt((2.0 * G / (G - 1.0) * (num::pow(r, 2.0 / G) - num::pow(r, (G + 1.0) / G))).max(0.0))
    };
    area * p0 / num::sqrt(crate::air::R * t0) * psi
}

/// Ideal-cycle volumetric efficiency for intake pressure `pi` and exhaust pressure `pe` (Heywood ch. 6), with an
/// empirical breathing efficiency `eta` (the airflow calibration).
fn volumetric(eta: f64, pi: f64, pe: f64) -> f64 {
    let ratio = (pe / pi.max(100.0)).clamp(0.2, 20.0);
    (eta * (COMPRESSION - num::pow(ratio, 1.0 / 1.4)) / (COMPRESSION - 1.0)).clamp(0.0, 1.2)
}

impl EngineData {
    /// Absolute manifold pressure (Pa) and the engine's air mass flow (kg/s) at crankshaft speed `w` (rad/s), throttle
    /// `t` (0..1), carburettor inlet total pressure `p0` and temperature `inlet_t`, exhausting to `ambient`: where the
    /// throttle's flow equals the engine's pumping, by bisection (fixed count: same bits everywhere).
    pub fn manifold(&self, w: f64, t: f64, ice: f64, p0: f64, inlet_t: f64, ambient: f64) -> (f64, f64) {
        let open = self.throttle_idle + (self.throttle_max - self.throttle_idle) * (1.0 - num::cos(0.5 * PI * t));
        let area = open * (1.0 - ice.clamp(0.0, 1.0));
        let demand = |map: f64| {
            let rho = map / (crate::air::R * inlet_t);
            volumetric(self.breathing, map, ambient) * rho * DISPLACEMENT * w / (4.0 * PI)
        };
        let (mut lo, mut hi) = (500.0, p0);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if orifice(area, p0, inlet_t, mid) > demand(mid) {
                lo = mid
            } else {
                hi = mid
            }
        }
        let map = 0.5 * (lo + hi);
        (map, demand(map))
    }

    /// Gross indicated mean effective pressure of combustion at best-power mixture, both magnetos, Pa.
    pub fn gross_imep(&self, map: f64, exhaust: f64, inlet_t: f64) -> f64 {
        self.a0 * map * super::data::charge(self.backflow, exhaust, map) * num::sqrt(crate::air::T0 / inlet_t)
    }

    /// The engine at crankshaft speed `w` (rad/s) with the pilot's controls and the air it breathes.
    pub fn evaluate(&self, w: f64, u: &Controls, intake: &Intake) -> EngineOutput {
        let w = w.max(0.0);
        // Carburettor heat warms the inlet air (and so lowers its density at the throttle).
        let inlet_t = intake.temperature + CARB_HEAT_RISE * u.carb_heat.get();
        let p0 = intake.pressure + self.ram_recovery * intake.qbar;
        let (map, air) = self.manifold(w, u.throttle.get(), intake.ice, p0, inlet_t, intake.pressure);
        // Mixture: a float carburettor meters fuel by the venturi's pressure drop, so the fuel-air ratio rises as
        // the air thins: phi = full-rich phi x lever factor x sqrt(rho_0 / rho_inlet). Idle cut-off below 5 %.
        let rho_inlet = intake.pressure / (crate::air::R * inlet_t);
        let lever = u.mixture.get();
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
