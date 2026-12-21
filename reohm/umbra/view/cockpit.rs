use super::*;
// All labels are short ASCII strings. Format in place without per-frame heap traffic.
pub(super) struct Label {
    pub(super) data: [u8; 128],
    pub(super) len: usize,
}
impl std::fmt::Write for Label {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        let end = self.len + s.len();
        self.data
            .get_mut(self.len..end)
            .ok_or(std::fmt::Error)?
            .copy_from_slice(s.as_bytes());
        self.len = end;
        Ok(())
    }
}
impl std::ops::Deref for Label {
    type Target = str;
    fn deref(&self) -> &str {
        std::str::from_utf8(&self.data[..self.len]).unwrap()
    }
}
macro_rules! label{($($t:tt)*)=>{{
 use std::fmt::Write;
 let mut out=super::cockpit::Label{data:[0;128],len:0};
 let _=write!(out,$($t)*);out
}}}

pub(super) use label;
impl Canvas<'_> {
    pub(super) fn canopy(&mut self) {
        // Angled laminated window, structural ribs and countersunk fasteners.
        for sign in [-1., 1.] {
            let p = |x: f32, y: f32| (960. + sign * x, y);
            let rim = |offset: f32| {
                [
                    p(0., offset - 6.),
                    p(606., offset),
                    p(793. + offset * 0.3, 163.),
                    p(934. + offset * 0.55, 690.),
                    p(722., 891. - offset),
                ]
            };
            for (offset, width, c) in [
                (29., 4., 0x8a969f),
                (17., 18., 0x202936),
                (5., 10., 0x080d18),
            ] {
                let pts = rim(offset);
                for j in 1..pts.len() {
                    self.line(pts[j - 1], pts[j], width, c);
                }
            }
            self.poly(
                &[
                    p(572., 0.),
                    p(960., 0.),
                    p(960., 866.),
                    p(738., 875.),
                    p(906., 680.),
                    p(770., 175.),
                ],
                0x06090e,
            );
            self.poly(
                &[
                    p(595., 0.),
                    p(738., 0.),
                    p(870., 103.),
                    p(960., 422.),
                    p(960., 693.),
                    p(916., 685.),
                    p(783., 163.),
                ],
                0x19212d,
            );
            self.poly(
                &[
                    p(675., 0.),
                    p(738., 0.),
                    p(870., 103.),
                    p(960., 422.),
                    p(960., 555.),
                    p(832., 131.),
                ],
                0x303846,
            );
            self.line(
                p(784., 165.),
                p(916., 686.),
                5.,
                if sign > 0. { 0xb18d65 } else { 0x506179 },
            );
            self.line(p(806., 156.), p(942., 680.), 9., 0x0a0f17);
            self.line(p(846., 114.), p(956., 501.), 4., 0x111920);
            for i in 0..5 {
                let x = 801. + i as f32 * 28.;
                let y = 187. + i as f32 * 110.;
                self.dot(p(x, y), 10., 0x050910);
                self.dot(p(x, y - 1.), 6., 0x495160);
                self.dot(p(x, y), 3.5, 0x151b25);
            }
            for i in 0..10 {
                self.line(
                    p(835. + 3. * i as f32, 203. + 11. * i as f32),
                    p(852. + 3. * i as f32, 202. + 11. * i as f32),
                    6.,
                    0x090f14,
                );
            }
        }
        self.poly(
            &[(540., 0.), (1380., 0.), (1320., 49.), (600., 49.)],
            0x090e16,
        );
        self.rect(612., 47., 695., 3., 0x333c47);
        for i in 0..7 {
            self.rect(
                845. + 34. * i as f32,
                19.,
                20.,
                4.,
                if i == 3 { MINT } else { 0x293d4b },
            );
        }
    }
    fn panel(&mut self, d: &[f32; 48]) {
        for side in [-1., 1.] {
            let p = |x: f32, y: f32| (960. + side * x, y);
            self.poly(
                &[
                    p(0., 1080.),
                    p(0., 865.),
                    p(470., 865.),
                    p(611., 815.),
                    p(830., 786.),
                    p(960., 680.),
                    p(960., 1080.),
                ],
                0x46515c,
            );
            self.poly(
                &[
                    p(0., 1080.),
                    p(0., 872.),
                    p(470., 873.),
                    p(610., 821.),
                    p(835., 793.),
                    p(960., 690.),
                    p(960., 1080.),
                ],
                0x080d13,
            );
            self.poly(
                &[
                    p(543., 1080.),
                    p(594., 844.),
                    p(856., 812.),
                    p(955., 755.),
                    p(955., 1080.),
                ],
                0x17202a,
            );
            self.poly(
                &[p(580., 1080.), p(616., 864.), p(861., 837.), p(922., 1080.)],
                0x070d13,
            );
            for i in 0..4 {
                let x = 640. + i as f32 * 56.;
                let y = 896. - i as f32 * 6.;
                self.line(p(x, y), p(x + 37., y - 4.), 27., 0x202a32);
                let color = if i == 0 {
                    AMBER
                } else if i == 1 {
                    MINT
                } else {
                    0x344353
                };
                self.line(p(x + 5., y - 6.), p(x + 31., y - 9.), 5., color);
                if i < 2 {
                    self.halo(p(x + 15., y - 7.), 27., color, 0.42);
                }
                for j in 0..3 {
                    self.line(
                        p(x, y + 27. + j as f32 * 7.),
                        p(x + 32., y + 23. + j as f32 * 7.),
                        2.,
                        0x384452,
                    );
                }
                let center = p(x + 8., y + 92.);
                self.dot(center, 25., 0x37404a);
                self.dot(center, 21., 0x0c1218);
                self.line(center, p(x + 12., y + 74.), 3., 0xb1c0c4);
            }
            self.line(p(590., 837.), p(514., 1080.), 8., 0x252c39);
        }
        self.poly(
            &[
                (333., 1080.),
                (396., 861.),
                (530., 820.),
                (1390., 820.),
                (1524., 861.),
                (1587., 1080.),
            ],
            0x252f3b,
        );
        self.poly(
            &[
                (352., 1080.),
                (409., 873.),
                (531., 834.),
                (1389., 834.),
                (1511., 873.),
                (1568., 1080.),
            ],
            0x070a11,
        );
        self.line((530., 823.), (1390., 823.), 3., 0x616d77);
        self.rect(458., 869., 1004., 187., 0x09141e);
        self.rect(458., 869., 1004., 2., 0x526674);
        let values = [
            ("CLOSURE", d[5], "M/S", d[5] >= 0. && d[5] <= 0.2),
            ("OFFSET", d[7], "M", d[7].hypot(d[19]) <= 0.18),
            ("DRIFT", d[6], "M/S", d[6].hypot(d[20]) <= 0.08),
            (
                "PITCH",
                d[2].to_degrees(),
                "DEG",
                d[2].abs() <= 3f32.to_radians(),
            ),
            (
                "RATE",
                d[3].to_degrees(),
                "DEG/S",
                d[3].abs() <= 0.6f32.to_radians(),
            ),
        ];
        for (i, (title, value, unit, safe)) in values.into_iter().enumerate() {
            let x = 560. + 200. * i as f32;
            let c = if safe { MINT } else { AMBER };
            if i != 0 {
                self.rect(x - 100., 903., 1., 113., 0x27404c);
            }
            self.center(x, 913., 21, DIM, title);
            let val = if value.abs() < 0.005 { 0. } else { value };
            self.center(
                x,
                970.,
                if value.abs() >= 100. { 32 } else { 40 },
                c,
                &label!("{val:+.2}"),
            );
            let limit = ["0.20", "0.18", "0.08", "3.0", "0.6"][i];
            self.center(x, 1005., 18, DIM, &label!("{unit}  /  {limit}"));
            self.rect(x - 33., 1031., 66., 3., c);
        }
    }
    pub(super) fn overlay(&mut self, cam: &Lens, d: [f32; 48]) {
        if d[27] == 2. {
            self.apollo(d);
            return;
        }
        let mode = d[10] as u8;
        let ready = mode == 0;
        let leg = (d[18] as usize).min(10);
        let stage = [
            "PHASING",
            "RAISE BURN",
            "TRANSFER",
            "MATCH BURN",
            "ACQUIRE",
            "250 M HOLD",
            "APPROACH",
            "30 M HOLD",
            "FINAL",
            "RETREAT",
            "DOCKED",
        ][leg];
        let crew = d[14] > 0.;
        let gate = leg == 5 || leg == 7;
        let radar = d[29] > 40.;
        let live = mode < 3;
        let sun = (1320., MID.1 + F * ((-254. / F).atan() + d[2]).tan());
        if cam.c > 0.4
            && sun.1 > 0.
            && sun.1 < 830.
            && (if self.img.is_empty() {
                false
            } else {
                self.img[sun.1 as usize * 1920 + 1320] >> 24 == 255
            })
        {
            self.halo(sun, 211., 0xffb766, 0.58);
            self.halo(sun, 85., 0xffdb9c, 1.35);
            self.dot(sun, 19., 0xfffee2);
            for i in 1..=6 {
                let f = i as f32 * 0.27;
                self.halo(
                    (sun.0 + (960. - sun.0) * f, sun.1 + (502. - sun.1) * f),
                    10. + i as f32 * 8.,
                    if i % 2 == 1 { 0xc98148 } else { 0x4982de },
                    0.14,
                );
            }
            for i in -35..=35 {
                let x = sun.0 + 10. * i as f32;
                self.tint(
                    &[
                        (x, sun.1 - 1.),
                        (x + 10., sun.1 - 1.),
                        (x + 10., sun.1 + 1.),
                        (x, sun.1 + 1.),
                    ],
                    0xffe5b7,
                    (120. / (1. + (i as f32 / 6.).powi(2))) as u8,
                );
            }
        }
        let (cx, cy) = MID;
        let target = cam.project(0., 0., 0.);
        let hit = d[8] >= 0. && live;
        let beam = if d[9].hypot(d[19]) <= 0.18 {
            MINT
        } else {
            0xff5540
        };
        if hit {
            self.halo(MID, 32., beam, 1.6);
            self.dot(MID, 3., WHITE);
            self.line((cx - 16., cy), (cx + 16., cy), 1.7, beam);
            self.line((cx, cy - 16.), (cx, cy + 16.), 1.7, beam);
        }
        if cam.c > 0.3 && live {
            let span = (F * 1.7 / (cam.z + 0.55)).clamp(84., 288.);
            for a in [-1., 1.] {
                for b in [-1., 1.] {
                    let p = (target.0 + a * span, target.1 + b * span);
                    self.line(p, (p.0 - 19. * a, p.1), 2., MINT);
                    self.line(p, (p.0, p.1 - 19. * b), 2., MINT);
                }
            }
            for i in -14i32..=14 {
                self.rect(
                    cx - 365.,
                    cy + i as f32 * 13.,
                    if i % 5 == 0 { 23. } else { 8. },
                    1.5,
                    0x82c2cd,
                );
            }
            let dy = (target.1 - cy).clamp(-177., 177.);
            self.poly(
                &[
                    (cx - 337., cy + dy),
                    (cx - 324., cy + dy - 7.),
                    (cx - 324., cy + dy + 7.),
                ],
                MINT,
            );
        }
        self.canopy();
        for i in 0..2 {
            let x = if i == 0 { 85. } else { 1810. };
            for j in 0..6 {
                let y = 561. + j as f32 * 18.;
                self.rect(x, y, 23., 7., if j == 3 { 0xffaf54 } else { 0x566472 });
            }
        }

        // Instrument glass over the top seal.
        self.tint(
            &[(295., 75.), (1625., 75.), (1589., 151.), (331., 151.)],
            0x02080f,
            212,
        );
        self.txt(352., 124., 29, WHITE, "U M B R A");
        self.txt(
            572.,
            122.,
            21,
            DIM,
            &label!(
                "{:.1} KM   T+{:02}:{:02}   {:.0}X",
                d[26] / 1000.,
                d[12] as u32 / 3600,
                d[12] as u32 / 60 % 60,
                d[21]
            ),
        );
        self.txt(
            1020.,
            122.,
            21,
            MINT,
            if crew {
                "TWO CREW"
            } else if leg != 8 {
                "GUIDANCE"
            } else if d[13] > 0. {
                "AUTO DOCK"
            } else {
                "MANUAL"
            },
        );
        self.txt(
            1280.,
            122.,
            21,
            WHITE,
            &label!("0{}   /   {stage}", d[11] as u8 + 1),
        );
        self.tint(
            &[(207., 225.), (448., 225.), (448., 366.), (207., 366.)],
            0x040c14,
            214,
        );
        self.rect(207., 225., 3., 141., if hit { beam } else { DIM });
        self.txt(
            228.,
            257.,
            19,
            DIM,
            if radar {
                "RADAR  /  RANGE"
            } else {
                "LASER  /  RANGE"
            },
        );
        self.txt(
            228.,
            308.,
            39,
            WHITE,
            &if hit {
                label!("{:05.2} M", d[8])
            } else if radar {
                label!("{:.1} M", d[29])
            } else if live {
                label!("NO LOCK")
            } else {
                label!("OFF")
            },
        );
        self.txt(
            228.,
            345.,
            20,
            if hit { beam } else { DIM },
            &if hit {
                label!("MISS {:+.2} M", d[9])
            } else {
                label!("SIDE {:+.2} M", d[19])
            },
        );
        self.tint(
            &[(1482., 225.), (1700., 225.), (1700., 339.), (1482., 339.)],
            0x040c14,
            219,
        );
        self.txt(1500., 258., 19, DIM, "PROPELLANT");
        self.txt(1500., 302., 32, WHITE, &label!("{:.2} KG", d[4]));
        self.rect(1500., 318., 179., 5., 0x33505e);
        self.rect(1500., 318., 179. * (d[4] / 10.).clamp(0., 1.), 5., AMBER);
        if live && leg <= 3 {
            // Relative track for a near-circular transfer. The bright marker uses measured coordinates.
            self.tint(
                &[(522., 534.), (1398., 534.), (1398., 706.), (522., 706.)],
                0x030d18,
                218,
            );
            self.txt(550., 569., 19, DIM, "RELATIVE TRACK   /   PORT 07");
            self.txt(
                1090.,
                569.,
                19,
                MINT,
                &label!(
                    "{}  {:.1} S",
                    ["RAISE IN", "BURN", "MATCH IN", "BURN"][leg],
                    d[22].max(0.)
                ),
            );
            let project = |x: f32, y: f32| (1350. + x * 0.195, 600. - 0.136 * y);
            for y in [0., -300., -600.] {
                self.line(project(-4050., y), project(0., y), 1., 0x27404c);
            }
            let mut prev = project(-4050., -600.);
            for i in 0..=100 {
                let a = std::f32::consts::PI * i as f32 / 100.;
                let next = project(-1666. + 450. * a + 600. * a.sin(), -300. * (1. + a.cos()));
                self.line(prev, next, 2., 0x7096aa);
                prev = next;
            }
            self.line(prev, project(0., 0.), 2., MINT);
            self.dot(project(0., 0.), 5., MINT);
            let marker = project(d[0], d[1]);
            self.halo(marker, 25., AMBER, 0.8);
            self.dot(marker, 6., AMBER);
        }
        if live && leg >= 4 {
            self.tint(
                &[(207., 391.), (448., 391.), (448., 479.), (207., 479.)],
                0x040c14,
                214,
            );
            self.txt(228., 425., 19, DIM, &label!("SIDE  {:+.2} M", d[19]));
            self.txt(
                228.,
                460.,
                19,
                if d[20].abs() > 0.08 { AMBER } else { MINT },
                &label!("RATE  {:+.2} M/S", d[20]),
            );
            if crew {
                self.txt(1496., 382., 19, WHITE, &label!("HUB  {:.1} KG", d[25]));
            }
        }
        let clearance = label!(
            "{}    /    {}",
            if d[23] > 0. {
                "PILOT GO"
            } else {
                "PILOT  ENTER"
            },
            if d[24] > 0. {
                "STATION GO"
            } else {
                "STATION  RSHIFT OR REMOTE ENTER"
            }
        );
        let message = match mode {
            0 => "ENTER  MISSION     2  CREW     SPACE  DEMO     1  PRACTICE",
            1 if gate && crew => &clearance,
            1 if gate && d[13] == 0. => "HOLDING    /    ENTER TO PROCEED",
            1 if leg == 9 => "RETREAT    /    RETURNING TO 250 M",
            1 if leg == 6 => "CLOSING TO 30 M    /    B  RETREAT",
            1 if leg != 8 => "FLIGHT COMPUTER    /    GUIDANCE ACTIVE",
            1 if d[13] > 0. => "AUTO DOCK    /    MOVE TO OVERRIDE",
            1 if d[5] > 0.2 && d[8] >= 0. && d[8] < d[5] * d[5] / 0.70 + 0.8 => {
                "BRAKE    /    REVERSE THRUST"
            }
            1 => "WASD  THRUST   ARROWS  PITCH + SIDE   SPACE  AUTO   B  RETREAT",
            2 => "PAUSED    /    ENTER TO RESUME",
            3 => "HARD DOCK    /    ENTER FOR NEXT APPROACH",
            4 => "MISSED PORT    /    ENTER TO RETRY",
            5 => "HARD CONTACT    /    ENTER TO RETRY",
            6 => "ATTITUDE LIMIT    /    ENTER TO RETRY",
            _ => "OUT OF BOUNDS    /    ENTER TO RETRY",
        };
        let w = message.len() as f32 * 7.2 + 28.;
        self.tint(
            &[
                (cx - w, 732.),
                (cx + w, 732.),
                (cx + w - 14., 788.),
                (cx - w + 14., 788.),
            ],
            0x030b13,
            220,
        );
        self.center(
            cx,
            768.,
            22,
            if ready || mode == 3 {
                MINT
            } else if mode > 3 {
                AMBER
            } else {
                WHITE
            },
            message,
        );
        self.panel(&d);
    }
}
