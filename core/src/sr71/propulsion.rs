//! Two J58 engines with their inlets and ejector nozzles, one per side, as a calibrated one-dimensional cycle.
//!
//! Per side: free-stream total conditions -> inlet recovery (started, unstarted or restarting) -> compressor-face
//! airflow from a corrected-airflow schedule -> exit total temperature (burner limited to the manual's EGT at
//! military power, afterburner beyond the detent) -> total-pressure gain to the nozzle -> ideal expansion to
//! ambient pressure, times a gross-thrust coefficient. Net thrust is gross minus ram drag; fuel flow is the
//! energy balance. What this captures by construction: thrust lapse with altitude and Mach, ram drag, the
//! collapse of thrust when an inlet unstarts (recovery falls to that behind a normal shock: compressor-inlet
//! pressure toward the manual's "4 psi"), and that at Mach 3 most of the net force is developed by pressure on
//! the inlet's forward-facing surfaces. What it does not: compressor maps, stall, spool-speed scheduling,
//! the bleed-bypass and ejector as separate flows, inlet dynamics faster than the aircraft's.
//! See `core/data/sr71/propulsion.txt` for the calibrated tables and what they were calibrated against.
use super::table::{Table, TableError, TableFile};
use crate::air;
use crate::num;

pub const PROPULSION_DATA: &str = include_str!("../../data/sr71/propulsion.txt");

/// Gas properties of the hot stream, typical of kerosene combustion products (CHOSEN).
const CP_HOT: f64 = 1150.0;
const GAMMA_HOT: f64 = 1.33;
/// Lower heating value of JP-7, J/kg. ESTIMATE (a typical kerosene value; JP-7's is within 1 %).
const LHV: f64 = 43.5e6;
const ETA_BURNER: f64 = 0.95;
/// Afterburner combustion efficiency, CALIBRATED with the airflow schedule (see propulsion.txt).
const ETA_AFTERBURNER: f64 = 0.85;
/// Ideal-to-actual gross thrust of the ejector nozzle, CHOSEN (typical convergent-divergent value).
const GROSS_THRUST_COEFFICIENT: f64 = 0.95;
/// Exhaust gas temperature at military power: the top of the manual's 775-805 C operating band
/// (T.O. SR-71A-1 section II, supersonic acceleration procedure, step 2).
const T_MILITARY: f64 = 805.0 + 273.15;
/// Maximum afterburner exit total temperature, K. CALIBRATED with the airflow schedule.
const T_MAX_AFTERBURNER: f64 = 2100.0;
/// Idle: airflow fraction and exit temperature. CHOSEN to give roughly 5 % of sea-level maximum thrust.
const IDLE_AIRFLOW: f64 = 0.30;
const T_IDLE: f64 = 600.0;
/// Power-lever position of the afterburner detent (0..1 lever). Below: idle to military; above: minimum to
/// maximum afterburner.
pub const DETENT: f64 = 0.7;
/// Compressor-inlet temperature indication from total temperature: CIT = T (1 + 0.2 r M^2) with r = 0.977,
/// CALIBRATED to T.O. SR-71A-1 figure 5-4 (Mach vs ambient temperature for 427 C CIT: Mach 3.0 at -20 C,
/// 3.2 at -39.5 C, 3.3 at -49 C; all three agree within 1.5 C with this r).
pub const CIT_RECOVERY: f64 = 0.977;
/// Assumed duct Mach numbers at the compressor face and the afterburner exit, used only to split the net force
/// into inlet, engine and nozzle parts for display.
const DUCT_MACH: f64 = 0.4;

#[derive(Clone, Debug, PartialEq)]
pub struct Propulsion {
    corrected_airflow: Table,
    pressure_gain: Table,
    spike_aft: Table,
    recovery: Table,
}

/// What the inlet is doing, as the propulsion model needs it: a total-pressure recovery multiplier relative to
/// the started value, an added spill drag coefficient (on the wing reference area), and the spike and forward
/// bypass positions to display.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InletCondition {
    /// 0 = started and on schedule, 1 = fully unstarted (normal shock ahead of the cowl).
    pub unstarted: f64,
    /// Spike forward of its scheduled position, m (restart excursion).
    pub spike_forward: f64,
    /// Forward bypass opening, 0..1.
    pub bypass: f64,
}

impl InletCondition {
    pub const STARTED: InletCondition = InletCondition { unstarted: 0.0, spike_forward: 0.0, bypass: 0.0 };
}

/// One side's propulsion output.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SideOutput {
    /// Net thrust along the engine axis, N (may be negative at idle and high speed).
    pub thrust: f64,
    /// Fuel flow, kg/s.
    pub fuel: f64,
    pub airflow: f64,
    /// Compressor-inlet (face) total pressure, Pa: what the manual's CIP gauge shows.
    pub cip: f64,
    /// Compressor-inlet temperature as indicated, K.
    pub cit: f64,
    pub spike_aft: f64,
    pub bypass: f64,
    pub afterburner: bool,
    /// Split of the net force by control volume, N: inlet (free stream to compressor face), engine (face to
    /// afterburner exit), nozzle (afterburner exit to exhaust). Sums to `thrust`.
    pub inlet_force: f64,
    pub engine_force: f64,
    pub nozzle_force: f64,
}

/// Spill drag coefficient (on the wing reference area) of a fully unstarted inlet. CALIBRATED so a
/// cross-tied unstart at Mach 2.7 decelerates the aircraft about 0.2 g in the first second, as the YF-12
/// flight record shows (NASA CP-001 pt 1, NTRS 19770011063, figure 4 and text).
pub const UNSTART_SPILL_CA: f64 = 0.012;

impl Propulsion {
    pub fn parse(text: &str) -> Result<Propulsion, TableError> {
        let mut f = TableFile::parse(text)?;
        let p = Propulsion {
            corrected_airflow: f.take("corrected_airflow")?,
            pressure_gain: f.take("pressure_gain")?,
            spike_aft: f.take("spike_aft")?,
            recovery: f.take("recovery")?,
        };
        f.finish()?;
        Ok(p)
    }

    pub fn started_recovery(&self, mach: f64) -> f64 {
        self.recovery.at(mach)
    }

    /// One side at free-stream Mach `mach`, ambient `temperature` (K) and `pressure` (Pa), with the engine at
    /// power state `power` (lever-equivalent 0..1) and fuel `supply` (0..1, below one when the tanks run dry).
    pub fn side(&self, mach: f64, temperature: f64, pressure: f64, power: f64, supply: f64, inlet: &InletCondition) -> SideOutput {
        let mach = mach.max(0.0);
        let theta0 = air::total_temperature_ratio(mach);
        let tt0 = temperature * theta0;
        let pt0 = pressure * air::total_pressure_ratio(mach);
        let started = self.recovery.at(mach);
        let shocked = air::normal_shock_recovery(mach).min(started);
        let recovery = started + (shocked - started) * inlet.unstarted.clamp(0.0, 1.0);
        let pt2 = pt0 * recovery;
        let power = power.clamp(0.0, 1.0);
        let (fraction, t_exit, afterburner) = if power < DETENT {
            let x = power / DETENT;
            (IDLE_AIRFLOW + (1.0 - IDLE_AIRFLOW) * x, (T_IDLE + (T_MILITARY - T_IDLE) * x).max(tt0 + 150.0), false)
        } else {
            let x = (power - DETENT) / (1.0 - DETENT);
            let t_min = (T_MILITARY + 250.0).max(tt0 + 400.0);
            (1.0, t_min + (T_MAX_AFTERBURNER - t_min) * x, true)
        };
        let supply = supply.clamp(0.0, 1.0);
        let airflow = fraction * supply * self.corrected_airflow.at(mach) * (pt2 / air::P0) / num::sqrt(tt0 / air::T0);
        let gain = self.pressure_gain.at(mach) * (0.5 + 0.5 * fraction);
        let npr = (pt2 * gain / pressure).max(1.0);
        let expansion = 1.0 - num::pow(npr, -(GAMMA_HOT - 1.0) / GAMMA_HOT);
        // The exit temperature only reaches its scheduled value with fuel to burn.
        let t7 = tt0 + (t_exit - tt0) * supply;
        let jet = GROSS_THRUST_COEFFICIENT * num::sqrt(2.0 * CP_HOT * t7 * expansion);
        let fuel_air = if afterburner {
            CP_HOT * (t7 - tt0) / (ETA_AFTERBURNER * LHV - CP_HOT * t7)
        } else {
            CP_HOT * (t7 - tt0) / (ETA_BURNER * LHV)
        };
        let v0 = mach * num::sqrt(air::GAMMA * air::R * temperature);
        let thrust = airflow * ((1.0 + fuel_air) * jet - v0);

        // Control-volume split with the duct Mach numbers assumed above: stream thrust (m V + (p - p0) A) at
        // the compressor face and at the afterburner exit.
        let stream = |mdot: f64, pt: f64, tt: f64, cp: f64, gamma: f64| -> f64 {
            let r = cp * (gamma - 1.0) / gamma;
            let t = tt / (1.0 + 0.5 * (gamma - 1.0) * DUCT_MACH * DUCT_MACH);
            let p = pt / num::pow(tt / t, gamma / (gamma - 1.0));
            let v = DUCT_MACH * num::sqrt(gamma * r * t);
            let area = mdot / (p / (r * t) * v).max(1e-9);
            mdot * v + (p - pressure) * area
        };
        let face = stream(airflow, pt2, tt0, 1004.7, air::GAMMA);
        let exit = stream(airflow * (1.0 + fuel_air), pt2 * gain, t7, CP_HOT, GAMMA_HOT);
        let inlet_force = face - airflow * v0;
        let engine_force = exit - face;
        SideOutput {
            thrust,
            fuel: airflow * fuel_air,
            airflow,
            cip: pt2,
            cit: temperature * (1.0 + 0.5 * (air::GAMMA - 1.0) * CIT_RECOVERY * mach * mach),
            spike_aft: (self.spike_aft.at(mach) - inlet.spike_forward).max(0.0),
            bypass: inlet.bypass,
            afterburner,
            inlet_force,
            engine_force,
            nozzle_force: thrust - inlet_force - engine_force,
        }
    }
}
