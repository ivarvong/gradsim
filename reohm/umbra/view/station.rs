use super::*;
fn polar(r: f32, a: f32) -> P {
    (r * a.cos(), r * a.sin())
}
impl Canvas<'_> {
    // Rear solar wings, booms and equipment are drawn before the pressure hull.
    pub(super) fn station(&mut self, cam: &Lens, time: f32) {
        let lens = |x: f32, y: f32, z: f32| cam.project(x, y, z);
        let point = |x: f32, y: f32, z: f32| lens(0.977 * x + 0.213 * y, 0.977 * y - 0.213 * x, z);
        for side in [-1., 1.] {
            let pt = |x: f32, y: f32, z: f32| point(x * side, y, z);
            for bank in [0, 1] {
                let start = 6.7 + bank as f32 * 6.9;
                for sign in [-1., 1.] {
                    let panel = |u: f32, v: f32| {
                        pt(start + u, sign * (0.62 + v), 8.8 + 0.23 * u + 0.26 * v)
                    };
                    let w = 6.25;
                    self.poly(
                        &[panel(0., 0.), panel(w, 0.), panel(w, 8.), panel(0., 8.)],
                        0x121c31,
                    );
                    for i in 0..16 {
                        let v = i as f32 * 0.5;
                        let light = (0.48 + side * 0.17 - v * 0.044 + bank as f32 * 0.1).max(0.);
                        self.poly(
                            &[
                                panel(0., v),
                                panel(w, v),
                                panel(w, v + 0.47),
                                panel(0., v + 0.47),
                            ],
                            mix(0x10142a, 0x52629a, light),
                        );
                        self.line(panel(0., v), panel(w, v), 0.8, 0x827369);
                    }
                    for i in 0..=10 {
                        let u = w * i as f32 / 10.;
                        self.line(
                            panel(u, 0.),
                            panel(u, 8.),
                            if i % 5 == 0 { 3. } else { 0.9 },
                            if i % 5 == 0 { 0xcda570 } else { 0x586285 },
                        );
                    }
                    for y in [0., 8.] {
                        self.line(panel(0., y), panel(w, y), 2.4, 0xffdb9f);
                    }
                    self.line(panel(0., 0.), panel(w, 0.), 4., 0x645546);
                }
            }
            for i in 2..14 {
                let x = i as f32 * 1.35;
                for y in [-0.49, 0.49] {
                    self.line(pt(x, y, 8.), pt(x + 1.35, -y, 8.), 4., 0x39404d);
                    self.line(
                        pt(x, y, 8.),
                        pt(x + 1.35, y, 8.),
                        6.,
                        if y > 0. { 0xb9b7ad } else { 0x3e4756 },
                    );
                    self.line(
                        pt(x, y + 0.06, 8.),
                        pt(x + 1.35, y + 0.06, 8.),
                        1.,
                        0xf6e7c6,
                    );
                }
                self.line(pt(x, -0.48, 8.), pt(x, 0.48, 8.), 4., 0x677182);
            }
            for k in [0, 1] {
                let sign = if k == 0 { -1. } else { 1. };
                let a = |x: f32, y: f32| pt(3.5 + x, sign * y, 6. + x * 0.45);
                self.poly(
                    &[a(-0.42, 0.), a(0.42, 0.), a(0.42, 3.5), a(-0.42, 3.5)],
                    0x373b46,
                );
                for i in 0..7 {
                    let y = 1.2 + i as f32 * 0.51;
                    self.line(a(-0.37, y), a(0.37, y + 0.46), 3., 0xb4bec9);
                    self.line(a(0.37, y), a(-0.37, y + 0.46), 3., 0x696670);
                }
                self.line(a(0.42, 0.), a(0.42, 5.5), 4., 0xe2cda7);
                self.line(a(0.42, 5.5), a(0.42, 6.5), 1.2, 0x889aaa);
                let light = a(0.42, 6.5);
                self.halo(light, 21., 0xff471c, 0.7 + 0.5 * (time * 0.08).cos());
                self.dot(light, 2.3, 0xff8977);
            }
            // Cylindrical service modules with longitudinal strips and raised bands.
            for i in 0..28 {
                let a = i as f32 * TAU / 56.;
                let b = (i + 1) as f32 * TAU / 56.;
                let hull = |x: f32, v: f32| pt(x, 1.25 * v.cos(), 5.9 - 1.25 * v.sin());
                let light = (a.cos() * 0.8 + a.sin() * 0.33 + 0.2).clamp(0., 1.);
                self.poly(
                    &[hull(1., a), hull(5.8, a), hull(5.8, b), hull(1., b)],
                    mix(0x1d2633, 0xd8d5c8, light),
                );
                for x in [2.8, 3.15, 4.9, 5.68] {
                    self.line(hull(x, a), hull(x, b), 5., mix(0x0e1521, 0x766c59, light));
                    self.line(
                        hull(x + 0.07, a),
                        hull(x + 0.07, b),
                        2.,
                        mix(0x414855, 0xffebc9, light),
                    );
                }
            }
            for j in 0..5 {
                let x = 3.3 + j as f32 * 0.29;
                self.line(pt(x, -0.22, 4.62), pt(x, 0.21, 4.62), 6., 0x1d2734);
                self.line(pt(x, 0.12, 4.6), pt(x, 0.18, 4.6), 4., 0x7bb4cc);
            }
        }
        // Successive concentric flanges have different depths. The near lip
        // occludes the recessed hatch as the vehicle moves off-axis.
        let ring = |r: f32, a: f32, z: f32| {
            let (x, y) = polar(r, a);
            point(x, y, z)
        };
        let plate = |canvas: &mut Canvas, r: f32, z: f32, color: u32| {
            let points: [P; 96] = std::array::from_fn(|i| ring(r, i as f32 * TAU / 96., z));
            canvas.poly(&points, color);
        };
        let band = |canvas: &mut Canvas,
                    outer: f32,
                    z: f32,
                    inner: f32,
                    iz: f32,
                    lo: u32,
                    hi: u32,
                    count: i32| {
            for i in 0..count {
                let a = i as f32 * TAU / count as f32;
                let b = (i + 1) as f32 * TAU / count as f32;
                let value =
                    (0.16 + 0.85 * (a - 0.67).cos() + 0.09 * (i as f32 * 71.).sin()).clamp(0., 1.);
                canvas.poly(
                    &[
                        ring(outer, a, z),
                        ring(outer, b, z),
                        ring(inner, b, iz),
                        ring(inner, a, iz),
                    ],
                    mix(lo, hi, value),
                );
            }
        };
        plate(self, 3.36, 4.2, 0x101825);
        band(self, 3.34, 4.2, 2.68, 2.4, 0x283443, 0xf8f1de, 32);
        band(self, 2.7, 2.4, 2.53, 2.4, 0x111b2b, 0xb09d82, 48);
        band(self, 2.53, 2.4, 2., 1.6, 0x232c38, 0xa6adb5, 32);
        for i in 0..16 {
            let a = i as f32 * TAU / 16.;
            self.line(ring(3.32, a, 4.1), ring(2.01, a, 1.58), 3., 0x101929);
            self.line(
                ring(3.32, a + 0.015, 4.1),
                ring(2.01, a + 0.015, 1.58),
                1.,
                0x9eabac,
            );
            let lamp = ring(2.79, a + 0.195, 2.6);
            let k = F / (cam.z + 2.6);
            self.dot(lamp, 0.102 * k, 0x161c24);
            self.dot(
                lamp,
                0.052 * k,
                if i % 2 == 0 { 0xffd08c } else { 0x75dcff },
            );
            self.halo(
                lamp,
                0.56 * k,
                if i % 2 == 0 { 0xffac58 } else { 0x4dbeff },
                0.55,
            );
        }
        plate(self, 2.04, 1.65, 0x111a24);
        band(self, 2., 1.6, 1.55, 0.55, 0x364555, 0xf1e1c6, 24);
        band(self, 1.56, 0.55, 1.4, 0.51, 0x0e1521, 0x867654, 40);
        band(self, 1.41, 0.51, 1.23, 0., 0x192938, 0xe7e9de, 48);
        plate(self, 1.235, 0., 0x263542);
        plate(self, 1.07, 0., 0x070b10);
        plate(self, 0.96, 0.55, 0x34404b);
        plate(self, 0.87, 0.57, 0x131e28);
        plate(self, 0.77, 0.6, 0x111924);
        // Recessed access hatch, with sunlit ribs and attachment hardware.
        for i in 0..8 {
            let a = i as f32 * TAU / 8.;
            let k = F / (cam.z + 1.);
            let points: [P; 11] = std::array::from_fn(|j| match j {
                9 => ring(0.24, a + 0.77, 0.6),
                10 => ring(0.24, a + 0.01, 0.6),
                _ => ring(0.757, a + 0.008 + 0.096 * j as f32, 0.6),
            });
            self.poly(
                &points,
                mix(0x182331, 0x43515a, 0.48 + 0.44 * (a - 0.32).cos()),
            );
            self.line(
                ring(0.26, a + 0.01, 0.6),
                ring(0.756, a + 0.01, 0.6),
                k * 0.006,
                0x697078,
            );
            for d in [0.12, 0.65] {
                let p = ring(0.706, a + d, 0.6);
                self.dot(p, k * 0.023, 0x080f17);
                self.dot((p.0 + 0.3, p.1 - 0.7), k * 0.012, 0x73797a);
            }
            let p0 = ring(0.635, a + 0.28, 0.6);
            let p1 = ring(0.635, a + 0.5, 0.6);
            self.line(p0, p1, k * 0.037, 0x070e13);
            self.line(p0, p1, k * 0.012, 0x626971);
        }
        for i in 0..32 {
            let a = (i as f32 + 0.5) * TAU / 32.;
            self.line(ring(1.6, a, 0.6), ring(1.93, a, 1.4), 2., 0x27303a);
            for r in [1.64, 1.87] {
                let b = ring(r, a + 0.04, 0.6 + (r - 1.6) * 2.);
                self.dot(b, 0.025 * F / (cam.z + 1.), 0x13191c);
            }
        }

        for i in 0..48 {
            let a = i as f32 * TAU / 48.;
            let k = F / (cam.z + 0.7);
            let bolt = ring(1.15, a, 0.);
            self.dot(bolt, k * 0.034, 0x080d12);
            self.dot(bolt, k * 0.018, 0xbdc4bb);
            self.line(ring(0.8, a, 0.55), ring(0.855, a, 0.55), 1.8, 0x728590);
            if i % 4 == 0 {
                let sign = if i % 12 == 0 { 0x49ffda } else { 0xffa442 };
                self.poly(
                    &[
                        ring(1.43, a - 0.084, 0.4),
                        ring(1.43, a + 0.084, 0.4),
                        ring(1.02, a + 0.09, 0.),
                        ring(1.02, a - 0.09, 0.),
                    ],
                    0x14191e,
                );
                self.line(
                    ring(1.28, a - 0.06, 0.),
                    ring(1.28, a + 0.06, 0.),
                    k * 0.054,
                    sign,
                );
                self.halo(ring(1.28, a, 0.), k * 0.25, sign, 0.6);
            }
        }
        for i in 0..4 {
            let a = i as f32 * TAU / 4.;
            self.line(
                ring(0.31, a, 0.6),
                ring(0.71, a, 0.6),
                F * 0.072 / (cam.z + 1.),
                0x070e14,
            );
            self.line(
                ring(0.31, a, 0.6),
                ring(0.71, a, 0.6),
                F * 0.035 / (cam.z + 1.),
                0xffdca3,
            );
        }
        let center = ring(0., 0., 0.6);
        let k = F / (cam.z + 1.15);
        self.dot(center, 0.23 * k, 0x101921);
        self.dot(center, 0.17 * k, 0x677783);
        self.dot(center, 0.14 * k, 0x0c151c);
        self.dot(center, 0.034 * k, MINT);
        if k > 98. {
            let p = ring(0.48, 2.37, 0.6);
            self.center(p.0, p.1, (k * 0.088) as u16, 0xafb6b5, "07");
        }
    }
}
