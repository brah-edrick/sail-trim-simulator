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
  _timeSec = 0,
  _x = 0,
  _z = 0
): VerticalShearSample {
  // Steady marine boundary-layer height above aerodynamic water-wave surface (Charnock z0 + sea-state wave displacement).
  // Deliberately free of artificial high-frequency sine pumping so steady wind holds rock-solid sails!
  const zEff = Math.max(0.22, y - water.waveDispM);
  const zRef = Math.max(2.0, 10.0 - water.waveDispM);

  const lnRef = Math.log(zRef / water.z0);
  const shearMult = clamp(Math.log(Math.max(water.z0 * 1.4, zEff) / water.z0) / lnRef, 0.32, 1.12);

  // Subtle symmetric marine Ekman boundary-layer directional veer (~1.6° across deck -> masthead):
  // surface water friction backs wind slightly toward the bow near the ocean vs free-stream aloft
  const tackSign = signedTwaRad >= 0 ? 1 : -1;
  const ekmanVeerRad = clamp(
    degToRad(0.75) * Math.log(clamp(zEff / zRef, 0.10, 1.8)),
    degToRad(-1.7),
    degToRad(0.7)
  );
  const localTwaRad = signedTwaRad + tackSign * ekmanVeerRad;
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

export interface LocalizedWindFieldSample {
  twsKnots: number;       // Local 10m TWS at (worldX, worldZ, timeSec)
  gustDeltaKnots: number; // Local speed delta from base TWS (+ = puff, - = lull)
  gustFrac: number;       // Normalized puff/lull fraction (-0.25 .. +0.32)
  worldShiftDeg: number;  // Local world wind direction shift (+ = clockwise/veering, - = backing)
}

/**
 * Evaluates the localized 2D spatial wind field at any world ocean coordinate (worldX, worldZ) and time.
 * Uses the EXACT same advected multi-mode spatial formula rendered by the GLSL ocean & wind-streak
 * shaders in `environment.ts` so every dark puff patch, glassy lull, and curved wind-streak band you
 * see on the water matches 1-to-1 with the exact wind hitting the boat at (boatPosX, boatPosZ)!
 */
export function sampleLocalizedWorldWind(
  worldX: number,
  worldZ: number,
  baseTwsKnots: number,
  baseWorldWindFromRad: number,
  enabled: boolean,
  timeSec: number
): LocalizedWindFieldSample {
  if (!enabled) {
    return {
      twsKnots: baseTwsKnots,
      gustDeltaKnots: 0,
      gustFrac: 0,
      worldShiftDeg: 0,
    };
  }

  // Wind blows FROM (sin(a), -cos(a)), so air & puffs travel TOWARD (-sin(a), +cos(a))
  const dirX = -Math.sin(baseWorldWindFromRad);
  const dirZ = Math.cos(baseWorldWindFromRad);
  const perpX = dirZ;
  const perpZ = -dirX;

  const uAlong = worldX * dirX + worldZ * dirZ;
  const uCross = worldX * perpX + worldZ * perpZ;
  const advSpeed = Math.max(2.2, baseTwsKnots * KNOTS_TO_MS * 0.62);
  const adv = uAlong - timeSec * advSpeed;

  // 1. Localized 2D puff & lull field (patches ~25–60 m wide drifting downwind across the water!)
  const p1 = Math.sin(adv * 0.088 + uCross * 0.062 + 0.65);
  const p2 = Math.sin(adv * 0.052 - uCross * 0.078 + 2.15);
  const p3 = Math.sin(adv * 0.135 + uCross * 0.044 - 1.10);
  const p4 = Math.cos(adv * 0.036 + uCross * 0.095 + 0.30);
  const speedNorm = clamp(0.42 * p1 + 0.30 * p2 + 0.18 * p3 + 0.10 * p4, -1, 1);
  const gustFrac =
    speedNorm >= 0 ? Math.pow(speedNorm, 1.15) * 0.32 : -Math.pow(-speedNorm, 1.05) * 0.25;

  const gustScale = Math.max(baseTwsKnots, 7.5);
  const twsKnots = clamp(baseTwsKnots + gustScale * gustFrac, 4.0, 34.0);
  const gustDeltaKnots = twsKnots - baseTwsKnots;

  // 2. Localized 2D shift lanes (headers & lifts + realistic downdraft puff-veer coupling!)
  const s1 = Math.sin(adv * 0.064 - uCross * 0.054 + 0.40);
  const s2 = Math.sin(adv * 0.102 + uCross * 0.071 - 1.35);
  const s3 = Math.cos(adv * 0.041 + uCross * 0.086 + 2.50);
  const shiftNorm = clamp(0.48 * s1 + 0.32 * s2 + 0.20 * s3, -1, 1);
  const worldShiftDeg = clamp(shiftNorm * 11.5 + gustFrac * 8.5, -14.5, 14.5);

  return {
    twsKnots,
    gustDeltaKnots,
    gustFrac,
    worldShiftDeg,
  };
}

/**
 * Evaluates realistic localized oscillating wind shifts (headers & lifts) and gusts/lulls
 * at the boat's live world position `(worldX, worldZ)` and time `timeSec`.
 * - World wind shifts are computed in world coordinates so tacking out of a header immediately
 *   puts the boat into a lift on the opposite tack!
 * - Sailing into a visible puff or shift lane on the water immediately changes the wind hitting the boat!
 */
export function evaluateWindVariability(
  baseTwsKnots: number,
  baseSignedTwaDeg: number,
  enabled: boolean,
  timeSec: number,
  maneuverActive = false,
  worldX = 0,
  worldZ = 0,
  baseWorldWindFromRad = degToRad(baseSignedTwaDeg)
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

  const loc = sampleLocalizedWorldWind(
    worldX,
    worldZ,
    baseTwsKnots,
    baseWorldWindFromRad,
    true,
    timeSec
  );

  // Convert world shift into boat-relative TWA (preserving tack sign unless actively turning/maneuvering!)
  const tackSign: 1 | -1 = baseSignedTwaDeg >= 0 ? 1 : -1;
  const baseAbs = Math.abs(baseSignedTwaDeg);
  let effectiveSignedTwaDeg: number;
  let windShiftDeg: number;

  if (maneuverActive) {
    let wrapped = baseSignedTwaDeg + loc.worldShiftDeg;
    while (wrapped > 180) wrapped -= 360;
    while (wrapped < -180) wrapped += 360;
    effectiveSignedTwaDeg = wrapped;
    windShiftDeg = Math.abs(wrapped) - baseAbs;
  } else {
    const effAbs = clamp(baseAbs + tackSign * loc.worldShiftDeg, 16, 178);
    effectiveSignedTwaDeg = tackSign * effAbs;
    windShiftDeg = effAbs - baseAbs;
  }

  return {
    effectiveTwsKnots: loc.twsKnots,
    effectiveSignedTwaDeg,
    worldShiftDeg: loc.worldShiftDeg,
    windShiftDeg,
    windGustDeltaKnots: loc.gustDeltaKnots,
  };
}
