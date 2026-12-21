// Procedural sky plate in angular coordinates. No external texture assets.
use std::{env, fs, path::PathBuf};
fn hash(x: i32, y: i32) -> f32 {
    let mut n = (x as u32).wrapping_mul(0x7feb352d) ^ (y as u32).wrapping_mul(0x846ca68b);
    n = (n ^ (n >> 16)).wrapping_mul(0x85ebca6b);
    n = (n ^ (n >> 13)).wrapping_mul(0xc2b2ae35);
    (n ^ (n >> 16)) as f32 / 4294967296.
}
fn noise(x: f32, y: f32) -> f32 {
    let (a, b) = (x.floor() as i32, y.floor() as i32);
    let (u, v) = (x - a as f32, y - b as f32);
    let (s, t) = (u * u * (3. - 2. * u), v * v * (3. - 2. * v));
    (hash(a, b) * (1. - s) + hash(a + 1, b) * s) * (1. - t)
        + (hash(a, b + 1) * (1. - s) + hash(a + 1, b + 1) * s) * t
}
fn fbm(mut x: f32, mut y: f32) -> f32 {
    let mut z = 0.;
    let mut w = 0.47;
    for _ in 0..8 {
        z += w * noise(x, y);
        w *= 0.55;
        (x, y) = (1.65 * x + 1.24 * y, 1.65 * y - 1.24 * x);
    }
    z
}
pub fn generate() -> Vec<u8> {
    let mut data = Vec::with_capacity(1920 * 2160 * 4);
    for j in 0..2160 {
        for i in 0..1920 {
            let x = i as f32;
            let y = j as f32 - 540.;
            let h = y - 650. + 0.235 * (x - 960.) - 0.000102 * (x - 960.).powi(2);
            let d = ((x - 1320.).powi(2) + (y - 248.).powi(2)).sqrt();
            let glare = 1. / (1. + (d / 66.).powf(1.68));
            let grain = hash(i, j) - 0.5;
            let mut rgb = [0.8, 3., 8.];
            if h < 0. {
                let star = hash(i + 9923, j);
                let v = if star > 0.9989 {
                    (star - 0.9989) * 183000.
                } else {
                    0.
                };
                let haze = (h / 40.).exp();
                let edge = (h / 7.).exp();
                for k in 0..3 {
                    rgb[k] += v + haze * [5., 54., 125.][k] + edge * [175., 172., 154.][k];
                }
            } else {
                let z = (h + 5.).sqrt();
                let u = x / (70. + z * 3.);
                let v = z * 0.66 + 0.15 * u;
                let swirl = fbm(u * 0.45, v * 0.35) * 2.;
                let cloud = fbm(u + swirl, v + swirl);
                let a = ((cloud - 0.395) * 3.9).clamp(0., 1.);
                let shade = (0.42
                    + (cloud - fbm(u + swirl + 0.042, v + swirl - 0.065)) * 2.5
                    + cloud * 0.52)
                    .clamp(0.15, 1.1);
                let glint = (-(x - 1560.).abs() / 215.).exp();
                let light = (0.9 + x / 3300. - h / 900.).clamp(0.18, 1.);
                for k in 0..3 {
                    let sea =
                        [3., 42., 82.][k] + glint * [220., 193., 135.][k] * (0.8 + grain * 0.25);
                    let lit = (sea * (1. - a) + shade * a * [210., 227., 238.][k]) * light;
                    let fog = (-h / 55.).exp();
                    rgb[k] = lit * (1. - fog * 0.93)
                        + fog * [50., 135., 215.][k]
                        + (-h / 6.).exp() * [190., 130., 75.][k];
                }
            }
            for k in 0..3 {
                rgb[k] += glare * [185., 111., 58.][k] + grain * 3.;
            }
            data.extend([rgb[2] as u8, rgb[1] as u8, rgb[0] as u8, 255]);
        }
    }
    data
}
#[allow(dead_code)]
fn main() {
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("sky.bgra"),
        generate(),
    )
    .unwrap();
}
