use super::{
    inference::Model,
    speech::{Error, Recognizer, Transcript, Utterance},
};
use std::{
    ffi::{c_char, c_void, CStr},
    ptr::NonNull,
};
extern "C" {
    fn load_unified(threads: i32) -> *mut c_void;
    fn load_offline(threads: i32, unified: i32) -> *mut c_void;
    fn release_model(model: *mut c_void, online: i32);
    fn offline_decode(model: *mut c_void, x: *const f32, n: i32, out: *mut u8, cap: i32) -> i32;
    fn unified_decode(
        model: *mut c_void,
        x: *const f32,
        n: i32,
        out: *mut u8,
        cap: i32,
        trace: i32,
    ) -> i32;
}
#[no_mangle]
extern "C" fn partial(samples: i32, text: *const c_char) {
    let s = unsafe { CStr::from_ptr(text) }.to_string_lossy();
    eprintln!("  {:4.2}s audio  {}", samples as f64 / 16000., s);
}
#[derive(Clone, Copy, Debug)]
pub enum Variant {
    Streaming600,
    Unified600,
    Ctc110,
}
pub struct Parakeet {
    handle: NonNull<c_void>,
    variant: Variant,
    pub trace: bool,
}
impl Parakeet {
    pub fn load(variant: Variant, threads: i32, trace: bool) -> Result<Self, Error> {
        let handle = NonNull::new(unsafe {
            match variant {
                Variant::Streaming600 => load_unified(threads),
                Variant::Ctc110 => load_offline(threads, 0),
                Variant::Unified600 => load_offline(threads, 1),
            }
        })
        .ok_or(Error::Load)?;
        Ok(Self {
            handle,
            variant,
            trace,
        })
    }
}
impl Drop for Parakeet {
    fn drop(&mut self) {
        unsafe {
            release_model(
                self.handle.as_ptr(),
                matches!(self.variant, Variant::Streaming600) as i32,
            )
        }
    }
}
impl Recognizer for Parakeet {}
impl Model for Parakeet {
    type Input = Utterance;
    type Output = Transcript;
    type Error = Error;
    fn predict(&mut self, clip: &Utterance) -> Result<Transcript, Error> {
        let x = clip.samples();
        let mut out = [0u8; 8192];
        let handle = self.handle.as_ptr();
        let n = x.len() as i32;
        let p = out.as_mut_ptr();
        let cap = out.len() as i32;
        let status = unsafe {
            match self.variant {
                Variant::Streaming600 => {
                    unified_decode(handle, x.as_ptr(), n, p, cap, self.trace as i32)
                }
                Variant::Ctc110 | Variant::Unified600 => {
                    offline_decode(handle, x.as_ptr(), n, p, cap)
                }
            }
        };
        if status != 0 {
            return Err(Error::Decode);
        }
        let s = CStr::from_bytes_until_nul(&out)
            .map_err(|_| Error::Text)?
            .to_str()
            .map_err(|_| Error::Text)?
            .trim();
        Ok(if s.is_empty() {
            Transcript::NoSpeech
        } else {
            Transcript::Text(s.to_owned())
        })
    }
}
