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
/// Westchester ILS runway 34, I-OJZ, on the same frequency as runway 16 (the two are reciprocal). The antenna is FAA
/// NASR's (28-day cycle of 26 November 2026, ILS_BASE); the course width is derived, the width that is 700 ft at the
/// threshold.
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
    localizer_lat: 41.07795441,
    localizer_lon: -73.71514363,
};
/// Beale ILS runway 15, I-BAB. Localizer 109.50, course width 6.00°, glide path 2.75°, threshold crossing 54 ft
/// (airport-data, FAA NASR). The antenna is FAA NASR's (cycle of 26 November 2026, ILS_BASE; it was placed 130 m
/// away, 1,000 ft past the stop end).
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
    localizer_lat: 39.11014216,
    localizer_lon: -121.42534055,
};
/// Beale ILS runway 33, I-MIZ. The antenna is FAA NASR's (cycle of 26 November 2026, ILS_BASE; it was placed 1,000 ft
/// past the stop end, 600 m from where it stands); the course width is derived, as for HPN 34.
const BAB_33: Ils = Ils {
    ident: "IMIZ",
    runway: "BAB 33",
    frequency_mhz: 109.50,
    inbound_true: 341.0,
    right_limit: 90.0,
    course_width: 2.66,
    glide_deg: 3.0,
    threshold_lat: 39.12049117,
    threshold_lon: -121.42982275,
    threshold_elev_m: 105.1 * FT,
    tch_m: 51.0 * FT,
    localizer_lat: 39.15964963,
    localizer_lon: -121.44679305,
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

/// A DME's antenna: the frequency it is paired with (MHz), its channel, where it stands.
pub struct DmeSite {
    pub ident: &'static str,
    pub frequency_mhz: f64,
    pub channel: &'static str,
    pub lat_deg: f64,
    pub lon_deg: f64,
    pub elevation_m: f64,
    /// Magnetic variation (deg, west positive) the station's radials are measured against: NASR's, as for its VOR.
    pub variation_west: f64,
    /// Where NASR (NAV_RMK) calls the DME unusable.
    pub unusable: &'static [Unusable],
}

/// A sector where a DME is unusable: radials `from` through `to` (deg magnetic, clockwise, both included), beyond
/// `beyond_nm` and below `below_ft` (MSL). An unrestricted remark has 0 and infinity.
pub struct Unusable {
    pub from: f64,
    pub to: f64,
    pub beyond_nm: f64,
    pub below_ft: f64,
}

const fn sector(from: f64, to: f64, beyond_nm: f64, below_ft: f64) -> Unusable {
    Unusable { from, to, beyond_nm, below_ft }
}
const ANY: f64 = f64::INFINITY;

impl DmeSite {
    /// Whether NASR calls the DME unusable on magnetic radial `radial` (deg), `nm` out, at `ft` MSL.
    pub fn unusable_at(&self, radial: f64, nm: f64, ft: f64) -> bool {
        let r = radial.rem_euclid(360.0);
        self.unusable.iter().any(|u| {
            let inside = if u.from <= u.to { r >= u.from && r <= u.to + 1.0 } else { r >= u.from || r <= u.to + 1.0 };
            inside && nm > u.beyond_nm && ft < u.below_ft
        })
    }
}

/// The DMEs, from FAA NASR (28-day cycle of 26 November 2026: NAV_BASE, NAV_RMK, ILS_DME). The three VOR/DMEs have
/// their DME at the VOR (Deer Park's antenna 159.3 ft high, NAV_RMK: "DME ELEV: 159.3 3RD PARTY SURVEY 30 JUN 2011");
/// Westchester's two localizers share one DME, channel 34X, between the runways (its two records give 444.2 and
/// 445.8 ft; the mean). Beale's localizers have none. Unusable sectors from NAV_RMK, verbatim:
/// - CMK: "DME UNUSBL 000-015 BYD 20 NM; 034-054 BYD 20 NM; 055-135 BYD 20 NM BLW 5000 FT; 180-200; 340-359 BYD 20 NM
///   BLW 6000 FT"
/// - DPK: "VOR/DME UNUSBL BYD 25 NM BLW 5,000 FT"; "DME UNUSBL 265-274 BYD 17 NM BLW 5,000 FT; 275-280; 281-015 BYD
///   17 NM BLW 5,000 FT"
/// - MYV: "DME UNUSBL 275-295 BYD 28 NM BLW 6000 FT"
///
/// A radial range is read as whole degrees through the end of its last ("000-015": 0.0 to 15.99...).
pub const DMES: &[DmeSite] = &[
    DmeSite {
        ident: "CMK",
        frequency_mhz: 116.60,
        channel: "113X",
        lat_deg: 41.28008941,
        lon_deg: -73.58132641,
        elevation_m: 692.8 * FT,
        variation_west: 12.0,
        unusable: &[
            sector(0.0, 15.0, 20.0, ANY),
            sector(34.0, 54.0, 20.0, ANY),
            sector(55.0, 135.0, 20.0, 5000.0),
            sector(180.0, 200.0, 0.0, ANY),
            sector(340.0, 359.0, 20.0, 6000.0),
        ],
    },
    DmeSite {
        ident: "DPK",
        frequency_mhz: 117.70,
        channel: "124X",
        lat_deg: 40.79176669,
        lon_deg: -73.30367738,
        elevation_m: 159.3 * FT,
        variation_west: 12.0,
        unusable: &[
            sector(0.0, 359.0, 25.0, 5000.0),
            sector(265.0, 274.0, 17.0, 5000.0),
            sector(275.0, 280.0, 0.0, ANY),
            sector(281.0, 15.0, 17.0, 5000.0),
        ],
    },
    DmeSite {
        ident: "MYV",
        frequency_mhz: 110.80,
        channel: "45X",
        lat_deg: 39.09864475,
        lon_deg: -121.57305752,
        elevation_m: 61.6 * FT,
        variation_west: -16.0,
        unusable: &[sector(275.0, 295.0, 28.0, 6000.0)],
    },
    DmeSite {
        ident: "IHPN",
        frequency_mhz: 109.70,
        channel: "34X",
        lat_deg: 41.07735369,
        lon_deg: -73.71357758,
        elevation_m: 445.0 * FT,
        variation_west: 13.0,
        unusable: &[],
    },
];

/// The DME paired with `frequency_mhz`, if one is tuned (within half a channel).
pub fn dme_on(frequency_mhz: f64) -> Option<&'static DmeSite> {
    DMES.iter().find(|d| (d.frequency_mhz - frequency_mhz).abs() < 0.02)
}

/// The true bearing (deg) and horizontal distance (m) from a point to a DME's or a beacon's antenna.
pub fn bearing_distance_to(lat: f64, lon: f64, to_lat: f64, to_lon: f64) -> (f64, f64) {
    bearing_distance(lat, lon, to_lat, to_lon)
}

/// A non-directional beacon: ident, frequency (kHz), where it stands, and its service volume's radius (m).
pub struct Ndb {
    pub ident: &'static str,
    pub frequency_khz: i32,
    pub lat_deg: f64,
    pub lon_deg: f64,
    pub elevation_m: f64,
    pub range_m: f64,
}

/// The NDBs in service within 40 nm of Westchester, from FAA NASR (cycle of 26 November 2026, NAV_BASE). Their
/// service volumes are AIM TBL 1-1-8's for their class: a compass locator (LOM) 15 nm, an MH beacon 25 nm (Neely is
/// both; the larger). NASR lists none within 45 nm of Beale.
pub const NDBS: &[Ndb] = &[
    Ndb { ident: "FR", frequency_khz: 407, lat_deg: 40.77651602, lon_deg: -73.48245663, elevation_m: 141.8 * FT, range_m: 15.0 * NM },
    Ndb { ident: "IS", frequency_khz: 366, lat_deg: 40.72902211, lon_deg: -73.19023211, elevation_m: 12.3 * FT, range_m: 15.0 * NM },
    Ndb { ident: "SKU", frequency_khz: 261, lat_deg: 41.52801027, lon_deg: -74.04497472, elevation_m: 520.0 * FT, range_m: 25.0 * NM },
    Ndb { ident: "SW", frequency_khz: 335, lat_deg: 41.48580136, lon_deg: -74.22802225, elevation_m: 407.7 * FT, range_m: 25.0 * NM },
];

/// Every station that identifies itself, in the order of the schema's `stations` (a host's audio reads an ident from
/// it by number): the VORs, the localizers, the beacons. Each with what it is: "vor", "ils" or "ndb".
pub fn stations() -> impl Iterator<Item = (&'static str, &'static str)> {
    VORS.iter().map(|v| (v.ident, "vor")).chain(APPROACHES.iter().map(|a| (a.ident, "ils"))).chain(NDBS.iter().map(|n| (n.ident, "ndb")))
}

/// The number of the station named `ident` in `stations`.
pub fn station(ident: &str) -> Option<usize> {
    stations().position(|(i, _)| i == ident)
}

/// The beacon on `khz` and its number in NDBS.
pub fn ndb_index(khz: i32) -> Option<(usize, &'static Ndb)> {
    NDBS.iter().enumerate().find(|(_, n)| n.frequency_khz == khz)
}

/// The beacon on `khz`, if one is tuned.
pub fn ndb_on(khz: i32) -> Option<&'static Ndb> {
    NDBS.iter().find(|n| n.frequency_khz == khz)
}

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

/// North and east offset, in metres, from one point to another, in the tangent plane at the first.
pub fn offset_from(from_lat: f64, from_lon: f64, to_lat: f64, to_lon: f64) -> (f64, f64) {
    offset(from_lat, from_lon, to_lat, to_lon)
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
