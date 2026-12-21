use font8x8::{UnicodeFonts, BASIC_FONTS};
use std::{
    fs::{self, File},
    io::{Read, Seek, Write},
    process::Command,
    time::Duration,
};
const W: usize = 1280;
const BG: u32 = 0x101523;
const WHITE: u32 = 0xfff4df;
const GOLD: u32 = 0xffb570;
const DIM: u32 = 0x99a4bc;
struct Screen(Vec<u32>);
impl Screen {
    fn rect(&mut self, x: usize, y: usize, w: usize, h: usize, c: u32) {
        for row in self.0.chunks_exact_mut(W).skip(y).take(h) {
            row[x..x + w].fill(c);
        }
    }
    fn text(&mut self, x: usize, y: usize, s: usize, t: &str, c: u32) {
        for (i, ch) in t.chars().enumerate() {
            if x + (i + 1) * 8 * s > W {
                break;
            }
            if let Some(glyph) = BASIC_FONTS.get(ch) {
                for (j, bits) in glyph.iter().enumerate() {
                    for k in 0..8 {
                        if bits & (1 << k) != 0 {
                            self.rect(x + (8 * i + k) * s, y + j * s, s, s, c);
                        }
                    }
                }
            }
        }
    }
    fn landscape(&mut self, phase: i32) {
        let sky = [0x363268, 0x985783, 0xef7d78, 0xffbb77, 0xffda89];
        let horizon = 124;
        for y in 0..180 {
            for x in 0..320 {
                let dx = x - 225;
                let dy = y - 83 + phase;
                let mut c = if y < horizon {
                    mix(
                        sky[(y / 31) as usize],
                        sky[(y / 31 + 1) as usize],
                        y % 31,
                        31,
                    )
                } else {
                    mix(0xdd7280, 0x292957, y - horizon, 56)
                };
                if y < 70 && (x * 337 + y * 113 + x * y * 7) % 991 == 0 {
                    c = WHITE;
                }
                if dx * dx + dy * dy < 32 * 32 && y < horizon {
                    c = 0xffedaa;
                }
                if y >= horizon {
                    let wave = ((x / 5 * 211 + y * 73) ^ (y * 131)) % 37;
                    if wave < 5 {
                        c = 0x985780;
                    }
                    if dx.abs() < 10 + (y - horizon) / 2 + wave / 3 && wave % 3 == 0 {
                        c = GOLD;
                    }
                }
                for (i, color) in [0x9c4f73, 0x613e69, 0x362d56, 0x191e37].iter().enumerate() {
                    let u = x as f64;
                    let ridge = (u * 0.081 + i as f64 * 4.).sin() * 6.
                        + (u * 0.27).sin() * 1.8
                        + (u * 0.035 + i as f64).cos() * 7.;
                    let edge = (dx.abs() as f64 * 0.72 + ridge) as i32;
                    if y > 132 + i as i32 * 14 - edge && y < 125 + i as i32 * 10 {
                        c = *color;
                    }
                }
                if y > 173 - (dx.abs() / 3) + ((x as f64 * 0.14).sin() * 4.) as i32 {
                    c = BG;
                }
                self.rect(x as usize * 4, y as usize * 4, 4, 4, c);
            }
        }
    }
    fn draw(&mut self, selected: usize, open: bool, phase: i32) {
        self.landscape(phase);
        if open && selected == 0 {
            self.text(48, 644, 2, "UP / DOWN   MOVE SUN       ESC   HOME", WHITE);
            return;
        }
        self.rect(0, 0, 520, 720, BG);
        for i in 0..3 {
            self.rect(56 + i * 12, 62 - i * 6, 8, 12 + i * 6, GOLD);
        }
        self.text(112, 52, 3, "SWITCH OS", WHITE);
        self.text(56, 115, 2, "V0.1   /   ARM64", DIM);
        if !open {
            self.text(56, 213, 5, "Home", WHITE);
            for (i, item) in ["Horizon", "System", "Power off"].iter().enumerate() {
                let y = 300 + 88 * i;
                let active = i == selected;
                self.rect(48, y, 424, 72, if active { GOLD } else { 0x1d2538 });
                self.text(72, y + 25, 3, item, if active { BG } else { WHITE });
                if active {
                    self.text(424, y + 25, 3, ">", BG);
                }
            }
            self.text(56, 644, 2, "UP / DOWN     ENTER   OPEN", DIM);
        } else if selected == 1 {
            self.text(56, 213, 5, "System", WHITE);
            for (i, (label, path)) in [
                ("KERNEL", "/proc/sys/kernel/osrelease"),
                ("UPTIME / SECONDS", "/proc/uptime"),
                ("MEMORY AVAILABLE / KB", "/proc/meminfo"),
            ]
            .iter()
            .enumerate()
            {
                let data = fs::read_to_string(path).unwrap_or_default();
                let value = if i == 2 {
                    data.lines()
                        .find(|s| s.starts_with("MemAvailable:"))
                        .and_then(|s| s.split_whitespace().nth(1))
                } else {
                    data.split_whitespace().next()
                };
                self.text(56, 305 + 100 * i, 2, label, DIM);
                self.text(56, 338 + 100 * i, 3, value.unwrap_or("-"), GOLD);
            }
            self.text(56, 644, 2, "ESC   HOME", WHITE);
        } else {
            self.text(56, 245, 4, "Power off?", WHITE);
            self.text(56, 330, 2, "RAM files will be lost.", DIM);
            self.text(56, 644, 2, "ENTER   YES    ESC   BACK", GOLD);
        }
    }
}
fn mix(a: u32, b: u32, t: i32, n: i32) -> u32 {
    [0, 8, 16]
        .into_iter()
        .map(|s| {
            ((((a >> s) & 255) * (n - t) as u32 + ((b >> s) & 255) * t as u32) / n as u32) << s
        })
        .sum()
}
pub fn run() {
    let mut fb = File::options().write(true).open("/dev/fb0").unwrap();
    let mut keys = File::open("/dev/input/event0").unwrap();
    let mut screen = Screen(vec![0; W * 720]);
    let (mut sel, mut open, mut phase) = (0, false, 0i32);
    loop {
        screen.draw(sel, open, phase);
        fb.rewind().unwrap();
        // The QEMU board uses little-endian XRGB8888 with no stride padding.
        let bytes = unsafe {
            std::slice::from_raw_parts(screen.0.as_ptr().cast::<u8>(), screen.0.len() * 4)
        };
        fb.write_all(bytes).unwrap();
        let _ = fs::write("/run/screen", format!("{sel} {open} {phase}\n"));
        loop {
            let mut fd = libc::pollfd {
                fd: std::os::fd::AsRawFd::as_raw_fd(&keys),
                events: libc::POLLIN,
                revents: 0,
            };
            if unsafe { libc::poll(&mut fd, 1, if open && sel == 1 { 1000 } else { -1 }) } == 0 {
                break;
            }
            // Linux arm64 input_event has a 16-byte timeval followed by type, code, value.
            let mut e = [0; 24];
            keys.read_exact(&mut e).unwrap();
            if e[16..18] != [1, 0] || e[20] != 1 {
                continue;
            }
            match u16::from_le_bytes([e[18], e[19]]) {
                1 | 305 => open = false,
                28 | 304 if open && sel == 2 => {
                    let _ = Command::new("/bin/poweroff").arg("-f").status();
                    std::thread::sleep(Duration::from_secs(1));
                }
                28 | 304 => open = true,
                code @ (103 | 108 | 544 | 545) => {
                    let up = matches!(code, 103 | 544);
                    if !open {
                        sel = (sel + if up { 2 } else { 1 }) % 3;
                    } else if sel == 0 {
                        phase = (phase + if up { 5 } else { -5 }).clamp(-35, 50);
                    }
                }
                _ => continue,
            }
            break;
        }
    }
}
