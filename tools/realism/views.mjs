// The views the realism checks look from (docs/realism.md). `seat` is the view of the owner's screenshot of 30 December 2026.
const KT = 1852 / 3600, FT = 0.3048;
export const TIMES = { winter: "2026-12-30T19:58:19Z", summer: "2026-06-15T14:30:00Z" };
export const VIEWS = {
  seat: { t: "winter", start: "runway", yaw: 0, pitch: 0 },
  post: { t: "winter", start: "runway", yaw: -52, pitch: -8 },          // the door, its post, the window's edge
  right: { t: "winter", start: "runway", yaw: 38, pitch: -4 },          // toward the sun: glare, the right seat's side
  climb: { t: "winter", view: { lat: 41.0745, lon: -73.7075, heading: 258, agl: 1100 * FT, speed: 84 * KT }, yaw: 0, pitch: 0 },
  noon: { t: "summer", start: "runway", yaw: 0, pitch: 0 },
  cruise: { t: "summer", view: { lat: 41.10, lon: -73.80, heading: 40, agl: 2600 * FT, speed: 105 * KT }, yaw: 0, pitch: 0 },
};
