//! The radios beyond the nav receivers: a DME, the ADF, the marker beacon receiver, and the transponder with its
//! altitude encoder. Original code; the stations are FAA NASR's (`crate::nav`: `DMES`, `NDBS`).
//!
//! DME (the kind of panel DME a 1981 172 was often fitted with): it ranges on the DME paired with the frequency tuned
//! on NAV 1 or NAV 2, or holds the channel it had (`dme_source`). It reads the slant range, the line from the aircraft
//! to the antenna (AIM 1-1-7: "Distance information received from DME equipment is SLANT RANGE distance and not actual
//! horizontal distance"). Its ground speed is the rate the slant range closes, smoothed, so it is the aircraft's ground
//! speed only flying straight to or from the station and reads low abeam it; the time to the station is the range
//! over that speed. It finds a station within radio line of sight and 199 nm (AIM 1-1-7: "Reliable signals may be
//! received at distances up to 199 NM at line-of-sight altitude") and needs `LOCK_TIME` to lock after a channel change
//! or a loss of signal (ESTIMATE). The sectors NASR marks unusable are not modelled: "unusable" there does not say
//! what a receiver shows.
//!
//! ADF: in ADF mode the needle points at the tuned beacon, relative to the nose, slewing at `ADF_SLEW`; in ANT mode
//! (aural only) it parks at 90 degrees; without a signal or power it stays where it was. A beacon is received inside
//! its service volume (AIM TBL 1-1-8; real receivers often hear farther). None of the ADF's errors (night effect,
//! terrain and shoreline bending, the quadrantal error) are modelled.
//!
//! Marker beacons: NASR lists none at Westchester or Beale, so the three lamps light only on TEST (`marker` 2).
//!
//! Transponder: OFF, SBY (warm, silent), ON (mode A: the code), ALT (mode C: the code and the pressure altitude), TST
//! (the reply lamp lights). The encoder reports the pressure altitude from the static source, referenced to 29.92 in.
//! Hg whatever the altimeter is set to, "in 100-ft increments" (ICAO Annex 10 vol. IV, 3.1.1.7.12.2.3; AIM 4-1-20),
//! each code centred on its hundred, so the report changes 50 ft either side of it (the Annex's code table: "950 to
//! 1 050" is 1,000 ft). A blocked static port freezes it with the altimeter; the alternate source moves it with the
//! altimeter. IDENT sends the special position pulse for `SPI_TIME` and lights the reply lamp meanwhile. There is no
//! radar in the world, so the lamp does not flicker with interrogations.
use super::avionics::{line_of_sight, Position};
use super::panel::{id, Panel};
use crate::nav;
use crate::num;

const FT: f64 = 0.3048;
const NM: f64 = 1852.0;

/// The DME's reach, m (AIM 1-1-7).
pub const DME_RANGE: f64 = 199.0 * NM;
/// A ground station's antenna height above its site, m. ESTIMATE (as `avionics::VOR_ANTENNA`).
pub const ANTENNA: f64 = 5.0;
/// Seconds from a channel change, or a return of the signal, to a reading. ESTIMATE (a search through the range gates).
pub const LOCK_TIME: f64 = 1.5;
/// The ground speed's smoothing, s. ESTIMATE.
pub const SPEED_TAU: f64 = 3.0;
/// The DME's sources (`dme_source`).
pub const DME_NAV1: i32 = 0;
pub const DME_HOLD: i32 = 1;
pub const DME_NAV2: i32 = 2;

/// ADF modes (`adf_mode`).
pub const ADF_OFF: i32 = 0;
pub const ADF_ADF: i32 = 1;
pub const ADF_ANT: i32 = 2;
pub const ADF_BFO: i32 = 3;
/// The ADF needle's slew rate, deg/s, and where ANT parks it, deg. CHOSEN.
pub const ADF_SLEW: f64 = 90.0;
pub const ADF_PARK: f64 = 90.0;

/// Marker receiver: TEST (`marker` 2) lights all three lamps.
pub const MARKER_TEST: i32 = 2;

/// Transponder modes (`transponder_mode`).
pub const XPDR_OFF: i32 = 0;
pub const XPDR_SBY: i32 = 1;
pub const XPDR_ON: i32 = 2;
pub const XPDR_ALT: i32 = 3;
pub const XPDR_TST: i32 = 4;
/// How long IDENT's special position pulse lasts, s: ICAO Annex 10 vol. IV, 3.1.1.7.13, "for a period of between 15
/// and 30 seconds"; 18 s is the same Annex's Mode S IDENT timer (3.1.2.6.10.1.3, table 3-9: 18 s +-1).
pub const SPI_TIME: f64 = 18.0;
/// The encoder's range, ft (the Annex's code table: -1,000 to 126,700).
pub const ENCODER_RANGE: (f64, f64) = (-1_000.0, 126_700.0);

/// The radios' state: all zero at a start.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Radios {
    /// The channel the DME ranges on and holds (MHz; 0: none).
    pub dme_channel: f64,
    /// The last slant range (m; 0: none), the smoothed closure rate (m/s, positive closing) and the seconds locked.
    pub dme_range: f64,
    pub dme_speed: f64,
    pub dme_lock: f64,
    /// Seconds of IDENT's special position pulse left.
    pub spi: f64,
    /// The ADF needle, deg relative to the nose (clockwise).
    pub adf_needle: f64,
}

impl Radios {
    pub const WORDS: usize = 6;
    pub fn words(&self) -> [u64; Self::WORDS] {
        [self.dme_channel, self.dme_range, self.dme_speed, self.dme_lock, self.spi, self.adf_needle].map(f64::to_bits)
    }
    pub fn from_words(w: &[u64; Self::WORDS]) -> Radios {
        let f = w.map(f64::from_bits);
        Radios { dme_channel: f[0], dme_range: f[1], dme_speed: f[2], dme_lock: f[3], spi: f[4], adf_needle: f[5] }
    }
}

/// What the DME shows.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Dme {
    /// Locked on a station; slant range (nm), ground speed (kt, closing positive) and minutes to the station (0 when
    /// not closing).
    pub valid: bool,
    pub range_nm: f64,
    pub speed_kt: f64,
    pub minutes: f64,
}

/// What the ADF and the marker receiver show.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Adf {
    /// The needle (deg relative to the nose), the bearing it reads on the card (deg), a beacon received.
    pub needle: f64,
    pub bearing: f64,
    pub signal: bool,
    /// The marker lamps: outer (blue), middle (amber), inner (white).
    pub markers: [bool; 3],
}

/// What the transponder sends and shows.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Transponder {
    /// Replying (ON or ALT, powered, working), the code, the special position pulse, the reply lamp.
    pub replying: bool,
    pub code: i32,
    pub ident: bool,
    pub lamp: bool,
    /// Mode C: the pressure altitude reported (ft, a multiple of 100) and whether it is sent.
    pub altitude_ft: f64,
    pub altitude_valid: bool,
}

/// Which radios have power and work: the DME, the ADF, the audio panel (marker receiver).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Power {
    pub dme: bool,
    pub adf: bool,
    pub audio: bool,
}

/// The slant range from `at` to the DME paired with `mhz` (m), if it is in reach.
pub fn slant_range(mhz: f64, at: &Position) -> Option<f64> {
    let site = nav::dme_on(mhz)?;
    let (_, d) = nav::bearing_distance_to(at.lat, at.lon, site.lat_deg, site.lon_deg);
    let dz = at.altitude - (site.elevation_m + ANTENNA);
    (d <= DME_RANGE.min(line_of_sight(at.height, ANTENNA))).then(|| num::sqrt(d * d + dz * dz))
}

/// The beacon tuned on the ADF and its true bearing from `at` (deg), if it is received.
pub fn beacon(panel: &Panel, at: &Position) -> Option<f64> {
    let ndb = nav::ndb_on(panel.get(id::ADF_FREQUENCY))?;
    let (bearing, d) = nav::bearing_distance_to(at.lat, at.lon, ndb.lat_deg, ndb.lon_deg);
    (d <= ndb.range_m.min(line_of_sight(at.height, ANTENNA))).then_some(bearing)
}

fn wrap_signed(d: f64) -> f64 {
    let w = d.rem_euclid(360.0);
    if w > 180.0 {
        w - 360.0
    } else {
        w
    }
}

/// The radios after a tick of `dt` s, the aircraft at `at` heading `heading` (deg true).
pub fn advance(r: &Radios, panel: &Panel, power: &Power, at: &Position, heading: f64, dt: f64) -> Radios {
    let spi = (r.spi - dt).max(0.0);
    // ADF: toward the beacon, or parked; still without a signal or power.
    let mode = panel.get(id::ADF_MODE);
    let target = match (power.adf, mode) {
        (true, ADF_ADF) => beacon(panel, at).map(|b| wrap_signed(b - heading)),
        (true, ADF_ANT) => Some(ADF_PARK),
        _ => None,
    };
    let adf_needle = target.map_or(r.adf_needle, |t| {
        let off = wrap_signed(t - r.adf_needle);
        wrap_signed(r.adf_needle + off.clamp(-ADF_SLEW * dt, ADF_SLEW * dt))
    });
    // DME: the channel of its source, or the one it holds.
    let channel = match panel.get(id::DME_SOURCE) {
        DME_NAV1 => panel.get(id::NAV1_ACTIVE) as f64 / 1000.0,
        DME_NAV2 => panel.get(id::NAV2_ACTIVE) as f64 / 1000.0,
        _ => r.dme_channel,
    };
    let Some(range) = power.dme.then(|| slant_range(channel, at)).flatten() else {
        return Radios { dme_channel: channel, dme_range: 0.0, dme_speed: 0.0, dme_lock: 0.0, spi, adf_needle };
    };
    // A changed channel searches again.
    let lock = if channel == r.dme_channel && r.dme_range > 0.0 { r.dme_lock + dt } else { 0.0 };
    let speed = if lock > 0.0 && dt > 0.0 {
        let closure = (r.dme_range - range) / dt;
        r.dme_speed + (closure - r.dme_speed) * (dt / SPEED_TAU).min(1.0)
    } else {
        0.0
    };
    Radios { dme_channel: channel, dme_range: range, dme_speed: speed, dme_lock: lock, spi, adf_needle }
}

/// The DME's display.
pub fn dme(r: &Radios) -> Dme {
    if r.dme_lock < LOCK_TIME || r.dme_range <= 0.0 {
        return Dme::default();
    }
    let speed_kt = r.dme_speed / NM * 3600.0;
    let minutes = if r.dme_speed > 0.5 { r.dme_range / r.dme_speed / 60.0 } else { 0.0 };
    Dme { valid: true, range_nm: r.dme_range / NM, speed_kt, minutes }
}

/// The ADF's needle and card, and the marker lamps.
pub fn adf(r: &Radios, panel: &Panel, power: &Power, at: &Position) -> Adf {
    let signal = power.adf && panel.get(id::ADF_MODE) != ADF_OFF && beacon(panel, at).is_some();
    let lit = power.audio && panel.get(id::MARKER) == MARKER_TEST;
    Adf { needle: r.adf_needle, bearing: (panel.get(id::ADF_CARD) as f64 + r.adf_needle).rem_euclid(360.0), signal, markers: [lit; 3] }
}

/// The encoder's report for a pressure altitude of `ft`: the nearest hundred.
pub fn encode(ft: f64) -> f64 {
    (ft / 100.0 + 0.5).floor() * 100.0
}

/// The transponder as the panel sets it: `powered` (avionics bus, breaker, not failed), the encoder working, the
/// static source's pressure altitude (m).
pub fn transponder(r: &Radios, panel: &Panel, powered: bool, encoder: bool, pressure_altitude: f64) -> Transponder {
    let mode = panel.get(id::TRANSPONDER_MODE);
    let code = panel.get(id::TRANSPONDER_CODE);
    if !powered || mode == XPDR_OFF {
        return Transponder { code, ..Transponder::default() };
    }
    let replying = mode == XPDR_ON || mode == XPDR_ALT;
    let ident = replying && r.spi > 0.0;
    let ft = encode(pressure_altitude / FT);
    let altitude_valid = mode == XPDR_ALT && encoder && (ENCODER_RANGE.0..=ENCODER_RANGE.1).contains(&ft);
    Transponder {
        replying,
        code,
        ident,
        lamp: ident || mode == XPDR_TST,
        altitude_ft: if altitude_valid { ft } else { 0.0 },
        altitude_valid,
    }
}
