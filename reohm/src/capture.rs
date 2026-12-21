// Explicit offline replay recording. Synchronous GPU readback is excluded from benchmarks.
use crate::{flight, Res};
use std::io::{BufWriter, Write};
pub struct Movie {
    pixels: Vec<u32>,
    audio: BufWriter<std::fs::File>,
}
impl Movie {
    pub fn open() -> Res<Self> {
        Ok(Self {
            pixels: vec![0; 1920 * 1080],
            audio: BufWriter::new(std::fs::File::create("out/film.f32")?),
        })
    }
    pub fn sound(&mut self, block: &[f32; 800]) -> Res<()> {
        for sample in block {
            self.audio.write_all(&sample.to_le_bytes())?;
        }
        Ok(())
    }
    pub fn write(&mut self) -> Res<()> {
        unsafe {
            flight::gpu::metal_read(self.pixels.as_mut_ptr());
            let raw = std::slice::from_raw_parts(
                self.pixels.as_ptr().cast::<u8>(),
                self.pixels.len() * 4,
            );
            std::io::stdout().lock().write_all(raw)?;
        }
        Ok(())
    }
}
