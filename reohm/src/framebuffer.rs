// SwitchOS QEMU board: /dev/input/event0, little endian XRGB8888 at 2x.
use std::{
    cell::RefCell,
    fs::{File, OpenOptions},
    io::{ErrorKind, Read, Seek, Write},
    os::unix::fs::OpenOptionsExt,
};
struct Board {
    fb: File,
    input: File,
    held: [bool; 256],
    image: Vec<u32>,
}
thread_local! {static BOARD: RefCell<Option<Board>>=const{RefCell::new(None)};}
pub unsafe fn start(
    _title: *const std::ffi::c_char,
    _width: i32,
    _shader: *const std::ffi::c_char,
) -> i32 {
    let fb = OpenOptions::new().write(true).open("/dev/fb0").unwrap();
    let input = OpenOptions::new()
        .read(true)
        .custom_flags(0x800)
        .open("/dev/input/event0")
        .unwrap();
    BOARD.with(|b| {
        *b.borrow_mut() = Some(Board {
            fb,
            input,
            held: [false; 256],
            image: vec![0; 1280 * 720],
        })
    });
    println!("Reohm framebuffer online");
    1
}
pub unsafe fn controls(sticks: *mut u32, _duo: i32, lunar: i32) -> i32 {
    BOARD.with(|b| {
        let mut slot = b.borrow_mut();
        let board = slot.as_mut().unwrap();
        let mut flags = 0;
        loop {
            let mut event = [0; 24];
            match board.input.read(&mut event) {
                Ok(24) => {}
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                _ => return -1,
            }
            if event[16..18] != [1, 0] || event[19] != 0 {
                continue;
            }
            let code = event[18];
            board.held[code as usize] = event[20] != 0;
            if event[20] == 1 {
                flags |= match code {
                    16 => return -1,
                    47 => 65536,
                    3 => 32,
                    2 if lunar == 0 => 128,
                    48 => 64,
                    54 => 4 << 8,
                    28 => 1,
                    1 | 25 => 2,
                    57 => 4,
                    15 => 16,
                    _ => 0,
                }
            }
        }
        let k = board.held;
        let axis = |p: usize, n: usize| ((k[p] as i8 - k[n] as i8) * 127) as u8;
        *sticks = u32::from_le_bytes([axis(32, 30), axis(31, 17), axis(106, 105), axis(108, 103)]);
        *sticks.add(1) = u32::from_le_bytes([axis(38, 36), axis(37, 23), 0, axis(24, 22)]);
        if lunar != 0 {
            for (p, [left, right, a, b, c, d]) in
                [[105, 106, 19, 20, 44, 45], [49, 50, 8, 9, 10, 11]]
                    .into_iter()
                    .enumerate()
            {
                let pitch = k[left] as i32 - k[right] as i32;
                let yaw = k[b] as i32 - k[a] as i32;
                let roll = k[d] as i32 - k[c] as i32;
                let code = if yaw != 0 || roll != 0 {
                    flags |= 128 << (p * 8);
                    (13 + pitch + 3 * yaw + 9 * roll) as u8
                } else {
                    axis(right, left)
                };
                *sticks.add(p) = (*sticks.add(p) & 0xff00ffff) | ((code as u32) << 16);
            }
        }
        flags
    })
}
pub unsafe fn present(pixels: *const u32, _sound: i32, width: i32) {
    BOARD.with(|b| {
        let mut slot = b.borrow_mut();
        let board = slot.as_mut().unwrap();
        if width == 1920 {
            let src = std::slice::from_raw_parts(pixels, 1920 * 1080);
            for (y, row) in board.image.chunks_exact_mut(1280).enumerate() {
                for (x, pixel) in row.iter_mut().enumerate() {
                    *pixel = src[(3 * y / 2) * 1920 + 3 * x / 2];
                }
            }
        } else {
            let src = std::slice::from_raw_parts(pixels, 640 * 360);
            for (row, scan) in board
                .image
                .chunks_exact_mut(2560)
                .zip(src.chunks_exact(640))
            {
                let (a, b) = row.split_at_mut(1280);
                for (pair, pixel) in a.chunks_exact_mut(2).zip(scan) {
                    pair.fill(*pixel);
                }
                b.copy_from_slice(a);
            }
        }
        board.fb.rewind().unwrap();
        board
            .fb
            .write_all(std::slice::from_raw_parts(
                board.image.as_ptr().cast(),
                board.image.len() * 4,
            ))
            .unwrap();
    })
}
pub unsafe fn finish() {}
