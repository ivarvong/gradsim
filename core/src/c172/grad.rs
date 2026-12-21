//! Exact derivatives of the C172's step: the same step the simulator flies, run on dual numbers
//! (`simkernel::dual`), so the derivative is of the arithmetic that ran, with no step size and no truncation.
//!
//! What is differentiated. One tick is the kernel's fourth-order Runge-Kutta step of the force model
//! (`c172::Stepped`), then the discrete update (`C172::update_with`) and the judge. The derivative is of the first:
//! the 24 integrated numbers after the tick with respect to the 24 before it, the 9 continuous controls and the 18
//! model parameters (`c172::Params`). The discrete state (flap deflection, gusts and turbulence, carburettor ice,
//! oil and EGT, failures, strikes) is advanced on the values and is a constant of the differentiation: nothing
//! flows through it, in one step or across the steps of a rollout. So a rollout's derivative leaves out, for
//! example, the effect of the controls on the flap motor or of the speed on next tick's turbulence filter. The
//! flight's status is followed as it is: a crashed vehicle stays put, and its state's derivative is carried
//! unchanged from the tick it crashed.
//!
//! The state vector (`STATE_NAMES`): inertial position (3), inertial velocity (3), the attitude quaternion w, x,
//! y, z (4), the body rate (3), then the stores: crankshaft speed, the fuel in the left and right tanks, and the
//! elastic deflection of each gear contact's tread along and across its wheel (nose, left main, right main, tail
//! skid: `vehicle::grip`). The deflections are state like any other: a tyre that is holding the aircraft still
//! holds it by its deflection, and the derivative of where the aircraft is a second later runs through it.
//! The quaternion's four components are differentiated as free numbers (`Rot::from_wxyz_raw`). The step
//! normalises the quaternion at the end of the tick, so the rows for the new quaternion are tangent to the unit
//! sphere. A change of the old quaternion along itself (its length) has no physical meaning: inside the tick a
//! quaternion that is not of unit length rotates and scales, and the Jacobian's value in that direction is the
//! derivative of that arithmetic, nothing more. `Jacobian::reduced` gives the derivative in three rotation-vector
//! components (body axes) instead: 23 by 23, every direction a physical one.
//!
//! The implicit solves are differentiated by the implicit-function theorem at the converged values, not through
//! their iterations: the manifold pressure (`EngineData::manifold`) and the propeller's induction
//! (`Station::induction_in`). The geodetic latitude's six passes and the day's five Newton steps of pressure
//! altitude are fixed counts and are differentiated as they run.
//!
//! # Where the model has corners
//!
//! One rule everywhere: the derivative is that of the branch the value took. The comparison that selects the value
//! selects the derivative; nothing is blended and no separate tolerance is introduced. At exact equality the
//! code's own comparison decides, so the derivative there is one-sided and deterministic. `simkernel::dual` holds
//! the conventions of the elementary corners (`max`, `min`, `clamp`, `abs`, `sqrt` at zero, `asin` at one, `atan2`
//! at the origin, `signum`). A central difference that straddles one of these averages the two sides and will not
//! match; `core/tests/gradients.rs` prints such cases rather than widening its tolerance.
//!
//! | where | switch | derivative taken |
//! |---|---|---|
//! | manifold pressure, top of the bracket (`manifold_solve`: `at_hi.0 >= 0.0`, the balance at the inlet pressure; equality takes this branch) | engine taking no air (stopped) | MAP is the inlet total pressure `p0`: its derivative (ambient pressure plus the recovered ram pressure) |
//! | manifold pressure, floor (`manifold_solve`: `at_lo.0 <= 0.0`; equality takes this branch) | the throttle passes less than the engine takes at 500 Pa (bore iced shut) | MAP is the constant `MANIFOLD_FLOOR`: zero |
//! | manifold pressure, inside the bracket | otherwise | implicit-function theorem at the root |
//! | throttle flow (`flow_function`: `r <= 0.52828`) | choked | the flow does not depend on the manifold pressure |
//! | volumetric efficiency (`volumetric`: clamps of the pressure ratio and of the result) | outside 0.2..20, 0..1.2 | zero in the clamped quantity |
//! | mixture lever (`lever < 0.05`) | idle cut-off | zero fuel, zero derivative |
//! | engine firing (`running`: magnetos, fuel, `mixture > 0`, `w > FIRING_SPEED`) | not firing | combustion term absent |
//! | crankshaft speed (`w.max(0.0)`), starter torque `max(0)`, gross IMEP `max(0)`, EGT's power clamp | at the bound | of the bound (zero) |
//! | rotor torque balance (`s[ENGINE] <= 0.0 && accel < 0.0`; `STOPPED_SPEED`, `BREAKAWAY`) | stopped engine held | the branch's own expression (zero, or `-w / 0.05`) |
//! | tables read linearly (`data::linear`: mixture power, EGT drop) | breakpoints | the segment to the right at a breakpoint; zero beyond the ends |
//! | flap increments, propeller chord and pitch tables | functions of the discrete state or of the station only | constants |
//! | fuel selector and tank logic (`fuel_draw`: `fuel > unusable`) | a tank at its unusable level | the branch's draw |
//! | strip stall gate (`Section::coefficients`) | smooth logistic, but `min(1.0)` of the two gates, `min` of the stall angle, `max(1e-3)` of a cosine, `a <= pi/2 && sin(a) > 1e-3`, `cd_post.max(cd0)`, sign of `rel_separation` | of the operand or branch selected |
//! | strip in still air (`local_flow`: `speed < 0.5`, no direction) | no force | zero |
//! | wing wake (`airframe_wrench_with`: `sep < 1e-3` stored as exactly 0; `qs > 1.0`; downwash `max(0.12)`, `min(cap)`) | attached wing | no wake terms; the tail's `eta` is the constant 1 |
//! | post-stall centre of pressure (`separated > 1e-3`), forebody crossflow (`separated < 1e-3`, `speed < 1`) | attached | zero |
//! | ground effect (`ground_effect`: `x >= 0.758`, `max(0)`) | out of ground effect | zero |
//! | slipstream (`thrust > 0.0`; `Slipstream::on`: behind the hub, the ramp's ends `min`/`max` along the strip, `inner.max(0)`, `abs` at the point nearest the axis, `reach.min(r)`; `share_of`: `axial.max(0)`; `behind`: `max(-0.1 increase)`) | strip outside the jet; standing still | no slipstream terms; of the bound |
//! | slipstream momentum (`slipstream`: `max(0)`, `max(0.1)`, `max(0.5)`) | at the bound | of the bound |
//! | propeller (`evaluate`: `w.abs() < 0.5 && axial.abs() < 0.5`) | at rest in still air | zero |
//! | propeller induction (`momentum`: `disc.max(0)`, `base.max(0.5)`, `clamp(-0.5, 0.5)` of the swirl, `w.abs() > 1`; `tip_loss`: `max(1e-3)`, `clamp(0, 1)`) | at the bound | of the bound; the fixed point's derivative uses the pass's own Jacobian there |
//! | blade section, attached and across the plateau (`propeller::section`: the rounded lift line, the soft-plus of the angle past the stall) | none: one smooth expression from zero lift to `PLATEAU` past the stall | exact; the stall is not a switch |
//! | blade section, deep stall (`section`: `past <= PLATEAU`; equality takes the plateau) | more than `PLATEAU` past the stall (a stopped or windmilling blade, the root at rest) | Viterna's curves' own; the value is continuous at the join and the slope is not |
//! | blade section, the angle from the zero-lift line (`size.min(pi - size)`, `size <= pi/2`, `side >= 0.0`) | flow from behind the section; the side of the zero-lift line | of the branch; exactly on the zero-lift line the positive side's, which is the true derivative there (lift is odd and smooth through it) |
//! | blade section, Mach (`m.min(0.75)`, `(m - 0.75).max(0)`, `m.clamp(0.2, 0.65)` in the maximum lift; the soft-plus's `min(60)`) | at the bound | of the bound: the maximum lift does not change with Mach outside 0.2 to 0.65 |
//! | tyre (`tyre`: `probe.depth <= 0.0`; `grip`: `load <= 0.0`; no heading in the ground plane) | wheel off the ground | no force; the deflection is released, `dz/dt = -z / GRIP_TAU`, and that is its derivative |
//! | tyre load `max(0)`, the bungee's `clamp` of the nosewheel's side force | at the bound | of the operand selected |
//! | tyre, static holding along the wheel (`vehicle::follow`: `min` of the slip and `(cap - abs(z)) / GRIP_TAU`; the force's `clamp(-limit, limit)`) | stuck: the deflection is inside its limit `cap = limit / K` and the spring's force is inside the friction limit | stuck, `dz/dt` is the slip: the tread is a spring, the force's derivative with the deflection is `-K` and with the slip the hysteresis damper. Sliding, `dz/dt = (cap - abs(z)) / GRIP_TAU` and the force is the limit: neither depends on the slip, and the force follows the load and the brake. Equality of the two rates differentiates as stuck (`min` keeps its first operand); equality at the force's limit differentiates as the spring (`clamp` keeps `x` at its bounds) |
//! | tyre, a deflection of exactly zero (`follow`: `z.value() == 0.0`) | the tread unstrained (every spawn, every adopted motion, a wheel at the instant it first touches) | the value is the slip held inside `cap / GRIP_TAU`; the test is of the value, so a zero that carries derivatives takes this branch as the plain number does. The derivative is that of the side the deflection is about to move into (the slip's sign), the only side the rate is continuous from when the slip is beyond the bound: with the deflection `-1 / GRIP_TAU` there, and zero where the slip is inside the bound |
//! | tyre, across the wheel (`grip`: the same `follow` with the limit 1.5 units of the side-force curve; `phi.clamp(-1.5, 1.5)`; `reach = length.max(abs(along) GRIP_TAU).max(1e-6)`) | the side force at its ceiling `mu F_z`; rolling faster than a relaxation length in `GRIP_TAU` | of the branch. The cubic's slope is zero at `phi = 1.5`, so the force's derivative is continuous into the ceiling; the rate's is not |
//! | tyre springs (`Tyre::deflection`: `f >= 2.4 (knee - C_z)`; `Tyre::at`: `dd <= 0.053`, `dd <= 0.068`, `max(0)` of the lateral stiffness and of the relaxation length; `k > 0`, `stiffness > 0`, `limit_across > 0`) | the pieces of TN 4110's empirical fits | of the piece the value is on. `(delta / d)^(1/3)` has an infinite slope at no load; `pow`'s convention gives zero exactly there, and the wheel is then off the ground |
//! | tyre, rolling direction (`along.abs()` in the relaxation's decay) | the wheel at rest along its heading | zero (`abs` at zero). A corner when the tread is deflected sideways: the one-sided slopes of `dz/dt` with the rolling speed are `-z / reach` and `+z / reach` |
//! | terrain (`Tile::ground`: bilinear cells, `clamp` at the tile's edge) | cell edges | the cell the point is in; level outside the tile |
//! | atmosphere (`Standard::layer`, `inverse_temperature_integral`: `x <= top`; 86 km) | layer boundaries | the layer the value is in |
//! | wind profile (`Wind::at`: `h <= Z0`, `h <= top`, each wind aloft) | segment ends | the segment the height is in |
//! | shortcuts on exact zeros (`cg != V::ZERO`, `wind == V::ZERO`, `shear != V::ZERO`) | a value that is zero | taken only when the value and every derivative are zero |
//! | Earth's memo of geodetic fixes | `f64` only | not used by a number carrying derivatives |
use super::{judge, linear, mass, Command, Discrete, Params, State, Stepped, Stores, C172, FUEL_LEFT, FUEL_RIGHT, STORES};
// The state vector is the motion's 13 numbers and then the stores as the kernel holds them.
const _: () = assert!(NX == 13 + STORES);
use crate::controls::{FlapLever, Inputs};
use crate::env::{Atmosphere, Env};
use crate::frames::{v, Ned, Rot, V};
use crate::num;
use crate::sim::{SimError, Status};
use crate::time::{Dt, Tick, Time};
use simkernel::body::Motion;
use simkernel::dual::Dual;
use simkernel::num::Scalar;
use simkernel::step::{Forces, RigidBody, StepError};

/// The sizes of the state, control and parameter vectors, and of all three together.
pub const NX: usize = 24;
pub const NU: usize = 9;
pub const NP: usize = Params::COUNT;
pub const N: usize = NX + NU + NP;

/// The state vector's entries, in order.
pub const STATE_NAMES: [&str; NX] = [
    "pos_x",
    "pos_y",
    "pos_z",
    "vel_x",
    "vel_y",
    "vel_z",
    "att_w",
    "att_x",
    "att_y",
    "att_z",
    "omega_x",
    "omega_y",
    "omega_z",
    "engine_speed",
    "fuel_left",
    "fuel_right",
    "nose_tyre_along",
    "nose_tyre_across",
    "left_tyre_along",
    "left_tyre_across",
    "right_tyre_along",
    "right_tyre_across",
    "tail_skid_along",
    "tail_skid_across",
];
/// The control vector's entries: the continuous controls of `Inputs`.
pub const CONTROL_NAMES: [&str; NU] = Inputs::CONTINUOUS;
/// The parameter vector's entries.
pub const PARAM_NAMES: [&str; NP] = Params::NAMES;

/// The names of the three vectors: state, controls, parameters.
pub fn names() -> (&'static [&'static str], &'static [&'static str], &'static [&'static str]) {
    (&STATE_NAMES, &CONTROL_NAMES, &PARAM_NAMES)
}

/// A rigid body's integrated numbers as the state vector.
pub fn pack<T: Scalar>(b: &RigidBody<[T; STORES], T>) -> [T; NX] {
    let (m, q, s) = (&b.motion, b.motion.att.wxyz(), &b.stores);
    let head = [m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, q[0], q[1], q[2], q[3], m.omega.x, m.omega.y, m.omega.z];
    core::array::from_fn(|i| if i < 13 { head[i] } else { s[i - 13] })
}

/// The motion and stores with this state vector. The quaternion is taken as given, not normalised.
pub fn unpack<T: Scalar>(x: &[T; NX]) -> (Motion<T>, [T; STORES]) {
    let motion = Motion {
        pos: v(x[0], x[1], x[2]),
        vel: v(x[3], x[4], x[5]),
        att: Rot::from_wxyz_raw([x[6], x[7], x[8], x[9]]),
        omega: v(x[10], x[11], x[12]),
    };
    (motion, core::array::from_fn(|i| x[13 + i]))
}

/// `state` with its integrated numbers replaced by `x` (for differences: the quaternion is not normalised).
pub fn with_state(state: &State, x: &[f64; NX]) -> State {
    let (motion, stores) = unpack(x);
    State { body: RigidBody { motion, stores, ..state.body }, ..*state }
}

/// The quaternion `q` (w, x, y, z; body to inertial) turned by the rotation vector `theta` in body axes.
pub fn rotated(q: [f64; 4], theta: [f64; 3]) -> [f64; 4] {
    let angle = num::sqrt(theta[0] * theta[0] + theta[1] * theta[1] + theta[2] * theta[2]);
    let (half_sin, c) = if angle > 0.0 { (num::sin(0.5 * angle) / angle, num::cos(0.5 * angle)) } else { (0.5, 1.0) };
    let (a, [w, x, y, z]) = ([theta[0] * half_sin, theta[1] * half_sin, theta[2] * half_sin], q);
    [
        w * c - x * a[0] - y * a[1] - z * a[2],
        w * a[0] + x * c + y * a[2] - z * a[1],
        w * a[1] + y * c + z * a[0] - x * a[2],
        w * a[2] + z * c + x * a[1] - y * a[0],
    ]
}

/// The state after a step or a rollout and its derivatives: `dx[i][j]` is d next state i / d state j, `du[i][j]`
/// with respect to control j, `dp[i][j]` with respect to parameter j.
#[derive(Clone, Debug, PartialEq)]
pub struct Jacobian {
    pub next: State,
    pub dx: [[f64; NX]; NX],
    pub du: [[f64; NU]; NX],
    pub dp: [[f64; NP]; NX],
}

/// A Jacobian with the attitude as a rotation vector in body axes: state 23 (position, velocity, rotation, body
/// rate, stores). Rows 6..9 are the rotation of the new attitude, columns 6..9 a rotation of the old one.
#[derive(Clone, Debug, PartialEq)]
pub struct Reduced {
    pub dx: [[f64; NX - 1]; NX - 1],
    pub du: [[f64; NU]; NX - 1],
    pub dp: [[f64; NP]; NX - 1],
}

/// The three rows (-x, w, z, -y), (-y, -z, w, x), (-z, y, -x, w) of a quaternion: half of them, as columns, is the
/// change of the quaternion per unit rotation about each body axis; twice them, as rows, is the rotation a change
/// of the quaternion makes.
fn tangent(q: [f64; 4]) -> [[f64; 4]; 3] {
    let [w, x, y, z] = q;
    [[-x, w, z, -y], [-y, -z, w, x], [-z, y, -x, w]]
}

impl Jacobian {
    /// The same derivatives with the attitude's four components replaced by three rotation-vector components
    /// about the body axes, before (`from`, the attitude the step started at) and after.
    pub fn reduced(&self, from: &State) -> Reduced {
        let (g, h) = (tangent(from.body.motion.att.wxyz()), tangent(self.next.body.motion.att.wxyz()));
        // Rows: 24 to 23.
        let rows = |row: &dyn Fn(usize) -> Vec<f64>| -> Vec<Vec<f64>> {
            (0..NX - 1)
                .map(|i| match i {
                    0..=5 => row(i),
                    6..=8 => {
                        let parts: Vec<Vec<f64>> = (0..4).map(|k| row(6 + k)).collect();
                        (0..parts[0].len()).map(|j| (0..4).map(|k| 2.0 * h[i - 6][k] * parts[k][j]).sum()).collect()
                    }
                    _ => row(i + 1),
                })
                .collect()
        };
        let dx16 = rows(&|i| self.dx[i].to_vec());
        let (du, dp) = (rows(&|i| self.du[i].to_vec()), rows(&|i| self.dp[i].to_vec()));
        let mut out = Reduced { dx: [[0.0; NX - 1]; NX - 1], du: [[0.0; NU]; NX - 1], dp: [[0.0; NP]; NX - 1] };
        for i in 0..NX - 1 {
            for j in 0..NX - 1 {
                out.dx[i][j] = match j {
                    0..=5 => dx16[i][j],
                    6..=8 => (0..4).map(|k| dx16[i][6 + k] * 0.5 * g[j - 6][k]).sum(),
                    _ => dx16[i][j + 1],
                };
            }
            out.du[i].copy_from_slice(&du[i]);
            out.dp[i].copy_from_slice(&dp[i]);
        }
        out
    }
}

/// The controls of each step of a rollout.
#[derive(Clone, Copy, Debug)]
pub enum Schedule<'a> {
    /// The same controls for `steps` ticks: the derivative is with respect to them.
    Held { inputs: &'a Inputs, lever: FlapLever, steps: usize },
    /// One entry a tick. The control derivative is then with respect to an offset added to every tick's controls.
    Each(&'a [(Inputs, FlapLever)]),
}

impl Schedule<'_> {
    fn steps(&self) -> usize {
        match self {
            Schedule::Held { steps, .. } => *steps,
            Schedule::Each(all) => all.len(),
        }
    }
    fn at(&self, k: usize) -> (&Inputs, FlapLever) {
        match self {
            Schedule::Held { inputs, lever, .. } => (inputs, *lever),
            Schedule::Each(all) => (&all[k].0, all[k].1),
        }
    }
}

type Body<const M: usize> = RigidBody<[Dual<M>; STORES], Dual<M>>;

/// One tick on duals: the kernel's step with derivatives, then the discrete update and the judge on the values.
#[allow(clippy::too_many_arguments)]
fn advance<const M: usize, E: Env + Env<Dual<M>>>(
    veh: &C172,
    env: &E,
    body: &Body<M>,
    discrete: &Discrete,
    status: Status,
    u: &Inputs<Dual<M>>,
    lever: FlapLever,
    p: &Params<Dual<M>>,
    dt: Dt,
) -> Result<(Body<M>, Discrete, Status), SimError> {
    if let Status::Crashed(_) = status {
        return Ok((RigidBody { tick: body.tick.next(), ..*body }, *discrete, status));
    }
    let forces = Stepped { vehicle: veh, loading: discrete.loading, params: Some(p) };
    let cmd = Command { inputs: *u, discrete: *discrete };
    let next = simkernel::step::step(&forces, env, body, &cmd, dt).map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(body.tick, dt, 1.0);
    let (motion, stores): (Motion, Stores) = (next.motion.value(), next.stores.map(|x| x.v));
    let plain = Inputs::from_array(u.to_array().map(|x| x.v), u.magnetos, u.fuel_selector);
    let before = body.motion.value();
    let d = veh.update_with(discrete, &stores, &plain, lever, env, t, &before, &motion, dt.seconds());
    let params = Params::from_array(p.to_array().map(|x| x.v));
    let cg = mass::mass_props_with(&d.loading, [stores[FUEL_LEFT], stores[FUEL_RIGHT]], Some(&params)).1;
    Ok((next, d, judge(veh, env, t, &motion, cg)))
}

/// The start of a dual run: the state, controls and parameters with the tangents `seed` gives each of the `N`
/// inputs (state, then controls, then parameters).
fn seeded<const M: usize>(
    veh: &C172,
    state: &State,
    params: &Params,
    seed: impl Fn(usize, f64) -> Dual<M>,
) -> (Body<M>, Params<Dual<M>>, impl Fn(&Inputs) -> Inputs<Dual<M>>) {
    let x = pack(&state.body);
    let (motion, stores) = unpack(&core::array::from_fn::<_, NX, _>(|i| seed(i, x[i])));
    let p0 = params.to_array();
    let p = Params::from_array(core::array::from_fn(|k| seed(NX + NU + k, p0[k])));
    let mass = Stepped { vehicle: veh, loading: state.discrete.loading, params: Some(&p) }.mass(&stores);
    let controls = move |u: &Inputs| {
        let u0 = u.to_array();
        Inputs::from_array(core::array::from_fn(|j| seed(NX + j, u0[j])), u.magnetos, u.fuel_selector)
    };
    (RigidBody { tick: state.body.tick, motion, stores, mass }, p, controls)
}

fn plain<const M: usize>(body: &Body<M>, discrete: Discrete, status: Status) -> State {
    State {
        body: RigidBody { tick: body.tick, motion: body.motion.value(), stores: body.stores.map(|x| x.v), mass: body.mass.value() },
        discrete,
        status,
    }
}

/// One step and its directional derivative (a Jacobian-vector product): the state after the tick, and the change
/// of its state vector per unit of a change of the state by `tx`, the controls by `tu` and the parameters by `tp`
/// together. One pass of the step on single-direction duals.
#[allow(clippy::too_many_arguments)]
pub fn jvp<E: Env + Env<Dual<1>>>(
    veh: &C172,
    env: &E,
    state: &State,
    inputs: &Inputs,
    lever: FlapLever,
    params: &Params,
    dt: Dt,
    tx: &[f64; NX],
    tu: &[f64; NU],
    tp: &[f64; NP],
) -> Result<(State, [f64; NX]), SimError> {
    let direction = |i: usize| {
        if i < NX {
            tx[i]
        } else if i < NX + NU {
            tu[i - NX]
        } else {
            tp[i - NX - NU]
        }
    };
    let (body, p, controls) = seeded(veh, state, params, |i, value| Dual { v: value, d: [direction(i)] });
    let (next, discrete, status) = advance(veh, env, &body, &state.discrete, state.status, &controls(inputs), lever, &p, dt)?;
    Ok((plain(&next, discrete, status), pack(&next).map(|x| x.d[0])))
}

/// The state after `schedule`'s ticks from `state` and its Jacobian with respect to the state at the start, the
/// controls and the parameters: all 42 directions carried through every tick at once (`Dual<42>`). The discrete
/// state is advanced on the values between ticks.
pub fn rollout_jacobian<E: Env + Env<Dual<N>>>(
    veh: &C172,
    env: &E,
    state: &State,
    schedule: Schedule,
    params: &Params,
    dt: Dt,
) -> Result<Jacobian, SimError> {
    let (mut body, p, controls) = seeded(veh, state, params, |i, value| Dual::variable(value, i));
    let (mut discrete, mut status) = (state.discrete, state.status);
    for k in 0..schedule.steps() {
        let (inputs, lever) = schedule.at(k);
        (body, discrete, status) = advance(veh, env, &body, &discrete, status, &controls(inputs), lever, &p, dt)?;
    }
    let out = pack(&body);
    Ok(Jacobian {
        next: plain(&body, discrete, status),
        dx: core::array::from_fn(|i| core::array::from_fn(|j| out[i].d[j])),
        du: core::array::from_fn(|i| core::array::from_fn(|j| out[i].d[NX + j])),
        dp: core::array::from_fn(|i| core::array::from_fn(|j| out[i].d[NX + NU + j])),
    })
}

/// One step and its whole Jacobian, in one pass of the step on `Dual<42>`.
pub fn step_jacobian<E: Env + Env<Dual<N>>>(
    veh: &C172,
    env: &E,
    state: &State,
    inputs: &Inputs,
    lever: FlapLever,
    params: &Params,
    dt: Dt,
) -> Result<Jacobian, SimError> {
    rollout_jacobian(veh, env, state, Schedule::Held { inputs, lever, steps: 1 }, params, dt)
}

/// `linear::rates` in any scalar: the time derivative of the flight coordinates (`linear::NAMES`) from the force
/// model at one instant, the same operations in the same order (for `f64` the same bits; `core/tests/gradients.rs`
/// compares them). On duals it gives the exact A and B of `linear::linearize`, whose central differences it checks.
/// One term is not differentiated: the tangent of the latitude in the level frame's transport rate (the place is a
/// label without derivatives, `env::Local::at`); its derivative with position is of the order of the ground speed
/// over the Earth's radius squared.
#[allow(clippy::too_many_arguments)]
pub fn rates<T: Scalar, E: Env<T>>(
    veh: &C172,
    env: &E,
    tick: Tick,
    dt: Dt,
    m: &Motion<T>,
    s: &[T; STORES],
    cmd: &Command<T>,
    params: Option<&Params<T>>,
) -> [T; linear::N] {
    let air_velocity = |t: Time, pos| match env.atmosphere(t, pos) {
        Atmosphere::Gas { velocity, .. } => velocity,
        Atmosphere::Vacuum => env.locate(t, pos).frame_velocity,
    };
    let t = Time::at(tick, dt, 0.0);
    let e = veh.evaluate_with(t, m, s, cmd, env, params);
    let specific = e.wrench.force * e.mass.mass.recip();
    let acc = m.att.apply(specific) + env.gravity(t, m.pos);
    let spin = e.mass.inertia.angular_acceleration(e.wrench.moment, m.omega);
    let local = env.locate(t, m.pos);
    let h = dt.seconds();
    let along = |k: f64| air_velocity(Time::at(tick, dt, k), m.pos + m.vel * (k * h));
    let air_rate = (along(1.0) - along(-1.0)) * (1.0 / (2.0 * h));
    let to_body = m.att.inverse();
    let air = to_body.apply(m.vel - air_velocity(t, m.pos));
    let air_dot = to_body.apply(acc - air_rate) - m.omega.cross(air);
    let ground = local.ned.inverse().apply(m.vel - local.frame_velocity);
    let radius = m.pos.norm();
    let tan_lat = local.at.lat().tan();
    let transport: V<Ned, T> = v(ground.y / radius, -ground.x / radius, -ground.y * tan_lat / radius);
    let turning = m.omega - to_body.apply(local.frame_spin + local.ned.apply(transport));
    // Roll and pitch as `Rot::euler` computes them.
    let [qw, qx, qy, qz] = m.att.then(local.ned.inverse()).wxyz();
    let roll = num::atan2((qw * qx + qy * qz) * 2.0, T::ONE - (qx * qx + qy * qy) * 2.0);
    let pitch = num::asin(((qw * qy - qz * qx) * 2.0).clamp(-1.0, 1.0));
    let (sr, cr) = (num::sin(roll), num::cos(roll));
    let (sp, cp) = (num::sin(pitch), num::cos(pitch));
    let level = turning.y * sr + turning.z * cr;
    [
        air_dot.x,
        air_dot.y,
        air_dot.z,
        spin.x,
        spin.y,
        spin.z,
        turning.x + level * sp / cp,
        turning.y * cr - turning.z * sr,
        level / cp,
        ground.x,
        ground.y,
        -ground.z,
        e.flow[super::ENGINE],
    ]
}
