//! The C172's response to turbulence against a light aircraft measured in it, NASA TP-2913 (Stewart 1989).
//!
//! TP-2913 flew a light twin (6300 lb, 195.7 ft^2, 39.86 ft span) in crew-judged "moderate" turbulence at 3000-4500 ft,
//! about 155 KIAS, and measured an unweighted RMS vertical acceleration of 0.216 g (0.1-12 Hz, its Fig. 15). No such
//! figure exists for a C172 (searched; see the notebook). So the twin's measurement is carried over to the C172 by the
//! ratio of the two aircraft's responses to the same air, which leaves out what "moderate" meant in absolute terms:
//!   the plunge response to a vertical gust, a_z / w = i omega / (1 + i omega tau), tau = 2 (W/S) / (rho V CL_alpha g)
//!   (the wing's lift lag on the aircraft's vertical motion; no pitching, no unsteady lift: the first-order gust-load
//!   model, Hoblit 1988 ch. 3), over the von Karman vertical spectrum at 3500 ft (MIL-F-8785C, L = 2500 ft), in 0.1-12 Hz:
//!   predicted C172 RMS = 0.216 g x sigma_plunge(C172) / sigma_plunge(twin).
//! The absolute plunge model with 8785C's moderate sigma_w is printed too (how "moderate" compares with the crew's).
//! CL_alpha from the finite-wing formula 2 pi A / (2 + sqrt(A^2 + 4)) (Helmbold; CHOSEN, about 5 % from either type's
//! measured value). The twin's weight is its maximum (the flights' weight is not given).
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::atmos::parse_scenario;
use simcore::atmos::turbulence::{scales, spectrum_w, Severity};
use simcore::num::Angle;

const G: f64 = 9.806_65;
const FT: f64 = 0.3048;
const KT: f64 = 0.514_444;

fn row(item: &str, published: f64, modelled: f64, tol: f64, unit: &str, source: &str) -> bool {
    let pass = (modelled - published).abs() <= tol;
    println!(
        "| {item} | {published:.3} {unit} | {modelled:.3} {unit} | {tol:.3} {unit} | {} | {source} |",
        if pass { "PASS" } else { "**MISS**" }
    );
    pass
}

fn cl_alpha(aspect: f64) -> f64 {
    2.0 * core::f64::consts::PI * aspect / (2.0 + (aspect * aspect + 4.0).sqrt())
}

/// RMS vertical acceleration (g) of the plunge model in von Karman vertical turbulence, 0.1-12 Hz.
fn plunge(rho: f64, tas: f64, wing_loading: f64, aspect: f64, sigma_w: f64, l: f64) -> f64 {
    let tau = 2.0 * wing_loading / (rho * tas * cl_alpha(aspect) * G);
    let (f0, f1, n) = (0.1f64, 12.0f64, 4000);
    let mut var = 0.0;
    for i in 0..n {
        let f = f0 * (f1 / f0).powf((i as f64 + 0.5) / n as f64);
        let df = f * (f1 / f0).ln() / n as f64;
        let omega = 2.0 * core::f64::consts::PI * f;
        let big_omega = omega / tas; // rad/m
        let h2 = omega * omega / (1.0 + omega * omega * tau * tau);
        // Phi_w per rad/m; d(Omega) = 2 pi df / V.
        var += h2 * spectrum_w(sigma_w, l, big_omega) * 2.0 * core::f64::consts::PI * df / tas;
    }
    var.sqrt() / G
}

#[test]
fn vertical_acceleration_in_moderate_turbulence() {
    let h = 3500.0 * FT;
    let rho: f64 = simcore::air::Standard::default().at(h).unwrap().density;
    let sc = scales(Severity::Moderate, h);
    let (sigma_w, l) = (sc.sigma[2], sc.length[0]);
    // The TP-2913 twin.
    let (s_twin, b_twin) = (195.7 * FT * FT, 39.86 * FT);
    let ws_twin = 6300.0 * 0.453_592 * G / s_twin;
    let tas_twin = 155.0 * KT * (1.225 / rho).sqrt();
    let twin = plunge(rho, tas_twin, ws_twin, b_twin * b_twin / s_twin, sigma_w, l);
    println!("MIL-F-8785C moderate at 3500 ft: sigma_w {sigma_w:.2} m/s, L {l:.0} m; twin W/S {ws_twin:.0} Pa, TAS {tas_twin:.1} m/s; plunge model {twin:.3} g against the measured 0.216 g");
    let src = "NASA TP-2913 (Stewart 1989) Fig. 15, scaled by the plunge gust-load model (Hoblit 1988) in MIL-F-8785C von Karman air";

    // 2. The C172 in the same air, 100 KIAS level at 3500 ft over level ground at 100 m.
    let text = "load 340 0 0 0\nwx station 100 1013.2 15.0 5.0 0 0\nwx level 2000 2.0 -5.0 0 0\nwx turbulence 11 moderate";
    let at = simcore::env::Geodetic::parse(41.067, -73.707).unwrap();
    let mut s = simcore::session::Session::c172(
        simcore::terrain::Terrain::Level { elevation: 100.0 },
        at,
        Angle::from_degrees(0.0),
        simcore::world::Spawn::airborne(h - 100.0, 100.0 * KT * (1.225 / rho).sqrt()).unwrap(),
        &parse_scenario(text).unwrap(),
        120,
        simcore::snapshot::Provenance::Integrated,
    )
    .unwrap();
    let mass = s.c172_parts().unwrap().2.body.mass.mass;
    // Hold wings level and the height gently (a pilot does not fight each gust): accelerations at 30 Hz.
    let mut az = Vec::new();
    let mut tas = Vec::new();
    for k in 0..(300 * 30) {
        let x = s.snapshot();
        let roll = (-x.roll.radians() * 1.0 - x.body_rate[0] * 0.2).clamp(-0.5, 0.5);
        let pitch = ((h - 100.0 - x.agl) * 0.002 - x.vertical_speed * 0.01 + 0.03 - x.pitch.radians() * 0.5).clamp(-0.4, 0.4);
        let u = simcore::controls::Controls::from_analog([pitch, roll, 0.0, 0.0, 0.8, 0.0]).unwrap();
        s.advance(&u, 4).unwrap();
        let x = s.snapshot();
        if k > 30 * 30 {
            az.push(x.specific_force[2]);
            tas.push(x.true_airspeed);
        }
    }
    // Band-pass 0.1-12 Hz as TP-2913: take out a 10 s moving mean (the 30 Hz samples reach 15 Hz).
    let w = 300;
    let mut sum2 = 0.0;
    let mut n = 0.0;
    for i in w / 2..az.len() - w / 2 {
        let mean = az[i - w / 2..i + w / 2].iter().sum::<f64>() / w as f64;
        sum2 += (az[i] - mean) * (az[i] - mean);
        n += 1.0;
    }
    let sim = (sum2 / n).sqrt() / G;
    let v = tas.iter().sum::<f64>() / tas.len() as f64;
    let s_c172 = 174.0 * FT * FT;
    let b_c172 = 36.0 * FT;
    let ws = mass * G / s_c172;
    let c172 = plunge(rho, v, ws, b_c172 * b_c172 / s_c172, sigma_w, l);
    let predicted = 0.216 * c172 / twin;
    println!("C172: mass {mass:.0} kg, W/S {ws:.0} Pa, mean TAS {v:.1} m/s; RMS a_z {sim:.3} g; plunge model {c172:.3} g; TP-2913 scaled {predicted:.3} g");
    println!("| Twin in 8785C moderate at 3500 ft, plunge model against TP-2913's crew-judged moderate | 0.216 g | {twin:.3} g | — | RECORDED | {src} |");
    let ok = row(
        "C172 in moderate turbulence at 3500 ft, 100 KIAS: RMS vertical acceleration (0.1-12 Hz)",
        predicted,
        sim,
        0.3 * predicted,
        "g",
        src,
    );
    assert!(ok);
}
