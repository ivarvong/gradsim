//! The air the aircraft flies through, when a scenario gives the day's weather (`wx` directives): a column of real
//! air (`column`), continuous turbulence as a spatial field (`turbulence`), thermals (`thermals`), microbursts
//! (`microburst`), and the air data that follow from them (`airdata`).
//!
//! # How it enters the flight
//!
//! Through the world, nowhere else. `earth::AirModel::Weather` holds a `Weather`; the Earth's `Env::atmosphere`
//! answers density and speed of sound from the column, and `Env::wind` answers the sum of the mean wind, the
//! turbulence, the thermals and the microbursts at the point and time asked. A vehicle that already reads the air
//! through `Env` (the C172 does: `c172::C172::flow`, the engine, the pitot-static system) flies in it unchanged.
//!
//! Every part is a pure function of (time, position): no state is advanced per tick, so a replay, a fork, a changed
//! frame rate or an integrator's intermediate stages all see the same air, and the whole field differentiates in
//! the scalar it is asked in (exact gradients through the weather).
//!
//! # The narrow interface for the aerodynamic model (for `c172::flow` and its successors)
//!
//! The field varies over the airframe. Today `c172::flow` samples `Env::wind` at the centre of mass (and one metre
//! above it, for the vertical shear), and takes the span-wise gradients from its own Dryden filters (`Gust::gradient`,
//! zero when the scenario has no `turbulence` line). To feel rolling and yawing gusts from this field it should
//! sample `env.wind` at points on the airframe instead. `span_gradient` does that in one call: it returns the
//! gradients dw/dy, dw/dx and dv/dx in levelled body axes (the three numbers `Flow::gust_gradient` already carries),
//! by central differences of `Env::wind` over the span and the length. Nothing else has to change, and with no `wx`
//! directive it returns zeros (calm or steady wind has no such gradients), so existing flights are untouched.
//!
//! # The default
//!
//! No `wx` directive: `AirModel::Msl` as before, bit for bit. Every sealed flight and fingerprint is unchanged.
pub mod airdata;
pub mod column;
pub mod microburst;
pub mod moist;
pub mod scenario;
pub mod surface;
pub mod terrain_flow;
pub mod thermals;
pub mod turbulence;

use crate::env::{Env, Geodetic};
use crate::frames::{v, Body, Inertial, Rot, V};
use crate::num::{self, Scalar};
use crate::time::Time;
pub use column::{Column, Level};
pub use scenario::{parse_scenario, Weather as WeatherSpec};

/// The day's weather as the world holds it.
#[derive(Clone, Debug, PartialEq)]
pub struct Weather {
    pub column: Column,
    pub turbulence: Option<turbulence::Field>,
    pub thermals: Option<thermals::Thermals>,
    pub microbursts: Vec<microburst::Microburst>,
    /// The flow over the terrain around the start, if asked for (`wx terrain`).
    pub terrain: Option<terrain_flow::TerrainFlow>,
    /// Latitude and longitude of the origin of the local north-east coordinates (radians), and metres per radian
    /// north and east there.
    origin: [f64; 4],
    /// The UTC time at the flight's tick zero, seconds since 1970 (for the sun's heating), if given.
    pub utc: Option<f64>,
}

impl Weather {
    pub fn new(column: Column) -> Weather {
        Weather {
            column,
            turbulence: None,
            thermals: None,
            microbursts: Vec::new(),
            terrain: None,
            origin: [0.0, 0.0, 0.0, 0.0],
            utc: None,
        }
    }

    /// The same weather with its local coordinates centred at `at` (the flight's anchor).
    pub fn anchored(mut self, at: Geodetic) -> Weather {
        let (lat, lon) = (at.lat().radians(), at.lon().radians());
        // Meridian and prime-vertical radii of curvature on WGS84.
        let (a, e2) = (6_378_137.0, 6.694_379_990_14e-3);
        let s = num::sin(lat);
        let w = num::sqrt(1.0 - e2 * s * s);
        let m = a * (1.0 - e2) / (w * w * w);
        let n = a / w * num::cos(lat);
        self.origin = [lat, lon, m, n];
        self
    }

    /// Latitude and longitude of the origin, radians.
    pub fn origin(&self) -> (f64, f64) {
        (self.origin[0], self.origin[1])
    }

    /// The same weather with the flow over `terrain` around the origin: linear mountain-wave theory for the mean wind
    /// and the stability of the lowest 3 km above the station (`terrain_flow`).
    pub fn with_terrain(mut self, terrain: &crate::terrain::Terrain) -> Weather {
        let (wind, nbv) = self.layer_wind_and_stability(3000.0);
        let (lat0, lon0, m, n) = (self.origin[0], self.origin[1], self.origin[2], self.origin[3]);
        let height = |north: f64, east: f64| {
            let deg = 180.0 / core::f64::consts::PI;
            let (lat, lon) = ((lat0 + north / m) * deg, (lon0 + east / n) * deg);
            let g = terrain.ground(lat, lon);
            g.height - g.geoid
        };
        self.terrain = Some(terrain_flow::TerrainFlow::solve(height, wind, nbv));
        self
    }

    /// The mean wind (north, east, m/s) and the buoyancy frequency (1/s, 0 when not stable) of the layer `depth` m deep
    /// above the station: N^2 = g / theta_v d theta_v / dz from the virtual potential temperature at its top and bottom.
    pub fn layer_wind_and_stability(&self, depth: f64) -> ([f64; 2], f64) {
        let c = &self.column;
        let z0 = c.elevation;
        let mut wind = [0.0, 0.0];
        let steps = 12;
        for i in 0..steps {
            let agl = (i as f64 + 0.5) * depth / steps as f64;
            let w = c.wind(z0 + agl, agl);
            wind[0] += w[0] / steps as f64;
            wind[1] += w[1] / steps as f64;
        }
        let theta = |z: f64| {
            let s = c.sample(z);
            s.virtual_temperature * num::pow(100_000.0 / s.pressure, 0.2857)
        };
        let (a, b) = (theta(z0 + 50.0), theta(z0 + depth));
        let n2 = 9.806_65 / (0.5 * (a + b)) * (b - a) / (depth - 50.0);
        (wind, if n2 > 0.0 { num::sqrt(n2) } else { 0.0 })
    }

    /// Local north and east (m) of a latitude and longitude (radians, in the scalar).
    pub fn local<T: Scalar>(&self, lat: T, lon: T) -> [T; 2] {
        [(lat - self.origin[0]) * self.origin[2], (lon - self.origin[1]) * self.origin[3]]
    }

    /// The velocity of the air (north, east, down; m/s) at local `north`, `east`, `msl` m above mean sea level and
    /// `agl` above the ground, `t` seconds into the flight.
    pub fn wind<T: Scalar>(&self, t: f64, north: T, east: T, msl: T, agl: T) -> [T; 3] {
        let mean = self.column.wind(msl, agl);
        let mut out = [mean[0], mean[1], T::ZERO];
        if let Some(f) = &self.turbulence {
            let g = f.at(t, north, east, agl, mean);
            for i in 0..3 {
                out[i] += g[i];
            }
        }
        if let Some(th) = &self.thermals {
            out[2] -= th.at(t, north, east, agl);
        }
        if let Some(tf) = &self.terrain {
            let w = tf.at(north, east, msl);
            out[0] += w[0];
            out[1] += w[1];
            out[2] -= w[2];
        }
        for m in &self.microbursts {
            let w = m.at(t, north, east, agl);
            out[0] += w[0];
            out[1] += w[1];
            out[2] -= w[2];
        }
        out
    }
}

/// The span-wise gust gradients a strip model applies (`c172::Flow::gust_gradient`): dw/dy, dw/dx, dv/dx (1/s), in
/// body axes levelled to the horizon, by central differences of the world's wind over `span` (across) and `length`
/// (along). Zero in calm or steady air.
pub fn span_gradient<E: Env>(env: &E, t: Time, pos: V<Inertial>, att: &Rot<Body, Inertial>, span: f64, length: f64) -> [f64; 3] {
    let local = env.locate(t, pos);
    let nose = local.ned.inverse().apply(att.apply(v(1.0, 0.0, 0.0)));
    let heading = num::atan2(nose.y, nose.x);
    let (s, c) = (num::sin(heading), num::cos(heading));
    // Levelled body axes in the world: x along the heading, y to the right, z down.
    let ex = local.ned.apply(v(c, s, 0.0));
    let ey = local.ned.apply(v(-s, c, 0.0));
    let to_levelled = |w: V<Inertial>| {
        let n = local.ned.inverse().apply(w);
        [c * n.x + s * n.y, -s * n.x + c * n.y, n.z]
    };
    let at = |d: V<Inertial>| to_levelled(env.wind(t, pos + d));
    let (r, l) = (at(ey * (span / 2.0)), at(ey * (-span / 2.0)));
    let (f, b) = (at(ex * (length / 2.0)), at(ex * (-length / 2.0)));
    [(r[2] - l[2]) / span, (f[2] - b[2]) / length, (f[1] - b[1]) / length]
}
