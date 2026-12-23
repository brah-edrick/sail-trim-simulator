import {
  KNOTS_TO_MS,
  MS_TO_KNOTS,
  computeWaterBoundaryParams,
  evaluateVerticalWindShear,
  evaluateWindVariability,
} from './engine/windModel';
import {
  ASYM_CUTS,
  AppState,
  AsymCutId,
  ForesailType,
  GenoaAeroState,
  JIB_CUTS,
  JibCutId,
  KiteCutSpec,
  MainAeroState,
  MainReefLevel,
  PhysicsOutput,
  RigState,
  RigType,
  SYM_CUTS,
  SailDiagnostic,
  SpinnakerAeroState,
  StaysailAeroState,
  SymCutId,
  getSailCapabilities,
} from './types';

export const BOAT_DIMS = {
  bowZ: -5.65,
  sternZ: 5.45,
  maxBeamHalf: 1.82,
  deckY: 1.06,
  mastBaseZ: -0.75,
  mastBaseY: 1.15,
  mastHeight: 13.6,
  gooseneckT: 0.085,
  toppingLiftMastT: 0.62,
  boomLength: 4.55,
  boomSheetAttachT: 0.75,
  boomVangAttachT: 0.30,
  travelerZ: 2.68,
  travelerY: 0.98,
  travelerHalfSpan: 1.12,
  forestayDeckZ: -5.52,
  forestayDeckY: 1.32,
  bowspritLength: 1.95,
  jibTrackX: 1.18,
  jibTrackY: 1.08,
  jibTrackFwdZ: -1.15,
  jibTrackAftZ: 1.55,
  inhaulerX: 0.44,
  inhaulerY: 1.34,
  inhaulerZ: -0.20,
  outhaulerX: 1.76,
  outhaulerY: 1.09,
  outhaulerZ: 0.25,
  poleLength: 4.55,          // Fixed spinnaker pole length (~0.95 × J of 4.77m foredeck)
  whiskerPoleLength: 4.35,   // Fixed whisker pole length (~0.91 × J of 4.77m foredeck)
  whiskerPoleInboardY: 2.60, // Mast ring height for whisker pole
  poleTrackMinY: 2.05,
  poleTrackMaxY: 4.45,
  twingDeckX: 1.72,
  twingDeckY: 1.06,
  twingDeckZ: 0.85,
  sternBlockX: 1.62,
  sternBlockY: 0.98,
  sternBlockZ: 5.10,
  shroudChainplateX: 1.68,
  shroudChainplateY: 1.06,
  shroudChainplateZOffset: 0.55,
  spreaders: [
    { t: 0.34, span: 1.52, sweep: 0.34, yLift: 0.14 },
    { t: 0.65, span: 1.15, sweep: 0.26, yLift: 0.14 },
  ],
} as const;

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Fraction of the full unreefed mainsail luff chopped off the bottom & bundled onto the boom.
 * Real slab reefing removes the lower panels rather than scaling the sail down!
 */
export function getMainReefCutV(reefLevel: MainReefLevel): number {
  if (reefLevel === 1) return 0.18;
  if (reefLevel === 2) return 0.36;
  if (reefLevel === 3) return 0.54;
  return 0.0;
}

/**
 * Exact horizontal chord (meters) of the FULL unreefed mainsail at full-luff fraction vFull in [0, 1].
 * Reefing slices this exact curve at vFull in [reefCutV, 1.0], keeping the headboard, upper roach,
 * upper battens, and upper draft stripes at their true unscaled physical dimensions!
 */
export function getFullMainChord(rigType: RigType, vFull: number): number {
  const v = clamp(vFull, 0, 1);
  const fullFoot = BOAT_DIMS.boomLength * 0.96;
  const rigRoachScale = rigType === 'fractional' ? 1.25 : 0.82;
  const roach = 0.52 * rigRoachScale * Math.sin(Math.PI * Math.pow(v, 0.85));
  return Math.max(0.28, fullFoot * (1 - 0.84 * v) + roach);
}

export function getMainClewT(outhaul: number, footScale = 1): number {
  return (0.98 - (1 - clamp(outhaul, 0, 1)) * 0.085) * clamp(footScale, 0.48, 1);
}

/**
 * Computes the maximum azimuth angle (radians from aft +Z toward leeward)
 * before hitting the leeward shrouds or swept-back spreaders at height `y`.
 */
export function getRigBarrierAzimuthRad(rig: RigState, y: number, mastZAtY: number): number {
  const sp0 = BOAT_DIMS.spreaders[0];
  const sp1 = BOAT_DIMS.spreaders[1];

  const p0x = BOAT_DIMS.shroudChainplateX;
  const p0y = BOAT_DIMS.shroudChainplateY;
  const p0z = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;

  const r0 = getMastPoint(rig, sp0.t);
  const p1x = sp0.span;
  const p1y = r0[1] + sp0.yLift;
  const p1z = r0[2] + sp0.sweep;

  const r1 = getMastPoint(rig, sp1.t);
  const p2x = sp1.span;
  const p2y = r1[1] + sp1.yLift;
  const p2z = r1[2] + sp1.sweep;

  const topT = Math.min(0.97, rig.forestayMastT + 0.02);
  const rTop = getMastPoint(rig, topT);
  const p3x = 0.06;
  const p3y = rTop[1];
  const p3z = rTop[2];

  // Above shroud attachment there are no shrouds; still prevent sail folding forward of mast
  if (y >= p3y) {
    return degToRad(84);
  }

  // Piecewise linear cap shroud position (sx, sz) at height y
  let capX: number;
  let capZ: number;
  if (y <= p1y) {
    const f = clamp((y - p0y) / Math.max(0.01, p1y - p0y), 0, 1);
    capX = lerp(p0x, p1x, f);
    capZ = lerp(p0z, p1z, f);
  } else if (y <= p2y) {
    const f = clamp((y - p1y) / Math.max(0.01, p2y - p1y), 0, 1);
    capX = lerp(p1x, p2x, f);
    capZ = lerp(p1z, p2z, f);
  } else {
    const f = clamp((y - p2y) / Math.max(0.01, p3y - p2y), 0, 1);
    capX = lerp(p2x, p3x, f);
    capZ = lerp(p2z, p3z, f);
  }

  // Cap shroud azimuth from mast centerline at height y
  let minAz = Math.atan2(Math.max(0.05, capX), Math.max(0.04, capZ - mastZAtY));

  // Lower shroud runs from chainplate (p0) to lower spreader root (r0)
  if (y <= r0[1] && r0[1] > p0y + 0.05) {
    const fLow = clamp((y - p0y) / (r0[1] - p0y), 0, 1);
    const lowX = lerp(p0x, 0.06, fLow);
    const lowZ = lerp(p0z, r0[2], fLow);
    if (lowX > 0.14) {
      const lowAz = Math.atan2(lowX, Math.max(0.04, lowZ - mastZAtY));
      minAz = Math.min(minAz, lowAz);
    }
  }

  // Smoothly blend toward 74 deg near the very top cap shroud attachment where cap shroud meets mast
  if (y > p2y) {
    const topBlend = clamp((y - p2y) / Math.max(0.1, p3y - p2y), 0, 1);
    minAz = lerp(minAz, Math.max(minAz, degToRad(74)), Math.pow(topBlend, 1.8));
  }

  return clamp(minAz, degToRad(48), degToRad(84));
}

/**
 * Maximum physical boom angle (degrees from centerline) before contacting the leeward shrouds.
 */
export function getMaxBoomAngleDeg(rig: RigState): number {
  const gn = getMastPoint(rig, BOAT_DIMS.gooseneckT);
  const barrierRad = getRigBarrierAzimuthRad(rig, gn[1] + 0.12, gn[2]);
  // Leave ~5 deg physical margin for boom half-width + shroud clearance
  return clamp(radToDeg(barrierRad) - 5.0, 52, 72);
}

/**
 * Prevents any mainsail vertex (x, y, z) from passing through either port or starboard
 * shrouds, swept spreaders, or the centerline backstay.
 */
export function clampMainVertexToRig(
  rig: RigState,
  x: number,
  y: number,
  z: number,
  mastZAtY: number,
  _leewardSign: number,
  u: number
): [number, number, number] {
  if (u <= 0.005) return [x, y, z];

  let outX = x;
  let outZ = z;

  // 1. Bilateral Shroud & Swept Spreader Barrier (protects both port & starboard rigging)
  const sideSign = outX >= 0 ? 1 : -1;
  const px = Math.abs(outX);
  const pz = outZ - mastZAtY;
  const r = Math.hypot(px, pz);

  if (r > 0.12 && px > 0.01) {
    const barrierAz = getRigBarrierAzimuthRad(rig, y, mastZAtY);
    // Physical clearance (~9.5cm) tapered smoothly at luff
    const clearanceM = 0.095 * Math.min(1, u * 4);
    const clearanceRad = Math.min(0.24, clearanceM / Math.max(0.28, r));
    const maxAz = Math.max(0.2, barrierAz - clearanceRad);
    const curAz = Math.atan2(px, pz);
    if (curAz > maxAz) {
      outX = sideSign * r * Math.sin(maxAz);
      outZ = mastZAtY + r * Math.cos(maxAz);
    }
  }

  // 2. Backstay Clearance (smooth C∞ curve keeps upper roach & leech clear of backstay wire with zero crossover snap!)
  const mastHead = getMastPoint(rig, 1.0);
  const splitY = 2.35;
  const splitZ = BOAT_DIMS.sternZ - 0.12;
  if (y > splitY && y < mastHead[1]) {
    const f = clamp((y - splitY) / Math.max(0.1, mastHead[1] - splitY), 0, 1);
    const backstayZ = lerp(splitZ, mastHead[2] + 0.06, f);
    const maxZ = backstayZ - 0.08 + 5.2 * outX * outX;
    if (outZ > maxZ) {
      outZ = maxZ;
    }
  }

  return [outX, y, outZ];
}

/**
 * Ensures no spinnaker vertex (especially along the foot and lower body) can pass through
 * the foretriangle (between the forestay and the mast) or dip below deck level.
 * Uses a smooth parabolic keep-out envelope ahead of the forestay so the foot and cloth
 * wrap cleanly in front of the forestay while leaving wide windward/leeward corners free.
 */
export function clampSpinVertexOutOfForetriangle(
  rig: RigState,
  x: number,
  y: number,
  z: number,
  leewardSign: number,
  v: number
): [number, number, number] {
  const forestayTop = getMastPoint(rig, rig.forestayMastT);
  const deckY = BOAT_DIMS.forestayDeckY;

  let fx: number;
  let fz: number;

  if (y <= forestayTop[1]) {
    const stayT = clamp((y - deckY) / Math.max(0.1, forestayTop[1] - deckY), 0, 1);
    const stayPt = getForestayPoint(rig, stayT, leewardSign);
    fx = stayPt[0];
    fz = stayPt[2];
  } else {
    // Above fractional forestay hounds: stay cleanly forward of the mast
    const mastT = clamp((y - rig.mastBaseY) / rig.mastHeight, 0, 1);
    const mastPt = getMastPoint(rig, mastT);
    fx = mastPt[0];
    fz = mastPt[2];
  }

  // Smoothly taper forward clearance near the very head (v -> 1) where the halyard attaches
  const headFade = 1 - 0.5 * Math.pow(clamp(v, 0, 1), 3);
  const minClearance = 0.28 * headFade;
  const dx = x - fx;

  // Foretriangle keep-out: the foretriangle is the narrow centerline plane between forestay & mast.
  // At dx = 0 (forestay), z MUST stay strictly forward of (fz - minClearance).
  // Outside the narrow foretriangle (|dx| >= 1.2m, along the leeward side decks & cockpit), opens freely
  // past the transom so hard-sheeted spinnaker clews & leeches are NEVER slammed forward!
  const zLimit = fz - minClearance + 6.5 * dx * dx;
  const outZ = z > zLimit ? zLimit : z;

  // Also keep spinnaker foot clear above the foredeck/bowsprit
  const minDeckClearY = deckY + 0.14;
  const outY = outZ > BOAT_DIMS.bowZ - 0.3 && Math.abs(x) < 1.5 && y < minDeckClearY ? minDeckClearY : y;

  return [x, outY, outZ];
}

export function wrapAngleRad(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Evaluate a point along the bent & raked mast for parameter t in [0, 1].
 * Uses true Euler-Bernoulli stayed-beam deflection:
 * - Pinned at deck step (s = 0).
 * - Forestay anchors the hounds at s = forestayMastT (0.83 fractional, 0.985 masthead):
 *   pulling the backstay pulls the hounds slightly AFT (+houndPullAft, tensioning the headstay!)
 *   while forcing the mid-mast below the hounds to bow FORWARD (-mastBend, peaking at s ≈ 0.58 * hounds).
 * - Above the hounds, the crane continues C1-smoothly aft under backstay load (no kink, no fake whole-mast rake!).
 * Positive mastRakeRad tilts the entire mast statically AFT (+Z).
 */
export function getMastPoint(rig: RigState, t: number): [number, number, number] {
  const s = clamp(t, 0, 1);
  const h = s * rig.mastHeight;
  const hf = clamp(rig.forestayMastT, 0.65, 0.995);
  const B = rig.mastBend;
  const pullAft = rig.houndPullAft ?? 0;

  // Exact cubic beam bow between deck (u=0) and forestay hounds (u=1):
  // (3*sqrt(3)/2) * u * (1 - u^2) peaks at exactly 1.0 at u = 1/sqrt(3) (~0.577) and returns cleanly to 0 at hounds!
  let zBend: number;
  if (s <= hf) {
    const u = s / hf;
    const bowProfile = 2.5980762 * u * (1 - u * u);
    zBend = -B * bowProfile + pullAft * u;
  } else {
    // Above the fractional hounds: C1-continuous tangent from below + smooth cantilever crane curvature aft!
    const slopeAtHounds = (5.1961524 * B + pullAft) / hf;
    const w = (s - hf) / Math.max(0.01, 1 - hf);
    const craneCurve = B * 0.16 * (1.5 * w * w - 0.5 * w * w * w);
    zBend = pullAft + slopeAtHounds * (s - hf) + craneCurve;
  }

  // Arc-length conservation: bending a fixed-length spar drops its vertical height slightly
  const yBendDrop = ((1.2 * B * B) / Math.max(4, rig.mastHeight)) * s;
  const zRake = h * Math.sin(rig.mastRakeRad);
  const yRake = h * Math.cos(rig.mastRakeRad) - yBendDrop;
  return [0, rig.mastBaseY + yRake, rig.mastBaseZ + zRake + zBend];
}

/**
 * Evaluate a point along the forestay (from deck tack t=0 to mast hound t=1) including sag.
 */
export function getForestayPoint(
  rig: RigState,
  t: number,
  leewardSign: number
): [number, number, number] {
  const s = clamp(t, 0, 1);
  const top = getMastPoint(rig, rig.forestayMastT);
  const x0 = 0;
  const y0 = BOAT_DIMS.forestayDeckY;
  const z0 = BOAT_DIMS.forestayDeckZ;

  const sagCurve = Math.sin(Math.PI * s);
  const x = lerp(x0, top[0], s) + leewardSign * rig.forestaySag * sagCurve;
  const y = lerp(y0, top[1], s) - rig.forestaySag * 0.12 * sagCurve;
  const z = lerp(z0, top[2], s) + rig.forestaySag * 0.35 * sagCurve;
  return [x, y, z];
}

/**
 * Evaluate a point along the inner Genoa Staysail (GS) luff cable (t in [0, 1]).
 * Tack sits cleanly aft of the forestay (~40% toward mast); head attaches below forestay hounds.
 */
export function getStaysailStayPoint(
  rig: RigState,
  t: number,
  leewardSign: number
): [number, number, number] {
  const s = clamp(t, 0, 1);
  const tackY = BOAT_DIMS.deckY + 0.14;
  const tackZ = -3.45;
  const stayMastT = rig.rigType === 'fractional' ? 0.72 : 0.78;
  const top = getMastPoint(rig, stayMastT);
  const sag = rig.forestaySag * 0.52 * Math.sin(Math.PI * s);
  return [
    lerp(0, top[0], s) + leewardSign * sag * 0.85,
    lerp(tackY, top[1], s),
    lerp(tackZ, top[2], s) + sag * 0.25,
  ];
}

export interface IdealTrimOptions {
  mainUp?: boolean;
  mainReef?: MainReefLevel;
  staysailUp?: boolean;
  wingOnWing?: boolean;
  jibCut?: JibCutId;
  asymCut?: AsymCutId;
  symCut?: SymCutId;
  furlAmount?: number;
  snufferSock?: number;
}

/**
 * Shared razor-edge ideal spinnaker sheet trim curve (0..1) for a given kite type,
 * apparent wind angle (AWA), and cut mid-girth ratio (SMG).
 * Calibrated to real racing trim ("ease until upper luff just starts to curl, then trim back in"):
 * - Ideal sits ~5–7% above initial luff curl and ~10–14% above full collapse across ALL reaches & runs!
 * - Reacher cuts (A1/A3, S1/S3, lower SMG) trim slightly tighter than deep runner cuts (A2/A4, S2/S4).
 */
export function computeIdealSpinSheet(
  spinType: 'asym' | 'sym' | 'asym_pole',
  absAwaDeg: number,
  cutSmgRatio = 0.92
): number {
  const cutBias = (0.94 - cutSmgRatio) * 0.10;
  if (spinType === 'sym') {
    const t = clamp((absAwaDeg - 54) / 110, 0, 1);
    return clamp(lerp(0.84, 0.30, Math.pow(t, 0.84)) + cutBias, 0.29, 0.88);
  }
  if (spinType === 'asym_pole') {
    const t = clamp((absAwaDeg - 52) / 98, 0, 1);
    return clamp(lerp(0.87, 0.42, Math.pow(t, 0.96)) + cutBias, 0.36, 0.89);
  }
  // Free-flying Asym on bowsprit/stemhead: eases boldly forward on broad reaches so the luff stays
  // projected right on the razor's edge of curl (~4-6% above upper-luff curl, ~8-12% above full collapse)!
  const t = clamp((absAwaDeg - 48) / 76, 0, 1);
  return clamp(lerp(0.85, 0.41, Math.pow(t, 0.98)) + cutBias, 0.35, 0.89);
}

/**
 * Predicts steady sailed boat speed (knots) for a given rig, sail plan, reef/cut/GS config,
 * TWA, and TWS so BOTH `computeIdealTrim` and `solvePhysics`'s preliminary apparent-wind pass
 * agree closely with the final solved speed & AWA (eliminating 12–16° AWA drift on fast reaches!).
 */
function estimateSailedSpeedKnots(
  caps: ReturnType<typeof getSailCapabilities>,
  rigType: RigType,
  bowsprit: boolean,
  wingOnWingActive: boolean,
  absTwaDeg: number,
  tws: number,
  opts: IdealTrimOptions = {}
): number {
  const polarBase = computePolarBase(caps, rigType, bowsprit, wingOnWingActive, absTwaDeg, tws);
  const inIronsFactor = smoothstep(14, 34, absTwaDeg);

  const reefCutV = getMainReefCutV(opts.mainReef ?? 0);
  const fullFoot = getFullMainChord(rigType, 0);
  const reefFoot = getFullMainChord(rigType, reefCutV);
  const mainAreaMult = caps.hasMain ? (1 - reefCutV) * clamp(reefFoot / fullFoot, 0.48, 1.0) : 0;

  const jibSpec = JIB_CUTS[opts.jibCut ?? 'J2'];
  const furlScale = 1 - clamp(opts.furlAmount ?? 0, 0, 1) * 0.94;
  const genoaAreaMult = caps.hasGenoa ? Math.pow(furlScale, 1.15) * jibSpec.areaScale : 0;

  const spinSpec =
    caps.spinnaker === 'sym'
      ? SYM_CUTS[opts.symCut ?? 'S2']
      : ASYM_CUTS[opts.asymCut ?? 'A2'];
  const spinOpenFrac = caps.spinnaker !== 'none' ? clamp(1 - (opts.snufferSock ?? 0), 0, 1) : 0;
  const spinAreaMult = caps.spinnaker !== 'none' ? spinOpenFrac * spinSpec.areaScale : 0;

  const staysailActive = Boolean(opts.staysailUp) && (caps.hasGenoa || caps.spinnaker !== 'none');
  const gsAreaMult = staysailActive ? 0.34 : 0;

  // Quick AWS check for GS viability threshold (~7.5 kt)
  const roughAws = computeApparentWind(tws, degToRad(absTwaDeg), polarBase * inIronsFactor).aws;
  const totalCanvasFactor = clamp(
    mainAreaMult * 0.58 +
      genoaAreaMult * 0.48 +
      spinAreaMult * 0.65 +
      (roughAws >= 7.5 ? gsAreaMult * 0.32 : 0),
    0.05,
    1.28
  );
  const gsWindViable = clamp((roughAws - 7.2) / 3.2, 0, 1);
  const gsSpeedBoost = staysailActive
    ? absTwaDeg >= 52 && absTwaDeg <= 142
      ? lerp(0.965, 1 + 0.068 * 0.94, gsWindViable)
      : 0.96
    : 1.0;
  const heavyAirReefBonus =
    tws > 20 ? clamp(1 + (tws - 20) * 0.025 * ((opts.mainReef ?? 0) > 0 ? 1 : -0.4), 0.85, 1.15) : 1;

  // Assume well-trimmed sails (~0.94 efficiency) for speed prediction
  const estEff = 0.94;
  const speedEffMultiplier =
    (0.42 + 0.58 * estEff) *
    clamp(0.45 + 0.55 * totalCanvasFactor, 0.15, 1.14) *
    heavyAirReefBonus *
    gsSpeedBoost;
  return Math.max(0.2, polarBase * inIronsFactor * speedEffMultiplier);
}

/**
 * Generate ideal baseline trim settings for a given rig, sail combo, unsigned TWA, and TWS.
 * Computes the TRUE Apparent Wind Angle (AWA) & Speed (AWS) from the full sail-plan polar first,
 * so every sail (Main, Genoa, Spinnaker, GS) is trimmed accurately to the real apparent wind!
 */
export function computeIdealTrim(
  rigType: RigType,
  foresail: ForesailType,
  bowsprit: boolean,
  absTwaDeg: number,
  twsKnots: number,
  opts: IdealTrimOptions = {}
): {
  main: AppState['main'];
  genoa: AppState['genoa'];
  spinnaker: AppState['spinnaker'];
  staysail: AppState['staysail'];
} {
  // 1. Estimate true Apparent Wind (AWA & AWS) for this exact rig, sail combo, cut & GS!
  const hasMain = opts.mainUp ?? true;
  const caps = {
    hasMain,
    hasGenoa: foresail === 'genoa',
    spinnaker: (foresail === 'asym' || foresail === 'sym' || foresail === 'asym_pole' ? foresail : 'none') as
      | 'none'
      | 'asym'
      | 'sym'
      | 'asym_pole',
    canTack: true,
    canGybe: true,
    minTwaDeg: 35,
    maxTwaDeg: 178,
    validPointsOfSail: [],
  };
  const wingOnWingActive = Boolean(opts.wingOnWing) && hasMain && caps.hasGenoa && absTwaDeg >= 140;
  const estSpeed = estimateSailedSpeedKnots(caps, rigType, bowsprit, wingOnWingActive, absTwaDeg, twsKnots, opts);
  const awEst = computeApparentWind(twsKnots, degToRad(absTwaDeg), estSpeed);
  const absAwaDeg = awEst.absAwaDeg;
  const awsKnots = awEst.aws;

  const windFactor = clamp((awsKnots - 7) / 20, 0, 1);
  const awaUpwind = clamp(1 - (absAwaDeg - 28) / 96, 0, 1);
  const reaching = clamp(1 - Math.abs(absAwaDeg - 72) / 48, 0, 1);

  // 2. Mainsail: Trim boom directly to REAL mid-sail Apparent Wind Angle (accounting for vertical MABL wind shear
  //    which pulls mid-height AWA ~3° forward of 10m reference AWA!), keeping local AoA centered in the
  //    laminar attached window (~16–23°) with zero unintended luffing or stalling!
  const estMaxBoomDeg = 65.8;
  const isMainDrag = absAwaDeg > 116;
  const idealMainAoa = isMainDrag ? 70 : lerp(19.0, 24.5, clamp((absAwaDeg - 28) / 72, 0, 1));

  const mainCunningham = clamp(windFactor * 0.62 * (0.35 + 0.65 * awaUpwind), 0.04, 0.85);
  const mainHalyard = clamp(0.76 + windFactor * 0.20, 0.74, 0.96);
  const outhaul = clamp(
    awaUpwind > 0.65 ? 0.62 + windFactor * 0.32 : lerp(0.36, 0.66, windFactor),
    0.26,
    0.95
  );
  const boomVang = clamp(
    absAwaDeg < 44
      ? 0.24 + windFactor * 0.46
      : lerp(0.74, 0.86, clamp((absAwaDeg - 44) / 85, 0, 1)) * (0.88 + 0.12 * windFactor),
    0.20,
    0.88
  );
  const leechLine = 0.44;
  const backstay = clamp(
    awaUpwind * ((rigType === 'masthead' ? 0.38 : 0.26) + windFactor * 0.52) + (1 - awaUpwind) * 0.12,
    0.08,
    0.90
  );
  const mastRake = rigType === 'fractional' ? 0.15 : 0.06;

  const traveler =
    absAwaDeg < 38
      ? lerp(0.45, 0.0, windFactor)
      : absAwaDeg < 58
        ? lerp(-0.15, -0.75, (absAwaDeg - 38) / 20)
        : -0.95;

  // 2-step exact inversion against solveMainsail's real boomAngle + twistDeg formulas
  const backstayTwistBonus = rigType === 'fractional' ? 5.5 : 1.5;
  const kA = estMaxBoomDeg - 1.5 + traveler * 11.5 * 0.65;
  let mainSheet = 0.5;
  for (let pass = 0; pass < 2; pass++) {
    const estBoom = clamp(
      lerp(estMaxBoomDeg, 1.5, mainSheet) - traveler * 11.5 * (0.35 + 0.65 * mainSheet),
      -4.0,
      estMaxBoomDeg
    );
    const estLeechPull = clamp(mainSheet * (1 - clamp((estBoom - 18) / 55, 0, 0.72)) + boomVang * 0.82, 0, 1.1);
    const estMainTwist = clamp(
      4.5 + (1 - clamp(estLeechPull, 0, 1)) * 28 + mainCunningham * 4.5 + backstay * backstayTwistBonus - boomVang * 5.0,
      3,
      38
    );
    const targetBoomDeg = isMainDrag
      ? estMaxBoomDeg - 1.5
      : clamp(absAwaDeg - idealMainAoa - estMainTwist * 0.48, 5.5, estMaxBoomDeg - 2.0);
    mainSheet = clamp((estMaxBoomDeg - traveler * 11.5 * 0.35 - targetBoomDeg) / Math.max(10, kA), 0.04, 0.92);
  }

  // 3. Genoa: Trim sheeting angle directly to Apparent Wind Angle!
  const useInhauler = absAwaDeg <= 38;
  const inhauler = useInhauler ? clamp(lerp(0.50, 0.20, windFactor), 0.12, 0.65) : 0;
  const useOuthauler = absAwaDeg >= 52 && absTwaDeg <= 148;
  const outhauler = useOuthauler ? clamp(0.45 + clamp((absAwaDeg - 52) / 55, 0, 1) * 0.48, 0.25, 0.94) : 0;
  const jibCar = clamp(lerp(0.56, 0.38, windFactor) + reaching * 0.06, 0.28, 0.70);
  const idealJibAoa = absAwaDeg > 115 ? 60 : lerp(17, 24, clamp((absAwaDeg - 26) / 75, 0, 1));
  const estJibTwist = 12 + (0.5 - jibCar) * 16;
  const targetJibDeg = clamp(absAwaDeg - idealJibAoa - estJibTwist * 0.45, 7.5, 62);
  const estCarZ = lerp(BOAT_DIMS.jibTrackAftZ, BOAT_DIMS.jibTrackFwdZ, jibCar);
  let estLeadX: number = BOAT_DIMS.jibTrackX;
  let estLeadZ: number = estCarZ;
  if (useInhauler && inhauler > 0.01) {
    estLeadX = lerp(estLeadX, BOAT_DIMS.inhaulerX, inhauler * 0.85);
    estLeadZ = lerp(estLeadZ, BOAT_DIMS.inhaulerZ, inhauler * 0.85 * 0.35);
  }
  if (useOuthauler && outhauler > 0.01) {
    estLeadX = lerp(estLeadX, BOAT_DIMS.outhaulerX, outhauler * 0.92);
    estLeadZ = lerp(estLeadZ, BOAT_DIMS.outhaulerZ, outhauler * 0.92 * 0.25);
  }
  const estMinJibDeg = clamp(
    radToDeg(Math.atan2(Math.abs(estLeadX), Math.max(0.5, estLeadZ - BOAT_DIMS.forestayDeckZ))),
    3.8,
    28
  );
  const estMaxJibDeg = clamp(62 + (useOuthauler ? outhauler * 16 : 0), estMinJibDeg + 20, 78);
  const rawEaseFrac = clamp((targetJibDeg - estMinJibDeg) / Math.max(10, estMaxJibDeg - estMinJibDeg), 0.04, 0.94);
  const jibSheet = clamp(1 - Math.pow(rawEaseFrac, 1 / 1.28), 0.06, 0.94);
  const jibCunningham = clamp(windFactor * 0.52, 0.05, 0.75);
  const jibHalyard = clamp(0.76 + windFactor * 0.20, 0.74, 0.96);

  // 4. Spinnaker: Trim sheet & guy right to the razor's edge of luff curl for this exact AWA & cut
  //    ("ease until it curls, then trim back in 2 inches") so easing 5–7% curls the upper luff
  //    and easing 10–14% dumps the kite into full thrashing collapse!
  const spinTwaNorm = clamp((absTwaDeg - 88) / 86, 0, 1);
  const spinGuy =
    foresail === 'sym'
      ? clamp(lerp(0.04, 0.90, Math.pow(spinTwaNorm, 1.85)), 0.04, 0.92)
      : foresail === 'asym_pole'
        ? clamp(lerp(0.03, 0.88, Math.pow(spinTwaNorm, 1.45)), 0.03, 0.90)
        : 0.5;
  const activeSpinCut =
    foresail === 'sym'
      ? SYM_CUTS[opts.symCut ?? 'S2']
      : ASYM_CUTS[opts.asymCut ?? 'A2'];
  const spinSheet =
    foresail === 'sym' || foresail === 'asym' || foresail === 'asym_pole'
      ? computeIdealSpinSheet(foresail, absAwaDeg, activeSpinCut.smgRatio)
      : 0.65;
  const spinTackLine =
    foresail === 'asym'
      ? clamp(lerp(0.98, bowsprit ? 0.24 : 0.14, Math.pow(spinTwaNorm, 0.85)), 0.14, 0.98)
      : clamp(lerp(0.98, 0.55, spinTwaNorm), 0.45, 0.98);
  const spinHalyard = clamp(lerp(0.98, 0.89, spinTwaNorm), 0.86, 0.98);
  const spinTwingSheet =
    foresail === 'sym'
      ? clamp(lerp(0.32, 0.72, spinTwaNorm) + windFactor * 0.12, 0.24, 0.86)
      : foresail === 'asym_pole'
        ? clamp(lerp(0.38, 0.68, spinTwaNorm) + windFactor * 0.12, 0.26, 0.84)
        : clamp(lerp(0.24, 0.66, spinTwaNorm) + windFactor * 0.14, 0.14, 0.84);
  const spinTwingGuy = clamp(0.62 + spinTwaNorm * 0.30, 0.52, 0.95);
  const poleToppingLift =
    foresail === 'sym'
      ? clamp(lerp(0.50, 0.74, spinTwaNorm), 0.44, 0.80)
      : clamp(lerp(0.40, 0.64, spinTwaNorm), 0.34, 0.72);
  const poleDownhaul =
    foresail === 'sym'
      ? clamp(lerp(0.36, 0.56, spinTwaNorm) + windFactor * 0.14, 0.28, 0.82)
      : 0.4;
  const poleCar = clamp(lerp(0.38, 0.64, spinTwaNorm), 0.32, 0.72);

  // 5. Genoa Staysail (GS): Exact closed-form inversion of solveStaysail's footAngle(s) + 0.5*twistDeg(s)
  //    against REAL apparent wind angle so GS stays attached & parallel in the slot without luffing or backwinding!
  const gsLead = clamp(lerp(0.48, 0.36, windFactor), 0.30, 0.54);
  const idealGsAoa = lerp(18.5, 22.5, clamp((absAwaDeg - 35) / 60, 0, 1));
  const targetGsMidChord = clamp(absAwaDeg - idealGsAoa, 14, 62);
  const estGsLeadZ = lerp(2.25, 0.85, gsLead);
  const estGsMinDeg = clamp(
    radToDeg(Math.atan2(BOAT_DIMS.jibTrackX + 0.24, Math.max(0.5, estGsLeadZ - -3.45))),
    8,
    28
  );
  // solveStaysail: midChord(s) = (64 - (64 - estGsMinDeg)*s) + 0.5*(22 - 16*s + (0.5 - gsLead)*14)
  const gsMidAtZero = 64 + 11 + (0.5 - gsLead) * 7;
  const gsMidSlope = 64 - estGsMinDeg + 8;
  const gsSheet = clamp((gsMidAtZero - targetGsMidChord) / Math.max(12, gsMidSlope), 0.12, 0.92);

  return {
    main: {
      mainSheet,
      traveler,
      mainCunningham,
      mainHalyard,
      outhaul,
      boomVang,
      leechLine,
      backstay,
      mastRake,
    },
    genoa: {
      jibSheet,
      jibCunningham,
      jibHalyard,
      jibCar,
      furlAmount: 0,
      useInhauler,
      inhauler,
      useOuthauler,
      outhauler,
    },
    spinnaker: {
      spinSheet,
      spinGuy,
      spinTackLine,
      spinHalyard,
      useSnufferSock: false,
      snufferSock: 0,
      spinTwingSheet,
      spinTwingGuy,
      poleToppingLift,
      poleDownhaul,
      poleCar,
    },
    staysail: {
      gsSheet,
      gsHalyard: clamp(0.76 + windFactor * 0.20, 0.74, 0.96),
      gsLead,
    },
  };
}

export function createInitialState(): AppState {
  const rigType: RigType = 'fractional';
  const foresail: ForesailType = 'genoa';
  const bowsprit = true;
  const initialTwa = 45;
  const initialTws = 14;
  const ideal = computeIdealTrim(rigType, foresail, bowsprit, Math.abs(initialTwa), initialTws);
  return {
    rigType,
    kiteHoist: 'masthead',
    bowsprit,
    mainUp: true,
    mainReef: 0,
    foresail,
    staysailUp: false,
    jibCut: 'J2',
    asymCut: 'A2',
    symCut: 'S2',
    wingOnWing: false,
    twsKnots: initialTws,
    signedTwaDeg: initialTwa,
    windVariability: false,
    autoTrim: false,
    boatHeadingRad: 0,
    boatPosX: 0,
    boatPosZ: 0,
    steerInput: 0,
    worldWindFromRad: degToRad(initialTwa),
    main: ideal.main,
    genoa: ideal.genoa,
    spinnaker: ideal.spinnaker,
    staysail: ideal.staysail,
    toggles: {
      stripes: true,
      telltales: true,
      lines: true,
      pressure: false,
      wireframe: false,
      flow: false,
      compass: true,
      darkMode: false,
    },
    collapsedPanels: {
      main: false,
      genoa: false,
      spinnaker: false,
      staysail: false,
    },
    highlightedLine: null,
    maneuver: {
      active: false,
      type: null,
      progress: 0,
      duration: 4.2,
      startHeadingRad: 0,
      targetHeadingRad: 0,
      worldWindFromRad: degToRad(initialTwa),
      startTwaDeg: initialTwa,
      targetTwaDeg: -initialTwa,
    },
  };
}

/**
 * Full aerodynamic & geometric solver called every frame.
 */
export function solvePhysics(state: AppState, timeSec: number): PhysicsOutput {
  const caps = getSailCapabilities(state);
  const varWind = evaluateWindVariability(
    state.twsKnots,
    state.signedTwaDeg,
    state.windVariability,
    timeSec,
    state.maneuver.active,
    state.boatPosX,
    state.boatPosZ,
    state.worldWindFromRad
  );
  const effectiveSignedTwaDeg = varWind.effectiveSignedTwaDeg;
  const signedTwaRad = degToRad(effectiveSignedTwaDeg);
  const absTwaDeg = Math.abs(effectiveSignedTwaDeg);
  const tackSign: 1 | -1 = effectiveSignedTwaDeg >= 0 ? 1 : -1;
  const leewardSign: 1 | -1 = tackSign === 1 ? -1 : 1;

  const wingOnWingActive =
    state.wingOnWing && caps.hasMain && caps.hasGenoa && absTwaDeg >= 140;

  // 1. Preliminary polar & Apparent Wind (driven by live effective TWS/TWA including gusts & shifts!)
  const tws = varWind.effectiveTwsKnots;
  const polarBase = computePolarBase(caps, state.rigType, state.bowsprit, wingOnWingActive, absTwaDeg, tws);
  const inIronsFactor = smoothstep(14, 34, absTwaDeg);
  const prelimSpeed = estimateSailedSpeedKnots(caps, state.rigType, state.bowsprit, wingOnWingActive, absTwaDeg, tws, {
    mainUp: state.mainUp,
    mainReef: state.mainReef,
    staysailUp: state.staysailUp,
    wingOnWing: wingOnWingActive,
    jibCut: state.jibCut,
    asymCut: state.asymCut,
    symCut: state.symCut,
    furlAmount: state.genoa.furlAmount,
    snufferSock: state.spinnaker.useSnufferSock ? state.spinnaker.snufferSock : 0,
  });
  const awPrelim = computeApparentWind(tws, signedTwaRad, prelimSpeed);

  // 2. Rig Geometry — Distinct Fractional vs Masthead physics!
  const isFractional = state.rigType === 'fractional';
  const forestayMastT = isFractional ? 0.83 : 0.985;
  // On masthead rigs, kites are always masthead; on fractional rigs, user can choose masthead or fractional kite!
  const effectiveKiteHoist = isFractional ? state.kiteHoist : 'masthead';
  const spinHalyardMastT = effectiveKiteHoist === 'fractional' ? 0.855 : 0.99;

  // Static mast rake (~0° upright to ~4.6° aft; real sloops never rake sharply forward)
  const mastRakeRad = degToRad(2.2 + state.main.mastRake * 2.4);

  // REAL STAYED-MAST PHYSICS (Fractional vs Masthead):
  // - Fractional rig (7/8ths hounds at 0.83): Backstay pulls masthead aft AND pulls hounds aft (+houndPullAft),
  //   which BOTH strongly bends the mid-mast forward (flattening main & opening upper leech)
  //   AND genuinely tensions the fractional headstay (cutting jib sag by ~70%!)
  // - Masthead rig (hounds at 0.985): Backstay pulls directly opposite the forestay at the masthead ->
  //   minimal mast bend (stiff spar) & maximum direct headstay tension (cutting genoa sag by ~80%+)!
  const backstayBendGain = isFractional ? 0.30 : 0.11;
  const mastBend =
    (isFractional ? 0.06 : 0.03) +
    state.main.backstay * backstayBendGain +
    state.main.boomVang * (isFractional ? 0.05 : 0.03) +
    clamp((awPrelim.aws - 10) / 45, 0, 0.04);
  const houndPullAft = state.main.backstay * (isFractional ? 0.075 : 0.065);

  const windLoad = clamp(Math.pow(awPrelim.aws / 16, 1.4), 0.15, 2.2);
  const backstaySagReduction = isFractional ? 0.25 : 0.31;
  const baseSag = isFractional ? 0.32 : 0.36;
  // During a tack or gybe crossover (p ~ 0.5), lateral wind load on the forestay passes cleanly through zero
  // so forestay sag straightens smoothly before sagging to the new leeward side (eliminates 40cm 1-frame snap!)
  const maneuverCrossFade = state.maneuver.active
    ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.14, 0, 1)
    : 1.0;
  const forestaySag = clamp(
    (baseSag - state.main.backstay * backstaySagReduction) *
      (0.45 + 0.55 * windLoad) *
      (caps.hasGenoa ? 1 : 0.45) *
      maneuverCrossFade,
    0.005,
    0.44
  );

  const bowspritOut = state.bowsprit ? 1 : 0;
  const bowspritTipLocal: [number, number, number] = [
    0,
    BOAT_DIMS.forestayDeckY + 0.07,
    BOAT_DIMS.forestayDeckZ - (state.bowsprit ? BOAT_DIMS.bowspritLength : 0),
  ];

  const polePresent = caps.spinnaker === 'sym' || caps.spinnaker === 'asym_pole';
  const poleInboardY = lerp(
    BOAT_DIMS.poleTrackMinY,
    BOAT_DIMS.poleTrackMaxY,
    state.spinnaker.poleCar
  );

  // Pole yaw & pitch force balance:
  // - Pulling the Guy (spinGuy) squares the pole AFT up to ~78° (physically stopped forward of swept windward shrouds!)
  //   and pulls it slightly DOWN (via guy/twing).
  // - On Asym-on-Pole, the Tack Line runs through the pole jaws to the deck/bowsprit, so bringing the Tack Line IN
  //   acts as a pole downhaul and YANKS THE POLE DOWN — resisted by how tight the Topping Lift is!
  let poleYawMag = lerp(degToRad(4), degToRad(78), state.spinnaker.spinGuy);
  let poleSideSign: number = tackSign; // windward side
  let poleDetached = false;

  // Base pole elevation set by Topping Lift, then pulled DOWN by:
  // - Dedicated Pole Downhaul (foreguy) on Symmetrical Spinnaker (resisted by Topping Lift)
  // - Tack Line running through pole jaws on Asym-on-Pole (resisted by Topping Lift)
  // - Afterguy & Guy Twing pull
  const toppingLiftPitchRad = lerp(degToRad(-8), degToRad(26), state.spinnaker.poleToppingLift);
  // High topping lift resists downward yank; eased topping lift lets downhaul / tack line / guy yank the pole steeply down!
  const liftSlackFactor = lerp(1.0, 0.22, state.spinnaker.poleToppingLift);
  const symDownhaulRad =
    caps.spinnaker === 'sym'
      ? state.spinnaker.poleDownhaul * degToRad(24) * liftSlackFactor
      : 0;
  const tackDownhaulRad =
    caps.spinnaker === 'asym_pole'
      ? state.spinnaker.spinTackLine * degToRad(24) * liftSlackFactor
      : 0;
  const guyDownhaulRad =
    state.spinnaker.spinGuy *
    (degToRad(6) + state.spinnaker.spinTwingGuy * degToRad(10)) *
    liftSlackFactor;

  // Compute safe minimum pitch so the outer pole tip never clips below the foredeck!
  const mastAtPolePre = getMastPoint(
    {
      rigType: state.rigType,
      kiteHoist: effectiveKiteHoist,
      forestayMastT,
      spinHalyardMastT,
      mastRakeRad,
      mastBend,
      houndPullAft,
      forestaySag,
      mastHeight: BOAT_DIMS.mastHeight,
      mastBaseZ: BOAT_DIMS.mastBaseZ,
      mastBaseY: BOAT_DIMS.mastBaseY,
      bowspritOut,
      bowspritTipLocal,
      polePresent,
      poleDetached: false,
      poleYawRad: 0,
      polePitchRad: 0,
      poleInboardY,
      poleLength: BOAT_DIMS.poleLength,
      poleTipLocal: [0, 0, 0],
    },
    (poleInboardY - BOAT_DIMS.mastBaseY) / BOAT_DIMS.mastHeight
  );
  const minDeckSafePitch = Math.asin(
    clamp((BOAT_DIMS.forestayDeckY + 0.26 - mastAtPolePre[1]) / BOAT_DIMS.poleLength, -0.55, 0.05)
  );
  let polePitchRad = clamp(
    toppingLiftPitchRad - symDownhaulRad - tackDownhaulRad - guyDownhaulRad,
    minDeckSafePitch,
    degToRad(28)
  );

  // Real Dip-Pole Gybe for BOTH Symmetrical Spinnaker and Asym-on-Pole:
  // At p=0.18 the jaws TRIP OFF the sail (poleDetached=true!), the bare pole DIPS DOWN cleanly
  // beneath the forestay inside the foretriangle (sweeping continuously through 0° at p=0.50 with ZERO jump!),
  // rises on the NEW windward side, and RE-ATTACHES smoothly at p=0.78 while the kite stays clear forward!
  if (state.maneuver.active && state.maneuver.type === 'gybe' && polePresent) {
    const p = state.maneuver.progress;
    const startSide = state.maneuver.startTwaDeg >= 0 ? 1 : -1;
    const targetSide = -startSide;
    const endYaw = Math.min(poleYawMag, degToRad(48));
    if (p < 0.18) {
      // Phase 1: Pole still attached on old windward side, easing smoothly forward toward forestay
      poleSideSign = startSide;
      const prepT = smoothstep(0, 0.18, p);
      poleYawMag = lerp(poleYawMag, endYaw, prepT);
    } else if (p < 0.78) {
      // Phase 2: POLE DETACHED! Bare pole dips inside foretriangle cleanly below forestay & crosses 0° continuously!
      poleDetached = true;
      const dipU = (p - 0.18) / 0.60; // 0..1 across full dip
      const signedSweep = lerp(startSide * endYaw, targetSide * endYaw, dipU * dipU * (3 - 2 * dipU));
      poleSideSign = signedSweep >= 0 ? 1 : -1;
      poleYawMag = Math.abs(signedSweep);
      // Dip pitch down cleanly right above foredeck (passing safely under forestay, inside J=4.77m vs pole=4.55m!)
      const dipBell = Math.sin(Math.PI * dipU);
      const dipTargetPitch = Math.asin(
        clamp((BOAT_DIMS.forestayDeckY + 0.28 - mastAtPolePre[1]) / BOAT_DIMS.poleLength, -0.45, 0.0)
      );
      polePitchRad = lerp(polePitchRad, dipTargetPitch, Math.pow(dipBell, 0.72));
    } else {
      // Phase 3: Re-attached on new windward side, squaring smoothly back to target trim!
      poleSideSign = targetSide;
      const settleT = smoothstep(0.78, 1.0, p);
      poleYawMag = lerp(endYaw, poleYawMag, settleT);
    }
  }

  const tempRig: RigState = {
    rigType: state.rigType,
    kiteHoist: effectiveKiteHoist,
    forestayMastT,
    spinHalyardMastT,
    mastRakeRad,
    mastBend,
    houndPullAft,
    forestaySag,
    mastHeight: BOAT_DIMS.mastHeight,
    mastBaseZ: BOAT_DIMS.mastBaseZ,
    mastBaseY: BOAT_DIMS.mastBaseY,
    bowspritOut,
    bowspritTipLocal,
    polePresent,
    poleDetached,
    poleYawRad: poleSideSign * poleYawMag,
    polePitchRad,
    poleInboardY,
    poleLength: BOAT_DIMS.poleLength,
    poleTipLocal: [0, 0, 0],
  };

  const mastAtPole = getMastPoint(
    tempRig,
    (poleInboardY - BOAT_DIMS.mastBaseY) / BOAT_DIMS.mastHeight
  );
  const poleInboardZ = mastAtPole[2] - 0.08;
  const horizLen = BOAT_DIMS.poleLength * Math.cos(polePitchRad);
  tempRig.poleTipLocal = [
    mastAtPole[0] + poleSideSign * horizLen * Math.sin(poleYawMag),
    mastAtPole[1] + BOAT_DIMS.poleLength * Math.sin(polePitchRad),
    poleInboardZ - horizLen * Math.cos(poleYawMag),
  ];

  const rig = tempRig;

  // 3. Solve Mainsail, Genoa, Spinnaker
  const main = solveMainsail(state, caps.hasMain, rig, awPrelim.absAwaDeg, awPrelim.aws, tackSign, leewardSign);
  const genoa = solveGenoa(state, caps.hasGenoa, wingOnWingActive, rig, absTwaDeg, awPrelim.absAwaDeg, awPrelim.aws, tackSign, leewardSign, main);
  const spinnaker = solveSpinnaker(
    state,
    caps.spinnaker,
    rig,
    absTwaDeg,
    awPrelim.absAwaDeg,
    awPrelim.aws,
    tackSign,
    leewardSign,
    main,
    timeSec
  );
  const staysailActive = state.staysailUp && state.foresail !== 'none';
  const staysail = solveStaysail(
    state,
    staysailActive,
    rig,
    absTwaDeg,
    awPrelim.absAwaDeg,
    awPrelim.aws,
    leewardSign
  );

  // 4. Combine efficiency & kinematics (accounting for reefs, J1-J4 headsail size, genoa furler, GS staysail, and snuffer sock!)
  const mainAreaMult = main.active ? main.hoistScale * main.footScale : 0;
  const genoaAreaMult = genoa.active ? Math.pow(genoa.furlScale, 1.15) * genoa.areaScale : 0;
  const spinOpenFrac = spinnaker.active ? clamp(1 - spinnaker.snufferSock, 0, 1) : 0;
  const spinAreaMult = spinnaker.active ? spinOpenFrac * spinnaker.areaScale : 0;
  const gsAreaMult = staysail.active ? 0.34 : 0;

  let effSum = 0;
  let weightSum = 0;
  if (main.active) {
    const w = (caps.spinnaker !== 'none' ? 0.42 : caps.hasGenoa ? (isFractional ? 0.56 : 0.46) : 1.0) * (0.45 + 0.55 * mainAreaMult);
    effSum += main.efficiency * w;
    weightSum += w;
  }
  if (genoa.active && genoaAreaMult > 0.04) {
    const w = (caps.hasMain ? (isFractional ? 0.44 : 0.54) : 1.0) * genoaAreaMult;
    effSum += genoa.efficiency * w;
    weightSum += w;
  }
  if (spinnaker.active && spinOpenFrac > 0.04) {
    const w = (caps.hasMain ? 0.58 : 1.0) * spinOpenFrac;
    effSum += spinnaker.efficiency * w;
    weightSum += w;
  }
  if (staysail.active) {
    const w = 0.24;
    effSum += staysail.efficiency * w;
    weightSum += w;
  }
  const totalEfficiency = weightSum > 0 ? clamp(effSum / weightSum, 0.05, 1) : 0;

  // Reefing/furling scales total driving power smoothly;
  // GS adds a real reaching speed boost (TWA 52..142°) ONLY once apparent wind exceeds ~7.5 kt
  // (below ~7 kt, real-world GS chokes the slot & adds drag instead of speed!).
  const totalCanvasFactor = clamp(
    mainAreaMult * 0.58 + genoaAreaMult * 0.48 + spinAreaMult * 0.65 + (awPrelim.aws >= 7.5 ? gsAreaMult * 0.32 : 0),
    0.05,
    1.28
  );
  const gsWindViable = clamp((awPrelim.aws - 7.2) / 3.2, 0, 1);
  const gsSpeedBoost =
    staysail.active
      ? absTwaDeg >= 52 && absTwaDeg <= 142
        ? lerp(0.965, 1 + 0.068 * staysail.efficiency, gsWindViable)
        : 0.96
      : 1.0;
  const heavyAirReefBonus = tws > 20 ? clamp(1 + (tws - 20) * 0.025 * (state.mainReef > 0 ? 1 : -0.4), 0.85, 1.15) : 1;
  const speedEffMultiplier =
    (0.42 + 0.58 * totalEfficiency) *
    clamp(0.45 + 0.55 * totalCanvasFactor, 0.15, 1.14) *
    heavyAirReefBonus *
    gsSpeedBoost;
  const boatSpeedKnots = Math.max(0.2, polarBase * inIronsFactor * speedEffMultiplier);
  const awFinal = computeApparentWind(tws, signedTwaRad, boatSpeedKnots);

  // Realistic yacht heeling moment:
  // Aerodynamic lift acts PERPENDICULAR to apparent wind (sideways force ~ cos(boom/chord angle)),
  // so steady heel is HIGHEST on Close-Hauled (highest AWS + sails sheeted near centerline),
  // decreases steadily through Close Reach -> Beam Reach -> Broad Reach -> Dead Run (~1-2°),
  // EXCEPT when flying a huge high-CE spinnaker on a Beam/Tight Reach (drastic broaching heel!).
  const awaRad = degToRad(clamp(awFinal.absAwaDeg, 0, 180));
  const liftDriveDecay = lerp(1.06, 0.62, clamp((awFinal.absAwaDeg - 35) / 110, 0, 1));

  let whiteSailHeelMoment = 0;
  if (main.active) {
    // Force acts ~perpendicular to boom: cos(boomAngle) is ~0.99 close-hauled, ~0.72 beam reach, ~0.20 running!
    // When boom is pulled to centerline dead downwind during a gybe (AWA -> 180°), the sail is edge-on to wind -> zero lateral heel spike!
    const deadRunEdgeFade = clamp((180 - awFinal.absAwaDeg) / 26, 0.04, 1.0);
    const mainLat = Math.cos(clamp(Math.abs(main.boomAngleRad), 0, 1.48)) * liftDriveDecay * deadRunEdgeFade;
    // Center of effort drops dramatically when reefed (hoistScale^1.65)
    const mainAreaCE = (isFractional ? 0.62 : 0.52) * Math.pow(main.hoistScale, 1.65) * main.footScale;
    const mainPower =
      (0.80 + main.camberDepth * 1.9) *
      clamp(1 - main.luffingAmount * 0.92, 0.06, 1.0) *
      (1 - main.stallAmount * 0.45) *
      (1 - clamp((main.twistRad - 0.25) * 0.45, 0, 0.28));
    whiteSailHeelMoment += mainLat * mainAreaCE * mainPower;
  }

  if (genoa.active && genoaAreaMult > 0.04) {
    // Wing-on-wing poled out to windward counter-balances the mainsail, keeping the boat nearly upright!
    const genoaLat = wingOnWingActive
      ? -0.32
      : Math.cos(degToRad(clamp(genoa.sheetingAngleDeg, 8, 86))) * liftDriveDecay;
    // Center of effort drops meaningfully on smaller, lower-hoist J3/J4 headsails!
    const genoaAreaCE = (isFractional ? 0.40 : 0.50) * genoaAreaMult * Math.pow(genoa.hoistScale, 0.70);
    const genoaPower =
      clamp(1 - genoa.luffingAmount * 0.92, 0.06, 1.0) *
      (1 - genoa.stallAmount * 0.45) *
      clamp(1 - genoa.blanketing * 0.85, 0.08, 1.0);
    whiteSailHeelMoment += genoaLat * genoaAreaCE * genoaPower;
  }

  if (staysail.active) {
    const gsLat = Math.cos(degToRad(clamp(staysail.sheetingAngleDeg, 10, 86))) * liftDriveDecay;
    const gsAreaCE = 0.22; // Lower center of effort inside foretriangle
    const gsPower = clamp(1 - staysail.luffingAmount * 0.92, 0.04, 1.0) * (1 - staysail.stallAmount * 0.45);
    whiteSailHeelMoment += gsLat * gsAreaCE * gsPower;
  }

  let spinHeelMoment = 0;
  if (spinnaker.active && spinOpenFrac > 0.04) {
    // Compute the ACTUAL 3D spinnaker force vector perpendicular to its foot chord (tack -> clew)!
    // - Pole forward (tack near bow, clew aft): force points strongly sideways (uz ~ +0.85) -> HEAVY heel!
    // - Pole squared aft (tack & clew athwartships): force rotates straight forward (uz -> 0 or negative) -> MUCH LESS heel!
    const chX = spinnaker.clewLocal[0] - spinnaker.tackLocal[0];
    const chZ = spinnaker.clewLocal[2] - spinnaker.tackLocal[2];
    const chLen = Math.max(0.5, Math.hypot(chX, chZ));
    // Outward force normal X = leewardSign * (chZ / chLen); leeward heeling component = (chZ / chLen)!
    const chordLat = clamp(chZ / chLen, -0.35, 0.98);
    // Blend geometric chord normal with AWA projection so both pole angle & wind angle drive lateral force accurately
    const awaLat =
      awFinal.absAwaDeg < 115
        ? clamp(Math.cos(degToRad(clamp(awFinal.absAwaDeg - 18, 0, 88))), 0.12, 0.96)
        : lerp(0.14, 0.02, clamp((awFinal.absAwaDeg - 115) / 65, 0, 1));
    // Pole-mounted kites respond directly to pole squaring; bowsprit asym responds to tack/sheet chord rotation
    const poleFactor = spinnaker.type === 'sym' || spinnaker.type === 'asym_pole' ? 0.72 : 0.45;
    const spinLat = lerp(awaLat, chordLat, poleFactor);
    const spinAreaCE = (rig.kiteHoist === 'masthead' ? 0.96 : 0.76) * spinAreaMult;
    // Collapsed, heavily blanketed, or stalled spinnaker produces ZERO heeling force!
    const spinPower =
      clamp((spinnaker.fullness - 0.18) / 0.82, 0, 1) *
      clamp(1 - spinnaker.collapseAmount * 1.15, 0, 1) *
      clamp(1 - spinnaker.blanketing * 1.15, 0, 1) *
      clamp(1 - spinnaker.overTrim * 0.75, 0.15, 1);
    spinHeelMoment = spinLat * spinAreaCE * spinPower;
  }

  const momentToHeelRad = (moment: number): number => {
    const sign = moment >= 0 ? 1 : -1;
    const rawLinear =
      Math.pow(awFinal.aws / 15.2, 1.75) *
      15.4 *
      Math.abs(moment) *
      inIronsFactor *
      (0.92 + 0.08 * Math.sin(awaRad));
    const clampedMag =
      rawLinear <= 24 ? rawLinear : 24 + 10 * Math.tanh((rawLinear - 24) / 14);
    return tackSign * sign * degToRad(clamp(clampedMag, 0, 34));
  };

  const whiteSailHeelRad = momentToHeelRad(whiteSailHeelMoment);
  const fullHeelBaseRad = momentToHeelRad(whiteSailHeelMoment + spinHeelMoment);
  const spinRollRad = spinnaker.active ? degToRad(spinnaker.rollOscillation * 3.8) : 0;
  const spinHeelDeltaRad = fullHeelBaseRad - whiteSailHeelRad + spinRollRad;

  const heelRad = whiteSailHeelRad + spinHeelDeltaRad;
  const pitchRad =
    Math.sin(timeSec * 1.45) * degToRad(0.72) * clamp(tws / 18, 0.3, 1.3) -
    degToRad(spinnaker.active ? 0.55 : 0);

  let rudderAngleRad = tackSign * state.main.mastRake * degToRad(4.5);
  if (state.maneuver.active) {
    const turnDir = state.maneuver.targetHeadingRad > state.maneuver.startHeadingRad ? 1 : -1;
    const bell = Math.sin(Math.PI * state.maneuver.progress);
    rudderAngleRad = turnDir * degToRad(26) * bell;
  } else if (Math.abs(state.steerInput) > 0.01) {
    // Visible rudder blade deflection when steering with A (port/+1) or D (starboard/-1)!
    rudderAngleRad = clamp(rudderAngleRad + state.steerInput * degToRad(28), degToRad(-32), degToRad(32));
  }

  const diagnostics = buildDiagnostics(state, rig, main, genoa, spinnaker, staysail, absTwaDeg, awFinal.absAwaDeg, tws);

  // Compute Marine Atmospheric Boundary Layer (MABL) vertical shear telemetry (deck 1.5m vs masthead 14.8m)
  const twsMs10m = tws * KNOTS_TO_MS;
  const boatSpdMs = boatSpeedKnots * KNOTS_TO_MS;
  const waterParams = computeWaterBoundaryParams(twsMs10m);
  const shearDeck = evaluateVerticalWindShear(1.5, twsMs10m, signedTwaRad, boatSpdMs, waterParams, 0, 0, 0);
  const shearHead = evaluateVerticalWindShear(14.8, twsMs10m, signedTwaRad, boatSpdMs, waterParams, 0, 0, 0);
  const shearDeckTwsKnots = shearDeck.twsMs * MS_TO_KNOTS;
  const shearHeadTwsKnots = shearHead.twsMs * MS_TO_KNOTS;
  const shearTwistDeg = Math.max(
    0,
    Math.abs(radToDeg(shearHead.signedAwaRad)) - Math.abs(radToDeg(shearDeck.signedAwaRad))
  );

  return {
    tackSign,
    leewardSign,
    effectiveTwsKnots: tws,
    effectiveSignedTwaDeg,
    worldShiftDeg: varWind.worldShiftDeg,
    windShiftDeg: varWind.windShiftDeg,
    windGustDeltaKnots: varWind.windGustDeltaKnots,
    shearDeckTwsKnots,
    shearHeadTwsKnots,
    shearTwistDeg,
    waterRoughnessZ0M: waterParams.z0,
    absTwaDeg,
    signedAwaDeg: radToDeg(awFinal.signedAwaRad),
    absAwaDeg: awFinal.absAwaDeg,
    awsKnots: awFinal.aws,
    boatSpeedKnots,
    heelRad,
    whiteSailHeelRad,
    spinHeelDeltaRad,
    pitchRad,
    rudderAngleRad,
    totalEfficiency,
    rig,
    main,
    genoa,
    spinnaker,
    staysail,
    diagnostics,
  };
}

function computePolarBase(
  caps: ReturnType<typeof getSailCapabilities>,
  rigType: RigType,
  bowsprit: boolean,
  wingOnWingActive: boolean,
  absTwaDeg: number,
  tws: number
): number {
  const windScale = clamp(Math.pow(tws / 12, 0.65), 0.45, 1.55);
  let base = 6.2;
  if (absTwaDeg < 45) {
    base = lerp(2.5, 6.4, clamp((absTwaDeg - 20) / 25, 0, 1));
  } else if (absTwaDeg < 90) {
    base = lerp(6.4, 7.8, (absTwaDeg - 45) / 45);
  } else if (absTwaDeg < 135) {
    base = lerp(7.8, 7.2, (absTwaDeg - 90) / 45);
  } else {
    base = lerp(7.2, 5.6, (absTwaDeg - 135) / 45);
  }

  if (!caps.hasMain && caps.spinnaker === 'none') base *= 0.78;
  if (!caps.hasGenoa && caps.spinnaker === 'none') base *= 0.80;
  if (wingOnWingActive) base *= 1.14;
  if (caps.spinnaker === 'asym') {
    const spritBonus = bowsprit ? 1.05 : 0.96;
    base *= (absTwaDeg >= 82 && absTwaDeg <= 155 ? 1.24 : 0.82) * spritBonus;
  }
  if (caps.spinnaker === 'sym' || caps.spinnaker === 'asym_pole') {
    base *= absTwaDeg >= 92 ? 1.22 : 0.88;
  }
  if (!caps.hasMain && caps.spinnaker !== 'none') base *= 0.86;
  // Fractional rig slightly livelier upwind; masthead slightly stronger reaching in light air
  if (rigType === 'fractional' && absTwaDeg < 60) base *= 1.02;
  return base * windScale;
}

function computeApparentWind(
  tws: number,
  signedTwaRad: number,
  boatSpeed: number
): { aws: number; signedAwaRad: number; absAwaDeg: number } {
  const vx = tws * Math.sin(signedTwaRad);
  const vz = tws * Math.cos(signedTwaRad) + boatSpeed;
  const aws = Math.hypot(vx, vz);
  const signedAwaRad = Math.atan2(vx, vz);
  return {
    aws: Math.max(0.5, aws),
    signedAwaRad,
    absAwaDeg: Math.abs(radToDeg(signedAwaRad)),
  };
}

function solveMainsail(
  state: AppState,
  active: boolean,
  rig: RigState,
  absAwaDeg: number,
  aws: number,
  tackSign: 1 | -1,
  leewardSign: 1 | -1
): MainAeroState {
  const m = state.main;
  const reefLevel = state.mainReef;
  const reefCutV = getMainReefCutV(reefLevel);
  // Real slab reefing CHOPS the bottom `reefCutV` off the full mainsail rather than scaling it:
  // hoist drops by `reefCutV` and the new foot equals the exact chord of the full sail at `vFull = reefCutV`!
  const hoistScale = 1 - reefCutV;
  const fullFootChord = getFullMainChord(rig.rigType, 0);
  const reefFootChord = getFullMainChord(rig.rigType, reefCutV);
  const footScale = clamp(reefFootChord / fullFootChord, 0.48, 1.0);
  const roachScale = rig.rigType === 'fractional' ? 1.25 : 0.82;
  const maneuverCrossFade = state.maneuver.active
    ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
    : 1.0;
  const travelerX = tackSign * m.traveler * BOAT_DIMS.travelerHalfSpan * maneuverCrossFade;

  const maxBoomDeg = getMaxBoomAngleDeg(rig);
  // Full trim authority: sheet=1 pulls tight to centerline (~1.5°), and windward traveler pulls boom up to -4.0° windward!
  const sheetAngleDeg = lerp(maxBoomDeg, 1.5, m.mainSheet);
  const travelerAngleOffsetDeg = -m.traveler * 11.5 * (0.35 + 0.65 * m.mainSheet);
  // Smooth boom crossover during BOTH Tack and Gybe (passes continuously through 0° at progress = 0.5!)
  // Never allow boom to pass through leeward shrouds (maxBoomDeg)
  let boomMagDeg = clamp(sheetAngleDeg + travelerAngleOffsetDeg, -4.0, maxBoomDeg);
  if (absAwaDeg < 18) {
    boomMagDeg = lerp(0, boomMagDeg, absAwaDeg / 18);
  }
  if (state.maneuver.active) {
    const distFromMid = Math.abs(state.maneuver.progress - 0.5);
    const crossWindow = state.maneuver.type === 'gybe' ? 0.18 : 0.14;
    if (distFromMid < crossWindow) {
      const crossFactor = smoothstep(0, crossWindow, distFromMid); // 1 -> 0 -> 1 cleanly!
      boomMagDeg *= crossFactor;
    }
  }

  const boomAngleRad = leewardSign * degToRad(boomMagDeg);

  const leechDownPull = clamp(
    m.mainSheet * (1 - clamp((boomMagDeg - 18) / 55, 0, 0.72)) + m.boomVang * 0.82,
    0,
    1.1
  );
  const boomPitchRad = degToRad(clamp((1 - leechDownPull) * 8.5 * clamp(aws / 14, 0.3, 1.4), 0, 9.5));

  const backstayTwistBonus = rig.rigType === 'fractional' ? 5.5 : 1.5;
  const twistDeg = clamp(
    (4.5 +
      (1 - clamp(leechDownPull, 0, 1)) * 28 +
      m.mainCunningham * 4.5 +
      m.backstay * backstayTwistBonus -
      m.boomVang * 5.0) *
      maneuverCrossFade,
    state.maneuver.active ? 0 : 3,
    38
  );
  const twistRad = degToRad(twistDeg);

  // Mast bend flattens mid-sail camber strongly on fractional rig; reefing flattens sail slightly too
  const bendFlatten = clamp(rig.mastBend * 0.35, 0, 0.135);
  const reefFlatten = reefLevel * 0.015;
  const camberDepth = clamp(
    0.168 - bendFlatten - reefFlatten - m.outhaul * 0.025 - m.mainCunningham * 0.015 + clamp(aws / 80, 0, 0.02),
    0.048,
    0.195
  );
  const footCamber = clamp(0.155 - m.outhaul * 0.115 - m.mainCunningham * 0.01, 0.025, 0.165);

  const luffTension = clamp(m.mainHalyard * 0.65 + m.mainCunningham * 0.45, 0, 1.05);
  const draftPos = clamp(
    0.55 - luffTension * 0.20 + clamp((aws - 10) / 55, 0, 0.06),
    0.32,
    0.58
  );

  const requiredLuffTension = clamp(0.42 + (aws / 28) * 0.45, 0.42, 0.90);
  const luffWrinkles = clamp((requiredLuffTension - luffTension) * 2.2, 0, 1);
  const headDrop = (1 - m.mainHalyard) * 0.72;

  const leechFlutter = clamp((0.28 - m.leechLine) / 0.28, 0, 1) * clamp(aws / 12, 0.3, 1.3);
  const leechHook = m.leechLine > 0.60 ? ((m.leechLine - 0.60) / 0.40) * 0.085 : 0;

  const chordFoot = boomMagDeg;
  const chordMid = boomMagDeg + twistDeg * 0.48;
  const chordHead = boomMagDeg + twistDeg * 0.95;

  const aoaFootDeg = absAwaDeg - chordFoot;
  const aoaMidDeg = absAwaDeg - chordMid;
  const aoaHeadDeg = absAwaDeg - chordHead;

  const luffAtFoot = clamp((8 - aoaFootDeg) / 14, 0, 1);
  const luffAtMid = clamp((7 - aoaMidDeg) / 14, 0, 1);
  const luffAtHead = clamp((6 - aoaHeadDeg) / 14, 0, 1);
  const luffingAmount = clamp(luffAtFoot * 0.35 + luffAtMid * 0.4 + luffAtHead * 0.25, 0, 1);

  const isDragMode = absAwaDeg > 118;
  const idealAoa = isDragMode ? 75 : lerp(18, 28, clamp((absAwaDeg - 28) / 80, 0, 1));
  const overTrimStall = isDragMode
    ? clamp((maxBoomDeg - 6 - boomMagDeg) / 40, 0, 1) * 0.5
    : clamp((aoaMidDeg - (idealAoa + 10)) / 24, 0, 1);
  const hookStall = clamp(leechHook / 0.055, 0, 1) * 0.75;
  const stallAmount = clamp(Math.max(overTrimStall, hookStall), 0, 1);

  const heights = [0.25, 0.48, 0.70, 0.88];
  const leechTelltaleFlow = heights.map((v) => {
    const localChord = boomMagDeg + twistDeg * Math.pow(v, 1.15);
    const localAoa = absAwaDeg - localChord;
    if (localAoa < 6) return -1;
    if (leechHook > 0.035 && v > 0.35) return 0;
    if (leechFlutter > 0.55) return -0.5;
    if (!isDragMode && localAoa > idealAoa + 11) return 0;
    if (!isDragMode && v > 0.75 && twistDeg < 8.5 && absAwaDeg < 90) return 0;
    return 1;
  });

  let eff = 1.0;
  eff -= luffingAmount * 0.65;
  eff -= overTrimStall * 0.38;
  eff -= hookStall * 0.25;
  eff -= leechFlutter * 0.12;
  eff -= luffWrinkles * 0.12;
  eff -= Math.abs(draftPos - 0.41) * 0.5;
  if (isDragMode) {
    eff = clamp(0.55 + (boomMagDeg / Math.max(50, maxBoomDeg)) * 0.35 + camberDepth * 0.6 - luffingAmount * 0.5, 0.15, 1);
  }
  const efficiency = active ? clamp(eff, 0.08, 1) : 0;

  return {
    active,
    reefLevel,
    reefCutV,
    hoistScale,
    footScale,
    roachScale,
    boomAngleRad,
    boomPitchRad,
    travelerX,
    camberDepth,
    footCamber,
    draftPos,
    twistRad,
    leechHook,
    leechFlutter,
    luffWrinkles,
    headDrop,
    luffingAmount,
    stallAmount,
    efficiency,
    aoaFootDeg,
    aoaMidDeg,
    aoaHeadDeg,
    leechTelltaleFlow,
  };
}

function solveGenoa(
  state: AppState,
  active: boolean,
  wingOnWingActive: boolean,
  rig: RigState,
  absTwaDeg: number,
  absAwaDeg: number,
  aws: number,
  tackSign: 1 | -1,
  leewardSign: 1 | -1,
  main: MainAeroState
): GenoaAeroState {
  const g = state.genoa;
  const cut = JIB_CUTS[state.jibCut] ?? JIB_CUTS.J2;
  const furlAmount = clamp(g.furlAmount, 0, 1);
  const furlScale = clamp(1 - furlAmount, 0, 1);
  // When Wing-on-Wing is active (and genoa is not fully furled), genoa flies on WINDWARD side!
  const sideSign: 1 | -1 = wingOnWingActive && furlScale > 0.1 ? tackSign : leewardSign;
  // Masthead sloop carries a larger overlapping genoa; J1-J4 scales foot, hoist, clew height & built-in camber!
  const baseFootLength = (rig.rigType === 'masthead' ? 6.15 : 5.15) * cut.footScale;
  const footLength = Math.max(0.15, baseFootLength * furlScale);

  const carZ = lerp(BOAT_DIMS.jibTrackAftZ, BOAT_DIMS.jibTrackFwdZ, g.jibCar);
  const carX = sideSign * BOAT_DIMS.jibTrackX;
  const carY = BOAT_DIMS.jibTrackY;
  const carLocal: [number, number, number] = [carX, carY, carZ];

  let leadX: number = carX;
  let leadY: number = carY;
  let leadZ: number = carZ;

  if (g.useInhauler && g.inhauler > 0.01) {
    const t = g.inhauler * 0.85;
    leadX = lerp(leadX, sideSign * BOAT_DIMS.inhaulerX, t);
    leadY = lerp(leadY, BOAT_DIMS.inhaulerY, t * 0.7);
    leadZ = lerp(leadZ, BOAT_DIMS.inhaulerZ, t * 0.35);
  }
  if (g.useOuthauler && g.outhauler > 0.01) {
    const t = g.outhauler * 0.92;
    leadX = lerp(leadX, sideSign * BOAT_DIMS.outhaulerX, t);
    leadY = lerp(leadY, BOAT_DIMS.outhaulerY, t * 0.5);
    leadZ = lerp(leadZ, BOAT_DIMS.outhaulerZ, t * 0.25);
  }
  const leadPointLocal: [number, number, number] = [leadX, leadY, leadZ];

  const lateralShiftDeg =
    (g.useOuthauler ? g.outhauler * 11 : 0) - (g.useInhauler ? g.inhauler * 5.5 : 0);
  const mastAtWhisker = getMastPoint(
    rig,
    (BOAT_DIMS.whiskerPoleInboardY - rig.mastBaseY) / rig.mastHeight
  );
  const whiskerInboardLocal: [number, number, number] = [
    mastAtWhisker[0],
    mastAtWhisker[1],
    mastAtWhisker[2] - 0.08,
  ];

  let clewLocal: [number, number, number];
  let sheetAngleDeg: number;

  if (wingOnWingActive) {
    // Fixed-length Whisker Pole (BOAT_DIMS.whiskerPoleLength) pivoting from the mast ring!
    // Genoa sheet squares the pole aft (38°..84° from bow, staying clear of windward shrouds);
    // Jib car adjusts pole tip elevation while preserving EXACT fixed pole length.
    const maxPoleYawDeg = rig.rigType === 'masthead' ? 84 : 74;
    let poleYawDeg = clamp(lerp(40, maxPoleYawDeg, 1 - g.jibSheet) + lateralShiftDeg * 0.4, 34, 86);
    if (state.maneuver.active) {
      const distFromMid = Math.abs(state.maneuver.progress - 0.5);
      if (distFromMid < 0.16) {
        poleYawDeg *= distFromMid / 0.16;
      }
    }
    const polePitchRad = degToRad(clamp(lerp(8, -6, g.jibCar), -8, 12));
    const poleYawRad = degToRad(poleYawDeg);
    const L = BOAT_DIMS.whiskerPoleLength;
    const horiz = L * Math.cos(polePitchRad);
    clewLocal = [
      whiskerInboardLocal[0] + sideSign * horiz * Math.sin(poleYawRad),
      whiskerInboardLocal[1] + L * Math.sin(polePitchRad),
      whiskerInboardLocal[2] - horiz * Math.cos(poleYawRad),
    ];
    // Derive effective sheeting angle from forestay tack to whisker pole tip
    const dxTack = Math.abs(clewLocal[0]);
    const dzTack = Math.max(0.1, clewLocal[2] - BOAT_DIMS.forestayDeckZ);
    sheetAngleDeg = radToDeg(Math.atan2(dxTack, dzTack));
  } else {
    // Real sheet-lead geometry (Law of Cosines): a winch can ONLY pull the clew straight onto the line
    // from forestay tack through the active lead block (never inboard PAST the block, which previously caused
    // Euclidean rope length |clew - lead| to grow LONGER from sheet=0.85->1.00 and ease the sail back out!).
    const tackZ = BOAT_DIMS.forestayDeckZ;
    const leadAngleDeg = radToDeg(Math.atan2(Math.abs(leadX), Math.max(0.5, leadZ - tackZ)));
    const minSheetAngleDeg = clamp(leadAngleDeg, 3.8, 28);
    const maxSheetAngleDeg = clamp(62 + (g.useOuthauler ? g.outhauler * 16 : 0), minSheetAngleDeg + 20, 78);
    // Nonlinear winch curve gives fine upwind close-hauled trim resolution (0.70..1.00) while strictly
    // bottoming out AT leadAngleDeg (never crossing inboard past the lead block!).
    const jibEaseCurve = Math.pow(clamp(1 - g.jibSheet, 0, 1), 1.28);
    sheetAngleDeg = lerp(minSheetAngleDeg, maxSheetAngleDeg, jibEaseCurve);
    if (absAwaDeg < 16) {
      sheetAngleDeg = lerp(sheetAngleDeg * 0.12, sheetAngleDeg, absAwaDeg / 16);
    }
    if (state.maneuver.active) {
      const distFromMid = Math.abs(state.maneuver.progress - 0.5);
      if (distFromMid < 0.16) {
        sheetAngleDeg *= distFromMid / 0.16;
      }
    }

    const clewHeight = clamp(
      2.10 +
        cut.clewHeightOffset +
        furlAmount * 0.72 -
        (g.jibCar - 0.5) * 0.65 +
        (1 - g.jibSheet) * 0.65 +
        (g.useOuthauler ? g.outhauler * 0.25 : 0),
      1.45,
      3.85
    );
    const angleRad = degToRad(sheetAngleDeg);
    let clewX = sideSign * Math.sin(angleRad) * footLength;
    const effectiveFootProj = footLength * (0.94 + (1 - g.jibCar) * 0.05) * Math.cos(angleRad);
    let clewZ = tackZ + effectiveFootProj;

    // During a Tack or Gybe, smoothly sweep the overlapping genoa clew FORWARD around the front of the mast
    // (z <= mastBaseZ - 0.58) so it NEVER slices through the mast tube or snaps 2m across centerline!
    if (state.maneuver.active) {
      const p = state.maneuver.progress;
      const startSide = state.maneuver.startTwaDeg >= 0 ? -1 : 1;
      const endSide = -startSide;
      const uCross = smoothstep(0.28, 0.72, p);
      const sideSmooth = lerp(startSide, endSide, uCross);
      const midBell = 1 - Math.abs(sideSmooth);
      const baseAngleRad = degToRad(lerp(minSheetAngleDeg, maxSheetAngleDeg, jibEaseCurve));
      const baseClewXAbs = Math.sin(baseAngleRad) * footLength;
      const baseClewZ = tackZ + footLength * (0.94 + (1 - g.jibCar) * 0.05) * Math.cos(baseAngleRad);
      clewX = sideSmooth * baseClewXAbs;
      const mastClearZ = BOAT_DIMS.mastBaseZ - 0.58;
      clewZ = lerp(baseClewZ, Math.min(baseClewZ, mastClearZ), Math.pow(midBell, 0.7));
    }
    clewLocal = [clewX, clewHeight, clewZ];
  }

  // Mainsail wind-shadow blanketing when running deep with Genoa on the SAME side as Main!
  const blanketing =
    !wingOnWingActive && main.active && absTwaDeg > 148
      ? clamp((absTwaDeg - 148) / 26, 0, 0.78)
      : 0;

  const sagCamberBoost = rig.forestaySag * 0.16;
  const camberDepth = clamp(
    (0.112 + cut.camberDelta + sagCamberBoost + (g.jibCar - 0.5) * 0.045 - g.jibHalyard * 0.015 + (wingOnWingActive ? 0.045 : 0)) *
      (1 - blanketing * 0.55),
    0.042,
    0.24
  );

  const luffTension = clamp(g.jibHalyard * 0.72 + g.jibCunningham * 0.38, 0, 1.05);
  const draftPos = clamp(
    0.53 - luffTension * 0.19 + clamp((aws - 10) / 55, 0, 0.05),
    0.31,
    0.56
  );

  const requiredLuffTension = clamp(0.45 + (aws / 26) * 0.42, 0.45, 0.90);
  const luffWrinkles = clamp((requiredLuffTension - luffTension) * 2.3, 0, 1);
  const headDrop = (1 - g.jibHalyard) * 0.65;

  const genoaCrossFade = state.maneuver.active
    ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
    : 1.0;
  const twistDeg = clamp(
    (13 + (0.5 - g.jibCar) * 20 + (1 - g.jibSheet) * 14 - (g.useInhauler ? g.inhauler * 3.5 : 0)) *
      genoaCrossFade,
    state.maneuver.active ? 0 : 3.5,
    36
  );
  const twistRad = degToRad(twistDeg);

  const idealBaseAoa = absAwaDeg > 115 ? 65 : lerp(17, 25, clamp((absAwaDeg - 26) / 75, 0, 1));
  const telltaleHeights = [0.24, 0.50, 0.76];
  const windwardTelltale: number[] = [];
  const leewardTelltale: number[] = [];
  const leechTelltale: number[] = [];

  let luffSum = 0;
  let stallSum = 0;

  for (const v of telltaleHeights) {
    const localChord = sheetAngleDeg + twistDeg * Math.pow(v, 1.1);
    const localAoa = absAwaDeg - localChord;

    if (absAwaDeg > 125) {
      windwardTelltale.push(localAoa > 25 ? 0.5 : -0.5);
      leewardTelltale.push(0.4);
      leechTelltale.push(0.6);
    } else if (localAoa < 9) {
      windwardTelltale.push(-1);
      leewardTelltale.push(1);
      leechTelltale.push(-0.6);
      luffSum += clamp((10 - localAoa) / 14, 0, 1);
    } else if (localAoa > idealBaseAoa + 9) {
      windwardTelltale.push(1);
      leewardTelltale.push(0);
      leechTelltale.push(0);
      stallSum += clamp((localAoa - (idealBaseAoa + 8)) / 20, 0, 1);
    } else {
      windwardTelltale.push(1);
      leewardTelltale.push(1);
      leechTelltale.push(1);
    }
  }

  const wingTooHighLuff = wingOnWingActive ? clamp((154 - absTwaDeg) / 14, 0, 1) : 0;
  const luffingAmount = clamp(Math.max(luffSum / 3, wingTooHighLuff), 0, 1);
  const stallAmount = clamp(stallSum / 3, 0, 1);

  const slotChoke =
    !wingOnWingActive && main.active && g.useInhauler && g.inhauler > 0.72 && absAwaDeg > 45
      ? (g.inhauler - 0.72) * 0.45
      : 0;

  let eff = 1.0;
  eff -= luffingAmount * 0.62;
  eff -= stallAmount * 0.42;
  eff -= luffWrinkles * 0.14;
  eff -= blanketing * 0.55;
  eff -= slotChoke;
  eff -= Math.abs(draftPos - 0.40) * 0.45;
  if (wingOnWingActive) {
    // Wing-on-wing rewards squaring the genoa wide to windward in clear air!
    eff = clamp(0.62 + clamp(sheetAngleDeg / 76, 0, 1) * 0.36 - wingTooHighLuff * 0.55, 0.25, 0.98);
  } else {
    const evenBreakPenalty =
      Math.abs(windwardTelltale[0] - windwardTelltale[2]) * 0.08 +
      Math.abs(leewardTelltale[0] - leewardTelltale[2]) * 0.08;
    eff -= evenBreakPenalty;
  }

  // Partial roller furling degrades ideal airfoil shape slightly unless car moves forward
  const furlCarPenalty = furlAmount > 0.2 && furlAmount < 0.95 ? clamp((0.68 - g.jibCar) * 0.35 * furlAmount, 0, 0.22) : 0;
  eff -= furlCarPenalty;

  const efficiency = active && furlScale > 0.04 ? clamp(eff, 0.08, 1) : 0;

  return {
    active,
    cutId: cut.id,
    hoistScale: cut.hoistFrac,
    areaScale: cut.areaScale,
    furlAmount,
    furlScale,
    sideSign,
    wingOnWingActive,
    whiskerInboardLocal,
    blanketing,
    footLength,
    clewLocal,
    leadPointLocal,
    carLocal,
    camberDepth,
    draftPos,
    twistRad,
    luffWrinkles,
    headDrop,
    luffingAmount,
    stallAmount,
    efficiency,
    sheetingAngleDeg: sheetAngleDeg,
    windwardTelltale,
    leewardTelltale,
    leechTelltale,
  };
}

function solveSpinnaker(
  state: AppState,
  spinType: 'none' | 'asym' | 'sym' | 'asym_pole',
  rig: RigState,
  absTwaDeg: number,
  absAwaDeg: number,
  aws: number,
  tackSign: 1 | -1,
  leewardSign: 1 | -1,
  main: MainAeroState,
  timeSec: number
): SpinnakerAeroState {
  const active = spinType !== 'none';
  const sp = state.spinnaker;
  const isSym = spinType === 'sym';
  const cut: KiteCutSpec = isSym ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];
  const snufferSock = sp.useSnufferSock ? clamp(sp.snufferSock, 0, 1) : 0;
  const sockBottomV = clamp(1 - snufferSock, 0.02, 1.0);
  const openFrac = clamp(1 - snufferSock, 0, 1);

  const hoistScale = rig.kiteHoist === 'fractional' ? 0.87 : 1.0;
  const sfMeters = cut.sfMeters * hoistScale;
  const smgMeters = sfMeters * cut.smgRatio;
  const sleMax = rig.spinHalyardMastT * rig.mastHeight * (isSym ? 1.02 : 0.95);

  const hoistPoint = getMastPoint(rig, rig.spinHalyardMastT);
  const halyardDrop = (1 - sp.spinHalyard) * 1.9;
  const headLocal: [number, number, number] = [
    hoistPoint[0] + leewardSign * halyardDrop * 0.30,
    hoistPoint[1] - halyardDrop,
    hoistPoint[2] - 0.24 - halyardDrop * 0.50,
  ];

  // Anchor for tack line: bowsprit tip (if bowsprit enabled), stemhead (if no bowsprit), or pole tip
  const tackAnchorLocal: [number, number, number] =
    spinType === 'asym'
      ? rig.bowspritTipLocal
      : [rig.poleTipLocal[0], rig.poleTipLocal[1], rig.poleTipLocal[2]];

  let tackLocal: [number, number, number];
  const tackEaseLen = (1 - sp.spinTackLine) * 1.75;

  if (spinType === 'asym') {
    // When tack line is all the way in (1.0), tack sits RIGHT ON the bowsprit tip / stemhead!
    // Easing tack line lifts tack and allows luff to project forward & slightly to windward!
    const easeFactor = clamp(1 - sp.spinTackLine, 0, 1);
    tackLocal = [
      tackAnchorLocal[0] + tackSign * tackEaseLen * 0.36 + leewardSign * (1 - sp.spinSheet) * 0.16 * easeFactor,
      tackAnchorLocal[1] + 0.04 + tackEaseLen * 0.84,
      tackAnchorLocal[2] - tackEaseLen * 0.30,
    ];
  } else if (spinType === 'sym') {
    if (rig.poleDetached) {
      // During a dip-pole gybe, the pole is OFF — the windward corner floats freely well FORWARD of the forestay!
      tackLocal = [
        tackSign * 2.55,
        2.75,
        BOAT_DIMS.forestayDeckZ - 1.45,
      ];
    } else {
      tackLocal = [rig.poleTipLocal[0], rig.poleTipLocal[1], rig.poleTipLocal[2]];
    }
  } else if (spinType === 'asym_pole') {
    const gapLen = (1 - sp.spinTackLine) * 0.26;
    const poleTack: [number, number, number] = [
      rig.poleTipLocal[0],
      rig.poleTipLocal[1] + 0.03 + gapLen * 0.88,
      rig.poleTipLocal[2] - gapLen * 0.32,
    ];
    const bowTack: [number, number, number] = [
      0,
      BOAT_DIMS.forestayDeckY + 0.35,
      rig.bowspritTipLocal[2] - 0.18,
    ];
    if (state.maneuver.active && state.maneuver.type === 'gybe') {
      // Smoothly glide Asym-on-Pole tack from poleTip -> bow (p=0.18..0.46) and bow -> new poleTip (p=0.78..0.96)
      // so tackLocal & rawClewZ NEVER have a 1-frame step jump at p=0.18 or p=0.78!
      const p = state.maneuver.progress;
      const bowBlend =
        p < 0.18
          ? 0
          : p < 0.46
            ? smoothstep(0.18, 0.46, p)
            : p < 0.78
              ? 1
              : 1 - smoothstep(0.78, 0.96, p);
      tackLocal = [
        lerp(poleTack[0], bowTack[0], bowBlend),
        lerp(poleTack[1], bowTack[1], bowBlend),
        lerp(poleTack[2], bowTack[2], bowBlend),
      ];
    } else {
      tackLocal = poleTack;
    }
  } else {
    tackLocal = tackAnchorLocal;
  }

  const sheetLeadLocal: [number, number, number] = [
    lerp(leewardSign * BOAT_DIMS.sternBlockX, leewardSign * BOAT_DIMS.twingDeckX, sp.spinTwingSheet * 0.72),
    lerp(BOAT_DIMS.sternBlockY, BOAT_DIMS.twingDeckY, sp.spinTwingSheet * 0.5),
    lerp(BOAT_DIMS.sternBlockZ, BOAT_DIMS.twingDeckZ, sp.spinTwingSheet * 0.75),
  ];

  const guyLeadLocal: [number, number, number] = [
    lerp(tackSign * BOAT_DIMS.sternBlockX, tackSign * BOAT_DIMS.twingDeckX, sp.spinTwingGuy * 0.85),
    lerp(BOAT_DIMS.sternBlockY, BOAT_DIMS.twingDeckY, sp.spinTwingGuy * 0.5),
    lerp(BOAT_DIMS.sternBlockZ, BOAT_DIMS.twingDeckZ, sp.spinTwingGuy * 0.82),
  ];

  // --- Aerodynamic Errors: Guy, Blanketing, Luff Curl, Over-Trim & Collapse ---
  const idealGuy = clamp((absTwaDeg - 85) / 92, 0.08, 0.94);
  const guyError =
    spinType === 'sym' || spinType === 'asym_pole' ? sp.spinGuy - idealGuy : 0;

  let blanketing = 0;
  if (main.active && absTwaDeg > 134) {
    if (spinType === 'asym') {
      const shadowStart = state.bowsprit ? 148 : 136;
      // Easing tackline helps project A2/A4 out from main wind shadow
      const tackRotateRelief = (1 - sp.spinTackLine) * 0.26 * (cut.luffRound / 1.5);
      blanketing = clamp(((absTwaDeg - shadowStart) / 26) * (1 - tackRotateRelief), 0, 0.90);
    } else {
      const underSquared = clamp(idealGuy - sp.spinGuy, 0, 1);
      blanketing = clamp(((absTwaDeg - 144) / 30) * (0.10 + underSquared * 1.45), 0, 0.88);
    }
  }

  // Optimal sheet uses the exact shared razor-edge curve for this kite type, AWA, and cut SMG!
  const idealSheet =
    spinType === 'sym' || spinType === 'asym' || spinType === 'asym_pole'
      ? computeIdealSpinSheet(spinType, absAwaDeg, cut.smgRatio)
      : 0.65;

  // Luff curl behavior: razor-edge sensitive on all reaches & broad reaches!
  // Easing ~4–7% past ideal curls the upper luff; easing ~10–14% collapses the kite cleanly!
  const reachSensitivity = isSym ? clamp(1 - (absTwaDeg - 152) / 30, 0.42, 1.0) : 1.0;
  const hardMinTwa = isSym ? 88 : 74;
  const tooHighError = clamp((hardMinTwa - absTwaDeg) / 18, 0, 1);
  const sheetEaseCurl = clamp((idealSheet - sp.spinSheet - 0.025) * 6.8 * reachSensitivity, 0, 1);
  const overSquaredPoleCurl =
    isSym && absTwaDeg < 135 ? clamp((sp.spinGuy - idealGuy - 0.22) * 1.8, 0, 0.85) : 0;
  const tackReachCurl =
    !isSym && absTwaDeg < 112 ? clamp((0.68 - sp.spinTackLine) * 0.75, 0, 0.48) : 0;

  let gybeSweep = 0;
  if (state.maneuver.active && state.maneuver.type === 'gybe') {
    gybeSweep = Math.sin(Math.PI * state.maneuver.progress);
  }

  const luffCurl = clamp(
    Math.max(sheetEaseCurl, tooHighError * 0.95, overSquaredPoleCurl, tackReachCurl) + gybeSweep * 0.45,
    0,
    1
  );

  const overTrim = clamp((sp.spinSheet - (idealSheet + 0.12)) * 2.8, 0, 1);

  // Full Collapse: triggers sharply once luff curl exceeds ~45% (~9–12% ease past razor-edge ideal!),
  // or when pointing too high, heavily blanketed, or mid-gybe
  const collapseAmount = clamp(
    Math.max(
      clamp((luffCurl - 0.42) / 0.48, 0, 1),
      clamp((blanketing - 0.48) / 0.42, 0, 1),
      tooHighError,
      gybeSweep * 0.7
    ),
    0,
    1
  );

  // --- REAL CLOTH-CONSTRAINED 3D CLEW POSITION ---
  // Never stretches wider than real SF or longer than real SLE, AND never overshoots PAST
  // sheetLeadLocal (so trimming spinSheet -> 1.0 ALWAYS pulls the clew monotonically closer to the lead block!).
  const sheetEase = 1 - sp.spinSheet;
  const maxFootChord = sfMeters * (isSym ? 0.86 : 0.82);
  const maxLeechChord = sleMax * 0.96;

  // Helper: clamp any candidate clew strictly outside shrouds/hull gunwale, foot chord sphere, and leech chord sphere
  const clampClewToSailEnvelope = (cx: number, cy: number, cz: number): [number, number, number] => {
    let x = cx, y = cy, z = cz;
    // Spinnaker sheets run OUTSIDE the shrouds; keep clew cleanly outside the chainplates/rail forward of the cockpit
    // and smoothly tapering to the stern block aft of the shrouds (prevents shroud-detour rope lengthening at >84% trim!)
    const shroudZ = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;
    if (z > BOAT_DIMS.bowZ + 1.4) {
      const aftBlend = smoothstep(shroudZ + 0.4, BOAT_DIMS.sternBlockZ - 0.5, z);
      const minAbsX = lerp(BOAT_DIMS.shroudChainplateX + 0.14, BOAT_DIMS.sternBlockX + 0.08, aftBlend);
      if (Math.abs(x) < minAbsX) {
        x = leewardSign * minAbsX;
      }
    }
    const dxTC = x - tackLocal[0], dyTC = y - tackLocal[1], dzTC = z - tackLocal[2];
    const distTC = Math.hypot(dxTC, dyTC, dzTC);
    if (distTC > maxFootChord && distTC > 1e-4) {
      const s = maxFootChord / distTC;
      x = tackLocal[0] + dxTC * s;
      y = tackLocal[1] + dyTC * s;
      z = tackLocal[2] + dzTC * s;
    }
    const dxHC = x - headLocal[0], dyHC = y - headLocal[1], dzHC = z - headLocal[2];
    const distHC = Math.hypot(dxHC, dyHC, dzHC);
    if (distHC > maxLeechChord && distHC > 1e-4) {
      const s = maxLeechChord / distHC;
      x = headLocal[0] + dxHC * s;
      y = headLocal[1] + dyHC * s;
      z = headLocal[2] + dzHC * s;
    }
    return [x, y, z];
  };

  let rawClewX: number;
  let rawClewY: number;
  let rawClewZ: number;

  if (isSym) {
    // Symmetric kite: sweeping clew forward when eased, and at high trim pulling directly toward
    // the active sheetLeadLocal (stern block OR midship twing!) without EVER overshooting aft/inboard past it!
    const clewYawDeg = lerp(160, 14, Math.pow(sheetEase, 0.90));
    const clewYawRad = degToRad(clewYawDeg);
    const clewHorizR = clamp(sfMeters * lerp(0.57, 0.51, sheetEase) * (1 - sp.spinTwingSheet * 0.08), 3.0, 5.55);
    rawClewX = leewardSign * Math.sin(clewYawRad) * clewHorizR;
    rawClewZ = BOAT_DIMS.mastBaseZ - 0.35 - Math.cos(clewYawRad) * clewHorizR;
    rawClewY = clamp(
      lerp(1.50, 5.35, sheetEase) - sp.spinTwingSheet * 1.45,
      1.30,
      5.45
    );
  } else {
    // Asymmetric kite (A-sail): smooth near-linear sheet payout across the full working range (8.5°..114°)
    // so every 5% ease visibly projects the clew forward ~5° and takes the luff right across the curl edge!
    const footChord = sfMeters * lerp(0.77, 0.70, sheetEase);
    const footAngleDeg = clamp(lerp(8.5, 114.0, Math.pow(sheetEase, 1.04)) - sp.spinTwingSheet * 5, 7.0, 114);
    const footAngleRad = degToRad(footAngleDeg);
    rawClewX = leewardSign * Math.sin(footAngleRad) * footChord;
    rawClewZ = tackLocal[2] + Math.cos(footAngleRad) * footChord;
    rawClewY = clamp(
      lerp(5.25, 1.45, sp.spinSheet) - sp.spinTwingSheet * 1.45,
      1.30,
      5.45
    );
  }

  // Never allow the kinematic clew target to overshoot AFT past the active lead block (e.g. midship twing!),
  // and pull smoothly onto the exact active lead block at high trim (spinSheet > 0.68) so strapping the sheet
  // to 100% ALWAYS shortens the sheet monotonically without altering normal flying trim (0.0..0.68)!
  if (rawClewZ > sheetLeadLocal[2]) {
    rawClewZ = sheetLeadLocal[2];
  }
  const leadHomeBlend = smoothstep(0.68, 1.0, sp.spinSheet);
  if (leadHomeBlend > 0.001) {
    const [leadTightX, leadTightY, leadTightZ] = clampClewToSailEnvelope(
      sheetLeadLocal[0],
      Math.max(1.30, sheetLeadLocal[1] + 0.32),
      sheetLeadLocal[2]
    );
    rawClewX = lerp(rawClewX, leadTightX, leadHomeBlend);
    rawClewY = lerp(rawClewY, leadTightY, leadHomeBlend);
    rawClewZ = lerp(rawClewZ, leadTightZ, leadHomeBlend);
  }

  [rawClewX, rawClewY, rawClewZ] = clampClewToSailEnvelope(rawClewX, rawClewY, rawClewZ);

  // Apply gybe sweep and Snuffer Sock collapse to clew
  const snufferCollapse = Math.pow(clamp((snufferSock - 0.35) / 0.65, 0, 1), 1.35);
  const sockFootX = lerp(tackLocal[0], headLocal[0], 0.08);
  const sockFootY = tackLocal[1] + 0.15;
  const sockFootZ = lerp(tackLocal[2], headLocal[2], 0.08);

  let clewPreSock: [number, number, number];
  if (isSym && state.maneuver.active && state.maneuver.type === 'gybe') {
    // During Sym dip-pole gybe, smoothly blend clew forward ahead of the forestay while pole is detached
    // (p=0.18..0.34) and smoothly back to normal sheet trim as pole re-engages (p=0.78..0.96) — ZERO 1-frame snap!
    const p = state.maneuver.progress;
    const floatBlend =
      p < 0.18
        ? 0
        : p < 0.34
          ? smoothstep(0.18, 0.34, p)
          : p < 0.78
            ? 1
            : 1 - smoothstep(0.78, 0.96, p);
    const floatClewX = leewardSign * 2.55;
    const floatClewY = 2.75;
    const floatClewZ = BOAT_DIMS.forestayDeckZ - 1.45;
    clewPreSock = [
      lerp(rawClewX, floatClewX, floatBlend),
      lerp(rawClewY, floatClewY, floatBlend),
      lerp(rawClewZ, floatClewZ, floatBlend),
    ];
  } else if (!isSym && state.maneuver.active && state.maneuver.type === 'gybe') {
    // REAL ASYMMETRIC BOW-AROUND GYBE (Asym Bowsprit & Asym-on-Pole):
    // Ease old sheet so clew floats FORWARD ahead of the forestay/bowsprit, sweep smoothly across
    // centerline in front of the forestay (NEVER wrapping behind forestay!), then sheet onto new leeward side!
    const p = state.maneuver.progress;
    const oldLee = state.maneuver.startTwaDeg >= 0 ? -1 : 1;
    const newLee = -oldLee;
    const uCross = smoothstep(0.26, 0.74, p);
    const sideSmooth = lerp(oldLee, newLee, uCross);
    const frontBell = Math.sin(Math.PI * uCross); // Peaks at p=0.50 right in front of the bow!
    const absClewX = Math.max(2.2, Math.abs(rawClewX));
    const bowFrontZ = Math.min(BOAT_DIMS.forestayDeckZ - 1.65, rig.bowspritTipLocal[2] - 0.55);
    clewPreSock = [
      sideSmooth * absClewX,
      lerp(rawClewY, Math.max(rawClewY, 3.05), frontBell * 0.7),
      lerp(rawClewZ, bowFrontZ, Math.pow(frontBell, 0.75)),
    ];
  } else {
    clewPreSock = [
      lerp(rawClewX, leewardSign * 1.4, gybeSweep * 0.55),
      rawClewY + gybeSweep * 0.35,
      lerp(rawClewZ, tackAnchorLocal[2] - 0.8, gybeSweep * 0.65),
    ];
  }
  const clewLocal: [number, number, number] = [
    lerp(clewPreSock[0], sockFootX + leewardSign * 0.16, snufferCollapse),
    lerp(clewPreSock[1], sockFootY, snufferCollapse),
    lerp(clewPreSock[2], sockFootZ + 0.12, snufferCollapse),
  ];

  // Roll oscillation (death-roll tendency deep downwind when twings & sym pole downhaul are off!)
  const rollOscillation =
    active && absTwaDeg > 135 && openFrac > 0.2
      ? clamp(
          ((absTwaDeg - 135) / 40) *
            (1 - sp.spinTwingSheet * 0.72) *
            (1 - sp.spinTwingGuy * 0.22) *
            (1 - (isSym ? sp.poleDownhaul * 0.28 : 0)),
          0,
          1
        ) *
        Math.sin(timeSec * 2.1) *
        (1 - collapseAmount * 0.6)
      : 0;

  // Wind pressure fill (drops dramatically during collapse/blanketing/snuffing!)
  const windFill = clamp(aws / 7.5, 0.28, 1.0);
  const fullness = clamp(
    windFill *
      cut.fullnessMult *
      (1 - blanketing * 0.68) *
      (1 - collapseAmount * 0.62) *
      (1 - luffCurl * 0.22) *
      (1 - overTrim * 0.18) *
      (0.22 + 0.78 * openFrac),
    0.14,
    1.18
  );

  // Effective luff round: easing tackline increases luff projection & rotation; tightening tackline straightens luff!
  const tackLineMult = isSym
    ? 1.0 - (sp.poleToppingLift - 0.5) * 0.25 // raising pole flattens/opens upper sym shoulders slightly
    : lerp(1.32, 0.66, sp.spinTackLine);
  const luffRound = cut.luffRound * hoistScale * tackLineMult * (1 - collapseAmount * 0.45);

  const clewLevelError = isSym ? Math.abs(tackLocal[1] - clewLocal[1]) / 3.0 : 0;
  const shoulderWidth = cut.smgRatio * hoistScale * (1 - sp.spinTwingSheet * 0.10);

  // Cut angle-range fit bonus/penalty
  const angleMismatch =
    absTwaDeg < cut.idealMinTwa
      ? clamp((cut.idealMinTwa - absTwaDeg) / 35, 0, 0.28)
      : absTwaDeg > cut.idealMaxTwa
        ? clamp((absTwaDeg - cut.idealMaxTwa) / 35, 0, 0.28)
        : 0;

  const luffTelltale = [0.28, 0.55, 0.80].map((v) => {
    if (v > sockBottomV) return 0;
    if (collapseAmount > 0.45) return -1;
    if (luffCurl > 0.22 + (1 - v) * 0.22) return -1;
    if (blanketing > 0.52) return 0;
    return 1;
  });
  const leechTelltale = [0.28, 0.55, 0.80].map((v) => {
    if (v > sockBottomV) return 0;
    if (overTrim > 0.32 || sp.spinTwingSheet > 0.82) return 0;
    if (blanketing > 0.55 || collapseAmount > 0.55) return 0;
    return 1;
  });

  let eff = 1.0;
  eff -= luffCurl * 0.48;
  eff -= collapseAmount * 0.45;
  eff -= overTrim * 0.42;
  eff -= blanketing * 0.65;
  eff -= angleMismatch * 0.55;
  eff -= Math.abs(guyError) * 0.35;
  eff -= clewLevelError * 0.18;
  eff -= Math.abs(rollOscillation) * 0.12;

  const efficiency = active && openFrac > 0.04 ? clamp(eff, 0.08, 1) : 0;

  return {
    active,
    type: spinType,
    cutId: cut.id,
    snufferSock,
    sockBottomV,
    areaScale: cut.areaScale,
    sfMeters,
    smgMeters,
    draftPos: cut.draftPos,
    luffRound,
    tackAnchorLocal,
    tackLocal,
    clewLocal,
    headLocal,
    sheetLeadLocal,
    guyLeadLocal,
    fullness,
    shoulderWidth,
    luffCurl,
    collapseAmount,
    overTrim,
    blanketing,
    rollOscillation,
    idealSheet,
    efficiency,
    luffTelltale,
    leechTelltale,
  };
}

function solveStaysail(
  state: AppState,
  active: boolean,
  rig: RigState,
  absTwaDeg: number,
  absAwaDeg: number,
  aws: number,
  leewardSign: 1 | -1
): StaysailAeroState {
  const gs = state.staysail;
  const sideSign = leewardSign;
  const stayMastT = rig.rigType === 'fractional' ? 0.72 : 0.78;
  const tackLocal = getStaysailStayPoint(rig, 0, leewardSign);
  const headLocal = getStaysailStayPoint(rig, 0.985, leewardSign);

  const footLength = 3.25;
  const leadZ = lerp(2.25, 0.85, gs.gsLead);
  const leadPointLocal: [number, number, number] = [
    sideSign * (BOAT_DIMS.jibTrackX + 0.24),
    BOAT_DIMS.jibTrackY + 0.08,
    leadZ,
  ];
  // Real sheet-lead geometry: GS sheet pulls clew monotonically onto the line to its active lead block
  // (never inboard past leadPointLocal.x, so trimming gsSheet -> 1.0 NEVER lengthens the rope!).
  const gsLeadAngleDeg = radToDeg(
    Math.atan2(Math.abs(leadPointLocal[0]), Math.max(0.5, leadPointLocal[2] - tackLocal[2]))
  );
  const sheetAngleDeg = lerp(64, clamp(gsLeadAngleDeg, 8, 28), gs.gsSheet);
  const sheetAngleRad = degToRad(sheetAngleDeg);
  // High-cut reaching clew sits cleanly above deck/rail (~2.0..2.7m)
  const clewY = lerp(2.65, 2.05, gs.gsSheet) - (gs.gsLead - 0.5) * 0.25;
  let gsClewX = sideSign * Math.sin(sheetAngleRad) * footLength;
  let gsClewZ = tackLocal[2] + Math.cos(sheetAngleRad) * footLength;
  if (state.maneuver.active) {
    const p = state.maneuver.progress;
    const startSide = state.maneuver.startTwaDeg >= 0 ? -1 : 1;
    const endSide = -startSide;
    const uCross = smoothstep(0.28, 0.72, p);
    const sideSmooth = lerp(startSide, endSide, uCross);
    const midBell = 1 - Math.abs(sideSmooth);
    gsClewX = sideSmooth * Math.sin(sheetAngleRad) * footLength;
    gsClewZ = lerp(gsClewZ, Math.min(gsClewZ, BOAT_DIMS.mastBaseZ - 0.48), Math.pow(midBell, 0.7));
  }
  const clewLocal: [number, number, number] = [gsClewX, clewY, gsClewZ];

  const windFactor = clamp((aws - 6) / 22, 0, 1);
  const camberDepth = clamp(0.115 - gs.gsHalyard * 0.025 + (1 - gs.gsLead) * 0.015, 0.075, 0.165);
  const draftPos = clamp(0.51 - gs.gsHalyard * 0.16 + windFactor * 0.03, 0.33, 0.53);
  const gsCrossFade = state.maneuver.active
    ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
    : 1.0;
  const twistDeg = clamp((lerp(22, 6, gs.gsSheet) + (0.5 - gs.gsLead) * 14) * gsCrossFade, state.maneuver.active ? 0 : 3, 28);
  const twistRad = degToRad(twistDeg);

  const idealAoa = lerp(14, 24, clamp((absAwaDeg - 35) / 60, 0, 1));
  const windwardTelltale: number[] = [];
  const leewardTelltale: number[] = [];
  const leechTelltale: number[] = [];
  let luffSum = 0;
  let stallSum = 0;
  for (const v of [0.25, 0.52, 0.78]) {
    const localChord = sheetAngleDeg + twistDeg * Math.pow(v, 1.1);
    const localAoa = absAwaDeg - localChord;
    if (localAoa < 8) {
      windwardTelltale.push(-1);
      leewardTelltale.push(1);
      leechTelltale.push(-0.6);
      luffSum += clamp((9 - localAoa) / 14, 0, 1);
    } else if (localAoa > idealAoa + 11) {
      windwardTelltale.push(1);
      leewardTelltale.push(0);
      leechTelltale.push(0);
      stallSum += clamp((localAoa - (idealAoa + 10)) / 20, 0, 1);
    } else {
      windwardTelltale.push(1);
      leewardTelltale.push(1);
      leechTelltale.push(1);
    }
  }
  const luffingAmount = clamp(luffSum / 3, 0, 1);
  const stallAmount = clamp(stallSum / 3, 0, 1);
  const deadRunPenalty = absTwaDeg > 145 ? clamp((absTwaDeg - 145) / 30, 0, 0.55) : 0;
  const efficiency = active ? clamp(1 - luffingAmount * 0.62 - stallAmount * 0.40 - deadRunPenalty, 0.12, 1.0) : 0;

  return {
    active,
    sideSign,
    stayMastT,
    tackLocal,
    headLocal,
    clewLocal,
    leadPointLocal,
    footLength,
    camberDepth,
    draftPos,
    twistRad,
    luffingAmount,
    stallAmount,
    efficiency,
    sheetingAngleDeg: sheetAngleDeg,
    windwardTelltale,
    leewardTelltale,
    leechTelltale,
  };
}

function buildDiagnostics(
  state: AppState,
  rig: RigState,
  main: MainAeroState,
  genoa: GenoaAeroState,
  spinnaker: SpinnakerAeroState,
  staysail: StaysailAeroState,
  absTwaDeg: number,
  absAwaDeg: number,
  effectiveTwsKnots: number
): SailDiagnostic[] {
  const list: SailDiagnostic[] = [];

  if (main.active) {
    let status: SailDiagnostic['status'] = 'optimal';
    let summary =
      rig.rigType === 'fractional' && state.main.backstay > 0.65
        ? 'Mast bent & main flattened — clean leech flow'
        : 'Clean attached flow across leech';

    if (absTwaDeg < 30) {
      status = 'alert';
      summary = 'In irons — head-to-wind flogging';
    } else if (main.luffingAmount > 0.35) {
      status = 'alert';
      summary = 'Luffing — trim mainsheet or pull traveler up';
    } else if (main.leechHook > 0.04) {
      status = 'warning';
      summary = 'Leech hooked & stalled — ease leech line';
    } else if (main.leechFlutter > 0.45) {
      status = 'warning';
      summary = 'Leech fluttering — snug leech line';
    } else if (main.stallAmount > 0.38) {
      status = 'warning';
      summary = 'Over-trimmed / stalled — ease sheet or traveler';
    } else if (main.luffWrinkles > 0.45) {
      status = 'warning';
      summary = 'Luff wrinkles & draft aft — trim halyard or cunningham';
    } else if (state.main.backstay > 0.8 && absTwaDeg > 110) {
      status = 'warning';
      summary = 'Heavy backstay downwind — ease for deeper power';
    }

    const reefTag = main.reefLevel > 0 ? `Reef ${main.reefLevel} • ` : '';
    const metrics = `${reefTag}Depth ${(main.camberDepth * 100).toFixed(1)}% @ ${(main.draftPos * 100).toFixed(0)}% • Twist ${radToDeg(main.twistRad).toFixed(0)}°`;
    list.push({ sail: 'Mainsail', status, summary, metrics });
  }

  if (genoa.active) {
    let status: SailDiagnostic['status'] = 'optimal';
    let summary = genoa.furlAmount >= 0.96
      ? 'Completely furled onto forestay'
      : genoa.wingOnWingActive
        ? 'Wing-on-wing — poled out in clear windward air'
        : 'Windward & leeward telltales streaming aft';

    if (genoa.furlAmount >= 0.96) {
      status = 'optimal';
    } else if (absTwaDeg < 30) {
      status = 'alert';
      summary = 'In irons — backwinding / flogging';
    } else if (genoa.furlAmount > 0.25 && state.genoa.jibCar < 0.58) {
      status = 'warning';
      summary = 'Partially furled — slide jib car forward to match higher clew';
    } else if (genoa.blanketing > 0.35) {
      status = 'warning';
      summary = 'Blanketed behind mainsail — enable Wing-on-Wing!';
    } else if (genoa.wingOnWingActive && genoa.luffingAmount > 0.3) {
      status = 'warning';
      summary = 'Too high for Wing-on-Wing — bear away deeper';
    } else if (genoa.luffingAmount > 0.32) {
      status = 'alert';
      summary =
        genoa.windwardTelltale[2] < 0 && genoa.windwardTelltale[0] > 0
          ? 'Upper luff breaking — move jib car forward or trim sheet'
          : 'Windward telltales lifting — trim genoa sheet';
    } else if (genoa.stallAmount > 0.32) {
      status = 'warning';
      summary =
        genoa.leewardTelltale[2] === 0 && genoa.leewardTelltale[0] === 1
          ? 'Upper leech closed/stalled — move jib car aft'
          : 'Leeward telltales stalled — ease sheet or outhaul';
    } else if (genoa.luffWrinkles > 0.45) {
      status = 'warning';
      summary = 'Luff scallops & draft aft — tighten halyard / cunningham';
    } else if (state.genoa.useInhauler && state.genoa.inhauler > 0.72 && absAwaDeg > 48) {
      status = 'warning';
      summary = 'Inhauler choking slot — ease inhauler off the wind';
    } else if (genoa.cutId === 'J1' && effectiveTwsKnots > 17) {
      status = 'warning';
      summary = 'J1 Light overpowered in fresh breeze — change down to J2/J3';
    } else if (genoa.cutId === 'J4' && effectiveTwsKnots < 13) {
      status = 'warning';
      summary = 'J4 Heavy underpowered in light/med air — switch up to J1/J2';
    }

    const furlTag = genoa.furlAmount > 0.02 ? `Furled ${Math.round(genoa.furlAmount * 100)}% • ` : '';
    const metrics = `${genoa.cutId} • ${furlTag}Depth ${(genoa.camberDepth * 100).toFixed(1)}% @ ${(genoa.draftPos * 100).toFixed(0)}% • Twist ${radToDeg(genoa.twistRad).toFixed(0)}°`;
    list.push({ sail: 'Genoa', status, summary, metrics });
  }

  if (spinnaker.active) {
    let status: SailDiagnostic['status'] = 'optimal';
    let summary =
      spinnaker.snufferSock >= 0.95
        ? `${spinnaker.cutId} snuffed cleanly inside sock`
        : spinnaker.snufferSock > 0.08
          ? `Snuffer sock ${Math.round(spinnaker.snufferSock * 100)}% — controlling hoist/douse`
          : 'Shoulders projected, luff right on edge of curl';

    if (spinnaker.snufferSock >= 0.95) {
      status = 'optimal';
    } else if (spinnaker.snufferSock > 0.08) {
      status = 'warning';
    } else if (spinnaker.blanketing > 0.42) {
      status = 'alert';
      summary =
        spinnaker.type === 'asym'
          ? state.bowsprit
            ? 'Blanketed by mainsail — heat up or ease tackline'
            : 'Blanketed behind main — enable bowsprit or heat up'
          : 'Shadowed by main — square pole further aft with guy';
    } else if (spinnaker.luffCurl > 0.45) {
      status = 'alert';
      summary =
        absTwaDeg < 76
          ? 'Too close to wind for spinnaker — bear away!'
          : 'Luff curling/collapsing — trim spinnaker sheet';
    } else if (spinnaker.overTrim > 0.35) {
      status = 'warning';
      summary = 'Over-sheeted / choked exit — ease sheet until luff starts to curl';
    } else if (Math.abs(spinnaker.rollOscillation) > 0.45) {
      status = 'warning';
      summary = 'Spinnaker rolling — trim sheet & guy twings down';
    }

    const fillPct = Math.round(spinnaker.fullness * 100);
    const curlPct = Math.round(spinnaker.luffCurl * 100);
    const hoistLabel = rig.kiteHoist === 'fractional' ? 'Frac' : 'MH';
    const sockTag = spinnaker.snufferSock > 0.04 ? ` • Sock ${Math.round(spinnaker.snufferSock * 100)}%` : '';
    const metrics = `${spinnaker.cutId} (${hoistLabel}) • Fill ${fillPct}% • Curl ${curlPct}%${sockTag}`;
    list.push({ sail: 'Spinnaker', status, summary, metrics });
  }

  if (staysail.active) {
    let status: SailDiagnostic['status'] = 'optimal';
    let summary = 'Inner slot filled — boosting reaching speed';
    if (absTwaDeg > 148) {
      status = 'warning';
      summary = 'Deep run — drop GS so it doesn’t choke downwind flow';
    } else if (effectiveTwsKnots < 7.5 && absAwaDeg > 45) {
      status = 'warning';
      summary = 'Light air (<7.5 kt) — drop GS to avoid choking slot';
    } else if (staysail.luffingAmount > 0.35) {
      status = 'alert';
      summary = 'GS luffing — trim GS sheet or move lead forward';
    } else if (staysail.stallAmount > 0.38) {
      status = 'warning';
      summary = 'GS over-trimmed — ease GS sheet or move lead aft';
    }
    const metrics = `Depth ${(staysail.camberDepth * 100).toFixed(1)}% @ ${(staysail.draftPos * 100).toFixed(0)}% • Twist ${radToDeg(staysail.twistRad).toFixed(0)}°`;
    list.push({ sail: 'Genoa Staysail (GS)', status, summary, metrics });
  }

  return list;
}

/**
 * Smoothly trims all active sail control lines toward ideal baseline for the current
 * live course (`absTwaDeg`) and wind speed (`twsKnots`), preserving user-configured rig
 * rake, furling/snuffing, and optional line toggles (inhauler/outhauler/snuffer).
 */
export function stepAutoTrim(
  state: AppState,
  absTwaDeg: number,
  twsKnots: number,
  dt: number
): void {
  const ideal = computeIdealTrim(
    state.rigType,
    state.foresail,
    state.bowsprit,
    clamp(absTwaDeg, 25, 178),
    clamp(twsKnots, 5, 30),
    {
      mainUp: state.mainUp,
      mainReef: state.mainReef,
      staysailUp: state.staysailUp,
      wingOnWing: state.wingOnWing,
      jibCut: state.jibCut,
      asymCut: state.asymCut,
      symCut: state.symCut,
      furlAmount: state.genoa.furlAmount,
      snufferSock: state.spinnaker.useSnufferSock ? state.spinnaker.snufferSock : 0,
    }
  );
  const a = clamp(1 - Math.exp(-dt * 4.2), 0.04, 0.65);

  // Mainsail & backstay (preserve static turnbuckle mastRake!)
  state.main.mainSheet = lerp(state.main.mainSheet, ideal.main.mainSheet, a);
  state.main.traveler = lerp(state.main.traveler, ideal.main.traveler, a);
  state.main.mainCunningham = lerp(state.main.mainCunningham, ideal.main.mainCunningham, a);
  state.main.mainHalyard = lerp(state.main.mainHalyard, ideal.main.mainHalyard, a);
  state.main.outhaul = lerp(state.main.outhaul, ideal.main.outhaul, a);
  state.main.boomVang = lerp(state.main.boomVang, ideal.main.boomVang, a);
  state.main.leechLine = lerp(state.main.leechLine, ideal.main.leechLine, a);
  state.main.backstay = lerp(state.main.backstay, ideal.main.backstay, a);

  // Genoa (preserve user's furlAmount and useInhauler/useOuthauler toggles!)
  state.genoa.jibSheet = lerp(state.genoa.jibSheet, ideal.genoa.jibSheet, a);
  state.genoa.jibCunningham = lerp(state.genoa.jibCunningham, ideal.genoa.jibCunningham, a);
  state.genoa.jibHalyard = lerp(state.genoa.jibHalyard, ideal.genoa.jibHalyard, a);
  state.genoa.jibCar = lerp(state.genoa.jibCar, ideal.genoa.jibCar, a);
  if (state.genoa.useInhauler) {
    state.genoa.inhauler = lerp(state.genoa.inhauler, ideal.genoa.inhauler, a);
  }
  if (state.genoa.useOuthauler) {
    state.genoa.outhauler = lerp(state.genoa.outhauler, ideal.genoa.outhauler, a);
  }

  // Spinnaker (preserve user's snuffer sock setting!)
  state.spinnaker.spinSheet = lerp(state.spinnaker.spinSheet, ideal.spinnaker.spinSheet, a);
  state.spinnaker.spinGuy = lerp(state.spinnaker.spinGuy, ideal.spinnaker.spinGuy, a);
  state.spinnaker.spinTackLine = lerp(state.spinnaker.spinTackLine, ideal.spinnaker.spinTackLine, a);
  state.spinnaker.spinHalyard = lerp(state.spinnaker.spinHalyard, ideal.spinnaker.spinHalyard, a);
  state.spinnaker.spinTwingSheet = lerp(state.spinnaker.spinTwingSheet, ideal.spinnaker.spinTwingSheet, a);
  state.spinnaker.spinTwingGuy = lerp(state.spinnaker.spinTwingGuy, ideal.spinnaker.spinTwingGuy, a);
  state.spinnaker.poleToppingLift = lerp(state.spinnaker.poleToppingLift, ideal.spinnaker.poleToppingLift, a);
  state.spinnaker.poleDownhaul = lerp(state.spinnaker.poleDownhaul, ideal.spinnaker.poleDownhaul, a);
  state.spinnaker.poleCar = lerp(state.spinnaker.poleCar, ideal.spinnaker.poleCar, a);

  // Genoa Staysail (GS)
  state.staysail.gsSheet = lerp(state.staysail.gsSheet, ideal.staysail.gsSheet, a);
  state.staysail.gsHalyard = lerp(state.staysail.gsHalyard, ideal.staysail.gsHalyard, a);
  state.staysail.gsLead = lerp(state.staysail.gsLead, ideal.staysail.gsLead, a);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
