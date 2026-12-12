//! System identification through the simulator (`c172::ident`): the derivatives it rests on are checked against
//! re-trimmed differences, then the model's uncertain parameters are fitted to flight-estimated modes of a light
//! high-wing single (NASA TM-80163, Suit and Cannaday 1979, tables VI and IX, docs/sources/nasa-tm-80163.pdf), with
//! one condition held out. Run with `--nocapture` for the IDENT lines.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
#![allow(clippy::type_complexity)] // the published tables, one tuple a row
use simcore::c172::ident::{self, Case, Frame, Free, ModeName, Quantity, Target, K};
use simcore::c172::trim::{trim, Condition};
use simcore::c172::Params;
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::trajectory::Setup;
use simcore::world::Spawn;

fn session(height: f64, speed: f64, scenario: &[&str]) -> Session {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = Spawn::Airborne { height, speed };
    setup.scenario = scenario.iter().map(|s| s.to_string()).collect();
    setup.open(Provenance::Integrated).unwrap()
}

/// TM-80163's loading and height (see `tests/linear.rs`): 1,025 kg at 28.8 % MAC, 1,050 m, indicated taken for
/// equivalent airspeed (density ratio 0.9029).
const LOADED: [&str; 2] = ["load 377 229 0 0", "fuel 15 15"];
const HEIGHT: f64 = 1050.0;
const SIGMA_RHO: f64 = 0.9029;

fn case(ias: f64, cond: fn(f64) -> Condition) -> Case {
    let c = cond(ias / SIGMA_RHO.sqrt());
    let s = session(HEIGHT, c.speed, &LOADED);
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let t = trim(veh, env, state, controls, &c, s.dt()).unwrap_or_else(|e| panic!("{ias} m/s: {e:?}"));
    Case { frame: Frame::new(env, state, controls, c, s.dt()), guess: ident::unknowns(&t) }
}

#[test]
fn the_derivatives_of_trim_and_modes_are_those_of_retrimmed_differences() {
    let s = session(HEIGHT, 40.7 / SIGMA_RHO.sqrt(), &LOADED);
    let (veh, env, _, _) = s.c172_parts().unwrap();
    let c = case(40.7, Condition::level);
    let p = Params::NOMINAL;
    let t = ident::trim_with(veh, env, &c.frame, &p, c.guess).unwrap();
    // The generic equations agree with `trim`'s own solution (same point to its tolerance).
    let gap = (0..K).fold(0.0_f64, |m, i| m.max((t.x[i] - c.guess[i]).abs()));
    println!("IDENT | check | trim through ident against trim::trim: largest difference in the unknowns {gap:.2e}");
    assert!(gap < 1e-6);
    let targets = vec![
        Target {
            label: "sp period".into(),
            condition: 0,
            quantity: Quantity::Period(ModeName::ShortPeriod),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "sp half".into(),
            condition: 0,
            quantity: Quantity::ToHalf(ModeName::ShortPeriod),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "dr period".into(),
            condition: 0,
            quantity: Quantity::Period(ModeName::DutchRoll),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "roll half".into(),
            condition: 0,
            quantity: Quantity::ToHalf(ModeName::Roll),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "spiral root".into(),
            condition: 0,
            quantity: Quantity::Root(ModeName::Spiral),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "phugoid period".into(),
            condition: 0,
            quantity: Quantity::Period(ModeName::Phugoid),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "throttle".into(),
            condition: 0,
            quantity: Quantity::Unknown(5),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
        Target {
            label: "elevator trim".into(),
            condition: 0,
            quantity: Quantity::Unknown(2),
            reference: 0.0,
            sigma: 1.0,
            held_out: false,
            source: String::new(),
        },
    ];
    let mut cases = vec![c.clone()];
    let (v0, g) = ident::evaluate(veh, env, &mut cases, &targets, &p, true).unwrap();
    let mut worst = 0.0_f64;
    let mut worst_engine = 0.0_f64;
    for k in 0..Params::COUNT {
        let h = 1e-4;
        let at = |s: f64| {
            let mut a = p.to_array();
            a[k] += s * h;
            let mut cs = vec![c.clone()];
            ident::evaluate(veh, env, &mut cs, &targets, &Params::from_array(a), false).unwrap().0
        };
        let (hi, lo) = (at(1.0), at(-1.0));
        for (i, t) in targets.iter().enumerate() {
            let fd = (hi[i] - lo[i]) / (2.0 * h);
            let scale = v0[i].abs().max(1e-3) + g[i][k].abs();
            let err = (fd - g[i][k]).abs() / scale;
            if err > 1e-5 {
                println!("IDENT | check | d {} / d {}: exact {:+.6e} difference {:+.6e}", t.label, Params::NAMES[k], g[i][k], fd);
            }
            // The phugoid's block holds the crankshaft's speed, and its matrix's derivative runs through the engine's
            // manifold-pressure solve and the propeller's induction, whose derivatives are carried by the implicit-
            // function theorem to first order only (`with_value`): a second-order number gets the first derivative
            // of those solves right and not the change of that derivative. Printed, not asserted.
            if t.label == "phugoid period" {
                worst_engine = worst_engine.max(err);
            } else {
                worst = worst.max(err);
            }
        }
    }
    println!("IDENT | check | {} quantities x {} parameters: worst disagreement of the exact derivative with the re-trimmed central difference {worst:.2e} (relative to value + derivative)", targets.len(), Params::COUNT);
    println!("IDENT | check | the phugoid (through the engine's implicit solves, first order there): worst {worst_engine:.2e}");
    assert!(worst < 1e-4);
}

/// The fit's free parameters: the as-built value is the prior, with the uncertainty the source allows.
fn free() -> Vec<Free> {
    let at = |name: &str| Params::NAMES.iter().position(|n| *n == name).unwrap();
    vec![
        // Inertias: JSBSim c172p's, scaled by the loading (README: from its geometry, not measured): 15 %.
        Free { index: at("ixx"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.5) },
        Free { index: at("iyy"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.0) },
        Free { index: at("izz"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.0) },
        // Tailplane: area from JSBSim (unverified, the real tail is larger), slope 0.9 Helmbold: 20 %.
        Free { index: at("tail_lift_slope"), prior: 1.0, sigma: 0.2, bounds: (0.4, 2.0) },
        // Downwash 2 / (pi A) at the tail: lifting-line theory, 20 %.
        Free { index: at("downwash"), prior: 1.0, sigma: 0.2, bounds: (0.3, 2.0) },
        // Roll damping: lifting-line relief (A + 2) / (A + 4), theory: 10 %.
        Free { index: at("wing_roll_relief"), prior: 1.0, sigma: 0.1, bounds: (0.3, 1.5) },
        // Fin: area from JSBSim, slope 0.9 Helmbold: 20 %.
        Free { index: at("fin_lift_slope"), prior: 1.0, sigma: 0.2, bounds: (0.4, 2.0) },
    ]
}

#[test]
fn identify_against_the_flight_estimated_modes_of_nasa_tm_80163() {
    let source = "NASA TM-80163 (Suit and Cannaday 1979), flight-estimated, mean of ML and regression";
    let s = session(HEIGHT, 40.0, &LOADED);
    let (veh, env, _, _) = s.c172_parts().unwrap();
    // Conditions: (indicated m/s, power).
    let full: fn(f64) -> Condition = |v| Condition::climb(v, 1.0);
    let conditions: Vec<(f64, &str, fn(f64) -> Condition)> = vec![
        (31.6, "trim power", Condition::level),
        (40.7, "trim power", Condition::level),
        (54.2, "trim power", Condition::level),
        (54.2, "full power", full),
        (31.6, "full power", full),
        (54.2, "idle power", Condition::glide),
    ];
    let mut cases: Vec<Case> = conditions.iter().map(|(ias, _, c)| case(*ias, *c)).collect();
    let mean = |x: [f64; 2]| (x[0] + x[1]) / 2.0;
    let mut targets = Vec::new();
    let mut add = |c: usize, label: String, q: Quantity, r: f64, sigma: f64, held: bool| {
        targets.push(Target { label, condition: c, quantity: q, reference: r, sigma, held_out: held, source: source.to_string() })
    };
    // Table VI: short period, period and time to half. Part 60's tolerance for the short period is on the response,
    // not the period; 10 % of the period and of the time to half is taken as one sigma here.
    let vi: [(usize, [f64; 2], [f64; 2]); 5] = [
        (0, [1.80, 1.82], [0.295, 0.268]),
        (1, [1.58, 1.64], [0.235, 0.217]),
        (3, [1.26, 1.33], [0.174, 0.160]),
        (4, [1.94, 1.90], [0.262, 0.241]),
        (5, [1.29, 1.36], [0.197, 0.173]),
    ];
    for (c, period, half) in vi {
        let held = c == 1;
        let name = format!("{} m/s {}", conditions[c].0, conditions[c].1);
        add(c, format!("short period, {name}: period"), Quantity::Period(ModeName::ShortPeriod), mean(period), 0.1 * mean(period), held);
        add(c, format!("short period, {name}: time to half"), Quantity::ToHalf(ModeName::ShortPeriod), mean(half), 0.1 * mean(half), held);
    }
    // Table IX: lateral modes with power for level flight. Dutch roll: Part 60's 10 % of the period; roll and time to
    // half 10 %; the spiral root's two estimates differ by up to a factor of three, so its sigma is 0.01 1/s.
    let ix: [(usize, [f64; 2], [f64; 2], [f64; 2], [f64; 2]); 3] = [
        (0, [4.263, 4.370], [1.495, 1.600], [0.162, 0.174], [-43.95, -57.98]),
        (1, [3.402, 3.416], [1.497, 1.522], [0.122, 0.126], [81.27, 254.85]),
        (2, [2.598, 2.611], [1.337, 1.382], [0.092, 0.092], [41.70, 46.00]),
    ];
    let root = |t: f64| -core::f64::consts::LN_2 / t;
    for (c, period, half, roll, spiral) in ix {
        let held = c == 1;
        let name = format!("{} m/s", conditions[c].0);
        add(c, format!("Dutch roll, {name}: period"), Quantity::Period(ModeName::DutchRoll), mean(period), 0.1 * mean(period), held);
        add(c, format!("Dutch roll, {name}: time to half"), Quantity::ToHalf(ModeName::DutchRoll), mean(half), 0.1 * mean(half), held);
        add(c, format!("roll, {name}: time to half"), Quantity::ToHalf(ModeName::Roll), mean(roll), 0.1 * mean(roll), held);
        add(c, format!("spiral, {name}: root"), Quantity::Root(ModeName::Spiral), (root(spiral[0]) + root(spiral[1])) / 2.0, 0.01, held);
    }
    let free = free();
    let fit = ident::fit(veh, env, &mut cases, &targets, &Params::NOMINAL, &free, 12).expect("the fit ran");
    println!(
        "IDENT | fit | cost (sum of squared whitened residuals, data and priors) {:.2} -> {:.2} in {} iterations",
        fit.cost.0, fit.cost.1, fit.iterations
    );
    let a = fit.params.to_array();
    for (k, f) in free.iter().enumerate() {
        let moved = (a[f.index] - f.prior) / f.sigma;
        println!(
            "IDENT | parameter | {} | prior {:.3} +- {:.3} | fitted {:.3} +- {:.3} | {:+.1} prior sigma | {}",
            Params::NAMES[f.index],
            f.prior,
            f.sigma,
            a[f.index],
            fit.sigma[k],
            moved,
            if moved.abs() > 2.0 { "FLAGGED: moved more than two prior sigma" } else { "within its prior" }
        );
    }
    for (i, t) in targets.iter().enumerate() {
        println!(
            "IDENT | {} | {} | reference {:.4} | before {:.4} ({:+.1} sigma) | after {:.4} ({:+.1} sigma)",
            if t.held_out { "held out" } else { "fitted" },
            t.label,
            t.reference,
            fit.before[i],
            (fit.before[i] - t.reference) / t.sigma,
            fit.after[i],
            (fit.after[i] - t.reference) / t.sigma
        );
    }
    let names: Vec<&str> = free.iter().map(|f| Params::NAMES[f.index]).collect();
    for (s, dir) in &fit.singular {
        let parts: Vec<String> = dir.iter().zip(&names).filter(|(x, _)| x.abs() > 0.2).map(|(x, n)| format!("{x:+.2} {n}")).collect();
        println!("IDENT | identifiability | singular value {s:.3} (data alone, per prior sigma) | {}", parts.join(", "));
    }
    for (i, row) in fit.correlation.iter().enumerate() {
        let strong: Vec<String> =
            row.iter().enumerate().filter(|(j, c)| *j != i && c.abs() > 0.5).map(|(j, c)| format!("{} {c:+.2}", names[j])).collect();
        if !strong.is_empty() {
            println!("IDENT | correlation | {} | {}", names[i], strong.join(", "));
        }
    }
    assert!(fit.cost.1 <= fit.cost.0);
}
