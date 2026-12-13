//! Thermals (Allen 2006), the sun's heating, microbursts (Vicroy 1991), and what they do to a C172.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::atmos::microburst::Microburst;
use simcore::atmos::surface::{self, Land};
use simcore::atmos::thermals::{outer_radius, Thermals};
use simcore::atmos::{parse_scenario, WeatherSpec};
use simcore::env::Geodetic;
use simcore::num::Angle;

/// The renderer's copy of the updrafts (web/wx/thermals.js) is checked against these numbers
/// (test/fixtures/wx/thermals.json, test/wx-thermals.test.mjs). ATMOS_WRITE=1 rewrites the file after a deliberate change.
#[test]
fn the_renderers_thermals_fixture() {
    let th = Thermals { seed: 12_345_678_901_234_567_890, wstar: 3.1, zi: 1650.0, drift: [2.5, -1.5] };
    let mut cells = Vec::new();
    for (i, j, t) in [(0i64, 0i64, 0.0), (-3, 7, 700.0), (5, -2, 2500.0), (-1, -1, 123_456.0)] {
        let u = th.updraft(i, j, t);
        cells.push(format!("[{i},{j},{t:?},{:?},{:?},{:?}]", u.centre[0], u.centre[1], u.strength));
    }
    let mut points = Vec::new();
    for t in [0.0, 700.0, 2500.0] {
        for k in 0..40 {
            let (n, e, z) = (-1500.0 + 77.7 * k as f64, 900.0 - 53.1 * k as f64, 20.0 + 41.0 * k as f64);
            points.push(format!("[{t:?},{n:?},{e:?},{z:?},{:?}]", th.at(t, n, e, z)));
        }
    }
    let text = format!(
        "{{\"seed\":\"{}\",\"wstar\":{:?},\"zi\":{:?},\"drift\":[{:?},{:?}],\"hash\":[\"{}\",\"{}\"],\"cells\":[{}],\"points\":[{}]}}\n",
        th.seed,
        th.wstar,
        th.zi,
        th.drift[0],
        th.drift[1],
        simcore::atmos::thermals::cell_hash(th.seed, -5, 9, 3),
        simcore::atmos::thermals::cell_hash(th.seed, 2, -7, i64::MIN),
        cells.join(","),
        points.join(",")
    );
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/wx/thermals.json");
    if std::env::var("ATMOS_WRITE").is_ok() {
        std::fs::write(path, &text).unwrap();
    }
    match std::fs::read_to_string(path) {
        Ok(kept) => assert_eq!(kept, text, "the renderer's fixture is stale: ATMOS_WRITE=1 and rerun the JS test"),
        Err(_) => eprintln!("no {path}: built without the page; nothing to check"),
    }
}

#[test]
fn cloud_base_from_the_dew_point_spread() {
    use simcore::atmos::moist::{dew_point, lcl_height, saturation_pressure};
    // Lawrence 2005 (BAMS 86, 225) Table 3, t = 15 C: the LCL by iteration, and by eq. 22 (125 m per K of spread).
    // Ours: eq. 22 from our dew point, and an iterated parcel (dry adiabat, mixing ratio kept, hydrostatic pressure).
    let t0 = 288.15;
    for (rh, iterative) in [(0.9, 204.8), (0.7, 678.6), (0.5, 1282.9)] {
        let td = dew_point(t0, rh);
        let rule = lcl_height(t0, td);
        let (mut z, mut p, mut t) = (0.0f64, 100_000.0f64, t0);
        let e0 = saturation_pressure(td);
        let r = 0.622 * e0 / (p - e0);
        while saturation_pressure(t) > r * p / (0.622 + r) {
            let dz = 0.5;
            t -= 9.806_65 / 1005.7 * dz;
            p *= (-9.806_65 * dz / (287.05 * t)).exp();
            z += dz;
        }
        assert!(row(
            &format!("Cloud base at 15 C, RH {:.0} %, rule 125 m/K", rh * 100.0),
            iterative,
            rule,
            0.02 * iterative + 5.0,
            "m",
            "Lawrence 2005 Table 3 (iterative)"
        ));
        assert!(row(
            &format!("Cloud base at 15 C, RH {:.0} %, lifted parcel", rh * 100.0),
            iterative,
            z,
            0.01 * iterative + 2.0,
            "m",
            "Lawrence 2005 Table 3 (iterative)"
        ));
    }
}

#[test]
fn carburettor_icing_bands() {
    use simcore::atmos::airdata::{carb_icing, CarbIcing};
    let k = |c: f64| c + 273.15;
    // Points read from CAA Safety Sense 14's chart, and the CAA's own sentences.
    let cases = [
        ((5.0, 4.0), CarbIcing::SeriousAny, "0-10 C, high humidity"),
        ((20.0, 12.0), CarbIcing::ModerateCruise, "moderate cruise / serious descent"),
        ((25.5, 7.5), CarbIcing::SeriousDescent, "above 25 C at 32 % RH: serious at descent power (the edge is read by eye)"),
        ((28.0, 6.0), CarbIcing::Light, "light, cruise or descent"),
        ((35.0, -10.0), CarbIcing::None, "hot and dry"),
        ((-20.0, -25.0), CarbIcing::None, "cold"),
    ];
    for ((t, td), want, why) in cases {
        let got = carb_icing(k(t), k(td));
        println!("T {t} C Td {td} C: {got:?} ({why})");
        assert_eq!(got, want, "{why}");
    }
}

fn row(item: &str, published: f64, modelled: f64, tol: f64, unit: &str, source: &str) -> bool {
    let pass = (modelled - published).abs() <= tol;
    println!(
        "| {item} | {published:.3} {unit} | {modelled:.3} {unit} | {tol:.3} {unit} | {} | {source} |",
        if pass { "PASS" } else { "**MISS**" }
    );
    pass
}

#[test]
fn allen_check_case() {
    // Allen 2006 (AIAA 2006-1510), the check case: w* 2.56 m/s, z_i 1401 m, z 280 m: r2 = 79.4 m, N = 5 per km^2.
    let r2 = outer_radius(280.0, 1401.0);
    assert!(row("Allen check case: outer radius at z 280 m, z_i 1401 m", 79.4, r2, 0.1, "m", "Allen 2006 eq. 12 and check case"));
    let th = Thermals { seed: 1, wstar: 2.56, zi: 1401.0, drift: [0.0, 0.0] };
    let per_km2 = th.density() * 1e6;
    // Allen's N uses r2 at the aircraft's height (5.4 at 280 m, rounded to 5); the field here fixes it at 0.4 z_i.
    assert!(row("Allen check case: updrafts per km^2", 5.0, per_km2, 0.6, "", "Allen 2006 eq. 20 and check case (N = 5)"));
    // The core: w_peak = 3 w_bar (r2^3 - r2^2 r1) / (r2^3 - r1^3), w_bar = w* (z/z_i)^(1/3) (1 - 1.1 z/z_i).
    let zr: f64 = 280.0 / 1401.0;
    let wbar = 2.56 * zr.cbrt() * (1.0 - 1.1 * zr);
    let r1 = (0.0011 * r2 + 0.14) * r2;
    let wpeak = 3.0 * wbar * (r2.powi(3) - r2 * r2 * r1) / (r2.powi(3) - r1.powi(3));
    let ups = th.centres(0.0, [-2000.0, 2000.0], [-2000.0, 2000.0]);
    let strong = ups.iter().max_by(|a, b| a.strength.partial_cmp(&b.strength).unwrap()).unwrap();
    let w = th.at(0.0, strong.centre[0], strong.centre[1], 280.0);
    // The shape at r = 0: 1 / (1 + (k1 |k3|)^k2) with the r1/r2 = 0.227 row interpolated: within 1e-3 of 1.
    assert!(row(
        "Allen check case: core updraft per unit strength at 280 m",
        wpeak,
        w / strong.strength,
        0.01,
        "m/s",
        "Allen 2006 eqs. 11, 13, 15"
    ));
    // Between the updrafts the air sinks.
    let mut sink = 0.0;
    let mut n = 0;
    for i in 0..400 {
        let (x, y) = (-2000.0 + 10.0 * i as f64, 37.0 * i as f64 % 4000.0 - 2000.0);
        let w = th.at(0.0, x, y, 280.0);
        sink += w;
        n += 1;
    }
    println!("mean vertical air velocity over 400 points at 280 m: {:.3} m/s (mass balance makes it near 0)", sink / n as f64);
}

#[test]
fn the_sun_and_the_heat() {
    // Solar noon at HPN (41.07 N) on the June solstice: 90 - 41.07 + 23.44 = 72.37 deg.
    let lat = 41.067f64.to_radians();
    let lon = (-73.707f64).to_radians();
    let day = 1_718_928_000.0; // 2024-06-21T00:00:00Z
    let peak = (0..24 * 60).map(|m| surface::sun_elevation(day + 60.0 * m as f64, lat, lon)).fold(f64::MIN, f64::max).to_degrees();
    assert!(row("Sun's noon elevation at HPN, 2024-06-21", 72.37, peak, 0.3, "deg", "geometry: 90 - lat + obliquity 23.44"));
    // A clear summer noon over grass: sensible heat of the order of 150-250 W/m^2 (de Rooy and Holtslag 1999 fig. 1
    // range for Cabauw summer days, UNVERIFIED reading); over desert more; at night none.
    let noon = surface::sun_elevation(day + 16.9 * 3600.0, lat, lon);
    let grass = surface::sensible_heat(noon, 0.0, 300.0, 100_000.0, Land::Grass);
    let desert = surface::sensible_heat(noon, 0.0, 300.0, 100_000.0, Land::Desert);
    let night = surface::sensible_heat(-0.3, 0.0, 290.0, 100_000.0, Land::Grass);
    let overcast = surface::sensible_heat(noon, 1.0, 300.0, 100_000.0, Land::Grass);
    println!("sensible heat W/m^2: grass {grass:.0}, desert {desert:.0}, overcast grass {overcast:.0}, night {night:.0}");
    assert!(grass > 80.0 && grass < 300.0 && desert > grass && night < 0.0 && overcast < 0.5 * grass);
    // w* for z_i 1401 m and the desert's flux: Allen's Table 1 has 2.56 m/s for a summer mean z_i of 1401 m.
    let ws = surface::convective_velocity(desert, 305.0, 1.1, 1401.0);
    assert!(row("w* over desert at noon, z_i 1401 m", 2.56, ws, 0.8, "m/s", "Allen 2006 Table 1 (Desert Rock, summer)"));
}

#[test]
fn the_microburst_has_its_peak_where_it_was_put_and_keeps_mass() {
    let m = Microburst { centre: [0.0, 0.0], peak: 20.0, radius: 1000.0, height: 60.0, start: 0.0, ramp: 1.0 };
    let mut best = (0.0f64, 0.0, 0.0);
    for i in 1..200 {
        for k in 1..60 {
            let (r, z) = (i as f64 * 10.0, k as f64 * 2.5);
            let u = m.at(100.0, r, 0.0, z)[0];
            if u > best.0 {
                best = (u, r, z);
            }
        }
    }
    assert!(row("Microburst peak outflow", 20.0, best.0, 0.05, "m/s", "Vicroy 1991 eq. A6 (lambda sets u_m at r_p, z_m)"));
    assert!(row("Microburst radius of peak outflow", 1000.0, best.1, 10.0, "m", "Vicroy 1991"));
    assert!(row("Microburst height of peak outflow", 60.0, best.2, 2.5, "m", "Vicroy 1991 (c1, c2 put it at z_m)"));
    // Continuity: (1/r) d(r u)/dr + dw/dz = 0, by central differences.
    let (r, z, h) = (700.0, 120.0, 0.5);
    let ru = |r: f64| r * m.at(100.0, r, 0.0, z)[0];
    let div = (ru(r + h) - ru(r - h)) / (2.0 * h) / r + (m.at(100.0, r, 0.0, z + h)[2] - m.at(100.0, r, 0.0, z - h)[2]) / (2.0 * h);
    let scale = m.at(100.0, 0.0, 0.0, 300.0)[2].abs() / 300.0;
    println!("continuity residual {div:.2e} 1/s against a strain of {scale:.2e} 1/s");
    assert!(div.abs() < 1e-4 * scale.max(1e-3) * 1e3);
    // The core descends.
    assert!(m.at(100.0, 0.0, 0.0, 300.0)[2] < -5.0);
}

const CIRCLE_DAY: &str = "load 170 0 0 0\nwx station 100 1013.2 30.0 10.0 0 0\nwx level 3000 10.0 -5.0 0 0";

fn session(text: &str) -> simcore::session::Session {
    let at = Geodetic::parse(41.067, -73.707).unwrap();
    simcore::session::Session::c172(
        simcore::terrain::Terrain::Level { elevation: 100.0 },
        at,
        Angle::from_degrees(0.0),
        simcore::world::Spawn::airborne(600.0, 33.0).unwrap(),
        &parse_scenario(text).unwrap(),
        120,
        simcore::snapshot::Provenance::Integrated,
    )
    .unwrap()
}

/// Circle at 45 degrees of bank at idle for `seconds`, holding about 58 KIAS by pitch: the mean vertical speed and
/// the circle's centre (north, east) over the last two thirds.
fn circle(s: &mut simcore::session::Session, seconds: f64) -> (f64, [f64; 2], f64) {
    let mut vs = Vec::new();
    let mut up = Vec::new();
    let mut at = Vec::new();
    for _ in 0..(seconds * 30.0) as usize {
        let x = s.snapshot();
        let roll = ((0.785 - x.roll.radians()) * 2.0 - x.body_rate[0] * 0.3).clamp(-0.8, 0.8);
        let pitch = ((x.indicated_airspeed - 30.0) * 0.1 - x.body_rate[1] * 0.4 + 0.2).clamp(-0.9, 0.9);
        let yaw = (x.beta.radians() * 3.0).clamp(-0.5, 0.5);
        let u = simcore::controls::Controls::from_analog([pitch, roll, yaw, 0.0, 0.0, 0.0]).unwrap();
        s.advance(&u, 4).unwrap();
        let x = s.snapshot();
        vs.push(x.vertical_speed);
        {
            use simcore::env::Env;
            let (_, earth, st, _) = s.c172_parts().unwrap();
            let t = simcore::time::Time::at(st.tick(), s.dt(), 0.0);
            let local = earth.locate(t, st.body.motion.pos);
            up.push(-local.ned.inverse().apply(earth.wind(t, st.body.motion.pos)).z);
        }
        at.push([x.north, x.east]);
        if std::env::var("ATMOS_DEBUG").is_ok() && vs.len() % 150 == 0 {
            println!(
                "t {:.0} north {:.0} east {:.0} agl {:.0} ias {:.1} roll {:.0} vs {:.2}",
                vs.len() as f64 / 30.0,
                x.north,
                x.east,
                x.agl,
                x.indicated_airspeed,
                x.roll.degrees(),
                x.vertical_speed
            );
        }
    }
    let k = vs.len() / 3;
    let n = (vs.len() - k) as f64;
    let mean = vs[k..].iter().sum::<f64>() / n;
    let centre = [at[k..].iter().map(|p| p[0]).sum::<f64>() / n, at[k..].iter().map(|p| p[1]).sum::<f64>() / n];
    let air = up[k..].iter().sum::<f64>() / n;
    (mean, centre, air)
}

#[test]
fn circling_in_a_thermal_slows_the_descent() {
    // Circle in still air, then find a seed whose updraft sits within 20 m of that circle's centre, and circle again.
    let at = Geodetic::parse(41.067, -73.707).unwrap();
    let (still, centre, _) = circle(&mut session(CIRCLE_DAY), 60.0);
    let mut chosen = None;
    for seed in 0..5000u64 {
        let text = format!("{CIRCLE_DAY}\nwx thermals {seed} 5.0 2500");
        let spec = WeatherSpec::parse(&text).unwrap().unwrap();
        let th = spec.build(at).unwrap().thermals.unwrap();
        let near = th.centres(30.0, [centre[0] - 900.0, centre[0] + 900.0], [centre[1] - 900.0, centre[1] + 900.0]);
        if near.iter().any(|u| (u.centre[0] - centre[0]).hypot(u.centre[1] - centre[1]) < 20.0 && u.strength > 1.0) {
            chosen = Some(text);
            break;
        }
    }
    let text = chosen.expect("a seed with an updraft at the circle");
    let (lifted, _, air) = circle(&mut session(&text), 60.0);
    println!(
        "C172 at idle, 45 deg bank, circle centred at ({:.0}, {:.0}) m: mean vertical speed {still:.2} m/s in still air, {lifted:.2} m/s circling the updraft; the air along the path rose {air:.2} m/s on average",
        centre[0], centre[1]
    );
    // A glider's rule: in rising air the aircraft's vertical speed rises by the air's (its sink through the air is
    // set by its speed and bank). The path changes a little in the updraft, so within a quarter.
    assert!(air > 0.3, "the circle met the updraft");
    assert!(row(
        "Circling an updraft at idle: change in vertical speed over the air's mean vertical velocity on the path",
        1.0,
        (lifted - still) / air,
        0.25,
        "",
        "energy: the sink through the air is unchanged, so the climb changes by the air's rise"
    ));
}
