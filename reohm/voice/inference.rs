// Shared inference boundary. Models own their runtime handles and reusable weights.
use std::time::{Duration, Instant};
pub trait Model {
    type Input: ?Sized;
    type Output;
    type Error;
    fn predict(&mut self, input: &Self::Input) -> Result<Self::Output, Self::Error>;
}
pub struct Session<M> {
    model: M,
    pub load: Duration,
}
impl<M: Model> Session<M> {
    pub fn open(load: impl FnOnce() -> Result<M, M::Error>) -> Result<Self, M::Error> {
        let start = Instant::now();
        let model = load()?;
        Ok(Self {
            model,
            load: start.elapsed(),
        })
    }
    pub fn run(&mut self, input: &M::Input) -> Result<(M::Output, Duration), M::Error> {
        let start = Instant::now();
        let result = self.model.predict(input)?;
        Ok((result, start.elapsed()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Counter(u32);
    impl Model for Counter {
        type Input = bool;
        type Output = u32;
        type Error = ();
        fn predict(&mut self, ok: &bool) -> Result<u32, ()> {
            if !ok {
                return Err(());
            }
            self.0 += 1;
            Ok(self.0)
        }
    }
    #[test]
    fn session_reuses_weights_after_error() {
        let mut s = Session::open(|| Ok(Counter(0))).unwrap();
        assert_eq!(s.run(&true).unwrap().0, 1);
        assert!(s.run(&false).is_err());
        assert_eq!(s.run(&true).unwrap().0, 2);
    }
}
