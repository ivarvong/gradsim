// The light of the frame, in physical units, from the live Sun and Moon: the beams' illuminance at the eye after
// the atmosphere, the sky's illuminance on the ground, and the exposure that follows. Pure (no WebGL).
import { skyModel, atmosphere, SOLAR_ILLUMINANCE, DEFAULT_VISIBILITY } from "./atmosphere.js";
import { phaseAngle, illuminatedFraction, moonIlluminance, elongation } from "./moon.js";
import { solarDiscCovered } from "../scene.js";
import { exposureFor, viewExposure, SCENE_REFLECTANCE } from "./tone.js";
import { coronaLuminance, eclipseSeed, meanSolarLuminance, umbraRadiance, umbraWeight, UMBRA_EXPOSURE_CAP, UMBRA_HORIZONTAL } from "./eclipse.js";

const RAD = Math.PI / 180;
/** Scene direction (x east, y up, z south) of a body at an azimuth and altitude in degrees. */
export const direction = (b) => [Math.cos(b.altitude * RAD) * Math.sin(b.azimuth * RAD), Math.sin(b.altitude * RAD), -Math.cos(b.altitude * RAD) * Math.cos(b.azimuth * RAD)];
export const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Moonlight's colour relative to sunlight (unit luminance), CHOSEN: the Moon's reflectance rises towards the red. */
export const MOON_TINT = [1.0, 0.95, 0.86].map((c, _, a) => c / luminance(a));
/**
 * Artificial sky glow at the zenith over the suburbs north of New York City, CHOSEN: 0.002 cd/m2 (about 19.4
 * mag/arcsec2, in the range the World Atlas of Artificial Night Sky Brightness, Falchi et al. 2016, maps for
 * southern Westchester; not read off it), brightening five-fold to the horizon. Its illuminance on the ground
 * follows from that shape: 3.53 x the zenith luminance.
 */
export const SKY_GLOW = 0.002;
export const SKY_GLOW_IRRADIANCE = 3.53;
const GLOW_TINT = [1.0, 0.72, 0.45];

/**
 * Chromatic adaptation: von Kries gains (per channel, in linear sRGB as a stand-in for cone space) that move the
 * scene's illuminant part of the way to the reference daylight. Gains are normalised to keep luminance.
 *
 * The degree. In daylight D = 0.45, CHOSEN on frames, 12 December 2026: incomplete adaptation, so a low Sun looks
 * golden and its shade blue (at 0.7, the value before, the golden hour's frame was two thirds neutralised: putty land
 * under a white sky; daylight film, balanced for noon, adapts not at all). It is the most
 * the eye is given here; in less light it adapts less, because the cones' gain control stops following the light as
 * the light goes (von Kries scaling is the Weber regime of the cones; under it their gain is fixed). The published
 * form of that is the luminance term of R. W. G. Hunt's model ("Revised colour-appearance model for related and
 * unrelated colours", Color Res. Appl. 16, 1991; the same term in M. D. Fairchild's incomplete-adaptation model,
 * Color Res. Appl. 16, 1991, and his Color Appearance Models, ch. 9 and 12): each cone's adaptation factor is
 * (1 + LA^(1/3) + h) / (1 + LA^(1/3) + 1/h) for an illuminant whose cone signal is h times an equal-energy white's,
 * which is no adaptation at LA = 0 and all of it in bright light. For an illuminant near white that is a von Kries
 * gain of degree LA^(1/3) / (2 + LA^(1/3)) (hunt below): 0.86 in December's noon, 0.7 at 100 cd/m2 (the Sun about
 * 4 degrees up), 0.58 at sunset, 0.31 with the Sun 4 degrees down, 0.20 at civil dusk, 0.1 at -8 degrees, a few
 * hundredths at night. So twilight is shown blue, as it looks and as daylight film takes it, and a lamp keeps its
 * own colour against it: a tungsten or aviation white is warm white at every hour, a red is red. (Before 6 December
 * 2026 the degree ROSE in twilight, to CIECAM02's 0.82, to take out a mauve that was the atmosphere's fault: see
 * atmosphere.js on ozone. Its gains at -4 degrees, 0.75 1.12 0.58, turned every white light yellow-green.)
 */
export const ADAPTATION = 0.45;
/** Hunt's degree of adaptation for an adapting luminance LA (cd/m2) and an illuminant near white. */
export const huntD = (LA) => { const c = Math.cbrt(Math.max(LA, 0)); return c / (2 + c); };
/** The degree of chromatic adaptation at an adapting luminance LA (cd/m2): Hunt's, never more than ADAPTATION. */
export const adaptationDegree = (LA) => Math.min(ADAPTATION, huntD(LA));
export function whiteGains(illuminant, reference, D = ADAPTATION) {
  const li = luminance(illuminant), lr = luminance(reference);
  if (!(li > 0)) return [1, 1, 1];
  const g = [0, 1, 2].map((i) => Math.pow((reference[i] / lr) / Math.max(illuminant[i] / li, 1e-6), D));
  const k = luminance(g);
  return g.map((x) => x / k);
}

/**
 * Measured clear-sky twilight, horizontal illuminance in lux against the Sun's altitude: about 500 at sunset and 3
 * at the end of civil twilight (the American Meteorological Society's Glossary of Meteorology, "civil twilight":
 * "horizontal illuminance decreases from about 585-410 lux to about 3.5-2 lux"), and 0.008 at the end of nautical
 * twilight (CHOSEN: the value usually quoted, continuing the log-linear fall). The model's multiple scattering
 * (an isotropic approximation, [H20]) holds too much light once the Sun is down: 985 lux at 0 degrees, 12.8 at -6
 * and 2.3 at -10. TWILIGHT scales the Sun's light into the sky (the tables and the sky's illuminance alike, so sky
 * and ground stay consistent) to the measurement, from no change at +5 degrees: CALIBRATED.
 */
export const TWILIGHT = [[0, 500], [-6, 3], [-12, 0.008]];
export function twilightTarget(alt) {
  const [[a0, e0], [a1, e1], [a2, e2]] = TWILIGHT;
  const lerp = (x, xa, xb, ya, yb) => Math.pow(10, Math.log10(ya) + (Math.log10(yb) - Math.log10(ya)) * (x - xa) / (xb - xa));
  return alt >= a1 ? lerp(alt, a0, a1, e0, e1) : lerp(alt, a1, a2, e1, e2);
}

/**
 * `visibilityKm`: meteorological visibility (a METAR's). Building the model's tables takes a few tenths of a second;
 * `tables`: atmosphere.js skyTables for this visibility, made elsewhere (the page's workers), or null to make them here.
 */
export function createLightModel(visibilityKm = DEFAULT_VISIBILITY, tables = null) {
  const a = atmosphere(visibilityKm), model = tables ? skyModel(a, tables) : skyModel(a);
  // Sky illuminance on a horizontal surface depends on the light's altitude and the eye's height only:
  // tabulated on demand every 0.25 degrees and 100 m, and interpolated.
  const cache = new Map();
  const table = (alt, hKm) => {
    const key = alt.toFixed(2) + "|" + hKm.toFixed(1);
    let v = cache.get(key);
    if (!v) {
      const s = Math.sin(alt * RAD), c = Math.cos(alt * RAD);
      v = model.irradiance(hKm, [c, s, 0]);
      if (cache.size > 4000) cache.clear();
      cache.set(key, v);
    }
    return v;
  };
  const skyIrradiance = (alt, hKm) => {
    if (alt < -18) return [0, 0, 0];
    const a0 = Math.floor(alt * 4) / 4, t = (alt - a0) * 4, h0 = Math.round(Math.max(0, hKm) * 10) / 10;
    const lo = table(a0, h0), hi = table(a0 + 0.25, h0);
    return lo.map((x, i) => x + (hi[i] - x) * t);
  };

  // The twilight calibration (TWILIGHT): the factor on the Sun's light into the sky, 1 above +5 degrees, log-linear to
  // the factor at 0 degrees, the ratio of measurement to model below it; never more than 1 (below -11 degrees the
  // model's Earth shadow covers its whole atmosphere and it is darker than the measurement: left so).
  const modelSky = (alt) => luminance(skyIrradiance(alt, 0)) * SOLAR_ILLUMINANCE;
  const k0 = Math.min(1, twilightTarget(0) / modelSky(0));
  const twilight = (alt) => {
    if (alt >= 5) return 1;
    if (alt >= 0) return Math.pow(k0, (5 - alt) / 5);
    if (alt < -12) return Math.min(1, twilightTarget(-12) / Math.max(modelSky(-12), 1e-12));
    return Math.min(1, twilightTarget(alt) / Math.max(modelSky(alt), 1e-12));
  };

  // The reference illuminant: a high Sun's beam and sky at sea level, to which daylight scenes are balanced.
  const refAlt = 50, refT = model.sunTransmittance(0, Math.sin(refAlt * RAD)), refSky = skyIrradiance(refAlt, 0);
  const reference = [0, 1, 2].map((i) => refT[i] * Math.sin(refAlt * RAD) + refSky[i]);
  // The sky's luminance in a direction (cd/m2), cached by elevation (0.5 degree) and angle from the Sun (1 degree).
  const skyCache = new Map();
  const skyLum = (dir, sunDir, hKm, sunTOA) => {
    const el = Math.round(Math.asin(Math.max(-1, Math.min(1, dir[1]))) / RAD * 2), az = Math.round(Math.acos(Math.max(-1, Math.min(1,
      (dir[0] * sunDir[0] + dir[2] * sunDir[2]) / Math.max(Math.hypot(dir[0], dir[2]) * Math.hypot(sunDir[0], sunDir[2]), 1e-9)))) / RAD);
    const key = el + "|" + az + "|" + Math.round(Math.asin(sunDir[1]) / RAD * 4) + "|" + hKm.toFixed(1);
    let v = skyCache.get(key);
    if (v === undefined) {
      const e = el / 2 * RAD, sa = Math.asin(sunDir[1]), d = [Math.cos(e) * Math.cos(az * RAD), Math.sin(e), Math.cos(e) * Math.sin(az * RAD)];
      v = luminance(model.radiance(hKm, d, [Math.cos(sa), Math.sin(sa), 0], 12));
      if (skyCache.size > 20000) skyCache.clear();
      skyCache.set(key, v);
    }
    return v * sunTOA;
  };
  return {
    atmosphere: a, model,
    /**
     * Exposure for the frame: incident metering, lowered towards the view's log-average luminance (tone.js
     * viewExposure). `dirs`: unit view directions sampled over the frame (scene axes, y up); light `L` from at().
     * Directions below the horizon see the landscape at the meter's assumed reflectance; the Sun's disc is left out.
     */
    viewMeter(L, dirs, eyeMsl) {
      const hKm = Math.max(eyeMsl, 0) / 1000, ground = SCENE_REFLECTANCE * L.horizontal / Math.PI;
      const dip = -Math.sqrt(2 * Math.max(eyeMsl, 1) / 6371000);              // the horizon's dip below level
      let sum = 0;
      for (const d of dirs) {
        // From high up (above 3 km) the air between the eye and the ground is part of the view: its own light (the
        // model's path radiance down that direction) is added to the ground's, which at a low Sun it far exceeds.
        let sky = d[1] > dip ? skyLum(d, L.sunDir, hKm, L.sunTOA) + L.glow : hKm > 3 ? ground + skyLum(d, L.sunDir, hKm, L.sunTOA) : ground;
        // Totality: the daylight table is dark, and the corona and the umbral sky are what the meter has to hold.
        // A tight field on the corona would otherwise sit at the dark-adaptation limit and blow the streamers out.
        if (L.umbraWeight > 0 && d[1] > dip) {
          const u = umbraRadiance(Math.asin(Math.max(-1, Math.min(1, d[1]))));
          sky = sky * (1 - L.umbraWeight) + luminance(u) * L.umbraWeight;
        }
        const ec = L.eclipse;
        if (ec && ec.covered > 0.5 && d[1] > 0 && ec.meanL > 0) {
          const cs = Math.max(-1, Math.min(1, d[0] * L.sunDir[0] + d[1] * L.sunDir[1] + d[2] * L.sunDir[2]));
          const ax = Math.acos(cs);
          if (ax > ec.sunRadiusRad) sky += coronaLuminance(ax / ec.sunRadiusRad, 0, ec.seed, ec.meanL);
        }
        sum += Math.log(Math.max(sky, 1e-6));
      }
      const logAverage = Math.exp(sum / dirs.length);
      return { logAverage, exposure: viewExposure(L.exposure, logAverage) };
    },
    /**
     * `sky`: { sun, moon: { azimuth, altitude }, moonRadius } in degrees (sky.js); `eyeMsl` the eye's height above sea
     * in metres; `lightsOn` 0..1 (street lights). Lux and cd/m2.
     */
    at(sky, eyeMsl, lightsOn = 0) {
      const hKm = Math.max(eyeMsl, 0) / 1000;
      const sunDir = direction(sky.sun), moonDir = direction(sky.moon);
      // Geometric eclipse: the fraction of the solar disc the Moon leaves uncovered. 1 whenever the
      // discs do not meet, so a normal sky is unchanged. No limb darkening. The corona and the umbral
      // sky are added below, and drawn by layers/sky.js; they are zero outside totality's approach.
      const sep = (sky.sunRadius > 0 && sky.moonRadius > 0)
        ? elongation(direction({ azimuth: sky.sun.azimuth, altitude: sky.sun.trueAltitude ?? sky.sun.altitude }), direction({ azimuth: sky.moon.azimuth, altitude: sky.moon.trueAltitude ?? sky.moon.altitude }))
        : null;
      const open = sep === null ? 1 : 1 - solarDiscCovered(sep, sky.sunRadius, sky.moonRadius);
      const sunT = model.sunTransmittance(hKm, sunDir[1]);
      const sunFull = sunT.map((t) => t * SOLAR_ILLUMINANCE);
      const sunE = sunFull.map((v) => v * open);
      const alpha = phaseAngle(sunDir, moonDir), fraction = illuminatedFraction(alpha);
      const moonTOA = moonIlluminance(alpha, sky.moonRadius);
      const moonE = model.sunTransmittance(hKm, moonDir[1]).map((t, i) => t * moonTOA * MOON_TINT[i]);
      const kTw = twilight(sky.sun.altitude), sunTOAFull = SOLAR_ILLUMINANCE * kTw, sunTOA = sunTOAFull * open;
      const sunSky = skyIrradiance(sky.sun.altitude, hKm), moonSky = skyIrradiance(sky.moon.altitude, hKm);
      const glow = SKY_GLOW * lightsOn;
      const skyFull = sunSky.map((x) => x * sunTOAFull);
      const skyE = sunSky.map((x, i) => x * sunTOA + moonSky[i] * moonTOA * MOON_TINT[i] + glow * SKY_GLOW_IRRADIANCE * GLOW_TINT[i]);
      const covered = sep === null ? 0 : 1 - open;
      const uW = umbraWeight(covered);
      // The umbral sky is light the daylight table does not have. Added to the eye's sky illuminance, so the
      // ground, the water and the cabin take it; a point outside the umbra uses skyFull instead (shading.js skyHere).
      if (uW > 0) for (let i = 0; i < 3; i++) skyE[i] += UMBRA_HORIZONTAL[i] * uW;
      const moonDist = (sky.moon.distanceKm ?? 0) * 1000;
      const moonRadiusM = moonDist * Math.sin((sky.moonRadius ?? 0) * RAD);
      const sunRadiusRad = (sky.sunRadius ?? 0) * RAD;
      const horizontal = luminance(sunE) * Math.max(sunDir[1], 0) + luminance(moonE) * Math.max(moonDir[1], 0) + luminance(skyE);
      const illuminant = [0, 1, 2].map((i) => sunE[i] * Math.max(sunDir[1], 0) + moonE[i] * Math.max(moonDir[1], 0) + skyE[i]);
      // Deep in the umbra the meter must not lift twilight back up to a blue day (eclipse.js UMBRA_EXPOSURE_CAP).
      // Outside an eclipse uW is 0 and this is exposureFor exactly, so a daytime frame is unchanged.
      const incident = exposureFor(horizontal);
      const exposure = uW > 0 ? incident * (1 - uW) + Math.min(incident, UMBRA_EXPOSURE_CAP) * uW : incident;
      return {
        white: whiteGains(illuminant, reference, adaptationDegree(horizontal * SCENE_REFLECTANCE / Math.PI)),
        sunDir, moonDir, sunE, moonE, skyE, sunFull, skyFull, horizontal, glow, sunTOA, twilight: kTw, moonTOA,
        umbraWeight: uW,
        eclipse: sep === null ? null : {
          separation: sep, covered, seed: eclipseSeed(sky.used?.getTime?.() ?? 0),
          sunRadiusRad, moonDist, moonRadiusM, meanL: meanSolarLuminance(luminance(sunFull), Math.max(sunRadiusRad, 1e-6)),
        },
        moon: { phaseAngle: alpha, fraction }, exposure,
      };
    },
  };
}
