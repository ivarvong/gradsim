use font8x8::{UnicodeFonts, BASIC_FONTS};
use std::{
    env, fs,
    path::Path,
    thread,
    time::{Duration, Instant},
};
use wasmi::*;
type Res<T> = Result<T, Box<dyn std::error::Error>>;
#[cfg(feature = "framebuffer")]
mod framebuffer;
#[cfg(feature = "framebuffer")]
use framebuffer::*;
#[cfg(not(feature = "framebuffer"))]
extern "C" {
    fn start(title: *const std::ffi::c_char, width: i32, shader: *const std::ffi::c_char) -> i32;
    fn controls(sticks: *mut u32, duo: i32, lunar: i32) -> i32;
    fn present(pixels: *const u32, sound: i32, width: i32);
    fn finish();
    fn cabin_audio(samples: *const f32);
}

#[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
mod capture;
mod flight;
mod multiplayer;
mod profile;
use multiplayer::{Input, Match, Replay, Seat, HEADER};
struct Surface {
    camera: Option<flight::Camera>,
    scene: Option<[f64; 48]>,
    pixels: Vec<u32>,
    limits: StoreLimits,
    budget: i32,
}
impl Surface {
    fn new() -> Self {
        Self {
            camera: None,
            scene: None,
            pixels: vec![0; 640 * 360],
            limits: StoreLimitsBuilder::new()
                .memory_size(8388608)
                .table_elements(4096)
                .build(),
            budget: 0,
        }
    }
    fn rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: i32) {
        let a = x.clamp(0, 640) as usize;
        let b = x.saturating_add(w).clamp(0, 640) as usize;
        let top = y.clamp(0, 360);
        let end = y.saturating_add(h).clamp(0, 360);
        if a >= b || top >= end {
            return;
        }
        self.budget -= (b - a) as i32 * (end - top);
        if self.budget < 0 {
            return;
        }
        for j in top..end {
            let off = j as usize * 640;
            self.pixels[off + a..off + b].fill(color as u32);
        }
    }
    fn line(&mut self, x: i32, y: i32, u: i32, v: i32, c: i32) {
        if self.budget <= 0 || [x, y, u, v].iter().any(|n| !(-2048..=2048).contains(n)) {
            return;
        }
        let d = (u - x).abs().max((v - y).abs()).max(1);
        self.budget -= d;
        let color = c as u32;
        for i in 0..=d {
            let a = x + (u - x) * i / d;
            let b = y + (v - y) * i / d;
            if (2..638).contains(&a) && (2..358).contains(&b) {
                let k = (b * 640 + a) as usize;
                if color > 0xffffff {
                    for j in [
                        k - 1280,
                        k + 1280,
                        k - 2,
                        k + 2,
                        k - 641,
                        k - 639,
                        k + 639,
                        k + 641,
                    ] {
                        if let Some(pixel) = self.pixels.get_mut(j) {
                            *pixel |= (color & 0xf8f8f8) >> 3;
                        }
                    }
                    for j in [k - 640, k + 640, k - 1, k + 1] {
                        self.pixels[j] =
                            ((self.pixels[j] & 0xfefefe) >> 1) + ((color & 0xfefefe) >> 1);
                    }
                }
                self.pixels[k] = color & 0xffffff;
            }
        }
    }
    #[cfg(any(test, all(target_os = "macos", not(feature = "framebuffer"))))]
    fn save(&self, name: &str) -> Res<()> {
        let w = if self.camera.is_some() { 1920 } else { 640 };
        let mut enc = png::Encoder::new(fs::File::create(name)?, w, w * 9 / 16);
        enc.set_color(png::ColorType::Rgb);
        let rgb: Vec<_> = self
            .pixels
            .iter()
            .flat_map(|v| [(v >> 16) as u8, (v >> 8) as u8, *v as u8])
            .collect();
        enc.write_header()?.write_image_data(&rgb)?;
        Ok(())
    }
}
type DuoTick = TypedFunc<(i32, i32, i32, i32, i32), i64>;
struct Cart {
    duo: Option<DuoTick>,
    version: u32,
    lunar: bool,
    eagle: bool,
    memory: Option<Memory>,
    store: Store<Surface>,
    tick: TypedFunc<(i32, i32, i32), i64>,
}
impl Cart {
    fn open(path: &str) -> Res<Self> {
        let mut cfg = Config::default();
        cfg.consume_fuel(true);
        let engine = Engine::new(&cfg);
        let bytes = wat::parse_file(path)?;
        let module = Module::new(&engine, &bytes[..])?;
        let mut store = Store::new(&engine, Surface::new());
        store.limiter(|s| &mut s.limits);
        let mut l = Linker::new(&engine);
        l.func_wrap(
            "r",
            "line",
            |mut s: Caller<'_, Surface>, x: i32, y: i32, u: i32, v: i32, c: i32| {
                s.data_mut().line(x, y, u, v, c)
            },
        )?;
        l.func_wrap(
            "r",
            "rect",
            |mut s: Caller<'_, Surface>, x: i32, y: i32, w: i32, h: i32, c: i32| {
                {
                    s.data_mut().rect(x, y, w, h, c)
                }
            },
        )?;
        l.func_wrap(
            "r",
            "text",
            |mut s: Caller<'_, Surface>, x: i32, y: i32, size: i32, color: i32, p: i32, n: i32| {
                if !(1..=10).contains(&size)
                    || !(0..=96).contains(&n)
                    || !(-640..640).contains(&x)
                    || !(-360..360).contains(&y)
                {
                    return;
                }
                let mut buf = [0; 96];
                let Some(Extern::Memory(mem)) = s.get_export("memory") else {
                    return;
                };
                if mem.read(&s, p as usize, &mut buf[..n as usize]).is_err() {
                    return;
                }
                for (j, ch) in buf[..n as usize].iter().enumerate() {
                    if let Some(g) = BASIC_FONTS.get(*ch as char) {
                        for (row, b) in g.iter().enumerate() {
                            for k in 0..8 {
                                if b & (1 << k) != 0 {
                                    s.data_mut().rect(
                                        x + (j as i32 * 8 + k) * size,
                                        y + row as i32 * size,
                                        size,
                                        size,
                                        color,
                                    )
                                }
                            }
                        }
                    }
                }
            },
        )?;
        l.func_wrap("r", "cockpit", |mut s: Caller<'_, Surface>, p: i32| {
            if s.data().camera.is_none() || s.data().scene.is_some() {
                return;
            }
            let Some(Extern::Memory(m)) = s.get_export("memory") else {
                return;
            };
            let mut bytes = [0; 48 * 8];
            if m.read(&s, p as usize, &mut bytes).is_err() {
                return;
            }
            let v = std::array::from_fn(|i| {
                f64::from_le_bytes(bytes[8 * i..8 * i + 8].try_into().unwrap())
            });
            if v.iter().all(|n| n.is_finite() && n.abs() < 1e9) {
                s.data_mut().scene = Some(v);
            }
        })?;
        let instance = l
            .instantiate(&mut store, &module)?
            .ensure_no_start(&mut store)?;
        if instance.get_typed_func::<(), ()>(&store, "fpv_v3").is_ok() {
            store.data_mut().camera = Some(flight::Camera::new());
            store.data_mut().pixels.resize(1920 * 1080, 0);
        }
        let tick = instance.get_typed_func(&store, "tick")?;
        let duo = instance
            .get_export(&store, "tick2")
            .map(|_| instance.get_typed_func(&store, "tick2"))
            .transpose()?;
        Ok(Self {
            eagle: false,
            lunar: instance
                .get_typed_func::<(), ()>(&store, "lunar_v1")
                .is_ok(),
            memory: instance.get_memory(&store, "memory"),
            store,
            tick,
            duo,
            version: crc32fast::hash(&bytes),
        })
    }
    fn checksum(&self) -> u32 {
        self.memory
            .map_or(0, |m| crc32fast::hash(m.data(&self.store)))
    }
    #[cfg(test)]
    fn step(&mut self, inputs: [Input; 2], best: u32) -> Res<(u32, i32)> {
        let result = self.simulate(inputs, best)?;
        self.render()?;
        Ok(result)
    }
    fn simulate(&mut self, [one, two]: [Input; 2], best: u32) -> Res<(u32, i32)> {
        self.store.set_fuel(3_000_000)?;
        let s = self.store.data_mut();

        s.budget = 1_500_000;
        {
            s.scene = None;
            if s.camera.is_none() {
                s.pixels.fill(0x07091b);
            }
        }
        let v = match &self.duo {
            Some(t) => t.call(
                &mut self.store,
                (
                    one.sticks as i32,
                    one.buttons as i32,
                    two.sticks as i32,
                    two.buttons as i32,
                    best as i32,
                ),
            )?,
            None => self.tick.call(
                &mut self.store,
                (one.sticks as i32, one.buttons as i32, best as i32),
            )?,
        };
        Ok(((v >> 32) as u32, v as i32))
    }
    fn render(&mut self) -> Res<()> {
        let s = self.store.data_mut();
        if let Some(camera) = &mut s.camera {
            let mut state = s.scene.ok_or("invalid cockpit telemetry")?;
            state[42] = self.eagle as i32 as f64;
            camera.render(state, &mut s.pixels);
        }
        Ok(())
    }
}
fn main() -> Res<()> {
    let args: Vec<_> = env::args().collect();
    let (default, rest) = match &args[1..] {
        [file, option, _] if option == "--host" || option == "--join" => {
            (file.as_str(), &args[2..])
        }
        _ => ("cartridges/vector.wasm", &args[1..]),
    };
    let (path, network, recording) = match rest {
        [] => ("cartridges/vector.wasm", None, None),
        [option, addr] if option == "--host" || option == "--join" => (
            default,
            Some((
                if option == "--host" {
                    Seat::One
                } else {
                    Seat::Two
                },
                addr.parse()?,
            )),
            None,
        ),
        [file] => (file.as_str(), None, None),
        [file, rec] => (file.as_str(), None, Some(rec)),
        _ => {
            return Err(
                "usage: reohm [cartridge [recording] | --host IP:PORT | --join IP:PORT]".into(),
            )
        }
    };
    let mut cart = Cart::open(path)?;
    let mut replay = recording
        .map(|p| Replay::parse(&fs::read(p)?))
        .transpose()?;
    if network.is_some() && cart.duo.is_none() {
        return Err("cartridge has no two-player interface".into());
    }
    cart.eagle = cart.lunar
        && (matches!(network, Some((Seat::Two, _))) || env::var_os("REOHM_EAGLE").is_some())
        && env::var_os("REOHM_TRACE").is_none();
    let mut peer = network
        .map(|(seat, addr)| Match::connect(seat, addr, cart.version))
        .transpose()?;
    fs::create_dir_all("out")?;
    let name = Path::new(path)
        .file_stem()
        .ok_or("missing cartridge name")?
        .to_string_lossy();
    let high = format!("out/{name}.best");
    let mut best = match &replay {
        Some(r) => r.best,
        None if peer.is_some() => 0,
        None => fs::read_to_string(&high)
            .unwrap_or_default()
            .parse()
            .unwrap_or(0),
    };
    let mut log = HEADER.to_vec();
    log.extend(best.to_le_bytes());
    let title = std::ffi::CString::new(format!("Reohm   /   {}", name.to_uppercase()))?;
    let width = if cart.store.data().camera.is_some() {
        1920
    } else {
        640
    };
    let shader: *const std::ffi::c_char = if width == 1920
        && env::var_os("REOHM_TRACE").is_none()
        && env::var_os("REOHM_SOFTWARE").is_none()
    {
        concat!(
            include_str!("../umbra/view/scene.metal"),
            include_str!("../umbra/view/orbital.metal"),
            include_str!("../umbra/view/apollo.metal"),
            include_str!("../umbra/view/columbia.metal"),
            "\0"
        )
        .as_ptr()
        .cast()
    } else {
        std::ptr::null()
    };
    if cart.lunar && shader.is_null() {
        eprintln!("Apollo software instruments active");
    }
    let backend = unsafe { start(title.as_ptr(), width, shader) };
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    if backend == 2 {
        if unsafe { flight::gpu::metal_prepare(i32::from(cart.lunar)) } == 0 {
            return Err("sky generation failed".into());
        }
        let s = cart.store.data_mut();
        s.camera.as_mut().unwrap().gpu = Some(flight::gpu::Mesh::new());
        s.pixels = Vec::new();
    }
    if backend == 0 {
        return Err("SDL initialization failed".into());
    }
    #[cfg(not(feature = "framebuffer"))]
    let mut cabin = flight::sound::Cabin::default();
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    let snapshot = if backend == 2
        && env::var_os("REOHM_OFFSCREEN").is_some()
        && env::var_os("SDL_VIDEODRIVER").as_deref() == Some(std::ffi::OsStr::new("dummy"))
    {
        env::var("REOHM_SNAPSHOT")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
    } else {
        None
    };
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    let mut frame = 0u64;
    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
    let mut movie = if replay.is_some() && env::var_os("REOHM_FILM").is_some() {
        if backend != 2
            || env::var_os("REOHM_OFFSCREEN").is_none()
            || env::var_os("SDL_VIDEODRIVER").as_deref() != Some(std::ffi::OsStr::new("dummy"))
        {
            return Err("recording needs offscreen Metal".into());
        }
        Some(capture::Movie::open()?)
    } else {
        None
    };
    let mut profile = profile::Capture::open()?;
    let uncapped = replay.is_some() && env::var_os("REOHM_UNCAPPED").is_some();
    let trace = env::var_os("REOHM_TRACE").is_some();
    macro_rules! mark {
        () => {
            if let Some(p) = &mut profile {
                p.mark()
            }
        };
    }
    let mut next = Instant::now();
    let mut duo = false;
    let mut first = true;
    loop {
        if let Some(p) = &mut profile {
            p.begin()
        }
        let mut axes = [0u32; 2];
        let flags = unsafe {
            controls(
                axes.as_mut_ptr(),
                i32::from(duo && peer.is_none()),
                cart.lunar as i32,
            )
        };
        if flags < 0 {
            break;
        }
        if cart.lunar && flags & 65536 != 0 {
            cart.eagle = !cart.eagle;
        }
        let local = Input {
            sticks: axes[0],
            buttons: flags as u8,
        };
        mark!();
        let inputs = if let Some(r) = &mut replay {
            let Some(pair) = r.frames.next() else { break };
            pair
        } else if let Some(link) = &mut peer {
            let mut mine = local;
            if first {
                mine.buttons = 32;
                first = false;
            }
            if mine.buttons & 16 != 0 {
                break;
            }
            match link.exchange(mine, || cart.checksum()) {
                Ok(pair) => pair,
                Err(e) => {
                    if e.downcast_ref::<std::io::Error>()
                        .is_some_and(|err| err.kind() == std::io::ErrorKind::UnexpectedEof)
                    {
                        println!("Other player left the match.");
                    } else {
                        eprintln!("Match ended: {e}");
                    }
                    break;
                }
            }
        } else {
            [
                local,
                Input {
                    sticks: axes[1],
                    buttons: (flags >> 8) as u8,
                },
            ]
        };
        mark!();
        if replay.is_none() {
            for input in inputs {
                log.extend(input.bytes());
            }
        }
        mark!();
        let (score, cues) = cart.simulate(inputs, best)?;
        mark!();
        cart.render()?;
        mark!();
        if peer.is_some() && trace && (log.len() - 12).is_multiple_of(1200) {
            let mut hash = crc32fast::Hasher::new();
            for p in &cart.store.data().pixels {
                hash.update(&p.to_le_bytes());
            }
            println!(
                "frame {}  score {}  pixels {:08x}",
                (log.len() - 12) / 10,
                score,
                hash.finalize()
            );
        }
        duo = cues & 256 != 0;
        let sound = cues & 255;
        if score > best {
            best = score;
            if replay.is_none() && peer.is_none() {
                fs::write(&high, best.to_string())?;
            }
        }
        mark!();
        unsafe {
            #[cfg(not(feature = "framebuffer"))]
            if let Some(mut scene) = cart.store.data().scene {
                if cart.eagle {
                    scene[15] = scene[47];
                    scene[16] = 0.;
                    scene[17] = 0.;
                    scene[28] = 0.;
                }
                let audio = cabin.block(scene, sound);
                #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
                if let Some(m) = &mut movie {
                    m.sound(&audio)?;
                }
                cabin_audio(audio.as_ptr());
            }
            mark!();
            #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
            if backend == 2 {
                cart.store
                    .data_mut()
                    .camera
                    .as_mut()
                    .unwrap()
                    .gpu
                    .as_mut()
                    .unwrap()
                    .submit()?;
            }
            if backend == 1 {
                present(
                    cart.store.data().pixels.as_ptr(),
                    if width == 640 { sound } else { 0 },
                    width,
                );
            }
        }
        mark!();
        #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
        {
            if let Some(m) = &mut movie {
                m.write()?;
            }
            if snapshot == Some(frame) {
                let s = cart.store.data_mut();
                s.pixels.resize(1920 * 1080, 0);
                unsafe {
                    flight::gpu::metal_read(s.pixels.as_mut_ptr());
                }
                s.save(&format!("out/metal-{frame}.png"))?;
                s.pixels = Vec::new();
            }
            frame += 1;
        }
        next += profile::PERIOD;
        let reset = !uncapped && next.elapsed() > Duration::from_millis(80);
        let counters = if let Some(p) = &mut profile {
            let surface = cart.store.data();
            let c = profile::Counters {
                gpu: {
                    #[cfg(all(target_os = "macos", not(feature = "framebuffer")))]
                    if backend == 2 {
                        unsafe { (flight::gpu::metal_time(), flight::gpu::metal_bytes()) }
                    } else {
                        (0, 0)
                    }
                    #[cfg(any(not(target_os = "macos"), feature = "framebuffer"))]
                    {
                        (0, 0)
                    }
                },
                fuel: 3_000_000 - cart.store.get_fuel()?,
                wasm: cart.memory.map_or(0, |m| m.data_size(&cart.store)),
                pixels: surface.pixels.capacity() * 4,
                assets: if backend == 1 && !cart.lunar && surface.camera.is_some() {
                    1920 * 2160 * 4
                } else {
                    0
                },
                replay: log.capacity(),
                frame_id: surface.scene.map_or(0, |s| s[18] as u32),
            };
            p.sample((!uncapped).then_some(next), reset);
            Some(c)
        } else {
            None
        };
        if reset {
            next = Instant::now();
        }
        if !uncapped {
            thread::sleep(next.saturating_duration_since(Instant::now()));
        }
        if let (Some(p), Some(c)) = (&mut profile, counters) {
            p.end(c)?;
        }
    }
    unsafe {
        finish();
    }
    if let Some(p) = profile {
        p.finish()?;
    }
    if replay.is_none() && log.len() > 12 && env::var_os("REOHM_TRACE").is_none() {
        let suffix = if peer.is_some() { "-lan" } else { "" };
        fs::write(format!("out/{name}{suffix}.replay"), log)?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn raw_wat() -> Res<()> {
        let mut cart = Cart::open("cartridges/hello.wat")?;
        cart.step([Input::default(); 2], 0)?;
        assert!(cart.store.data().pixels.contains(&0x44ffed));
        Ok(())
    }
    #[test]
    fn session() -> Res<()> {
        let mut first = Cart::open("cartridges/vector.wasm")?;
        let mut second = Cart::open("cartridges/vector.wasm")?;
        let mut best = 0;
        let mut log = 0u32.to_le_bytes().to_vec();
        for i in 0..1800 {
            let a = i as f32 * 0.041;
            let sticks = u32::from_le_bytes([
                0,
                0,
                (127. * a.cos()) as i8 as u8,
                (127. * a.sin()) as i8 as u8,
            ]);
            let flags: i32 = match i {
                60 => 1,
                250 | 300 => 2,
                155 => 4,
                _ => 0,
            };
            log.extend(sticks.to_le_bytes());
            log.push(flags as u8);
            let pair = [
                Input {
                    sticks,
                    buttons: flags as u8,
                },
                Input::default(),
            ];
            let v = first.step(pair, best)?;

            assert_eq!(v, second.step(pair, best)?);
            best = best.max(v.0);
            assert_eq!(first.store.data().pixels, second.store.data().pixels);
            if [30, 160, 250, 510, 850, 1799].contains(&i) {
                first.store.data().save(&format!("out/{i}.png"))?;
            }
        }
        fs::write("out/demo.replay", log)?;
        println!("best {best}");
        assert!(best >= 100);
        Ok(())
    }
}

#[test]
fn co_op() -> Res<()> {
    let mut cart = Cart::open("cartridges/vector.wasm")?;
    let enter = Input {
        sticks: 0,
        buttons: 32,
    };
    let idle = Input::default();
    let mut score = 0;
    for tick in 0..900 {
        let p1 = if tick == 0 { enter } else { idle };
        let p2 = if (50..68).contains(&tick) {
            Input {
                sticks: 0x8100,
                buttons: if tick == 50 { 4 } else { 0 },
            }
        } else {
            idle
        };
        let (points, cues) = cart.step([p1, p2], score)?;
        assert_eq!(cues & 256, 256);
        score = points;
        if tick == 300 {
            cart.store.data().save("out/duo.png")?;
        }
    }
    assert!(score > 0);
    assert_eq!(
        cart.step(
            [
                Input {
                    buttons: 16,
                    sticks: 0
                },
                idle
            ],
            score
        )?
        .1 & 256,
        0
    );
    Ok(())
}

#[test]
fn docking() -> Res<()> {
    let mut cart = Cart::open("cartridges/umbra.wasm")?;
    let mut log = HEADER.to_vec();
    log.extend(0u32.to_le_bytes());
    let mut capture = if env::var_os("UMBRA_PREVIEW").is_some() {
        Some(
            std::process::Command::new("ffmpeg")
                .args([
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "rawvideo",
                    "-pixel_format",
                    "rgb24",
                    "-video_size",
                    "1920x1080",
                    "-framerate",
                    "60",
                    "-i",
                    "pipe:0",
                    "-c:v",
                    "libx264",
                    "-crf",
                    "19",
                    "-pix_fmt",
                    "yuv420p",
                    "-movflags",
                    "+faststart",
                    "out/umbra-silent.mp4",
                ])
                .stdin(std::process::Stdio::piped())
                .spawn()?,
        )
    } else {
        None
    };
    let mut cabin = flight::sound::Cabin::default();
    let mut audio = Vec::new();
    // Both peers run the cartridge. Each makes its own decisions from local instruments.
    fn command(i: usize, scene: Option<[f64; 48]>, held: &mut usize, station: bool) -> Input {
        let mut input = Input::default();
        if i == 60 {
            input.buttons = 32;
        }
        if let Some(d) = scene {
            let leg = d[18] as u8;
            if matches!(leg, 5 | 7) {
                *held += 1;
                if station && leg == 5 && *held <= 20 {
                    input.sticks = 127;
                }
                if *held == if station { 90 } else { 45 } {
                    input.buttons = 1;
                }
            } else {
                if leg != 8 {
                    *held = 0;
                }
                if !station && leg == 8 && d[13] == 0. && *held >= 90 {
                    input.buttons = 4;
                    *held = 1;
                }
            }
        }
        input
    }
    const FRAMES: usize = 3900;
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let addr = listener.local_addr()?;
    let remote = thread::spawn(move || {
        let mut other = Cart::open("cartridges/umbra.wasm").unwrap();
        let mut peer = Match::handshake(
            std::net::TcpStream::connect(addr).unwrap(),
            Seat::Two,
            other.version,
        )
        .unwrap();
        let mut held = 0;
        let mut states = Vec::new();
        for i in 0..FRAMES {
            let input = command(i, other.store.data().scene, &mut held, true);
            let pair = peer.exchange(input, || other.checksum()).unwrap();
            let result = other.simulate(pair, 0).unwrap();
            states.push((result, other.store.data().scene.unwrap()));
        }
        states
    });
    let mut link = Match::handshake(listener.accept()?.0, Seat::One, cart.version)?;
    let mut states = Vec::new();
    let mut held = 0;
    for i in 0..FRAMES {
        let pair = link.exchange(
            command(i, cart.store.data().scene, &mut held, false),
            || cart.checksum(),
        )?;
        for p in pair {
            log.extend(p.bytes());
        }
        let result = cart.simulate(pair, 0)?;
        let cue = result.1;
        states.push((result, cart.store.data().scene.unwrap()));
        let snapshot = [0, 720, 1270, 2030, 3200, 3810].contains(&i);
        if capture.is_some() || snapshot {
            cart.render()?;
        }
        if let Some(child) = &mut capture {
            for sample in cabin.block(cart.store.data().scene.unwrap(), cue & 255) {
                audio.extend(sample.to_le_bytes());
            }
            {
                use std::io::Write;
                let rgb: Vec<_> = cart
                    .store
                    .data()
                    .pixels
                    .iter()
                    .flat_map(|p| [(p >> 16) as u8, (p >> 8) as u8, *p as u8])
                    .collect();
                child.stdin.as_mut().unwrap().write_all(&rgb)?;
            }
        }
        if snapshot {
            cart.store.data().save(&format!("out/dock{i}.png"))?;
        }
    }
    for (i, (local, other)) in states.iter().zip(remote.join().unwrap()).enumerate() {
        assert_eq!(*local, other, "diverged on tick {i}");
    }
    let ((score, _), state) = states.last().unwrap();
    assert_eq!(state[10], 3., "{state:?}");
    assert!(state[25] < 80. && *score > 0);
    if let Some(mut child) = capture {
        assert!(child.wait()?.success());
        fs::write("out/cabin.f32", audio)?;
        assert!(std::process::Command::new("ffmpeg")
            .args([
                "-loglevel",
                "error",
                "-y",
                "-i",
                "out/umbra-silent.mp4",
                "-f",
                "f32le",
                "-ar",
                "48000",
                "-ac",
                "1",
                "-i",
                "out/cabin.f32",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-af",
                "afade=t=out:st=64:d=0.95",
                "-movflags",
                "+faststart",
                "out/umbra.mp4"
            ])
            .status()?
            .success());
    }
    fs::write("out/docking.replay", log)?;
    Ok(())
}

#[test]
fn apollo_demo() -> Res<()> {
    let mut cart = Cart::open("cartridges/apollo.wasm")?;
    let mut log = HEADER.to_vec();
    log.extend(0u32.to_le_bytes());
    assert!(cart.lunar);
    for frame in 0..2220 {
        let pair = [
            Input {
                sticks: 0,
                buttons: if frame == 60 { 4 } else { 0 },
            },
            Input::default(),
        ];
        for i in pair {
            log.extend(i.bytes());
        }
        cart.simulate(pair, 0)?;
        if frame == 1200 {
            cart.render()?;
            cart.store.data().save("out/lunar-software.png")?;
        }
    }
    let d = cart.store.data().scene.unwrap();
    assert_eq!((d[10], d[18], d[27]), (3., 10., 2.));
    assert!((d[26] - 111_120.).abs() < 100.);
    assert!(d[5].abs() < 0.025);
    fs::write("out/apollo.replay", log)?;
    Ok(())
}

#[test]
fn crew_flight() -> Res<()> {
    type Flight = (Vec<[f64; 48]>, Vec<u8>, Vec<u32>);
    fn fly(stream: std::net::TcpStream, eagle: bool) -> Res<Flight> {
        let mut cart = Cart::open("cartridges/apollo.wasm")?;
        cart.eagle = eagle;
        let mut link = Match::handshake(
            stream,
            if eagle { Seat::Two } else { Seat::One },
            cart.version,
        )?;
        let mut log = HEADER.to_vec();
        log.extend(0u32.to_le_bytes());
        let mut states = Vec::new();
        let mut view = Vec::new();
        for frame in 0..2400 {
            let (sticks, buttons) = match (eagle, frame) {
                (false, 10) => (0, 32),
                (false, 20..=46) => (26 << 16, 128),
                (false, 120) => (0, 4),
                (true, 180..=192) => (24 << 16, 128),
                (true, 260..=270) => (127, 0),
                _ => (0, 0),
            };
            let pair = link.exchange(Input { sticks, buttons }, || cart.checksum())?;
            for p in pair {
                log.extend(p.bytes());
            }
            cart.simulate(pair, 0)?;
            states.push(cart.store.data().scene.unwrap());
            if frame == 1200 {
                cart.render()?;
                view = cart.store.data().pixels.to_vec();
            }
        }
        Ok((states, log, view))
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let addr = listener.local_addr()?;
    let remote =
        thread::spawn(move || fly(std::net::TcpStream::connect(addr).unwrap(), true).unwrap());
    let (a, log, view) = fly(listener.accept()?.0, false)?;
    let (b, other, reverse) = remote.join().unwrap();
    assert!(view != reverse && log == other);
    for (i, (x, y)) in a.iter().zip(b).enumerate() {
        assert_eq!(*x, y, "tick {i}");
    }
    assert!(a[100][35..38].iter().all(|x| x.abs() > 0.001));
    assert!(a[250][39..42].iter().all(|x| x.abs() > 0.001));
    let d = a.last().unwrap();
    assert_eq!((d[10], d[14], d[18]), (3., 1., 10.), "{d:?}");
    assert_eq!((d[5], d[6], d[20]), (0., 0., 0.));
    for state in &a {
        let distance = state[43].hypot(state[44]).hypot(state[45]);
        assert!((distance - state[29]).abs() < 1e-9);
    }
    assert!(d[25] < 80. && a.iter().any(|d| d[18] == 11.));
    fs::write("out/crew.replay", log)?;
    Ok(())
}
