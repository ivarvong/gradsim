# The Cessna's systems: the state a host can read and set

This is the published interface between the physics core's aircraft systems and anything that draws or drives them:
the cockpit renderer (lookdev-aircraft), the page's instruments, sound, and tools. It is written early, and items are
added at the end of each list as systems arrive. The authoritative lists are always the ones the core exports in its
schema (`sim_schema_ptr`): `fields`, `panel`, `settable`. This page explains them.

Snapshot schema **8**. Saved-state format **4**. Log format **5**.

## Two directions

* **Read**: every tick the core publishes a snapshot (`sim_snapshot_ptr`, f64 each, in the schema's `fields` order)
  and the panel's positions (`sim_panel_ptr`, i32 each, in the schema's `panel` order). `web/sim-host.js` gives
  `core.snapshot()`, `core.get(name)` and `core.panel()` (an object by item name).
* **Write**: the pilot's continuous controls (stick, pedals, throttle, mixture, carb heat, flaps lever, magnetos and
  key, fuel selector, altimeter knob, brakes) are the 13 wire controls held over each step, as before. Everything
  else in the cockpit is a **panel item**, set between ticks with `core.set(name, value)` (`sim_set(index, value)`).
  A set is part of the flight: a host records it (`Recorder.noteSet(tick, name, value)`), and the log carries it as
  `set <tick> <name> <value>`, applied before that tick's step on replay. A refused set (unknown name, value out of
  range or off the channel spacing) changes nothing and returns an error.

## Panel items (schema `panel`)

Each item has `name`, `kind`, `min`, `max`, `running` (its position in a running aircraft), `cold` (cold and dark),
`tip` (tooltip text), and `amps` (breakers) or `step` (frequencies, kHz). Kinds:

| Kind | Values | Behaviour of `set` |
|---|---|---|
| switch | 0 off, 1 on | holds |
| knob | 0 in, 1 out | holds; the primer acts on the change (below) |
| breaker | 1 in, 0 out | holds; the core pulls it (sets 0) when it trips on its heat; pushing it in while still hot does nothing |
| button | 1 to press | acts once and reads 0 again |
| dial | `min`..`max` integers | holds |
| frequency | kHz, a multiple of `step` | holds (COM 25 kHz spacing 118.000-136.975; NAV 50 kHz 108.00-117.95; ADF 1 kHz 190-1799) |
| code | four octal digits | holds (transponder) |

The items, in index order (new items are appended, never reordered):

| Group | Items |
|---|---|
| Electrical switches | `master_battery`, `master_alternator`, `avionics_master`, `beacon`, `landing_light`, `taxi_light`, `nav_lights`, `strobe`, `pitot_heat` |
| Engine and instruments | `primer` (pull 1 to fill with fuel from the selector, push 0 to spray it into the intake), `alternate_static`, `panel_lights` (dimmer 0-10), `dome_light`, `heading_knob` (cumulative degrees turned; the heading indicator's card turns by the change), `attitude_knob` (-10..10) |
| Breakers (amps) | `cb_alternator` 60, `cb_alternator_field` 5, `cb_flap` 15, `cb_instruments` 5, `cb_turn_coordinator` 5, `cb_beacon` 5, `cb_landing_light` 15, `cb_taxi_light` 10, `cb_nav_lights` 5, `cb_strobe` 5, `cb_pitot_heat` 10, `cb_panel_lights` 5, `cb_avionics` 30, `cb_nav_com_1` 5, `cb_nav_com_2` 5, `cb_adf` 3, `cb_transponder` 3, `cb_audio` 3 |
| Radios | `com1_active`, `com1_standby`, `com1_transfer` (button), `nav1_active`, `nav1_standby`, `nav1_transfer`, `com2_*`, `nav2_*` likewise, `obs1`, `obs2` (degrees), `adf_frequency`, `adf_mode` (0 off, 1 ADF, 2 ANT, 3 BFO), `adf_card` (degrees), `transponder_code`, `transponder_mode` (0 OFF, 1 SBY, 2 ON, 3 ALT, 4 TST), `transponder_ident` (button), `audio` (bits: 1 COM1, 2 COM2, 4 NAV1, 8 NAV2, 16 ADF, 32 DME, 64 MKR, 128 speaker), `mic` (1, 2), `marker` (0 LO, 1 HI, 2 TEST) |
| Preflight | `sump_left`, `sump_right`, `sump_strainer` (buttons: each press drains a sample cup of 0.06 kg from that point, water first) |

The breaker amperages and the loads behind them are estimates for the 172P (README, "Systems"), not the type
certificate's wiring diagram.

## Failures (schema `settable`, `fail.<name>`)

`settable` lists every panel item, then every failure as `fail.<name>`: set 1 to fail it, 0 to repair it (an
instructor's action, logged like any set). The same names are used by the scenario's `fail <name> [at <s> | above
<ft>]`, and the snapshot's `failed_systems` bitmask has bit *i* for the *i*-th name in the schema's `c172_systems`.

`engine`, `flap_left`, `flap_right`, `pitot`, `pitot_and_drain`, `static`, `alternator`, `vacuum`, `magneto_left`,
`magneto_right`, `oil_leak`, `stuck_valve`, `induction`, `regulator`, `battery`, `vent_left`, `vent_right`,
`short_landing_light`, `short_pitot_heat`, `flap_motor`.

## Snapshot fields the systems add (schema 8)

Units are SI unless given; `describe()` in `core/src/trajectory.rs` holds each field's unit.

| Field | Unit | Meaning |
|---|---|---|
| `cht` | K | cylinder-head temperature (the four heads lumped as one) |
| `oil_quantity` | US qt | oil in the sump (7 full, 2 the pump's pickup uncovers) |
| `intake_fuel` | kg | liquid fuel wetting the intake's walls (primed, or a cold engine's unvaporised fuel); a flooded engine has much |
| `primer_fuel` | kg | fuel in the primer's plunger (pulled out, not yet pushed) |
| `engine_roughness` | fraction | how unevenly the cylinders fire (0 smooth): for the sound's and the airframe's shake |
| `detonation` | fraction | knock intensity (0 none) |
| `engine_damage` | fraction | accumulated damage from detonation and oil starvation; 1 seizes |
| `charge_phi` | 1 | the charge's equivalence ratio (1 stoichiometric; above 1 rich) |
| `carburettor_temperature` | K | the carburettor's coldest surface (the throttle plate): ice forms below freezing in moist air |
| `air_moisture` | kg/kg | the air's water mixing ratio |
| `strainer_water` | kg | water in the strainer's bowl |
| `water_slug` | kg | water past the strainer on its way to the carburettor (the engine stops while it passes) |
| `tank_left_feeds`, `tank_right_feeds` | bool | whether each tank's outlet is covered and vented |
| `avionics_bus` | V | avionics bus voltage (0 with the avionics master off) |
| `alternator_current`, `starter_current` | A | |
| `battery_charge` | fraction | battery state of charge |
| `over_voltage` | bool | the over-voltage relay has opened (reset by cycling `master_alternator`) |
| `suction` | in. Hg | the vacuum gauge (4.5 to 5.5 in the green; 0 with the pump failed) |
| `turn_needle` | standard rates | the turn coordinator's miniature aeroplane: 1 on the standard-rate mark, right positive |
| `turn_flag` | bool | the turn coordinator's OFF flag (its rotor below half speed) |
| `ball` | rad | the inclinometer ball, right positive |
| `compass` | rad | the magnetic compass card, 0..2 pi (with its turning and acceleration errors, swing and deviation) |
| `magnetic_variation`, `magnetic_dip` | rad | the field here from WMM2025 (east and down positive) |
| `pitot_ice` | fraction | the pitot's opening iced over (1 blocks it: the airspeed falls to zero) |

The attitude and heading indicators (`attitude_pitch`, `attitude_roll`, `heading_indicator`, schema 7) are now free
gyros (`core/src/c172/instruments.rs`): the attitude gyro erects toward the apparent vertical at 8 deg/min, so it
shows the acceleration and turn errors and takes minutes to erect after a start; the heading indicator drifts with
the Earth's rate (about 10 deg/h at 41 N) and its own precession, until the `heading_knob` resets it. Both tumble
past their gimbal stops and wander after the vacuum fails. `alternate_static` (panel) now feeds the cabin's pressure,
a little below the outside static, to the altimeter, airspeed and VSI.

Already present before schema 8 and now driven by the new systems: `bus_voltage` (main bus), `ammeter` (battery
current, charging positive), `low_voltage` (the light: bus under 24.5 V, with power to light it), `fuel_gauge_left`
and `fuel_gauge_right` (the gauges' readings, which lag and fall to zero without power), `oil_pressure`,
`oil_temperature`, `egt`, `carb_ice`, `engine_running`, `engine_rpm`, `fuel_flow`, `manifold_pressure`.

## Scenario directives the systems add

`engine running | stopped | cold | hot`, `cold_and_dark` (every switch at its `cold` position), `dewpoint <C>` or
`humidity <percent>` (the air's moisture; `carb_icing` alone means saturated air), `water <left kg> <right kg>` (in
the tank sumps), `battery <percent>`, `oil <quarts>`.

The moisture is held as a mixing ratio through the flight. When the atmosphere model carries humidity it should be
read from there instead (`c172::powerplant`, `Powerplant::moisture`).

## Compatibility

A saved state of format 3 opens on the core build that saved it (`web/core-archive.js`), or on this one from its
motion alone. Logs of formats 2-4 replay as before; a page writes format 4 when a flight has no `set`, so older
hosts still read it. Archived cores lack `sim_set` and `sim_panel_ptr`: `core.set` throws and `core.panel()` is
empty on them.
