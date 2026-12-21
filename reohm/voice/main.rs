mod inference;
mod parakeet;
mod speech;
use inference::Session;
use parakeet::{Parakeet, Variant};
use speech::{Recognizer, Transcript, Utterance};
use std::io::Read;

extern "C" {
    fn peak_kib() -> i64;
}

fn run<M: Recognizer>(
    engine: &mut Session<M>,
    clip: Utterance,
    count: usize,
) -> Result<(), String> {
    println!("audio={:.3}s", clip.seconds());
    if clip.is_quiet() {
        println!("[no speech]");
        return Ok(());
    }
    for i in 1..=count {
        let (result, time) = engine
            .run(&clip)
            .map_err(|e| format!("Transcription failed: {e:?}"))?;
        let text = match result {
            Transcript::Text(s) => s,
            Transcript::NoSpeech => "[no speech]".into(),
        };
        println!(
            "run={i} decode={:.1}ms RTF={:.3} peak={:.1}MiB\n{text}",
            time.as_secs_f64() * 1000.,
            time.as_secs_f64() / clip.seconds(),
            unsafe { peak_kib() } as f64 / 1024.
        );
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn talk<M: Recognizer>(engine: &mut Session<M>) -> Result<(), String> {
    extern "C" {
        fn capture(pcm: *mut f32, samples: i32) -> i32;
    }
    let mut line = String::new();
    loop {
        eprintln!("Enter to talk, q to quit.");
        line.clear();
        if std::io::stdin()
            .read_line(&mut line)
            .map_err(|e| e.to_string())?
            == 0
            || line.trim() == "q"
        {
            return Ok(());
        }
        let mut pcm = vec![0f32; speech::RATE * 10];
        let n = unsafe { capture(pcm.as_mut_ptr(), pcm.len() as i32) };
        if n < 0 {
            return Err("Microphone unavailable. Check Terminal microphone access.".into());
        }
        pcm.truncate(n as usize);
        match Utterance::from_samples(pcm) {
            Ok(clip) => run(engine, clip, 1)?,
            Err(e) => eprintln!("No usable recording ({e:?})"),
        }
    }
}
fn main() -> Result<(), String> {
    let args: Vec<_> = std::env::args().collect();
    let variant = match args.get(1).map(String::as_str) {
        None | Some("600") => Variant::Unified600,
        Some("stream") => Variant::Streaming600,
        Some("110") => Variant::Ctc110,
        _ => return Err("model must be 600, stream or 110".into()),
    };
    let mut path = args.get(2).map(String::as_str).unwrap_or("prompt.wav");
    let demo = path == "--demo";
    if demo {
        path = "prompt.wav";
    }
    let count = args
        .get(3)
        .map(String::as_str)
        .unwrap_or("1")
        .parse::<usize>()
        .ok()
        .filter(|n| (1..=100).contains(n))
        .ok_or("expected 1-100 passes")?;
    println!("REOHM / {variant:?} / CPU INT8 / 2 threads");
    let mut session =
        Session::open(|| Parakeet::load(variant, 2, count == 1)).map_err(|e| format!("{e:?}"))?;
    println!("load={}ms", session.load.as_millis());
    #[cfg(target_os = "macos")]
    if path == "--mic" {
        return talk(&mut session);
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(1048577).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    if bytes.len() > 1048576 {
        return Err("WAV exceeds one MiB".into());
    }
    let clip = Utterance::wav(&bytes)
        .map_err(|e| format!("{e:?}: expected 16kHz mono PCM16 WAV, 0.1-30s"))?;
    run(&mut session, clip, count)?;
    #[cfg(target_os = "macos")]
    if demo {
        return talk(&mut session);
    }
    Ok(())
}
