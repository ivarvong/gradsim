//! The fuel system: two wing tanks feeding by gravity through the selector valve (LEFT, BOTH, RIGHT, OFF) and the
//! strainer to the carburettor, with each tank's vent, the water that settles in a sump, and the outlets that
//! uncover when the fuel is low and pushed sideways in a slip. The fuel in each tank is an integrated store
//! (`c172::FUEL_LEFT`, `FUEL_RIGHT`), so the mass and the centre of gravity move as it burns (`mass.rs`); what the
//! tanks can feed and how a BOTH draw divides between them is this module's state, set once a tick.
//!
//! Sources: C172P POH p. 1-4 (NTSB docket 40478291, docs/sources): 21.5 gal a tank, 40 usable of 43; the note on the
//! selector (LEFT or RIGHT when parked on a slope, to minimise cross-feeding: the tanks are joined through BOTH, and
//! fuel runs from the higher to the lower). FAA TCDS 3A12: unusable 18 lb. The outlets' uncovering in slips with
//! low fuel is the handbook's caution (FROM MEMORY: avoid prolonged slips with less than a quarter tank); its
//! threshold is CHOSEN to that. Water in fuel: PHAK FAA-H-8083-25C ch. 7 (fuel contamination: water settles at the
//! sumps; drain them before flight). Values marked CHOSEN are not published.
use super::mass;
use crate::controls::FuelSelector;
use crate::num::Scalar;

/// Gain of the uncovering: a tank's outlet draws air when its usable fraction is below this times the sideways
/// specific force (in g) that pushes its fuel away from the outlet. CHOSEN: a quarter tank uncovers at 0.2 g of slip.
pub const UNPORT: f64 = 1.25;
/// Water that sits below the outlet without being drawn, kg; the strainer's bowl, kg. CHOSEN.
pub const SUMP_HOLD: f64 = 0.02;
pub const STRAINER_HOLD: f64 = 0.05;
/// One sample drained from a sump or the strainer, kg (a sampling cup). ESTIMATE.
pub const SAMPLE: f64 = 0.06;
/// A tank whose vent is blocked feeds until this much has been drawn (the vacuum stops it). CHOSEN.
pub const VENT_LIMIT: f64 = 3.0;
/// Fuel gauge needle time constant, s. CHOSEN.
pub const GAUGE_TAU: f64 = 4.0;

/// The fuel system's state beyond the tanks' fuel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FuelSystem {
    /// Water in each tank's sump, kg.
    pub water: [f64; 2],
    /// Water in the strainer's bowl, kg, and water passing on to the carburettor, kg (the engine has no fuel while it
    /// passes).
    pub strainer: f64,
    pub slug: f64,
    /// Fuel drawn from each tank since its vent was blocked, kg.
    pub drawn: [f64; 2],
    /// Sideways specific force over g at the last tick (+ right): what sloshes the fuel.
    pub lateral: f64,
    /// Share of a BOTH draw that comes from the left tank, and whether each tank's outlet is covered and vented.
    pub split: f64,
    pub open: [bool; 2],
    /// The fuel gauges' needles, kg of usable fuel.
    pub gauges: [f64; 2],
}

impl FuelSystem {
    pub const WORDS: usize = 12;
    pub fn new(fuel: [f64; 2], water: [f64; 2]) -> FuelSystem {
        let usable = fuel.map(|f| (f - mass::unusable()).max(0.0));
        FuelSystem { water, strainer: 0.0, slug: 0.0, drawn: [0.0; 2], lateral: 0.0, split: 0.5, open: [true; 2], gauges: usable }
    }
    pub fn words(&self) -> [u64; Self::WORDS] {
        [
            self.water[0].to_bits(),
            self.water[1].to_bits(),
            self.strainer.to_bits(),
            self.slug.to_bits(),
            self.drawn[0].to_bits(),
            self.drawn[1].to_bits(),
            self.lateral.to_bits(),
            self.split.to_bits(),
            // Stored closed, so a normal flight's words are zero.
            !self.open[0] as u64,
            !self.open[1] as u64,
            self.gauges[0].to_bits(),
            self.gauges[1].to_bits(),
        ]
    }
    pub fn from_words(w: &[u64; Self::WORDS]) -> Option<FuelSystem> {
        let f = |k: usize| f64::from_bits(w[k]);
        let flag = |k: usize| match w[k] {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        };
        Some(FuelSystem {
            water: [f(0), f(1)],
            strainer: f(2),
            slug: f(3),
            drawn: [f(4), f(5)],
            lateral: f(6),
            split: f(7),
            open: [!flag(8)?, !flag(9)?],
            gauges: [f(10), f(11)],
        })
    }
}

/// What the tanks give at a total demand (kg/s), and whether any selected tank can feed: through the selector, from
/// the tanks with fuel above the unusable whose outlets are covered and vented; on BOTH divided by `split`.
pub fn draw<T: Scalar>(selector: FuelSelector, fuel: [T; 2], demand: T, sys: &FuelSystem) -> ([T; 2], bool) {
    let has = |i: usize| fuel[i] > mass::unusable() && sys.open[i];
    let none = T::ZERO;
    match (selector, has(0), has(1)) {
        (FuelSelector::Off, _, _) => ([none; 2], false),
        (FuelSelector::Left, true, _) => ([demand, none], true),
        (FuelSelector::Right, _, true) => ([none, demand], true),
        (FuelSelector::Both, true, true) => {
            if sys.split == 0.5 {
                ([demand * 0.5, demand * 0.5], true)
            } else {
                ([demand * sys.split, demand * (1.0 - sys.split)], true)
            }
        }
        (FuelSelector::Both, true, false) => ([demand, none], true),
        (FuelSelector::Both, false, true) => ([none, demand], true),
        (FuelSelector::Left, false, _) | (FuelSelector::Right, _, false) | (FuelSelector::Both, false, false) => ([none; 2], false),
    }
}

/// Faults the fuel system reads from the failure set: each tank's vent blocked.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Faults {
    pub vent: [bool; 2],
}

/// The pilot's sampling this tick: left sump, right sump, strainer.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Sampling {
    pub sumps: [bool; 2],
    pub strainer: bool,
}

/// One tick: the outlets and vents, the BOTH split, water drawn toward the engine, the gauges. `fuel` is the tanks'
/// fuel at the end of the tick, `drawn` what each gave during it (kg), `lateral` the sideways specific force over g,
/// `gauge_power` the gauges' supply over the regulated voltage (0 when unpowered).
#[allow(clippy::too_many_arguments)] // the fuel system's inputs from four other systems, each named
pub fn advance(
    sys: &FuelSystem,
    fuel: [f64; 2],
    drawn: [f64; 2],
    lateral: f64,
    faults: &Faults,
    sampling: &Sampling,
    gauge_power: f64,
    dt: f64,
) -> FuelSystem {
    let unusable = mass::unusable();
    let usable_full = mass::full_tank() - unusable;
    let fraction = fuel.map(|f| ((f - unusable) / usable_full).clamp(0.0, 1.0));
    // A sideways force to the right pushes the fuel left: the left tank's fuel away from its inboard outlet.
    let covered = [fraction[0] >= UNPORT * lateral.max(0.0), fraction[1] >= UNPORT * (-lateral).max(0.0)];
    let vacuum = core::array::from_fn(|i| if faults.vent[i] { sys.drawn[i] + drawn[i] } else { 0.0 });
    let vented = [vacuum[0] < VENT_LIMIT, vacuum[1] < VENT_LIMIT];
    let open = [covered[0] && vented[0], covered[1] && vented[1]];
    // Water: a tank feeding draws its settled water first, into the strainer; past the bowl it goes on as a slug.
    let mut water = sys.water;
    let mut strainer = sys.strainer;
    for (w, d) in water.iter_mut().zip(drawn) {
        if d > 0.0 && *w > SUMP_HOLD {
            let take = d.min(*w - SUMP_HOLD);
            *w -= take;
            strainer += take;
        }
    }
    let flow = (drawn[0] + drawn[1]) / dt.max(1e-9);
    let over = (strainer - STRAINER_HOLD).max(0.0);
    strainer -= over;
    let slug = (sys.slug + over - flow * dt).max(0.0);
    // Sampling drains a cupful from where it is taken.
    for (w, sampled) in water.iter_mut().zip(sampling.sumps) {
        if sampled {
            *w = (*w - SAMPLE).max(0.0);
        }
    }
    if sampling.strainer {
        strainer = (strainer - SAMPLE).max(0.0);
    }
    let usable = fuel.map(|f| (f - unusable).max(0.0));
    let k = (dt / GAUGE_TAU).min(1.0);
    let gauges = core::array::from_fn(|i| sys.gauges[i] + (usable[i] * gauge_power - sys.gauges[i]) * k);
    FuelSystem { water, strainer, slug, drawn: vacuum, lateral, split: sys.split, open, gauges }
}
