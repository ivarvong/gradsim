//! The radios beyond the nav receivers: a DME, the ADF, the marker beacon receiver, and the transponder with its
//! altitude encoder. Original code; the stations are FAA NASR's (`crate::nav`: `DMES`, `NDBS`).
//!
//! DME (the kind of panel DME a 1981 172 was often fitted with): it ranges on the DME paired with the frequency tuned
//! on NAV 1 or NAV 2, or holds the channel it had (`dme_source`). It reads the slant range, the line from the aircraft
//! to the antenna (AIM 1-1-7: "Distance information received from DME equipment is SLANT RANGE distance and not actual
//! horizontal distance"). Its ground speed is the rate the slant range closes, smoothed, so it is the aircraft's ground
//! speed only flying straight to or from the station and reads low abeam it; the time to the station is the range
//! over that speed. It finds a station within radio line of sight and 199 nm (AIM 1-1-7: "Reliable signals may be
//! received at distances up to 199 NM at line-of-sight altitude") and searches `LOCK_TIME` to lock after a channel
//! change or a loss of signal, showing dashes meanwhile (Bendix/King KN 63 installation manual 006-00176-0004 rev 4,
//! table 1-1: "Search Time 1.0 second nominal"; 3.1: "When the KN 63 is in search mode, dashes are displayed"). A lost
//! signal is bridged for `MEMORY` (table 1-1: "Memory Time 11 to 15 seconds"): the last reading held, no ident heard
//! (the manual does not say what memory shows; holding it is the inference), then the search. Where NASR (NAV_RMK)
//! calls a DME unusable, no reply is received: FAA Order 8200.1D ch. 5 defines unusable as "unsafe or unreliable for
//! navigation" and its DME tolerance is "Solid stable DME lock-on"; which way a given station fails it (unlocks, a
//! wrong distance, a garbled ident) NASR does not say, so the model takes the unlock, the one a receiver shows.
//!
//! ADF: in ADF mode the needle points at the tuned beacon, relative to the nose, slewing at `ADF_SLEW`, with its
//! errors (`adf_error`: the quadrantal error and, when the world keeps the time, the night effect); in ANT mode (aural
//! only) it parks at 90 degrees; without a signal or power it stays where it was. A beacon is received inside its
//! service volume (AIM TBL 1-1-8; real receivers often hear farther). Not modelled: thunderstorms (CASA, Operational
//! Notes on NDB and ADF, 4.4: the needle "may indicate the direction of the storm"; the world has no lightning),
//! mountain effect (4.3: "Bearing indications are found to change rapidly until the affected area is passed"; no
//! magnitude published), shoreline refraction (no primary source for its size found), and dip error in a bank (US Army
//! FM 3-04.240 7-22: "The ADF bearings should be considered accurate only when the aircraft is in level flight"; no
//! magnitude).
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
const DEG: f64 = core::f64::consts::PI / 180.0;
const NM: f64 = 1852.0;

/// The DME's reach, m (AIM 1-1-7).
pub const DME_RANGE: f64 = 199.0 * NM;
/// A ground station's antenna height above its site, m. ESTIMATE (as `avionics::VOR_ANTENNA`).
pub const ANTENNA: f64 = 5.0;
/// Seconds from a channel change, or a return of the signal after memory, to a reading (KN 63: "Search Time 1.0
/// second nominal").
pub const LOCK_TIME: f64 = 1.0;
/// Seconds a locked DME holds its reading through a loss of signal (KN 63: "Memory Time 11 to 15 seconds"; the mean).
/// While it does, `Radios::dme_lock` counts up from -MEMORY to 0.
pub const MEMORY: f64 = 13.0;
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
/// The ADF's quadrantal error after the loop's calibration, deg at the 45 deg points. ESTIMATE: no primary source
/// gives its size (texts say only that it peaks at 45, 135, 225 and 315 deg relative); within the ground facility's
/// approach tolerance of +-5 deg (FAA Order 8200.1D 12.6).
pub const QUADRANTAL: f64 = 3.0;
/// The night effect's distances over land (ICAO Annex 10 vol. I, attachment C, 6.3.4): kHz; km where the ground wave
/// exceeds the sky wave by 10 dB (b); km where they are equal (a).
pub const NIGHT_TABLE: [(f64, f64, f64); 3] = [(200.0, 300.0, 500.0), (300.0, 230.0, 390.0), (400.0, 200.0, 310.0)];
/// The Sun's elevation (deg) where the night effect begins before sunset (and ends after sunrise): an hour's descent
/// at these latitudes (CASA, Operational Notes on NDB and ADF, 4.1: "more pronounced within an hour of sunrise or
/// sunset"). CHOSEN.
pub const NIGHT_SUN: f64 = 5.0;
/// How much weaker the night effect is in full darkness (the Sun 12 deg down and lower) than at twilight. CHOSEN.
pub const TWILIGHT_PEAK: f64 = 0.4;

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
    let (to, d) = nav::bearing_distance_to(at.lat, at.lon, site.lat_deg, site.lon_deg);
    let dz = at.altitude - (site.elevation_m + ANTENNA);
    // NASR's unusable sectors: no reply received there (the radial is the bearing from the station, magnetic).
    let radial = to + 180.0 + site.variation_west;
    let unusable = site.unusable_at(radial, d / NM, at.altitude / FT);
    (d <= DME_RANGE.min(line_of_sight(at.height, ANTENNA)) && !unusable).then(|| num::sqrt(d * d + dz * dz))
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

/// What the ADF's needle shows for a beacon at relative bearing `relative` (deg) and `distance` (m), at flight time
/// `t` (s), the Sun `sun` (rad above the horizon, if the world knows the time): the bearing plus its errors.
/// - Quadrantal: the airframe re-radiates the signal, bending the bearing toward the fore-and-aft and athwartships
///   axes, most at the four 45 deg points: QUADRANTAL x sin(2 x relative), what remains after the loop's calibration.
/// - Night effect: from shortly before sunset to after sunrise the sky wave reflected from the ionosphere arrives
///   with the ground wave, out of phase, and the needle wanders (Annex 10 vol. I att. C 6.2.3.5). The sky wave's
///   amplitude over the ground wave's, r, is ICAO's table (`NIGHT_TABLE`, interpolated in frequency) carried in
///   decibels linearly in distance from its two rows, and down to the beacon (an extrapolation: the table starts at
///   200 km); two waves of amplitude 1 and r in quadrature turn the bearing at most asin(r). Within these beacons'
///   25 nm that is 3 to 5 deg (CASA 4.1: locators "virtually unaffected by night effect"). It swings as a sum of
///   slow incommensurate terms whose phases are the beacon's own (`index`), so a flight is the same every time, and
///   is strongest around twilight (`night_weight`).
pub fn adf_error(relative: f64, distance: f64, khz: f64, sun: Option<f64>, t: f64, index: usize) -> f64 {
    let quadrantal = QUADRANTAL * num::sin(2.0 * relative * DEG);
    let night = sun.map_or(0.0, |e| {
        let dark = night_weight(e / DEG);
        let far = sky_wave(khz, distance);
        let k = index as f64;
        let wander = 0.5 * num::sin(t * 2.0 * core::f64::consts::PI / 23.0 + 1.7 * k)
            + 0.3 * num::sin(t * 2.0 * core::f64::consts::PI / 9.1 + 0.6 + 2.3 * k)
            + 0.2 * num::sin(t * 2.0 * core::f64::consts::PI / 3.7 + 1.1 + 0.9 * k);
        dark * num::asin(far.min(1.0)) / DEG * wander
    });
    quadrantal + night
}

/// The night sky wave's amplitude over the ground wave's, from `NIGHT_TABLE`, at `distance` m on `khz`.
pub fn sky_wave(khz: f64, distance: f64) -> f64 {
    let t = &NIGHT_TABLE;
    let i = if khz < t[1].0 { 0 } else { 1 };
    let f = ((khz - t[i].0) / (t[i + 1].0 - t[i].0)).clamp(0.0, 1.0);
    let ten = t[i].1 + f * (t[i + 1].1 - t[i].1);
    let equal = t[i].2 + f * (t[i + 1].2 - t[i].2);
    let db = -10.0 + 10.0 * (distance / 1000.0 - ten) / (equal - ten);
    num::exp(db.min(0.0) / 20.0 * core::f64::consts::LN_10)
}

/// How much of the night effect acts with the Sun `elevation` deg above the horizon: none above NIGHT_SUN, rising
/// to all of it at the horizon, all of it to 6 deg down, then TWILIGHT_PEAK's share less by 12 deg down.
fn night_weight(elevation: f64) -> f64 {
    if elevation >= NIGHT_SUN {
        0.0
    } else if elevation >= 0.0 {
        1.0 - elevation / NIGHT_SUN
    } else {
        1.0 - TWILIGHT_PEAK * ((-elevation - 6.0) / 6.0).clamp(0.0, 1.0)
    }
}

/// The radios after a tick of `dt` s at flight time `t` (s), the aircraft at `at` heading `heading` (deg true), the
/// Sun at `sun` (rad, if known).
#[allow(clippy::too_many_arguments)]
pub fn advance(r: &Radios, panel: &Panel, power: &Power, at: &Position, heading: f64, sun: Option<f64>, t: f64, dt: f64) -> Radios {
    let spi = (r.spi - dt).max(0.0);
    // ADF: toward the beacon (with its errors), or parked; still without a signal or power.
    let mode = panel.get(id::ADF_MODE);
    let target = match (power.adf, mode) {
        (true, ADF_ADF) => beacon(panel, at).zip(nav::ndb_index(panel.get(id::ADF_FREQUENCY))).map(|(b, (i, ndb))| {
            let rel = wrap_signed(b - heading);
            let (_, d) = nav::bearing_distance_to(at.lat, at.lon, ndb.lat_deg, ndb.lon_deg);
            wrap_signed(rel + adf_error(rel, d, ndb.frequency_khz as f64, sun, t, i))
        }),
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
    let same = channel == r.dme_channel && r.dme_range > 0.0;
    let Some(range) = power.dme.then(|| slant_range(channel, at)).flatten() else {
        // Lost on the same channel, powered: a locked receiver holds its reading for MEMORY s, then searches.
        let held = if r.dme_lock < 0.0 { r.dme_lock + dt } else { -MEMORY + dt };
        if power.dme && same && (r.dme_lock >= LOCK_TIME || r.dme_lock < 0.0) && held < 0.0 {
            return Radios { dme_lock: held, spi, adf_needle, ..*r };
        }
        return Radios { dme_channel: channel, dme_range: 0.0, dme_speed: 0.0, dme_lock: 0.0, spi, adf_needle };
    };
    // A changed channel searches again; a signal back within the memory carries on where it was.
    let memory = same && r.dme_lock < 0.0;
    let lock = if memory {
        LOCK_TIME
    } else if same {
        r.dme_lock + dt
    } else {
        0.0
    };
    let speed = if memory {
        r.dme_speed
    } else if lock > 0.0 && dt > 0.0 {
        let closure = (r.dme_range - range) / dt;
        r.dme_speed + (closure - r.dme_speed) * (dt / SPEED_TAU).min(1.0)
    } else {
        0.0
    };
    Radios { dme_channel: channel, dme_range: range, dme_speed: speed, dme_lock: lock, spi, adf_needle }
}

/// The DME's display.
pub fn dme(r: &Radios) -> Dme {
    if (r.dme_lock >= 0.0 && r.dme_lock < LOCK_TIME) || r.dme_range <= 0.0 {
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

/// What the audio panel puts in the headset: for NAV 1, NAV 2, the ADF and the DME, the station heard (its number in
/// `nav::stations` plus one; 0: silent), and the marker receiver (0 silent, 1 outer, 2 middle, 3 inner, 4 TEST). A
/// source is heard when its button is selected (`audio`: 4 NAV 1, 8 NAV 2, 16 ADF, 32 DME, 64 MKR), the audio panel has
/// power and the radio receives a station: a VOR or localizer not flagged, a beacon in range (any ADF mode but OFF),
/// a DME locked. A host keys each station's Morse ident from this (web/sound.js); nothing here keys it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Audio {
    pub nav: [u32; 2],
    pub adf: u32,
    pub dme: u32,
    pub marker: u32,
}

/// The audio panel's selection bits.
pub const AUDIO_NAV1: i32 = 4;
pub const AUDIO_NAV2: i32 = 8;
pub const AUDIO_ADF: i32 = 16;
pub const AUDIO_DME: i32 = 32;
pub const AUDIO_MKR: i32 = 64;

/// The headset's sources (`Audio`), from the receivers as they are now.
pub fn audio(r: &Radios, panel: &Panel, power: &Power, nav: &[super::avionics::Receiver; 2], at: &Position) -> Audio {
    if !power.audio {
        return Audio::default();
    }
    let bits = panel.get(id::AUDIO);
    let number = |ident: &str| nav::station(ident).map_or(0, |i| i as u32 + 1);
    let heard = |k: usize| {
        let mhz = panel.get(if k == 0 { id::NAV1_ACTIVE } else { id::NAV2_ACTIVE }) as f64 / 1000.0;
        if nav[k].flag == 2 {
            0
        } else if nav[k].localizer {
            nav::ils_on(mhz, at.lat, at.lon, at.altitude).map_or(0, |(ap, _)| number(ap.ident))
        } else {
            nav::vor_on(mhz).map_or(0, |v| number(v.ident))
        }
    };
    let on = |bit: i32| bits & bit != 0;
    let adf = if power.adf && panel.get(id::ADF_MODE) != ADF_OFF && beacon(panel, at).is_some() {
        nav::ndb_on(panel.get(id::ADF_FREQUENCY)).map_or(0, |n| number(n.ident))
    } else {
        0
    };
    let dme = if dme(r).valid && r.dme_lock >= 0.0 { nav::dme_on(r.dme_channel).map_or(0, |d| number(d.ident)) } else { 0 };
    let marker = if panel.get(id::MARKER) == MARKER_TEST { 4 } else { 0 };
    Audio {
        nav: [if on(AUDIO_NAV1) { heard(0) } else { 0 }, if on(AUDIO_NAV2) { heard(1) } else { 0 }],
        adf: if on(AUDIO_ADF) { adf } else { 0 },
        dme: if on(AUDIO_DME) { dme } else { 0 },
        marker: if on(AUDIO_MKR) { marker } else { 0 },
    }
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
