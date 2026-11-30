// Pilot controls: one curve for the keyboard, the touch stick and a gamepad, and a reading of a
// Gamepad API device. Nothing here touches the kernel. A resting stick is zero; the throw is the
// full control, not a fraction of it.

/**
 * A spring-centered axis. `deadzone` is the fraction that stays zero (a resting gamepad sits a
 * little off centre). Past it, the same curve the touch stick has used: soft in the middle, full
 * at the stop. `x` is -1..1.
 */
export function shape(x, deadzone = 0) {
  if (!Number.isFinite(x)) return 0;
  const s = Math.sign(x);
  const a = Math.min(1, Math.abs(x));
  if (!(deadzone < 1) || a <= deadzone) return a <= (deadzone > 0 ? deadzone : 0) ? 0 : s * a * (0.45 + 0.55 * a * a);
  const u = (a - deadzone) / (1 - deadzone);
  return s * u * (0.45 + 0.55 * u * u);
}

/** A keyboard axis: +1 while `pos` is held, -1 while `neg` is held, 0 if both or neither. */
export const keyAxis = (held, pos, neg) => (held(pos) ? 1 : 0) - (held(neg) ? 1 : 0);

const buttonValue = (pad, i) => {
  const b = pad.buttons?.[i];
  if (b == null) return 0;
  if (typeof b === "number") return b;
  return Number(b.value ?? (b.pressed ? 1 : 0)) || 0;
};
const buttonDown = (pad, i) => buttonValue(pad, i) > 0.5;

/**
 * One sample of a gamepad or HOTAS.
 *
 * A device with `mapping === "standard"` (the W3C gamepad): left stick to fly (forward is nose
 * down, and nose-down is negative pitch here, because pull is positive), right stick sideways is
 * the rudder, the right trigger adds throttle and the left trigger takes it away, the d-pad steps
 * the trim once per press.
 *
 * Anything else is read as a HOTAS: stick on the first two axes, the throttle on the third (the
 * usual lever, back at -1 for idle and forward at +1 for full), rudder on the sixth axis when the
 * device has one.
 *
 * `prev` is the previous sample's `held`, so the d-pad steps once per press. Returns null when
 * there is no device to read.
 */
export function readDevice(pad, prev = {}) {
  if (!pad?.connected || !pad.axes || pad.axes.length < 2) return null;
  const ax = (i) => Number(pad.axes[i]) || 0;
  const standard = pad.mapping === "standard";
  const dead = 0.12;
  const roll = shape(ax(0), dead);
  const pitch = shape(-ax(1), dead);
  const up = standard && buttonDown(pad, 12);
  const down = standard && buttonDown(pad, 13);
  const trimStep = (up && !prev.up ? 0.02 : 0) - (down && !prev.down ? 0.02 : 0);
  if (standard) {
    return {
      pitch, roll, rudder: shape(ax(2), dead),
      throttle: null,
      throttleRate: buttonValue(pad, 7) - buttonValue(pad, 6),
      trimStep, held: { up, down },
    };
  }
  const hasLever = pad.axes.length >= 3;
  const lever = Math.max(-1, Math.min(1, ax(2)));
  return {
    pitch, roll,
    rudder: pad.axes.length > 5 ? shape(ax(5), dead) : 0,
    throttle: hasLever ? (lever + 1) / 2 : null,
    throttleRate: 0,
    trimStep, held: { up, down },
  };
}

/** The first connected gamepad, or null. `getGamepads` is the browser's. */
export function primaryDevice(getGamepads) {
  const list = typeof getGamepads === "function" ? getGamepads() : [];
  for (const p of list || []) if (p?.connected) return p;
  return null;
}

/**
 * Whether this sample should fly the airplane. A connected pad whose sticks sit in the deadzone
 * must not zero a keyboard the pilot is using. A HOTAS throttle is an axis, so it always flies.
 */
export function deviceActive(sample) {
  if (!sample) return false;
  if (sample.throttle != null) return true;
  return Math.abs(sample.pitch) + Math.abs(sample.roll) + Math.abs(sample.rudder) > 0
    || Math.abs(sample.throttleRate) > 0 || sample.trimStep !== 0;
}
