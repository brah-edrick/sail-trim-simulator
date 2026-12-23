import { BOAT_DIMS, clamp, degToRad, getFullMainChord, lerp } from '../physics';
import { RigType } from '../types';
import {
  KNOTS_TO_MS,
  WaterBoundaryParams,
  computeWaterBoundaryParams,
  evaluateVerticalWindShear,
} from './windModel';

export { computeWaterBoundaryParams, evaluateVerticalWindShear };
export type { WaterBoundaryParams };

/**
 * 3D local wind field in boat-local coordinates (m/s).
 * Includes:
 * - Marine Atmospheric Boundary Layer (MABL) logarithmic vertical wind shear with Charnock
 *   sea-surface roughness z0, wave-height displacement & near-water wave-trough coupling,
 *   plus marine Ekman veer -> realistic deck-to-masthead speed & AWA twist!
 * - Boat forward speed induction -> height-dependent Apparent Wind vector
 * - Mainsail 3D downwind wake shadow (blanketing downstream genoa / spinnaker!)
 * - Genoa slot acceleration & downwash deflection onto the mainsail luff (real backwinding when choked!)
 */
export interface WindFieldContext {
  twsMs: number;              // 10m reference True Wind Speed in m/s (1 kt = 0.514444 m/s)
  signedTwaRad: number;       // Signed true wind angle (+ = Stbd tack, - = Port tack)
  absTwaDeg: number;
  tackSign: 1 | -1;
  leewardSign: 1 | -1;
  boatSpeedMs: number;
  timeSec: number;
  // Water-surface boundary layer parameters (Charnock sea roughness & wave coupling)
  waterZ0: number;            // Sea-surface roughness length z0 (m)
  waterWaveAmpM: number;      // Live ocean wave amplitude (m)
  waterWaveDispM: number;     // Zero-plane displacement from sea-state chop/waves (m)
  windVariability: boolean;   // Enables richer micro-turbulence near water when variable wind is ON
  // Mainsail wake & slot geometry (for blanketing downstream sails & reaching slot interaction)
  rigType: RigType;
  mainActive: boolean;
  mainReefCutV: number;
  mainBoomAngleRad: number;
  mainTwistRad: number;
  mainTopY: number;
  mainChordLen: number;
  mainSheetTightness: number;  // 0..1
  // Genoa slot interaction (for upwash/backwind on mainsail)
  genoaActive: boolean;
  genoaFurlScale: number;
  genoaWingOnWing: boolean;
  genoaClewX: number;
  genoaClewZ: number;
  genoaSheetTightness: number; // 0..1
  genoaInhauler: number;       // 0..1
  // Spinnaker slot interaction (for reaching backwind onto mainsail & razor-edge sheet tension!)
  spinActive: boolean;
  spinType: 'none' | 'asym' | 'sym' | 'asym_pole';
  spinOpenFrac: number;
  spinClewX: number;
  spinClewZ: number;
  spinSheetTightness: number;  // 0..1
  spinIdealSheet: number;      // 0..1 razor-edge ideal sheet trim for sailed AWA & cut
  // Genoa Staysail (GS) inner-slot interaction onto lower mainsail!
  gsActive: boolean;
  gsClewX: number;
  gsClewZ: number;
  gsSheetTightness: number;    // 0..1
  gsLead: number;              // 0..1 (fwd = closes leech -> more lower-main backwind if over-trimmed)
}

export interface LocalWindSample {
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  shadowFactor: number;   // 0 = clean air, 1 = deep wake shadow
  backwindFactor: number; // 0 = clean, 1 = choked slot backwinding main luff
}

export function buildWindFieldContext(params: {
  twsKnots: number;
  signedTwaDeg: number;
  boatSpeedKnots: number;
  timeSec: number;
  windVariability?: boolean;
  rigType?: RigType;
  mainActive: boolean;
  mainReefCutV?: number;
  mainBoomAngleRad: number;
  mainTwistRad: number;
  mainTopY: number;
  mainChordLen: number;
  mainSheet: number;
  genoaActive: boolean;
  genoaFurlScale: number;
  genoaWingOnWing: boolean;
  genoaClewLocal: [number, number, number];
  genoaSheet: number;
  genoaInhauler: number;
  spinActive: boolean;
  spinType?: 'none' | 'asym' | 'sym' | 'asym_pole';
  spinOpenFrac: number;
  spinClewLocal: [number, number, number];
  spinSheet: number;
  spinIdealSheet?: number;
  gsActive?: boolean;
  gsClewLocal?: [number, number, number];
  gsSheet?: number;
  gsLead?: number;
}): WindFieldContext {
  const tackSign: 1 | -1 = params.signedTwaDeg >= 0 ? 1 : -1;
  const twsMs = params.twsKnots * KNOTS_TO_MS;
  const water = computeWaterBoundaryParams(twsMs);
  return {
    twsMs,
    signedTwaRad: degToRad(params.signedTwaDeg),
    absTwaDeg: Math.abs(params.signedTwaDeg),
    tackSign,
    leewardSign: tackSign === 1 ? -1 : 1,
    boatSpeedMs: Math.max(0.1, params.boatSpeedKnots * KNOTS_TO_MS),
    timeSec: params.timeSec,
    waterZ0: water.z0,
    waterWaveAmpM: water.waveAmpM,
    waterWaveDispM: water.waveDispM,
    windVariability: params.windVariability ?? false,
    rigType: params.rigType ?? 'fractional',
    mainActive: params.mainActive,
    mainReefCutV: params.mainReefCutV ?? 0,
    mainBoomAngleRad: params.mainBoomAngleRad,
    mainTwistRad: params.mainTwistRad,
    mainTopY: params.mainTopY,
    mainChordLen: params.mainChordLen,
    mainSheetTightness: params.mainSheet,
    genoaActive: params.genoaActive,
    genoaFurlScale: params.genoaFurlScale,
    genoaWingOnWing: params.genoaWingOnWing,
    genoaClewX: params.genoaClewLocal[0],
    genoaClewZ: params.genoaClewLocal[2],
    genoaSheetTightness: params.genoaSheet,
    genoaInhauler: params.genoaInhauler,
    spinActive: params.spinActive,
    spinType: params.spinType ?? 'none',
    spinOpenFrac: params.spinOpenFrac,
    spinClewX: params.spinClewLocal[0],
    spinClewZ: params.spinClewLocal[2],
    spinSheetTightness: params.spinSheet,
    spinIdealSheet: params.spinIdealSheet ?? 0.65,
    gsActive: params.gsActive ?? false,
    gsClewX: params.gsClewLocal ? params.gsClewLocal[0] : 0,
    gsClewZ: params.gsClewLocal ? params.gsClewLocal[2] : 0,
    gsSheetTightness: params.gsSheet ?? 0.5,
    gsLead: params.gsLead ?? 0.5,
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
  // 1. Marine Atmospheric Boundary Layer (MABL) Vertical Wind Shear over Water:
  // Logarithmic profile with Charnock sea-surface roughness z0, wave-chop displacement & near-water
  // wave trough modulation, plus marine Ekman veer. Combined with constant boat speed V_b, this
  // naturally twists apparent wind aft aloft (real wind twist requiring sail twist!).
  const shear = evaluateVerticalWindShear(
    y,
    ctx.twsMs,
    ctx.signedTwaRad,
    ctx.boatSpeedMs,
    {
      z0: ctx.waterZ0,
      waveAmpM: ctx.waterWaveAmpM,
      waveDispM: ctx.waterWaveDispM,
    },
    ctx.timeSec,
    x,
    z
  );
  // Only inject subtle micro-shimmer when variable wind is enabled; steady wind stays genuinely steady!
  const shimmerAmp = ctx.windVariability ? 0.022 : 0.0;
  const gust = shimmerAmp > 0 ? 1.0 + shimmerAmp * Math.sin(ctx.timeSec * 0.92 + y * 0.18 + z * 0.12) : 1.0;
  const vTw = shear.twsMs * gust;

  // Base true wind velocity vector (air moving TOWARD (-sin(twa), 0, +cos(twa)))
  // Plus induced boat headwind (+V_b along +Z aft)
  let vx = -vTw * Math.sin(shear.signedTwaRad);
  let vy = 0;
  let vz = vTw * Math.cos(shear.signedTwaRad) + ctx.boatSpeedMs;

  let shadowFactor = 0;
  let backwindFactor = 0;

  // 2. Mainsail 3D Downwind Wind Shadow (exact ray-vs-twisted-mainsail-segment projection!)
  // Trimming the mainsheet IN sweeps the mainsail across the wind -> blankets & collapses the spinnaker!
  // Easing the mainsheet OUT, reefing the main, dropping the main, extending the bowsprit,
  // or squaring the spinnaker pole aft moves the kite cleanly OUT of the wake shadow!
  if (sailKind !== 'main' && ctx.mainActive && y < ctx.mainTopY + 1.4 && y > 1.2) {
    const baseSpd = Math.hypot(vx, vz) || 1;
    const wDirX = vx / baseSpd;
    const wDirZ = vz / baseSpd;
    // Cross-wind perpendicular axis
    const pX = -wDirZ;
    const pZ = wDirX;

    // Exact mainsail horizontal chord segment P0 (mast) -> P1 (twisted leech) at height y
    const vM = clamp((y - 2.1) / Math.max(1.5, ctx.mainTopY - 2.1), 0, 1);
    const vFullM = lerp(ctx.mainReefCutV, 1.0, vM);
    const chordY = getFullMainChord(ctx.rigType, vFullM);
    const yawY = ctx.mainBoomAngleRad + ctx.leewardSign * ctx.mainTwistRad * Math.pow(vM, 1.15);

    const p0x = 0;
    const p0z = BOAT_DIMS.mastBaseZ;
    const p1x = Math.sin(yawY) * chordY;
    const p1z = BOAT_DIMS.mastBaseZ + Math.cos(yawY) * chordY;

    // Project mainsail segment [P0, P1] onto cross-wind axis and downwind axis
    const s0 = p0x * pX + p0z * pZ;
    const s1 = p1x * pX + p1z * pZ;
    const sMin = Math.min(s0, s1);
    const sMax = Math.max(s0, s1);
    const sPt = x * pX + z * pZ;

    // Interpolate closest point along segment in cross-wind projection to measure exact downstream distance
    const segCrossSpan = s1 - s0;
    const tSeg = Math.abs(segCrossSpan) > 1e-4 ? clamp((sPt - s0) / segCrossSpan, 0, 1) : 0.5;
    const hitX = p0x + (p1x - p0x) * tSeg;
    const hitZ = p0z + (p1z - p0z) * tSeg;
    const downDist = (x - hitX) * wDirX + (z - hitZ) * wDirZ;

    if (downDist > 0.25 && downDist < 14.0) {
      // Distance outside the mainsail's projected shadow band [sMin, sMax]
      const edgeDist = sPt < sMin ? sMin - sPt : sPt > sMax ? sPt - sMax : 0;
      // Turbulent wake spreads downstream (~12° half-angle); wider behind a broadside/over-trimmed main!
      const projSpan = Math.abs(sMax - sMin);
      const blockageBoost = clamp(projSpan / Math.max(0.8, chordY), 0.35, 1.0);
      const wakeMargin = 0.52 + downDist * 0.19;
      const lateralMask = edgeDist <= 0 ? 1.0 : Math.exp(-Math.pow(edgeDist / wakeMargin, 1.9));
      const distFade = clamp(1 - (downDist - 1.2) / 13.5, 0.25, 1.0) * clamp(downDist / 1.1, 0, 1);
      const heightMask = clamp((ctx.mainTopY + 0.9 - y) / 2.0, 0, 1);

      shadowFactor = clamp(lateralMask * distFade * heightMask * (0.62 + 0.36 * blockageBoost), 0, 0.92);

      // Slow wind sharply inside the mainsail's turbulent wake & inject gentle downwind eddies
      const wakeAtten = 1 - shadowFactor * 0.84;
      const eddyX = Math.sin(ctx.timeSec * 3.8 + y * 1.15 + z * 0.8) * shadowFactor * baseSpd * 0.09;
      const eddyY = Math.cos(ctx.timeSec * 3.1 + x * 1.3 + y * 0.85) * shadowFactor * baseSpd * 0.06;
      vx = vx * wakeAtten + eddyX;
      vy += eddyY;
      vz = vz * wakeAtten;

      // Continuity-driven mainsail leech outwash on deep runs (TWA > 130°):
      // Air blocked by a broadside mainsail does not vanish — it spills & accelerates laterally
      // around the leeward leech edge, deflecting flow outboard into the spinnaker's leeward shoulder!
      if (sailKind === 'spinnaker' && ctx.absTwaDeg > 130) {
        const runFactor = clamp((ctx.absTwaDeg - 130) / 38, 0, 1);
        const onLeeEdge = x * ctx.leewardSign > 0.35;
        if (onLeeEdge && edgeDist < wakeMargin * 2.2) {
          const edgeBell = Math.exp(-Math.pow((edgeDist - wakeMargin * 0.55) / (wakeMargin * 0.85), 2));
          const outwashSpd = baseSpd * 0.34 * runFactor * blockageBoost * distFade * heightMask * edgeBell;
          vx += ctx.leewardSign * outwashSpd;
        }
      }
    }

    // 2b. Reaching Mainsail -> Spinnaker Slot & Upwash Interaction (TWA 75°..132°):
    // When reaching with a spinnaker, an over-trimmed mainsail chokes the slot exit behind the kite leech,
    // slowing & deflecting exit airflow; a well-eased main keeps the slot open and adds clean upwash!
    if (sailKind === 'spinnaker' && ctx.absTwaDeg < 132 && shadowFactor < 0.35) {
      const idealBoomDeg = clamp((ctx.absTwaDeg - 36) * 0.72, 10, 74);
      const actualBoomDeg = (Math.abs(ctx.mainBoomAngleRad) * 180) / Math.PI;
      const mainOverTrim = clamp((idealBoomDeg - actualBoomDeg - 6) / 26, 0, 1);
      // Affects spinnaker leech/aft region near the slot (z > -4.5m)
      const slotProximity = clamp((z + 5.2) / 4.8, 0, 1) * clamp((ctx.mainTopY - y) / 3.0, 0, 1);
      if (mainOverTrim > 0.02 && slotProximity > 0.02) {
        const chokeAmt = mainOverTrim * slotProximity;
        // High-pressure stagnation ahead of an over-trimmed mainsail chokes the slot exit behind the kite leech!
        const slow = 1 - chokeAmt * 0.48;
        const deflRad = ctx.tackSign * degToRad(16 * chokeAmt);
        const cD = Math.cos(deflRad), sD = Math.sin(deflRad);
        const nvx = (vx * cD - vz * sD) * slow;
        const nvz = (vx * sD + vz * cD) * slow;
        vx = nvx;
        vz = nvz;
        shadowFactor = Math.max(shadowFactor, chokeAmt * 0.56);
      } else if (slotProximity > 0.05) {
        // Clean open mainsail induces favorable upwash (+3.5° lift, rotating AWA slightly aft ahead of mast!)
        const liftRad = ctx.tackSign * degToRad(3.5 * slotProximity);
        const cL = Math.cos(liftRad), sL = Math.sin(liftRad);
        const nvx = vx * cL - vz * sL;
        const nvz = vx * sL + vz * cL;
        vx = nvx;
        vz = nvz;
      }
    }
  }

  // 3. Genoa & Spinnaker Slot Interaction onto Mainsail (upwind & reaching!)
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
  } else if (
    sailKind === 'main' &&
    ctx.spinActive &&
    ctx.spinOpenFrac > 0.25 &&
    ctx.absTwaDeg < 130
  ) {
    // Over-sheeted reaching spinnaker (relative to actual AWA!) exhausts into leeward side of mainsail luff -> backwind!
    const forwardMask = clamp(1 - (z - BOAT_DIMS.mastBaseZ) / 3.4, 0, 1);
    if (forwardMask > 0.02) {
      const awaDeg = Math.abs(
        (Math.atan2(
          ctx.twsMs * Math.sin(ctx.signedTwaRad),
          ctx.twsMs * Math.cos(ctx.signedTwaRad) + ctx.boatSpeedMs
        ) *
          180) /
          Math.PI
      );
      const spinTrimLimit = clamp(0.92 - ((awaDeg - 44) / 86) * 0.42, 0.56, 0.93);
      const choke = clamp((ctx.spinSheetTightness - spinTrimLimit) * 4.2, 0, 1.2);
      const slotGap = Math.max(0, Math.abs(ctx.spinClewX) - Math.abs(x));
      const prox = clamp(1.55 - slotGap / 3.4, 0.2, 1) * forwardMask * ctx.spinOpenFrac;
      if (choke > 0.02 && prox > 0.02) {
        const deflectRad = -ctx.tackSign * degToRad(choke * 20.0) * prox;
        const cosD = Math.cos(deflectRad);
        const sinD = Math.sin(deflectRad);
        const nvx = vx * cosD - vz * sinD;
        const nvz = vx * sinD + vz * cosD;
        vx = nvx;
        vz = nvz;
        backwindFactor = clamp(choke * prox, 0, 1);
      }
    }
  }

  // 3b. Genoa Staysail (GS) inner-slot deflection onto the lower 75% of the Mainsail luff!
  // Measured relative to actual Apparent Wind Angle so a cleanly trimmed GS stays zero-backwind
  // while an over-trimmed or lead-forward GS visibly backwinds the lower mainsail!
  if (sailKind === 'main' && ctx.gsActive && ctx.absTwaDeg < 138 && y < ctx.mainTopY * 0.78) {
    const forwardMask = clamp(1 - (z - BOAT_DIMS.mastBaseZ) / 2.6, 0, 1);
    const awaDeg = Math.abs(
      (Math.atan2(
        ctx.twsMs * Math.sin(ctx.signedTwaRad),
        ctx.twsMs * Math.cos(ctx.signedTwaRad) + ctx.boatSpeedMs
      ) *
        180) /
        Math.PI
    );
    const idealGsSheet = clamp(0.88 - ((awaDeg - 32) / 90) * 0.65, 0.18, 0.88);
    const gsChoke = clamp(
      (ctx.gsSheetTightness - (idealGsSheet + 0.08)) * 4.2 + Math.max(0, ctx.gsLead - 0.65) * 1.4,
      0,
      1.2
    );
    if (forwardMask > 0.02 && gsChoke > 0.04) {
      const slotGap = Math.max(0, Math.abs(ctx.gsClewX) - Math.abs(x));
      const prox = clamp(1.35 - slotGap / 2.2, 0.25, 1.0) * forwardMask;
      const deflectRad = -ctx.tackSign * degToRad(gsChoke * 16.0) * prox;
      const cosD = Math.cos(deflectRad);
      const sinD = Math.sin(deflectRad);
      const nvx = vx * cosD - vz * sinD;
      const nvz = vx * sinD + vz * cosD;
      vx = nvx;
      vz = nvz;
      backwindFactor = Math.max(backwindFactor, clamp(gsChoke * prox, 0, 1));
    }
  }

  out.vx = vx;
  out.vy = vy;
  out.vz = vz;
  out.speed = Math.hypot(vx, vy, vz);
  out.shadowFactor = shadowFactor;
  out.backwindFactor = backwindFactor;
}
