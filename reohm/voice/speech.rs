use super::inference::Model;
pub const RATE: usize = 16000;
#[derive(Debug, PartialEq)]
pub enum Error {
    BadWave,
    Length,
    Load,
    Decode,
    Text,
}
pub struct Utterance(Vec<f32>);
impl Utterance {
    pub fn from_samples(samples: Vec<f32>) -> Result<Self, Error> {
        if !(RATE / 10..=RATE * 30).contains(&samples.len()) {
            return Err(Error::Length);
        }
        if samples.iter().any(|v| !v.is_finite()) {
            return Err(Error::BadWave);
        }
        Ok(Self(samples))
    }
    pub fn samples(&self) -> &[f32] {
        &self.0
    }
    // Reject digital silence and very low noise. This is not general VAD.
    pub fn is_quiet(&self) -> bool {
        self.0
            .chunks(RATE / 50)
            .all(|frame| frame.iter().map(|x| x * x).sum::<f32>() < frame.len() as f32 * 1e-6)
    }
    pub fn seconds(&self) -> f64 {
        self.0.len() as f64 / RATE as f64
    }
    pub fn wav(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.get(..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
            return Err(Error::BadWave);
        }
        let mut tail = &bytes[12..];
        let mut format = false;
        while tail.len() >= 8 {
            let n = u32::from_le_bytes(tail[4..8].try_into().unwrap()) as usize;
            let body = tail.get(8..8 + n).ok_or(Error::BadWave)?;
            match &tail[..4] {
                b"fmt " => {
                    format = body.get(..16)
                        == Some(&[1, 0, 1, 0, 128, 62, 0, 0, 0, 125, 0, 0, 2, 0, 16, 0]);
                    if !format {
                        return Err(Error::BadWave);
                    }
                }
                b"data" if format => {
                    if n % 2 != 0 || !(RATE / 5..=RATE * 2 * 30).contains(&n) {
                        return Err(Error::Length);
                    }
                    return Self::from_samples(
                        body.chunks_exact(2)
                            .map(|p| i16::from_le_bytes([p[0], p[1]]) as f32 / 32768.)
                            .collect(),
                    );
                }
                _ => {}
            }
            tail = tail.get(8 + n + n % 2..).ok_or(Error::BadWave)?;
        }
        Err(Error::BadWave)
    }
}
pub enum Transcript {
    NoSpeech,
    Text(String),
}
pub trait Recognizer: Model<Input = Utterance, Output = Transcript, Error = Error> {}

#[cfg(test)]
mod tests {
    use super::*;
    fn wav() -> Vec<u8> {
        let mut b=b"RIFF\xa4\x0c\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x80\x0c\0\0".to_vec();
        b.resize(3244, 0);
        b
    }
    #[test]
    fn pcm() {
        let mut b = wav();
        b[45] = 128;
        let clip = Utterance::wav(&b).unwrap();
        assert_eq!(clip.samples().len(), 1600);
        assert_eq!(clip.samples()[0], -1.);
        assert!(!clip.is_quiet());
        assert!(Utterance::wav(&wav()).unwrap().is_quiet());
    }
    #[test]
    fn rejects_bad_audio() {
        let mut b = wav();
        b[22] = 2;
        assert!(Utterance::wav(&b).is_err());
        assert!(Utterance::wav(&wav()[..100]).is_err());
        assert!(Utterance::from_samples(vec![f32::NAN; 1600]).is_err());
        assert!(Utterance::from_samples(vec![0.; 30 * RATE + 1]).is_err());
    }
}
