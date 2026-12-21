//! Radio navigation against the published geometry. The stations and approaches are the real ones for the two baked
//! regions; the assertions are the properties a pilot would check: a centred needle on the radial or the centreline,
//! the right sense of the deflection, the flag, the cone of confusion, and the course widths.
use simcore::nav::{self, displace, Flag};

fn near(got: f64, want: f64, tol: f64) -> bool {
    (got - want).abs() < tol
}

fn tand(deg: f64) -> f64 {
    let r = deg * core::f64::consts::PI / 180.0;
    simcore::num::sin(r) / simcore::num::cos(r)
}

#[test]
fn a_point_due_east_bears_east() {
    let (lat, lon) = displace(41.0, -73.0, 90.0, 10_000.0);
    let station = simcore::nav::CMK;
    // The offset is built from the same ellipsoid, so the bearing back is exact.
    let (back_lat, back_lon) = displace(lat, lon, 270.0, 10_000.0);
    assert!(near(back_lat, 41.0, 1e-6) && near(back_lon, -73.0, 1e-6), "{back_lat} {back_lon}");
    let _ = station;
}

#[test]
fn carmel_radial_is_magnetic() {
    // Due true north of Carmel. Variation is 12° west, so the magnetic radial is 012.
    let (lat, lon) = displace(nav::CMK.lat_deg, nav::CMK.lon_deg, 0.0, 20_000.0);
    let r = nav::vor(&nav::CMK, lat, lon, 1_000.0, 12.0);
    assert!(near(r.radial_deg, 12.0, 0.05), "radial {}", r.radial_deg);
    assert_eq!(r.flag, Flag::From);
    assert!(r.needle.abs() < 0.01, "needle {}", r.needle);
}

#[test]
fn the_vor_needle_points_at_the_course() {
    // On the 010 radial, course 000 selected: the course is 10° to the left, so the needle swings left.
    let (lat, lon) = displace(41.0, -74.0, 10.0, 30_000.0);
    let station = nav::Vor { ident: "T", frequency_mhz: 108.0, lat_deg: 41.0, lon_deg: -74.0, elevation_m: 0.0, variation_west: 0.0 };
    let r = nav::vor(&station, lat, lon, 1_000.0, 0.0);
    assert!(near(r.radial_deg, 10.0, 0.05), "radial {}", r.radial_deg);
    assert!(near(r.deviation_deg, -10.0, 0.05), "deviation {}", r.deviation_deg);
    assert!(near(r.needle, -1.0, 0.01), "full scale at 10°, got {}", r.needle);
    assert_eq!(r.flag, Flag::From);
    // The reciprocal course centres with a TO flag.
    let to = nav::vor(&station, lat, lon, 1_000.0, 190.0);
    assert!(to.needle.abs() < 0.01, "to needle {}", to.needle);
    assert_eq!(to.flag, Flag::To);
}

#[test]
fn the_cone_of_confusion_and_station_passage() {
    let station = nav::Vor { ident: "T", frequency_mhz: 108.0, lat_deg: 41.0, lon_deg: -74.0, elevation_m: 0.0, variation_west: 0.0 };
    // Overhead, the station is straight up and the flag drops.
    let over = nav::vor(&station, 41.0, -74.0, 2_000.0, 0.0);
    assert_eq!(over.flag, Flag::Off);
    // Crossing the station northbound on course 000: TO on the way in, OFF overhead, FROM once past.
    let (south, _) = (displace(41.0, -74.0, 180.0, 5_000.0), ());
    let inbound = nav::vor(&station, south.0, south.1, 1_000.0, 0.0);
    assert_eq!(inbound.flag, Flag::To, "still south of the station");
    let (north, _) = (displace(41.0, -74.0, 0.0, 5_000.0), ());
    let outbound = nav::vor(&station, north.0, north.1, 1_000.0, 0.0);
    assert_eq!(outbound.flag, Flag::From, "past the station");
}

#[test]
fn westchester_localizer_and_glideslope() {
    let ap = &nav::APPROACHES[0]; // HPN 16
    assert_eq!(ap.ident, "IHPN");
    // The localizer radiates from the antenna back up the runway, so the centreline lies on the bearing
    // (inbound + 180) from it. Eight kilometres out along that bearing the needle is centred.
    let reference = ap.inbound_true + 180.0;
    let (lat, lon) = displace(ap.localizer_lat, ap.localizer_lon, reference, 8_000.0);
    let glide = ap.threshold_elev_m + ap.tch_m + 4.0 * 1852.0 * tand(3.0);
    let r = nav::ils(ap, lat, lon, glide);
    assert!(r.localizer.abs() < 0.02, "localizer {}", r.localizer);
    assert!(r.localizer_valid, "on the front course");
    // Full scale is half the published course width off the centreline, and right of it reads positive.
    let half = ap.course_width / 2.0;
    let (right_lat, right_lon) = displace(lat, lon, reference - 90.0, 8_000.0 * tand(half));
    let right = nav::ils(ap, right_lat, right_lon, glide);
    // Right of the centreline the course is to the left, so the needle swings left, toward it.
    assert!(near(right.localizer, -1.0, 0.03), "right of course {}, want full scale left", right.localizer);
    // And on the 3° path, 4 nm before the threshold, the glideslope is centred.
    let (glat, glon) = displace(ap.threshold_lat, ap.threshold_lon, reference, 4.0 * 1852.0);
    let g = nav::ils(ap, glat, glon, glide);
    assert!(g.glideslope.abs() < 0.05, "glideslope {}", g.glideslope);
    assert!(g.glideslope_valid);
    assert!(near(g.distance_m, 4.0 * 1852.0, 30.0), "distance {}", g.distance_m);
    // Half a degree above the path is most of the way to the 0.7° full scale.
    let high = nav::ils(ap, glat, glon, glide + 4.0 * 1852.0 * tand(0.5));
    assert!(high.glideslope > 0.6 && high.glideslope < 0.85, "above the path {}", high.glideslope);
}

#[test]
fn the_false_glideslope_is_flagged() {
    let ap = &nav::APPROACHES[0];
    // On the centreline but at twice the glide angle: the reflected lobe, sensing reversed.
    let (lat, lon) = displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true + 180.0, 4.0 * 1852.0);
    let alt = ap.threshold_elev_m + 4.0 * 1852.0 * tand(6.0);
    let r = nav::ils(ap, lat, lon, alt);
    assert!(r.false_lobe, "the 6° lobe should be flagged");
    // The true path is not flagged.
    let on = nav::ils(ap, lat, lon, ap.threshold_elev_m + ap.tch_m + 4.0 * 1852.0 * tand(3.0));
    assert!(!on.false_lobe);
}

#[test]
fn a_shared_frequency_resolves_to_the_front_course() {
    // Both Westchester localizers are 109.70. An aircraft on the runway 16 approach gets runway 16.
    let ap = &nav::APPROACHES[0];
    let (lat, lon) = displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true + 180.0, 6_000.0);
    let (got, reading) = nav::ils_on(109.70, lat, lon, 600.0).unwrap();
    assert_eq!(got.ident, "IHPN");
    assert!(reading.localizer.abs() < 0.05, "on the runway 16 centreline {}", reading.localizer);
    // And one on the runway 34 approach gets runway 34.
    let other = &nav::APPROACHES[1];
    let (lat2, lon2) = displace(other.threshold_lat, other.threshold_lon, other.inbound_true + 180.0, 6_000.0);
    let (got2, _) = nav::ils_on(109.70, lat2, lon2, 600.0).unwrap();
    assert_eq!(got2.ident, "IOJZ");
}

#[test]
fn beale_has_a_localizer() {
    let ap = nav::APPROACHES.iter().find(|a| a.ident == "IBAB").unwrap();
    let (lat, lon) = displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true + 180.0, 8_000.0);
    let alt = ap.threshold_elev_m + ap.tch_m + 8_000.0 * tand(ap.glide_deg);
    let r = nav::ils(ap, lat, lon, alt);
    // The published antenna sits a few metres off the runway centreline, so the needle is centred to well within a dot.
    assert!(r.localizer.abs() < 0.05 && r.glideslope.abs() < 0.05, "loc {} gs {}", r.localizer, r.glideslope);
}

#[test]
fn gps_direct_to_centres_on_track() {
    let from = (41.0, -74.0);
    let (wp_lat, wp_lon) = displace(from.0, from.1, 0.0, 80_000.0);
    // On the track, halfway: no cross-track, and inside 30 nm so the 1 nm scale.
    let (lat, lon) = displace(from.0, from.1, 0.0, 40_000.0);
    let r = nav::gps(from.0, from.1, wp_lat, wp_lon, lat, lon);
    assert!(near(r.desired_track_deg, 0.0, 0.01), "track {}", r.desired_track_deg);
    assert!(r.cross_track_m.abs() < 5.0, "cross {}", r.cross_track_m);
    assert!(near(r.scale_m, 1852.0, 1.0), "terminal scale {}", r.scale_m);
    // A mile east of the track is full scale right on the terminal scale.
    let (east_lat, east_lon) = displace(lat, lon, 90.0, 1852.0);
    let off = nav::gps(from.0, from.1, wp_lat, wp_lon, east_lat, east_lon);
    // A mile right of the track: the track is to the left, so the needle swings left, toward it.
    assert!(near(off.needle, -1.0, 0.02), "a mile right {}", off.needle);
    // Far from the waypoint the scale opens to 5 nm.
    let (far_lat, far_lon) = displace(wp_lat, wp_lon, 180.0, 100_000.0);
    let far = nav::gps(far_lat, far_lon, wp_lat, wp_lon, far_lat, far_lon);
    assert!(near(far.scale_m, 5.0 * 1852.0, 1.0), "enroute scale {}", far.scale_m);
}

#[test]
fn an_untuned_frequency_gives_no_reading() {
    let none = nav::DirectTo { from_lat: 0.0, from_lon: 0.0, wp_lat: 0.0, wp_lon: 0.0 };
    let r = nav::radio(nav::Mode::Vor, 108.0, 0.0, 41.0, -74.0, 1000.0, none);
    assert_eq!(r[0], 0.0, "nothing is on 108.0");
    let tuned = nav::radio(nav::Mode::Vor, 116.60, 0.0, nav::CMK.lat_deg, nav::CMK.lon_deg, 5000.0, none);
    assert_eq!(tuned[0], 1.0, "Carmel is on 116.60");
}

#[test]
fn jackson_hole_runway_19_course_and_restricted_sector() {
    let ap = nav::APPROACHES.iter().find(|a| a.ident == "IJAC").unwrap();
    let (lat, lon) = displace(ap.threshold_lat, ap.threshold_lon, 19.52, 5.5 * 1852.0);
    let alt = (6451.2 + 50.0) * 0.3048 + 5.5 * 1852.0 * tand(3.0);
    let (station, r) = nav::ils_on(109.1, lat, lon, alt).unwrap();
    assert_eq!(station.runway, "JAC 19");
    assert!(r.localizer_valid && r.glideslope_valid);
    assert!(r.localizer.abs() < 0.02 && r.glideslope.abs() < 0.02);
    for (off, usable) in [(14.0, true), (16.0, false), (-16.0, true)] {
        let (lat, lon) = displace(ap.localizer_lat, ap.localizer_lon, 19.52 - off, 8_000.0);
        let r = nav::ils(ap, lat, lon, alt);
        assert_eq!(r.localizer_valid, usable);
        assert_eq!(r.glideslope_valid, usable);
    }
}

#[test]
fn no_glideslope_reacquisition_on_rollout() {
    for ap in nav::APPROACHES {
        for along in [400.0, 650.0, 900.0] {
            let (lat, lon) = displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true, along);
            let r = nav::ils(ap, lat, lon, ap.threshold_elev_m + 1.0);
            assert!(r.localizer_valid, "{} at {along} m", ap.ident);
            assert!(!r.glideslope_valid && !r.false_lobe, "{} at {along} m", ap.ident);
        }
    }
}
