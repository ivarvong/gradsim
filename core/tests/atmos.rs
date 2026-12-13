//! The day's air (`atmos`): the column against the standard and the altimeter's published corrections, the
//! turbulence field's spectra against the von Kármán forms, the weather directives, and a C172 flown in it.
//! Rows printed as `| item | published | modelled | tolerance | outcome | source |` for the README's table.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::air::{self, Standard};
use simcore::atmos::turbulence::{self, Field, Severity};
use simcore::atmos::{airdata, column::station_pressure, parse_scenario, Column, Level};

const FT: f64 = 0.3048;
const C0: f64 = 273.15;

fn row(item: &str, published: f64, modelled: f64, tol: f64, relative: bool, unit: &str, source: &str) -> bool {
    let err = if relative { ((modelled - published) / published).abs() } else { (modelled - published).abs() };
    let pass = err <= tol;
    let t = if relative { format!("{:.0} %", tol * 100.0) } else { format!("{tol} {unit}") };
    println!("| {item} | {published:.4} {unit} | {modelled:.4} {unit} | {t} | {} | {source} |", if pass { "PASS" } else { "**MISS**" });
    pass
}

fn isa_levels(dt: f64, top: f64) -> Vec<Level> {
    let std = Standard::new();
    let mut out = Vec::new();
    let mut h = 0.0;
    while h <= top {
        let t = std.temperature_at(air::geopotential(h)) + dt;
        out.push(Level { height: h, temperature: t, dew_point: 100.0, wind: [0.0; 2] });
        h += 500.0;
    }
    out
}

#[test]
fn the_standard_column_is_the_1976_standard() {
    let c = Column::standard();
    let std = Standard::new();
    let mut worst = 0.0f64;
    for z in (0..=40).map(|k| k as f64 * 1000.0 - 500.0) {
        let a = c.air(z).unwrap();
        let b = std.at(z).unwrap();
        let d = ((a.pressure - b.pressure) / b.pressure).abs().max(((a.density - b.density) / b.density).abs());
        if d > 1e-12 {
            println!("z {z}: p {:.6e} {:.6e} T {} {}", a.pressure, b.pressure, a.temperature, b.temperature);
        }
        worst = worst.max(d);
    }
    println!("standard column against air::Standard, -0.5 to 39.5 km: worst relative difference {worst:.2e}");
    assert!(worst < 1e-9);
}

#[test]
fn qnh_anchors_the_column_and_the_altimeter_reads_field_elevation() {
    // HPN, 439 ft, QNH 30.30 inHg, a warm day with a ground inversion.
    let elev = 439.0 * FT;
    let qnh = 30.30 * air::PA_PER_INHG;
    let levels = vec![
        Level { height: elev, temperature: C0 + 5.0, dew_point: C0 + 3.0, wind: [0.0; 2] },
        Level { height: elev + 300.0, temperature: C0 + 9.0, dew_point: C0 - 5.0, wind: [0.0; 2] },
        Level { height: 3000.0, temperature: C0 - 6.0, dew_point: C0 - 20.0, wind: [0.0; 2] },
    ];
    let c = Column::new(&levels, elev, qnh, [0.0; 2], 0.03).unwrap();
    let d = airdata::at(&c, elev);
    assert!(row(
        "Altimeter at QNH 30.30 on the field (inversion day), error",
        0.0,
        d.altimeter_error / FT,
        0.5,
        false,
        "ft",
        "definition of QNH (ICAO Doc 8168)"
    ));
    assert!((c.sample(elev).pressure - station_pressure(qnh, elev)).abs() < 1e-6);
    // The inversion: warmer 300 m up than at the ground.
    assert!(c.sample(elev + 300.0).temperature > c.sample(elev).temperature);
}

/// ICAO PANS-OPS (Doc 8168, Vol. I, Part III, 1.4 / the cold-temperature correction): the height correction for an
/// aerodrome temperature t0 (C) at height H above the aerodrome (the "Hss = 0" form),
/// dH = H (15 - t0) / (273 + t0 - 0.5 L0 (H + Hss)), L0 = 0.0065 K/m; a column with the standard lapse below the
/// aerodrome's temperature is the case it is derived for.
#[test]
fn cold_air_makes_the_altimeter_read_high_by_the_icao_correction() {
    for t0 in [-30.0, -15.0, 0.0] {
        let levels: Vec<Level> = (0..12)
            .map(|k| k as f64 * 500.0)
            .map(|h| Level { height: h, temperature: C0 + t0 - 0.0065 * h, dew_point: 100.0, wind: [0.0; 2] })
            .collect();
        let c = Column::new(&levels, 0.0, air::P0, [0.0; 2], 0.03).unwrap();
        // ICAO's dH is what must be added to a true height H above the aerodrome for the altimeter (at QNH) to
        // read it: the indicated minus the true at a true height of 1,000 m.
        let h = 1000.0;
        let modelled = airdata::at(&c, h).altimeter_error;
        let icao = h * (15.0 - t0) / (273.0 + t0 - 0.5 * 0.0065 * h);
        assert!(row(
            &format!("Cold-temperature altimeter error 1,000 m above the field at {t0} C"),
            icao,
            modelled,
            0.05,
            true,
            "m",
            "ICAO Doc 8168 Vol. I cold-temperature correction"
        ));
    }
}

#[test]
fn density_altitude_and_true_airspeed() {
    // ISA + 20 at sea level, QNH standard: density altitude by the standard relation.
    let c = Column::new(&isa_levels(20.0, 6000.0), 0.0, air::P0, [0.0; 2], 0.03).unwrap();
    let d = airdata::at(&c, 0.0);
    // The rule of thumb (PHAK FAA-H-8083-25C ch. 4: about 120 ft per C above standard): 2,400 ft.
    assert!(row(
        "Density altitude at sea level, ISA + 20 C",
        2400.0,
        d.density_altitude / FT,
        0.06,
        true,
        "ft",
        "PHAK ch. 4 (120 ft per C)"
    ));
    // TAS from CAS: 100 kt CAS at 8,000 ft standard is about 113 kt TAS (2 % per 1,000 ft, PHAK ch. 8).
    let std = c.sample(8000.0 * FT);
    let s = Column::standard().sample(8000.0 * FT);
    let tas = airdata::true_airspeed(100.0, s.pressure, s.temperature);
    assert!(row("TAS for 100 kt CAS at 8,000 ft standard", 113.0, tas, 0.02, true, "kt", "PHAK ch. 8 (2 % per 1,000 ft)"));
    assert!((airdata::calibrated(tas, s.pressure, s.temperature) - 100.0).abs() < 1e-9);
    // Stall: the same CAS, a higher TAS in the hot air.
    assert!(airdata::stall_true_airspeed(&c, 8000.0 * FT, 25.0) > airdata::true_airspeed(25.0, s.pressure, s.temperature));
    assert!(std.temperature > s.temperature);
}

// ---- Turbulence --------------------------------------------------------------------------------------------------

fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * std::f64::consts::PI / len as f64;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (s, c) = (ang * k as f64).sin_cos();
                let (a, b) = (start + k, start + k + len / 2);
                let (tr, ti) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
}

/// One-sided spectra per rad/m of u and w along the wind at `agl`, averaged over seeds and Hann-windowed segments.
fn measured_spectra(severity: Severity, agl: f64, dx: f64, seg: usize, seeds: u64, per_seed: usize) -> (Vec<f64>, [Vec<f64>; 3], [f64; 3]) {
    let window: Vec<f64> = (0..seg).map(|k| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * k as f64 / seg as f64).cos()).collect();
    let wpow: f64 = window.iter().map(|x| x * x).sum();
    let mut psd = [vec![0.0; seg / 2], vec![0.0; seg / 2], vec![0.0; seg / 2]];
    let mut var = [0.0; 3];
    let mut count = 0usize;
    for seed in 0..seeds {
        let f = Field::new(seed, severity, [0.0, 0.0]);
        for s in 0..per_seed {
            let samples: Vec<[f64; 3]> = (0..seg)
                .map(|k| {
                    // Along the wind (north), lines a long way apart.
                    let x = (s * seg + k) as f64 * dx;
                    f.at(0.0, x, 5_000.0 * s as f64, agl, [1.0, 0.0])
                })
                .collect();
            for c in 0..3 {
                let mut re: Vec<f64> = samples.iter().zip(&window).map(|(g, w)| g[c] * w).collect();
                let mut im = vec![0.0; seg];
                var[c] += samples.iter().map(|g| g[c] * g[c]).sum::<f64>() / seg as f64;
                fft(&mut re, &mut im);
                for k in 0..seg / 2 {
                    // Two-sided density per cycle/m is |X|^2 dx / sum(w^2); one-sided per rad/m is that / pi.
                    psd[c][k] += (re[k] * re[k] + im[k] * im[k]) * dx / wpow / std::f64::consts::PI;
                }
            }
            count += 1;
        }
    }
    for c in 0..3 {
        var[c] /= count as f64;
        for p in psd[c].iter_mut() {
            *p /= count as f64;
        }
    }
    let omegas = (0..seg / 2).map(|k| 2.0 * std::f64::consts::PI * k as f64 / (seg as f64 * dx)).collect();
    (omegas, psd, var)
}

/// Mean over a band of +-25 % in frequency.
fn band(omegas: &[f64], values: &[f64], omega: f64) -> f64 {
    let pick: Vec<f64> = omegas.iter().zip(values).filter(|(o, _)| **o >= omega * 0.8 && **o <= omega * 1.25).map(|(_, v)| *v).collect();
    pick.iter().sum::<f64>() / pick.len() as f64
}

#[test]
fn the_turbulence_field_has_the_von_karman_spectra() {
    // Moderate, 5,000 ft above the ground: the high-altitude model, isotropic, L_u = 2,500 ft.
    let agl = 5000.0 * FT;
    let sc = turbulence::scales(Severity::Moderate, agl);
    let dx: f64 = std::env::var("ATMOS_DX").ok().and_then(|s| s.parse().ok()).unwrap_or(4.0);
    let (omegas, psd, var) = measured_spectra(Severity::Moderate, agl, dx, (32768.0 / dx) as usize, 12, 4);
    let mut ok = true;
    for (i, name) in ["u", "v", "w"].iter().enumerate() {
        ok &= row(
            &format!("Von Kármán field RMS {name}, moderate, 5,000 ft"),
            sc.sigma[i],
            var[i].sqrt(),
            0.12,
            true,
            "m/s",
            "MIL-HDBK-1797 high-altitude intensity (as modelled); 48 lines of 33 km",
        );
    }
    let l = sc.length[0];
    for lambda in [3000.0, 600.0, 100.0, 20.0] {
        let omega = 2.0 * std::f64::consts::PI / lambda;
        let tu: Vec<f64> = omegas.iter().map(|o| turbulence::spectrum_u(sc.sigma[0], l, *o)).collect();
        let tw: Vec<f64> = omegas.iter().map(|o| turbulence::spectrum_w(sc.sigma[2], l, *o)).collect();
        ok &= row(
            &format!("Von Kármán Phi_u at wavelength {lambda} m"),
            band(&omegas, &tu, omega),
            band(&omegas, &psd[0], omega),
            0.3,
            true,
            "m^3/s^2",
            "MIL-HDBK-1797 von Kármán longitudinal form",
        );
        ok &= row(
            &format!("Von Kármán Phi_w at wavelength {lambda} m"),
            band(&omegas, &tw, omega),
            band(&omegas, &psd[2], omega),
            0.3,
            true,
            "m^3/s^2",
            "MIL-HDBK-1797 von Kármán transverse form",
        );
    }
    assert!(ok);
}

#[test]
fn the_turbulence_field_near_the_ground_has_the_low_altitude_scales() {
    // 300 ft, from a 25 kt wind at 20 ft: sigma_w = 0.1 W20, sigma_u = sigma_w / (0.177 + 0.000823 h)^0.4.
    let w20 = 25.0 * 1852.0 / 3600.0;
    let sev = Severity::Auto { w20, convective: None };
    let agl = 300.0 * FT;
    let sc = turbulence::scales(sev, agl);
    let (omegas, psd, var) = measured_spectra(sev, agl, 1.0, 8192, 24, 4);
    let mut ok = true;
    for (i, name) in ["u", "v", "w"].iter().enumerate() {
        ok &= row(
            &format!("Low-altitude field RMS {name}, W20 25 kt, 300 ft"),
            sc.sigma[i],
            var[i].sqrt(),
            0.12,
            true,
            "m/s",
            "MIL-HDBK-1797 low-altitude intensities",
        );
    }
    for lambda in [300.0, 60.0, 10.0] {
        let omega = 2.0 * std::f64::consts::PI / lambda;
        let tw: Vec<f64> = omegas.iter().map(|o| turbulence::spectrum_w(sc.sigma[2], sc.length[2], *o)).collect();
        let tu: Vec<f64> = omegas.iter().map(|o| turbulence::spectrum_u(sc.sigma[0], sc.length[0], *o)).collect();
        ok &= row(
            &format!("Low-altitude Phi_u at wavelength {lambda} m"),
            band(&omegas, &tu, omega),
            band(&omegas, &psd[0], omega),
            0.3,
            true,
            "m^3/s^2",
            "MIL-HDBK-1797 von Kármán, L_u = h / (0.177 + 0.000823 h)^1.2",
        );
        ok &= row(
            &format!("Low-altitude Phi_w at wavelength {lambda} m"),
            band(&omegas, &tw, omega),
            band(&omegas, &psd[2], omega),
            0.3,
            true,
            "m^3/s^2",
            "MIL-HDBK-1797 von Kármán, L_w = h / 2",
        );
    }
    assert!(ok);
}

#[test]
fn the_field_is_a_function_of_place_and_time() {
    let f = Field::new(9, Severity::Moderate, [5.0, -3.0]);
    let a = f.at(12.5, 100.0, 200.0, 500.0, [1.0, 1.0]);
    let b = f.at(12.5, 100.0, 200.0, 500.0, [1.0, 1.0]);
    assert_eq!(a.map(f64::to_bits), b.map(f64::to_bits));
    // Frozen: the same pattern carried by the advection velocity.
    let c = f.at(22.5, 150.0, 170.0, 500.0, [1.0, 1.0]);
    for i in 0..3 {
        assert!((a[i] - c[i]).abs() < 1e-9);
    }
}

// ---- Directives and a flight -------------------------------------------------------------------------------------

const DAY: &str = "load 340 0 0 0\nwx station 134 1021.0 4.0 -2.0 280 14\nwx level 600 6.0 -8.0 290 22\nwx level 1500 -1.0 -12.0 300 30\nwx level 3000 -12.0 -25.0 300 40\nwx turbulence 5 auto";

#[test]
fn weather_directives_parse_and_are_recorded() {
    let s = parse_scenario(DAY).unwrap();
    assert_eq!(s.text.len(), 6);
    assert!(s.text.iter().any(|l| l.starts_with("wx station")));
    assert!(parse_scenario("wx level 600 6 -8 290 22").is_err(), "no station");
    assert!(parse_scenario("wx station 134 1021 4 -2 280 14\nwind surface 270 10").is_err(), "wx and wind");
    assert!(parse_scenario("wx station 134 1021 4 6 280 14").is_err(), "dew point above temperature");
    assert!(parse_scenario("wx station 134 1021 4 -2 280 14\nwx level 900 1 -9 0 0\nwx level 800 1 -9 0 0").is_err());
    // No wx: the scenario's text is the C172 grammar's own.
    let plain = parse_scenario("wind surface 250 10\nwind 3000 270 15").unwrap();
    assert_eq!(plain, simcore::c172::scenario::Scenario::parse("wind surface 250 10\nwind 3000 270 15").unwrap());
}

pub fn hold(
    session: &mut simcore::session::Session,
    seconds: f64,
    heading: f64,
    height: f64,
    throttle: f64,
) -> Vec<simcore::snapshot::Snapshot> {
    let mut out = Vec::new();
    for _ in 0..(seconds * 30.0) as usize {
        let s = session.snapshot();
        let turn = ((heading - s.heading.radians() + 3.0 * core::f64::consts::PI) % (2.0 * core::f64::consts::PI)) - core::f64::consts::PI;
        let bank = (turn * 1.5).clamp(-0.3, 0.3);
        let roll = ((bank - s.roll.radians()) * 2.0 - s.body_rate[0] * 0.3).clamp(-0.6, 0.6);
        let pitch_target = (0.03 + (height - s.agl) * 0.003 - s.vertical_speed * 0.02).clamp(-0.1, 0.2);
        let pitch = ((pitch_target - s.pitch.radians()) * 3.0 - s.body_rate[1] * 0.5 + 0.05).clamp(-0.8, 0.8);
        let yaw = (s.beta.radians() * 3.0).clamp(-0.5, 0.5);
        let u = simcore::controls::Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap();
        session.advance(&u, 4).unwrap();
        out.push(session.snapshot());
    }
    out
}

pub fn wx_session(text: &str, agl: f64, speed: f64) -> simcore::session::Session {
    use simcore::num::Angle;
    let at = simcore::env::Geodetic::parse(41.067, -73.707).unwrap();
    let how = simcore::world::Spawn::airborne(agl, speed).unwrap();
    simcore::session::Session::c172(
        simcore::terrain::Terrain::Level { elevation: 100.0 },
        at,
        Angle::from_degrees(0.0),
        how,
        &parse_scenario(text).unwrap(),
        120,
        simcore::snapshot::Provenance::Integrated,
    )
    .unwrap()
}

/// What the weather costs per step (run with `--ignored --nocapture`; release build; not a gate: the machine's load
/// moves it).
#[test]
#[ignore]
fn cost_per_step() {
    let full = format!("{DAY}\nwx gust 12\nwx thermals 3 3.0 1800\nwx microburst 3000 0 15 1000\nwx terrain");
    for (name, text) in [("calm (no wx)", "load 340 0 0 0"), ("column + turbulence", DAY), ("everything", full.as_str())].repeat(3) {
        let mut s = wx_session(text, 600.0, 50.0);
        let start = std::time::Instant::now();
        let n = hold(&mut s, 60.0, 0.0, 600.0, 0.75).len() * 4;
        println!("{name}: {:.1} us per 120 Hz step", start.elapsed().as_secs_f64() * 1e6 / n as f64);
    }
}

#[test]
fn a_c172_flies_in_the_day_and_replays_bit_for_bit() {
    let mut a = wx_session(DAY, 600.0, 50.0);
    let run = hold(&mut a, 60.0, 0.0, 600.0, 0.75);
    let mut b = wx_session(DAY, 600.0, 50.0);
    hold(&mut b, 60.0, 0.0, 600.0, 0.75);
    assert_eq!(a.fingerprint(), b.fingerprint());
    let last = run.last().unwrap();
    let rms = |f: &dyn Fn(&simcore::snapshot::Snapshot) -> f64| (run.iter().map(|s| f(s) * f(s)).sum::<f64>() / run.len() as f64).sqrt();
    println!(
        "C172 at 600 m AGL in the day: OAT {:.1} C, density altitude {:.0} ft, pressure altitude {:.0} ft; RMS p {:.2} q {:.2} r {:.2} deg/s",
        last.outside_air_temperature - C0,
        last.density_altitude / FT,
        last.pressure_altitude / FT,
        rms(&|s| s.body_rate[0].to_degrees()),
        rms(&|s| s.body_rate[1].to_degrees()),
        rms(&|s| s.body_rate[2].to_degrees()),
    );
    // The column is 6 C at 600 m MSL and -1 C at 1,500 m: about 4.6 C at 700 m MSL (virtual temperature a little more).
    assert!((last.outside_air_temperature - C0 - 4.6).abs() < 2.0);
    // Turbulence moves it: the body rates are not those of still air.
    assert!(rms(&|s| s.body_rate[0].to_degrees()) > 0.3);
}

/// The wx lines the page writes for every preset at every field (test/fixtures/wx/scenarios.txt, kept current by
/// test/wx-core-contract.test.mjs) parse, build where they were made for, and fly 5 s without a non-finite number.
#[test]
fn the_pages_weather_parses_and_builds() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/wx/scenarios.txt");
    let Ok(text) = std::fs::read_to_string(path) else {
        eprintln!("no {path}: the core is built without the page (another directory); nothing to check");
        return;
    };
    let mut n = 0;
    for block in text.split("\n\n").filter(|b| !b.trim().is_empty()) {
        let (head, body) = block.split_once('\n').unwrap();
        let f: Vec<&str> = head.split_whitespace().collect();
        let (lat, lon): (f64, f64) = (f[f.len() - 2].parse().unwrap(), f[f.len() - 1].parse().unwrap());
        let at = simcore::env::Geodetic::parse(lat, lon).unwrap();
        let spec = simcore::atmos::WeatherSpec::parse(body).unwrap_or_else(|e| panic!("{head}: {e:?}")).expect("wx lines");
        spec.build(at).unwrap_or_else(|e| panic!("{head}: {e:?}"));
        let mut s = wx_session(&format!("load 340 0 0 0\n{body}"), 600.0, 50.0);
        let run = hold(&mut s, 5.0, 0.0, 600.0, 0.75);
        let last = run.last().unwrap();
        assert!(last.indicated_airspeed.is_finite() && last.agl.is_finite() && last.outside_air_temperature.is_finite(), "{head}");
        n += 1;
    }
    println!("{n} page scenarios parse, build and fly");
    assert!(n >= 6);
}

/// An archived hour end to end (test/fixtures/wx/archived.txt: /wx over the recorded IEM reports for KHPN at
/// 2024-07-24 00Z, kept by test/wx-core-contract.test.mjs): the air the core flies at the field against the METAR.
#[test]
fn the_air_at_the_field_is_the_metars() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/wx/archived.txt");
    let Ok(text) = std::fs::read_to_string(path) else {
        eprintln!("no {path}: the core is built without the page; nothing to check");
        return;
    };
    let mut lines = text.lines();
    let head: Vec<&str> = lines.next().unwrap().split_whitespace().collect();
    let (lat, lon): (f64, f64) = (head[3].parse().unwrap(), head[4].parse().unwrap());
    let metar: Vec<f64> = lines.next().unwrap().split_whitespace().skip(2).map(|x| x.parse().unwrap()).collect();
    let body: String = lines.collect::<Vec<_>>().join("\n");
    let at = simcore::env::Geodetic::parse(lat, lon).unwrap();
    let spec = simcore::atmos::WeatherSpec::parse(&body).unwrap().unwrap();
    let world = spec.build(at).unwrap();
    let c = &world.column;
    let field = c.elevation;
    let src = "METAR KHPN 232356Z (IEM ASOS archive) through /wx, the wxs record and the wx lines";
    let air = c.sample(field + 2.0);
    let mut ok = row("Archived hour KHPN 2024-07-24 00Z: temperature at 2 m", metar[0], air.temperature - 273.15, 0.06, false, "C", src);
    ok &= row("Archived hour: dew point at 2 m", metar[1], air.dew_point - 273.15, 0.06, false, "C", src);
    ok &= row("Archived hour: altimeter setting (QNH)", metar[2], c.qnh / 100.0, 0.06, false, "hPa", src);
    let w = c.wind(field + 10.0, 10.0);
    let speed = (w[0] * w[0] + w[1] * w[1]).sqrt() / 0.514_444;
    let from = (w[1].atan2(w[0]).to_degrees() + 180.0).rem_euclid(360.0);
    ok &= row("Archived hour: wind at 10 m, speed", metar[4], speed, 0.05, false, "kt", src);
    ok &= row("Archived hour: wind at 10 m, from", metar[3], from, 0.5, false, "deg", src);
    // The aircraft over the field at 10 m: its outside air temperature and altimeter (set to the report's QNH).
    let s = simcore::session::Session::c172(
        simcore::terrain::Terrain::Level { elevation: field },
        at,
        simcore::num::Angle::from_degrees(0.0),
        simcore::world::Spawn::airborne(10.0, 30.0).unwrap(),
        &parse_scenario(&format!("load 340 0 0 0\n{body}")).unwrap(),
        120,
        simcore::snapshot::Provenance::Integrated,
    )
    .unwrap();
    let x = s.snapshot();
    let oat = x.outside_air_temperature - 273.15;
    // The environment hands the aircraft the dry-bulb temperature (Atmosphere::Gas's `temperature`), not the virtual
    // one its speed of sound carries: 2.7 K apart in this humid air (Td 20.6 C). Until the systems merge the gauge read
    // the virtual temperature; this row was a KNOWN MISS.
    let (dry, tv) = (c.sample(field + 10.0).temperature - 273.15, c.sample(field + 10.0).virtual_temperature - 273.15);
    ok &= row(
        "Archived hour: the C172's OAT 10 m over the field (the report less 0.08 K of dry adiabat)",
        metar[0] - 0.08,
        oat,
        0.1,
        false,
        "C",
        src,
    );
    assert!((oat - dry).abs() < 0.01, "the OAT gauge reads {oat:.2} C, not the dry-bulb {dry:.2} C (virtual {tv:.2} C)");
    // The engine breathes the column's water (Env::moisture): its mixing ratio from the dew point at this height, so
    // the carburettor's icing and the instruments' cloud follow the weather rather than the scenario's dry default.
    let here = c.sample(field + 10.0);
    let e = simcore::atmos::moist::saturation_pressure(here.dew_point);
    let expected = 1000.0 * simcore::atmos::moist::EPSILON * e / (here.pressure - e);
    ok &= row(
        "Archived hour: the C172's intake air, water mixing ratio (from the report's dew point)",
        expected,
        1000.0 * x.c172.unwrap().engine.moisture,
        0.05,
        false,
        "g/kg",
        src,
    );
    ok &= row(
        "Archived hour: altimeter set to the report's QNH reads the field elevation",
        0.0,
        airdata::at(c, field).altimeter_error,
        0.5,
        false,
        "m",
        src,
    );
    assert!(ok);
}

/// The intake breathes the column at the aircraft's height every tick, not the air it was spawned in: a climb from
/// 300 m to 1,200 m above the field through the DAY column (dew point -2 C at the station, -12 C at 1,500 m) dries it.
#[test]
fn the_intake_breathes_the_column_as_it_climbs() {
    let wx: String = DAY.lines().filter(|l| l.starts_with("wx")).collect::<Vec<_>>().join("\n");
    let at = simcore::env::Geodetic::parse(41.067, -73.707).unwrap();
    let column = simcore::atmos::WeatherSpec::parse(&wx).unwrap().unwrap().build(at).unwrap().column;
    let ratio = |msl: f64| {
        let s = column.sample(msl);
        let e = simcore::atmos::moist::saturation_pressure(s.dew_point.min(s.temperature));
        simcore::atmos::moist::EPSILON * e / (s.pressure - e)
    };
    let mut session = wx_session(DAY, 300.0, 50.0);
    let run = hold(&mut session, 150.0, 0.0, 1200.0, 1.0);
    let (first, last) = (&run[0], run.last().unwrap());
    let mut worst: f64 = 0.0;
    for x in &run {
        // The snapshot's moisture was breathed at the start of the tick before: 1/120 s of climb, under 0.05 m.
        worst = worst.max((x.c172.unwrap().engine.moisture / ratio(x.altitude_msl) - 1.0).abs());
    }
    let (wet, dry) = (first.c172.unwrap().engine.moisture, last.c172.unwrap().engine.moisture);
    println!(
        "climb {:.0} -> {:.0} m MSL: intake water {:.3} -> {:.3} g/kg; worst against the column {:.2e}",
        first.altitude_msl,
        last.altitude_msl,
        1000.0 * wet,
        1000.0 * dry,
        worst
    );
    assert!(last.altitude_msl - first.altitude_msl > 600.0, "it climbed");
    assert!(dry < 0.8 * wet, "the drier air aloft reaches the intake");
    assert!(worst < 1e-3, "the intake follows the column at the aircraft's height");
}
