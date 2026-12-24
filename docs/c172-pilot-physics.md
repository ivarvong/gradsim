# The Cessna for a pilot who flies one

What a commercial pilot would notice in the first ten minutes, flown on the core and compared with a real 172. Written 24 December 2026.

## The measure

- **Maneuvers:** FAA-S-ACS-7B, the FAA's commercial pilot standard: steep turns at 50 degrees of bank within 5, 100 ft and 10 kt (CA.V.A), steep spirals, chandelles, short and soft fields, the power-off 180, stalls with and without power.
- **Flights:** NASA flew an instrumented 172 (a 172K shape, 150 hp, tip booms). TP-1636 (NTRS 19800016850) has its glide, roll, sideslips, trim, modes and five stalls held with the elevator up. TP-1927 (NTRS 19820008195) has two more stalls, its measured inertia and 128 spins.
- **Tunnels:** CR-3097 (NTRS 19790021974) is a small model of the 172 past the stall. TN D-7149 (NTRS 19730016341) is a full-scale high-wing single with its propeller running.

`core/tests/flight_172.rs`, `core/tests/model_b.rs` and `core/tests/c172_validation.rs` fly every row below.

## What was wrong, by feel

| | Before | Now | NASA's 172 |
|---|---|---|---|
| Stall held 8 s at idle, c.g. aft | inverted, 160 deg/s | 54 degrees of bank, 11 deg/s | 48 degrees, 10 deg/s |
| The same at full power | inverted, 159 deg/s | 59 degrees, 6 deg/s | 38 degrees, 19 deg/s |
| Elevator pulled up at full power, c.g. forward | inverted, 150 deg/s | 78 degrees and back, 46 deg/s | 40 degrees and back, 31 deg/s |
| Full-power spin, sixth turn | | 25 degrees angle of attack, about 200 deg/s | about 20 degrees, 200 deg/s |
| Stopping that spin | | 0.6 turn, 1.1 s | half a turn, 1 s |
| Down elevator that full flap asks for, level at 65 kt | 3.9 degrees | 7.2 degrees | 10.9, scaled to 30 degrees of flap |
| Directional stability that full power adds, per degree | 0.0006 | 0.0002 | none |

"Before" is 3744ce2, flown by the same test. What already matched and still does: idle with two in front and the wheel on its stop (it does not stall, it mushes at 16 degrees), the idle glide, the full-aileron roll rate, steady sideslips at 63 and 99 kt, the right rudder that full power asks for, and the Dutch roll.

## The causes

Each was changed for its own measurement, not to turn a row green.

1. **The wing let go too suddenly.** The top of the lift curve is rounder and higher (section 2.00, `WING_STALL_SHARPNESS` 30), as the full-scale tunnel's is: CL 1.51, 1.52, 1.53 and 1.18 at 16, 18, 20 and 24 degrees. The two numbers are calibrated together to the least speeds NASA and the handbook give at idle.
2. **The jet was glued to the tail.** The propeller's air goes where the air goes: up past the tail at an angle of attack, to the lee side in a sideslip (`Slipstream::drift`).
3. **A stalled wing had no dihedral effect.** In CR-3097 a sideslip still lifts the low wing at 18 to 35 degrees, Cl -0.015 to -0.012 for 10 degrees (`STALLED_SIDESLIP`).
4. **The jet gave the wing about three times the lift it should.** TN D-7149 fig. 45: maximum lift rises 0.14 at a thrust of 0.14 q S (`WING_JET_RECOVERY`).
5. **Power doubled the directional stability.** The full-scale tunnel shows no gain. The fuselage's own unstable moment now feels the jet too.
6. **The inertia was JSBSim's.** NASA swung the airplane: 1,562, 1,950 and 2,750 kg m2 without the booms (`REFERENCE_INERTIA`). Roll was 18 % light. Two of the spiral roots of NASA TM-80163, declared misses until then, pass without having been fitted, and the roll mode is within 30 % (it was within 45 %).
7. **A stalled wing kept half its leading-edge pull,** which held spins flat (`SUCTION_LOST`, 0.5 to 0.8, the value CR-3097 itself fits best).
8. **Half of the flaps' downwash missed the tail.** The flapped span's extra lift now reaches the tail as a vortex lattice of the 172's wing puts it there (`FLAP_DOWNWASH`, 0.85). Full flap wants a real push, and the balloon is stronger.

## The hands

The controls were tuned to the old airplane, and three things kept a pilot from flying it.

- **Arrow keys:** they refused to pull into the stall warning, and came back to 45 degrees of bank. Now a held key stalls it, letting go recovers it, and 50 degrees of bank stays.
- **Thumb:** it reached two thirds of the elevator at most, not enough to stall or to hold the nose wheel off a soft field. The rim of the circle now opens to the stop as the speed falls below 55 KIAS.
- **Automatic rudder:** its damping at 65 KIAS, loaded, had fallen to 0.035. It is at least 0.13 everywhere now (`scripts/fd/lateral-gains.mjs`).

There is no tilt control: turning the phone looks around.

## What a pilot would still catch

- **Full-power stalls** go to 59 and 78 degrees of bank where NASA's went to 38 and 40. Held for 8 s with the arrow keys it goes past vertical, because the keys fight it with aileron.
- **Drag at the stall** is high by 0.1 (0.37 against 0.25 at 18 degrees), so a mush sinks faster than it should.
- **Hot and high take-offs** clear 50 ft too soon: 3,470 against 4,480 ft at 8,000 ft and 20 C. The ground rolls are right. At sea level both are. Two cells of the hot, high tables that were just inside their tolerance are now just outside.
- **Short-field landings** stop too soon: 430 ft of roll against the handbook's 510 at sea level and 0 C, where they were 8 % short before. With full flap the airplane now stalls at the handbook's 46 KCAS, 2 kt slower than it did, so the test's pilot touches down at 50 kt. Easing the brakes (0.46 to 0.40) mends the nine rolls and breaks eight of the nine distances from 50 ft, which are 6 to 10 % long already: both say that the real pilot touched down nearer 54 kt. Nothing was changed.
- **The nose wheel** lifts almost at once with the yoke full back and full power. No measurement of the real one was found.
- **Flaps 10** stall 3 kt fast (51.5 against 48 KCAS).
- **Rudder with full flap** gives more sideslip than it should, about twice as much per degree.
- **A crossed-control stall** drops the wing 10 degrees where the FAA's handbook leads one to expect more.
- **Nothing pushes back.** No keyboard, trackpad or glass has control forces, so trim is seen and not felt.

## What stays uncertain

- NASA's airplane had 150 hp, tip booms and 40 degrees of flap. The 172P has 160 hp and 30.
- The figures were read by eye: about 2 degrees of angle and 1 kt.
- CR-3097 was flown at a thirtieth of the airplane's Reynolds number, so its lift between 15 and 30 degrees was not used. The full-scale tunnel's was.
- One flight stands behind each stall row. A real 172's stall differs from one to the next.
