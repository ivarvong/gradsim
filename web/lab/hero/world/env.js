// The scenario the world surface reacts to: wind, wetness, the hour and the season. One object, read by every part of
// world/ each frame, so that water, flags, the windsock, wet pavement, lit windows and traffic agree with each other.
// Values come from the URL on the lab page (?wind=dir,speed[,gust] degrees true FROM and m/s; ?wet=0..1; ?puddles=0..1;
// ?date=ISO; ?late=0..1 overrides the hour's lateness) and may be overwritten by the page through `set` (the flight page's weather will call it).
const RAD = Math.PI / 180;

export function createEnv(ctx) {
  const Q = ctx.Q, num = (k, d) => (Q.has(k) && Q.get(k) !== "" ? Number(Q.get(k)) : d);
  const w = (Q.get("wind") ?? "").split(",").map(Number);
  const lon0 = ctx.frame?.lon0 ?? -73.7;
  const blows = ctx.wind ?? { dir: 250, speed: ctx.world?.city ? 6.5 : 4, gust: 0.35 };   // the flight's own from the start, where there is one
  const env = {
    wind: { dir: Number.isFinite(w[0]) && Q.has("wind") ? w[0] : blows.dir, speed: Number.isFinite(w[1]) ? w[1] : blows.speed, gust: Number.isFinite(w[2]) ? w[2] : blows.gust },
    /** Unit vector the wind blows TOWARD, in W (x east, z south), and the speed at 10 m. */
    windTo: [0, 0], wet: num("wet", 0), puddles: num("puddles", num("wet", 0)),
    date: Q.has("date") ? new Date(Q.get("date")) : null,
    night: 0, late: 0, season: 0.8, time: 0, sunEl: 10, source: "sun",
    set(o) { for (const [k, v] of Object.entries(o)) { if (k === "wind") Object.assign(env.wind, v); else env[k] = v; } },
    update(st) {
      const S = st.S ?? {};
      env.time = S.time ?? 0; env.sunEl = S.sunEl ?? 10; env.source = st.light?.source ?? "sun";
      // Night as lamps see it: photocells switch through civil twilight (sun between +1 and -5 degrees).
      env.night = Math.min(1, Math.max(0, (1 - env.sunEl) / 6));
      const d = S.sunTime ? new Date(S.sunTime) : env.date;
      if (d && !Number.isNaN(+d)) { env.date = d; env.season = ((d.getUTCMonth() + d.getUTCDate() / 31) / 12) % 1; }
      // How late in the night it is, 0 (evening) .. 1 (after 01:00 local): from the clock when the scenario has a date,
      // else from how far down the sun is. Lit windows and porch lights follow it (buildings.js, lamps.js).
      env.late = Math.min(1, Math.max(0, (-20 - env.sunEl) / 20));
      if (env.date && S.sunTime) { let h = (env.date.getUTCHours() + env.date.getUTCMinutes() / 60 + lon0 / 15 + 24) % 24; if (h < 12) h += 24; env.late = Math.min(1, Math.max(0, (h - 22.5) / 2.5)); }
      if (Q.has("late")) env.late = num("late", 0);
      const a = env.wind.dir * RAD;
      env.windTo = [-Math.sin(a), Math.cos(a)];   // FROM north (0) blows toward the south: +z
    },
  };
  return env;
}
