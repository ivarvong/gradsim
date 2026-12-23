// Both renderers drive the C172 from the same tick. The lever follows
// the commanded notch while the pointer follows the two actual flaps.
export function c172State(vehicle, landing, date = null) {
  const s = vehicle.snapshot ?? {}, c = vehicle.controls ?? {};
  const flapL = (s.flap_left ?? 0) * Math.PI / 180, flapR = (s.flap_right ?? 0) * Math.PI / 180;
  return {
    flapL, flapR, flaps: (flapL + flapR) / 2, flapNotch: Math.round((c.flaps ?? 0) * 3),
    controls: {
      pitch: vehicle.pitch ?? c.pitch ?? 0, roll: vehicle.roll ?? c.roll ?? 0, yaw: vehicle.yaw ?? c.yaw ?? 0,
      trim: c.trim ?? 0, throttle: c.throttle ?? 0, flaps: c.flaps ?? 0, mixture: c.mixture ?? 1,
      carbHeat: c.carbHeat ?? 0, fuel: c.fuel ?? 2, seat: c.seat ?? 0, magnetos: c.magnetos, parkBrake: c.parkBrake ?? 0,
    },
    switches: { landing: Number(landing) },
    instruments: vehicle.readings ?? null, systems: vehicle.systems ?? null, date: vehicle.date ?? date, snapshot: s,
  };
}
