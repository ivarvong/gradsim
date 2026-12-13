//! Flow over the real terrain: three-dimensional linear mountain-wave theory (Smith 1980, "Linear theory of
//! stratified hydrostatic flow past an isolated mountain", Tellus 32, 348; the non-hydrostatic Boussinesq form as in
//! Smith 1979, Adv. Geophys. 21, 87, sec. 4), solved by Fourier transform of the baked elevation around the start.
//!
//! For a uniform wind (U, V) and buoyancy frequency N over terrain h(x, y), with sigma = U k + V l the intrinsic
//! frequency of wavenumber (k, l) and K^2 = k^2 + l^2:
//!   w_hat(k, l, z) = i sigma h_hat(k, l) e^(i m z),   m^2 = (N^2 / sigma^2 - 1) K^2
//!   m = sign(sigma) sqrt(m^2) when m^2 > 0 (waves that carry energy upward: the radiation condition), and
//!   m = i sqrt(-m^2) otherwise (disturbances that decay with height: in neutral air, N = 0, this is potential flow,
//!   the speed-up over a ridge and the descent behind it with no waves).
//!   (u_hat, v_hat) = -m (k, l) w_hat / K^2   (continuity, and the horizontal momentum equations' sigma u = -k p,
//!   sigma v = -l p).
//! The lower boundary condition w = (U, V) . grad h holds at z = 0, the mean terrain height; the field is evaluated at
//! the height above that mean (a linear theory has nothing better: it holds while N h / U < 1).
//!
//! What it gives: the lift on the windward side of ridges (ridge soaring), the sink in their lee, lee waves
//! downstream of hills in stable air with their wavelength 2 pi U / N, and the decay of the disturbance with height
//! in neutral air. What it does not: flow blocking and splitting (N h / U > 1), wave breaking, rotors, separation,
//! the boundary layer's friction. Those are named, not modelled; the perturbation is capped at the mean wind's speed so
//! a nonlinear case cannot run away.
//!
//! Numerics: the elevation is sampled on a square grid around the start, tapered to its mean over the outer quarter
//! (a cosine window) so the periodic transform sees no cliff at the edge, transformed once, and the three velocity
//! components are synthesised at a ladder of heights. Between grid points and heights the field is interpolated
//! linearly (continuous, differentiable within cells).
use crate::num::{self, Scalar};

/// Grid points per side (a power of two), spacing (m), and the heights (m above the mean terrain) of the layers.
pub const N: usize = 128;
pub const SPACING: f64 = 250.0;
pub const HEIGHTS: [f64; 11] = [0.0, 50.0, 100.0, 200.0, 350.0, 500.0, 750.0, 1000.0, 1500.0, 2000.0, 3000.0];

#[derive(Clone, Debug, PartialEq)]
pub struct TerrainFlow {
    /// Mean terrain height under the grid, m above mean sea level.
    pub base: f64,
    /// The wind and stability it was solved for: north, east (m/s), and N (1/s).
    pub wind: [f64; 2],
    pub buoyancy: f64,
    /// Velocity (north, east, up) per height layer, row-major over the grid (row = north index).
    layers: Vec<Vec<[f32; 3]>>,
}

/// In-place radix-2 complex FFT (forward: `inverse` false). Twiddles through `num` (the same bits everywhere).
fn fft(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let sign = if inverse { 1.0 } else { -1.0 };
    let mut len = 2;
    while len <= n {
        let ang = sign * 2.0 * core::f64::consts::PI / len as f64;
        for start in (0..n).step_by(len) {
            for k in 0..len / 2 {
                let (c, s) = (num::cos(ang * k as f64), num::sin(ang * k as f64));
                let (a, b) = (start + k, start + k + len / 2);
                let (tr, ti) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
    if inverse {
        for i in 0..n {
            re[i] /= n as f64;
            im[i] /= n as f64;
        }
    }
}

fn fft2(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let mut rr = vec![0.0; N];
    let mut ri = vec![0.0; N];
    for r in 0..N {
        fft(&mut re[r * N..(r + 1) * N], &mut im[r * N..(r + 1) * N], inverse);
    }
    for c in 0..N {
        for r in 0..N {
            rr[r] = re[r * N + c];
            ri[r] = im[r * N + c];
        }
        fft(&mut rr, &mut ri, inverse);
        for r in 0..N {
            re[r * N + c] = rr[r];
            im[r * N + c] = ri[r];
        }
    }
}

/// Wavenumber (rad/m) of index `i` on the grid.
fn wavenumber(i: usize) -> f64 {
    let f = if i <= N / 2 { i as f64 } else { i as f64 - N as f64 };
    2.0 * core::f64::consts::PI * f / (N as f64 * SPACING)
}

impl TerrainFlow {
    /// Solve for terrain `height(north, east)` (m above mean sea level, local metres from the start), a uniform wind
    /// (north, east, m/s) and buoyancy frequency `nbv` (1/s, 0 for neutral air).
    pub fn solve(height: impl Fn(f64, f64) -> f64, wind: [f64; 2], nbv: f64) -> TerrainFlow {
        let half = (N as f64) * SPACING / 2.0;
        let mut h = vec![0.0; N * N];
        for r in 0..N {
            for c in 0..N {
                h[r * N + c] = height(r as f64 * SPACING - half, c as f64 * SPACING - half);
            }
        }
        let base = h.iter().sum::<f64>() / (N * N) as f64;
        // Taper to the mean over the outer quarter on each side.
        let taper = |i: usize| {
            let x = (i as f64 + 0.5) / N as f64;
            let e = x.min(1.0 - x) / 0.25;
            if e >= 1.0 {
                1.0
            } else {
                0.5 - 0.5 * num::cos(core::f64::consts::PI * e)
            }
        };
        let mut re: Vec<f64> = (0..N * N).map(|i| (h[i] - base) * taper(i / N) * taper(i % N)).collect();
        let mut im = vec![0.0; N * N];
        fft2(&mut re, &mut im, false);
        let speed = num::sqrt(wind[0] * wind[0] + wind[1] * wind[1]);
        let n2 = nbv * nbv;
        let mut layers = Vec::with_capacity(HEIGHTS.len());
        for z in HEIGHTS {
            let mut comp: [(Vec<f64>, Vec<f64>); 3] = core::array::from_fn(|_| (vec![0.0; N * N], vec![0.0; N * N]));
            for r in 0..N {
                for c in 0..N {
                    let (k, l) = (wavenumber(r), wavenumber(c)); // k along north, l along east
                    let kk = k * k + l * l;
                    let i = r * N + c;
                    if kk == 0.0 {
                        continue;
                    }
                    let sigma = wind[0] * k + wind[1] * l;
                    let (hr, hi) = (re[i], im[i]);
                    // w_hat at the ground: i sigma h_hat.
                    let (w0r, w0i) = (-sigma * hi, sigma * hr);
                    // e^(i m z) and m, complex.
                    let m2 = if sigma.abs() < 1e-12 { -1.0 } else { (n2 / (sigma * sigma) - 1.0) * kk };
                    let (mr, mi, er, ei) = if m2 > 0.0 && sigma.abs() > 1e-12 {
                        let m = num::sqrt(m2) * sigma.signum();
                        (m, 0.0, num::cos(m * z), num::sin(m * z))
                    } else {
                        let m = num::sqrt(-m2.min(0.0)).max(num::sqrt(kk) * 1e-9);
                        (0.0, m, num::exp(-m * z), 0.0)
                    };
                    let (wr, wi) = (w0r * er - w0i * ei, w0r * ei + w0i * er);
                    // u_hat = -m k w_hat / K^2 (m complex).
                    let (mwr, mwi) = (mr * wr - mi * wi, mr * wi + mi * wr);
                    comp[0].0[i] = -k * mwr / kk;
                    comp[0].1[i] = -k * mwi / kk;
                    comp[1].0[i] = -l * mwr / kk;
                    comp[1].1[i] = -l * mwi / kk;
                    comp[2].0[i] = wr;
                    comp[2].1[i] = wi;
                }
            }
            for (cr, ci) in comp.iter_mut() {
                fft2(cr, ci, true);
            }
            let cap = speed.max(1.0);
            let layer = (0..N * N)
                .map(|i| {
                    let v = [comp[0].0[i], comp[1].0[i], comp[2].0[i]];
                    let mag = num::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
                    let f = if mag > cap { cap / mag } else { 1.0 };
                    [(v[0] * f) as f32, (v[1] * f) as f32, (v[2] * f) as f32]
                })
                .collect();
            layers.push(layer);
        }
        TerrainFlow { base, wind, buoyancy: nbv, layers }
    }

    /// The perturbation velocity (north, east, up; m/s) at local `north`, `east` and `msl` m above mean sea level.
    /// Zero outside the grid's inner half (where the taper has not flattened the ground) fading over its edge.
    pub fn at<T: Scalar>(&self, north: T, east: T, msl: T) -> [T; 3] {
        let half = (N as f64) * SPACING / 2.0;
        let (x, y) = ((north + half) / SPACING, (east + half) / SPACING);
        let (xv, yv) = (x.value(), y.value());
        if !(xv >= 0.0 && yv >= 0.0 && xv < (N - 1) as f64 && yv < (N - 1) as f64) {
            return [T::ZERO; 3];
        }
        let z = (msl - self.base).value().max(0.0);
        let top = HEIGHTS[HEIGHTS.len() - 1];
        if z >= top {
            return [T::ZERO; 3];
        }
        let li = HEIGHTS.iter().rposition(|h| *h <= z).unwrap_or(0).min(HEIGHTS.len() - 2);
        let fz = ((msl - self.base).max(0.0) - HEIGHTS[li]) / (HEIGHTS[li + 1] - HEIGHTS[li]);
        let (r, c) = (xv as usize, yv as usize);
        let (fx, fy) = (x - r as f64, y - c as f64);
        // Fade over the outer quarter (the taper).
        let edge = |i: f64| {
            let e = ((i + 0.5) / N as f64).min(1.0 - (i + 0.5) / N as f64) / 0.25;
            e.clamp(0.0, 1.0)
        };
        let fade = edge(xv) * edge(yv);
        let at = |layer: &Vec<[f32; 3]>, k: usize| -> T {
            let g = |rr: usize, cc: usize| layer[rr * N + cc][k] as f64;
            let a = (T::ONE - fy) * g(r, c) + fy * g(r, c + 1);
            let b = (T::ONE - fy) * g(r + 1, c) + fy * g(r + 1, c + 1);
            (T::ONE - fx) * a + fx * b
        };
        core::array::from_fn(|k| {
            let lo = at(&self.layers[li], k);
            let hi = at(&self.layers[li + 1], k);
            (lo + (hi - lo) * fz) * fade
        })
    }
}
