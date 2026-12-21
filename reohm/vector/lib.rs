use std::cell::RefCell;
use std::f32::consts::TAU;
#[link(wasm_import_module = "r")]
extern "C" {
    fn line(x: i32, y: i32, u: i32, v: i32, c: i32);
    fn rect(x: i32, y: i32, w: i32, h: i32, c: i32);
    fn text(x: i32, y: i32, s: i32, c: i32, p: *const u8, n: i32);
}
const AQUA: i32 = 0x144ffed;
const PINK: i32 = 0x1ff347e;
const GOLD: i32 = 0x1ffe75b;
const ICE: i32 = 0xf1faff;
const DIM: i32 = 0x8ea2c9;
fn label(x: i32, y: i32, size: i32, c: i32, t: &str) {
    unsafe { text(x, y, size, c & 0xffffff, t.as_ptr(), t.len() as i32) }
}
fn block(x: i32, y: i32, w: i32, h: i32, c: i32) {
    unsafe { rect(x, y, w, h, c & 0xffffff) }
}
fn ln(x: i32, y: i32, u: i32, v: i32, c: i32) {
    unsafe { line(x, y, u, v, c) }
}
#[derive(Clone, Copy, Default)]
struct V(f32, f32);
impl V {
    fn add(self, b: V) -> V {
        V(self.0 + b.0, self.1 + b.1)
    }
    fn mul(self, s: f32) -> V {
        V(self.0 * s, self.1 * s)
    }
    fn sub(self, b: V) -> V {
        self.add(b.mul(-1.))
    }
    fn len(self) -> f32 {
        (self.0 * self.0 + self.1 * self.1).sqrt()
    }
    fn unit(self) -> V {
        self.mul(1. / self.len().max(0.001))
    }
    fn perp(self) -> V {
        V(-self.1, self.0)
    }
    fn to(self, b: V, c: i32) {
        ln(self.0 as i32, self.1 as i32, b.0 as i32, b.1 as i32, c)
    }
    fn rotate(a: f32) -> V {
        V(a.cos(), a.sin())
    }
}
fn ring(p: V, r: f32, n: i32, a: f32, c: i32) {
    let mut last = p.add(V::rotate(a).mul(r));
    for i in 1..=n {
        let next = p.add(V::rotate(a + TAU * i as f32 / n as f32).mul(r));
        last.to(next, c);
        last = next;
    }
}
fn ship(p: V, d: V, s: f32, boost: bool, color: i32) {
    let at = |x: f32, y: f32| p.add(d.mul(x * s)).add(d.perp().mul(y * s));
    for side in [-1., 1.] {
        let wing = at(-0.92, 0.84 * side);
        wing.to(at(1.28, 0.), color);
        wing.to(at(-0.45, 0.), color);
        at(-0.45, 0.).to(at(1.28, 0.), 0x2286da);
        at(-0.22, 0.25 * side).to(at(0.73, 0.), ICE);
        at(-0.22, 0.25 * side).to(at(-0.22, 0.), color);
        let engine = at(-0.76, 0.48 * side);
        engine.to(at(if boost { -2.15 } else { -1.26 }, 0.48 * side), GOLD);
    }
}
fn foe(p: V, s: f32, a: f32, heavy: bool) {
    let c = if heavy { GOLD } else { PINK };
    ring(p, s, 4, a, c);
    ring(p, s * 0.55, 4, -a, c & 0x99447f);
    ring(p, s * 0.19, 4, a, ICE);
}
#[derive(Clone, Copy)]
struct Body {
    p: V,
    d: V,
    life: i32,
    c: i32,
}
#[derive(PartialEq, Clone, Copy)]
enum Mode {
    Title,
    Play,
    Pause,
    Over,
}
#[derive(Clone, Copy)]
struct Pilot {
    hp: i32,
    p: V,
    aim: V,
    dash: V,
    cool: i32,
    shield: i32,
    fire: i32,
    color: i32,
}
impl Pilot {
    fn new(x: f32, color: i32) -> Self {
        Self {
            hp: 3,
            p: V(x, 190.),
            aim: V(if x > 320. { -1. } else { 1. }, 0.),
            dash: V::default(),
            cool: 0,
            shield: 60,
            fire: 0,
            color,
        }
    }
}
struct Game {
    mode: Mode,
    t: i32,
    age: i32,
    rng: u32,
    score: u32,
    pilots: Vec<Pilot>,
    enemies: Vec<Body>,
    shots: Vec<Body>,
    sparks: Vec<Body>,
    sound: i32,
    shake: i32,
}
impl Game {
    fn new() -> Self {
        Self {
            mode: Mode::Title,
            t: 0,
            age: 0,
            rng: 17,
            score: 0,
            pilots: vec![Pilot::new(320., AQUA)],
            enemies: vec![],
            shots: vec![],
            sparks: vec![],
            sound: 0,
            shake: 0,
        }
    }
    fn rand(&mut self) -> f32 {
        self.rng = self.rng.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.rng >> 8) as f32 / 16777216.
    }
    fn burst(&mut self, p: V, c: i32, n: i32) {
        for _ in 0..n {
            let d = V::rotate(self.rand() * TAU).mul(0.7 + 3.5 * self.rand());
            self.sparks.push(Body { p, d, life: 19, c });
        }
    }
    fn wave(&self) -> i32 {
        1 + self.age / 720
    }
    fn step(&mut self, inputs: [(i32, i32); 2]) {
        let f = inputs[0].1 | inputs[1].1;
        self.sound = 0;
        if f & 16 != 0 {
            *self = Self::new();
            return;
        }
        match self.mode {
            Mode::Title | Mode::Over => {
                self.t += 1;
                if f & 35 != 0 && (self.mode == Mode::Title || self.t > 25) {
                    let duo = f & 32 != 0 || self.pilots.len() == 2;
                    *self = Self::new();
                    if duo {
                        self.pilots = vec![Pilot::new(230., AQUA), Pilot::new(410., 0x1ffc060)];
                    }
                    self.mode = Mode::Play;
                    self.sound = 4;
                }
                return;
            }
            Mode::Pause => {
                if f & 3 != 0 {
                    self.mode = Mode::Play;
                }
                return;
            }
            Mode::Play => {
                if f & 10 != 0 {
                    self.mode = Mode::Pause;
                    return;
                }
            }
        }
        self.t += 1;
        self.shake = (self.shake - 1).max(0);
        let duo = self.pilots.len() == 2;
        for (idx, &(sticks, f)) in inputs.iter().take(self.pilots.len()).enumerate() {
            let mut pilot = self.pilots[idx];
            if pilot.hp <= 0 {
                continue;
            }
            let [a, b, c, d] = sticks.to_le_bytes().map(|v| v as i8 as f32 / 127.);
            let mv = V(a, b);
            let mut aim = V(c, d);
            let assist = duo && aim.len() < 0.2;
            if assist {
                if let Some(enemy) = self
                    .enemies
                    .iter()
                    .min_by_key(|e| e.p.sub(pilot.p).len() as i32)
                {
                    let delta = enemy.p.sub(pilot.p);
                    if delta.len() < 145. {
                        aim = delta.unit();
                    }
                }
            }

            pilot.cool -= 1;
            pilot.shield -= 1;
            pilot.fire -= 1;

            if aim.len() > 0.2 {
                pilot.aim = aim.unit();
            }
            if f & 4 != 0 && pilot.cool <= 0 {
                pilot.dash = if mv.len() > 0.2 { mv.unit() } else { pilot.aim };
                pilot.cool = 72;
                pilot.shield = pilot.shield.max(13);
                self.sound = 4;
            }
            if pilot.cool > 64 {
                self.burst(pilot.p, pilot.color, 3);
                pilot.p = pilot.p.add(pilot.dash.mul(8.));
            } else {
                pilot.p = pilot.p.add(mv.mul(2.95 / mv.len().max(1.)));
            }
            pilot.p = V(pilot.p.0.clamp(17., 623.), pilot.p.1.clamp(45., 341.));
            if aim.len() > 0.2 && pilot.fire <= 0 {
                pilot.fire = if assist { 12 } else { 6 };
                self.sound = self.sound.max(1);
                self.shots.push(Body {
                    p: pilot.p.add(pilot.aim.mul(10.)),
                    d: pilot.aim.mul(7.5),
                    life: 92,
                    c: if duo { pilot.color } else { GOLD },
                });
            }
            self.pilots[idx] = pilot;
        }
        let wave = self.wave();
        let interval = if duo {
            (24 - 3 * wave).max(7)
        } else {
            (41 - 4 * wave).max(12)
        };
        if self.age % 720 % interval == 0 || self.age % 720 == 9 || self.age % 720 == 18 {
            let x = self.rand() * 608. + 16.;
            let y = self.rand() * 284. + 48.;
            let p = match (self.rand() * 4.) as u32 {
                0 => V(x, 40.),
                1 => V(x, 345.),
                2 => V(13., y),
                _ => V(627., y),
            };
            let heavy = wave >= 2 && self.rand() < 0.28;
            let spiral = wave >= 3 && !heavy && self.rand() < 0.36;
            let speed = (0.83 + wave.min(12) as f32 * 0.14 + self.rand() * 0.27)
                * if heavy { 0.68 } else { 1. };
            let p = if self
                .pilots
                .iter()
                .any(|pilot| pilot.hp > 0 && p.sub(pilot.p).len() < 115.)
            {
                V(640. - p.0, 380. - p.1)
            } else {
                p
            };
            self.enemies.push(Body {
                p,
                d: V(speed, if spiral { 1. } else { 0. }),
                life: if heavy { 3 } else { 1 },
                c: if heavy {
                    GOLD
                } else if spiral {
                    0x1be83ff
                } else {
                    PINK
                },
            });
        }
        self.age += 1;
        self.shots.retain_mut(|s| {
            s.p = s.p.add(s.d);
            s.life -= 1;
            s.life > 0 && (6.0..635.).contains(&s.p.0) && (33.0..354.).contains(&s.p.1)
        });
        self.sparks.retain_mut(|s| {
            s.p = s.p.add(s.d);
            s.d = s.d.mul(0.94);
            s.life -= 1;
            s.life > 0
        });
        for i in (0..self.enemies.len()).rev() {
            let mut e = self.enemies[i];
            let Some(target) = self
                .pilots
                .iter()
                .filter(|p| p.hp > 0)
                .min_by_key(|p| p.p.sub(e.p).len() as i32)
            else {
                break;
            };
            let dir = target.p.sub(e.p).unit();
            e.p = e.p.add(dir.mul(e.d.0)).add(
                dir.perp()
                    .mul(e.d.1 * 2.3 * (self.age as f32 * 0.057).sin()),
            );
            let r = if e.c == GOLD { 13. } else { 9. };
            if let Some(j) = self.shots.iter().position(|b| b.p.sub(e.p).len() < r + 3.) {
                self.shots.swap_remove(j);
                e.life -= 1;
                if e.life == 0 {
                    self.score += if e.c == GOLD { 300 } else { 100 };
                    self.shake = 2;
                    self.sound = 2;
                }
                self.burst(e.p, e.c, if e.life == 0 { 16 } else { 5 });
            }
            if let Some(pilot) = self
                .pilots
                .iter_mut()
                .find(|p| e.life > 0 && p.hp > 0 && p.shield <= 0 && p.p.sub(e.p).len() < r + 6.)
            {
                pilot.hp -= 1;
                pilot.shield = 95;
                let (point, color) = (pilot.p, pilot.color);
                self.shake = 6;
                self.sound = 3;
                self.burst(point, color, 28);
                e.life = 0;
                if self.pilots.iter().all(|p| p.hp == 0) {
                    self.mode = Mode::Over;
                    self.t = 0;
                }
            }
            if e.life <= 0 {
                self.enemies.swap_remove(i);
            } else {
                self.enemies[i] = e;
            }
        }
    }
}
fn stars(t: i32) {
    for i in 1i32..150 {
        let x = (i * i * 17 + i * 7 - t / (3 + i % 8)).rem_euclid(640);
        let y = (i * 213 + i * i * 11) % 359;
        block(
            x,
            y,
            if i % 9 == 0 { 2 } else { 1 },
            1,
            if i % 7 == 0 { DIM } else { 0x384275 },
        );
    }
}
fn logo(x: i32, y: i32) {
    let letters = [
        [17, 17, 17, 17, 17, 10, 4],
        [31, 16, 16, 30, 16, 16, 31],
        [15, 16, 16, 16, 16, 16, 15],
        [31, 4, 4, 4, 4, 4, 4],
        [14, 17, 17, 17, 17, 17, 14],
        [30, 17, 17, 30, 20, 18, 17],
    ];
    for shadow in [true, false] {
        for (j, g) in letters.iter().enumerate() {
            for row in 0..7 {
                for k in 0..5 {
                    if g[row] & (16 >> k) != 0 {
                        for i in 0..10 {
                            let dy = row as i32 * 10 + i;
                            let c = if shadow {
                                0x3734ae
                            } else if dy < 34 {
                                ICE
                            } else {
                                0x45ffff - 0x000301 * (dy - 34)
                            };
                            block(
                                x + j as i32 * 54 + k * 9 + (70 - dy) / 4,
                                y + dy + if shadow { 5 } else { 0 },
                                10,
                                1,
                                c,
                            );
                        }
                    }
                }
            }
        }
    }
}
impl Game {
    fn title(&self, best: u32) {
        let t = self.t;
        for j in 0..82 {
            let dx = (82. * 82. - (j as f32) * (j as f32)).sqrt() as i32;
            if j < 28 || j % 8 < 5 {
                block(485 - dx, 148 + j, dx * 2, 1, 0xbd237c - j * 0x010001);
            }
            block(
                485 - dx,
                148 - j,
                dx * 2,
                1,
                0xbd237c + j * 0x00100 - j / 2 + (j / 2) * 0x10000,
            );
        }
        stars(t);
        for i in -11..=11 {
            ln(460 + 16 * i, 223, 460 + 84 * i, 320, 0x33245a);
        }
        for i in 0..10 {
            let d = (i * 20 + (t % 40) / 2) % 200;
            let y = 223 + d * d / 413;
            ln(0, y, 639, y, 0x33245a);
        }
        ln(0, 223, 639, 223, 0x793577);
        for i in 0..3 {
            ln(36 + i * 6, 31, 41 + i * 6, 20, AQUA);
        }
        label(64, 22, 1, ICE, "REOHM   /   ARCADE");
        label(484, 22, 1, DIM, "BEST");
        label(530, 22, 1, GOLD, &format!("{best:08}"));
        logo(30, 85);
        label(41, 181, 1, DIM, "T W I N   S T I C K    /    0 1");
        let p = V(489., 144. + (t as f32 * 0.046).sin() * 4.);
        let d = V(0.84, -0.54);
        for side in [-1., 1.] {
            let end = p.sub(d.mul(33.)).add(d.perp().mul(side * 21.));
            for k in -3..=3 {
                let a = end.add(d.perp().mul(k as f32));
                a.to(
                    a.sub(d.mul(88. - (k * k) as f32 * 4. + (t % 6) as f32)),
                    if k == 0 { ICE } else { 0x00aaba },
                );
            }
        }
        // Dark hull with a swept silhouette.
        for i in -68..=68 {
            let mut start = None;
            for j in -68..=68 {
                let x = j as f32 * d.0 + i as f32 * d.1;
                let y = i as f32 * d.0 - j as f32 * d.1;
                if x >= -41. && y.abs() < (57. - x) * 0.38 {
                    if start.is_none() {
                        start = Some(j);
                    }
                } else if let Some(l) = start.take() {
                    block(p.0 as i32 + l, p.1 as i32 + i, j - l, 1, 0x0b1032);
                }
            }
        }
        ship(p, d, 45., true, AQUA);
        foe(V(592., 187.), 14., t as f32 * 0.02, false);
        foe(V(375., 78.), 11., -t as f32 * 0.03, true);
        foe(V(547., 266.), 19., t as f32 * 0.02, false);
        block(39, 244, 190, 35, 0x61478e);
        block(39, 241, 190, 35, GOLD);
        for i in 0..9 {
            block(55 + i, 251 + i, 1, 17 - i * 2, 0x101330);
        }
        label(78, 251, 2, 0x101330, "PLAY  [A]");
        label(242, 255, 1, ICE, "/  ENTER");
        block(39, 284, 290, 21, 0x1a1938);
        label(49, 291, 1, 0xffc060, "[2] CO-OP");
        label(143, 291, 1, ICE, "WASD + IJKL / AUTO-AIM");
        block(0, 317, 640, 43, 0x0b0d22);
        label(38, 335, 1, AQUA, "MOVE");
        label(81, 335, 1, ICE, "WASD / L");
        label(188, 335, 1, AQUA, "FIRE");
        label(231, 335, 1, ICE, "ARROWS / R");
        label(353, 335, 1, AQUA, "DASH");
        label(396, 335, 1, ICE, "SPACE / RB");
        label(511, 335, 1, AQUA, "PAUSE");
        label(559, 335, 1, ICE, "ESC / +");
    }
    fn draw(&self, best: u32) {
        if self.mode == Mode::Title {
            self.title(best);
            return;
        }
        stars(0);
        for i in 0..=22 {
            let x = 12 + i * 28;
            ln(x, 34, x, 346, 0x121932);
        }
        for i in 0..=11 {
            let y = 35 + i * 28;
            ln(10, y, 629, y, 0x121932);
        }
        for y in [32, 348] {
            ln(9, y, 631, y, 0x294173);
        }
        for x in [9, 631] {
            ln(x, 32, x, 348, 0x294173);
        }
        for (i, p) in self.pilots.iter().enumerate() {
            let x = 13 + 134 * i as i32;
            label(x, 12, 1, p.color, if i == 0 { "P1" } else { "P2" });
            for j in 0..3 {
                block(
                    x + 23 + 14 * j,
                    11,
                    11,
                    9,
                    if j < p.hp { p.color } else { 0x383152 },
                );
            }
            block(x + 71, 12, 48, 7, 0x383152);
            if p.hp > 0 {
                block(x + 71, 12, (72 - p.cool.max(0)) * 2 / 3, 7, GOLD);
            }
        }
        if self.pilots.len() == 1 {
            label(150, 12, 1, DIM, "DASH / SPACE");
        }
        label(288, 12, 1, ICE, &format!("WAVE {:02}", self.wave()));
        label(446, 12, 1, DIM, "SCORE");
        label(500, 8, 2, ICE, &format!("{:08}", self.score));
        let off = V::rotate(self.t as f32 * 2.7).mul(self.shake as f32);
        for b in &self.sparks {
            b.p.add(off).to(b.p.add(off).add(b.d.mul(2.)), b.c);
        }
        for b in &self.shots {
            b.p.add(off).to(b.p.add(off).sub(b.d.mul(1.4)), b.c);
        }
        for e in &self.enemies {
            if e.d.1 > 0. {
                ring(e.p.add(off), 11., 3, self.t as f32 * 0.08, e.c);
                ring(e.p.add(off), 4., 3, -self.t as f32 * 0.08, ICE);
                continue;
            }
            let heavy = e.c == GOLD;
            foe(
                e.p.add(off),
                if heavy { 13. } else { 9. },
                self.t as f32 * 0.04 + e.p.0 * 0.01,
                heavy,
            );
        }
        for (i, p) in self.pilots.iter().enumerate() {
            if p.hp > 0 {
                ship(p.p.add(off), p.aim, 9., p.cool > 64, p.color);
                if p.shield > 0 {
                    ring(
                        p.p.add(off),
                        15.,
                        10,
                        self.t as f32 * 0.06,
                        p.color & 0x7f7f7f,
                    );
                }
                if self.pilots.len() == 2 {
                    label(
                        p.p.0 as i32 - 8,
                        p.p.1 as i32 - 25,
                        1,
                        p.color,
                        if i == 0 { "P1" } else { "P2" },
                    );
                }
            }
        }
        if self.mode == Mode::Play && self.age % 720 < 70 {
            label(266, 57, 1, GOLD, &format!("SECTOR {:02} / GO", self.wave()));
        }
        if matches!(self.mode, Mode::Pause | Mode::Over) {
            block(144, 115, 352, 142, 0x17173a);
            block(144, 115, 352, 2, AQUA);
            let title = if self.mode == Mode::Pause {
                "PAUSED"
            } else {
                "HULL LOST"
            };
            label(320 - title.len() as i32 * 12, 141, 3, ICE, title);
            label(
                208,
                186,
                1,
                GOLD,
                &format!("SCORE {:08}  BEST {:08}", self.score, best.max(self.score)),
            );
            label(
                191,
                221,
                1,
                AQUA,
                if self.mode == Mode::Pause {
                    "ENTER / A  RESUME     TAB  HOME"
                } else {
                    "ENTER / A  RETRY      TAB  HOME"
                },
            );
        }
    }
}
thread_local! {static GAME:RefCell<Game>=RefCell::new(Game::new());}
#[no_mangle]
pub extern "C" fn tick(sticks: i32, flags: i32, best: i32) -> i64 {
    tick2(sticks, flags & 31, 0, 0, best)
}
#[no_mangle]
pub extern "C" fn tick2(sticks: i32, flags: i32, other: i32, buttons: i32, best: i32) -> i64 {
    GAME.with(|game| {
        let mut g = game.borrow_mut();
        g.step([(sticks, flags), (other, buttons)]);
        g.draw(best as u32);
        ((g.score as i64) << 32) | g.sound as i64 | (i64::from(g.pilots.len() == 2) << 8)
    })
}
