//! Radio navigation, computed from position alone. Nothing here is stored in the aircraft state or hashed into a
//! replay fingerprint: a reading is a pure function of where the aircraft is and what the pilot has tuned, and the
//! tuning lives in the panel, not in the flight.
//!
//! The geometry is the local tangent plane on the WGS84 ellipsoid, using the same metres-per-degree as
//! `earth::Earth` (`surface`). Over a localizer or a glideslope that is exact; over a VOR radial, a few dozen miles
//! long, it is the bearing a receiver measures.
//!
//! Stations and approaches are the published ones for the instrument training regions. Westchester (hpn): the Carmel and Deer
//! Park VOR/DMEs, and the ILS to runways 16 and 34. Beale (kbab): the Marysville VOR/DME, and the ILS to runways 15
//! and 33. Coordinates, frequencies, courses and the published course widths are cited inline. Where a localizer's
//! antenna position or course width was not published in the sources used here, it is derived and marked as such:
//! the antenna 1,000 ft past the stop end, and the course width that puts full-scale deflection 350 ft each side of
//! the centreline at the threshold (the 700 ft course width).

use crate::earth::Earth;
use crate::num;

const DEG: f64 = 180.0 / core::f64::consts::PI;
const FT: f64 = 0.3048;
const NM: f64 = 1852.0;

/// A VOR/DME. `variation_west` is the published magnetic variation, west positive, so a magnetic bearing is the
/// true bearing plus this.
pub struct Vor {
    pub ident: &'static str,
    pub frequency_mhz: f64,
    pub lat_deg: f64,
    pub lon_deg: f64,
    pub elevation_m: f64,
    pub variation_west: f64,
}

/// An ILS approach: the localizer and its glideslope.
pub struct Ils {
    pub ident: &'static str,
    pub runway: &'static str,
    pub frequency_mhz: f64,
    /// The inbound course, degrees true.
    pub inbound_true: f64,
    /// Full-scale to full-scale course width, degrees.
    pub course_width: f64,
    /// Right-hand limit of the simulated front sector, degrees.
    pub right_limit: f64,
    /// Glide path angle, degrees.
    pub glide_deg: f64,
    pub threshold_lat: f64,
    pub threshold_lon: f64,
    pub threshold_elev_m: f64,
    /// Threshold crossing height, metres.
    pub tch_m: f64,
    /// The localizer antenna, beyond the stop end.
    pub localizer_lat: f64,
    pub localizer_lon: f64,
}

/// Carmel VOR/DME, 14 nm north of Westchester. Published 29 Oct 2026 (AirNav).
pub const CMK: Vor =
    Vor { ident: "CMK", frequency_mhz: 116.60, lat_deg: 41.2800894, lon_deg: -73.5813264, elevation_m: 692.8 * FT, variation_west: 12.0 };
/// Deer Park VOR/DME, east of Westchester. Published 29 Oct 2026 (AirNav).
pub const DPK: Vor =
    Vor { ident: "DPK", frequency_mhz: 117.70, lat_deg: 40.7917667, lon_deg: -73.3036775, elevation_m: 117.1 * FT, variation_west: 12.0 };
/// Marysville VOR/DME, the Beale area. Published 3 Sep 2026 (AirNav). Variation 16° east.
pub const MYV: Vor =
    Vor { ident: "MYV", frequency_mhz: 110.80, lat_deg: 39.0986447, lon_deg: -121.5730575, elevation_m: 61.6 * FT, variation_west: -16.0 };

pub const VORS: &[Vor] = &[CMK, DPK, MYV];

/// Westchester ILS runway 16, I-HPN. Localizer 109.70, course width 5.38°, antenna 999 ft past the stop end, all
/// published (airport-data). Glide path 3.0°, threshold crossing 55 ft (FAA NASR).
const HPN_16: Ils = Ils {
    ident: "IHPN",
    runway: "HPN 16",
    frequency_mhz: 109.70,
    inbound_true: 150.0,
    right_limit: 90.0,
    course_width: 5.38,
    glide_deg: 3.0,
    threshold_lat: 41.07555311,
    threshold_lon: -73.71330558,
    threshold_elev_m: 439.0 * FT,
    tch_m: 55.0 * FT,
    localizer_lat: 41.057630,
    localizer_lon: -73.699588,
};
/// Westchester ILS runway 34, I-OJZ, on the same frequency as runway 16 (the two are reciprocal). The antenna and
/// the course width are derived: 1,000 ft past the stop end, and the width that is 700 ft at the threshold.
const HPN_34: Ils = Ils {
    ident: "IOJZ",
    runway: "HPN 34",
    frequency_mhz: 109.70,
    inbound_true: 330.0,
    right_limit: 90.0,
    course_width: 5.31,
    glide_deg: 3.0,
    threshold_lat: 41.06000083,
    threshold_lon: -73.70140236,
    threshold_elev_m: 379.8 * FT,
    tch_m: 56.0 * FT,
    localizer_lat: 41.07792998,
    localizer_lon: -73.71511902,
};
/// Beale ILS runway 15, I-BAB. Localizer 109.50, course width 6.00°, glide path 2.75°, threshold crossing 54 ft,
/// antenna 1,000 ft past the stop end, all published (airport-data, FAA NASR).
const BAB_15: Ils = Ils {
    ident: "IBAB",
    runway: "BAB 15",
    frequency_mhz: 109.50,
    inbound_true: 161.0,
    right_limit: 90.0,
    course_width: 6.00,
    glide_deg: 2.75,
    threshold_lat: 39.15171036,
    threshold_lon: -121.44335119,
    threshold_elev_m: 112.7 * FT,
    tch_m: 54.0 * FT,
    localizer_lat: 39.111282,
    localizer_lon: -121.425793,
};
/// Beale ILS runway 33, I-MIZ. The antenna and the course width are derived, as for HPN 34.
const BAB_33: Ils = Ils {
    ident: "IMIZ",
    runway: "BAB 33",
    frequency_mhz: 109.50,
    inbound_true: 341.0,
    right_limit: 90.0,
    course_width: 3.08,
    glide_deg: 3.0,
    threshold_lat: 39.12049117,
    threshold_lon: -121.42982275,
    threshold_elev_m: 105.1 * FT,
    tch_m: 51.0 * FT,
    localizer_lat: 39.15430627,
    localizer_lon: -121.44449918,
};

// FAA NASR 26 Nov 2026 APT_RWY_END, ILS_BASE, ILS_GS and ILS_RMK (LOC
// unusable beyond 15 degrees right). FAA d-TPP 2612 00504IZLZ19: the ILS
// crosses at 50 ft, unlike the PAPI (53). Course width is an estimate,
// capped at six degrees as for BAB, not a measured signal survey.
const JAC_19: Ils = Ils {
    ident: "IJAC",
    runway: "JAC 19",
    frequency_mhz: 109.10,
    inbound_true: 199.52,
    right_limit: 15.0,
    course_width: 6.0,
    glide_deg: 3.0,
    threshold_lat: 43.61548002,
    threshold_lon: -110.73377713,
    threshold_elev_m: 6451.2 * FT,
    tch_m: 50.0 * FT,
    localizer_lat: 43.59656288,
    localizer_lon: -110.74300247,
};

pub const APPROACHES: &[Ils] = &[HPN_16, HPN_34, BAB_15, BAB_33, JAC_19];

/// The VOR is unusable where the station stands more than this far above the horizontal: the cone of confusion.
const CONE_ELEVATION_DEG: f64 = 50.0;
/// A VOR needle is at full scale this many degrees off the selected course. One dot is 2°.
const VOR_FULL_SCALE_DEG: f64 = 10.0;
/// A glideslope needle is at full scale this many degrees off the path (the 1.4° course width).
const GLIDE_FULL_SCALE_DEG: f64 = 0.7;
/// The first false glideslope, the reflection off the ground, sits near twice the true angle and its sensing is
/// reversed. Reported when the aircraft is within this many degrees of it.
const FALSE_LOBE_HALF_DEG: f64 = 0.5;
/// GPS CDI: 5 nm en route, 1 nm inside this distance of the waypoint (terminal).
const GPS_ENROUTE_SCALE_M: f64 = 5.0 * NM;
const GPS_TERMINAL_SCALE_M: f64 = NM;
const GPS_TERMINAL_WITHIN_M: f64 = 30.0 * NM;

fn wrap360(deg: f64) -> f64 {
    (deg % 360.0 + 360.0) % 360.0
}
fn wrap_signed(deg: f64) -> f64 {
    let w = wrap360(deg);
    if w > 180.0 {
        w - 360.0
    } else {
        w
    }
}

/// Metres per degree of latitude and of longitude at a latitude, on the WGS84 ellipsoid.
fn metres_per_degree(lat_deg: f64) -> (f64, f64) {
    let s = num::sin(lat_deg / DEG);
    let w = num::sqrt(1.0 - Earth::E2 * s * s);
    let per_degree = core::f64::consts::PI / 180.0;
    let north = Earth::A * (1.0 - Earth::E2) / (w * w * w) * per_degree;
    let east = Earth::A / w * num::cos(lat_deg / DEG) * per_degree;
    (north, east)
}

/// North and east offset, in metres, from one point to another, in the tangent plane at the first.
fn offset(from_lat: f64, from_lon: f64, to_lat: f64, to_lon: f64) -> (f64, f64) {
    let (north_m, east_m) = metres_per_degree(from_lat);
    ((to_lat - from_lat) * north_m, (to_lon - from_lon) * east_m)
}

/// The true bearing from one point to another, degrees, and the horizontal distance, metres.
fn bearing_distance(from_lat: f64, from_lon: f64, to_lat: f64, to_lon: f64) -> (f64, f64) {
    let (n, e) = offset(from_lat, from_lon, to_lat, to_lon);
    (wrap360(num::atan2(e, n) * DEG), num::sqrt(n * n + e * e))
}

/// Move a point by a bearing and a distance. The inverse of `bearing_distance`, for placing test points.
pub fn displace(lat: f64, lon: f64, bearing_deg: f64, distance_m: f64) -> (f64, f64) {
    let (north_m, east_m) = metres_per_degree(lat);
    let b = bearing_deg / DEG;
    (lat + distance_m * num::cos(b) / north_m, lon + distance_m * num::sin(b) / east_m)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flag {
    /// The selected course points toward the station.
    To,
    /// The selected course points away from the station.
    From,
    /// No usable signal: inside the cone of confusion.
    Off,
}

pub struct VorReading {
    /// The magnetic radial the aircraft is on, degrees.
    pub radial_deg: f64,
    /// Selected course minus radial, degrees, positive when the selected course lies to the right.
    pub deviation_deg: f64,
    /// `deviation_deg` over the 10° full scale, clamped to -1..1. Positive means fly right.
    pub needle: f64,
    pub flag: Flag,
    pub distance_m: f64,
}

/// The VOR reading at a position for a selected course `obs_deg` (magnetic).
pub fn vor(station: &Vor, lat: f64, lon: f64, alt_m: f64, obs_deg: f64) -> VorReading {
    let (bearing, distance) = bearing_distance(station.lat_deg, station.lon_deg, lat, lon);
    let radial = wrap360(bearing + station.variation_west);
    // The needle centres both on the radial (a FROM indication) and on its reciprocal (TO). More than 90° off the
    // selected course the aircraft is on the far side of the station, so the deflection folds back and the flag flips.
    let raw = wrap_signed(obs_deg - radial);
    let (deviation, sense) = if raw.abs() <= 90.0 { (raw, Flag::From) } else { (raw - raw.signum() * 180.0, Flag::To) };
    let height = alt_m - station.elevation_m;
    let elevation = num::atan2(height, distance) * DEG;
    let flag = if elevation > CONE_ELEVATION_DEG { Flag::Off } else { sense };
    VorReading {
        radial_deg: radial,
        deviation_deg: deviation,
        needle: (deviation / VOR_FULL_SCALE_DEG).clamp(-1.0, 1.0),
        flag,
        distance_m: distance,
    }
}

/// The station on `frequency_mhz`, if one is tuned (within half a channel).
pub fn vor_on(frequency_mhz: f64) -> Option<&'static Vor> {
    VORS.iter().find(|v| (v.frequency_mhz - frequency_mhz).abs() < 0.02)
}

pub struct IlsReading {
    /// Localizer needle, -1..1. Positive means the course is to the right: fly right.
    pub localizer: f64,
    pub localizer_valid: bool,
    /// Glideslope needle, -1..1. Positive means above the path.
    pub glideslope: f64,
    pub glideslope_valid: bool,
    /// On the first false glideslope, near twice the true angle, where the sensing is reversed.
    pub false_lobe: bool,
    /// Horizontal distance to the threshold, metres. Positive on the approach, before the threshold.
    pub distance_m: f64,
}

/// The ILS reading at a position.
pub fn ils(ap: &Ils, lat: f64, lon: f64, alt_m: f64) -> IlsReading {
    // The localizer radiates from beyond the stop end back up the runway, so an aircraft on the approach lies on
    // the bearing (inbound + 180) from the antenna. Right of the centreline is a smaller bearing.
    let reference = wrap360(ap.inbound_true + 180.0);
    let (bearing, _from_antenna) = bearing_distance(ap.localizer_lat, ap.localizer_lon, lat, lon);
    let off_deg = wrap_signed(reference - bearing);
    // Positive off_deg is right of the centreline, so the needle, which points toward the course, swings left.
    let localizer = (-off_deg / (ap.course_width / 2.0)).clamp(-1.0, 1.0);
    // Usable on the front course: within 90° of it, which is exactly where the aircraft is still on the approach
    // side of the antenna.
    let localizer_valid = off_deg.abs() <= 90.0 && off_deg <= ap.right_limit;

    // The glide path crosses the threshold at the threshold crossing height, so it meets the runway surface a
    // short way down the runway. The deviation is the elevation angle from that point, against the path angle.
    let aim = ap.tch_m / num::sin(ap.glide_deg / DEG) * num::cos(ap.glide_deg / DEG);
    let (aim_lat, aim_lon) = displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true, aim);
    let (n, e) = offset(aim_lat, aim_lon, lat, lon);
    let horizontal = num::sqrt(n * n + e * e);
    let height = alt_m - ap.threshold_elev_m;
    let angle = num::atan2(height, horizontal) * DEG;
    let glideslope = ((angle - ap.glide_deg) / GLIDE_FULL_SCALE_DEG).clamp(-1.0, 1.0);
    // The beam ends at the aim point. A radial cutoff alone would
    // reacquire it 200 m past the transmitter during rollout.
    let inbound = ap.inbound_true / DEG;
    let remaining = -(n * num::cos(inbound) + e * num::sin(inbound));
    let glideslope_valid = localizer_valid && remaining > 200.0;
    let false_lobe = glideslope_valid && (angle - 2.0 * ap.glide_deg).abs() < FALSE_LOBE_HALF_DEG;

    let (to_threshold, dist_threshold) = bearing_distance(ap.threshold_lat, ap.threshold_lon, lat, lon);
    let before = wrap_signed(to_threshold - wrap360(ap.inbound_true + 180.0)).abs() < 90.0;
    IlsReading {
        localizer,
        localizer_valid,
        glideslope,
        glideslope_valid,
        false_lobe,
        distance_m: if before { dist_threshold } else { -dist_threshold },
    }
}

/// The approach on `frequency_mhz` the aircraft is actually on: the one whose centreline it is nearest. Runways 16
/// and 34 at Westchester, and 15 and 33 at Beale, share a frequency, so the receiver tells them apart by which
/// front course the aircraft is on.
pub fn ils_on(frequency_mhz: f64, lat: f64, lon: f64, alt_m: f64) -> Option<(&'static Ils, IlsReading)> {
    APPROACHES
        .iter()
        .filter(|a| (a.frequency_mhz - frequency_mhz).abs() < 0.02)
        .map(|a| (a, ils(a, lat, lon, alt_m)))
        .min_by(|(_, p), (_, q)| p.localizer.abs().total_cmp(&q.localizer.abs()))
}

pub struct GpsReading {
    /// The direct track from where it was engaged to the waypoint, degrees true.
    pub desired_track_deg: f64,
    /// Cross-track distance, metres, positive when the aircraft is right of the track.
    pub cross_track_m: f64,
    /// Cross-track over the scale, clamped to -1..1. Positive means fly right.
    pub needle: f64,
    /// The full-scale distance: 5 nm en route, 1 nm within 30 nm of the waypoint.
    pub scale_m: f64,
    pub distance_m: f64,
}

/// A GPS direct-to. `from` is where the direct was engaged; the CDI measures the cross-track from the great-circle
/// line between there and the waypoint.
pub fn gps(from_lat: f64, from_lon: f64, wp_lat: f64, wp_lon: f64, lat: f64, lon: f64) -> GpsReading {
    let (track, _) = bearing_distance(from_lat, from_lon, wp_lat, wp_lon);
    let (n, e) = offset(from_lat, from_lon, lat, lon);
    let t = track / DEG;
    // Positive cross-track is right of the line, so the needle, which points toward the line, swings left.
    let cross = e * num::cos(t) - n * num::sin(t);
    let (_, distance) = bearing_distance(lat, lon, wp_lat, wp_lon);
    let scale = if distance < GPS_TERMINAL_WITHIN_M { GPS_TERMINAL_SCALE_M } else { GPS_ENROUTE_SCALE_M };
    GpsReading {
        desired_track_deg: track,
        cross_track_m: cross,
        needle: (-cross / scale).clamp(-1.0, 1.0),
        scale_m: scale,
        distance_m: distance,
    }
}

/// What the nav radio is showing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Vor,
    Ils,
    Gps,
}

/// A GPS direct-to: engaged at `from`, flying to `wp`. Degrees.
#[derive(Clone, Copy)]
pub struct DirectTo {
    pub from_lat: f64,
    pub from_lon: f64,
    pub wp_lat: f64,
    pub wp_lon: f64,
}

/// One radio reading, laid out for the panel. The nine numbers are:
/// valid, needle (-1..1), flag, glideslope needle, glideslope valid, false lobe, distance (m), course (degrees),
/// and the index of the station or approach that answered, into `VORS` or `APPROACHES`.
/// `flag` is 0 to, 1 from, 2 off for a VOR, and 1 when the localizer is usable for an ILS.
pub fn radio(mode: Mode, frequency_mhz: f64, obs_deg: f64, lat: f64, lon: f64, alt_m: f64, direct: DirectTo) -> [f64; 9] {
    match mode {
        Mode::Vor => match vor_on(frequency_mhz) {
            Some(station) => {
                let r = vor(station, lat, lon, alt_m, obs_deg);
                let flag = match r.flag {
                    Flag::To => 0.0,
                    Flag::From => 1.0,
                    Flag::Off => 2.0,
                };
                let n = VORS.iter().position(|v| v.ident == station.ident).unwrap_or(0) as f64;
                [1.0, r.needle, flag, 0.0, 0.0, 0.0, r.distance_m, r.radial_deg, n]
            }
            None => [0.0; 9],
        },
        Mode::Ils => match ils_on(frequency_mhz, lat, lon, alt_m) {
            Some((ap, r)) => {
                let n = APPROACHES.iter().position(|a| a.ident == ap.ident).unwrap_or(0) as f64;
                [
                    1.0,
                    r.localizer,
                    if r.localizer_valid { 1.0 } else { 0.0 },
                    r.glideslope,
                    if r.glideslope_valid { 1.0 } else { 0.0 },
                    if r.false_lobe { 1.0 } else { 0.0 },
                    r.distance_m,
                    ap.inbound_true,
                    n,
                ]
            }
            None => [0.0; 9],
        },
        Mode::Gps => {
            let r = gps(direct.from_lat, direct.from_lon, direct.wp_lat, direct.wp_lon, lat, lon);
            [1.0, r.needle, 1.0, 0.0, 0.0, 0.0, r.distance_m, r.desired_track_deg, 0.0]
        }
    }
}
