//! The engine's slow states, advanced once per tick after the integration: the cylinder heads' and the oil's
//! temperatures from the heat the combustion and friction put in and the cooling air takes out, the oil's quantity
//! and pressure, the fuel on the intake's walls (the primer, a cold crank, a flooded or heat-soaked engine), the
//! spark plugs' deposits, detonation and the damage it does, and carburettor ice from the air's moisture.
//!
//! What the combustion sees of all this each tick is an `engine::Condition` (`condition`); at a warm, healthy engine
//! it is `Condition::NORMAL` exactly, so the flying of a warm engine is the model's before these states existed.
//!
//! Sources and what each number is (README, "Systems", lists them again):
//! - Heat to the cylinder walls: 15 to 35 % of the fuel's energy in spark-ignition engines (Heywood, Internal
//!   Combustion Engine Fundamentals, ch. 12; FROM MEMORY); `HEAD_SHARE` 0.25 is that range's middle. Forced-convection
//!   cooling across finned heads goes as the cooling air's mass flux to the power 0.6 (a turbulent-flow correlation's
//!   usual exponent; FROM MEMORY). The cooling air is the flight's airspeed and the propeller's jet over the cowl (the
//!   jet's speed at full power, static, 32.6 m/s, is the airframe model's own: lab notebook
//!   gradsim-aft-stick-2026-12-12). `HEAD_COOLING` is CALIBRATED to a cylinder-head temperature of 380 F in a 75 %
//!   cruise at 8,000 ft, an ESTIMATE of typical O-320 practice (the operator's manual's limit, 500 F, is the line).
//! - Oil: the O-320's induction pipes run through the oil sump, so the intake walls are at the oil's temperature
//!   (FROM MEMORY of the Lycoming O-320 layout). `OIL_COOLING` is CALIBRATED to 190 F in the same cruise (ESTIMATE,
//!   inside the 100-245 F green arc). Sump 7 quarts (C172P POH p. 1-4, NTSB docket item 40478291, in docs/sources).
//! - The wet intake: fuel that does not reach the cylinders burnable at a slow crank wets the walls; the film is
//!   drawn back in with the air at a fraction per cycle that grows with the walls' temperature. These are CHOSEN to
//!   reproduce the handbook's starting procedures (prime a cold engine, not a hot one; a flooded engine clears with
//!   the mixture at idle cut-off and the throttle open), which the validation table checks as behaviour.
//! - Carburettor ice (`carburettor`): the charge cools in the venturi as the fuel evaporates, by more in warm air
//!   (more of the fuel evaporates there) and in proportion to the fuel; where the bulk air falls below its dew point
//!   water condenses, and the condensation's latent heat warms the stream back; ice forms where the coldest surface
//!   (the throttle plate, colder than the bulk) is below freezing and enough water has condensed. PHAK FAA-H-8083-25C
//!   ch. 7 gives the mechanism and a drop of up to 60-70 F. The six constants are FITTED to the FAA's icing chart (SAIB
//!   CE-09-35, the "icing, glide and cruise power" line, digitised: lab notebook gradsim-systems-2026-12-12) by a grid
//!   search, rms 3.0 F over 14 dew points from 15 to 80 F.
//! - Detonation: a knock index rising with manifold pressure, charge temperature and head temperature, worst near
//!   the stoichiometric mixture (FAA-H-8083-25C ch. 7, detonation: high power, high temperature, too lean a mixture);
//!   its scale is CHOSEN so a normally operated engine never knocks (100LL, compression 8.5).
use super::engine::{self, Condition, EngineOutput, DISPLACEMENT, STOICHIOMETRIC};
use crate::controls::{Inputs, Magnetos};
use crate::num;

/// Specific gas constant of air, J/(kg K).
const R_AIR: f64 = crate::air::R;
/// Lower heating value of avgas, J/kg (about 43.5 MJ/kg; FROM MEMORY).
pub const HEATING_VALUE: f64 = 43.5e6;
/// Share of the fuel's released energy that goes into the cylinder heads and barrels. ESTIMATE (Heywood ch. 12).
pub const HEAD_SHARE: f64 = 0.25;
/// Rich of the peak the excess fuel's evaporation and the cooler flame take heat from the heads: their share falls
/// as 1 / (1 + `RICH_COOLING` (phi - `HOTTEST_PHI`)). ESTIMATE: about 80 F off a 350 F rise at full rich in cruise
/// (phi 1.45), the reason the handbooks' climbs are flown rich (FAA-H-8083-25C ch. 7: an excessively lean mixture
/// raises the cylinder-head temperature; enrichment cools).
pub const RICH_COOLING: f64 = 0.8;
pub const HOTTEST_PHI: f64 = 1.05;
/// Heat capacity of the heads and barrels, J/K: four cylinders of about 9 kg at 700 J/(kg K). ESTIMATE.
pub const HEAD_CAPACITY: f64 = 25_000.0;
/// Cooling conductance of the heads, W/K per (kg/(m^2 s))^0.6 of cooling-air mass flux. CALIBRATED (module doc).
pub const HEAD_COOLING: f64 = 23.6;
/// Speed of the propeller's jet over the cowl at full power, static, m/s (the airframe model's slipstream).
pub const JET_SPEED: f64 = 32.6;
/// Heat capacity of the oil and the crankcase it warms, J/K, per quart of oil and fixed. ESTIMATES (oil 0.83 kg a
/// quart at 2 kJ/(kg K); crankcase about 45 kg of aluminium at 0.9 kJ/(kg K)).
pub const OIL_CAPACITY_QT: f64 = 1_700.0;
pub const CASE_CAPACITY: f64 = 40_000.0;
/// Share of the friction power that goes into the oil, and of the fuel's energy (piston crowns, rings). ESTIMATES.
pub const OIL_FRICTION_SHARE: f64 = 0.7;
pub const OIL_FUEL_SHARE: f64 = 0.02;
/// The oil cooler's conductance, W/K per (kg/(m^2 s))^0.6. CALIBRATED (module doc).
pub const OIL_COOLING: f64 = 12.5;
/// Oil quantity, US quarts: the sump's capacity (POH p. 1-4: sump 7 quarts) and the level below which the pump's
/// pickup draws air (ESTIMATE).
pub const OIL_FULL: f64 = 7.0;
pub const OIL_PICKUP: f64 = 2.0;
/// An oil leak's rate at full pressure, quarts per second (a broken line: about a quart a minute). CHOSEN.
pub const OIL_LEAK: f64 = 1.0 / 60.0;
/// Oil pressure, psi: the relief valve's setting, and the pump's pressure per 1000 rpm with oil at 180 F before the
/// valve opens. ESTIMATES inside the O-320's limits (60-90 psi normal, 25 psi idle minimum, 115 psi cold start): the pump's is
/// the least that keeps 25 psi at an idle of 600 rpm with the oil at its 245 F limit.
pub const OIL_RELIEF: f64 = 80.0;
pub const OIL_PUMP: f64 = 83.0;
/// The slowest idle, rad/s: from here up the bearings need the pump's pressure (`starved`). CHOSEN (500 rpm).
const IDLE: f64 = 500.0 / engine::RPM;
/// Primer: fuel delivered by one stroke, kg (about 2.5 cc of avgas at 0.72 g/cc). ESTIMATE.
pub const PRIMER_STROKE: f64 = 0.0018;
/// Below this crankshaft speed the carburettor's fuel settles on cold walls rather than reaching the cylinders as
/// a burnable spray; at and above `SPRAY_RPM` all of it is carried. rpm. CHOSEN.
pub const CRANK_RPM: f64 = 200.0;
pub const SPRAY_RPM: f64 = 500.0;
/// Intake-wall temperatures (K) at which a crank carries none of the fuel to the cylinders burnable, and all of it
/// that a slow airflow can (CHOSEN: about -20 C and +40 C).
pub const WALL_COLD: f64 = 253.15;
pub const WALL_WARM: f64 = 313.15;
/// Fraction of the wall film drawn in per engine cycle, cold and warm walls. CHOSEN.
pub const FILM_DRAW_COLD: f64 = 0.04;
pub const FILM_DRAW_WARM: f64 = 0.3;
/// A stopped engine's film evaporates and drains with this time constant at the warm wall, s. CHOSEN.
pub const FILM_DRY: f64 = 300.0;
/// Hot soak: above this oil temperature a stopped engine's carburettor percolates fuel into the intake, kg/s per K
/// above it. CHOSEN so that what percolates and what evaporates (`FILM_DRY`) balance well short of a flood at a cruise's
/// oil temperature (an O-320 stopped for fuel starts again as usual), and past it in some minutes with the oil at its limit.
pub const SOAK: f64 = 343.15;
pub const PERCOLATION: f64 = 1.0e-7;
/// Plug deposits: seconds of rich low-power running before the plugs begin to misfire, and the further seconds to
/// misfire entirely; deposits burn off at high power. CHOSEN (lead fouling after long rich idling).
pub const FOULING_ONSET: f64 = 900.0;
pub const FOULING_SPAN: f64 = 1800.0;
/// Knock index scale: the index is 1 where detonation begins. CHOSEN (module doc).
pub const KNOCK_MAP: f64 = 101_325.0;
pub const KNOCK_CHT: f64 = 505.0;
pub const KNOCK_CHT_SPAN: f64 = 40.0;
/// Damage per second of knock intensity, and the friction rise and damage rate of oil starvation. CHOSEN.
pub const KNOCK_DAMAGE: f64 = 0.004;
pub const STARVATION_DAMAGE: f64 = 0.02;
/// Carburettor (module doc; FITTED to the SAIB chart): the venturi's bulk cooling at equivalence ratio `CARB_PHI`, in
/// warm air (K), the inlet temperature where it starts (K) and the scale over which it grows (K), so that the drop is
/// `CARB_DROP` phi / `CARB_PHI` (1 - exp(-(T - `CARB_ONSET`) / `CARB_SCALE`)); the throttle plate's surface below
/// the bulk (K); the share of the condensate's latent heat kept by the stream; the condensate (kg of water per kg of
/// air) below which no ice forms; and the venturi's pressure over the inlet's.
pub const CARB_DROP: f64 = 46.0;
pub const CARB_PHI: f64 = 1.3;
pub const CARB_ONSET: f64 = 255.372;
pub const CARB_SCALE: f64 = 55.0;
pub const PLATE_BELOW_BULK: f64 = 12.0;
pub const LATENT_KEPT: f64 = 0.3;
pub const CONDENSATE_MIN: f64 = 0.0003;
pub const VENTURI_PRESSURE: f64 = 0.95;
/// Latent heat of condensation over the specific heat of air, K per kg/kg of water.
pub const LATENT_OVER_CP: f64 = 2.5e6 / 1005.0;
/// Ice: the mass that covers the whole bore (kg), and the fraction of the moisture above saturation that deposits.
/// CHOSEN.
pub const ICE_FULL: f64 = 0.025;
pub const ICE_CAPTURE: f64 = 0.25;
/// Ice melts at this rate per kelvin the surface is above freezing, fraction of the bore per second. CHOSEN.
pub const ICE_MELT: f64 = 0.002;

/// The engine's slow state (beside `EngineState`'s fuel in the lines, ice, oil temperature, EGT probe).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Powerplant {
    /// Cylinder-head temperature, K.
    pub cht: f64,
    /// Oil in the sump, US quarts.
    pub oil_quantity: f64,
    /// Liquid fuel on the intake's walls, kg.
    pub film: f64,
    /// Fuel drawn into the primer's barrel, kg (filled as the knob is pulled out, sprayed when it is pushed in).
    pub primer: f64,
    /// Lead deposits on each magneto's plugs, as seconds of rich low-power running (`FOULING_ONSET` ...).
    pub deposits: [f64; 2],
    /// Damage, 0 (none) to 1 (the engine stops making power).
    pub damage: f64,
    /// Detonation intensity this tick, 0 (none) and up.
    pub knock: f64,
    /// Water mixing ratio of the air the engine breathes, kg of water per kg of dry air (the scenario's humidity).
    pub moisture: f64,
}

impl Powerplant {
    pub const WORDS: usize = 9;
    pub fn words(&self) -> [u64; Self::WORDS] {
        [self.cht, self.oil_quantity, self.film, self.primer, self.deposits[0], self.deposits[1], self.damage, self.knock, self.moisture]
            .map(f64::to_bits)
    }
    pub fn from_words(w: [u64; Self::WORDS]) -> Powerplant {
        let f = w.map(f64::from_bits);
        Powerplant {
            cht: f[0],
            oil_quantity: f[1],
            film: f[2],
            primer: f[3],
            deposits: [f[4], f[5]],
            damage: f[6],
            knock: f[7],
            moisture: f[8],
        }
    }
    /// A warm engine (after the run-up), or a cold one at ambient temperature `ambient` (K).
    pub fn warm(moisture: f64) -> Powerplant {
        Powerplant { cht: 273.15 + 150.0, oil_quantity: 6.0, film: 0.0, primer: 0.0, deposits: [0.0; 2], damage: 0.0, knock: 0.0, moisture }
    }
    pub fn cold(ambient: f64, moisture: f64) -> Powerplant {
        Powerplant { cht: ambient, ..Powerplant::warm(moisture) }
    }
}

/// The failures of the engine that the slow state reads, from the failure set.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Faults {
    pub magneto: [bool; 2],
    pub oil_leak: bool,
    pub stuck_valve: bool,
}

/// How far the bearings want for oil, 0 to 1: not at all with 10 psi or more, and by the speed they turn at below that. At
/// a starter's speed, and running down, they turn on the oil still in them, so a warm engine, whose thin oil gives the
/// pump next to no pressure then, starts as readily as a cold one; from an idle up they need the pump. CHOSEN.
fn starved(w: f64, oil_pressure: f64) -> f64 {
    if oil_pressure < 10.0 {
        ((w - engine::FIRING_SPEED) / (IDLE - engine::FIRING_SPEED)).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// What the combustion sees this tick, from the slow state, the crankshaft speed `w` (rad/s), the intake wall's
/// (the oil's) temperature `wall` (K), ambient pressure `pressure` (Pa) and the starter's supply.
pub fn condition(p: &Powerplant, w: f64, wall: f64, pressure: f64, faults: &Faults, starter: f64, oil_pressure: f64) -> Condition {
    let rpm = w * engine::RPM;
    let vaporised = if rpm >= SPRAY_RPM {
        1.0
    } else {
        let warm = ((wall - WALL_COLD) / (WALL_WARM - WALL_COLD)).clamp(0.0, 1.0);
        let low = 0.6 * warm;
        let s = ((rpm - CRANK_RPM) / (SPRAY_RPM - CRANK_RPM)).clamp(0.0, 1.0);
        low + (1.0 - low) * s
    };
    let film = if p.film > 0.0 { film_phi(p.film, wall, pressure) } else { 0.0 };
    let spark = |i: usize| {
        if faults.magneto[i] {
            0.0
        } else if p.deposits[i] <= FOULING_ONSET {
            1.0
        } else {
            1.0 - ((p.deposits[i] - FOULING_ONSET) / FOULING_SPAN).clamp(0.0, 1.0)
        }
    };
    let power = if p.damage > 0.0 { (1.0 - p.damage).max(0.0) } else { 1.0 };
    // Oil starvation: the bearings run dry and friction climbs; a seized engine (damage 1 from it) holds.
    let dry = starved(w, oil_pressure);
    let friction = if dry > 0.0 { 1.0 + dry * (3.0 * (1.0 - oil_pressure / 10.0) + 30.0 * p.damage) } else { 1.0 };
    let friction = if p.damage >= 1.0 { 40.0 } else { friction };
    Condition {
        vaporised,
        film,
        sparks: [spark(0), spark(1)],
        cylinders: if faults.stuck_valve { 0.75 } else { 1.0 },
        power,
        friction,
        starter,
    }
}

/// Fraction of the film drawn in per engine cycle at wall temperature `wall` (K).
fn film_draw(wall: f64) -> f64 {
    let warm = ((wall - WALL_COLD) / (WALL_WARM - WALL_COLD)).clamp(0.0, 1.0);
    FILM_DRAW_COLD + (FILM_DRAW_WARM - FILM_DRAW_COLD) * warm
}

/// The equivalence ratio the film adds to the charge: each cycle draws `film_draw` of it into a charge of about 0.85
/// of the displacement at manifold density, so the ratio does not depend on speed or manifold pressure (both scale
/// the film drawn and the air alike): phi = k F R T / (0.85 V_d p_ambient f_s), with the charge at the wall's
/// temperature and about ambient pressure.
pub fn film_phi(film: f64, wall: f64, pressure: f64) -> f64 {
    film_draw(wall) * film * R_AIR * wall / (0.85 * DISPLACEMENT * pressure.max(1_000.0) * STOICHIOMETRIC)
}

/// The air around the engine this tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ambient {
    /// Static pressure (Pa), temperature (K), density (kg/m^3), airspeed (m/s).
    pub pressure: f64,
    pub temperature: f64,
    pub density: f64,
    pub airspeed: f64,
}

/// Saturation vapour pressure over water (or over ice below 0 C), Pa: the Magnus form with Alduchov and Eskridge's
/// constants (FROM MEMORY; within 0.4 % from -40 to 50 C).
pub fn saturation_pressure(t: f64) -> f64 {
    let c = t - 273.15;
    if c >= 0.0 {
        610.94 * num::exp(17.625 * c / (c + 243.04))
    } else {
        611.21 * num::exp(22.587 * c / (c + 273.86))
    }
}

/// Mixing ratio of saturated air at temperature `t` (K) and pressure `p` (Pa), kg/kg.
pub fn saturation_ratio(t: f64, p: f64) -> f64 {
    let e = saturation_pressure(t);
    0.622 * e / (p - e).max(1.0)
}

/// The mixing ratio of air with dew point `dew` (K) at pressure `p` (Pa).
pub fn ratio_at_dew_point(dew: f64, p: f64) -> f64 {
    saturation_ratio(dew, p)
}

/// The carburettor's state for an inlet temperature (K, carburettor heat included), the metered equivalence ratio,
/// the inlet pressure (Pa) and the air's water mixing ratio (kg/kg).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Carburettor {
    /// The bulk charge's temperature after the venturi, condensation's warming included, K.
    pub bulk: f64,
    /// The throttle plate's surface, K.
    pub surface: f64,
    /// Water condensed out of the air, kg per kg of air.
    pub condensed: f64,
}

pub fn carburettor(inlet: f64, phi: f64, p0: f64, moisture: f64) -> Carburettor {
    let warmth = 1.0 - num::exp(-(inlet - CARB_ONSET).max(0.0) / CARB_SCALE);
    let dry = inlet - CARB_DROP * (phi.clamp(0.0, 2.0) / CARB_PHI) * warmth;
    let p = VENTURI_PRESSURE * p0.max(1_000.0);
    let mut bulk = dry;
    if moisture > saturation_ratio(dry, p) {
        // The latent heat of what condenses warms the stream, so less condenses: the fixed point, damped.
        for _ in 0..40 {
            let condensing = (moisture - saturation_ratio(bulk, p)).max(0.0);
            bulk = 0.5 * bulk + 0.5 * (dry + LATENT_KEPT * LATENT_OVER_CP * condensing);
        }
    }
    let condensed = (moisture - saturation_ratio(bulk, p)).max(0.0);
    Carburettor { bulk, surface: bulk - PLATE_BELOW_BULK, condensed }
}

/// One tick of the slow state. `out` is the engine at the end of the integrated tick (None in vacuum), `w` the
/// crankshaft speed, `oil_temp` the oil's temperature (K; `EngineState::oil`), `ice` the ice's share of the bore.
/// Returns the new state, the new oil temperature and the new ice.
#[allow(clippy::too_many_arguments)]
pub fn advance(
    p: &Powerplant,
    out: Option<&EngineOutput>,
    u: &Inputs,
    primer: (bool, bool),
    fuel_at_primer: bool,
    w: f64,
    oil_temp: f64,
    ice: f64,
    air: &Ambient,
    faults: &Faults,
    oil_pressure: f64,
    dt: f64,
) -> (Powerplant, f64, f64) {
    let rpm = w * engine::RPM;
    let running = out.is_some_and(|o| o.running);
    let (air_flow, phi, brake, map, fuel_flow) = out.map_or((0.0, 0.0, 0.0, air.pressure, 0.0), |o| {
        let air_flow = if o.phi > 0.0 && o.fuel_flow > 0.0 { o.fuel_flow / (o.phi * STOICHIOMETRIC) } else { 0.0 };
        (air_flow, o.phi, o.brake_power, o.manifold_pressure, o.fuel_flow)
    });
    // Engine air flow by the pumping, when no fuel is metered (the film alone, or cut off): the charge at manifold
    // density, 0.85 of the displacement each cycle.
    let air_flow =
        if air_flow > 0.0 { air_flow } else { 0.85 * DISPLACEMENT * map / (R_AIR * air.temperature) * w / (4.0 * core::f64::consts::PI) };
    // Released energy: the fuel that burns, limited by the air on the rich side.
    let burnt = if running { air_flow * STOICHIOMETRIC * phi.min(1.0) * HEATING_VALUE } else { 0.0 };
    let jet = JET_SPEED * (rpm / engine::RATED_RPM);
    let cooling_speed = num::sqrt(air.airspeed * air.airspeed + jet * jet);
    let flux = num::pow((air.density * cooling_speed).max(0.0), 0.6);
    // Detonation: knock index from manifold pressure, the charge's and the heads' temperature, and the mixture.
    let charge_t = air.temperature + u.carb_heat * engine::CARB_HEAT_RISE;
    let off_peak = (phi - 1.0) / 0.25;
    let lean_peak = num::exp(-(off_peak * off_peak));
    let index = if running {
        (map / KNOCK_MAP)
            * (charge_t / 288.15)
            * num::exp((p.cht - KNOCK_CHT) / KNOCK_CHT_SPAN)
            * lean_peak
            * (brake / engine::RATED_POWER).clamp(0.0, 1.5)
    } else {
        0.0
    };
    let knock = (index - 1.0).max(0.0);
    // Cylinder heads.
    let rich = 1.0 / (1.0 + RICH_COOLING * (phi - HOTTEST_PHI).max(0.0));
    let head_in = HEAD_SHARE * burnt * rich * (1.0 + 0.5 * knock);
    let head_out = HEAD_COOLING * flux * (p.cht - air.temperature);
    let cht = p.cht + (head_in - head_out) * dt / HEAD_CAPACITY;
    // Oil: friction heat and a little of the fuel's; the cooler; the heads warm the case.
    let friction_power = out.map_or(0.0, |o| (o.friction_torque * w).max(0.0));
    let oil_in = OIL_FRICTION_SHARE * friction_power + OIL_FUEL_SHARE * burnt + 0.02 * head_out;
    let oil_out = OIL_COOLING * flux * (oil_temp - air.temperature) + 2.0 * (oil_temp - air.temperature);
    let capacity = CASE_CAPACITY + OIL_CAPACITY_QT * p.oil_quantity.max(0.5);
    let oil = oil_temp + (oil_in - oil_out) * dt / capacity;
    // Oil leak.
    let oil_quantity = if faults.oil_leak {
        (p.oil_quantity - OIL_LEAK * (oil_pressure / OIL_RELIEF).clamp(0.0, 1.2) * dt).max(0.0)
    } else {
        p.oil_quantity
    };
    // The wet intake: the primer; the crank's unburnable fuel; the film drawn in; a stopped engine drying; hot soak.
    let (pulled, pushed) = primer;
    let primer_fuel = if pulled && fuel_at_primer {
        PRIMER_STROKE
    } else if pushed {
        0.0
    } else {
        p.primer
    };
    let sprayed = if pushed { p.primer } else { 0.0 };
    let cond_vap = condition(p, w, oil_temp, air.pressure, faults, 0.0, oil_pressure).vaporised;
    let wetted = fuel_flow * (1.0 - cond_vap);
    let cycles = w / (4.0 * core::f64::consts::PI);
    let drawn = p.film * film_draw(oil_temp) * cycles * (map / air.pressure.max(1.0)).clamp(0.0, 1.2);
    let dried = p.film * (oil_temp / WALL_WARM) / FILM_DRY;
    let soak = if rpm < 50.0 && oil_temp > SOAK { PERCOLATION * (oil_temp - SOAK) } else { 0.0 };
    let film = (p.film + sprayed + (wetted + soak - drawn - dried) * dt).max(0.0);
    let film = if film < 1.0e-7 { 0.0 } else { film };
    // Plug deposits: rich, low power, cool heads foul; high power burns them off. Only past the onset do they matter.
    let fouling = running && phi > 1.25 && brake < 0.3 * engine::RATED_POWER;
    let burning = running && brake > 0.6 * engine::RATED_POWER;
    let deposits = p.deposits.map(|d| {
        if fouling {
            d + dt
        } else if burning {
            (d - 4.0 * dt).max(0.0)
        } else {
            d
        }
    });
    // Damage: detonation, and running with no oil pressure.
    let starving = if running { starved(w, oil_pressure) } else { 0.0 };
    let damage = (p.damage + KNOCK_DAMAGE * knock * dt + STARVATION_DAMAGE * starving * dt).min(1.0);
    // Carburettor ice: moisture above saturation at the coldest surface, deposited when it is below freezing.
    let inlet = air.temperature + u.carb_heat * engine::CARB_HEAT_RISE;
    let p0 = air.pressure + 0.5 * air.density * air.airspeed * air.airspeed * 0.7;
    let carb = carburettor(inlet, out.map_or(0.0, |o| if o.fuel_flow > 0.0 { o.phi } else { 0.0 }), p0, p.moisture);
    let surface = carb.surface;
    let excess = (carb.condensed - CONDENSATE_MIN).max(0.0);
    let growth = if surface < 273.15 && air_flow > 0.0 { ICE_CAPTURE * excess * air_flow / ICE_FULL } else { 0.0 };
    let melt = if surface > 273.15 { ICE_MELT * (surface - 273.15) } else { 0.0 };
    let ice = if growth > 0.0 || ice > 0.0 { (ice + (growth * (1.0 - ice) - melt) * dt).clamp(0.0, 1.0) } else { 0.0 };
    let next = Powerplant { cht, oil_quantity, film, primer: primer_fuel, deposits, damage, knock, ..*p };
    let _ = Magnetos::Both;
    (next, oil, ice)
}

/// Oil pressure, psi, at crankshaft speed `w` and oil temperature `t` (K), with `quantity` quarts in the sump: the
/// pump's delivery against the bearings' leakage goes as speed and as the square root of viscosity (between a
/// laminar leak's, in proportion, and an orifice's, none), capped by the relief valve; cold oil is thick (the valve's setting rises a little with it), and below the pickup's level the pump draws air.
pub fn oil_pressure(w: f64, t: f64, quantity: f64) -> f64 {
    let rpm = w * engine::RPM;
    if rpm < 50.0 {
        return 0.0;
    }
    // Viscosity relative to 180 F (355 K): about halving every 20 K (ESTIMATE for SAE 50 mineral oil).
    let thick = num::pow(2.0, (355.0 - t) / 20.0).clamp(0.3, 20.0);
    let delivered = OIL_PUMP * rpm / 1000.0 * num::sqrt(thick);
    let relief = OIL_RELIEF * (1.0 + 0.4 * ((355.0 - t) / 60.0).clamp(0.0, 1.0));
    let pumped = delivered.min(relief);
    let suction = ((quantity - 0.5) / (OIL_PICKUP - 0.5)).clamp(0.0, 1.0);
    pumped * suction
}
