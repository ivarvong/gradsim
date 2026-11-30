//! Fuel: eight tanks, the mass properties they imply, and the automatic sequencing that moves the centre of
//! gravity aft for supersonic flight and holds it there.
//!
//! Sources. Capacities: T.O. SR-71A-1 figure 1-32 (JP-7 at 6.57 lb/gal; total 80 280 lb, matching the
//! 80 000 lb "maximum fuel capacity" of NASA/TP-2002-210718 p. 7). Zero-fuel weight, c.g. and inertias:
//! NASA/TP-2002-210718 table 2, baseline configuration (60 728 lb at fuselage station 877.9 in, 20.1 % MAC;
//! Ix 220 660, Iy 954 850, Iz 1 172 039, Ixz 19 200 slug ft^2). The 25 % MAC point is at station 900.1 in and
//! the MAC is 452.4 in (37.7 ft), from those two numbers.
//!
//! Tank centroids, lengths and spanwise spread are NOT published. They are CALIBRATED (a least-squares grid
//! fit, kept outside the repository) so that, together with the zero-fuel data, they give the manual's full-fuel
//! c.g. off the tanker (about 19.5 % MAC, T.O. SR-71A-1 figure 1-33) and NASA's inertias at 140 000 lb
//! (TP-2002-210718 figure 7: Iy 1.83e6, Iz 2.07e6, Ix 0.245e6 slug ft^2; the fit gives 1.820e6, 2.081e6 and
//! 0.265e6). Their order front to back follows the tank drawing of figure 1-32.
//!
//! Sequencing. The manual describes automatic sequencing that moves the c.g. aft about 1 % MAC per 5 000 lb
//! burned after take-off or refuelling until it approaches 25 % for supersonic cruise, and forward transfer to
//! keep it forward of 22 % subsonic (section II, "C.G. crosscheck"; figure 1-33). This is modelled as a smooth
//! controller on the c.g.: the burn is split between a forward group (1A, 1, 2) and an aft group (3, 4, 5, 6A,
//! 6B) to steer the c.g. toward a target of 20 % subsonic and 24.5 % supersonic, each tank within a group
//! giving in proportion to what it holds. The manual's exact tank-by-tank schedule and the transfer pumps are
//! not modelled.
use crate::frames::{v, Body, V};
use crate::num;
use simkernel::body::{Inertia, MassProps};

pub const LB: f64 = 0.453_592_37;
pub const INCH: f64 = 0.0254;
const SLUG_FT2: f64 = 14.593_903 * 0.3048 * 0.3048;

pub const TANKS: usize = 8;
pub const NAMES: [&str; TANKS] = ["1A", "1", "2", "3", "4", "5", "6A", "6B"];
/// Capacity, lb (T.O. SR-71A-1 figure 1-32).
pub const CAPACITY_LB: [f64; TANKS] = [1650.0, 13770.0, 12970.0, 16160.0, 9550.0, 11550.0, 7610.0, 7020.0];
/// Centroid fuselage station, in. CALIBRATED (see module notes).
const STATION: [f64; TANKS] = [340.0, 560.0, 720.0, 920.0, 940.0, 1040.0, 1080.0, 1200.0];
/// Chordwise length (uniform distribution), in. CALIBRATED.
const LENGTH: [f64; TANKS] = [60.0, 300.0, 260.0, 300.0, 200.0, 220.0, 160.0, 160.0];
/// Spanwise radius of gyration, in. CALIBRATED; the wing-fuselage groups 3 and 6 are wide.
const SPREAD: [f64; TANKS] = [20.0, 25.0, 25.0, 75.0, 25.0, 25.0, 75.0, 75.0];
/// The forward group of the sequencing model (1A, 1, 2).
const FORWARD: [bool; TANKS] = [true, true, true, false, false, false, false, false];

pub const ZERO_FUEL_LB: f64 = 60_728.0;
pub const ZERO_FUEL_STATION: f64 = 877.9;
const ZERO_FUEL_INERTIA: (f64, f64, f64, f64) = (220_660.0, 954_850.0, 1_172_039.0, 19_200.0);
pub const MAC_LEADING_EDGE: f64 = 787.0;
pub const MAC: f64 = 452.4;
/// Station of the 25 % MAC aerodynamic reference.
pub const REFERENCE_STATION: f64 = MAC_LEADING_EDGE + 0.25 * MAC;
/// Fuel a tank needs before it feeds at its full share, kg: below this its share falls smoothly to zero.
const DRY: f64 = 30.0;

/// Fuel in each tank, kg.
pub type Tanks = [f64; TANKS];

pub fn full() -> Tanks {
    CAPACITY_LB.map(|lb| lb * LB)
}

pub fn total(t: &Tanks) -> f64 {
    t.iter().sum()
}

/// The c.g. station (in) and mass properties for the fuel on board. The body origin is the c.g.; vertical
/// c.g. motion is neglected (all masses on the zero-fuel c.g. waterline).
pub fn mass(t: &Tanks) -> (f64, MassProps) {
    let zf = ZERO_FUEL_LB * LB;
    let fuel: f64 = total(t);
    let m = zf + fuel;
    let moment: f64 = zf * ZERO_FUEL_STATION + t.iter().zip(STATION).map(|(q, x)| q.max(0.0) * x).sum::<f64>();
    let cg = moment / m;
    let (ix0, iy0, iz0, ixz) = ZERO_FUEL_INERTIA;
    let shift = (ZERO_FUEL_STATION - cg) * INCH;
    let (mut ix, mut iy, mut iz) = (ix0 * SLUG_FT2, iy0 * SLUG_FT2 + zf * shift * shift, iz0 * SLUG_FT2 + zf * shift * shift);
    for i in 0..TANKS {
        let q = t[i].max(0.0);
        let dx = (STATION[i] - cg) * INCH;
        let len = LENGTH[i] * INCH;
        let dy = SPREAD[i] * INCH;
        let along = dx * dx + len * len / 12.0;
        ix += q * dy * dy;
        iy += q * along;
        iz += q * (along + dy * dy);
    }
    (cg, MassProps { mass: m, inertia: Inertia::Symmetric { moments: v(ix, iy, iz), xz: ixz * SLUG_FT2 } })
}

/// Percent MAC of a station.
pub fn percent_mac(station: f64) -> f64 {
    (station - MAC_LEADING_EDGE) / MAC * 100.0
}

/// Body-frame position of a point at fuselage station `station` (in), butt line `bl` (in, right positive) and
/// height `up` (m above the c.g. waterline), with the c.g. at `cg` (in).
pub fn at_station(cg: f64, station: f64, bl: f64, up: f64) -> V<Body> {
    v((cg - station) * INCH, bl * INCH, -up)
}

/// The c.g. the sequencing steers toward, % MAC: 20 % subsonic, 24.5 % supersonic, blended between Mach 0.9 and
/// 1.5. The manual's bounds are 17-22 % subsonic and an aft limit of 25 % supersonic (section V).
pub fn target_cg(mach: f64) -> f64 {
    let x = ((mach - 0.9) / 0.6).clamp(0.0, 1.0);
    20.0 + 4.5 * x * x * (3.0 - 2.0 * x)
}

/// How a total fuel demand (kg/s) is drawn from the tanks: the rate of change of each tank, and the fraction of
/// the demand that could be supplied (falls below one only as the last fuel runs out).
pub fn draw(t: &Tanks, demand: f64, cg_percent: f64, target_percent: f64) -> (Tanks, f64) {
    let avail: Tanks = t.map(|q| {
        let q = q.max(0.0);
        q / (q + DRY)
    });
    let weight: Tanks = core::array::from_fn(|i| t[i].max(0.0) * avail[i]);
    let fwd: f64 = (0..TANKS).filter(|&i| FORWARD[i]).map(|i| weight[i]).sum();
    let aft: f64 = (0..TANKS).filter(|&i| !FORWARD[i]).map(|i| weight[i]).sum();
    // Share of the burn taken from the forward group: more when the c.g. is forward of the target
    // (burning forward fuel moves it aft).
    let want = 0.5 + 0.5 * num::tanh(target_percent - cg_percent);
    let (wf, wa) = (want * fwd, (1.0 - want) * aft);
    let norm = wf + wa;
    // Supply: how much of the demand the tanks can meet, smooth to zero as they empty.
    let supply = {
        let any: f64 = avail.iter().zip(t).map(|(a, q)| a * q.max(0.0)).sum();
        any / (any + DRY)
    };
    if norm <= 0.0 {
        return ([0.0; TANKS], 0.0);
    }
    let rate: Tanks = core::array::from_fn(|i| {
        let group = if FORWARD[i] { wf / fwd.max(1e-12) } else { wa / aft.max(1e-12) };
        -demand * supply * group * weight[i] / norm
    });
    (rate, supply)
}
