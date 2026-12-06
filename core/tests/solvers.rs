//! The C172's two implicit solves, measured against the solvers they replaced: the manifold pressure (Newton in a
//! bracket, was 40 bisections) and the propeller's induction at each blade station (Broyden, was twelve half-relaxed
//! passes). The rule for both: the new solve leaves a residual no larger than the old one, everywhere in the sweep.
//! Run with `--nocapture` for the tables.
use simcore::air::{P0, T0};
use simcore::c172::engine::{MANIFOLD_EVALUATIONS, RPM};
use simcore::c172::propeller::{INDUCTION_PASSES, INDUCTION_TOLERANCE, STATIONS};
use simcore::c172::C172;

#[test]
fn manifold_newton_is_at_least_as_exact_as_the_bisection_everywhere() {
    let veh = C172::build().unwrap();
    let e = &veh.data.engine;
    let rpm = [0.0, 1.0, 50.0, 150.0, 400.0, 650.0, 1000.0, 1500.0, 2000.0, 2300.0, 2500.0, 2700.0, 3200.0];
    let throttle = [0.0, 0.01, 0.05, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.97, 1.0];
    let ice = [0.0, 0.3, 0.9, 1.0];
    // Ambient pressure and temperature at sea level, about 5,000 ft, about 14,000 ft; ram pressure on the inlet.
    let air = [(P0, T0), (84_300.0, 278.2), (59_500.0, 260.4), (P0, 310.0)];
    let ram = [0.0, 300.0, 1500.0];
    let (mut cases, mut total, mut most) = (0u32, 0u64, 0u32);
    let (mut worst_new, mut worst_old, mut widest): (f64, f64, f64) = (0.0, 0.0, 0.0);
    let (mut sum_new, mut sum_old) = (0.0, 0.0);
    println!("   rpm  throttle  ice   ambient  | MAP new (Pa)        new - old (Pa) | residual new   residual old (kg/s) | evals");
    for &n in &rpm {
        for &t in &throttle {
            for &i in &ice {
                for &(p, temp) in &air {
                    for &q in &ram {
                        let (w, area, p0) = (n / RPM, e.throttle_area(t, i), p + q);
                        let new = e.manifold_solve(w, area, p0, temp, p);
                        let old = e.manifold_bisection(w, area, p0, temp, p);
                        cases += 1;
                        total += new.evaluations as u64;
                        most = most.max(new.evaluations);
                        widest = widest.max((new.map - old.map).abs());
                        let shown = i == 0.0 && q == 0.0 && p == P0 && temp == T0 && [650.0, 2300.0, 2700.0].contains(&n);
                        if shown && [0.0, 0.2, 0.5, 0.8, 1.0].contains(&t) {
                            println!(
                                "{n:6.0}  {t:8.2}  {i:3.1}  {p:8.0}  | {:18.11}  {:+14.3e} | {:+12.3e}   {:+12.3e}        | {}",
                                new.map,
                                new.map - old.map,
                                new.residual,
                                old.residual,
                                new.evaluations
                            );
                        }
                        assert!(new.map.is_finite() && new.map >= 500.0 && new.map <= p0, "{n} {t} {i} {p}: MAP {}", new.map);
                        assert!(new.evaluations < MANIFOLD_EVALUATIONS, "{n} {t} {i} {p}: ran to the bound");
                        // At the tolerance: the balance is no further from zero than its slope times 2e-10 Pa, with the
                        // rounding of the two flows allowed for. The bisection's own bound is 9e-8 Pa.
                        let rounding = 16.0 * f64::EPSILON * new.air.abs().max(1e-6);
                        // (A blocked throttle or a stopped engine has no balance inside the range: the answer is its end.)
                        let end = new.map == 500.0 || new.map == p0;
                        assert!(
                            end || new.residual.abs() <= new.slope.abs() * 2.0e-10 + rounding,
                            "{n} rpm, throttle {t}, ice {i}, {p} Pa: residual {:e}, slope {:e}",
                            new.residual,
                            new.slope
                        );
                        if !end {
                            sum_new += new.residual.abs();
                            sum_old += old.residual.abs();
                            worst_new = worst_new.max(new.residual.abs());
                            worst_old = worst_old.max(old.residual.abs());
                        }
                        // The same root: the bisection ended within its last interval of it.
                        assert!((new.map - old.map).abs() <= 2.0e-7, "{n} {t} {i} {p}: {} against {}", new.map, old.map);
                    }
                }
            }
        }
    }
    println!(
        "{cases} cases: |residual| mean new {:.3e} kg/s, old {:.3e} kg/s; worst new {worst_new:.3e}, old {worst_old:.3e}; largest |MAP new - old| {widest:.3e} Pa; \
         evaluations mean {:.2}, most {most} (the bisection: 41)",
        sum_new / cases as f64,
        sum_old / cases as f64,
        total as f64 / cases as f64
    );
    assert!(worst_new <= worst_old && sum_new * 100.0 < sum_old);
}

#[test]
fn propeller_induction_converges_where_the_relaxed_passes_did_not() {
    let veh = C172::build().unwrap();
    let rpm = [0.0, 100.0, 300.0, 600.0, 1000.0, 1500.0, 2000.0, 2300.0, 2500.0, 2700.0, 3000.0];
    let axial = [-5.0, 0.0, 2.0, 5.0, 15.0, 30.0, 45.0, 60.0, 80.0];
    let air = [(1.225, 340.3), (0.9, 328.0)];
    let (mut cases, mut total, mut most, mut unconverged) = (0u32, 0u64, 0u32, 0u32);
    let (mut worst_new, mut worst_old, mut moved): (f64, f64, f64) = (0.0, 0.0, 0.0);
    println!("   rpm  axial m/s | station 0.75R: vi new (m/s)  new - old | miss new   miss old (m/s) | passes (old: 13)");
    for &n in &rpm {
        for &va in &axial {
            for &(rho, sound) in &air {
                let w = n / RPM;
                let mut inboard = [0.0, 0.0];
                for i in 0..STATIONS {
                    let st = veh.propeller.station(i);
                    let new = st.induction(w, va, rho, sound, inboard);
                    let old = st.induction_relaxed(w, va, rho, sound);
                    inboard = [new.vi, new.ap];
                    let size = |r: [f64; 2]| r[0] + (w * st.r).abs() * r[1];
                    let (miss_new, miss_old) = (size(new.residual), size(old.residual));
                    cases += 1;
                    total += new.evaluations as u64;
                    most = most.max(new.evaluations);
                    unconverged += (miss_new > INDUCTION_TOLERANCE) as u32;
                    worst_new = worst_new.max(miss_new);
                    worst_old = worst_old.max(miss_old);
                    moved = moved.max((new.vi - old.vi).abs());
                    if i == 5 && rho == 1.225 && [0.0, 30.0, 60.0].contains(&va) && [1000.0, 2300.0, 2700.0].contains(&n) {
                        println!(
                            "{n:6.0}  {va:9.1} | {:27.12}  {:+9.2e} | {miss_new:9.2e}  {miss_old:9.2e}      | {}",
                            new.vi,
                            new.vi - old.vi,
                            new.evaluations
                        );
                    }
                    assert!(new.vi.is_finite() && new.ap.is_finite());
                    assert!(new.evaluations <= INDUCTION_PASSES + 2);
                    assert!(miss_new <= miss_old.max(INDUCTION_TOLERANCE), "{n} rpm {va} m/s station {i}: {miss_new:e} > {miss_old:e}");
                }
            }
        }
    }
    println!(
        "{cases} station solves: worst miss new {worst_new:.3e} m/s, old {worst_old:.3e} m/s; largest |vi new - old| {moved:.3e} m/s; \
         passes mean {:.2}, most {most}; not at tolerance: {unconverged}",
        total as f64 / cases as f64
    );
    assert_eq!(unconverged, 0);
}
