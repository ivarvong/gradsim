//! Re-fly a flight log natively and report whether it reproduces the recorded state.
//! Usage: replay <log file> [terrain tile ...] [--country <index file> <directory of its tiles>]
//! The country's tiles are read as the flight comes to them, by bake/country.py's names, and let go behind it.
use simcore::country::{Cell, Country};
use simcore::log::{replay_over, Log, Verdict};
use simcore::terrain::Tile;
use std::process::ExitCode;

fn run() -> Result<bool, String> {
    let mut args = std::env::args().skip(1).collect::<Vec<_>>();
    let country = match args.iter().position(|a| a == "--country") {
        Some(i) if args.len() == i + 3 => {
            let given = args.split_off(i);
            let bytes = std::fs::read(&given[1]).map_err(|e| format!("cannot read {}: {e}", given[1]))?;
            Some((Country::parse(&bytes).map_err(|e| format!("not a country's index: {e:?}"))?, given[2].clone()))
        }
        Some(_) => return Err("--country comes last, with an index file and a directory".into()),
        None => None,
    };
    let mut args = args.into_iter();
    let path = args.next().ok_or("usage: replay <log file> [terrain tile ...]")?;
    let text = std::fs::read_to_string(&path).map_err(|e| format!("cannot read {path}: {e}"))?;
    let log = Log::parse(&text).map_err(|e| format!("not a valid log: {e:?}"))?;
    let tiles = args
        .map(|p| {
            let bytes = std::fs::read(&p).map_err(|e| format!("cannot read {p}: {e}"))?;
            Tile::parse(&bytes).map_err(|e| format!("not a valid terrain tile: {e:?}"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut load = |ground: &Country, cell: Cell| {
        let Some((_, directory)) = &country else { return false };
        ground.keep_around(cell, 2);
        let path = format!("{directory}/n{:+04}e{:+05}.simtile", cell.row, cell.column);
        std::fs::read(path).is_ok_and(|bytes| ground.load(&bytes).is_ok())
    };
    let (ended, verdict) =
        replay_over(&log, &tiles, country.as_ref().map(|(c, _)| c), &mut load).map_err(|e| format!("replay failed: {e:?}"))?;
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
