#[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
pub mod gpu;
// Native optical instrument for the Umbra telemetry ABI. All distances in metres.

use fontdue::{Font, FontSettings};
use std::collections::HashMap;
use std::f32::consts::TAU;
#[path = "../../umbra/view/apollo.rs"]
mod apollo;
#[path = "../../umbra/view/cockpit.rs"]
mod cockpit;
#[path = "../../umbra/view/station.rs"]
mod station;
type P = (f32, f32);
const WHITE: u32 = 0xe6f6ff;
const MINT: u32 = 0x70ffdd;
const AMBER: u32 = 0xffb763;
const DIM: u32 = 0x8baaba;
const F: f32 = 1130.;
const MID: P = (960., 502.);
#[path = "../../umbra/sky.rs"]
mod sky;
fn plate() -> &'static [u8] {
    static CACHE: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        let path = if cfg!(feature = "framebuffer") {
            "/sky.bgra"
        } else {
            "out/sky.bgra"
        };
        std::fs::read(path)
            .ok()
            .filter(|b| b.len() == 1920 * 2160 * 4)
            .unwrap_or_else(sky::generate)
    })
}
struct Type {
    face: Font,
    cache: HashMap<(char, u16), (fontdue::Metrics, Vec<u8>)>,
}
pub struct Camera {
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    pub gpu: Option<gpu::Mesh>,
    font: Type,
    last: Option<[f64; 48]>,
}
struct Lens {
    z: f32,
    alt: f32,
    cross: f32,
    s: f32,
    c: f32,
}
impl Lens {
    fn project(&self, x: f32, y: f32, z: f32) -> P {
        let dy = y - self.alt;
        let depth = (self.z + z) * self.c + dy * self.s + 0.55;
        let k = F / depth.max(0.18);
        let v = ((self.z + z) * self.s - dy * self.c) * k;
        (MID.0 + (x - self.cross) * k, MID.1 + v)
    }
}
struct Canvas<'a> {
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    gpu: Option<&'a mut gpu::Mesh>,
    img: &'a mut [u32],
    font: &'a mut Type,
}
fn mix(a: u32, b: u32, k: f32) -> u32 {
    let f = |s: u32| {
        let m = ((a >> s) & 255) as f32;
        let n = ((b >> s) & 255) as f32;
        ((m + (n - m) * k.clamp(0., 1.)) as u32) << s
    };
    f(16) | f(8) | f(0)
}
#[inline]
fn pixel(p: &mut u32, c: u32, w: u32) {
    let a = *p;
    *p = ((((a & 0xff00ff) * (256 - w) + (c & 0xff00ff) * w) >> 8) & 0xff00ff)
        | ((((a & 0xff00) * (256 - w) + (c & 0xff00) * w) >> 8) & 0xff00);
}
fn span(row: &mut [u32], x: f32, y: f32, c: u32, a: u32) {
    let x = x.clamp(0., 1920.);
    let y = y.clamp(0., 1920.);
    if y <= x {
        return;
    }
    let u = x as usize;
    let v = y as usize;
    if u == v {
        pixel(&mut row[u], c, ((y - x) * a as f32) as u32);
        return;
    }
    pixel(&mut row[u], c, ((u as f32 + 1. - x) * a as f32) as u32);
    if v < 1920 {
        pixel(&mut row[v], c, ((y - v as f32) * a as f32) as u32);
    }
    if a == 256 {
        row[u + 1..v].fill(c);
    } else {
        for p in &mut row[u + 1..v] {
            pixel(p, c, a)
        }
    }
}
impl Canvas<'_> {
    fn poly(&mut self, points: &[P], c: u32) {
        self.tint(points, c, 255)
    }
    // All faces are convex. Integrate the two edges on each scan line.
    fn tint(&mut self, points: &[P], c: u32, a: u8) {
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.polygon(points, c, a);
            return;
        }
        let mut low = 1080f32;
        let mut high = 0f32;
        let mut left = 1920f32;
        let mut right = 0f32;
        for &(x, y) in points {
            low = low.min(y);
            high = high.max(y);
            left = left.min(x);
            right = right.max(x);
        }
        if right <= 0. || left >= 1920. || high <= low {
            return;
        }
        let start = low.max(0.) as usize;
        let stop = high.ceil().min(1080.) as usize;
        let weight = a as u32 + (a == 255) as u32;
        for j in start..stop {
            let lo = low.max(j as f32);
            let hi = high.min(j as f32 + 1.);
            let y = 0.5 * (lo + hi);
            let mut start = 1920f32;
            let mut end = 0f32;
            let mut prev = points[points.len() - 1];
            for &next in points {
                if (prev.1 > y) != (next.1 > y) {
                    let x = prev.0 + (y - prev.1) * (next.0 - prev.0) / (next.1 - prev.1);
                    start = start.min(x);
                    end = end.max(x);
                }
                prev = next;
            }
            span(
                &mut self.img[j * 1920..(j + 1) * 1920],
                start,
                end,
                c,
                ((hi - lo) * weight as f32) as u32,
            );
        }
    }
    fn line(&mut self, (x, y): P, (u, v): P, w: f32, c: u32) {
        let dx = u - x;
        let dy = v - y;
        let scale = w * 0.5 / (dx * dx + dy * dy).sqrt().max(0.0001);
        let (a, b) = (dy * scale, -dx * scale);
        self.poly(
            &[
                (x + a, y + b),
                (u + a, v + b),
                (u - a, v - b),
                (x - a, y - b),
            ],
            c,
        )
    }
    fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, c: u32) {
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.polygon(&[(x, y), (x + w, y), (x + w, y + h), (x, y + h)], c, 255);
            return;
        }
        for j in (y.max(0.) as usize)..((y + h).min(1080.) as usize) {
            span(&mut self.img[j * 1920..(j + 1) * 1920], x, x + w, c, 256);
        }
    }
    fn dot(&mut self, (x, y): P, r: f32, c: u32) {
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.disc((x, y), r, c, None);
            return;
        }
        for j in ((y - r).max(0.) as usize)..((y + r).ceil().min(1080.) as usize) {
            let a = (y - r).max(j as f32);
            let b = (y + r).min(j as f32 + 1.);
            let w = (r * r - ((a + b) * 0.5 - y).powi(2)).max(0.).sqrt();
            span(
                &mut self.img[j * 1920..(j + 1) * 1920],
                x - w,
                x + w,
                c,
                ((b - a) * 256.) as u32,
            );
        }
    }
    fn halo(&mut self, (x, y): P, r: f32, c: u32, power: f32) {
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.disc((x, y), r, c, Some(power));
            return;
        }
        let k = 1. / (r * r);
        let rgb = [(c & 255) as f32, ((c >> 8) & 255) as f32, (c >> 16) as f32];
        let data = unsafe {
            std::slice::from_raw_parts_mut(self.img.as_mut_ptr().cast::<u8>(), 1920 * 1080 * 4)
        };
        for j in ((y - r) as i32).max(0)..((y + r) as i32).min(1080) {
            for i in ((x - r) as i32).max(0)..((x + r) as i32).min(1920) {
                let f = ((x - i as f32).powi(2) + (y - j as f32).powi(2)) * k;
                if f > 1. {
                    continue;
                }
                let a = power * (1. - f).powi(2) / (1. + 20. * f);
                let idx = (j * 1920 + i) as usize * 4;
                for n in 0..3 {
                    data[idx + n] = (data[idx + n] as f32 + a * rgb[n]) as u8;
                }
            }
        }
    }
    fn txt(&mut self, x: f32, y: f32, size: u16, c: u32, text: &str) {
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.text(&self.font.face, x, y, size, c, text);
            return;
        }
        let data = unsafe {
            std::slice::from_raw_parts_mut(self.img.as_mut_ptr().cast::<u8>(), 1920 * 1080 * 4)
        };
        let mut x = x;
        for ch in text.chars() {
            let (m, mask) = self
                .font
                .cache
                .entry((ch, size))
                .or_insert_with(|| self.font.face.rasterize(ch, size as f32));
            let left = x.round() as i32 + m.xmin;
            let top = y as i32 - m.ymin - m.height as i32;
            for j in 0..m.height {
                for i in 0..m.width {
                    let a = mask[j * m.width + i] as u32;
                    if a == 0 {
                        continue;
                    }
                    let (u, v) = (left + i as i32, top + j as i32);
                    if !(0..1920).contains(&u) || !(0..1080).contains(&v) {
                        continue;
                    }
                    let idx = (v * 1920 + u) as usize * 4;
                    for n in 0..3 {
                        data[idx + n] = ((data[idx + n] as u32 * (255 - a)
                            + ((c >> (8 * n)) & 255) * a)
                            / 255) as u8;
                    }
                }
            }
            x += m.advance_width;
        }
    }
    fn center(&mut self, x: f32, y: f32, size: u16, c: u32, text: &str) {
        self.txt(x - text.len() as f32 * size as f32 * 0.3, y, size, c, text)
    }
}
impl Camera {
    pub fn new() -> Self {
        Self {
            #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
            gpu: None,
            font: Type {
                face: Font::from_bytes(
                    include_bytes!("plex.ttf") as &[u8],
                    FontSettings::default(),
                )
                .unwrap(),
                cache: HashMap::new(),
            },
            last: None,
        }
    }
    pub fn render(&mut self, data: [f64; 48], pixels: &mut [u32]) {
        if self.last == Some(data) {
            return;
        }
        self.last = Some(data);
        let d = data.map(|v| v as f32);
        let (s, c) = d[2].sin_cos();
        let lens = Lens {
            z: -d[0],
            alt: d[1],
            cross: d[19],
            s,
            c,
        };
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        if let Some(g) = &mut self.gpu {
            g.begin(d);
            let mut surface = Canvas {
                img: &mut [],
                font: &mut self.font,
                gpu: Some(g),
            };

            surface.overlay(&lens, d);
            return;
        }
        if d[27] == 2. {
            let mut canvas = Canvas {
                img: pixels,
                font: &mut self.font,
                #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
                gpu: None,
            };
            canvas.lunar_scene(d);
            canvas.apollo(d);
            return;
        }
        // The image is an opaque BGRX surface shared with SDL and the Linux framebuffer.
        let raw = unsafe {
            std::slice::from_raw_parts_mut(
                pixels.as_mut_ptr().cast::<u8>(),
                std::mem::size_of_val(pixels),
            )
        };
        let sky = plate();
        for (i, row) in raw.chunks_exact_mut(7680).enumerate() {
            let angle = ((i as f32 - MID.1) / F).atan() - d[2];
            let j = if angle.cos() < 0. {
                0
            } else {
                (1042. + F * angle.tan()).round().clamp(0., 2159.) as usize
            };
            row.copy_from_slice(&sky[j * 7680..(j + 1) * 7680]);
        }
        let mut surface = Canvas {
            #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
            gpu: None,
            img: pixels,
            font: &mut self.font,
        };
        if c > 0.3 {
            surface.station(&lens, d[12]);
        }
        surface.overlay(&lens, d);
    }
}
#[cfg(any(test, not(feature = "framebuffer")))]
pub mod sound;
