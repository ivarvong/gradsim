use super::*;
const IVORY: u32 = 0xe5dec7;
const PHOSPHOR: u32 = 0xa7ffb0;

impl Canvas<'_> {
    fn dial(&mut self, x: f32, title: &str, value: f32, scale: f32) {
        let y = 996.;
        let point = |r: f32, a: f32| (x + r * libm::sinf(a), y - r * libm::cosf(a));
        for (r, c) in [
            (80., 0x060707),
            (77., 0x5e5e55),
            (75., 0x282c2b),
            (69., 0x07090a),
            (66., 0x121614),
        ] {
            self.dot((x, y), r, c);
        }
        for k in -16i32..=16 {
            let a = k as f32 * 0.127;
            self.line(
                point(62., a),
                point(if k % 4 == 0 { 46. } else { 55. }, a),
                if k % 4 == 0 { 2.4 } else { 1.3 },
                IVORY,
            );
        }
        self.center(x, y + 37., 15, IVORY, title);
        let a = (value / scale).clamp(-1., 1.) * 2.;
        self.line(point(-15., a), point(55., a), 3., 0xffb669);
        self.dot((x, y), 8., 0x777469);
        self.dot((x, y), 5., 0x282725);
    }
    pub(super) fn apollo(&mut self, d: [f32; 48]) {
        let reverse = d[42] > 0.;
        let mode = d[10] as usize;
        let leg = d[18] as usize;
        if !self.img.is_empty() {
            self.canopy();
            self.rect(0., 868., 1920., 212., 0x222626);
        }
        // The optical sight is fixed to the spacecraft. The target moves behind it.
        if mode == 1 {
            let red = 0xff6640;
            for a in 0..64 {
                let p = |k: f32, r: f32| {
                    (
                        960. + r * (k * TAU / 64.).cos(),
                        502. + r * (k * TAU / 64.).sin(),
                    )
                };
                let k = a as f32;
                self.line(p(k, 64.), p(k + 1., 64.), 1.1, red);
                if a % 4 == 0 {
                    self.line(p(k, 57.), p(k, 64.), 1., red);
                }
                if a % 16 == 0 {
                    self.line(p(k, 8.), p(k, 48.), 1.2, red);
                    self.line(p(k, 78.), p(k, 99.), 1., red);
                }
            }
        }
        self.center(
            960.,
            35.,
            18,
            IVORY,
            if reverse {
                "E A G L E     /     L M   5      /      OVERHEAD"
            } else {
                "C O L U M B I A      /      C S M   1 0 7"
            },
        );
        self.dial(510., "PITCH", d[2].to_degrees(), 15.);
        self.dial(1410., "DRIFT", libm::hypotf(d[6], d[20]) * 3.28084, 0.5);
        let direction = if reverse { -1. } else { 1. };
        let yaw = -2. * libm::atan2f(d[32], d[30]).to_degrees() * direction;
        let roll = 2. * libm::atan2f(d[31], d[30]).to_degrees();
        for (x, title, v) in [(346., "YAW", yaw), (1574., "ROLL", roll)] {
            self.rect(x - 62., 931., 124., 94., 0x0a0e0e);
            self.center(x, 958., 17, IVORY, title);
            self.center(
                x,
                995.,
                24,
                if v.abs() < 3. { PHOSPHOR } else { 0xffb557 },
                &super::cockpit::label!("{v:+05.1}"),
            );
        }
        if reverse {
            self.center(185., 956., 18, IVORY, "ASCENT RCS");
            self.center(
                185.,
                998.,
                23,
                0xffb76b,
                &super::cockpit::label!("{:.1} KG", d[25]),
            );
            self.center(1740., 956., 18, IVORY, "TARGET");
            self.center(1740., 998., 21, 0xffb76b, "COLUMBIA");
        } else {
            for (x, labels) in [
                (57., ["SCS", "RCS", "EMS", "CAB"]),
                (1641., ["MAIN", "BUS", "AUX", "DC"]),
            ] {
                for (i, label) in labels.iter().enumerate() {
                    self.center(x + 74. * i as f32, 927., 15, IVORY, label);
                }
            }
        }
        let gap = d[29] * 3.28084;
        for (x, title, value, ok) in [
            (697., "RANGE    FT", gap, true),
            (
                873.,
                "RATE    FPS",
                d[5] * 3.28084,
                (0. ..=0.2).contains(&d[5]),
            ),
            (
                1049.,
                "VERT    FT",
                d[7] * 3.28084,
                d[7].hypot(d[46]) <= 0.18,
            ),
            (
                1225.,
                "LAT     FT",
                d[46] * 3.28084,
                d[7].hypot(d[46]) <= 0.18,
            ),
        ] {
            self.rect(x - 80., 918., 160., 90., 0x040606);
            self.rect(x - 77., 921., 154., 84., 0x0d1b13);
            let color = if !ok {
                0xff875a
            } else if reverse {
                0xffcd76
            } else {
                PHOSPHOR
            };
            self.center(x, 947., 17, IVORY, title);
            let value = if value.abs() < 0.005 { 0. } else { value };
            self.center(x, 991., 33, color, &super::cockpit::label!("{value:+07.2}"));
            self.halo((x, 974.), 75., color, 0.14);
        }
        let status = match mode {
            0 => "APOLLO 11     /     ENTER  PILOT      SPACE  DEMO      2  CREW",
            2 => "HOLD    /    ENTER TO RESUME",
            3 => "CONTACT    /    HARD DOCK    /    ENTER FOR NEXT APPROACH",
            4.. => "CONTACT LIMIT EXCEEDED    /    ENTER TO RETRY",
            _ if leg == 5 || leg == 7 => "HOLD    /    ENTER TO CLEAR    /    CREW  RIGHT SHIFT",
            _ if leg == 11 => "PROBE ENGAGED     /     SOFT CAPTURE",
            _ if reverse && d[14] > 0. => {
                "EAGLE     /     STATION KEEPING     /     V   CHANGE VIEW"
            }
            _ if reverse => "EAGLE     /     OBSERVER     /     V   RETURN TO COLUMBIA",
            _ if leg == 9 => "ABORT    /    BACKING AWAY",
            _ if leg != 8 => "GUIDANCE    /    APPROACH",
            _ if d[13] > 0. => "AUTO DOCK     /     V   EAGLE VIEW",
            _ => "MANUAL     /     WASD   THRUST     ARROWS   TRIM     SPACE   AUTO",
        };
        self.center(960., 1051., 18, IVORY, status);
    }
}

// Reduced, deterministic CPU view for the Linux framebuffer and headless crossplay.
impl Canvas<'_> {
    pub(super) fn lunar_scene(&mut self, d: [f32; 48]) {
        self.img.fill(0x040405);
        let f = 1330.;
        let limb = libm::tanf(libm::acosf(1_737_400. / (1_737_400. + d[26])) - 0.224 + d[2]) * f;
        if d[42] == 0. && limb.is_finite() && d[2].abs() < 1.3 {
            for x in 0..1920 {
                let y0 =
                    (502. + limb + ((x as f32 - 960.) / 103.).powi(2)).clamp(0., 1080.) as usize;
                for y in y0..1080 {
                    let mut a =
                        (x as u32).wrapping_mul(0x7feb352d) ^ (y as u32).wrapping_mul(0x846ca68b);
                    a = (a ^ (a >> 16)).wrapping_mul(0x85ebca6b);
                    let v = 66 + (a >> 26);
                    self.img[y * 1920 + x] = v * 0x010101;
                }
            }
        }
        if d[42] == 0. && d[22] > 0.1 && matches!(d[18] as i32, 8 | 10 | 11) {
            let x = 960. + f * d[24] / d[22];
            let y = 502. + f * libm::tanf(d[2] - libm::atanf(d[23] / d[22]));
            self.dot((x, y), 23., 0x5381b7);
            self.dot((x - 10., y + 6.), 21., 0x040405);
        }
        let reverse = d[42] > 0.;
        let (x0, y0, z0) = if reverse {
            (d[45], d[44], d[43])
        } else {
            (d[19], d[1], d[0])
        };
        // Transform each target vertex into the selected observer's optical frame.
        let (w, i, j, k) = (d[30], -d[31], if reverse { d[32] } else { -d[32] }, -d[33]);
        let eye = if reverse { 1.45 } else { 0.55 };
        let pt = |x: f32, y: f32, z: f32| {
            let (a, b, c) = (
                z - z0,
                x * 0.208 + y * 0.978 - y0,
                x * 0.978 - y * 0.208 - x0,
            );
            let (l, m, n) = (
                2. * (j * c - k * b),
                2. * (k * a - i * c),
                2. * (i * b - j * a),
            );
            let depth = a + w * l + j * n - k * m + eye;
            let scale = f / depth.max(0.18);
            (
                960. + (c + w * n + i * m - j * l) * scale,
                502. - (b + w * m + k * l - i * n) * scale,
            )
        };
        if 1. - 2. * (j * j + k * k) < 0.25 {
            return;
        }
        let k = f / (-z0 + eye).max(0.3);
        if reverse {
            for (r, z, color) in [
                (1.98, 3.62, 0x4f5256),
                (1.87, 3.38, 0xaba898),
                (0.65, 0.76, 0x242728),
                (0.52, 0.7, 0xc1bda5),
                (0.43, 0.68, 0x222427),
                (0.11, 0.2, 0xaab0ad),
                (0.06, 0., 0x131517),
            ] {
                self.dot(pt(0., 0., z), r * f / (z - z0 + eye).max(0.3), color);
            }
            for n in 0..32 {
                let a = n as f32 * TAU / 32.;
                let (x, y) = (libm::cosf(a), libm::sinf(a));
                self.line(
                    pt(x * 0.67, y * 0.67, 1.),
                    pt(x * 1.9, y * 1.9, 3.5),
                    1.,
                    0x494b4c,
                );
            }
            return;
        }
        for sign in [-1., 1.] {
            self.dot(pt(1.13 * sign, 0., 1.35), 0.55 * k, 0xb38136);
            self.line(
                pt(sign * 0.5, 1.2, 0.8),
                pt(sign * 1.4, 2.27, 0.8),
                1.6,
                IVORY,
            );
            for t in [-1., 1.] {
                let pod = pt(sign * 1.51, t * 1.085, 0.71);
                self.line(pt(sign * 0.65, t * 0.7, 0.71), pod, k * 0.083, 0xaaa599);
                self.dot(pod, k * 0.134, 0xb08a4e);
                self.dot(pod, k * 0.086, 0x111417);
            }
        }
        self.poly(
            &[
                pt(-0.96, 1.8, 0.7),
                pt(0.96, 1.8, 0.7),
                pt(1., -0.95, 0.7),
                pt(0.6, -1.46, 0.7),
                pt(-0.6, -1.46, 0.7),
                pt(-1., -0.95, 0.7),
            ],
            0xbcb6a6,
        );
        self.dot(pt(-1.27, 0.73, 0.43), 0.32 * k, IVORY);
        self.dot(pt(1.16, -0.68, 0.36), 0.21 * k, 0x898476);
        for (r, c) in [
            (0.60, 0x4e4c48),
            (0.51, IVORY),
            (0.45, 0x151718),
            (0.41, 0x706d66),
            (0.09, 0x101011),
        ] {
            self.dot(pt(0., 0., 0.), r * k, c);
        }
    }
}
