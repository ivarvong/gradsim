// What a program can read, move, look up and draw, by name: the whole of the interface (docs/programs.md). The names
// `read` serves are the core's own snapshot fields (core/src/snapshot.rs WIRE) plus WORLD below, so this file only says
// what each one is. test/programs.test.mjs fails when the core has a field this table does not describe.
// Angles are radians and everything else is SI unless the unit says otherwise.

/** The core's fields: name -> [unit, what it is]. A field for the other aircraft reads zero. */
export const FIELDS = {
  tick: ["ticks", "ticks flown since the flight began, 120 a second"],
  provenance: ["code", "0 flown live, 1 replayed"],
  status: ["code", "0 flying; anything else: the flight has ended in a crash"],
  contacts: ["count", "wheels (and anything else) touching the ground; 0 is airborne"],
  lat: ["rad", "latitude"], lon: ["rad", "longitude"],
  altitude: ["m", "height above the WGS-84 ellipsoid"],
  altitude_msl: ["m", "height above mean sea level"],
  agl: ["m", "height of the centre of mass above the ground below; about 1.2 on the wheels"],
  north: ["m", "position north of where the flight began"], east: ["m", "position east of where the flight began"],
  roll: ["rad", "bank, right wing down positive"], pitch: ["rad", "nose up positive"], heading: ["rad", "true heading, 0 to 2 pi"],
  indicated_airspeed: ["m/s", "indicated airspeed (1 kt = 0.514444 m/s)"], true_airspeed: ["m/s", "true airspeed"],
  ground_speed: ["m/s", "speed over the ground"], vertical_speed: ["m/s", "climb positive"],
  alpha: ["rad", "angle of attack"], beta: ["rad", "sideslip, wind from the right positive"],
  static_pressure: ["Pa", "static pressure"], impact_pressure: ["Pa", "pitot minus static pressure"],
  roll_rate: ["rad/s", "body roll rate, right wing going down positive"], pitch_rate: ["rad/s", "body pitch rate, nose going up positive"], yaw_rate: ["rad/s", "body yaw rate, nose going right positive"],
  specific_force_x: ["m/s2", "accelerometer, forward"], specific_force_y: ["m/s2", "accelerometer, right"], specific_force_z: ["m/s2", "accelerometer, down (about -9.8 in level flight)"],
  trim: ["-1..1", "the trim held, nose up positive"], throttle: ["0..1", "the throttle held"],
  eye_north: ["m", "the pilot's eye"], eye_east: ["m", "the pilot's eye"], eye_down: ["m", "the pilot's eye"],
  view_w: ["quaternion", "body axes in the start's north-east-down frame"], view_x: ["quaternion", "as view_w"], view_y: ["quaternion", "as view_w"], view_z: ["quaternion", "as view_w"],
  fingerprint_hi: ["bits", "the state's fingerprint, high half"], fingerprint_lo: ["bits", "the state's fingerprint, low half"],
  vehicle: ["code", "0 Cessna 172, 1 SR-71"], mach: ["ratio", "Mach number"], total_temperature: ["K", "stagnation temperature"],
  equivalent_airspeed: ["m/s", "equivalent airspeed"], calibrated_airspeed: ["m/s", "calibrated airspeed"], load_factor: ["g", "1 in level flight"],
  cit_left: ["K", "SR-71 compressor inlet temperature"], cit_right: ["K", "as cit_left"], cip_left: ["Pa", "SR-71 compressor inlet pressure"], cip_right: ["Pa", "as cip_left"],
  fuel_total: ["kg", "fuel aboard"], fuel_flow: ["kg/s", "fuel burnt"],
  fuel_1a: ["kg", "SR-71 tank 1A"], fuel_1: ["kg", "SR-71 tank 1"], fuel_2: ["kg", "SR-71 tank 2"], fuel_3: ["kg", "SR-71 tank 3"], fuel_4: ["kg", "SR-71 tank 4"], fuel_5: ["kg", "SR-71 tank 5"], fuel_6a: ["kg", "SR-71 tank 6A"], fuel_6b: ["kg", "SR-71 tank 6B"],
  cg_mac: ["0..1", "SR-71 centre of mass, share of the mean chord"], mass: ["kg", "all-up mass"],
  power_left: ["0..1", "SR-71 power, left"], power_right: ["0..1", "SR-71 power, right"], afterburner_left: ["0 or 1", "SR-71 afterburner lit"], afterburner_right: ["0 or 1", "SR-71 afterburner lit"],
  thrust_left: ["N", "SR-71 thrust"], thrust_right: ["N", "SR-71 thrust"], inlet_left: ["code", "SR-71 inlet, 0 started"], inlet_right: ["code", "SR-71 inlet, 0 started"],
  spike_left: ["m", "SR-71 spike, aft of forward"], spike_right: ["m", "SR-71 spike, aft of forward"], bypass_left: ["0..1", "SR-71 forward bypass doors"], bypass_right: ["0..1", "SR-71 forward bypass doors"],
  share_inlet: ["0..1", "SR-71 share of thrust from the inlets"], share_engine: ["0..1", "from the engines"], share_nozzle: ["0..1", "from the nozzles"],
  gear: ["code", "SR-71 landing gear: 0 down, 1 up, 2 moving up, 3 moving down"], chute: ["code", "SR-71 drag chute: 0 stowed, 1 deployed, 2 jettisoned, 3 torn away"], limits: ["bits", "SR-71 limits exceeded"],
  outside_air_temperature: ["K", "static air temperature"], pressure_altitude: ["m", "pressure altitude"], density_altitude: ["m", "density altitude"],
  altimeter_setting: ["Pa", "the altimeter's setting"], altimeter_altitude: ["m", "what the altimeter shows"],
  stall_warning: ["0 or 1", "the stall horn is sounding"], buffet: ["0..1", "share of the wing stalled"],
  flap_left: ["rad", "flap deflection"], flap_right: ["rad", "flap deflection"],
  engine_rpm: ["rpm", "engine speed"], manifold_pressure: ["Pa", "manifold pressure"], fuel_left: ["kg", "fuel in the left tank"], fuel_right: ["kg", "fuel in the right tank"],
  egt: ["K", "exhaust gas temperature"], oil_temperature: ["K", "oil temperature"], oil_pressure: ["Pa", "oil pressure"], engine_running: ["0 or 1", "the engine is firing"], carb_ice: ["0..1", "carburettor ice"],
  cg_station: ["in", "centre of mass, fuselage station"], cg_lateral: ["m", "centre of mass, right of the centreline"], category: ["code", "loading category"], c172_limits: ["bits", "limits exceeded"],
  torque_reaction: ["N m", "propeller torque reaction"], p_factor_pitch: ["N m", "P-factor in pitch"], p_factor_yaw: ["N m", "P-factor in yaw"], gyroscopic_pitch: ["N m", "gyroscopic moment in pitch"], gyroscopic_yaw: ["N m", "gyroscopic moment in yaw"],
  static_indicated: ["Pa", "static pressure at the instruments (wrong when the port is blocked)"], vsi: ["m/s", "what the vertical speed indicator shows"],
  attitude_pitch: ["rad", "pitch as the attitude indicator shows it"], attitude_roll: ["rad", "bank as the attitude indicator shows it"], heading_indicator: ["rad", "true heading with the gyro's error"], gyro_spin: ["0..1", "vacuum gyro speed"],
  bus_voltage: ["V", "electrical bus"], ammeter: ["A", "battery current, charging positive"], low_voltage: ["0 or 1", "low-voltage light"],
  fuel_gauge_left: ["kg", "what the left gauge shows"], fuel_gauge_right: ["kg", "what the right gauge shows"],
  failed_systems: ["bits", "failed systems"], strikes: ["bits", "parts that have struck something"], strike_time: ["s", "the last strike, -1 for none"], strike_parts: ["bits", "parts in the last strike"],
  ground_track: ["rad", "true track over the ground, 0 to 2 pi"],
  height_above_runway: ["m", "height above where the flight began"], runway_along: ["m", "distance from the start along its heading"], runway_across: ["m", "distance right of the start's heading line"],
  touchdown: ["0 or 1", "there has been a touchdown"], touchdown_time: ["s", "when"], touchdown_sink_rate: ["m/s", "rate of descent then, down positive"], touchdown_ground_speed: ["m/s", "speed then"], touchdown_drift: ["m/s", "sideways speed then, right positive"],
  touchdown_crab: ["rad", "heading minus track then"], touchdown_along: ["m", "runway_along then"], touchdown_across: ["m", "runway_across then"], touchdown_pitch: ["rad", "pitch then"], touchdown_roll: ["rad", "bank then"], touchdown_wheel: ["code", "which wheel was first"],
  cht: ["K", "cylinder head temperature"], oil_quantity: ["US qt", "oil in the sump"], intake_fuel: ["kg", "fuel film in the intake"], primer_fuel: ["kg", "primer fuel"], engine_roughness: ["0..1", "how rough the engine runs"], detonation: ["0..1", "knock"], engine_damage: ["0..1", "engine damage"],
  charge_phi: ["ratio", "mixture, 1 is chemically correct, more is rich"], carburettor_temperature: ["K", "carburettor throat"], air_moisture: ["ratio", "moisture in the air"], strainer_water: ["kg", "water in the strainer"], water_slug: ["kg", "water on its way to the engine"],
  tank_left_feeds: ["0 or 1", "the left tank feeds"], tank_right_feeds: ["0 or 1", "the right tank feeds"], avionics_bus: ["V", "avionics bus"], alternator_current: ["A", "alternator"], starter_current: ["A", "starter"], battery_charge: ["0..1", "battery charge"], over_voltage: ["0 or 1", "over-voltage light"],
  suction: ["inHg", "vacuum gauge"], turn_needle: ["deg/s", "what the turn coordinator shows"], turn_flag: ["0 or 1", "its power flag"], ball: ["rad", "the slip ball, right positive"], compass: ["rad", "magnetic compass reading"],
  magnetic_variation: ["rad", "true minus magnetic, east positive"], magnetic_dip: ["rad", "magnetic dip"], pitot_ice: ["0..1", "pitot tube iced over"],
  nav1_needle: ["-1..1", "NAV 1 course needle, positive: fly right; tune it with panel.nav1_active, set a VOR course with panel.obs1"], nav1_flag: ["code", "0 TO, 1 FROM, 2 off (no signal)"], nav1_glideslope: ["-1..1", "NAV 1 glide slope needle, positive: above the path, fly down"], nav1_glideslope_valid: ["0 or 1", "glide slope received"],
  nav2_needle: ["-1..1", "as nav1_needle"], nav2_flag: ["code", "as nav1_flag"], nav2_glideslope: ["-1..1", "as nav1_glideslope"], nav2_glideslope_valid: ["0 or 1", "as nav1_glideslope_valid"],
  autopilot_engaged: ["code", "the aircraft's own panel autopilot (panel.autopilot), not a program"], autopilot_trim: ["-1..1", "its trim servo"], autopilot_glideslope: ["code", "it follows the glide slope"], autopilot_roll_servo: ["-1..1", "its roll servo"], autopilot_pitch_servo: ["-1..1", "its pitch servo"],
  dme_valid: ["0 or 1", "DME locked on"], dme_range: ["NM", "DME distance, nautical miles"], dme_ground_speed: ["kt", "DME ground speed, knots"], dme_minutes: ["min", "DME time to station, minutes"],
  adf_needle: ["deg", "ADF needle, degrees from the nose"], adf_bearing: ["deg", "bearing it reads on the card, degrees"], adf_signal: ["0 or 1", "ADF receives"],
  marker_outer: ["0 or 1", "outer marker"], marker_middle: ["0 or 1", "middle marker"], marker_inner: ["0 or 1", "inner marker"],
  transponder_replying: ["0 or 1", "transponder answering radar"], transponder_reply_code: ["code", "its code"], transponder_ident_active: ["0 or 1", "ident pressed"], transponder_lamp: ["0 or 1", "reply lamp"], transponder_altitude: ["ft", "altitude it sends, feet"], transponder_altitude_valid: ["0 or 1", "it sends an altitude"],
  audio_nav1: ["0..1", "NAV 1 ident volume"], audio_nav2: ["0..1", "NAV 2 ident volume"], audio_adf: ["0..1", "ADF ident volume"], audio_dme: ["0..1", "DME ident volume"], audio_marker: ["0..1", "marker volume"],
};

/** What `read` serves beside the core's fields. */
export const WORLD = {
  time: ["s", "seconds since the flight began (tick / 120)"],
  utc: ["s", "the date and time in the world, seconds since 1970-01-01 UTC"],
  engaged: ["0 or 1", "the pilot has engaged this program: only then do its controls move anything"],
  wind_from: ["rad", "surface wind, the true direction it blows from"],
  wind_speed: ["m/s", "surface wind speed"],
};

/** The controls, by aircraft: name -> { lo, hi, scale (wire units per unit), unit, what }. `fly` moves them; `pilot` reads the pilot's own. */
const axis = (what) => ({ lo: -1, hi: 1, scale: 1000, unit: "-1..1", what });
const lever = (what) => ({ lo: 0, hi: 1, scale: 1000, unit: "0..1", what });
const position = (hi, unit, what, lo = 0) => ({ lo, hi, scale: 1, unit, what });
export const CONTROLS = {
  c172: {
    pitch: axis("elevator, pull (nose up) positive"), roll: axis("ailerons, right wing down positive"), yaw: axis("rudder, nose right positive"), trim: axis("elevator trim, nose up positive"),
    throttle: lever("throttle, 1 is full"), brake_left: lever("left toe brake"), brake_right: lever("right toe brake"),
    flaps: position(3, "detent", "flap lever: 0, 1, 2, 3 for 0, 10, 20, 30 degrees"), mixture: lever("mixture, 1 is full rich, 0 cut off"), carb_heat: lever("carburettor heat, 1 is hot"),
    magnetos: position(4, "position", "0 off, 1 right, 2 left, 3 both, 4 start"), fuel_selector: position(3, "position", "0 off, 1 left, 2 both, 3 right"), altimeter: position(3100, "inHg x 100", "altimeter setting, 2992 is standard", 2810),
  },
  sr71: {
    pitch: axis("pitch, nose up positive"), roll: axis("roll, right wing down positive"), yaw: axis("rudders, nose right positive"), trim: axis("pitch trim"),
    power_left: lever("left throttle; past 0.7 is afterburner"), power_right: lever("right throttle; past 0.7 is afterburner"), brake: lever("wheel brakes"),
    gear: position(1, "position", "0 up, 1 down"), chute: position(2, "position", "0 stowed, 1 deploy, 2 jettison"), unstart_test: position(2, "position", "0 none, 1 left, 2 right"), restart: position(1, "switch", "inlet restart"), sas: position(1, "switch", "stability augmentation"),
  },
};

/** The lists a program can look through: columns by name -> [unit, what]. `count` says how many rows; a row's number is the argument. */
export const TABLES = {
  traffic: {
    callsign: ["text", "what it is called on the radio"],
    lat: ["rad", "latitude"], lon: ["rad", "longitude"], altitude_msl: ["m", "height above mean sea level"], agl: ["m", "height above the ground below"],
    heading: ["rad", "true heading"], ground_track: ["rad", "true track over the ground"], ground_speed: ["m/s", "speed over the ground"], vertical_speed: ["m/s", "climb positive"],
    contacts: ["count", "0 is airborne"], status: ["code", "0 flying; anything else: it has crashed"],
  },
  runway: {
    name: ["text", "airport and runway end, like \"HPN 16\""],
    lat: ["rad", "latitude of the landing threshold"], lon: ["rad", "longitude of the landing threshold"], elevation: ["m", "height of the threshold above mean sea level"],
    heading: ["rad", "true heading of a landing on it"], length: ["m", "landing distance available past the threshold"], width: ["m", "width"],
    magnetic_variation: ["rad", "true minus magnetic there, east positive: a magnetic heading is the true one less this"],
    glide_angle: ["rad", "visual glide path; 3 degrees where none is published"], crossing_height: ["m", "height of that path over the threshold"],
  },
};

/** The functions that are not looked up by a name of yours: module -> name -> { params, results, what }. */
const f = "f64", i = "i32";
export const FUNCTIONS = {
  traffic: { own: { params: [], results: [i], what: "your own aircraft's row, or -1 for a program that is not aboard one" } },
  radio: {
    say: { params: [i, i], results: [], what: "say (pointer, length) of UTF-8 text on the frequency; everybody else hears it from the next tick" },
    hear: { params: [i, i], results: [i], what: "the next message you have not heard, written to (pointer, room); its length, 0 when there is none" },
  },
  sim: {
    note: { params: [i, i], results: [], what: "tell your pilot something: one line, (pointer, length), shown beside your name" },
    release: { params: [], results: [], what: "let go of every control you hold: the pilot has the aircraft" },
  },
  draw: {
    frame: { params: [f, f], results: [], what: "begin a new picture, this wide and this high in units of your own; x right, y down. It replaces the last one" },
    color: { params: [i], results: [], what: "the colour of what follows, 0xRRGGBB" },
    line: { params: [f, f, f, f, f], results: [], what: "x1, y1, x2, y2, width" },
    rect: { params: [f, f, f, f], results: [], what: "a filled rectangle: x, y, width, height" },
    circle: { params: [f, f, f], results: [], what: "a filled circle: x, y, radius" },
    arc: { params: [f, f, f, f, f, f], results: [], what: "x, y, radius, from, to, width: clockwise, 0 is up" },
    triangle: { params: [f, f, f, f, f, f], results: [], what: "a filled triangle: x1, y1, x2, y2, x3, y3" },
    text: { params: [i, i, f, f, f, i], results: [], what: "pointer, length, x, y (the middle of its height), size, align (-1 left, 0 centre, 1 right)" },
    number: { params: [f, i, i, f, f, f, i], results: [], what: "value, decimals, least digits before the point, x, y, size, align: a number without making text" },
    push: { params: [], results: [], what: "remember where shift, turn and clip have got to" },
    pop: { params: [], results: [], what: "go back to the last push" },
    shift: { params: [f, f], results: [], what: "move the origin by x, y" },
    turn: { params: [f], results: [], what: "turn what follows clockwise about the origin, radians" },
    clip: { params: [f, f, f, f], results: [], what: "draw only inside x, y, width, height, until pop" },
    clip_circle: { params: [f, f, f], results: [], what: "draw only inside x, y, radius, until pop" },
  },
};

/** The modules whose names are the program's own to choose. */
export const NAMED = {
  bus: { params: [], results: [f], what: "read the value of that name that a program aboard publishes; NaN while there is none" },
  publish: { params: [f], results: [], what: "publish a value under that name for the other programs aboard and the page, from the next tick" },
  knob: { params: [f, f, f, f], results: [f], what: "a knob on your panel: pass its value, least, most and step; the answer is the value after the pilot's turns" },
};
/** Bus names the page itself shows: the bugs on the heading strip and the mode line. */
export const SHOWN = { heading_bug: "rad, true: the bug on the heading indicator", pitch_bug: "rad: the pitch held, on the mode line" };
