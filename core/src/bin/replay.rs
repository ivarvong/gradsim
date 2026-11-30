//! Re-fly a flight log natively and report whether it reproduces the recorded state.
//! Usage: replay <log file> [terrain tile ...]
use simcore::log::{replay, Log, Verdict};
use simcore::terrain::Tile;
use std::process::ExitCode;

fn run() -> Result<bool, String> {
    let mut args = std::env::args().skip(1);
    let path = args.next().ok_or("usage: replay <log file> [terrain tile ...]")?;
    let text = std::fs::read_to_string(&path).map_err(|e| format!("cannot read {path}: {e}"))?;
    let log = Log::parse(&text).map_err(|e| format!("not a valid log: {e:?}"))?;
    let tiles = args
        .map(|p| {
            let bytes = std::fs::read(&p).map_err(|e| format!("cannot read {p}: {e}"))?;
            Tile::parse(&bytes).map_err(|e| format!("not a valid terrain tile: {e:?}"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let (ended, verdict) = replay(&log, &tiles).map_err(|e| format!("replay failed: {e:?}"))?;
    let word = match verdict {
        Verdict::Match => "MATCH",
        Verdict::Diverged { .. } => "DIVERGED",
    };
    println!("tick {} fingerprint {:016x} {word}", ended.tick, ended.fingerprint);
    Ok(verdict == Verdict::Match)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
    }
}
