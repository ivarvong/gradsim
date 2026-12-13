//! The Cessna 172P's tabulated data, read from the cited text files under `core/data/c172` and validated once
//! (`sr71::table`), interpolated linearly as a pilot reads them, held at the ends.
use crate::num::Scalar;
use crate::sr71::table::{Table, TableError, TableFile};

/// `Table::linear` in any scalar. The value is the table's own (`f64`: nothing else runs). A number carrying
/// derivatives gets the slope of the segment it is in: of the segment to the right at a breakpoint, as the lookup
/// chooses it, and zero where the end values are held.
pub fn linear<T: Scalar>(table: &Table, at: T) -> T {
    let x = at.value();
    let y = table.linear(x);
    if T::PLAIN {
        return T::from_f64(y);
    }
    let mut slope = 0.0;
    let mut points = table.points();
    if let Some(mut a) = points.next() {
        if x > a.0 {
            for b in points {
                if x < b.0 {
                    slope = (b.1 - a.1) / (b.0 - a.0);
                    break;
                }
                a = b;
            }
        }
    }
    (at * slope).with_value(y)
}

pub const FLAPS_DATA: &str = include_str!("../../data/c172/flaps.txt");
pub const AIRSPEED_DATA: &str = include_str!("../../data/c172/airspeed.txt");
pub const ENGINE_DATA: &str = include_str!("../../data/c172/engine.txt");

#[derive(Clone, Debug, PartialEq)]
pub enum DataError {
    Flaps(TableError),
    Airspeed(TableError),
    Engine(TableError),
    /// The engine cannot make its rated power (a data defect).
    EngineRating,
}

/// The engine's derived and calibrated constants, and its tables (see `c172::engine`).
#[derive(Clone, Debug, PartialEq)]
pub struct EngineData {
    /// Gross IMEP over manifold pressure (dimensionless): gross IMEP = a0 MAP charge(backflow, p_exhaust, MAP)
    /// sqrt(T0 / T_inlet). DERIVED from the rating: the value that gives 160 hp at 2700 rpm, full throttle, full rich
    /// (the rating curve is drawn full rich: Lycoming 60297-30 fig. 3-5 p. 3-13), sea level standard, static (FAA TCDS
    /// 3A12).
    pub a0: f64,
    /// Factor k on the residual gas of `charge`: 1, the residual as NACA Report 108 computes it (no extra back-flow).
    pub backflow: f64,
    pub mixture_power: Table,
    pub egt_drop: Table,
    /// Breathing efficiency in the volumetric-efficiency relation. CALIBRATED: 13.7 gal/h at 160 hp, 2700 rpm, full
    /// rich, sea level (Lycoming 60297-30 fig. 3-5 p. 3-13: specific consumption 0.52 lb/(hp h) at full throttle;
    /// fig. 3-10 p. 3-18 extrapolated to 100 %). The `fit_breathing` test bisects it.
    pub breathing: f64,
    /// Throttle bore open areas, m^2. ESTIMATE and CALIBRATED (see `c172::engine`).
    pub throttle_max: f64,
    pub throttle_idle: f64,
    /// Fraction of the dynamic pressure recovered at the carburettor inlet. CHOSEN.
    pub ram_recovery: f64,
    /// Exhaust temperature rise over ambient at peak EGT and rated power, K. ESTIMATE (peak EGT about 1,400 F at
    /// cruise power, from memory).
    pub egt_peak_rise: f64,
    pub prop_chord: Table,
    /// Chord-line angle of the blade, degrees, against radius over tip radius.
    pub prop_beta_deg: Table,
}

impl EngineData {
    fn parse() -> Result<EngineData, DataError> {
        let mut f = TableFile::parse(ENGINE_DATA).map_err(DataError::Engine)?;
        let mixture_power = f.take("mixture_power").map_err(DataError::Engine)?;
        let egt_drop = f.take("egt_drop").map_err(DataError::Engine)?;
        let prop_chord = f.take("prop_chord").map_err(DataError::Engine)?;
        let prop_beta_deg = f.take("prop_beta_deg").map_err(DataError::Engine)?;
        f.finish().map_err(DataError::Engine)?;
        let e = EngineData {
            a0: 1.0,
            backflow: 1.0,
            mixture_power,
            egt_drop,
            breathing: 0.8198,
            throttle_max: 1.29e-3,
            throttle_idle: 0.24e-4,
            ram_recovery: 0.7,
            egt_peak_rise: 840.0,
            prop_chord,
            prop_beta_deg,
        };
        e.rate()
    }

    /// Set `a0` from the rating: the gross IMEP that 160 hp at 2700 rpm needs (brake MEP, friction as the engine
    /// applies it, and pumping across the open throttle), over what a0 = 1 gives at the full-throttle manifold
    /// pressure (sea level standard, static, full rich).
    pub fn rate(mut self) -> Result<EngineData, DataError> {
        use super::engine::{friction_mep, DISPLACEMENT, RATED_POWER, RATED_RPM, RPM};
        let (p0, t0) = (crate::air::P0, crate::air::T0);
        let w = RATED_RPM / RPM;
        self.a0 = 1.0;
        let (map, _) = self.manifold(w, 1.0, 0.0, p0, t0, p0);
        let bmep = RATED_POWER / (DISPLACEMENT * w / (4.0 * core::f64::consts::PI));
        let need = bmep + friction_mep(w) * crate::num::tanh(w / 2.0) + (p0 - map);
        // At full rich: Lycoming's rating curve is drawn full rich (60297-30 fig. 3-5, p. 3-13).
        let per_unit = self.gross_imep(map, p0, t0) * linear(&self.mixture_power, super::engine::FULL_RICH);
        if !(per_unit > 0.0 && need.is_finite()) {
            return Err(DataError::EngineRating);
        }
        self.a0 = need / per_unit;
        Ok(self)
    }
}

/// The trapped charge relative to an engine breathing against its own manifold pressure: the residual gas in the
/// clearance volume expands from the exhaust pressure to the manifold pressure as p V^1.3 = const and takes that much
/// of the cylinder from the fresh charge (NACA Report 108, Gage 1921, part III, assumptions 1-3; the ideal-cycle
/// relation of Heywood ch. 6 has the same form): 1 - k ((p_e / MAP)^(1/1.3) - 1) / (r - 1), with k = 1.
pub fn charge<T: Scalar>(k: f64, exhaust: T, map: T) -> T {
    use super::engine::COMPRESSION;
    T::ONE - (crate::num::pow((exhaust / map.max(1.0)).max(0.05), 1.0 / 1.3) - 1.0) * k / (COMPRESSION - 1.0)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Flaps {
    pub alpha0_shift_deg: Table,
    pub clmax_increment: Table,
    pub cd0_increment: Table,
    pub cm_increment: Table,
}

/// What the flapped section adds at a deflection.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlapIncrement {
    /// Shift of the zero-lift angle, rad (negative: more lift).
    pub alpha0: f64,
    pub cl_max: f64,
    pub cd0: f64,
    pub cm: f64,
}

impl FlapIncrement {
    pub const NONE: FlapIncrement = FlapIncrement { alpha0: 0.0, cl_max: 0.0, cd0: 0.0, cm: 0.0 };

    /// The increments of a strip whose flap covers `share` of its span: the strip is one section, so it takes the
    /// span-weighted mean of the flapped and the plain section (lift, drag and moment are linear in each; taking
    /// the maximum lift the same way is an APPROXIMATION).
    pub fn over(self, share: f64) -> FlapIncrement {
        FlapIncrement { alpha0: self.alpha0 * share, cl_max: self.cl_max * share, cd0: self.cd0 * share, cm: self.cm * share }
    }
}

impl Flaps {
    pub fn at(&self, degrees: f64) -> FlapIncrement {
        if degrees <= 0.0 {
            return FlapIncrement::NONE;
        }
        FlapIncrement {
            alpha0: crate::num::Angle::from_degrees(self.alpha0_shift_deg.linear(degrees)).radians(),
            cl_max: self.clmax_increment.linear(degrees),
            cd0: self.cd0_increment.linear(degrees),
            cm: self.cm_increment.linear(degrees),
        }
    }
}

/// The airspeed indicator's calibration: calibrated airspeed (kt) against indicated (kt), by flap setting.
#[derive(Clone, Debug, PartialEq)]
pub struct AirspeedCalibration {
    /// (flap degrees, KIAS -> KCAS) for 0, 10 and 30 degrees.
    pub tables: [(f64, Table); 3],
}

impl AirspeedCalibration {
    /// Indicated airspeed (kt) for a calibrated airspeed (kt) at a flap deflection: each table inverted by
    /// bisection (they increase monotonically), then interpolated linearly in flap deflection. Above a table's top
    /// the error at the top is held.
    pub fn indicated(&self, kcas: f64, flap_degrees: f64) -> f64 {
        let invert = |t: &Table, top: f64| {
            let top_cas = t.linear(top);
            if kcas >= top_cas {
                return kcas - top_cas + top;
            }
            let (mut lo, mut hi) = (0.0, top);
            for _ in 0..40 {
                let mid = 0.5 * (lo + hi);
                if t.linear(mid) < kcas {
                    lo = mid
                } else {
                    hi = mid
                }
            }
            0.5 * (lo + hi)
        };
        let tops = [160.0, 110.0, 85.0];
        let ias: Vec<f64> = self.tables.iter().zip(tops).map(|((_, t), top)| invert(t, top)).collect();
        let f = flap_degrees.clamp(0.0, 30.0);
        if f <= 10.0 {
            ias[0] + (ias[1] - ias[0]) * f / 10.0
        } else {
            ias[1] + (ias[2] - ias[1]) * (f - 10.0) / 20.0
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Data {
    pub flaps: Flaps,
    pub airspeed: AirspeedCalibration,
    pub engine: EngineData,
}

impl Data {
    pub fn parse() -> Result<Data, DataError> {
        let mut f = TableFile::parse(FLAPS_DATA).map_err(DataError::Flaps)?;
        let flaps = Flaps {
            alpha0_shift_deg: f.take("alpha0_shift_deg").map_err(DataError::Flaps)?,
            clmax_increment: f.take("clmax_increment").map_err(DataError::Flaps)?,
            cd0_increment: f.take("cd0_increment").map_err(DataError::Flaps)?,
            cm_increment: f.take("cm_increment").map_err(DataError::Flaps)?,
        };
        f.finish().map_err(DataError::Flaps)?;
        let mut a = TableFile::parse(AIRSPEED_DATA).map_err(DataError::Airspeed)?;
        let airspeed = AirspeedCalibration {
            tables: [
                (0.0, a.take("flaps_0").map_err(DataError::Airspeed)?),
                (10.0, a.take("flaps_10").map_err(DataError::Airspeed)?),
                (30.0, a.take("flaps_30").map_err(DataError::Airspeed)?),
            ],
        };
        a.finish().map_err(DataError::Airspeed)?;
        Ok(Data { flaps, airspeed, engine: EngineData::parse()? })
    }
}
