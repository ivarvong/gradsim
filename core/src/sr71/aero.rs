//! SR-71A aerodynamics: the flight-identified linear model of NASA/TP-2002-210718 (equations 21-25) as tables
//! over Mach, evaluated at each instant. Body axes, moments about the 25 % MAC reference point.
//! See `core/data/sr71/aero.txt` for every number's source.
use super::table::{Table, TableError, TableFile};
use crate::num;

pub const AERO_DATA: &str = include_str!("../../data/sr71/aero.txt");

/// Reference geometry, TP-2002-210718 p. 12 (ft converted exactly).
pub const S: f64 = 1605.0 * 0.3048 * 0.3048;
pub const CHORD: f64 = 37.7 * 0.3048;
pub const SPAN: f64 = 56.7 * 0.3048;
/// The wing reference plane is 1.2 deg nose-down from the fuselage reference line (TP-2002-210718 p. 5).
pub const WING_INCIDENCE_DEG: f64 = -1.2;
/// The linear model is identified at small angles. Beyond this the normal force's alpha term saturates
/// smoothly instead of growing without bound. CHOSEN; the manual's limits are 14 deg near the ground and
/// 8 deg supersonic, so normal flight never reaches it.
pub const ALPHA_SATURATION_DEG: f64 = 25.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Aero {
    cn0: Table,
    cn_alpha: Table,
    cn_q: Table,
    cn_de: Table,
    cm0: Table,
    cm_alpha: Table,
    cm_q: Table,
    cm_de: Table,
    ca0: Table,
    cy_beta: Table,
    cl_beta: Table,
    cn_beta: Table,
    cy_p: Table,
    cl_p: Table,
    cn_p: Table,
    cy_r: Table,
    cl_r: Table,
    cn_r: Table,
    cy_dr: Table,
    cl_dr: Table,
    cn_dr: Table,
    cl_da: Table,
    cn_da: Table,
}

/// Where the air is relative to the aircraft, in the units the derivatives use.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flow {
    pub mach: f64,
    /// Wing-reference-plane angle of attack, deg.
    pub alpha_deg: f64,
    pub beta_deg: f64,
    /// Nondimensional rates p b/2V, q c/2V, r b/2V.
    pub p_hat: f64,
    pub q_hat: f64,
    pub r_hat: f64,
}

/// Surface deflections, deg, in the report's sign conventions: elevon positive trailing edge down, aileron the
/// half-difference left minus right (positive rolls right wing down), rudder positive trailing edge left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Surfaces {
    pub elevon: f64,
    pub aileron: f64,
    pub rudder: f64,
}

/// Body-axis coefficients about the reference point. Axial force positive aft (drag-like), normal force
/// positive up.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coefficients {
    pub ca: f64,
    pub cn: f64,
    pub cy: f64,
    pub cl: f64,
    pub cm: f64,
    pub cn_yaw: f64,
}

impl Aero {
    pub fn parse(text: &str) -> Result<Aero, TableError> {
        let mut f = TableFile::parse(text)?;
        let a = Aero {
            cn0: f.take("cn0")?,
            cn_alpha: f.take("cn_alpha")?,
            cn_q: f.take("cn_q")?,
            cn_de: f.take("cn_de")?,
            cm0: f.take("cm0")?,
            cm_alpha: f.take("cm_alpha")?,
            cm_q: f.take("cm_q")?,
            cm_de: f.take("cm_de")?,
            ca0: f.take("ca0")?,
            cy_beta: f.take("cy_beta")?,
            cl_beta: f.take("cl_beta")?,
            cn_beta: f.take("cn_beta")?,
            cy_p: f.take("cy_p")?,
            cl_p: f.take("cl_p")?,
            cn_p: f.take("cn_p")?,
            cy_r: f.take("cy_r")?,
            cl_r: f.take("cl_r")?,
            cn_r: f.take("cn_r")?,
            cy_dr: f.take("cy_dr")?,
            cl_dr: f.take("cl_dr")?,
            cn_dr: f.take("cn_dr")?,
            cl_da: f.take("cl_da")?,
            cn_da: f.take("cn_da")?,
        };
        f.finish()?;
        Ok(a)
    }

    /// Static and control derivatives at a Mach number, for tests and the static-margin check.
    pub fn cm_alpha(&self, mach: f64) -> f64 {
        self.cm_alpha.at(mach)
    }
    pub fn cn_alpha(&self, mach: f64) -> f64 {
        self.cn_alpha.at(mach)
    }
    pub fn cn_beta(&self, mach: f64) -> f64 {
        self.cn_beta.at(mach)
    }

    pub fn coefficients(&self, f: &Flow, d: &Surfaces) -> Coefficients {
        let m = f.mach;
        let sat = ALPHA_SATURATION_DEG;
        let alpha_eff = sat * num::tanh(f.alpha_deg / sat);
        Coefficients {
            ca: self.ca0.at(m),
            cn: self.cn0.at(m) + self.cn_alpha.at(m) * alpha_eff + self.cn_q.at(m) * f.q_hat + self.cn_de.at(m) * d.elevon,
            cm: self.cm0.at(m) + self.cm_alpha.at(m) * alpha_eff + self.cm_q.at(m) * f.q_hat + self.cm_de.at(m) * d.elevon,
            cy: self.cy_beta.at(m) * f.beta_deg + self.cy_p.at(m) * f.p_hat + self.cy_r.at(m) * f.r_hat + self.cy_dr.at(m) * d.rudder,
            cl: self.cl_beta.at(m) * f.beta_deg
                + self.cl_p.at(m) * f.p_hat
                + self.cl_r.at(m) * f.r_hat
                + self.cl_da.at(m) * d.aileron
                + self.cl_dr.at(m) * d.rudder,
            cn_yaw: self.cn_beta.at(m) * f.beta_deg
                + self.cn_p.at(m) * f.p_hat
                + self.cn_r.at(m) * f.r_hat
                + self.cn_da.at(m) * d.aileron
                + self.cn_dr.at(m) * d.rudder,
        }
    }
}
