// One block per fixed simulation step. These are cabin sounds, not exterior audio.
use std::f32::consts::TAU;
#[derive(Default)]
pub struct Cabin {
    clock: u64,
    seed: u32,
    air: f32,
    jet: f32,
    contact: Option<u64>,
    ping: Option<u64>,
    end: bool,
}
impl Cabin {
    pub fn block(&mut self, d: [f64; 48], cue: i32) -> [f32; 800] {
        let phase = d[10] as i32;
        if phase >= 3 && !self.end {
            self.contact = Some(self.clock);
        }
        if phase < 3 {
            self.contact = None
        }
        self.end = phase >= 3;
        if cue == 1 || (cue == 4 && phase == 1) {
            self.ping = Some(self.clock);
        }
        let burn = if phase == 1 {
            (d[15].abs() + d[28].abs() + d[16].abs() + d[17].abs() * 0.35).min(1.) as f32
        } else {
            0.
        };
        std::array::from_fn(|_| {
            let t = (self.clock % 2_880_000) as f32 / 48000.;
            self.seed = self.seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = (self.seed >> 8) as f32 / 8388608. - 1.;
            self.air += 0.14 * (noise - self.air);
            self.jet += 0.002 * (burn - self.jet);
            let mut v = self.air * (0.03 + 0.28 * self.jet);
            let wave = |hz: f32| (TAU * hz * t).sin();
            v += 0.065 * wave(55.) + 0.025 * wave(110.) + 0.025 * wave(82.5) + 0.018 * wave(165.5);
            let swell = 0.5 - 0.5 * wave(0.125);
            v += 0.032 * swell * (wave(220.) + 0.5 * wave(329.5) + 0.35 * wave(440.5));
            if let Some(at) = self.ping {
                let age = (self.clock - at) as f32 / 48000.;
                v += 0.115 * (TAU * 880. * age).sin() * (-20. * age).exp();
            }
            if let Some(at) = self.contact {
                let age = (self.clock - at) as f32 / 48000.;
                for dt in [age, age - 0.144] {
                    if dt >= 0. {
                        v += 0.42 * ((TAU * 76. * dt).sin() + noise * 0.68) * (-19. * dt).exp();
                    }
                }
                if phase == 3 {
                    for (delay, hz) in [(0.32, 440.), (0.46, 660.), (0.60, 880.)] {
                        let dt = age - delay;
                        if dt > 0. {
                            v += 0.11 * (TAU * hz * dt).sin() * (-4.2 * dt).exp();
                        }
                    }
                }
            }
            self.clock += 1;
            v.clamp(-0.94, 0.94) * (t * 3.).min(1.)
        })
    }
}
