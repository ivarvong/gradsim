//! What an SR-71 panel can read: air data as the triple display indicator shows it, engine and inlet
//! indications, fuel and c.g., and the flight-envelope judge. Observing never changes the state.
use super::controls::Controls;
use super::fuel::{self, TANKS};
use super::{calibrated_airspeed, limit_load_factor, ChuteState, Command, GearState, InletState, Sr71, State, FT, G0, KT};
use crate::air;
use crate::env::Env;
use crate::num::Angle;
use crate::time::{Dt, Time};

/// A flight-envelope limit of T.O. SR-71A-1 section V. Exhaustive: the panel must say what each means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Limit {
    /// Above the design limit speed VL (figure 5-3).
    DesignSpeed,
    /// Above the maximum speed for normal operation Vh (figure 5-3).
    NormalSpeed,
    /// Below the minimum speed: 310 KEAS supersonic, 300 KEAS subsonic above 25 000 ft (figure 5-3).
    MinimumSpeed,
    /// Above Mach 3.2, the design Mach number (3.3 only when authorised).
    Mach,
    /// Compressor inlet temperature above 427 C.
    CompressorInletTemperature,
    /// Load factor outside the limit for the Mach and weight.
    LoadFactor,
    /// Angle of attack above 14 deg below 25 000 ft, 10 deg subsonic above, 8 deg supersonic.
    AngleOfAttack,
    /// Above 85 000 ft.
    Altitude,
    /// Gear not up above 300 KEAS or Mach 0.7.
    GearSpeed,
}

impl Limit {
    pub const ALL: [Limit; 9] = [
        Limit::DesignSpeed,
        Limit::NormalSpeed,
        Limit::MinimumSpeed,
        Limit::Mach,
        Limit::CompressorInletTemperature,
        Limit::LoadFactor,
        Limit::AngleOfAttack,
        Limit::Altitude,
        Limit::GearSpeed,
    ];
    pub fn label(self) -> &'static str {
        match self {
            Limit::DesignSpeed => "above design limit speed",
            Limit::NormalSpeed => "above maximum normal airspeed",
            Limit::MinimumSpeed => "below minimum airspeed",
            Limit::Mach => "above Mach 3.2",
            Limit::CompressorInletTemperature => "CIT above 427 C",
            Limit::LoadFactor => "load factor limit",
            Limit::AngleOfAttack => "angle of attack limit",
            Limit::Altitude => "above 85,000 ft",
            Limit::GearSpeed => "gear down above its limit speed",
        }
    }
    pub fn bit(self) -> u32 {
        1 << Limit::ALL.iter().position(|l| *l == self).unwrap_or(0)
    }
}

/// The CIT limit, K (T.O. SR-71A-1 figure 3-20 and section V: "427 C CIT maximum").
pub const CIT_LIMIT: f64 = 427.0 + 273.15;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Readout {
    pub mach: f64,
    /// Equivalent airspeed, m/s.
    pub keas: f64,
    /// Calibrated airspeed, m/s.
    pub kias: f64,
    pub total_temperature: f64,
    pub cit: [f64; 2],
    pub cip: [f64; 2],
    pub fuel: [f64; TANKS],
    pub fuel_total: f64,
    pub fuel_flow: f64,
    pub cg_percent: f64,
    pub mass: f64,
    pub power: [f64; 2],
    pub afterburner: [bool; 2],
    pub thrust: [f64; 2],
    pub inlet: [InletState; 2],
    pub spike_aft: [f64; 2],
    pub bypass: [f64; 2],
    /// Share of the two engines' net force developed in the inlets, engines and nozzles (sums to one).
    pub share: [f64; 3],
    pub gear: GearState,
    pub chute: ChuteState,
    pub load_factor: f64,
    pub limits: u32,
}

pub fn readout<E: Env>(veh: &Sr71, env: &E, dt: Dt, s: &State, u: &Controls, altitude_msl: f64) -> Readout {
    let t = Time::at(s.body.tick, dt, 0.0);
    let m = &s.body.motion;
    let e = veh.evaluate(t, m, &s.body.stores, &Command { controls: *u, discrete: s.discrete }, env, dt.seconds());
    let (mach, keas, kias, tt, alpha_deg) = match e.air {
        None => (0.0, 0.0, 0.0, 0.0, 0.0),
        Some(a) => (
            a.mach(),
            a.keas(),
            calibrated_airspeed(a.pressure, a.mach()),
            a.temperature * air::total_temperature_ratio(a.mach()),
            Angle::from_radians(a.alpha()).degrees(),
        ),
    };
    let load_factor = -e.wrench.force.z / (e.mass.mass * G0);
    let weight_lb = e.mass.mass / fuel::LB;
    let net: f64 = e.sides.iter().map(|x| x.thrust).sum();
    let part = |f: fn(&super::propulsion::SideOutput) -> f64| -> f64 {
        if net.abs() > 1.0 {
            e.sides.iter().map(f).sum::<f64>() / net
        } else {
            0.0
        }
    };
    let altitude_ft = altitude_msl / FT;
    let kt = keas / KT;
    let gear_out = match s.discrete.gear {
        GearState::Up => false,
        GearState::Down | GearState::Moving { .. } => true,
    };
    let subsonic_min = if altitude_ft > 25_000.0 { 300.0 } else { 0.0 };
    let checks = [
        (Limit::DesignSpeed, kt > veh.vl_keas.at(mach)),
        (Limit::NormalSpeed, kt > veh.vh_keas.at(mach)),
        (Limit::MinimumSpeed, if mach > 1.0 { kt < 310.0 } else { kt < subsonic_min && e.contacts == 0 }),
        (Limit::Mach, mach > 3.2),
        (Limit::CompressorInletTemperature, e.sides.iter().any(|x| x.cit > CIT_LIMIT)),
        (Limit::LoadFactor, e.contacts == 0 && (load_factor > limit_load_factor(mach, weight_lb) || load_factor < -0.1)),
        (
            Limit::AngleOfAttack,
            e.contacts == 0
                && alpha_deg
                    > if mach > 1.0 {
                        8.0
                    } else if altitude_ft > 25_000.0 {
                        10.0
                    } else {
                        14.0
                    },
        ),
        (Limit::Altitude, altitude_ft > 85_000.0),
        (Limit::GearSpeed, gear_out && (kt > 300.0 || mach > 0.7)),
    ];
    let tanks = Sr71::tanks(&s.body.stores);
    Readout {
        mach,
        keas,
        kias,
        total_temperature: tt,
        cit: [e.sides[0].cit, e.sides[1].cit],
        cip: [e.sides[0].cip, e.sides[1].cip],
        fuel: tanks,
        fuel_total: fuel::total(&tanks),
        fuel_flow: e.sides[0].fuel + e.sides[1].fuel,
        cg_percent: fuel::percent_mac(e.cg_station),
        mass: e.mass.mass,
        power: [s.body.stores[TANKS], s.body.stores[TANKS + 1]],
        afterburner: [e.sides[0].afterburner, e.sides[1].afterburner],
        thrust: [e.sides[0].thrust, e.sides[1].thrust],
        inlet: s.discrete.inlets,
        spike_aft: [e.sides[0].spike_aft, e.sides[1].spike_aft],
        bypass: [e.sides[0].bypass, e.sides[1].bypass],
        share: [part(|x| x.inlet_force), part(|x| x.engine_force), part(|x| x.nozzle_force)],
        gear: s.discrete.gear,
        chute: s.discrete.chute,
        load_factor,
        limits: checks.iter().filter(|(_, hit)| *hit).fold(0, |acc, (l, _)| acc | l.bit()),
    }
}
