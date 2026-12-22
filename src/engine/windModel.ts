/**
 * Marine Wind Model:
 * 1. Marine Atmospheric Boundary Layer (MABL) vertical wind shear over water:
 *    - Wu (1980) / Large & Pond open-water drag coefficient C_D(U10)
 *    - Charnock sea-surface roughness z0 = α_c u_*² / g + viscous smooth-water floor
 *    - Sea-state wave-chop zero-plane displacement & live ocean wave trough/crest coupling
 *    - Marine Ekman boundary-layer directional veer + boat-speed apparent wind twist
 * 2. Realistic Wind Variability (Headers, Lifts, Puffs/Gusts, and Lulls):
 *    - Smooth, non-repeating multi-scale oscillating shifts in world coordinates
 *      (so a header on Starboard tack naturally becomes a lift if you tack onto Port!)
 *    - Asymmetric gust/lull envelopes with realistic downdraft gust-veer coupling
 */

export const KNOTS_TO_MS = 0.514444;
export const MS_TO_KNOTS = 1 / KNOTS_TO_MS;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export interface WaterBoundaryParams {
  z0: number;        // Aerodynamic sea-surface roughness length (m)
  waveAmpM: number;  // Ocean surface wave amplitude (m)
  waveDispM: number; // Zero-plane wave-chop displacement height above mean waterline (m)
}

export interface VerticalShearSample {
  twsMs: number;        // True wind speed at height y (m/s)
  signedTwaRad: number; // Height-adjusted true wind angle (rad, incl. marine Ekman veer)
  vx: number;           // Boat-local apparent wind X (m/s)
  vz: number;           // Boat-local apparent wind Z (m/s)
  awsMs: number;        // Apparent wind speed at height y (m/s)
  signedAwaRad: number; // Apparent wind angle at height y (rad)
  shearMult: number;    // U(y) / U(10m)
}

export interface VariableWindSample {
  effectiveTwsKnots: number;     // Live 10m TWS (kt)
  effectiveSignedTwaDeg: number; // Live signed TWA (deg)
  worldShiftDeg: number;         // World wind direction shift (+ = clockwise/veering, - = counter-clockwise/backing)
  windShiftDeg: number;          // Shift on current tack (+ = LIFT, - = HEADER)
  windGustDeltaKnots: number;    // Live speed delta from base TWS (+ = PUFF/GUST, - = LULL)
}

/**
 * Computes sea-surface roughness z0 (m) and wave-chop displacement d0 (m) from 10m wind speed U10 (m/s).
 * Heavier wind builds taller, steeper waves -> rougher water surface -> stronger near-water boundary shear!
 */
export function computeWaterBoundaryParams(twsMs: number): WaterBoundaryParams {
  const u10 = Math.max(1.0, twsMs);
  const twsKt = u10 * MS_TO_KNOTS;
  const cd10 = (0.8 + 0.065 * u10) * 1e-3;
  const uStar = u10 * Math.sqrt(cd10);
  const seaState = clamp((u10 - 2.5) / 13.0, 0, 1.25);
  const charnockZ0 = (0.0185 * uStar * uStar) / 9.81;
  const viscousFloor = (0.00011 * 1.5e-5) / Math.max(0.05, uStar);
  // Effective sea-surface roughness (0.0007m glassy -> 0.0035m 14kt -> 0.020m 28kt seas)
  const z0 = clamp(viscousFloor + charnockZ0 * (12 + 28 * seaState) + 0.0006, 0.0005, 0.025);
  const waveAmpM = 0.06 + clamp(twsKt / 30, 0, 1.15) * 0.14;
  // Physical wave-chop zero-plane displacement height above mean waterline (m)
  const waveDispM = clamp(0.10 + seaState * 0.42, 0.08, 0.65);
  return { z0, waveAmpM, waveDispM };
}

/**
 * Evaluates logarithmic marine boundary-layer vertical wind shear over water at height y (m),
 * including Charnock water roughness, wave-trough sheltering near the water, Ekman veer,
 * and constant-boat-speed apparent wind twist aloft.
 */
export function evaluateVerticalWindShear(
  y: number,
  twsMs10m: number,
  signedTwaRad: number,
  boatSpeedMs: number,
  water: WaterBoundaryParams,
  timeSec = 0,
  x = 0,
  z = 0
): VerticalShearSample {
  // Live wave-surface elevation modulation right near the ocean surface (fades cleanly by y ~ 4.5m)
  const windFromX = Math.sin(signedTwaRad);
  const windFromZ = -Math.cos(signedTwaRad);
  const waveProj = x * windFromX + z * windFromZ;
  const nearWaterMask = Math.exp(-Math.max(0, y - 0.5) / 2.2);
  const localWaveY = Math.sin(waveProj * 0.34 + timeSec * 1.8) * water.waveAmpM;

  const zEff = Math.max(0.18, y - water.waveDispM - localWaveY * 0.65 * nearWaterMask);
  const zRef = Math.max(2.0, 10.0 - water.waveDispM);

  const lnRef = Math.log(zRef / water.z0);
  const shearMult = clamp(Math.log(Math.max(water.z0 * 1.4, zEff) / water.z0) / lnRef, 0.28, 1.14);

  // Subtle marine Ekman boundary-layer directional veer (~2.2° across 1.5m -> 15m):
  // surface water friction backs true wind slightly near the ocean relative to free-stream aloft
  const ekmanVeerRad = clamp(
    degToRad(1.05) * Math.log(clamp(zEff / zRef, 0.08, 1.8)),
    degToRad(-2.6),
    degToRad(1.0)
  );
  const localTwaRad = signedTwaRad + ekmanVeerRad;
  const localTwsMs = twsMs10m * shearMult;

  const vx = -localTwsMs * Math.sin(localTwaRad);
  const vz = localTwsMs * Math.cos(localTwaRad) + boatSpeedMs;
  const awsMs = Math.hypot(vx, vz);
  const signedAwaRad = Math.atan2(-vx, vz);

  return {
    twsMs: localTwsMs,
    signedTwaRad: localTwaRad,
    vx,
    vz,
    awsMs,
    signedAwaRad,
    shearMult,
  };
}

/**
 * Evaluates realistic oscillating wind shifts (headers & lifts) and gusts/lulls at time `timeSec`.
 * - World wind shifts are computed in world coordinates so tacking out of a header immediately
 *   puts the boat into a lift on the opposite tack!
 * - Gusts have realistic asymmetric puff fronts (faster build, gentler lull) and subtle
 *   upper-air downdraft veering correlation.
 */
export function evaluateWindVariability(
  baseTwsKnots: number,
  baseSignedTwaDeg: number,
  enabled: boolean,
  timeSec: number,
  maneuverActive = false
): VariableWindSample {
  if (!enabled) {
    return {
      effectiveTwsKnots: baseTwsKnots,
      effectiveSignedTwaDeg: baseSignedTwaDeg,
      worldShiftDeg: 0,
      windShiftDeg: 0,
      windGustDeltaKnots: 0,
    };
  }

  // 1. Multi-scale non-repeating wind speed puffs & lulls (incommensurate periods: 11.7s, 18.9s, 33.4s, 57.2s)
  const rawSpeedWave =
    0.46 * Math.sin(timeSec * ((2 * Math.PI) / 18.9) + 0.65) +
    0.30 * Math.sin(timeSec * ((2 * Math.PI) / 11.7) + 2.15) +
    0.16 * Math.sin(timeSec * ((2 * Math.PI) / 33.4) - 1.10) +
    0.08 * Math.sin(timeSec * ((2 * Math.PI) / 57.2) + 3.40);
  // Asymmetric marine puff shaping: puffs surge slightly sharper than lulls drop (-0.23 .. +0.30 of base TWS)
  const speedNorm = clamp(rawSpeedWave, -1, 1);
  const gustFrac = speedNorm >= 0 ? Math.pow(speedNorm, 1.15) * 0.30 : -Math.pow(-speedNorm, 1.05) * 0.23;
  // Minimum 1.8 kt gust swing even in light 5–6 kt air so puffs/lulls remain clearly tangible
  const gustScale = Math.max(baseTwsKnots, 7.5);
  const effectiveTwsKnots = clamp(baseTwsKnots + gustScale * gustFrac, 4.0, 34.0);
  const windGustDeltaKnots = effectiveTwsKnots - baseTwsKnots;

  // 2. Multi-scale oscillating & meandering world wind shifts (periods: 17.3s, 29.1s, 49.7s, 83.2s)
  const shiftOsc =
    0.48 * Math.sin(timeSec * ((2 * Math.PI) / 29.1) + 0.40) +
    0.32 * Math.sin(timeSec * ((2 * Math.PI) / 17.3) - 1.35) +
    0.14 * Math.sin(timeSec * ((2 * Math.PI) / 49.7) + 2.50) +
    0.06 * Math.sin(timeSec * ((2 * Math.PI) / 83.2) - 0.85);
  // Subtle downdraft veer coupling (~+2.5° clockwise when a strong puff descends from aloft)
  const puffVeerDeg = gustFrac * 8.5;
  const worldShiftDeg = clamp(shiftOsc * 11.5 + puffVeerDeg, -14.5, 14.5);

  // 3. Convert world shift into boat-relative TWA (preserving tack sign unless actively tacking/gybing!)
  // Positive worldShiftDeg veers wind clockwise: LIFT (+|TWA|) on Starboard tack, HEADER (-|TWA|) on Port tack!
  const tackSign: 1 | -1 = baseSignedTwaDeg >= 0 ? 1 : -1;
  const baseAbs = Math.abs(baseSignedTwaDeg);
  let effectiveSignedTwaDeg: number;
  let windShiftDeg: number;

  if (maneuverActive) {
    // Smoothly wrap through 0° / ±180° during an active tack or gybe
    let wrapped = baseSignedTwaDeg + worldShiftDeg;
    while (wrapped > 180) wrapped -= 360;
    while (wrapped < -180) wrapped += 360;
    effectiveSignedTwaDeg = wrapped;
    windShiftDeg = Math.abs(wrapped) - baseAbs;
  } else {
    const effAbs = clamp(baseAbs + tackSign * worldShiftDeg, 16, 178);
    effectiveSignedTwaDeg = tackSign * effAbs;
    windShiftDeg = effAbs - baseAbs;
  }

  return {
    effectiveTwsKnots,
    effectiveSignedTwaDeg,
    worldShiftDeg,
    windShiftDeg,
    windGustDeltaKnots,
  };
}
