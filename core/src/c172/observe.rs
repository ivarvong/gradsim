//! What an observer of the Cessna can read: the instruments as they read and the true values beside them, the
//! stall warning, the engine instruments, the loading, the limits, and the touchdown just made. Observing reads the
//! state and never changes it (the touchdown record and the instruments' lags are discrete state, kept in `Discrete`).
use super::systems::{System, Systems};
use super::{engine, mass, Evaluation, State, ENGINE, FUEL_LEFT, FUEL_RIGHT};
use crate::air;
use crate::env::{Atmosphere, Env};
use crate::frames::{Body, V};
use crate::num;
use crate::time::Time;
use simkernel::body::Motion;

/// The stall warning horn: a pneumatic reed fed by an opening in the left wing's leading edge (the 172P's system;
/// FROM MEMORY). The opening senses the leading edge's suction, which follows the section's lift: the horn sounds when
/// the left wing's strip at the opening reaches `STALL_WARNING_RATIO` of its own stall angle (measured from its zero
/// lift, flaps included), whatever the centre of gravity. CALIBRATED to the handbook's 5 to 10 knots above the stall
/// (recalled) flaps up, at the 1 kt/s deceleration of a certification stall; with flaps 30 it sounds 12 kt early (a
/// MISS in the README's table).
pub const STALL_WARNING_STRIP: usize = 1;
pub const STALL_WARNING_RATIO: f64 = 0.75;
/// The horn needs airflow through the opening. CHOSEN, m/s.
pub const STALL_WARNING_MIN_SPEED: f64 = 10.0;

/// Limits, as bits of `Readout::limits` (names in the schema's `c172_limits`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Limit {
    /// Above Vne, 158 KIAS.
    NeverExceed,
    /// Above Vno, 127 KIAS (the yellow arc: smooth air only).
    Caution,
    /// Flaps beyond 10 degrees above 85 KIAS, or 10 degrees above 110 KIAS.
    FlapSpeed,
    /// Load factor beyond the category's limit (normal +3.8/-1.52, utility +4.4/-1.76).
    LoadFactor,
    /// Weight above the category's maximum.
    Weight,
    /// Centre of mass outside the category's envelope.
    CentreOfGravity,
    /// Engine speed above the 2700 rpm red line.
    Overspeed,
}

impl Limit {
    pub const ALL: [Limit; 7] =
        [Limit::NeverExceed, Limit::Caution, Limit::FlapSpeed, Limit::LoadFactor, Limit::Weight, Limit::CentreOfGravity, Limit::Overspeed];
    pub fn label(self) -> &'static str {
        match self {
            Limit::NeverExceed => "above Vne 158 KIAS",
            Limit::Caution => "in the caution range above 127 KIAS",
            Limit::FlapSpeed => "flaps extended above their speed (85 KIAS, 110 at 10 deg)",
            Limit::LoadFactor => "load factor beyond the category limit",
            Limit::Weight => "weight above the category maximum",
            Limit::CentreOfGravity => "centre of gravity outside the category envelope",
            Limit::Overspeed => "engine above 2700 rpm",
        }
    }
    pub fn bit(self) -> u32 {
        1 << Limit::ALL.iter().position(|l| *l == self).unwrap_or(0)
    }
}

/// Category of a loading, by the type certificate's limits: FAA TCDS 3A12 Rev. 89 (15 Sep 2026), Model 172P, p. 15,
/// landplane: normal category 2400 lb, c.g. +35.0 to +47.3 in at 1950 lb or less, +39.5 to +47.3 at 2400 lb; utility
/// category 2100 lb, +35.0 to +40.5 at 1950 lb or less, +36.5 to +40.5 at 2100 lb; "straight line variation between
/// points given". (The forward limits were recalled as +38.5 and +37.5 before the certificate was obtained.)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Utility,
    Normal,
    /// Outside both: overweight or out of balance.
    Outside,
}

pub fn category(weight_lb: f64, cg_in: f64) -> Category {
    let forward = |w: f64, at_1950: f64, at_max: f64, max: f64| {
        if w <= 1950.0 {
            at_1950
        } else {
            at_1950 + (at_max - at_1950) * (w - 1950.0) / (max - 1950.0)
        }
    };
    let utility = weight_lb <= 2100.0 && cg_in >= forward(weight_lb, 35.0, 36.5, 2100.0) && cg_in <= 40.5;
    let normal = weight_lb <= 2400.0 && cg_in >= forward(weight_lb, 35.0, 39.5, 2400.0) && cg_in <= 47.3;
    match (utility, normal) {
        (true, _) => Category::Utility,
        (false, true) => Category::Normal,
        (false, false) => Category::Outside,
    }
}

/// True static and pitot (total) pressure at the aircraft, Pa: the static from the air, the total by the isentropic
/// relation from the airspeed (subsonic).
pub fn pressures<E: Env>(env: &E, t: Time, m: &Motion) -> (f64, f64) {
    match env.atmosphere(t, m.pos) {
        Atmosphere::Vacuum => (0.0, 0.0),
        Atmosphere::Gas { density, speed_of_sound, velocity, .. } => {
            let p = density * speed_of_sound * speed_of_sound / air::GAMMA;
            let rel = m.vel - velocity;
            let mach = num::sqrt(rel.dot(rel)) / speed_of_sound;
            (p, p * num::pow(1.0 + 0.2 * mach * mach, 3.5))
        }
    }
}

/// What the instruments see, static and pitot, after any blockage (PHAK ch. 8): a blocked static port holds the
/// pressure it had; a blocked pitot with its drain open bleeds to the static (zero airspeed); with the drain blocked
/// too it holds its pressure. The alternate static source, pulled, takes the cabin's pressure whatever the port's
/// state (IFH p. 5-3); ice over the pitot's opening bleeds it toward the static as a blocked one does.
pub fn indicated_pressures(sys: &Systems, panel: &super::panel::Panel, static_true: f64, total_true: f64) -> (f64, f64) {
    let i = &sys.instruments;
    let static_seen = if panel.on(super::panel::id::ALTERNATE_STATIC) {
        super::instruments::cabin_static(static_true, total_true)
    } else if sys.has(System::Static) {
        i.static_trapped
    } else {
        static_true
    };
    let total_seen = if sys.has(System::PitotAndDrain) {
        i.pitot_trapped
    } else if sys.has(System::Pitot) {
        static_seen
    } else if i.pitot_ice > 0.0 {
        static_seen + (total_true - static_seen) * super::instruments::pitot_open(i.pitot_ice)
    } else {
        // An open pitot with a blocked static: the true total against the trapped static.
        total_true
    };
    (static_seen, total_seen)
}

/// The C172's readout.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Readout {
    /// Calibrated airspeed (from the true impact pressure), and indicated (through the airspeed calibration), m/s.
    pub calibrated_airspeed: f64,
    pub indicated_airspeed: f64,
    pub stall_warning: bool,
    /// Fraction of the wing's area with separated flow, 0..1.
    pub buffet: f64,
    /// Load factor along body -z, g.
    pub load_factor: f64,
    pub flaps: [f64; 2],
    pub rpm: f64,
    pub manifold_pressure: f64,
    /// Fuel flow, kg/s; fuel in each tank, kg.
    pub fuel_flow: f64,
    pub fuel: [f64; 2],
    pub egt: f64,
    pub oil_temperature: f64,
    /// Oil pressure, Pa. ESTIMATE: rises with speed to the regulated 60-90 psi green arc, higher when cold.
    pub oil_pressure: f64,
    pub running: bool,
    pub carb_ice: f64,
    pub mass: f64,
    /// Centre of mass, station (in) and lateral offset (m).
    pub cg_station: f64,
    pub cg_lateral: f64,
    pub category: Category,
    pub limits: u32,
    /// The static pressure the altimeter sees, Pa, and the VSI's reading, m/s.
    pub static_indicated: f64,
    pub vsi: f64,
    /// Attitude-indicator errors (pitch, roll) and heading-indicator error, rad; zero while the vacuum works.
    pub ai_error: [f64; 2],
    pub dg_error: f64,
    pub gyro_spin: f64,
    /// Every flight instrument's reading (`c172::instruments`): suction, attitude, heading, turn needle and its
    /// flag, ball, compass, and the magnetic field's variation and dip here.
    pub gauges: super::instruments::Readout,
    /// Share of the pitot's opening iced over.
    pub pitot_ice: f64,
    /// NAV 1 and NAV 2 as tuned and powered (`c172::avionics`), and the autopilot.
    pub nav: [super::avionics::Receiver; 2],
    pub autopilot: super::avionics::Autopilot,
    /// The DME's display and what the transponder sends (`radios`).
    pub dme: super::radios::Dme,
    pub adf: super::radios::Adf,
    pub transponder: super::radios::Transponder,
    pub audio: super::radios::Audio,
    /// Electrical: bus voltage (V), battery current (A, + charging), the low-voltage light.
    pub bus_voltage: f64,
    pub ammeter: f64,
    pub low_voltage: bool,
    /// The fuel gauges (electric), kg of usable fuel each; they fall to zero without power.
    pub fuel_gauges: [f64; 2],
    /// Failed systems (bits of `systems::System::bit`), strikes (bits of `systems::Strike::bit`).
    pub failed: u64,
    pub strikes: u32,
    /// The last strike event: time (s, negative before any) and the parts that began touching then.
    pub strike_time: f64,
    pub strike_parts: u32,
    /// The separate propeller moments (torque reaction, P-factor, gyroscopic), body axes, N m.
    pub torque_reaction: V<Body>,
    pub p_factor: V<Body>,
    pub gyroscopic: V<Body>,
    pub engine: EngineReadout,
    pub electric: ElectricReadout,
}

/// The engine's slow state as the instruments and a host see it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EngineReadout {
    /// Cylinder-head temperature, K; oil in the sump, US quarts; fuel on the intake's walls, kg; fuel in the primer, kg.
    pub cht: f64,
    pub oil_quantity: f64,
    pub film: f64,
    pub primer: f64,
    /// How unevenly the cylinders fire (0 smooth), detonation intensity (0 none), damage (0..1).
    pub roughness: f64,
    pub knock: f64,
    pub damage: f64,
    /// The charge's equivalence ratio, the carburettor's coldest surface (K), the air's water mixing ratio (kg/kg).
    pub phi: f64,
    pub carburettor_temperature: f64,
    pub moisture: f64,
    /// Water in the strainer's bowl and passing to the carburettor, kg; whether each tank's outlet feeds.
    pub strainer_water: f64,
    pub water_slug: f64,
    pub tank_open: [bool; 2],
}

/// The electrical system as a host sees it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ElectricReadout {
    /// Avionics bus voltage (V); alternator and starter currents (A); battery state of charge (0..1); whether the
    /// over-voltage relay has opened.
    pub avionics_bus: f64,
    pub alternator_current: f64,
    pub starter_current: f64,
    pub battery_charge: f64,
    pub over_voltage: bool,
}

/// Calibrated airspeed from impact pressure: the sea-level calibration of an airspeed indicator, subsonic.
pub fn calibrated(impact_pressure: f64) -> f64 {
    if impact_pressure <= 0.0 {
        return 0.0;
    }
    air::a0() * crate::num::sqrt(5.0 * (crate::num::pow(impact_pressure / air::P0 + 1.0, 2.0 / 7.0) - 1.0))
}

/// `pressures` are the true static and total pressures (from `pressures`).
#[allow(clippy::too_many_arguments)]
pub fn readout(
    veh: &super::C172,
    e: &Evaluation,
    s: &State,
    pressures: (f64, f64),
    magnetos: crate::controls::Magnetos,
    inlet_temperature: f64,
    gauges: &super::instruments::Readout,
    truth: [f64; 3],
) -> Readout {
    let kt = 1852.0 / 3600.0;
    let d = &s.discrete;
    let sys = &d.systems;
    let (static_seen, total_seen) = indicated_pressures(sys, &d.panel, pressures.0, pressures.1);
    let cas = calibrated(total_seen - static_seen);
    let flap_mean = 0.5 * (d.flaps[0] + d.flaps[1]);
    let ias = veh.data.airspeed.indicated(cas / kt, flap_mean) * kt;
    let speed = e.air.map_or(0.0, |f| f.speed());
    let warning =
        speed > STALL_WARNING_MIN_SPEED && e.strips.get(STALL_WARNING_STRIP).is_some_and(|st| st.lift_ratio >= STALL_WARNING_RATIO);
    let (wing_area, separated) = veh
        .strips
        .iter()
        .zip(&e.strips)
        .filter(|(strip, _)| matches!(strip.plane, super::aero::Plane::Wing { .. }))
        .fold((0.0, 0.0), |(a, sep), (strip, st)| (a + strip.area, sep + if st.beyond_stall > 0.0 { strip.area } else { 0.0 }));
    let buffet = if wing_area > 0.0 { separated / wing_area } else { 0.0 };
    let g = air::G0;
    let load_factor = -e.wrench.force.z / (e.mass.mass * g);
    let fuel = [s.body.stores[FUEL_LEFT], s.body.stores[FUEL_RIGHT]];
    let (_, station, lateral) = mass::balance(&d.loading, fuel);
    let weight_lb = e.mass.mass / mass::LB;
    let category = category(weight_lb, station);
    let rpm = s.body.stores[ENGINE] * engine::RPM;
    let psi = 6_894.757;
    let oil_pressure = d.engine.oil_pressure(s.body.stores[ENGINE]) * psi;
    let flap_limit = if d.flaps[0].max(d.flaps[1]) > 10.5 { 85.0 } else { 110.0 };
    let flaps_out = d.flaps[0].max(d.flaps[1]) > 0.5;
    let (n_max, n_min) = match category {
        Category::Utility => (4.4, -1.76),
        Category::Normal | Category::Outside => (3.8, -1.52),
    };
    let kias = ias / kt;
    let checks = [
        (Limit::NeverExceed, kias > 158.0),
        (Limit::Caution, kias > 127.0),
        (Limit::FlapSpeed, flaps_out && kias > flap_limit),
        (Limit::LoadFactor, load_factor > n_max || load_factor < n_min),
        (Limit::Weight, weight_lb > 2400.0),
        (Limit::CentreOfGravity, matches!(category, Category::Outside) && weight_lb <= 2400.0),
        (Limit::Overspeed, rpm > 2700.0),
    ];
    let limits = checks.iter().filter(|(_, on)| *on).fold(0, |acc, (l, _)| acc | l.bit());
    let p = &e.propulsion;
    let i = &sys.instruments;
    let el = &d.electrical;
    let bus = el.bus;
    let pl = &d.engine.plant;
    let condition = d.condition(s.body.stores[ENGINE], pressures.0.max(1.0));
    let carburettor_temperature = super::powerplant::carburettor(inlet_temperature, p.engine.phi, pressures.0, pl.moisture).surface;
    Readout {
        calibrated_airspeed: cas,
        indicated_airspeed: ias,
        stall_warning: warning,
        buffet,
        load_factor,
        flaps: d.flaps,
        rpm,
        manifold_pressure: p.engine.manifold_pressure,
        fuel_flow: p.engine.fuel_flow,
        fuel,
        egt: d.engine.egt,
        oil_temperature: d.engine.oil,
        oil_pressure,
        running: p.engine.running,
        carb_ice: d.engine.ice,
        mass: e.mass.mass,
        cg_station: station,
        cg_lateral: lateral,
        category,
        limits,
        static_indicated: static_seen,
        vsi: i.vsi,
        ai_error: [gauges.attitude[0] - truth[0], super::instruments::wrap(gauges.attitude[1] - truth[1])],
        dg_error: super::instruments::wrap(gauges.heading - truth[2]),
        gyro_spin: i.spin,
        gauges: *gauges,
        pitot_ice: i.pitot_ice,
        nav: [super::avionics::Receiver::OFF; 2],
        dme: Default::default(),
        adf: Default::default(),
        transponder: Default::default(),
        audio: Default::default(),
        autopilot: sys.autopilot,
        bus_voltage: bus,
        ammeter: el.battery_current,
        // The light needs the bus to light it, and its breaker.
        low_voltage: bus < super::electrical::LOW_VOLTAGE && bus > 4.0 && d.panel.on(super::panel::id::CB_INSTRUMENTS),
        fuel_gauges: d.fuel.gauges,
        failed: sys.failed,
        strikes: sys.strikes,
        strike_time: sys.strike_time,
        strike_parts: sys.strike_parts,
        torque_reaction: p.torque_reaction,
        p_factor: p.p_factor,
        gyroscopic: p.gyroscopic,
        engine: EngineReadout {
            cht: pl.cht,
            oil_quantity: pl.oil_quantity,
            film: pl.film,
            primer: pl.primer,
            roughness: if p.engine.running { condition.roughness(magnetos) } else { 0.0 },
            knock: pl.knock,
            damage: pl.damage,
            phi: p.engine.phi,
            carburettor_temperature,
            moisture: pl.moisture,
            strainer_water: d.fuel.strainer,
            water_slug: d.fuel.slug,
            tank_open: d.fuel.open,
        },
        electric: ElectricReadout {
            avionics_bus: el.avionics,
            alternator_current: el.alternator_current,
            starter_current: el.starter_current,
            battery_charge: el.soc(),
            over_voltage: el.over_tripped,
        },
    }
}
