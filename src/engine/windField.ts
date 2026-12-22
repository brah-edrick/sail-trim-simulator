import { BOAT_DIMS, clamp, degToRad } from '../physics';

/**
 * 3D local wind field in boat-local coordinates (m/s).
 * Includes:
 * - Atmospheric boundary-layer wind shear (stronger & slightly lifted aloft -> natural twist!)
 * - Boat forward speed induction -> height-dependent Apparent Wind vector
 * - Mainsail 3D downwind wake shadow (blanketing downstream genoa / spinnaker!)
 * - Genoa slot acceleration & downwash deflection onto the mainsail luff (real backwinding when choked!)
 */
export interface WindFieldContext {
  twsMs: number;              // True wind speed in m/s (1 kt = 0.514444 m/s)
  signedTwaRad: number;       // Signed true wind angle (+ = Stbd tack, - = Port tack)
  absTwaDeg: number;
  tackSign: 1 | -1;
  leewardSign: 1 | -1;
  boatSpeedMs: number;
  timeSec: number;
  // Mainsail wake geometry (for blanketing downstream sails)
  mainActive: boolean;
  mainBoomAngleRad: number;
  mainTopY: number;
  mainChordLen: number;
  // Genoa slot interaction (for upwash/backwind on mainsail)
  genoaActive: boolean;
  genoaFurlScale: number;
  genoaWingOnWing: boolean;
  genoaClewX: number;
  genoaClewZ: number;
  genoaSheetTightness: number; // 0..1
  genoaInhauler: number;       // 0..1
}

export interface LocalWindSample {
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  shadowFactor: number;   // 0 = clean air, 1 = deep wake shadow
  backwindFactor: number; // 0 = clean, 1 = choked slot backwinding main luff
}

const KNOTS_TO_MS = 0.514444;

export function buildWindFieldContext(params: {
  twsKnots: number;
  signedTwaDeg: number;
  boatSpeedKnots: number;
  timeSec: number;
  mainActive: boolean;
  mainBoomAngleRad: number;
  mainTopY: number;
  mainChordLen: number;
  genoaActive: boolean;
  genoaFurlScale: number;
  genoaWingOnWing: boolean;
  genoaClewLocal: [number, number, number];
  genoaSheet: number;
  genoaInhauler: number;
}): WindFieldContext {
  const tackSign: 1 | -1 = params.signedTwaDeg >= 0 ? 1 : -1;
  return {
    twsMs: params.twsKnots * KNOTS_TO_MS,
    signedTwaRad: degToRad(params.signedTwaDeg),
    absTwaDeg: Math.abs(params.signedTwaDeg),
    tackSign,
    leewardSign: tackSign === 1 ? -1 : 1,
    boatSpeedMs: Math.max(0.1, params.boatSpeedKnots * KNOTS_TO_MS),
    timeSec: params.timeSec,
    mainActive: params.mainActive,
    mainBoomAngleRad: params.mainBoomAngleRad,
    mainTopY: params.mainTopY,
    mainChordLen: params.mainChordLen,
    genoaActive: params.genoaActive,
    genoaFurlScale: params.genoaFurlScale,
    genoaWingOnWing: params.genoaWingOnWing,
    genoaClewX: params.genoaClewLocal[0],
    genoaClewZ: params.genoaClewLocal[2],
    genoaSheetTightness: params.genoaSheet,
    genoaInhauler: params.genoaInhauler,
  };
}

/**
 * Sample the 3D local apparent wind velocity (m/s) at boat-local position (x, y, z)
 * for a given sail ('main' | 'genoa' | 'spinnaker').
 */
export function sampleLocalWind(
  ctx: WindFieldContext,
  sailKind: 'main' | 'genoa' | 'spinnaker',
  x: number,
  y: number,
  z: number,
  out: LocalWindSample
): void {
  // 1. Atmospheric Boundary Layer Wind Shear:
  // Wind is ~82% at deck level (y=1.5m) and ~108% near masthead (y=14.5m).
  // Combined with constant boat speed V_b, this naturally rotates AWA aft aloft (real wind twist!).
  const hNorm = clamp(Math.max(0.8, y) / 10.0, 0.15, 1.6);
  const shearMult = Math.pow(hNorm, 0.13);
  // Subtle natural gust & micro-turbulence so sails feel alive rather than frozen
  const gust = 1.0 + 0.035 * Math.sin(ctx.timeSec * 0.9 + y * 0.18 + z * 0.12);
  const vTw = ctx.twsMs * shearMult * gust;

  // Base true wind velocity vector (air moving TOWARD (-sin(twa), 0, +cos(twa)))
  // Plus induced boat headwind (+V_b along +Z aft)
  let vx = -vTw * Math.sin(ctx.signedTwaRad);
  let vy = 0;
  let vz = vTw * Math.cos(ctx.signedTwaRad) + ctx.boatSpeedMs;

  let shadowFactor = 0;
  let backwindFactor = 0;

  // 2. Mainsail 3D Downwind Wind Shadow (affects Genoa and Spinnaker when running deep!)
  if (sailKind !== 'main' && ctx.mainActive && y < ctx.mainTopY + 1.2) {
    // Mainsail chord spans from mast (0, z_mast) to boom end along mainBoomAngleRad
    const boomDx = Math.sin(ctx.mainBoomAngleRad);
    const boomDz = Math.cos(ctx.mainBoomAngleRad);
    const mainMidX = boomDx * ctx.mainChordLen * 0.45;
    const mainMidZ = BOAT_DIMS.mastBaseZ + boomDz * ctx.mainChordLen * 0.45;

    // Unit vector pointing DOWNWIND along local wind flow
    const baseSpd = Math.hypot(vx, vz) || 1;
    const wDirX = vx / baseSpd;
    const wDirZ = vz / baseSpd;

    // Vector from mainsail center to sample point (x, z)
    const rx = x - mainMidX;
    const rz = z - mainMidZ;
    // Distance downstream along wind direction (> 0 means DOWNWIND of mainsail!)
    const downDist = rx * wDirX + rz * wDirZ;
    // Cross-wind offset from wake centerline
    const crossDist = Math.abs(-rx * wDirZ + rz * wDirX);

    if (downDist > 0.3 && downDist < 12.0) {
      // Wake half-width projected perpendicular to wind
      const mainProjWidth =
        Math.abs(-boomDx * wDirZ + boomDz * wDirX) * ctx.mainChordLen * 0.56 + 0.45 + downDist * 0.11;
      const lateralMask = Math.exp(-Math.pow(crossDist / Math.max(0.8, mainProjWidth), 2.2));
      const distFade = clamp(1 - (downDist - 1.5) / 11.5, 0.25, 1.0) * clamp(downDist / 1.4, 0, 1);
      const heightMask = clamp((ctx.mainTopY + 0.8 - y) / 2.2, 0, 1);

      shadowFactor = clamp(lateralMask * distFade * heightMask * 0.92, 0, 0.86);

      // Slow wind sharply inside the wake & add turbulent wake eddies!
      const wakeAtten = 1 - shadowFactor * 0.80;
      const eddyX = Math.sin(ctx.timeSec * 4.8 + y * 1.1 + z * 0.7) * shadowFactor * baseSpd * 0.16;
      const eddyY = Math.cos(ctx.timeSec * 3.9 + x * 1.3 + y * 0.8) * shadowFactor * baseSpd * 0.12;
      vx = vx * wakeAtten + eddyX;
      vy += eddyY;
      vz = vz * wakeAtten;
    }
  }

  // 3. Genoa Slot Interaction onto Mainsail (upwind & reaching!)
  if (
    sailKind === 'main' &&
    ctx.genoaActive &&
    !ctx.genoaWingOnWing &&
    ctx.genoaFurlScale > 0.2 &&
    ctx.absTwaDeg < 115
  ) {
    // Genoa leech accelerates and deflects airflow aft along the leeward side of the forward mainsail!
    const forwardMask = clamp(1 - (z - BOAT_DIMS.mastBaseZ) / 2.8, 0, 1);
    if (forwardMask > 0.02) {
      const slotGap = Math.abs(ctx.genoaClewX) - Math.abs(x);
      // Healthy slot: gently straightens flow aft (+2.5°).
      // Over-trimmed / over-inhauled genoa (tight slot): deflects air INTO the leeward side of the main luff -> BACKWINDING!
      const choke = clamp((ctx.genoaSheetTightness - 0.84) * 3.0 + Math.max(0, ctx.genoaInhauler - 0.55) * 1.6, 0, 1.2);
      const slotProx = clamp(1.25 - Math.max(0, slotGap) / 2.0, 0, 1) * forwardMask * ctx.genoaFurlScale;

      const deflectRad = -ctx.tackSign * degToRad(2.0 + choke * 14.0) * slotProx;
      const cosD = Math.cos(deflectRad);
      const sinD = Math.sin(deflectRad);
      const nvx = vx * cosD - vz * sinD;
      const nvz = vx * sinD + vz * cosD;
      // Venturi slot acceleration (~+10% speed in clean slot)
      const venturi = 1 + 0.09 * slotProx * (1 - choke * 0.5);
      vx = nvx * venturi;
      vz = nvz * venturi;
      backwindFactor = clamp(choke * slotProx, 0, 1);
    }
  }

  out.vx = vx;
  out.vy = vy;
  out.vz = vz;
  out.speed = Math.hypot(vx, vy, vz);
  out.shadowFactor = shadowFactor;
  out.backwindFactor = backwindFactor;
}
