// A program that flies a Cessna 172 from a standing start on one runway to a full stop on another, over the country's
// ground. Ten times a second it reads the core's snapshot and moves the same controls a hand would: yoke, pedals, trim,
// throttle, mixture, flaps, brakes. It is told where it is exactly (the snapshot's position), which a pilot with a GPS
// roughly is; it looks at nothing else a pilot has not got. The gains are CHOSEN by trial on this core.
const D = Math.PI / 180, FT = 0.3048, KT = 0.514444, NM = 1852, R = 6371008.8;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Distance (m) and bearing (rad) on the sphere: a course to steer by, corrected ten times a second. */
export function course(lat1, lon1, lat2, lon2) {
  const dl = lon2 - lon1, a = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dl / 2) ** 2;
  return { distance: 2 * R * Math.asin(Math.sqrt(a)), bearing: Math.atan2(Math.sin(dl) * Math.cos(lat2), Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dl)) };
}

/** How far a point is along and to the right of the line from `a` toward `b` (m; radians in). */
function track(lat, lon, a, b) {
  const p = course(a[0], a[1], lat, lon), q = course(a[0], a[1], b[0], b[1]), d = p.distance / R, t = p.bearing - q.bearing;
  const right = Math.asin(Math.sin(d) * Math.sin(t)) * R;
  return { along: Math.atan2(Math.sin(d) * Math.cos(t), Math.cos(d)) * R, right, length: q.distance, back: course(b[0], b[1], a[0], a[1]).bearing };
}

/**
 * `leg` is one of route.json's; `every` ticks lie between decisions. Returns `fly(snapshot) => wire controls`, with
 * `phase`, `done` and `why` to read. `cruise` names the power: engine speed asked for, rpm.
 */
export function createPilot(core, leg, { every = 12, cruiseRpm = 2500 } = {}) {
  const s = core.schema, scale = s.control_scale, dt = every / s.tick_hz;
  const at = (list, name) => Math.max(0, s[list].indexOf(name)), both = at("magneto_positions", "both"), tanks = at("fuel_positions", "both");
  const point = ([lat, lon]) => [lat * D, lon * D], threshold = point([leg.arrival.lat, leg.arrival.lon]);
  // The way: the runway's own line, the route's turns, the fix five miles out, the threshold.
  const way = [point([leg.departure.lat, leg.departure.lon]), ...leg.via.map(point), threshold];
  const top = leg.cruise_ft * FT, field = leg.arrival.elevation_ft * FT, into = leg.arrival.heading * D, tan3 = Math.tan(3 * D);
  const beyond = [threshold[0] + Math.cos(into) * 2000 / R, threshold[1] + Math.sin(into) * 2000 / (R * Math.cos(threshold[0]))];
  const me = { phase: "roll", leg: 0, done: false, why: null, events: [] };
  let sit = 1.2, rollI = 0, trim = 0.05, rudder = 0, throttle = 0, mixture = 1, flaps = 0, level = 0, before = null, vs = 0, time = 0, leaned = null, still = 0, sinkI = 0;
  const say = (phase, x) => { me.phase = phase; me.events.push({ phase, time, lat: x.lat / D, lon: x.lon / D, altitude_ft: x.altitude_msl / FT, fuel_gal: x.fuel_total / 2.72155 }); };
  // Lean by the engine speed: a little less, and keep it if the engine runs no slower. Full rich below 3,000 ft at climb power.
  const lean = (x, target) => { mixture += clamp(target - mixture, -0.02 * dt * 10, 0.02 * dt * 10); };

  me.fly = (x) => {
    time += dt;
    const pitchRate = before ? (x.pitch - before.pitch) / dt : 0, rollRate = before ? (x.roll - before.roll) / dt : 0;
    vs += (x.vertical_speed - vs) * Math.min(1, dt / 0.8);
    const kias = x.indicated_airspeed / KT, high = x.altitude_msl, air = x.contacts === 0;
    const home = course(x.lat, x.lon, threshold[0], threshold[1]);
    // ---- Where to go: the present line, the next one a turn's lead before its end.
    const last = way.length - 2, line = track(x.lat, x.lon, way[me.leg], me.leg === last ? beyond : way[me.leg + 1]);
    if (me.leg < last && air) {
      const next = course(way[me.leg + 1][0], way[me.leg + 1][1], way[me.leg + 2][0], way[me.leg + 2][1]).bearing, turn = Math.abs(wrap(next - (line.back + Math.PI)));
      const radius = x.ground_speed ** 2 / (9.81 * Math.tan(20 * D));
      if (line.length - line.along < radius * Math.tan(Math.min(turn, 2.4) / 2) + 3 * x.ground_speed) { me.leg++; }
    }
    const final = me.leg === last, here = course(x.lat, x.lon, way[me.leg + 1][0], way[me.leg + 1][1]);
    const wanted = final ? into : line.length - line.along > 3000 ? here.bearing + clamp(-line.right / 1500, -0.6, 0.6) : line.back + Math.PI + clamp(-line.right / 1500, -0.6, 0.6);
    const onto = final ? into + clamp(-line.right / (home.distance > 2500 ? 600 : 220), -0.7, 0.7) : wanted;
    const ground = x.ground_speed > 15 ? x.ground_track : x.heading, off = wrap(onto - ground);
    let aim = null, bank = clamp(1.4 * off, -25 * D, 25 * D), pitch = 0, brake = 0, power = throttle, steer = null;
    const toGo = way.slice(me.leg + 1, -1).reduce((sum, p, i, a) => sum + (i ? course(a[i - 1][0], a[i - 1][1], p[0], p[1]).distance : here.distance), 0) + (final ? home.distance : course(way[last][0], way[last][1], threshold[0], threshold[1]).distance);
    const glide = field + 15 * FT * 3 + (final ? Math.max(0, home.distance) : toGo) * tan3;
    const density = x.density_altitude / FT;

    switch (me.phase) {
      case "roll": {
        if (time < 1) sit = x.agl; power = 1; mixture = density < 3000 ? 1 : clamp(1 - (density - 3000) * 0.00005, 0.5, 1); level = high;
        const t = track(x.lat, x.lon, way[0], [way[0][0] + Math.cos(leg.departure.heading * D) * 0.01, way[0][1] + Math.sin(leg.departure.heading * D) * 0.01 / Math.cos(way[0][0])]);
        steer = clamp(3 * wrap(leg.departure.heading * D - clamp(t.right / 60, -0.12, 0.12) - x.heading) - 1.2 * x.yaw_rate, -1, 1);
        bank = 0; pitch = kias > 54 ? 8 * D : 0;
        if (air && x.agl > 8) say("climb", x);
        break;
      }
      case "climb": {
        power = 1; flaps = 0;
        // Straight ahead to 500 ft over the runway, then on course.
        if (high < level + 500 * FT) bank = clamp(1.4 * wrap(leg.departure.heading * D - ground), -10 * D, 10 * D);
        pitch = clamp(8 * D + 0.6 * D * (kias - (76 - density * 0.0005)), 1 * D, 12 * D);
        lean(x, density < 3000 ? 1 : best(x));
        if (high > top - 40) { say("cruise", x); level = pitch; sinkI = 2.5 * D; }
        break;
      }
      case "cruise": {
        const want = clamp((top - high) * 0.06, -2, 2); sinkI = clamp(sinkI + 0.0035 * (want - vs) * dt, -4 * D, 10 * D);
        pitch = clamp(sinkI + 0.02 * (want - vs), -5 * D, 9 * D);
        power = clamp(throttle + (cruiseRpm - x.engine_rpm) * 0.00025 * dt * 10 / 10, 0.4, 1); lean(x, best(x));
        // Down in time to be on the three degree line eight miles out: 500 feet a minute until then.
        const bottom = field + 8 * NM * tan3, need = Math.max(0, high - bottom) / 2.54 * x.ground_speed + 8 * NM;
        if (toGo < need) say("descent", x);
        break;
      }
      case "descent": {
        const floor = Math.max(field + 1500 * FT, Math.min(high, glide)), want = high > floor + 30 ? -2.54 : clamp((floor - high) * 0.08, -2.5, 1); aim = want;
        sinkI = clamp(sinkI + 0.0035 * (want - vs) * dt, -6 * D, 10 * D); pitch = clamp(sinkI + 0.02 * (want - vs), -7 * D, 9 * D);
        const speed = toGo < 7 * NM ? 85 : 115;
        power = clamp(throttle + clamp((speed - kias) * 0.004, -0.02, 0.02) * dt, toGo < 7 * NM ? 0.2 : 0.45, 0.85); lean(x, density < 3000 ? 1 : best(x));
        if (final && home.distance < 5.2 * NM && Math.abs(line.right) < 600) { say("final", x); }
        break;
      }
      case "final": {
        const over = high - (field + 50 * FT + Math.max(0, home.distance - 0) * tan3) , fast = home.distance > 2.5 * NM ? 75 : 65;
        flaps = kias < 85 ? home.distance > 3 * NM ? 1 : 2 : flaps; mixture = clamp(density < 3000 ? 1 : best(x), 0, 1);
        const want = clamp(-x.ground_speed * tan3 - over * 0.08, -5, 0.5);
        sinkI = clamp(sinkI + 0.005 * (want - vs) * dt, -8 * D, 10 * D); pitch = clamp(sinkI + 0.025 * (want - vs), -9 * D, 9 * D);
        power = clamp(throttle + (clamp((fast - kias) * 0.012, -0.08, 0.08) - (kias - before.indicated_airspeed / KT) / dt * 0.02) * dt * 2, 0.05, 1);
        const past = track(x.lat, x.lon, threshold, beyond).along;
        if (past > -80 && x.agl < 40 * FT || x.agl < 25 * FT && home.distance < 1500) { say("flare", x); level = x.pitch; }
        break;
      }
      case "flare": {
        power = 0; // The sink asked for shrinks with the height left: round out from seven metres, then hold it off.
        const h = Math.max(0, x.agl - sit), want = -Math.min(1.9, 0.3 + 0.28 * h);
        level = clamp(level + 0.11 * (want - x.vertical_speed) * dt, -2 * D, 10 * D); pitch = level; bank = clamp(bank, -6 * D, 6 * D);
        if (!air) { say("rollout", x); me.touch = { along: track(x.lat, x.lon, threshold, beyond).along, right: line.right, sink: before.vertical_speed, kias, pitch: x.pitch / D }; }
        break;
      }
      case "rollout": {
        power = 0; flaps = 0; bank = 0; pitch = Math.max(0, x.pitch - 0.01);
        const t = track(x.lat, x.lon, threshold, beyond);
        steer = clamp(3 * wrap(into - clamp(t.right / 60, -0.12, 0.12) - x.heading) - 1.2 * x.yaw_rate, -1, 1);
        brake = x.contacts >= 3 && x.ground_speed < 28 ? 0.35 : 0;
        if (x.ground_speed < 0.2) { still += dt; if (still > 1) { say("stopped", x); me.done = true; me.stopped = t; } }
        break;
      }
    }
    me.want = { pitch, bank, sink: aim };      // for a hand that is not a yoke's (touch.mjs)
    // ---- The hand on the yoke.
    throttle += clamp(power - throttle, -0.25 * dt, 0.35 * dt);
    const soft = clamp((70 / Math.max(40, kias)) ** 2, 0.35, 1.5);
    const elevator = clamp(soft * (4 * (pitch - x.pitch) - 1.5 * pitchRate), -1, 1), aileron = clamp(soft * (2 * (bank - x.roll) - 0.6 * rollRate) + (rollI = air ? clamp(rollI + 0.25 * clamp(bank - x.roll, -0.1, 0.1) * dt, -0.15, 0.15) : 0), -1, 1);
    if (air) { trim = clamp(trim + (me.phase === "flare" ? 0 : 1.2) * elevator * dt, -1, 1); rudder = clamp(rudder + 0.3 * x.beta * dt, -1, 1); }
    else rudder = steer ?? 0;
    before = x;
    return [Math.round(elevator * scale), Math.round(aileron * scale), Math.round(rudder * scale), Math.round(trim * scale), Math.round(throttle * scale),
      Math.round(brake * scale), Math.round(brake * scale), flaps, Math.round(mixture * scale), 0, both, tanks, 2992];
  };
  /** In the air already, from another's hands (an autopilot's): `as` the phase to go on in, with the airplane's own trim and lever. */
  me.take = (x, as, { trim: t, throttle: lever }) => {
    trim = t; throttle = lever; sinkI = x.pitch; rollI = 0; rudder = 0; before = null; vs = x.vertical_speed; me.leg = way.length - 3; say(as, x);
  };
  // The lever for best power: the core's mixture thickens as the air thins (phi = full rich x lever x sqrt(rho0/rho)); a pilot
  // finds the same lever by leaning to the peak engine speed. `charge_phi` stands in for the ear.
  const best = (x) => clamp(mixture * 1.12 / Math.max(0.5, x.charge_phi), 0.3, 1);
  return me;
}
