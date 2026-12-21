use super::*;
#[repr(C)]
#[derive(Clone, Copy)]
struct Vertex {
    x: f32,
    y: f32,
    u: f32,
    v: f32,
    color: u32,
    kind: u32,
    power: f32,
}
const _: () = assert!(std::mem::size_of::<Vertex>() == 28);
extern "C" {
    fn metal_submit(data: *const Vertex, count: usize, atlas: *const u8, scene: *const f32) -> i32;
    pub fn metal_prepare(lunar: i32) -> i32;
    pub fn metal_time() -> u64;
    pub fn metal_bytes() -> u64;
    pub fn metal_read(out: *mut u32);
}
pub struct Mesh {
    scene: [f32; 48],
    vertices: Vec<Vertex>,
    atlas: Vec<u8>,
    dirty: bool,
    glyphs: HashMap<(char, u16), (fontdue::Metrics, usize, usize)>,
    x: usize,
    y: usize,
    height: usize,
}
impl Mesh {
    pub fn new() -> Self {
        Self {
            scene: [0.; 48],
            vertices: Vec::with_capacity(32768),
            atlas: vec![0; 1024 * 1024],
            dirty: true,
            glyphs: HashMap::new(),
            x: 1,
            y: 1,
            height: 0,
        }
    }
    pub fn begin(&mut self, d: [f32; 48]) {
        self.scene = d;
        let pitch = d[2];
        self.vertices.clear();
        self.quad((0., 0.), (1920., 1080.), [0., 0., 1., 1.], 0, 1, pitch);
    }
    fn quad(&mut self, p: P, q: P, uv: [f32; 4], color: u32, kind: u32, power: f32) {
        if p.0 >= 1920. || p.1 >= 1080. || q.0 <= 0. || q.1 <= 0. {
            return;
        }
        let [u, v, s, t] = uv;
        let point = |x, y, u, v| Vertex {
            x,
            y,
            u,
            v,
            color: color | 0xff000000,
            kind,
            power,
        };
        let a = point(p.0, p.1, u, v);
        let b = point(q.0, p.1, s, v);
        let c = point(q.0, q.1, s, t);
        let d = point(p.0, q.1, u, t);
        self.vertices.extend([a, b, c, a, c, d]);
    }
    pub fn disc(&mut self, (x, y): P, r: f32, c: u32, power: Option<f32>) {
        if r <= 0. {
            return;
        }
        self.quad(
            (x - r, y - r),
            (x + r, y + r),
            [-1., -1., 1., 1.],
            c,
            if power.is_some() { 3 } else { 4 },
            power.unwrap_or(1.),
        );
    }
    pub fn polygon(&mut self, points: &[P], c: u32, a: u8) {
        let point = |(x, y)| Vertex {
            x,
            y,
            u: 0.,
            v: 0.,
            color: c | ((a as u32) << 24),
            kind: 0,
            power: 0.,
        };
        for pair in points[1..].windows(2) {
            self.vertices
                .extend([point(points[0]), point(pair[0]), point(pair[1])]);
        }
    }
    pub fn text(&mut self, face: &Font, mut x: f32, y: f32, size: u16, c: u32, text: &str) {
        for ch in text.chars() {
            let (m, u, v) = *self.glyphs.entry((ch, size)).or_insert_with(|| {
                let (m, mask) = face.rasterize(ch, size as f32);
                if self.x + m.width + 1 >= 1024 {
                    self.x = 1;
                    self.y += self.height + 2;
                    self.height = 0;
                }
                assert!(self.y + m.height < 1024);
                for j in 0..m.height {
                    let i = (self.y + j) * 1024 + self.x;
                    self.atlas[i..i + m.width]
                        .copy_from_slice(&mask[j * m.width..(j + 1) * m.width]);
                }
                self.dirty = true;
                let u = self.x;
                self.x += m.width + 2;
                self.height = self.height.max(m.height);
                (m, u, self.y)
            });
            let left = x.round() + m.xmin as f32;
            let top = y.trunc() - m.ymin as f32 - m.height as f32;
            let coord = |i: usize| i as f32 / 1024.;
            self.quad(
                (left, top),
                (left + m.width as f32, top + m.height as f32),
                [coord(u), coord(v), coord(u + m.width), coord(v + m.height)],
                c,
                2,
                0.,
            );
            x += m.advance_width;
        }
    }
    pub fn submit(&mut self) -> crate::Res<()> {
        let atlas = if self.dirty {
            self.atlas.as_ptr()
        } else {
            std::ptr::null()
        };
        if unsafe {
            metal_submit(
                self.vertices.as_ptr(),
                self.vertices.len(),
                atlas,
                self.scene.as_ptr(),
            )
        } == 0
        {
            return Err("Metal submission failed".into());
        }
        self.dirty = false;
        Ok(())
    }
}
