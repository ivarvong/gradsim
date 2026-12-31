# The Cessna's systems: the state a host can read and set

This is the published interface between the physics core's aircraft systems and anything that draws or drives them:
the cockpit renderer (lookdev-aircraft), the page's instruments, sound, and tools. It is written early, and items are
added at the end of each list as systems arrive. The authoritative lists are always the ones the core exports in its
schema (`sim_schema_ptr`): `fields`, `panel`, `settable`. This page explains them.

Snapshot schema **9**. Saved-state format **5**. Log format **5**.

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
| Autopilot | `heading_bug` (degrees on the heading indicator's card), `autopilot` (switch: engage), `ap_lateral` (0 ROL, 1 HDG, 2 NAV, 3 APR), `ap_vertical` (0 VS, 1 ALT: holds the altitude it had when selected), `ap_vs` (ft/min, -1500..1500), `cb_autopilot` 5 |
| DME (schema 9) | `dme_source` (0 NAV 1, 1 HOLD: keeps the channel it had, 2 NAV 2), `cb_dme` 3 |

The breaker amperages and the loads behind them are estimates for the 172P (README, "Systems"), not the type
certificate's wiring diagram.

## Fuel from a truck (schema `settable`, `fuel.left` and `fuel.right`)

Set one to what the tank holds afterwards, in tenths of a US gallon (215 is full). Only standing on the wheels, whole, with
the propeller stopped, and only upwards. The flight's clock and log go on: a replay fills the same tank at the same tick.

## Failures (schema `settable`, `fail.<name>`)

`settable` lists every panel item, then every failure as `fail.<name>`: set 1 to fail it, 0 to repair it (an
instructor's action, logged like any set). The same names are used by the scenario's `fail <name> [at <s> | above
<ft>]`, and the snapshot's `failed_systems` bitmask has bit *i* for the *i*-th name in the schema's `c172_systems`.

`engine`, `flap_left`, `flap_right`, `pitot`, `pitot_and_drain`, `static`, `alternator`, `vacuum`, `magneto_left`,
`magneto_right`, `oil_leak`, `stuck_valve`, `induction`, `regulator`, `battery`, `vent_left`, `vent_right`,
`short_landing_light`, `short_pitot_heat`, `flap_motor`, `attitude_indicator`, `heading_indicator`,
`turn_coordinator` (its motor: the rotor runs down, the flag shows, the autopilot disconnects), `nav1`, `nav2`,
`trim_runaway` (the electric trim drives nose down while `cb_autopilot` is in), `brake_left`, `brake_right` (no fluid),
`dme` (blank), `transponder` (no replies), `encoder` (replies without mode C altitude), `adf` (the needle stops).

A failure set by an instructor traps the static or pitot pressure on its first tick, as a scheduled one does.

`random_failures <count> within <minutes> seed <n> [from <name> ...]` (scenario) draws `count` distinct failures at
times uniform between one minute and `minutes`, from a splitmix64 stream on the seed: the draw is a function of the
scenario's text, so a flight with random failures replays. The default pool is the in-flight failures a pilot is
trained for (`c172::scenario::RANDOM_POOL`).

Checklists (`core/src/c172/checklist.rs`): `over_voltage`, `alternator_failure`, `pitot_icing`, `static_blocked`,
`vacuum_failure`, `trim_runaway`, `electrical_fire`, `carburettor_ice`; each step an action and, where it is one, the
panel item and value, so a host can tick the steps the panel shows (`checklist::done`).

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
| `nav1_needle`, `nav2_needle` | -1..1 | the CDI, positive: fly right (0 when flagged) |
| `nav1_flag`, `nav2_flag` | code | 0 TO, 1 FROM (or a localizer received), 2 OFF: no power, not tuned, or outside the service volume |
| `nav1_glideslope`, `nav2_glideslope` | -1..1 | positive: above the path |
| `nav1_glideslope_valid`, `nav2_glideslope_valid` | bool | |
| `autopilot_engaged` | bool | |
| `autopilot_trim` | fraction | the trim the autopilot's auto-trim has run in, added to the pilot's (it stays after a disconnect) |
| `autopilot_glideslope` | bool | APR has captured the glideslope |
| `autopilot_roll_servo`, `autopilot_pitch_servo` | fraction | the servos' travel added to the pilot's roll and pitch |
| `dme_valid` | bool | schema 9: the DME is locked on a station, or holding a lost one (13 s memory); false: dashes (searching, unusable sector, out of range) |
| `dme_range` | nm | slant range to the DME's antenna |
| `dme_ground_speed` | kt | the slant range's closure rate, smoothed (the ground speed only flying straight at the station) |
| `dme_minutes` | min | time to the station at that speed (0 when not closing) |
| `adf_needle` | deg | the ADF needle, relative to the nose, clockwise, with its errors (quadrantal; night effect when the weather record has a `wx time`) |
| `adf_bearing` | deg | the bearing read on the `adf_card` under the needle |
| `adf_signal` | bool | a beacon received (the needle is live) |
| `marker_outer`, `marker_middle`, `marker_inner` | bool | the marker lamps (blue, amber, white) |
| `transponder_replying` | bool | ON or ALT, powered and working |
| `transponder_reply_code` | code | the code it sends |
| `transponder_ident_active` | bool | IDENT's special position pulse (18 s) |
| `transponder_lamp` | bool | the reply lamp (IDENT or TST; there is no radar to interrogate it) |
| `transponder_altitude`, `transponder_altitude_valid` | ft, bool | mode C: the pressure altitude (29.92 datum) to the nearest 100 ft |
| `audio_nav1`, `audio_nav2`, `audio_adf`, `audio_dme` | code | the station each headset source hears: its number in the schema's `stations` plus one (0 silent: deselected on `audio`, no audio power, flagged, out of range or not locked) |
| `audio_marker` | code | the marker receiver in the headset: 0 silent, 1 outer, 2 middle, 3 inner, 4 TEST |

The schema's `stations` lists every station that identifies itself, `{ ident, kind }` with kind `vor`, `ils` or
`ndb`, in a fixed order (appended only). web/sound.js keys each one's Morse ident from these fields; the keying is
the host's, not the core's, so the sound never touches the flight.

The attitude and heading indicators (`attitude_pitch`, `attitude_roll`, `heading_indicator`, schema 7) are now free
gyros (`core/src/c172/instruments.rs`): the attitude gyro erects toward the apparent vertical at 8 deg/min, so it
shows the acceleration and turn errors and takes minutes to erect after a start; the heading indicator drifts with
the Earth's rate (about 10 deg/h at 41 N) and its own precession, until the `heading_knob` resets it. Both tumble
past their gimbal stops and wander after the vacuum fails. `alternate_static` (panel) now feeds the cabin's pressure,
a little below the outside static, to the altimeter, airspeed and VSI.

The heading indicator starts set to the magnetic heading (WMM2025 variation), as a pilot sets it to the compass.

The nav receivers (`core/src/c172/avionics.rs`) are powered from the avionics bus through `cb_nav_com_1` and
`cb_nav_com_2`; a VOR is received within radio line of sight, a localizer and glideslope within their AIM 1-1-9
service volumes. The autopilot is rate-based: it reads the turn coordinator (it disconnects when that flags), the
heading indicator for HDG, NAV 1 for NAV and APR, and the static pressure for VS and ALT. Its servos add to the
pilot's stick, so a host that shows the yoke should show stick plus servo.

The radios (`core/src/c172/radios.rs`, schema 9) use FAA NASR's stations (`core/src/nav.rs`, cycle of 26 November
2026): the DME ranges on the DME paired with the NAV frequency (the three VOR/DMEs, and Westchester's ILS/DME on
109.70, channel 34X; Beale's localizers have none), the ADF on the four NDBs near Westchester (FR 407, IS 366, SKU 261,
SW 335 kHz; none near Beale), and the marker lamps light only on TEST (NASR lists no marker beacons at either field).
The transponder's mode C reports the static source's pressure altitude whatever the altimeter is set to, so a blocked
static port freezes it.

The brakes heat as they stop the aircraft and fade above about 250 K over the air (state words `brakes`, zero when
cold): three hard stops back to back from 55 KIAS take 159, 237 and 278 m.

Already present before schema 8 and now driven by the new systems: `bus_voltage` (main bus), `ammeter` (battery
current, charging positive), `low_voltage` (the light: bus under 24.5 V, with power to light it), `fuel_gauge_left`
and `fuel_gauge_right` (the gauges' readings, which lag and fall to zero without power), `oil_pressure`,
`oil_temperature`, `egt`, `carb_ice`, `engine_running`, `engine_rpm`, `fuel_flow`, `manifold_pressure`.

## Scenario directives the systems add

`engine running | stopped | cold | hot`, `cold_and_dark` (every switch at its `cold` position), `dewpoint <C>` or
`humidity <percent>` (the air's moisture; `carb_icing` alone means saturated air), `water <left kg> <right kg>` (in
the tank sumps), `battery <percent>`, `oil <quarts>`.

The moisture is a mixing ratio (`Powerplant::moisture`, part of the engine's saved state). In a world with weather
(`wx` lines) the intake breathes the column's water at the aircraft's height every tick (`Env::moisture`,
`c172::breathing`), and a `dewpoint` or `humidity` line is overridden by it; `carb_icing` keeps its saturated air
everywhere. Without weather the scenario's value is fixed at spawn.

## Compatibility

A saved state of format 3 or 4 opens on the core build that saved it (format 4 is core 7c717502, Ship 15) (`web/core-archive.js`), or on this one from its
motion alone. Logs of formats 2-4 replay as before; a page writes format 4 when a flight has no `set`, so older
hosts still read it. Archived cores lack `sim_set` and `sim_panel_ptr`: `core.set` throws and `core.panel()` is
empty on them. A log's `set` names panel items and failures by name, so a format 5 log written before schema 9
replays on this core: the items and failures it adds come after the old ones.
