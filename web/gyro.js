// Looking around by turning the phone (the device-orientation sensor).
//
// The pure part: where the BACK of the device points, from the W3C DeviceOrientation angles, and the turn since a
// reference orientation. The back of the device is used, not its screen axes, so the result does not depend on whether
// the phone is held upright or on its side, and rolling the phone about the line of sight does nothing.
//
// W3C DeviceOrientation Event Specification, section 4 and Appendix A: Earth frame X east, Y north, Z up; the device
// is turned by alpha about Z, then beta about X, then gamma about Y (R = Rz(alpha) Rx(beta) Ry(gamma)). On iOS alpha
// has an arbitrary zero (not north), which is why only the turn since the reference is used.

const RAD = Math.PI / 180;

/** The direction of the device's back, as { yaw, pitch } in radians: yaw clockwise seen from above from the frame's
 *  Y axis, pitch above the horizontal. Angles in degrees, as the event gives them. Pure. */
export function deviceLook(alpha, beta, gamma) {
  const cZ = Math.cos(alpha * RAD), sZ = Math.sin(alpha * RAD);
  const cX = Math.cos(beta * RAD), sX = Math.sin(beta * RAD);
  const cY = Math.cos(gamma * RAD), sY = Math.sin(gamma * RAD);
  // R (0, 0, -1): minus the rotation matrix's third column.
  const x = -(cY * sZ * sX + cZ * sY), y = -(sZ * sY - cZ * cY * sX), z = -(cX * cY);
  return { yaw: Math.atan2(x, y), pitch: Math.asin(Math.max(-1, Math.min(1, z))) };
}

/** An angle wrapped to (-pi, pi]. */
export const wrap = (a) => { const t = (a + Math.PI) % (2 * Math.PI); return (t <= 0 ? t + 2 * Math.PI : t) - Math.PI; };

/** The turn from `ref` to `now` (both from deviceLook): { yaw, pitch } in radians, yaw to the right positive. Pure. */
export const turnSince = (now, ref) => ({ yaw: wrap(now.yaw - ref.yaw), pitch: now.pitch - ref.pitch });

/**
 * The sensor: `enable()` must be called from a tap (iOS asks the user for motion access then) and resolves to null,
 * or to a sentence saying why it could not start. `turn()` is the turn since the reference, or null when off or no
 * reading has come yet; `recentre()` makes the present orientation the reference.
 */
export function createGyro(target = globalThis) {
  let on = false, ref = null, latest = null;
  const hear = (e) => { if (e.alpha === null || e.beta === null || e.gamma === null) return; latest = deviceLook(e.alpha, e.beta, e.gamma); ref ??= latest; };
  return {
    get on() { return on; },
    async enable() {
      const E = target.DeviceOrientationEvent;
      if (!E) return "This device gives no orientation readings here.";
      if (typeof E.requestPermission === "function") {
        try { if (await E.requestPermission() !== "granted") return "Motion access was not granted."; }
        catch (err) { return "Motion access is not available here: " + (err?.message ?? err); }
      }
      ref = null; latest = null; on = true;
      target.addEventListener("deviceorientation", hear);
      await new Promise((r) => setTimeout(r, 700));
      if (latest === null) { this.disable(); return "No orientation readings arrived (the sensor may be blocked for this page)."; }
      return null;
    },
    disable() { on = false; target.removeEventListener?.("deviceorientation", hear); ref = null; latest = null; },
    recentre() { ref = latest; },
    turn() { return on && latest && ref ? turnSince(latest, ref) : null; },
  };
}
