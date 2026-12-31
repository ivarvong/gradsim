//! Every way a program can go wrong, one at a time, to show that the flight goes on. It holds the controls level like a
//! passable autopilot until its knob is turned to a fault. test/programs.test.mjs flies all of them.
mod gradsim;
use gradsim::*;

program!(f64, misbehave);

fn misbehave(was: f64) -> (f64, i32) {
    fly::pitch((0.05 - read::pitch()) * 2.0);
    fly::roll(-read::roll());
    let fault = knob!("fault", was, 0.0, 9.0, 1.0);
    match fault as i32 {
        1 => hang(),
        2 => panic!("on purpose"),
        3 => drop(std::hint::black_box(vec![1u8; 64 << 20])),
        4 => (0..99).for_each(|_| radio::say("Me again.")),
        5 => fly::pitch(f64::NAN),
        6 => paint_forever(),
        7 => println!("{}", dig(1)),
        8 => return (fault, 0),
        9 => sim::note(&"very long ".repeat(100)),
        _ => {}
    }
    (fault, 4)
}

/// An endless loop: the worst thing a program can do to a page.
fn hang() {
    let mut n = 0u64;
    while std::hint::black_box(true) {
        n = std::hint::black_box(n.wrapping_add(1));
    }
}

fn paint_forever() {
    draw::frame(100.0, 100.0);
    for x in 0..1_000_000 {
        draw::circle(x as f64, 50.0, 1.0);
    }
}

#[allow(unconditional_recursion)]
fn dig(depth: u64) -> u64 {
    std::hint::black_box(dig(std::hint::black_box(depth + 1)) + 1)
}
