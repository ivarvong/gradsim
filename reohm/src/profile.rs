// Capture integer nanoseconds and bytes. No formatting, locking or file I/O inside a stage.
use std::{
    fs::File,
    io::{self, BufWriter, Write},
    time::{Duration, Instant},
};
pub const PERIOD: Duration = Duration::from_nanos(16_666_667);
const STAGES: [&str; 10] = [
    "input", "exchange", "record", "wasm", "draw", "checks", "audio", "present", "sample", "pace",
];
const N: usize = STAGES.len();
#[derive(Clone, Copy, Default)]
struct Stamp {
    wall: u64,
    cpu: u64,
    heap: [u64; 4],
}
#[derive(Default)]
pub struct Counters {
    pub gpu: (u64, u64),
    pub fuel: u64,
    pub wasm: usize,
    pub pixels: usize,
    pub assets: usize,
    pub replay: usize,
    pub frame_id: u32,
}
pub struct Capture {
    file: Vec<u8>,
    output: Option<BufWriter<File>>,
    socket: Option<std::os::unix::net::UnixDatagram>,
    dropped: u64,
    epoch: Instant,
    marks: [Stamp; N + 1],
    index: usize,
    process: u64,
    frame: u64,
    mem: [u64; 3],
    last_sample: Instant,
    deadline: u64,
    reset: bool,
}
#[cfg(target_os = "macos")]
fn memory() -> [u64; 3] {
    extern "C" {
        fn memory_sample(rss: *mut u64, peak: *mut u64, footprint: *mut u64);
    }
    let (mut a, mut b, mut c) = (0, 0, 0);
    unsafe { memory_sample(&mut a, &mut b, &mut c) }
    [a, b, c]
}
#[cfg(not(target_os = "macos"))]
fn memory() -> [u64; 3] {
    use std::io::Read;
    let mut data = [0; 4096];
    let mut mem = [0; 3];
    if let Ok(n) = File::open("/proc/self/status").and_then(|mut f| f.read(&mut data)) {
        for line in String::from_utf8_lossy(&data[..n]).lines() {
            let mut parts = line.split_whitespace();
            let idx = match parts.next() {
                Some("VmRSS:") => 0,
                Some("VmHWM:") => 1,
                _ => continue,
            };
            mem[idx] = parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or_default()
                * 1024;
        }
    }
    mem
}
// Both supported ABIs use 64-bit time_t and long.
fn cpu(process: bool) -> u64 {
    #[cfg(target_os = "macos")]
    let id = if process { 12 } else { 16 };
    #[cfg(not(target_os = "macos"))]
    let id = if process { 2 } else { 3 };
    extern "C" {
        fn clock_gettime(id: i32, time: *mut [i64; 2]) -> i32;
    }
    let mut t = [0; 2];
    assert_eq!(
        unsafe { clock_gettime(id, &mut t) },
        0,
        "CPU clock unavailable"
    );
    t[0] as u64 * 1_000_000_000 + t[1] as u64
}
#[cfg(feature = "alloc-profile")]
mod alloc {
    use std::{
        alloc::{GlobalAlloc, Layout, System},
        sync::atomic::{AtomicU64, Ordering::Relaxed},
    };
    static LIVE: AtomicU64 = AtomicU64::new(0);
    static PEAK: AtomicU64 = AtomicU64::new(0);
    static COUNT: AtomicU64 = AtomicU64::new(0);
    static BYTES: AtomicU64 = AtomicU64::new(0);
    struct Measured;
    #[global_allocator]
    static GLOBAL: Measured = Measured;
    fn add(n: usize) {
        let live = LIVE.fetch_add(n as u64, Relaxed) + n as u64;
        PEAK.fetch_max(live, Relaxed);
        COUNT.fetch_add(1, Relaxed);
        BYTES.fetch_add(n as u64, Relaxed);
    }
    unsafe impl GlobalAlloc for Measured {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            let p = System.alloc(l);
            if !p.is_null() {
                add(l.size())
            }
            p
        }
        unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
            let p = System.alloc_zeroed(l);
            if !p.is_null() {
                add(l.size())
            }
            p
        }
        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            System.dealloc(p, l);
            LIVE.fetch_sub(l.size() as u64, Relaxed);
        }
        unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
            let q = System.realloc(p, l, n);
            if !q.is_null() {
                LIVE.fetch_sub(l.size() as u64, Relaxed);
                add(n)
            }
            q
        }
    }
    pub fn snapshot() -> [u64; 4] {
        [
            LIVE.load(Relaxed),
            PEAK.load(Relaxed),
            COUNT.load(Relaxed),
            BYTES.load(Relaxed),
        ]
    }
}
impl Capture {
    pub fn open() -> io::Result<Option<Self>> {
        let output = std::env::var_os("REOHM_PROFILE")
            .map(File::create_new)
            .transpose()?
            .map(|f| BufWriter::with_capacity(256 * 1024, f));
        let socket = std::env::var_os("REOHM_SINK").and_then(|path| {
            let s = std::os::unix::net::UnixDatagram::unbound().ok()?;
            s.set_nonblocking(true).ok()?;
            s.connect(path).ok()?;
            Some(s)
        });
        if output.is_none() && socket.is_none() {
            return Ok(None);
        }
        let mut file = Vec::with_capacity(2048);
        write!(file,"frame,start_ns,deadline_ns,reset,process_ns,rss,peak_rss,footprint,fuel,linear_bytes,pixel_bytes,asset_bytes,replay_bytes,state,heap,heap_peak,alloc_enabled,gpu_submit,gpu_ns,gpu_bytes")?;
        for stage in STAGES {
            write!(file, ",{stage}_ns,{stage}_cpu,{stage}_allocs,{stage}_bytes")?;
        }
        writeln!(file)?;
        let epoch = Instant::now();
        if let Some(s) = &socket {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let _ = s.send(format!("@{now}").as_bytes());
        }
        let mut output = output;
        if let Some(out) = &mut output {
            out.write_all(&file)?
        }
        if let Some(s) = &socket {
            let _ = s.send(&file);
        }
        file.clear();
        Ok(Some(Self {
            file,
            output,
            socket,
            dropped: 0,
            epoch,
            marks: [Stamp::default(); N + 1],
            index: 0,
            process: 0,
            frame: 0,
            mem: [0; 3],
            last_sample: epoch,
            deadline: 0,
            reset: false,
        }))
    }
    pub fn begin(&mut self) {
        self.index = 0;
        self.process = cpu(true);
        self.mark();
    }
    pub fn mark(&mut self) {
        #[cfg(feature = "alloc-profile")]
        let heap = alloc::snapshot();
        #[cfg(not(feature = "alloc-profile"))]
        let heap = [0; 4];
        self.marks[self.index] = Stamp {
            wall: self.epoch.elapsed().as_nanos() as u64,
            cpu: cpu(false),
            heap,
        };
        self.index += 1;
    }
    pub fn sample(&mut self, due: Option<Instant>, reset: bool) {
        if self.frame == 0 || self.last_sample.elapsed() >= Duration::from_millis(250) {
            self.mem = memory();
            self.last_sample = Instant::now();
        }
        self.deadline = due.map_or(0, |t| {
            t.saturating_duration_since(self.epoch).as_nanos() as u64
        });
        self.reset = reset;
        self.mark();
    }
    pub fn end(&mut self, c: Counters) -> io::Result<()> {
        self.mark();
        assert_eq!(self.index, N + 1);
        let start = self.marks[0];
        let end = self.marks[N];
        let elapsed = cpu(true).saturating_sub(self.process);
        let [rss, peak, footprint] = self.mem;
        write!(
            self.file,
            "{},{},{},{},{elapsed},{rss},{peak},{footprint},{},{},{},{},{},{},{},{},{}",
            self.frame,
            start.wall,
            self.deadline,
            self.reset as u8,
            c.fuel,
            c.wasm,
            c.pixels,
            c.assets,
            c.replay,
            c.frame_id,
            end.heap[0],
            end.heap[1],
            cfg!(feature = "alloc-profile") as u8
        )?;
        write!(
            self.file,
            ",{},{},{}",
            c.gpu.0 >> 32,
            c.gpu.0 as u32,
            c.gpu.1
        )?;
        for pair in self.marks.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            write!(
                self.file,
                ",{},{},{},{}",
                b.wall - a.wall,
                b.cpu.saturating_sub(a.cpu),
                b.heap[2] - a.heap[2],
                b.heap[3] - a.heap[3]
            )?;
        }
        writeln!(self.file)?;
        self.frame += 1;
        if let Some(s) = &self.socket {
            if s.send(&self.file).is_err() {
                self.dropped += 1;
            }
        }
        if let Some(out) = &mut self.output {
            out.write_all(&self.file)?;
            if self.frame.is_multiple_of(120) {
                out.flush()?;
            }
        }
        self.file.clear();
        Ok(())
    }
    pub fn finish(mut self) -> io::Result<()> {
        if self.dropped > 0 {
            eprintln!("{} profile frames dropped", self.dropped);
        }
        if let Some(out) = &mut self.output {
            out.flush()?;
        }
        Ok(())
    }
}
