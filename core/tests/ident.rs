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
        Free { index: at("ixx"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.5), cases: Free::ALL },
        Free { index: at("iyy"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.0), cases: Free::ALL },
        Free { index: at("izz"), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.0), cases: Free::ALL },
        // Tailplane: area from JSBSim (unverified, the real tail is larger), slope 0.9 Helmbold: 20 %.
        Free { index: at("tail_lift_slope"), prior: 1.0, sigma: 0.2, bounds: (0.4, 2.0), cases: Free::ALL },
        // Downwash 2 / (pi A) at the tail: lifting-line theory, 20 %.
        Free { index: at("downwash"), prior: 1.0, sigma: 0.2, bounds: (0.3, 2.0), cases: Free::ALL },
        // Roll damping: lifting-line relief (A + 2) / (A + 4), theory: 10 %.
        Free { index: at("wing_roll_relief"), prior: 1.0, sigma: 0.1, bounds: (0.3, 1.5), cases: Free::ALL },
        // Fin: area from JSBSim, slope 0.9 Helmbold: 20 %.
        Free { index: at("fin_lift_slope"), prior: 1.0, sigma: 0.2, bounds: (0.4, 2.0), cases: Free::ALL },
        // Fuselage: DATCOM-order priors (airframe.rs), wide.
        Free { index: at("fuselage_side"), prior: 1.0, sigma: 0.5, bounds: (0.0, 3.0), cases: Free::ALL },
        Free { index: at("fuselage_side_x"), prior: 0.0, sigma: 1.0, bounds: (-2.0, 2.5), cases: Free::ALL },
        // Munk in pitch: slender-body volume 2.3 m^3; Multhopp's upwash ahead of the wing can double or triple it.
        Free { index: at("munk_pitch"), prior: 1.0, sigma: 1.0, bounds: (0.3, 6.0), cases: Free::ALL },
        Free { index: at("munk_yaw"), prior: 1.0, sigma: 0.5, bounds: (0.2, 3.0), cases: Free::ALL },
        // The high wing's interference dihedral (DATCOM's estimate, 2.4 deg in airframe.rs) is uncertain to about its size.
        Free { index: at("wing_dihedral"), prior: 0.0, sigma: 0.04, bounds: (-0.08, 0.08), cases: Free::ALL },
    ]
}

/// TM-80163's conditions and targets (40.7 m/s held out).
fn tm_80163_problem() -> (Vec<Case>, Vec<Target>) {
    let source = "NASA TM-80163 (Suit and Cannaday 1979), flight-estimated, mean of ML and regression";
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
    let cases: Vec<Case> = conditions.iter().map(|(ias, _, c)| case(*ias, *c)).collect();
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
    (cases, targets)
}

#[test]
fn identify_against_the_flight_estimated_modes_of_nasa_tm_80163() {
    let (mut cases, targets) = tm_80163_problem();
    let s = session(HEIGHT, 40.0, &LOADED);
    let (veh, env, _, _) = s.c172_parts().unwrap();
    let free = free();
    let fit = ident::fit(veh, env, &mut cases, &targets, &Params::NOMINAL, &free, 25).expect("the fit ran");
    println!(
        "IDENT | fit | cost (sum of squared whitened residuals, data and priors) {:.2} -> {:.2} in {} iterations",
        fit.cost.0, fit.cost.1, fit.iterations
    );
    for (k, f) in free.iter().enumerate() {
        let moved = (fit.values[k] - f.prior) / f.sigma;
        println!(
            "IDENT | parameter | {} | prior {:.3} +- {:.3} | fitted {:.3} +- {:.3} | {:+.1} prior sigma | {}",
            Params::NAMES[f.index],
            f.prior,
            f.sigma,
            fit.values[k],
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

/// The KU flight-research 172M (NASA CR-168912, 1982; N12800, a 1974 172M): stability derivatives estimated by
/// maximum likelihood from 2-3-1 inputs, tables 6.3 and 6.4 (pp. 97-98; the per-run values are transcribed in the lab
/// notebook). They are compared as the report would have estimated them from this model's motion: the model's
/// dimensional derivative (an entry of its state matrix) made non-dimensional with the report's own mass, inertias
/// and reference geometry (table 6.2: 2,098 lb, Ixx 1029, Iyy 1092, Izz 1891 slug ft^2, Ixz 0; 174 ft^2, 35.8 ft,
/// 4.9 ft). The comparison is then of what the flight measures (force or moment over mass or inertia) and does not
/// rest on either side's inertia. Runs are grouped by trim lift coefficient (0.30-0.38, 0.60-0.69, 0.86-1.11); a
/// reference is the group's mean, its sigma the larger of the runs' spread and 10 %. The report gives no speed or
/// height per run: the model is trimmed level at the group's lift coefficient at 1,050 m (at a given lift
/// coefficient the damping derivatives scale with q / V: a height error of 1,000 m is 5 % in them).
type Row = (usize, &'static str, Quantity, f64, f64);
fn cr_168912() -> (Vec<f64>, Vec<Row>) {
    use simcore::c172::linear::{P, Q, R, V_, W};
    const SLUG_FT2: f64 = 1.355_818;
    let (s, b, c) = (174.0 * 0.092_903, 35.8 * 0.3048, 4.9 * 0.3048);
    let m = 65.21 * 14.593_9;
    let (ixx, iyy, izz) = (1029.0 * SLUG_FT2, 1092.0 * SLUG_FT2, 1891.0 * SLUG_FT2);
    let rho = 1.225 * SIGMA_RHO;
    let weight = 2098.0 * 0.453_592_37 * 9.806_65;
    // Per group: Cm_alpha, Cm_q, CZ_alpha, Cl_p, Cl_beta, Cn_r, Cn_beta, CY_beta (means of the group's runs).
    let groups: [(f64, [f64; 8]); 3] = [
        (0.35, [-0.510, -18.50, -4.48, -0.612, -0.0772, -0.137, 0.0442, -0.456]),
        (0.63, [-0.682, -16.54, -4.33, -0.584, -0.0752, -0.140, 0.0395, -0.502]),
        (0.97, [-0.958, -16.63, -4.80, -0.660, -0.0815, -0.187, 0.0295, -0.582]),
    ];
    // The runs' spread (one standard deviation) by group, same order.
    let spread: [[f64; 8]; 3] = [
        [0.025, 1.8, 0.45, 0.07, 0.006, 0.015, 0.004, 0.024],
        [0.06, 1.3, 0.80, 0.055, 0.011, 0.030, 0.011, 0.055],
        [0.14, 1.2, 0.60, 0.065, 0.017, 0.030, 0.003, 0.080],
    ];
    let names = ["Cm_alpha", "Cm_q", "CZ_alpha", "Cl_p", "Cl_beta", "Cn_r", "Cn_beta", "CY_beta"];
    let mut speeds = Vec::new();
    let mut rows = Vec::new();
    for (g, (cl, refs)) in groups.iter().enumerate() {
        let q = weight / (s * cl);
        let v = (2.0 * q / rho).sqrt();
        speeds.push(v);
        let rate = |i: f64, l: f64| i / (q * s * l * l / (2.0 * v));
        let entries = [
            (Q, W, iyy * v / (q * s * c), true),
            (Q, Q, rate(iyy, c), false),
            (W, W, m * v / (q * s), true),
            (P, P, rate(ixx, b), false),
            (P, V_, ixx * v / (q * s * b), false),
            (R, R, rate(izz, b), false),
            (R, V_, izz * v / (q * s * b), false),
            (V_, V_, m * v / (q * s), false),
        ];
        for (k, (row, col, scale, per_alpha)) in entries.into_iter().enumerate() {
            let sigma = spread[g][k].max(0.1 * refs[k].abs());
            rows.push((g, names[k], Quantity::Entry { row, col, scale, per_alpha }, refs[k], sigma));
        }
    }
    (speeds, rows)
}

/// CR-168912's conditions and targets (CL 0.63 held out).
fn cr_168912_problem() -> (Vec<Case>, Vec<Target>) {
    use simcore::c172::mass::balance;
    use simcore::c172::{FUEL_LEFT, FUEL_RIGHT};
    let source = "NASA CR-168912 (KU-FRL 1982), 1974 172M N12800, MMLE, tables 6.3-6.4";
    // 2,098 lb at station 40.0 in (table 6.2): 1,474 lb empty at 39 in, 20 gal at 48 in, 448 lb in front at 37 in,
    // 56 lb aft at 73 in (the rear seat was out, the recorder behind the front seats).
    let loaded = ["load 448 56 0 0", "fuel 10 10"];
    let (speeds, rows) = cr_168912();
    let mut cases = Vec::new();
    for (i, v) in speeds.iter().enumerate() {
        let c = Condition::level(*v);
        let s = session(HEIGHT, *v, &loaded);
        let (veh, env, state, controls) = s.c172_parts().unwrap();
        let t = trim(veh, env, state, controls, &c, s.dt()).unwrap_or_else(|e| panic!("{v} m/s: {e:?}"));
        if i == 0 {
            let st = &t.state.body.stores;
            let (mass, cg, _) = balance(&t.state.discrete.loading, [st[FUEL_LEFT], st[FUEL_RIGHT]]);
            println!("IDENT | CR-168912 loading | {:.1} lb at station {cg:.2} in", mass / 0.453_592_37);
        }
        cases.push(Case { frame: Frame::new(env, state, controls, c, s.dt()), guess: ident::unknowns(&t) });
    }
    let cls = [0.35, 0.63, 0.97];
    let targets: Vec<Target> = rows
        .iter()
        .map(|(g, name, q, r, sigma)| Target {
            label: format!("{name}, CL {} ({:.1} m/s)", cls[*g], speeds[*g]),
            condition: *g,
            quantity: *q,
            reference: *r,
            sigma: *sigma,
            held_out: *g == 1,
            source: source.to_string(),
        })
        .collect();
    (cases, targets)
}

#[test]
fn identify_against_the_flight_estimated_derivatives_of_nasa_cr_168912() {
    let (mut cases, targets) = cr_168912_problem();
    let s = session(HEIGHT, 50.0, &LOADED);
    let (veh, env, _, _) = s.c172_parts().unwrap();
    // The airframe's parameters only: the inertias belong to the loading (CR-168912's own were not measured), and the
    // downwash is held at lifting-line theory (TM-80163 agrees: 1.02 +- 0.13), so the fuselage carries Cm_alpha.
    let free: Vec<Free> = free().into_iter().filter(|f| !["ixx", "iyy", "izz", "downwash"].contains(&Params::NAMES[f.index])).collect();
    let fit = ident::fit(veh, env, &mut cases, &targets, &Params::NOMINAL, &free, 25).expect("the fit ran");
    report("CR-168912", &free, &targets, &fit);
    assert!(fit.cost.1 <= fit.cost.0);
}

fn report(tag: &str, free: &[Free], targets: &[Target], fit: &ident::Fit) {
    println!(
        "IDENT | {tag} fit | cost (sum of squared whitened residuals, data and priors) {:.2} -> {:.2} in {} iterations",
        fit.cost.0, fit.cost.1, fit.iterations
    );
    for (k, f) in free.iter().enumerate() {
        let moved = (fit.values[k] - f.prior) / f.sigma;
        println!(
            "IDENT | {tag} parameter | {}{} | prior {:.3} +- {:.3} | fitted {:.3} +- {:.3} | {:+.1} prior sigma | {}",
            Params::NAMES[f.index],
            if f.cases == Free::ALL { String::new() } else { format!(" (cases {}-{})", f.cases.0, f.cases.1 - 1) },
            f.prior,
            f.sigma,
            fit.values[k],
            fit.sigma[k],
            moved,
            if moved.abs() > 2.0 { "FLAGGED: moved more than two prior sigma" } else { "within its prior" }
        );
    }
    for (i, t) in targets.iter().enumerate() {
        println!(
            "IDENT | {tag} {} | {} | reference {:.4} | before {:.4} ({:+.1} sigma) | after {:.4} ({:+.1} sigma)",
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
        println!("IDENT | {tag} identifiability | singular value {s:.3} (data alone, per prior sigma) | {}", parts.join(", "));
    }
}

/// Both flight sets at once: TM-80163's modes (1,025 kg at 28.8 % MAC) and CR-168912's derivatives (2,098 lb at
/// 24 % MAC). The two disagree on static stability if taken alone (CR-168912's Cm_alpha puts the stick-fixed
/// neutral point near 35 % MAC, ahead of the certified aft limit, 47.3 in = 36.6 % MAC; TM-80163's short periods
/// need a stiffer airplane). With the sourced tail the joint fit's values settle a flat spin, so they are not adopted
/// yet (lab notebook, gradsim-fd-frontier-2026-12-12 section 6).
#[test]
fn identify_against_both_flight_sets_jointly() {
    let (mut cases, mut targets) = tm_80163_problem();
    let (cr_cases, cr_targets) = cr_168912_problem();
    let offset = cases.len();
    cases.extend(cr_cases);
    targets.extend(cr_targets.into_iter().map(|t| Target { condition: t.condition + offset, ..t }));
    let s = session(HEIGHT, 50.0, &LOADED);
    let (veh, env, _, _) = s.c172_parts().unwrap();
    // Each airplane has its own inertias and centre of mass (Langley's 172 and Kansas's 172M, loaded differently,
    // weighed by their own crews): nuisance parameters, one set per data set, the centre of mass about its stated
    // station within 1 in (0.025 m). First those alone, the airframe held; then the airframe's parameters with them.
    //
    // Measured (12 December 2026, the fee4cb7 airframe): cost 141 -> 79 with the loadings alone (Langley's centre of
    // mass 0.048 +- 0.018 m ahead of its stated station, its roll inertia 1.45 +- 0.10 times the model's; Kansas's
    // 0.064 +- 0.016 m behind); 141 -> 73 with the airframe free too, no airframe parameter moving more than one of
    // its prior sigma. The two sets' disagreement on stiffness and roll damping is their loadings', not the
    // airframe's, and the airframe is kept as it was identified.
    let at = |name: &str| Params::NAMES.iter().position(|n| *n == name).unwrap();
    let n = cases.len();
    let mut loading: Vec<Free> = Vec::new();
    for range in [(0, offset), (offset, n)] {
        for name in ["ixx", "iyy", "izz"] {
            loading.push(Free { index: at(name), prior: 1.0, sigma: 0.15, bounds: (0.5, 2.5), cases: range });
        }
        loading.push(Free { index: at("cg_x"), prior: 0.0, sigma: 0.025, bounds: (-0.1, 0.1), cases: range });
    }
    let fit = ident::fit(veh, env, &mut cases, &targets, &Params::NOMINAL, &loading, 40).expect("the fit ran");
    report("joint, loadings alone", &loading, &targets, &fit);
    assert!(fit.cost.1 <= fit.cost.0);
    let mut free: Vec<Free> = free().into_iter().filter(|f| !["ixx", "iyy", "izz"].contains(&Params::NAMES[f.index])).collect();
    free.extend(loading);
    let fit = ident::fit(veh, env, &mut cases, &targets, &Params::NOMINAL, &free, 40).expect("the fit ran");
    report("joint", &free, &targets, &fit);
    assert!(fit.cost.1 <= fit.cost.0);
}
