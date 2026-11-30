// sr71.tape: the SR-71's stability augmentation (SAS) and a basic autopilot, as a pure tool. The simulator's core
// has no SAS: the page asks this program for surface commands (as stick, wheel and pedal positions) and records
// what it answered, so a flight replays without the program.
//
// Structure from the flight manual (T.O. SR-71A-1 section I) and NASA/TP-2002-210718: pitch SAS on high-passed and
// lagged pitch rate, 6.5 deg trailing edge up and 2.5 deg down of authority; roll SAS on roll rate, 4 deg of
// differential elevon; yaw SAS on yaw rate and lateral acceleration, 8 deg of rudder each way, with 30 deg of rudder
// per g of lateral acceleration (the report's equation 1). Gains and filter times are CHOSEN: tuned so the Dutch roll
// at Mach 3 with SAS on is near the YF-12's (1.36 rad/s, damping 0.43). Autopilot: heading by bank (30 deg limit,
// inside the manual's 45), pitch attitude hold, Mach hold by pitch, and the manual's climb schedule (450 KEAS to
// Mach 2.6, then 10 KEAS less per 0.1 Mach) ending in Mach hold.
//
// The filters keep their state in `memory`, which the caller hands back on the next call; the program is called 30
// times a second (dt below). It takes no capabilities. Angles are radians, rates rad/s, speeds m/s; the answer is in
// thousandths of full travel, the simulator's wire unit. Arithmetic only (sine by its series), so the JavaScript
// twin and the Rust tests compute the same bits.

type Mode { Off Attitude MachHold Climb }
type Memory { Memory(
  q_in: Float,
  q_washed: Float,
  q_lagged: Float,
  pitch_integral: Float,
  pitch_ref: Float,
  holding: Bool
) }
type Flying { Flying(
  p: Float,
  q: Float,
  r: Float,
  ay: Float,
  roll: Float,
  pitch: Float,
  heading: Float,
  tas: Float,
  mach: Float,
  keas: Float,
  stick_pitch: Float,
  stick_roll: Float,
  pedal: Float,
  sas: Bool,
  mode: Mode,
  heading_hold: Bool,
  target_heading: Float,
  target_pitch: Float,
  target_mach: Float,
  memory: Memory
) }
type Command { Command(pitch: Int, roll: Int, yaw: Int, memory: Memory) }

// Past this bank the aircraft is outside what this program was built for: it lets go and says so.
type FlyError { Disengaged }

export fn fly(message: Flying) -> Result[Command, FlyError] {
  match {
    abs(message.roll) > 1.2f -> Err(error: Disengaged)
    else -> Ok(value: command(m: message))
  }
}

fn command(m: Flying) -> Command {
  let k = schedule(keas: m.keas)
  let washed = 1.5f / (1.5f + dt()) * (m.memory.q_washed + m.q - m.memory.q_in)
  let lagged = m.memory.q_lagged + dt() / (2f + dt()) * (m.q - m.memory.q_lagged)
  let deg = 57.29577951308232f
  let elevon = match {
    m.sas -> clamp(x: k * (1.6f * washed + 0.25f * lagged) * deg, low: -6.5f, high: 2.5f)
    else -> 0f
  }
  let aileron = match {
    m.sas -> clamp(x: -k * 0.15f * m.p * deg, low: -4f, high: 4f)
    else -> 0f
  }
  let coordinated = 9.80665f * sine(x: m.roll) / clamp(x: m.tas, low: 50f, high: 2000f)
  let rudder = match {
    m.sas -> clamp(
      x: k * 2.2f * (m.r - coordinated) * deg + 30f * m.ay / 9.80665f,
      low: -8f,
      high: 8f
    )
    else -> 0f
  }
  let bank = match {
    m.heading_hold -> clamp(
      x: turn(from: m.heading, to: m.target_heading) * clamp(
        x: m.tas,
        low: 50f,
        high: 2000f
      ) / 196.133f,
      low: -0.5236f,
      high: 0.5236f
    )
    else -> 0f
  }
  let ap_roll = match {
    m.heading_hold -> clamp(x: 2f * (bank - m.roll) - 2f * m.p, low: -0.4f, high: 0.4f)
    else -> 0f
  }
  let engaged = match m.mode {
    Off -> False
    Attitude -> True
    MachHold -> True
    Climb -> True
  }
  let start = match {
    m.memory.holding -> m.memory.pitch_ref
    else -> m.pitch
  }
  let reference = pitch_reference(m, start)
  let error = command_of(m, reference) - m.pitch
  let integral = match {
    engaged -> clamp(x: m.memory.pitch_integral + 0.3f * error * dt(), low: -0.5f, high: 0.5f)
    else -> 0f
  }
  let ap_pitch = match {
    engaged -> clamp(x: 3f * error + integral, low: -0.6f, high: 0.6f)
    else -> 0f
  }
  Command(
    pitch: stick(position: m.stick_pitch + ap_pitch - elevon / 24f),
    roll: stick(position: m.stick_roll + ap_roll + aileron / 14f),
    yaw: stick(position: m.pedal - rudder / 20f),
    memory: Memory(
      q_in: m.q,
      q_washed: washed,
      q_lagged: lagged,
      pitch_integral: integral,
      pitch_ref: reference,
      holding: engaged
    )
  )
}

// The pitch-attitude reference: taken from the current attitude when a mode engages (`start`), then moved slowly by
// the Mach error (Mach hold: 0.1 rad per unit Mach per second) or the speed error against the climb schedule
// (0.0004 rad per m/s per second), within -0.1 to 0.35 rad.
fn pitch_reference(m: Flying, start: Float) -> Float {
  match m.mode {
    Off -> m.pitch
    Attitude -> m.target_pitch
    MachHold -> clamp(x: start + 0.1f * (m.mach - m.target_mach) * dt(), low: -0.1f, high: 0.35f)
    Climb -> match {
      m.mach >= m.target_mach -> clamp(
        x: start + 0.1f * (m.mach - m.target_mach) * dt(),
        low: -0.1f,
        high: 0.35f
      )
      else -> clamp(
        x: start + 0.0004f * (m.keas - climb_keas(mach: m.mach)) * dt(),
        low: -0.1f,
        high: 0.35f
      )
    }
  }
}

// The attitude the inner loop holds: the reference plus a proportional nudge.
fn command_of(m: Flying, reference: Float) -> Float {
  match m.mode {
    Off -> m.pitch
    Attitude -> m.target_pitch
    MachHold -> reference + clamp(x: 2f * (m.mach - m.target_mach), low: -0.04f, high: 0.04f)
    Climb -> match {
      m.mach >= m.target_mach -> reference + clamp(
        x: 2f * (m.mach - m.target_mach),
        low: -0.04f,
        high: 0.04f
      )
      else -> reference + clamp(
        x: 0.002f * (m.keas - climb_keas(mach: m.mach)),
        low: -0.05f,
        high: 0.05f
      )
    }
  }
}

// Seconds between calls.
fn dt() -> Float {
  1f / 30f
}

// Rate gains scaled with 1 / equivalent airspeed about 150 m/s, 0.4 to 2.5 times.
//
//   > schedule(keas: 150f)
//   1f
//   > schedule(keas: 20f)
//   2.5f
fn schedule(keas: Float) -> Float {
  clamp(x: 150f / clamp(x: keas, low: 50f, high: 400f), low: 0.4f, high: 2.5f)
}

// The climb schedule's equivalent airspeed, m/s: 450 KEAS to Mach 2.6, then 10 KEAS less per 0.1 Mach.
//
//   > abs(climb_keas(mach: 2f) - 231.5f) < 0.000001f
//   True
fn climb_keas(mach: Float) -> Float {
  let knots = match {
    mach <= 2.6f -> 450f
    else -> 450f - 100f * (mach - 2.6f)
  }
  knots * 0.5144444444444444f
}

// sin by its Taylor series to the 9th power: within 4e-6 to 90 deg, the same bits in every engine.
//
//   > sine(x: 0f)
//   0f
//   > abs(sine(x: 0.5f) - 0.479425538604203f) < 0.000001f
//   True
fn sine(x: Float) -> Float {
  let x2 = x * x
  x * (1f - x2 / 6f * (1f - x2 / 20f * (1f - x2 / 42f * (1f - x2 / 72f))))
}

//   > clamp(x: 3f, low: -1f, high: 1f)
//   1f
fn clamp(x: Float, low: Float, high: Float) -> Float {
  match {
    x < low -> low
    x > high -> high
    else -> x
  }
}

// The shorter way round from one heading to another, from -pi to pi: positive is a turn to the right.
//
//   > turn(from: 6.2f, to: 0.1f) > 0f
//   True
fn turn(from: Float, to: Float) -> Float {
  let d = (to - from) % 6.283185307179586f
  match {
    d > 3.141592653589793f -> d - 6.283185307179586f
    d < -3.141592653589793f -> d + 6.283185307179586f
    else -> d
  }
}

// A control position in thousandths, held within full travel, rounded to the nearest.
//
//   > stick(position: 9f)
//   1000
//   > stick(position: -0.2506f)
//   -251
fn stick(position: Float) -> Int {
  let x = clamp(x: position, low: -1f, high: 1f) * 1000f
  match {
    x >= 0f -> trunc(x + 0.5f)
    else -> trunc(x - 0.5f)
  }
}
