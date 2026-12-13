//! Flow over terrain (`atmos::terrain_flow`) against the closed-form solutions of linear theory.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::atmos::terrain_flow::TerrainFlow;

fn row(item: &str, published: f64, modelled: f64, tol: f64, unit: &str, source: &str) -> bool {
    let pass = (modelled - published).abs() <= tol;
    println!(
        "| {item} | {published:.3} {unit} | {modelled:.3} {unit} | {tol:.3} {unit} | {} | {source} |",
        if pass { "PASS" } else { "**MISS**" }
    );
    pass
}

/// A long ridge across the wind (the wind blows north, the ridge runs east-west): the Witch of Agnesi
/// h = h0 a^2 / (x^2 + a^2), x the distance north of the crest.
fn ridge(h0: f64, a: f64) -> impl Fn(f64, f64) -> f64 {
    move |north: f64, _east: f64| h0 * a * a / (north * north + a * a)
}

#[test]
fn the_ground_condition_and_queneys_hydrostatic_wave() {
    let (h0, a, u, n) = (200.0, 2500.0, 5.0, 0.012);
    let tf = TerrainFlow::solve(ridge(h0, a), [u, 0.0], n);
    // At the ground the flow follows the terrain: w = U dh/dx; on the windward slope at x = -a that is U h0 / (2a).
    let w_slope = tf.at(-a, 0.0, tf.base)[2];
    let mut ok = row(
        "Ridge: vertical wind at the ground on the windward slope (x = -a)",
        u * h0 / (2.0 * a),
        w_slope,
        0.03,
        "m/s",
        "boundary condition w = U dh/dx",
    );
    // Queney (1948), the hydrostatic wave over the Witch of Agnesi: above the crest w(0, z) = -U h0 sin(N z / U) / a.
    // (The mean terrain height of the grid is the theory's z = 0; the ridge's mean is subtracted there.)
    for z in [300.0, 654.0, 1000.0] {
        let w = tf.at(0.0, 0.0, tf.base + z)[2];
        let queney = -u * h0 * (n * z / u).sin() / a;
        ok &= row(
            &format!("Ridge, N a / U = 6: vertical wind above the crest at {z} m"),
            queney,
            w,
            0.25 * queney.abs() + 0.02,
            "m/s",
            "Queney 1948 / Smith 1979 eq. 4.8 (hydrostatic Agnesi ridge)",
        );
    }
    assert!(ok);
}

#[test]
fn neutral_air_is_potential_flow_and_decays() {
    // N = 0: no waves; above the crest the disturbance decays with height, and the air descends in the lee.
    let tf = TerrainFlow::solve(ridge(150.0, 1500.0), [8.0, 0.0], 0.0);
    let up = tf.at(-1500.0, 0.0, tf.base + 50.0)[2];
    let lee = tf.at(1500.0, 0.0, tf.base + 50.0)[2];
    let high = tf.at(-1500.0, 0.0, tf.base + 1500.0)[2];
    // Speed-up over the crest: the potential flow over a 2-D Agnesi ridge at the crest is U (1 + h0 / a) at the ground.
    let crest = 8.0 + tf.at(0.0, 0.0, tf.base)[0];
    println!("neutral ridge: w windward {up:.3}, lee {lee:.3}, windward at 1500 m {high:.3} m/s; crest speed {crest:.2} m/s");
    assert!(up > 0.2 && lee < -0.2 && high.abs() < 0.5 * up);
    assert!(row(
        "Neutral ridge: wind speed at the crest",
        8.0 * (1.0 + 150.0 / 1500.0),
        crest,
        0.25,
        "m/s",
        "potential flow over an Agnesi ridge (linear)"
    ));
}
