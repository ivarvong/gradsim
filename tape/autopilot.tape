// autopilot.tape: a two-axis autopilot as a pure tool. It holds a heading by banking toward it and holds a
// pitch attitude, and answers the stick positions to fly. It takes no capabilities: it cannot read a clock,
// storage or another program, so the same message always gets the same answer.
// Angles are radians. Stick positions are thousandths of full travel, the simulator's wire unit.

type Flying { Flying(
  roll: Float,
  pitch: Float,
  heading: Float,
  target_heading: Float,
  target_pitch: Float
) }
type Stick { Stick(pitch: Int, roll: Int) }

// Past this bank the aircraft is not in a state this autopilot was designed for: it lets go and says so.
type SteerError { Disengaged }

export fn steer(message: Flying) -> Result[Stick, SteerError] {
  match {
    abs(message.roll) > 1.05f -> Err(error: Disengaged)
    else -> Ok(value: Stick(
      pitch: stick(
        position: (message.target_pitch - message.pitch) * 4f + 0.1f,
        low: -0.5f,
        high: 0.6f
      ),
      roll: stick(
        position: (
          bank_for(turn: turn(from: message.heading, to: message.target_heading)) - message.roll
        ) * 1.5f,
        low: -0.4f,
        high: 0.4f
      )
    ))
  }
}

// The shorter way round from one heading to another, from -pi to pi: positive is a turn to the right.
//
//   > turn(from: 6.2f, to: 0.1f) > 0f
//   True
//   > turn(from: 0.1f, to: 6.2f) < 0f
//   True
//   > turn(from: 1f, to: 1f)
//   0f
fn turn(from: Float, to: Float) -> Float {
  let d = (to - from) % (2f * pi())
  match {
    d > pi() -> d - 2f * pi()
    d < -pi() -> d + 2f * pi()
    else -> d
  }
}

// Bank in proportion to the turn wanted, and never more than 20 degrees.
//
//   > bank_for(turn: -3f)
//   -0.35f
//   > bank_for(turn: 0.1f)
//   0.12f
fn bank_for(turn: Float) -> Float {
  max(a: -0.35f, b: min(a: 0.35f, b: turn * 1.2f))
}

// A stick position within its limits, in thousandths, rounded to the nearest.
//
//   > stick(position: 9f, low: -0.4f, high: 0.4f)
//   400
//   > stick(position: -0.0004f, low: -0.4f, high: 0.4f)
//   0
//   > stick(position: -0.2506f, low: -0.4f, high: 0.4f)
//   -251
fn stick(position: Float, low: Float, high: Float) -> Int {
  let x = max(a: low, b: min(a: high, b: position)) * 1000f
  match {
    x >= 0f -> trunc(x + 0.5f)
    else -> trunc(x - 0.5f)
  }
}
