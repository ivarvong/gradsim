// Only the native host owns the socket. Each peer contributes one input per tick.
use crate::Res;
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    time::Duration,
};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Input {
    pub sticks: u32,
    pub buttons: u8,
}
impl Input {
    pub fn bytes(self) -> [u8; 5] {
        let [a, b, c, d] = self.sticks.to_le_bytes();
        [a, b, c, d, self.buttons]
    }
    pub fn parse([a, b, c, d, buttons]: [u8; 5]) -> Res<Self> {
        if [a, b, c, d].contains(&128) {
            return Err("axis outside signed stick range".into());
        }
        Ok(Self {
            sticks: u32::from_le_bytes([a, b, c, d]),
            buttons,
        })
    }
}
#[derive(Clone, Copy)]
pub enum Seat {
    One,
    Two,
}
pub struct Match {
    stream: TcpStream,
    seat: Seat,
    pending: [(Input, u32); 2],
    tick: u64,
}
impl Match {
    pub fn connect(seat: Seat, addr: SocketAddr, version: u32) -> Res<Self> {
        let stream = match seat {
            Seat::One => {
                let server = TcpListener::bind(addr)?;
                println!("Waiting for player two at {}", server.local_addr()?);
                server.accept()?.0
            }
            Seat::Two => TcpStream::connect_timeout(&addr, Duration::from_secs(5))?,
        };
        Self::handshake(stream, seat, version)
    }
    pub fn handshake(mut stream: TcpStream, seat: Seat, version: u32) -> Res<Self> {
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(Duration::from_secs(4)))?;
        stream.set_write_timeout(Some(Duration::from_secs(4)))?;
        let mut hello = *b"REOHM003....";
        hello[8..].copy_from_slice(&version.to_le_bytes());
        stream.write_all(&hello)?;
        let mut other = [0; 12];
        stream.read_exact(&mut other)?;
        if other != hello {
            return Err("different cartridge or protocol version".into());
        }
        Ok(Self {
            stream,
            seat,
            pending: Default::default(),
            tick: 0,
        })
    }
    // Send for tick N+2 before consuming tick N. Both peers insert the same two idle inputs.
    // A periodic checkpoint travels with its input so it never adds a round trip.
    pub fn exchange(&mut self, mine: Input, digest: impl FnOnce() -> u32) -> Res<[Input; 2]> {
        let check = self.tick != 0 && self.tick.is_multiple_of(120);
        let hash = if check { digest() } else { 0 };
        let mut packet = [0; 9];
        packet[..5].copy_from_slice(&mine.bytes());
        packet[5..].copy_from_slice(&hash.to_le_bytes());
        self.stream
            .write_all(&packet[..if check { 9 } else { 5 }])?;
        let idx = self.tick as usize % 2;
        let (mine, expected) = std::mem::replace(&mut self.pending[idx], (mine, hash));
        self.tick += 1;
        if self.tick <= 2 {
            return Ok([Input::default(); 2]);
        }
        let tick = self.tick - 3;
        let mut remote = [0; 5];
        self.stream.read_exact(&mut remote)?;
        if tick != 0 && tick.is_multiple_of(120) {
            let mut bytes = [0; 4];
            self.stream.read_exact(&mut bytes)?;
            if u32::from_le_bytes(bytes) != expected {
                return Err(format!("peer simulation diverged after {tick} ticks").into());
            }
        }
        let theirs = Input::parse(remote)?;
        Ok(match self.seat {
            Seat::One => [mine, theirs],
            Seat::Two => [theirs, mine],
        })
    }
}

pub const HEADER: &[u8; 8] = b"REOHM2\0\0";
pub struct Replay {
    pub best: u32,
    pub frames: std::vec::IntoIter<[Input; 2]>,
}
impl Replay {
    pub fn parse(data: &[u8]) -> Res<Self> {
        let (payload, width) = match data.strip_prefix(HEADER) {
            Some(buf) => (buf, 10),
            None => (data, 5),
        };
        if payload.len() < 4 + width || !(payload.len() - 4).is_multiple_of(width) {
            return Err("invalid recording size".into());
        }
        let best = u32::from_le_bytes(payload[..4].try_into()?);
        let mut frames = Vec::new();
        for frame in payload[4..].chunks_exact(width) {
            let one = Input::parse(frame[..5].try_into()?)?;
            let two = if width == 10 {
                Input::parse(frame[5..].try_into()?)?
            } else {
                Input::default()
            };
            frames.push([one, two]);
        }
        Ok(Self {
            best,
            frames: frames.into_iter(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn socket_seats_and_version_check() -> Res<()> {
        for mismatch in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0")?;
            let addr = listener.local_addr()?;
            let a = Input {
                sticks: 0x7f,
                buttons: 4,
            };
            let b = Input {
                sticks: 0x7f00,
                buttons: 0,
            };
            let client = std::thread::spawn(move || {
                let socket = TcpStream::connect(addr).unwrap();
                let link = Match::handshake(socket, Seat::Two, 5);
                if mismatch {
                    assert!(link.is_err());
                } else {
                    let mut link = link.unwrap();
                    for _ in 0..2 {
                        assert_eq!(link.exchange(b, || 0).unwrap(), [Input::default(); 2]);
                    }
                    assert_eq!(link.exchange(b, || 0).unwrap(), [a, b]);
                    for _ in 3..122 {
                        link.exchange(b, || 1).unwrap();
                    }
                    assert!(link
                        .exchange(b, || 1)
                        .unwrap_err()
                        .to_string()
                        .contains("diverged"));
                }
            });
            let link = Match::handshake(
                listener.accept()?.0,
                Seat::One,
                if mismatch { 4 } else { 5 },
            );
            if mismatch {
                assert!(link.is_err());
            } else {
                let mut link = link?;
                for _ in 0..2 {
                    assert_eq!(link.exchange(a, || 0)?, [Input::default(); 2]);
                }
                assert_eq!(link.exchange(a, || 0)?, [a, b]);
                for _ in 3..122 {
                    link.exchange(a, || 2)?;
                }
                assert!(link
                    .exchange(a, || 2)
                    .unwrap_err()
                    .to_string()
                    .contains("diverged"));
            }
            client.join().unwrap();
        }
        Ok(())
    }
    #[test]
    fn recordings() -> Res<()> {
        let pair = [
            Input {
                sticks: 123,
                buttons: 32,
            },
            Input {
                sticks: 456,
                buttons: 4,
            },
        ];
        let mut bytes = HEADER.to_vec();
        bytes.extend(77u32.to_le_bytes());
        for p in pair {
            bytes.extend(p.bytes());
        }
        let mut replay = Replay::parse(&bytes)?;
        assert_eq!(replay.best, 77);
        assert_eq!(replay.frames.next(), Some(pair));
        assert_eq!(
            Replay::parse(&bytes[8..17])?.frames.next(),
            Some([pair[0], Input::default()])
        );
        bytes.pop();
        assert!(Replay::parse(&bytes).is_err());
        bytes.push(128);
        bytes[17] = 128;
        assert!(Replay::parse(&bytes).is_err());
        Ok(())
    }
}
