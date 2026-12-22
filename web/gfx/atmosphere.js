// The clear-sky atmosphere: Rayleigh scattering by air, Mie scattering and absorption by aerosols, absorption by
// ozone, over a spherical Earth, with multiple scattering by Hillaire's isotropic approximation. Pure JavaScript
// for the values the CPU needs (sunlight and skylight at the eye, from which exposure follows) and for tests;
// the same model as GLSL for the look-up tables the GPU renders (gfx/sky-luts.js).
//
// Sources:
//   [H20]  S. Hillaire (2020), "A Scalable and Production Ready Sky and Atmosphere Rendering Technique",
//          Computer Graphics Forum 39(4): the model, its Earth constants, the multiple-scattering LUT (section 5.5).
//   [B17]  E. Bruneton (2017), "Precomputed Atmospheric Scattering: a New Implementation": the transmittance
//          LUT parameterisation and Cornette-Shanks phase function as used by [H20].
//   [KOS]  Koschmieder (1924): meteorological visibility V = 3.912 / extinction coefficient (2 % contrast).
//   [OPAC] Hess, Koepke and Schult (1998), "Optical Properties of Aerosols and Clouds: The Software Package OPAC",
//          BAMS 79(5): continental aerosol single-scattering albedo about 0.9 at 550 nm.
//   [DKG]  Darula, Kittler and Gueymard (2005), "Reference luminous solar constant and solar luminance for
//          illuminance calculations", Solar Energy 79: 133.8 klx.
//   [OKE]  T. R. Oke (1987), Boundary Layer Climates, Table 1.1: surface albedos.
// Distances in km inside the model; radiance returned per lux of illuminance at the top of the atmosphere.

export const RG = 6360, RT = 6460;                          // km, ground and top of the atmosphere [H20]
export const SOLAR_ILLUMINANCE = 133800;                    // lux at 1 AU [DKG]
/** Meteorological visibility in km, CHOSEN for a clear late-autumn day (aerosol optical depth about 0.06); a METAR's visibility can replace it. */
export const DEFAULT_VISIBILITY = 60;

/**
 * The atmosphere's optical constants for a given surface visibility. Rayleigh and the ozone layer's shape are
 * [H20]'s; ozone's coefficients are OZONE below. The aerosol
 * extinction at sea level is what makes the visibility [KOS] after Rayleigh's share at 550 nm; it is split into
 * scattering and absorption by a single-scattering albedo of 0.9 [OPAC], and falls off with [H20]'s 1.2 km scale
 * height. The ground albedo of 0.12 is CHOSEN inside [OKE]'s range for dormant grass and leafless woods.
 */
/**
 * The aerosol phase function's asymmetry: 0.7, about OPAC's value for continental aerosols in the visible [OPAC].
 * With it the clear sky's luminance relative to the zenith is within 1.2 to 1.6 times the CIE standard clear sky
 * (ISO 15469:2004 type 12) 4 to 10 degrees from the Sun and within about 30 % elsewhere, for the Sun at 26 and 7
 * degrees (test/gfx.test.mjs); 0.8, used before, made the circumsolar sky 2 to 3 times too bright.
 */
export const AEROSOL_G = 0.7;
/**
 * The aerosols' Angstrom exponent: their extinction goes as wavelength^-alpha (Angstrom 1929, "On the atmospheric
 * transmission of sun radiation and on dust in the air", Geogr. Ann. 11). CHOSEN 1.3, inside OPAC's 1.1 to 1.4 for
 * continental aerosols [OPAC]. With a grey aerosol (alpha 0, before slice 8) the haze towards a low Sun was cream: the
 * long path's Rayleigh extinction took the blue out and nothing put it back.
 */
export const ANGSTROM = 1.3;
/**
 * Ozone's absorption (the Chappuis band) per km at the layer's peak, 300 Dobson units in the 15 km triangle below,
 * as the mean over each display primary's band. The band peaks at 600 nm, in the middle of what the display's red
 * shows; [H20]'s coefficients (0.650, 1.881, 0.085 e-3) are the single 10 nm bins at 680, 550 and 440 nm of the same
 * table, and 680 nm sees a quarter of the peak. That is harmless by day (a vertical optical depth of 0.01 against
 * 0.03) and wrong at twilight, when the sky's light has crossed some hundreds of kilometres of the layer: red came
 * through, green did not, and the zenith with the Sun 4 degrees down was purple (CIE x, y 0.286, 0.237) where the
 * real one is blue, and blue because of this band (E. O. Hulburt 1953, "Explanation of the brightness and color of
 * the sky, particularly the twilight sky", J. Opt. Soc. Am. 43). With the means it is 0.254, 0.245.
 *
 * The averaging: cross-sections [O3] in 10 nm bins from 380 to 750 nm, each weighted by the extraterrestrial solar
 * irradiance in the bin (the same table's, ASTM G173) times the primary's colour-matching function where that is
 * positive (CIE 1931 2-degree x, y, z to linear sRGB; red's lobes are 380-440 and 550-750 nm, green's 470-610,
 * blue's 380-520): 2.107, 1.554 and 0.158 e-3 per km. A weak-absorption mean: along the longest twilight paths the
 * band's wings carry more of the light than this gives them. Rayleigh and the aerosols vary smoothly across a
 * primary and keep WAVELENGTHS.
 *   [O3] Serdyuchenko, Gorshelev et al. (2014), "High spectral resolution ozone absorption cross-sections", Atmos.
 *        Meas. Tech. 7 (IUP Bremen, 233 K), as binned in E. Bruneton's reference implementation of [B17]
 *        (atmosphere/demo/demo.cc kOzoneCrossSection), the table [H20]'s three values come from.
 */
export const OZONE = [2.107e-3, 1.554e-3, 0.158e-3];
/** Wavelengths (nm) the three channels stand for, as [H20]'s Rayleigh coefficients do. */
export const WAVELENGTHS = [680, 550, 440];
/**
 * Rayleigh scattering and ozone absorption per sRGB channel (km^-1 at sea level and at the ozone peak), FITTED to a
 * spectral single-scattering model of the same atmosphere: ASTM G-173 sunlight and Serdyuchenko et al. (2014) ozone
 * cross sections at 233 K (both binned as in Bruneton's precomputed_atmospheric_scattering demo, BSD-3), integrated
 * against the CIE 1931 observer into linear sRGB, white-balanced to the Sun above the atmosphere; fitted over 13 Sun
 * altitudes (-8 to +80 degrees) by 5 view directions plus the Sun's own colour (the fit: lead's lab notebook
 * gradsim-lookdev-2026-12-12/spec/fit2.py). [H20]'s samples at 680/550/440 nm (Rayleigh (5.802, 13.558, 33.1)e-3,
 * ozone (0.650, 1.881, 0.085)e-3) leave the red channel outside ozone's Chappuis band, so the twilight sky, lit
 * through ozone, came out magenta: zenith red/blue 0.91 at -6.7 degrees against the spectrum's 0.38. The fit's
 * chromaticity rms error over those cases is 0.0066 (the samples': 0.084). Ozone's blue coefficient fits to 0.
 */
export const FIT_RAYLEIGH = [7.004e-3, 14.578e-3, 32.976e-3], FIT_OZONE = [2.483e-3, 1.851e-3, 0.0];
// The WebGL multiple-scattering model keeps its band-averaged ozone for
// twilight. The spectral fit matches the WebGPU reference for comparisons.
export function atmosphere(visibilityKm = DEFAULT_VISIBILITY, spectralFit = false) {
  const rayleigh = spectralFit ? FIT_RAYLEIGH.slice() : [5.802e-3, 13.558e-3, 33.1e-3];
  const mieExt = Math.max(3.912 / visibilityKm - rayleigh[1], 1e-3);
  const spectral = WAVELENGTHS.map((l) => Math.pow(l / 550, -ANGSTROM));
  return {
    visibility: visibilityKm, rayleigh, rayleighH: 8,
    mieScat: spectral.map((s) => 0.9 * mieExt * s), mieAbs: spectral.map((s) => 0.1 * mieExt * s), mieH: 1.2, g: AEROSOL_G,
    ozone: spectralFit ? FIT_OZONE.slice() : OZONE, ozoneCentre: 25, ozoneHalf: 15, albedo: 0.12,
  };
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const H = Math.sqrt(RT * RT - RG * RG);

/** Distance from radius r along a ray with cosine mu (to the local zenith) to the top of the atmosphere. */
export function distanceToTop(r, mu) {
  const disc = r * r * (mu * mu - 1) + RT * RT;
  return Math.max(0, -r * mu + Math.sqrt(Math.max(disc, 0)));
}
/** Whether the ray hits the ground. */
export const hitsGround = (r, mu) => mu < 0 && r * r * (mu * mu - 1) + RG * RG >= 0;
function distanceToGround(r, mu) { return -r * mu - Math.sqrt(Math.max(r * r * (mu * mu - 1) + RG * RG, 0)); }

/**
 * The air's density relative to sea level (Rayleigh scattering follows it). [H20]'s exp(-h / 8 km) up to 15.9 km, where
 * it meets the U.S. Standard Atmosphere 1976's isothermal stratosphere (216.65 K from 11 km: scale height 6.34 km, density
 * 0.2971 of sea level's at 11 km), which it follows above: at 24 km 0.0382 against the standard's 0.0383 (8 km alone
 * gives 0.0498, 30 % too much air over a high eye: its zenith was too bright). Below 15.9 km nothing changes.
 */
export const STRATOSPHERE = { from: 15.9, rho11: 0.2971, H: 6.34 };
export const airDensity = (h, H = 8) => (h <= STRATOSPHERE.from ? Math.exp(-h / H) : STRATOSPHERE.rho11 * Math.exp(-(h - 11) / STRATOSPHERE.H));
/** Scattering and extinction coefficients at altitude h km: { rs: [3], ms, ext: [3] }. */
function medium(a, h) {
  const dr = airDensity(h, a.rayleighH), dm = Math.exp(-h / a.mieH), dz = Math.max(0, 1 - Math.abs(h - a.ozoneCentre) / a.ozoneHalf);
  const rs = a.rayleigh.map((c) => c * dr), ms = a.mieScat.map((c) => c * dm);
  return { rs, ms, ext: rs.map((c, i) => c + ms[i] + a.mieAbs[i] * dm + a.ozone[i] * dz) };
}

export const rayleighPhase = (c) => 3 / (16 * Math.PI) * (1 + c * c);
/** Cornette-Shanks [B17]. */
export function miePhase(c, g) {
  const k = 3 / (8 * Math.PI) * (1 - g * g) / (2 + g * g);
  return k * (1 + c * c) / Math.pow(1 + g * g - 2 * g * c, 1.5);
}

/** Transmittance from radius r along mu to the top of the atmosphere (0 if the ray hits the ground), by integration. */
export function transmittanceExact(a, r, mu, steps = 40) {
  if (hitsGround(r, mu)) return [0, 0, 0];
  const d = distanceToTop(r, mu), dt = d / steps, tau = [0, 0, 0];
  for (let k = 0; k < steps; k++) {
    const t = (k + 0.5) * dt, rr = Math.sqrt(r * r + t * t + 2 * r * mu * t);
    const m = medium(a, rr - RG);
    for (let i = 0; i < 3; i++) tau[i] += m.ext[i] * dt;
  }
  return tau.map((x) => Math.exp(-x));
}

/** The [B17] mapping of (r, mu) to the unit square for the transmittance LUT, and its inverse. */
export function transmittanceUv(r, mu) {
  const rho = Math.sqrt(Math.max(r * r - RG * RG, 0)), d = distanceToTop(r, mu);
  const dMin = RT - r, dMax = rho + H;
  return [(d - dMin) / (dMax - dMin), rho / H];
}
export function transmittanceRMu(u, v) {
  const rho = H * v, r = Math.sqrt(rho * rho + RG * RG);
  const dMin = RT - r, dMax = rho + H, d = dMin + u * (dMax - dMin);
  return [r, d === 0 ? 1 : clamp((H * H - rho * rho - d * d) / (2 * r * d), -1, 1)];
}

/** Bilinear lookup in a w x h RGB table at (x, y) in the unit square. */
function skyLookup(table, w, h, x, y) {
  const fx = clamp(x, 0, 1) * (w - 1), fy = clamp(y, 0, 1) * (h - 1);
  const x0 = Math.min(Math.floor(fx), w - 2), y0 = Math.min(Math.floor(fy), h - 2), tx = fx - x0, ty = fy - y0;
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = (xx, yy) => table[(yy * w + xx) * 3 + i];
    out[i] = (v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx) * (1 - ty) + (v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx) * ty;
  }
  return out;
}

/**
 * The sky model's tables for one atmosphere (transmittance 64 x 32 and multiple scattering 16 x 16, RGB): the slow part
 * of skyModel (0.1 to 0.2 s), pure, so the page's workers make them (gfx/jobkinds.js) and skyModel takes them.
 */
export function skyTables(a = atmosphere()) {
  // Transmittance table (64 x 32), bilinear, as the GPU's but smaller.
  const TW = 64, TH = 32, T = new Float32Array(TW * TH * 3);
  for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) {
    const [r, mu] = transmittanceRMu(i / (TW - 1), j / (TH - 1));
    T.set(transmittanceExact(a, r, mu, 32), (j * TW + i) * 3);
  }
  const lookup = skyLookup;
  const transmittance = (r, mu) => (hitsGround(r, mu) ? [0, 0, 0] : lookup(T, TW, TH, ...transmittanceUv(r, mu)));

  // Multiple scattering [H20] 5.5: Psi_ms = L_2nd / (1 - f_ms), isotropic phase, for (height, cos of the Sun's zenith).
  const MW = 16, MH = 16, M = new Float32Array(MW * MH * 3), iso = 1 / (4 * Math.PI), N = 8, STEPS = 20;
  for (let j = 0; j < MH; j++) for (let i = 0; i < MW; i++) {
    const muS = -1 + 2 * i / (MW - 1), r = RG + Math.max(j / (MH - 1), 0.002) * (RT - RG);
    const L2 = [0, 0, 0], f = [0, 0, 0];
    for (let p = 0; p < N; p++) for (let q = 0; q < N; q++) {
      const cosT = 1 - 2 * (p + 0.5) / N, sinT = Math.sqrt(1 - cosT * cosT), phi = 2 * Math.PI * (q + 0.5) / N;
      // Direction in a frame with the zenith along y and the Sun in the x-y plane.
      const dir = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)], sun = [Math.sqrt(1 - muS * muS), muS, 0];
      const ground = hitsGround(r, cosT), tMax = ground ? distanceToGround(r, cosT) : distanceToTop(r, cosT);
      const L = [0, 0, 0], F = [0, 0, 0], Tv = [1, 1, 1];
      let t = 0;
      for (let s = 0; s < STEPS; s++) {
        const tn = tMax * (s + 0.3) / STEPS, dt = tn - t; t = tn;
        const px = dir[0] * t, py = r + dir[1] * t, pz = dir[2] * t, rr = Math.hypot(px, py, pz);
        const up = [px / rr, py / rr, pz / rr], mus = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
        const m = medium(a, rr - RG), Ts = transmittance(rr, mus);
        for (let c = 0; c < 3; c++) {
          const scat = m.rs[c] + m.ms[c], st = Math.exp(-dt * m.ext[c]), integ = (1 - st) / m.ext[c];
          L[c] += Tv[c] * scat * iso * Ts[c] * integ;
          F[c] += Tv[c] * scat * integ;
          Tv[c] *= st;
        }
      }
      if (ground) {
        const g = [dir[0] * tMax, r + dir[1] * tMax, dir[2] * tMax], gr = Math.hypot(...g), mus = (g[0] * sun[0] + g[1] * sun[1]) / gr;
        const Ts = transmittance(RG, mus);
        for (let c = 0; c < 3; c++) L[c] += Tv[c] * Ts[c] * Math.max(mus, 0) * a.albedo / Math.PI;
      }
      for (let c = 0; c < 3; c++) { L2[c] += L[c] / (N * N); f[c] += F[c] * iso * 4 * Math.PI / (N * N); }
    }
    M.set(L2.map((x, c) => x / (1 - f[c])), (j * MW + i) * 3);
  }
  return { T, M };
}

/**
 * A CPU model of the sky with small tables, for one atmosphere. Directions are unit vectors in a frame with y up;
 * the observer stands at height h km above the ground sphere.
 * `tables`: skyTables(a), when made elsewhere (a worker).
 */
export function skyModel(a = atmosphere(), { T, M } = skyTables(a)) {
  const TW = 64, TH = 32, MW = 16, MH = 16;
  const lookup = skyLookup;
  const transmittance = (r, mu) => (hitsGround(r, mu) ? [0, 0, 0] : lookup(T, TW, TH, ...transmittanceUv(r, mu)));
  const multiple = (r, muS) => lookup(M, MW, MH, (muS + 1) / 2, (r - RG) / (RT - RG));

  /** Radiance (per lux at the top of the atmosphere, so 1/sr) seen from height h km along `dir`, lit from `light`. */
  function radiance(h, dir, light, steps = 32) {
    const r = RG + Math.max(h, 0.001), ground = hitsGround(r, dir[1]);
    const tMax = ground ? distanceToGround(r, dir[1]) : distanceToTop(r, dir[1]);
    const c = dir[0] * light[0] + dir[1] * light[1] + dir[2] * light[2], pr = rayleighPhase(c), pm = miePhase(c, a.g);
    const L = [0, 0, 0], Tv = [1, 1, 1];
    let t = 0;
    for (let s = 0; s < steps; s++) {
      const tn = tMax * Math.pow((s + 0.3) / steps, 2), dt = tn - t; t = tn;
      const px = dir[0] * t, py = r + dir[1] * t, pz = dir[2] * t, rr = Math.hypot(px, py, pz);
      const mus = (px * light[0] + py * light[1] + pz * light[2]) / rr;
      const m = medium(a, rr - RG), Ts = transmittance(rr, mus), ms = multiple(rr, mus);
      for (let k = 0; k < 3; k++) {
        const S = m.rs[k] * (pr * Ts[k] + ms[k]) + m.ms[k] * (pm * Ts[k] + ms[k]);
        const st = Math.exp(-dt * m.ext[k]);
        L[k] += Tv[k] * S * (1 - st) / m.ext[k];
        Tv[k] *= st;
      }
    }
    return L;
  }

  /** Illuminance on a horizontal surface at height h from the sky alone (not the direct beam), per lux at the top. */
  function irradiance(h, light, n = 8) {
    const E = [0, 0, 0];
    for (let p = 0; p < n; p++) for (let q = 0; q < 2 * n; q++) {
      // Cosine-weighted hemisphere: equal-area rings in sin^2 of the zenith angle.
      const s2 = (p + 0.5) / n, cosT = Math.sqrt(1 - s2), sinT = Math.sqrt(s2), phi = Math.PI * (q + 0.5) / n;
      const L = radiance(h, [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)], light, 16);
      for (let k = 0; k < 3; k++) E[k] += L[k] * Math.PI / (2 * n * n);
    }
    return E;
  }

  return {
    atmosphere: a,
    /** Transmittance of the direct beam from the top of the atmosphere to height h km, the source at cosine mu above the horizontal. */
    sunTransmittance: (h, mu) => transmittance(RG + Math.max(h, 0), mu),
    radiance, irradiance, multiple, transmittance,
  };
}

// ---- The same model on the GPU ----------------------------------------------------------------------------------

/** GLSL constants and functions shared by the look-up table passes and any shader that reads the tables. */
export function atmosphereGlsl(a) {
  const f = (x) => x.toPrecision(7);
  const STRAT_FROM = f(STRATOSPHERE.from), STRAT_RHO = f(STRATOSPHERE.rho11), STRAT_H = f(STRATOSPHERE.H);
  const v3 = (v) => `vec3(${v.map(f).join(", ")})`;
  return `
const float RG = ${f(RG)}; const float RT = ${f(RT)}; const float ATM_H = ${f(H)};
const vec3 RAYLEIGH = ${v3(a.rayleigh)}; const float RAYLEIGH_H = ${f(a.rayleighH)};
const vec3 MIE_SCAT = ${v3(a.mieScat)}; const vec3 MIE_ABS = ${v3(a.mieAbs)}; const float MIE_H = ${f(a.mieH)}; const float MIE_G = ${f(a.g)};
const vec3 OZONE = ${v3(a.ozone)}; const float OZONE_C = ${f(a.ozoneCentre)}; const float OZONE_HALF = ${f(a.ozoneHalf)};
const float GROUND_ALBEDO = ${f(a.albedo)};
const float PI = 3.14159265;
void medium(float h, out vec3 rs, out vec3 ms, out vec3 ext) {
  float dr = h <= ${STRAT_FROM} ? exp(-h / RAYLEIGH_H) : ${STRAT_RHO} * exp(-(h - 11.0) / ${STRAT_H}), dm = exp(-h / MIE_H), dz = max(0.0, 1.0 - abs(h - OZONE_C) / OZONE_HALF);
  rs = RAYLEIGH * dr; ms = MIE_SCAT * dm; ext = rs + ms + MIE_ABS * dm + OZONE * dz;
}
float rayleighPhase(float c) { return 3.0 / (16.0 * PI) * (1.0 + c * c); }
float miePhase(float c) {
  float g = MIE_G, k = 3.0 / (8.0 * PI) * (1.0 - g * g) / (2.0 + g * g);
  return k * (1.0 + c * c) / pow(1.0 + g * g - 2.0 * g * c, 1.5);
}
float distanceToTop(float r, float mu) { return max(0.0, -r * mu + sqrt(max(r * r * (mu * mu - 1.0) + RT * RT, 0.0))); }
bool hitsGround(float r, float mu) { return mu < 0.0 && r * r * (mu * mu - 1.0) + RG * RG >= 0.0; }
float distanceToGround(float r, float mu) { return -r * mu - sqrt(max(r * r * (mu * mu - 1.0) + RG * RG, 0.0)); }
vec2 transmittanceUv(float r, float mu, vec2 size) {
  float rho = sqrt(max(r * r - RG * RG, 0.0)), d = distanceToTop(r, mu);
  float dMin = RT - r, dMax = rho + ATM_H;
  vec2 uv = vec2((d - dMin) / (dMax - dMin), rho / ATM_H);
  return (uv * (size - 1.0) + 0.5) / size;
}
vec3 transmittanceTo(sampler2D lut, float r, float mu) {
  if (hitsGround(r, mu)) return vec3(0.0);
  return texture(lut, transmittanceUv(r, mu, vec2(textureSize(lut, 0)))).rgb;
}
vec3 multipleScattering(sampler2D lut, float r, float muS) {
  vec2 size = vec2(textureSize(lut, 0));
  vec2 uv = vec2((muS + 1.0) * 0.5, (r - RG) / (RT - RG));
  return texture(lut, (clamp(uv, 0.0, 1.0) * (size - 1.0) + 0.5) / size).rgb;
}
`;
}
