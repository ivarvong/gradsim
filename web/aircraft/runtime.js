// Adapters for the current positional physics ABI. Reject drift before a
// throttle command can land on another channel. Old C172 recordings have
// their own explicitly supported six-channel format.
import { pilotBindings } from "../flight-deck.js";
import { aircraftFor } from "./fleet.js";
import { indicationsFor } from "./avionics.js";

const adapters = new Map([
  ["c172", {
    axes: { "brakes.left": "Comma", "brakes.right": "Period", "mixture.richer": "KeyZ", "mixture.leaner": "KeyX", "starter.engage": "KeyE" },
    switches: {
      "look.panel": "F2", "look.power": "F3", "look.radios": "F4",
      "look.left": "Numpad4", "look.right": "Numpad6", "autopilot.toggle": "KeyQ",
      "nav.mode": "KeyV", "nav.next": "Backquote", "obs.decrease": "Semicolon", "obs.increase": "Quote",
      "flaps.extend": "KeyG", "flaps.retract": "KeyY", "carbHeat.toggle": "KeyH", "magnetos.next": "KeyN",
      "fuelSelector.next": "KeyU", "heading.sync": "KeyK", "altimeter.down": "Minus", "altimeter.up": "Equal",
    },
    channels: "pitch roll yaw trim throttle brake_left brake_right flaps mixture carb_heat magnetos fuel_selector altimeter",
    legacy: "pitch roll yaw trim throttle brake",
    analog({ input, rudder, cab, held, dt, schema, setting }) {
      if (held.mixture) cab.mixture = Math.min(1, Math.max(0, cab.mixture + dt * 0.25 * held.mixture));
      const starting = held.starter > 0 || cab.startUntil > performance.now();
      const pos = (list, name) => Math.max(0, (schema[list] ?? []).indexOf(name));
      return [input.pitch, input.roll, rudder, input.trim, input.throttle, input.brakeLeft, input.brakeRight, cab.flaps, cab.mixture, cab.heat,
        pos("magneto_positions", starting ? "start" : cab.mags), pos("fuel_positions", cab.fuel), setting];
    },
  }],
  ["sr71", {
    switches: { "gear.toggle": "KeyG", "chute.advance": "KeyK", "sas.toggle": "KeyH", "inlet.test": "KeyU", "inlet.restart": "KeyN" },
    channels: "pitch roll yaw trim power_left power_right brake gear chute unstart_test restart sas",
    // The SR-71 law expands the paired throttle and adds switches after SAS.
    analog({ input, rudder }) {
      return [input.pitch, input.roll, rudder, input.trim, input.throttle, Math.min(input.brakeLeft, input.brakeRight)];
    },
  }],
]);

export function flightRuntime(vehicle, installation) {
  const { aircraft, cockpit } = aircraftFor(vehicle, installation);
  const adapter = adapters.get(vehicle);
  if (!adapter) throw new Error("Missing controls for " + vehicle);
  return {
    vehicle, aircraft, cockpit, observe: indicationsFor(cockpit.avionics),
    bindings: pilotBindings(vehicle, adapter), analog: adapter.analog,
    validate(schema) {
      const channels = schema.vehicle_controls?.[vehicle] ?? (adapter.legacy && !schema.vehicle_controls ? schema.controls : null);
      if (!channels || !(channels.join(" ") === adapter.channels || (adapter.legacy && channels.join(" ") === adapter.legacy))) {
        throw new Error("Incompatible control layout for " + vehicle);
      }
    },
  };
}
