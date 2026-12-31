mod gradsim;
use gradsim::*;

/// The height to hold, once engaged. Metres above the sea.
#[derive(Default)]
struct Hold(Option<f64>);

program!(Hold, step);

fn step(hold: Hold) -> (Hold, i32) {
    if read::engaged() == 0.0 {
        return (Hold(None), 4);
    }
    let wanted = hold.0.unwrap_or_else(|| read::altitude_msl());
    let wanted = knob!("altitude", wanted / FT, 0.0, 12_000.0, 100.0) * FT;
    // Climb at a tenth of the error each second, at most 2.5 m/s; hold the nose that gives it; keep the wings level.
    let climb = ((wanted - read::altitude_msl()) * 0.1).clamp(-2.5, 2.5);
    let nose = 0.03 + (climb - read::vertical_speed()) * 0.04;
    fly::pitch((nose - read::pitch()) * 4.0 - read::pitch_rate());
    fly::roll(-read::roll() * 1.5);
    (Hold(Some(wanted)), 4)
}
