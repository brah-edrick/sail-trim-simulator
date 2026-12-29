import {
  BOAT_DIMS,
  clamp,
  clampMainVertexToRig,
  clampSpinVertexOutOfForetriangle,
  getForestayPoint,
  getFullMainChord,
  getMainClewT,
  getMastPoint,
  getStaysailStayPoint,
  lerp,
} from '../physics';
import {
  ASYM_CUTS,
  AppState,
  JIB_CUTS,
  KiteCutSpec,
  PhysicsOutput,
  RigState,
  SYM_CUTS,
} from '../types';
import { BoatSceneHandle } from '../scene/boat';
import {
  ClothAeroTotals,
  PinConstraint,
  RopeTether,
  SailClothSim,
  SailSliceProfile,
} from './clothSolver';
import { buildWindFieldContext } from './windField';

export interface LiveSailTelemetry {
  mainProfiles: SailSliceProfile[];
  genoaProfiles: SailSliceProfile[];
  spinProfiles: SailSliceProfile[];
  staysailProfiles: SailSliceProfile[];
  mainTotals: ClothAeroTotals;
  genoaTotals: ClothAeroTotals;
  spinTotals: ClothAeroTotals;
  staysailTotals: ClothAeroTotals;
  /** Real simulated corner coordinates so 3D control lines attach directly to the cloth! */
  mainHead: [number, number, number];
  mainClew: [number, number, number];
  genoaHead: [number, number, number];
  genoaClew: [number, number, number];
  spinHead: [number, number, number];
  spinTack: [number, number, number];
  spinClew: [number, number, number];
  staysailHead: [number, number, number];
  staysailClew: [number, number, number];
  /** Physics-derived telltale states (+1 attached, 0 stalled, -1 luffing) */
  mainLeechTelltales: number[];
  genoaWindTelltales: number[];
  genoaLeeTelltales: number[];
  genoaLeechTelltales: number[];
  spinLuffTelltales: number[];
  spinLeechTelltales: number[];
  gsWindTelltales: number[];
  gsLeeTelltales: number[];
  gsLeechTelltales: number[];
  /** Physics-derived real boat speed & signed 3D aerodynamic roll angle */
  aeroEfficiency: number;
  aeroHeelDeg: number;
  aeroRollRad: number;
  /** 0..1 live simulated spinnaker fill/attachment factor (0 when collapsed, shadowed, or stalled!) */
  spinFillFactor: number;
}

export const MAIN_SIM_U = 16;
export const MAIN_SIM_V = 22;
export const GENOA_SIM_U = 14;
export const GENOA_SIM_V = 20;
export const SPIN_SIM_U = 18;
export const SPIN_SIM_V = 20;
export const STAYSAIL_SIM_U = 12;
export const STAYSAIL_SIM_V = 16;

function evalAirfoil(u: number, draftPos: number): number {
  const x = clamp(u, 0, 1);
  const p = clamp(draftPos, 0.25, 0.65);
  if (x <= 0 || x >= 1) return 0;
  return x < p ? Math.sin(((x / p) * Math.PI) / 2) : Math.cos((((x - p) / (1 - p)) * Math.PI) / 2);
}

/**
 * Coordinates the 3 coupled XPBD cloth simulators (Mainsail, Genoa, Spinnaker),
 * real 3D rope tethers, rig/foretriangle collisions, and live aerodynamic force integration.
 */
export class SailPhysicsEngine {
  readonly mainSim: SailClothSim;
  readonly genoaSim: SailClothSim;
  readonly spinSim: SailClothSim;
  readonly staysailSim: SailClothSim;

  private lastMainCutKey = '';
  private lastGenoaCutKey = '';
  private lastSpinCutKey = '';
  private lastStaysailCutKey = '';
  private lastTackSign: 1 | -1 = 1;

  // Smoothed 3D aerodynamic roll angle (models hull roll inertia responding to real 3D sail force vectors!)
  private smoothedAeroRollRad = 0;

  readonly telemetry: LiveSailTelemetry;

  constructor() {
    // 1. Mainsail: Stiff ~11 oz carbon/Dacron racing laminate (~0.38 kg/m²) + 4 fiberglass battens!
    // Zero rubber stretch (LRA enabled), crisp foil shape, true weight & inertia!
    this.mainSim = new SailClothSim({
      kind: 'main',
      segU: MAIN_SIM_U,
      segV: MAIN_SIM_V,
      arealDensityKgM2: 0.38,
      addedAirDensityKgM2: 0.022,
      clewSheetMassKg: 0.55,
      velDamp: 0.950,
      aeroLoadScale: 1.45,
      warpCompliance: 0.000005,
      weftCompliance: 0.000005,
      shearCompliance: 0.00018,
      bendCompliance: 0.00055,
      enableLra: true,
      lraCompliance: 0.0,
      battenRows: [5, 10, 14, 18],
      battenStartU: [0.42, 0.36, 0.0, 0.0],
      battenCompliance: 0.00008,
      leechEdgeCompliance: 0.000015,
    });

    // 2. Genoa: Medium-stiff ~8 oz racing laminate headsail (~0.28 kg/m²) + clew hardware/sheets!
    this.genoaSim = new SailClothSim({
      kind: 'genoa',
      segU: GENOA_SIM_U,
      segV: GENOA_SIM_V,
      arealDensityKgM2: 0.28,
      addedAirDensityKgM2: 0.020,
      clewSheetMassKg: 1.15,
      velDamp: 0.954,
      aeroLoadScale: 1.50,
      warpCompliance: 0.000012,
      weftCompliance: 0.000012,
      shearCompliance: 0.00035,
      bendCompliance: 0.0016,
      enableLra: true,
      lraCompliance: 0.00001,
      leechEdgeCompliance: 0.000025,
    });

    // 3. Spinnaker: Cut-specific ripstop nylon (0.5 oz A1/S1 .. 1.5 oz A4/S4) + hanging sheet weight + FSI air inertia!
    // Low vertical fall damping lets true gravity drop collapsed cloth & sheets briskly instead of floating,
    // while volumetric cavity fill inertia (τ_fill = C·L/V) makes filling weighty & breeze-dependent!
    this.spinSim = new SailClothSim({
      kind: 'spinnaker',
      segU: SPIN_SIM_U,
      segV: SPIN_SIM_V,
      arealDensityKgM2: 0.046,
      addedAirDensityKgM2: 0.042,
      clewSheetMassKg: 0.72,
      velDamp: 0.984,
      aeroLoadScale: 2.15,
      warpCompliance: 0.000022,
      weftCompliance: 0.000022,
      shearCompliance: 0.0014,
      bendCompliance: 0.042,
      enableLra: false,
      lraCompliance: 0.00003,
      leechEdgeCompliance: 0.000022,
    });

    // 4. Genoa Staysail (GS): Light-medium ~6 oz laminate inner staysail (~0.21 kg/m²)
    this.staysailSim = new SailClothSim({
      kind: 'genoa',
      segU: STAYSAIL_SIM_U,
      segV: STAYSAIL_SIM_V,
      arealDensityKgM2: 0.21,
      addedAirDensityKgM2: 0.018,
      clewSheetMassKg: 0.70,
      velDamp: 0.954,
      aeroLoadScale: 1.48,
      warpCompliance: 0.000014,
      weftCompliance: 0.000014,
      shearCompliance: 0.00038,
      bendCompliance: 0.0018,
      enableLra: true,
      lraCompliance: 0.000012,
      leechEdgeCompliance: 0.000028,
    });

    this.telemetry = {
      mainProfiles: [],
      genoaProfiles: [],
      spinProfiles: [],
      staysailProfiles: [],
      mainTotals: this.mainSim.totals,
      genoaTotals: this.genoaSim.totals,
      spinTotals: this.spinSim.totals,
      staysailTotals: this.staysailSim.totals,
      mainHead: [0, 14, -0.7],
      mainClew: [0, 2.3, 3.7],
      genoaHead: [0, 12, -0.7],
      genoaClew: [-1.5, 2.1, -0.5],
      spinHead: [0, 14, -0.7],
      spinTack: [0, 1.5, -7.4],
      spinClew: [-2.5, 2.5, -2.0],
      staysailHead: [0, 10.2, -0.7],
      staysailClew: [-1.3, 2.3, -0.4],
      mainLeechTelltales: [1, 1, 1, 1],
      genoaWindTelltales: [1, 1, 1],
      genoaLeeTelltales: [1, 1, 1],
      genoaLeechTelltales: [1, 1, 1],
      spinLuffTelltales: [1, 1, 1],
      spinLeechTelltales: [1, 1, 1],
      gsWindTelltales: [1, 1, 1],
      gsLeeTelltales: [1, 1, 1],
      gsLeechTelltales: [1, 1, 1],
      aeroEfficiency: 0.9,
      aeroHeelDeg: 14,
      aeroRollRad: 0,
      spinFillFactor: 0,
    };
  }

  /**
   * Step all active cloth membranes and update live telemetry.
   */
  step(
    dt: number,
    state: AppState,
    phys: PhysicsOutput,
    boat: BoatSceneHandle,
    timeSec: number
  ): LiveSailTelemetry {
    const rawTackFlipped = phys.tackSign !== this.lastTackSign;
    const manualSymGybe =
      rawTackFlipped &&
      !state.maneuver.active &&
      phys.spinnaker.type === 'sym' &&
      phys.absTwaDeg > 145;
    const tackChanged = rawTackFlipped && !state.maneuver.active && !manualSymGybe;
    // During a Symmetrical dip-pole gybe (or manual A/D gybe across 180°), seamlessly swap tack <-> clew
    // columns in-place at the 180° crossover so the kite stays floating smoothly ahead of the forestay!
    if (
      rawTackFlipped &&
      phys.spinnaker.type === 'sym' &&
      ((state.maneuver.active && state.maneuver.type === 'gybe') || manualSymGybe)
    ) {
      this.spinSim.flipHorizontalInPlace();
    }
    this.lastTackSign = phys.tackSign;

    // Build shared 3D local wind field (includes height shear, mainsail wake shadow, & genoa slot!)
    const mainMaxT =
      BOAT_DIMS.gooseneckT + (0.985 - BOAT_DIMS.gooseneckT) * phys.main.hoistScale;
    const mainTopPt = getMastPoint(phys.rig, mainMaxT);
    const windCtx = buildWindFieldContext({
      twsKnots: phys.effectiveTwsKnots,
      signedTwaDeg: phys.effectiveSignedTwaDeg,
      boatSpeedKnots: phys.boatSpeedKnots,
      timeSec,
      windVariability: state.windVariability,
      rigType: phys.rig.rigType,
      mainActive: phys.main.active,
      mainReefCutV: phys.main.reefCutV,
      mainBoomAngleRad: phys.main.boomAngleRad,
      mainTwistRad: phys.main.twistRad,
      mainTopY: mainTopPt[1],
      mainChordLen: BOAT_DIMS.boomLength * phys.main.footScale,
      mainSheet: state.main.mainSheet,
      genoaActive: phys.genoa.active,
      genoaFurlScale: phys.genoa.furlScale,
      genoaWingOnWing: phys.genoa.wingOnWingActive,
      genoaClewLocal: phys.genoa.active ? this.telemetry.genoaClew : phys.genoa.clewLocal,
      genoaSheet: state.genoa.jibSheet,
      genoaInhauler: state.genoa.useInhauler ? state.genoa.inhauler : 0,
      spinActive: phys.spinnaker.active,
      spinType: phys.spinnaker.type,
      spinOpenFrac: clamp(1 - phys.spinnaker.snufferSock, 0, 1),
      spinClewLocal: phys.spinnaker.active ? this.telemetry.spinClew : phys.spinnaker.clewLocal,
      spinSheet: state.spinnaker.spinSheet,
      spinIdealSheet: phys.spinnaker.idealSheet,
      gsActive: phys.staysail.active,
      gsClewLocal: phys.staysail.active ? this.telemetry.staysailClew : phys.staysail.clewLocal,
      gsSheet: state.staysail.gsSheet,
      gsLead: state.staysail.gsLead,
    });

    // --- 1. MAINSAIL CLOTH SIMULATION ---
    if (phys.main.active) {
      this.stepMainsail(dt, state, phys, boat, windCtx, tackChanged);
    }

    // --- 2. GENOA CLOTH SIMULATION ---
    if (phys.genoa.active && phys.genoa.furlAmount < 0.96) {
      this.stepGenoa(dt, state, phys, windCtx, tackChanged);
    } else {
      this.telemetry.genoaClew = phys.genoa.clewLocal;
      this.telemetry.genoaProfiles = [];
    }

    // --- 3. SPINNAKER CLOTH SIMULATION ---
    if (phys.spinnaker.active) {
      this.stepSpinnaker(dt, state, phys, windCtx, tackChanged);
    } else {
      this.telemetry.spinProfiles = [];
    }

    // --- 3b. GENOA STAYSAIL (GS) CLOTH SIMULATION ---
    if (phys.staysail.active) {
      this.stepStaysail(dt, state, phys, windCtx, tackChanged);
    } else {
      this.telemetry.staysailProfiles = [];
    }

    // --- 4. AGGREGATE REAL PHYSICS TELEMETRY & TELLTALES ---
    this.updateTelemetryAndTelltales(phys, dt);
    return this.telemetry;
  }

  private stepMainsail(
    dt: number,
    state: AppState,
    phys: PhysicsOutput,
    boat: BoatSceneHandle,
    windCtx: ReturnType<typeof buildWindFieldContext>,
    tackChanged: boolean
  ): void {
    const m = phys.main;
    const rig = phys.rig;
    const lee = phys.leewardSign;
    const gooseneck = boat.getGooseneckPos();
    const clewT = getMainClewT(state.main.outhaul, m.footScale);
    const clewPos = boat.getBoomPoint(clewT);
    const boomRise = clewPos.y - gooseneck.y;
    const baseFootHoriz = Math.hypot(clewPos.x - gooseneck.x, clewPos.z - gooseneck.z);
    const boomTopOffset = m.reefLevel > 0 ? 0.14 + m.reefLevel * 0.04 : 0.08;

    const fullSpanT = 0.985 - BOAT_DIMS.gooseneckT;
    const reefCutV = m.reefCutV;
    const reefedMaxT = BOAT_DIMS.gooseneckT + fullSpanT * m.hoistScale;
    const headDropT = m.headDrop / rig.mastHeight;
    const activeMaxT = Math.max(BOAT_DIMS.gooseneckT + 0.20, reefedMaxT - headDropT);
    const fullFootAtCut = getFullMainChord(rig.rigType, reefCutV);
    const outhaulDeltaFoot = baseFootHoriz - fullFootAtCut;

    // Cut key: rebuild unstretched cloth rest lengths ONLY when rig type or reef level changes!
    // Real slab reefing CHOPS the bottom `reefCutV` off the full mainsail:
    // every row v in [0,1] maps to exact full-sail coordinate vFull = lerp(reefCutV, 1, v),
    // preserving the exact unscaled upper chord, headboard width, upper camber, and upper battens!
    const cutKey = `${rig.rigType}_${m.reefLevel}`;
    const evalCutShape = (u: number, v: number, useCurrentMast: boolean): [number, number, number] => {
      const refRig: RigState = useCurrentMast
        ? rig
        : { ...rig, mastBend: 0.04, houndPullAft: 0.0, mastRakeRad: 0.03 };
      const vFull = lerp(reefCutV, 1.0, v);
      const mastT = lerp(BOAT_DIMS.gooseneckT, useCurrentMast ? activeMaxT : reefedMaxT, v);
      const luff = getMastPoint(refRig, mastT);

      const outhaulFade = 1 - Math.pow(clamp(v / 0.45, 0, 1), 0.75);
      const baseChord = getFullMainChord(rig.rigType, vFull);
      const chord = Math.max(0.28, baseChord + (useCurrentMast ? outhaulDeltaFoot * outhaulFade : 0));

      const yaw = useCurrentMast
        ? m.boomAngleRad + lee * m.twistRad * Math.pow(v, 1.15)
        : lee * 0.22;
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);
      const nx = lee * dz;
      const nz = -lee * dx;

      // Built-in sailmaker broadseam camber evaluated at vFull (upper reefed sail inherits flatter upper cut!)
      const designedDepth = lerp(0.095, 0.072, Math.pow(1 - vFull, 2)) * (1 - 0.16 * vFull * vFull);
      const camber = evalAirfoil(u, 0.41) * designedDepth * chord;
      const luffRoundExtra = !useCurrentMast ? 0.055 * Math.sin(Math.PI * vFull) * Math.pow(1 - u, 1.5) : 0;

      return [
        luff[0] + dx * (u * chord) + nx * camber,
        luff[1] + boomTopOffset * (1 - v) + (useCurrentMast ? boomRise * u * (1 - v) : 0),
        luff[2] + dz * (u * chord) + nz * camber - luffRoundExtra,
      ];
    };

    let needWarmup = false;
    if (cutKey !== this.lastMainCutKey) {
      this.lastMainCutKey = cutKey;
      // Map the 4 full-sail batten positions [0.22, 0.44, 0.66, 0.84] onto the chopped active sail,
      // dropping any lower battens bundled onto the boom!
      const fullBattens = [
        { vFull: 0.22, startU: 0.42 },
        { vFull: 0.44, startU: 0.36 },
        { vFull: 0.66, startU: 0.0 },
        { vFull: 0.84, startU: 0.0 },
      ];
      const activeRows: number[] = [];
      const activeStarts: number[] = [];
      for (const b of fullBattens) {
        if (b.vFull > reefCutV + 0.04) {
          const vAct = (b.vFull - reefCutV) / Math.max(0.1, 1 - reefCutV);
          const row = clamp(Math.round(vAct * MAIN_SIM_V), 1, MAIN_SIM_V - 1);
          activeRows.push(row);
          activeStarts.push(b.startU);
        }
      }
      this.mainSim.setBattens(activeRows, activeStarts);
      this.mainSim.buildFromCut((u, v) => evalCutShape(u, v, false), true);
      this.mainSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    } else if (tackChanged) {
      this.mainSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    }

    // Dynamic control line rest-length scaling:
    // - Mainsheet + Boom Vang vertical leech tension controls overall leech tightness & upper twist!
    const leechDownStrength = clamp(
      state.main.mainSheet * (1 - clamp((Math.abs(m.boomAngleRad) * 57.3 - 18) / 55, 0, 0.72)) +
        state.main.boomVang * 0.85,
      0,
      1.05
    );
    const vangLeechScale = lerp(1.038, 0.992, clamp(leechDownStrength, 0, 1));
    // - Leech line: slack (<0.30) adds trailing-edge flutter; 0.30..0.55 is neutral; >0.55 hooks leech to windward!
    const leechLineDelta =
      state.main.leechLine < 0.30
        ? lerp(0.028, 0.0, state.main.leechLine / 0.30)
        : state.main.leechLine > 0.55
          ? lerp(0.0, -0.055, (state.main.leechLine - 0.55) / 0.45)
          : 0.0;
    this.mainSim.leechTapeScale = vangLeechScale + leechLineDelta;

    // - Halyard + Cunningham: slack leaves loose vertical luff tape -> horizontal luff wrinkles & draft aft!
    const luffTension = clamp(state.main.mainHalyard * 0.62 + state.main.mainCunningham * 0.42, 0, 1.05);
    this.mainSim.luffTapeScale = lerp(1.036, 0.988, clamp(luffTension, 0, 1));
    this.mainSim.targetDraftPos = m.draftPos;

    // - Outhaul: tensions lower foot tape cleanly (eased = full foot, tight = flat lower third!)
    this.mainSim.footTapeScale = lerp(1.045, 0.985, state.main.outhaul);
    // - Backstay mast bend physically absorbs built-in luff round & flattens mid-mainsail camber!
    this.mainSim.midChordFlatten = clamp((rig.mastBend - 0.05) * 0.105, 0, 0.036);

    // Pins along actual bent & raked mast (luff u=0) + tack & outhaul clew on boom!
    const pins: PinConstraint[] = [];
    for (let iv = 0; iv <= MAIN_SIM_V; iv++) {
      const v = iv / MAIN_SIM_V;
      const cunnPullV = state.main.mainCunningham * 0.032 * Math.sin(Math.PI * Math.min(1, v * 2.2));
      const mastT = lerp(BOAT_DIMS.gooseneckT, activeMaxT, clamp(v - cunnPullV, 0, 1));
      const mp = getMastPoint(rig, mastT);
      pins.push({
        nodeIndex: this.mainSim.nodeIndex(0, iv),
        x: mp[0],
        y: mp[1] + boomTopOffset * (1 - v),
        z: mp[2] + 0.06,
        weight: 1.0,
      });
    }

    // Pin rigid aluminum racing headboard plate along the entire top row (iv = MAIN_SIM_V)
    // Headboard stays its EXACT physical width across Full, Reef 1, Reef 2, and Reef 3!
    const headPt = getMastPoint(rig, activeMaxT);
    const headChord = getFullMainChord(rig.rigType, 1.0);
    const headYaw = m.boomAngleRad + lee * m.twistRad;
    const headDx = Math.sin(headYaw);
    const headDz = Math.cos(headYaw);
    for (let iu = 1; iu <= MAIN_SIM_U; iu++) {
      const u = iu / MAIN_SIM_U;
      pins.push({
        nodeIndex: this.mainSim.nodeIndex(iu, MAIN_SIM_V),
        x: headPt[0] + headDx * (u * headChord),
        y: headPt[1],
        z: headPt[2] + 0.06 + headDz * (u * headChord),
        weight: 1.0,
      });
    }

    // Pin clew directly to the outhaul car on top of the boom!
    pins.push({
      nodeIndex: this.mainSim.nodeIndex(MAIN_SIM_U, 0),
      x: clewPos.x,
      y: clewPos.y + boomTopOffset,
      z: clewPos.z,
      weight: 1.0,
    });

    // Loose-footed shelf vertical support along boom (prevents loose foot from bouncing against boom collision!)
    // Smoothly flatten & fade the foot camber shelf through maneuver crossover so foot vertices never snap across boom!
    const mainManeuverFade = state.maneuver.active
      ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
      : 1.0;
    const footDx = clewPos.x - gooseneck.x;
    const footDz = clewPos.z - gooseneck.z;
    const footLenSafe = Math.max(0.2, Math.hypot(footDx, footDz));
    const footNx = (lee * footDz) / footLenSafe;
    const footNz = (-lee * footDx) / footLenSafe;
    const footCamberMeters = m.footCamber * baseFootHoriz * mainManeuverFade;
    for (let iu = 1; iu < MAIN_SIM_U; iu++) {
      const u = iu / MAIN_SIM_U;
      const shelfArch = evalAirfoil(u, 0.42) * footCamberMeters;
      pins.push({
        nodeIndex: this.mainSim.nodeIndex(iu, 0),
        x: lerp(gooseneck.x, clewPos.x, u) + footNx * shelfArch,
        y: gooseneck.y + boomTopOffset + boomRise * u + Math.sin(Math.PI * u) * 0.05 * (1 - state.main.outhaul),
        z: lerp(gooseneck.z, clewPos.z, u) + footNz * shelfArch,
        weight: lerp(0.08, 0.22, mainManeuverFade),
      });
    }

    // Smooth, continuous battened laminate structural twist envelope across EVERY leech row!
    // Uses exact chopped full-sail chord at vFull = lerp(reefCutV, 1, vFrac), with outhaul
    // affecting ONLY the lower 45% of the active sail above the boom!
    const tethers: RopeTether[] = [];
    const maxLeechSpan = Math.hypot(clewPos.x - headPt[0], clewPos.y - headPt[1], clewPos.z - headPt[2]);
    const mainLuffFade = clamp(1 - m.luffingAmount * 0.85, 0.08, 1);
    const baseLeechWeight = lerp(0.08, 0.28, clamp(leechDownStrength, 0, 1)) * mainLuffFade * mainManeuverFade;
    for (let iv = 1; iv < MAIN_SIM_V; iv++) {
      const vFrac = iv / MAIN_SIM_V;
      const vFull = lerp(reefCutV, 1.0, vFrac);
      const idx = this.mainSim.nodeIndex(MAIN_SIM_U, iv);
      // Continuous vertical leech tension tether to boom clew
      tethers.push({
        nodeIndex: idx,
        ax: clewPos.x,
        ay: clewPos.y + boomTopOffset,
        az: clewPos.z,
        maxLength: maxLeechSpan * (vFrac + lerp(0.055, 0.012, clamp(leechDownStrength, 0, 1))),
        compliance: 0.00022,
      });

      const mastT = lerp(BOAT_DIMS.gooseneckT, activeMaxT, vFrac);
      const luff = getMastPoint(rig, mastT);
      const outhaulFade = 1 - Math.pow(clamp(vFrac / 0.45, 0, 1), 0.75);
      const chord = Math.max(0.28, getFullMainChord(rig.rigType, vFull) + outhaulDeltaFoot * outhaulFade);
      const targetYaw = m.boomAngleRad + lee * m.twistRad * Math.pow(vFrac, 1.15);
      // Leech line hook curls the trailing edge to windward smoothly when over-pulled (>0.60)!
      const hookOffset = -lee * m.leechHook * 1.65 * chord * Math.sin(Math.PI * vFrac);
      const gx = luff[0] + Math.sin(targetYaw) * chord + hookOffset;
      const gy = luff[1] + boomTopOffset * (1 - vFrac) + boomRise * (1 - vFrac);
      const gz = luff[2] + Math.cos(targetYaw) * chord;
      const env = Math.pow(Math.sin(Math.PI * vFrac), 0.55);
      pins.push({
        nodeIndex: idx,
        x: gx,
        y: gy,
        z: gz,
        weight: (baseLeechWeight + (m.leechHook > 0.02 ? 0.24 : 0)) * env,
      });
    }

    // Per-particle collision against shrouds, swept spreaders, backstay, and boom top!
    this.mainSim.resolveCollision = (pos, i3, _iu, iv, u, v) => {
      const mastT = lerp(BOAT_DIMS.gooseneckT, activeMaxT, v);
      const mp = getMastPoint(rig, mastT);
      const [cx, cy, cz] = clampMainVertexToRig(rig, pos[i3], pos[i3 + 1], pos[i3 + 2], mp[2], lee, u);
      pos[i3] = cx;
      // Keep lower foot cleanly above the boom top surface AND zero rebound velocity on contact!
      const minFootY = gooseneck.y + boomTopOffset + boomRise * u;
      if (iv === 0 && cy < minFootY) {
        pos[i3 + 1] = minFootY;
        if (this.mainSim.prevPos[i3 + 1] < minFootY) this.mainSim.prevPos[i3 + 1] = minFootY;
      } else {
        pos[i3 + 1] = cy;
      }
      pos[i3 + 2] = cz;
    };

    if (needWarmup) {
      for (let w = 0; w < 24; w++) {
        this.mainSim.step(0.016, windCtx, pins, tethers, 6);
      }
    } else {
      this.mainSim.step(dt, windCtx, pins, tethers, 7);
    }

    this.telemetry.mainHead = this.mainSim.totals.headPos;
    this.telemetry.mainClew = this.mainSim.totals.clewPos;
  }

  private stepGenoa(
    dt: number,
    state: AppState,
    phys: PhysicsOutput,
    windCtx: ReturnType<typeof buildWindFieldContext>,
    tackChanged: boolean
  ): void {
    const g = phys.genoa;
    const jibCut = JIB_CUTS[state.jibCut] ?? JIB_CUTS.J2;
    const rig = phys.rig;
    const side = g.sideSign;
    const baseHoistT = 0.99 * g.hoistScale;
    const maxStayT = Math.max(0.45, baseHoistT - g.headDrop / 12.2);

    // Quantize furl amount gently for cut rebuilds so furling & J1-J4 swaps rebuild real cloth cleanly
    const furlBucket = Math.round(g.furlAmount * 20);
    const cutKey = `${rig.rigType}_${g.cutId}_${furlBucket}_${g.wingOnWingActive ? 'w' : 'n'}`;

    const evalCutShape = (u: number, v: number, useCurrent: boolean): [number, number, number] => {
      const refRig = useCurrent ? rig : { ...rig, forestaySag: 0.06 };
      const stayT = v * (useCurrent ? maxStayT : Math.max(0.45, 0.98 * g.hoistScale));
      const luff = getForestayPoint(refRig, stayT, phys.leewardSign);
      const head = getForestayPoint(refRig, useCurrent ? maxStayT : Math.max(0.45, 0.98 * g.hoistScale), phys.leewardSign);
      const clew = useCurrent
        ? g.clewLocal
        : [
            side * g.footLength * 0.32,
            2.15 + jibCut.clewHeightOffset + g.furlAmount * 0.65,
            BOAT_DIMS.forestayDeckZ + g.footLength * 0.92,
          ];
      const lx = lerp(clew[0], head[0], Math.pow(v, 0.96));
      const ly = lerp(clew[1], head[1], Math.pow(v, 0.96));
      const lz = lerp(clew[2], head[2], Math.pow(v, 0.96));

      const chX = lx - luff[0];
      const chZ = lz - luff[2];
      const hLen = Math.hypot(chX, chZ) || 1;
      const nx = (side * chZ) / hLen;
      const nz = (-side * chX) / hLen;
      const cutDepthBase = clamp(0.072 + jibCut.camberDelta * 0.45, 0.048, 0.090);
      const depth = cutDepthBase * hLen * (1 - 0.16 * v * v);
      const off = evalAirfoil(u, 0.40) * depth;

      return [
        luff[0] + chX * u + nx * off,
        luff[1] + (ly - luff[1]) * u,
        luff[2] + chZ * u + nz * off,
      ];
    };

    let needWarmup = false;
    if (cutKey !== this.lastGenoaCutKey) {
      this.lastGenoaCutKey = cutKey;
      // Apply real J1-J4 laminate weight (5.5 oz J1 .. 13.5 oz J4) + hanging clew sheet mass!
      this.genoaSim.setMaterialWeights(jibCut.arealDensityKgM2, jibCut.clewSheetMassKg);
      this.genoaSim.buildFromCut((u, v) => evalCutShape(u, v, false), true);
      this.genoaSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    } else if (tackChanged) {
      this.genoaSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    }

    // Halyard + Cunningham control luff tape tension & draft apex; Jib Car shifts leech vs foot tension!
    const luffTension = clamp(state.genoa.jibHalyard * 0.68 + state.genoa.jibCunningham * 0.38, 0, 1.05);
    this.genoaSim.luffTapeScale = lerp(1.05, 0.982, clamp(luffTension, 0, 1));
    this.genoaSim.targetDraftPos = g.draftPos;
    // Car forward (1) tensions leech & eases foot; car aft (0) tensions foot & opens leech!
    this.genoaSim.leechTapeScale = lerp(1.032, 0.968, state.genoa.jibCar);
    this.genoaSim.footTapeScale = lerp(0.975, 1.038, state.genoa.jibCar);

    // Pin luff (u = 0) along the ACTUAL sagging forestay, plus gather head row (iv = GENOA_SIM_V) cleanly to the head shackle!
    const pins: PinConstraint[] = [];
    for (let iv = 0; iv <= GENOA_SIM_V; iv++) {
      const v = iv / GENOA_SIM_V;
      const cunnPullV = state.genoa.jibCunningham * 0.025 * Math.sin(Math.PI * Math.min(1, v * 2.2));
      const stayT = clamp(v - cunnPullV, 0, 1) * maxStayT;
      const fp = getForestayPoint(rig, stayT, phys.leewardSign);
      pins.push({
        nodeIndex: this.genoaSim.nodeIndex(0, iv),
        x: fp[0],
        y: fp[1],
        z: fp[2],
        weight: 1.0,
      });
    }
    const genoaHeadPt = getForestayPoint(rig, maxStayT, phys.leewardSign);
    for (let iu = 1; iu <= GENOA_SIM_U; iu++) {
      pins.push({
        nodeIndex: this.genoaSim.nodeIndex(iu, GENOA_SIM_V),
        x: genoaHeadPt[0],
        y: genoaHeadPt[1],
        z: genoaHeadPt[2] + (iu / GENOA_SIM_U) * 0.06,
        weight: 1.0,
      });
    }

    const tethers: RopeTether[] = [];
    const clewIdx = this.genoaSim.nodeIndex(GENOA_SIM_U, 0);

    if (g.wingOnWingActive) {
      // Pin clew directly to the fixed-length (4.35m) Whisker Pole tip!
      pins.push({
        nodeIndex: clewIdx,
        x: g.clewLocal[0],
        y: g.clewLocal[1],
        z: g.clewLocal[2],
        weight: 1.0,
      });
    } else {
      // REAL 3D JIB SHEET ROPE TETHER from clew to actual Jib Car / Inhauler / Outhauler lead point!
      // Exact geometric length prevents over-shortening chord (keeps genoa crisp 11-14% depth instead of ballooning!)
      const lead = g.leadPointLocal;
      const nominalDist = Math.hypot(
        g.clewLocal[0] - lead[0],
        g.clewLocal[1] - lead[1],
        g.clewLocal[2] - lead[2]
      );
      // Add smooth sheet-ease slack during tack/gybe crossover so the lead flip never jerks the clew
      const genoaManeuverSlack = state.maneuver.active
        ? Math.sin(Math.PI * state.maneuver.progress) * 3.0
        : 0;
      const sheetLen = Math.max(0.45, nominalDist * 1.0 + genoaManeuverSlack);

      tethers.push({
        nodeIndex: clewIdx,
        ax: lead[0],
        ay: lead[1],
        az: lead[2],
        maxLength: sheetLen,
        compliance: 0.00012,
      });

      // Smooth continuous laminate leech stability guide across all rows (no discrete tent-peg kinks!)
      const gHead = getForestayPoint(rig, maxStayT, phys.leewardSign);
      // During a tack/gybe crossover, fade the leech guide smoothly & guide the clew cleanly around the front of the mast!
      const genoaManeuverFade = state.maneuver.active
        ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
        : 1.0;
      const baseGenoaWeight =
        lerp(0.05, 0.16, state.genoa.jibSheet) *
        clamp(1 - g.luffingAmount * 0.88, 0.05, 1) *
        genoaManeuverFade;
      for (let iv = 1; iv < GENOA_SIM_V; iv++) {
        const vFrac = iv / GENOA_SIM_V;
        const luffPt = getForestayPoint(rig, vFrac * maxStayT, phys.leewardSign);
        const baseX = lerp(g.clewLocal[0], gHead[0], Math.pow(vFrac, 0.96));
        const baseY = lerp(g.clewLocal[1], gHead[1], Math.pow(vFrac, 0.96));
        const baseZ = lerp(g.clewLocal[2], gHead[2], Math.pow(vFrac, 0.96));
        const chX = baseX - luffPt[0];
        const chZ = baseZ - luffPt[2];
        const tw = side * g.twistRad * Math.pow(vFrac, 1.15);
        const cosT = Math.cos(tw), sinT = Math.sin(tw);
        const env = Math.pow(Math.sin(Math.PI * vFrac), 0.6);
        pins.push({
          nodeIndex: this.genoaSim.nodeIndex(GENOA_SIM_U, iv),
          x: luffPt[0] + (chX * cosT + chZ * sinT),
          y: baseY,
          z: luffPt[2] + (-chX * sinT + chZ * cosT),
          weight: baseGenoaWeight * env,
        });
      }

      // Smooth lazy-sheet clew haul during tack/gybe crossover (pulls clew cleanly forward around mast!)
      if (state.maneuver.active) {
        pins.push({
          nodeIndex: clewIdx,
          x: g.clewLocal[0],
          y: g.clewLocal[1],
          z: g.clewLocal[2],
          weight: 0.34,
        });
      }
    }

    // Genoa collision: keep above deck & prevent passing inward through the mast!
    this.genoaSim.resolveCollision = (pos, i3, iu, _iv, _u, v) => {
      if (iu === 0) return;
      if (pos[i3 + 1] < BOAT_DIMS.deckY + 0.28) {
        pos[i3 + 1] = BOAT_DIMS.deckY + 0.28;
      }
      // Keep overlapping genoa outside mast tube (push forward in front of mast during crossover!)
      const mastPt = getMastPoint(rig, clamp((pos[i3 + 1] - rig.mastBaseY) / rig.mastHeight, 0, 1));
      const dxM = pos[i3] - mastPt[0];
      const dzM = pos[i3 + 2] - mastPt[2];
      const rM = Math.hypot(dxM, dzM);
      const mastClearR = lerp(0.24, 0.08, clamp((v - 0.75) / 0.22, 0, 1));
      if (rM < mastClearR && v < 0.95) {
        if (state.maneuver.active) {
          pos[i3 + 2] = Math.min(pos[i3 + 2], mastPt[2] - mastClearR);
        } else {
          pos[i3] = mastPt[0] + side * mastClearR;
        }
      }
    };

    if (needWarmup) {
      for (let w = 0; w < 22; w++) {
        this.genoaSim.step(0.016, windCtx, pins, tethers, 6);
      }
    } else {
      this.genoaSim.step(dt, windCtx, pins, tethers, 7);
    }

    this.telemetry.genoaHead = this.genoaSim.totals.headPos;
    this.telemetry.genoaClew = this.genoaSim.totals.clewPos;
  }

  private stepSpinnaker(
    dt: number,
    state: AppState,
    phys: PhysicsOutput,
    windCtx: ReturnType<typeof buildWindFieldContext>,
    tackChanged: boolean
  ): void {
    const sp = phys.spinnaker;
    const rig = phys.rig;
    const lee = phys.leewardSign;
    const wind = phys.tackSign;
    const isSym = sp.type === 'sym';
    const cut: KiteCutSpec = isSym ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];

    // Cut key: rebuild 3D nylon cut rest lengths whenever kite type, cut (A1-A4/S1-S4), hoist, or bowsprit changes!
    const cutKey = `${sp.type}_${sp.cutId}_${rig.kiteHoist}_${state.bowsprit ? 1 : 0}`;

    // Real sailmaker 3D unstretched cut shape (encoding EXACT SF, SMG, SLU, SLE, clew rise, draftPos, luff vs leech round!)
    const evalDesignedCut = (u: number, v: number, useCurrentCorners: boolean): [number, number, number] => {
      const hoistScale = rig.kiteHoist === 'fractional' ? 0.87 : 1.0;
      const runnerFrac = isSym
        ? clamp((cut.smgRatio - 0.82) / 0.22, 0, 1)
        : clamp((cut.smgRatio - 0.76) / 0.24, 0, 1);
      // Designed flying camber ratio (matches real wind-tunnel VSPARS sections: ~22% reachers .. ~33% full runners!)
      const designedCamber = isSym ? lerp(0.24, 0.34, runnerFrac) : lerp(0.19, 0.30, runnerFrac);
      // Exact parabolic arc-length factor G / C = 1 + (8/3) * camber^2 so built cloth arc matches exact SF & SMG!
      const arcPerChord = 1 + (8 / 3) * designedCamber * designedCamber;
      const symHalfChord = (sp.sfMeters / arcPerChord) * 0.50;
      const asymFootChord = sp.sfMeters / arcPerChord;
      const tackZRef =
        sp.type === 'asym_pole'
          ? -5.15
          : BOAT_DIMS.forestayDeckZ - (state.bowsprit ? BOAT_DIMS.bowspritLength : 0);
      const asymTackY = sp.type === 'asym_pole' ? 2.25 : BOAT_DIMS.forestayDeckY + 0.25;
      // True asymmetric geometry: clew rises distinctly above tack while keeping full sheet strap-down & ease authority
      const asymClewY = asymTackY + cut.clewRiseMeters * hoistScale * 0.38;
      const tack = useCurrentCorners
        ? sp.tackLocal
        : isSym
          ? [wind * symHalfChord, 2.75, -4.3]
          : [sp.type === 'asym_pole' ? wind * 1.15 : 0, asymTackY, tackZRef];
      const clew = useCurrentCorners
        ? sp.clewLocal
        : isSym
          ? [lee * symHalfChord, 2.75, -4.3]
          : [lee * asymFootChord * 0.48, asymClewY, tackZRef + asymFootChord * 0.88];
      const head = useCurrentCorners ? sp.headLocal : getMastPoint(rig, rig.spinHalyardMastT);

      const fDx = clew[0] - tack[0];
      const fDz = clew[2] - tack[2];
      const fLen = Math.hypot(fDx, fDz) || 1;
      const chX = fDx / fLen;
      const chZ = fDz / fLen;
      const outX = lee * chZ;
      const outZ = -lee * chX;

      let lx = lerp(tack[0], head[0], v);
      let ly = lerp(tack[1], head[1], v);
      let lz = lerp(tack[2], head[2], v);
      let tx = lerp(clew[0], head[0], v);
      let ty = lerp(clew[1], head[1], v);
      let tz = lerp(clew[2], head[2], v);

      // Exact sailmaker cloth girth G(v) matching SF at v=0 and exact SMG = sfMeters * smgRatio at v=0.5!
      const baseTaper = Math.pow(1 - v, 0.72);
      const shoulderArch = Math.sin(Math.PI * Math.pow(v, 0.84));
      const targetGirth = Math.max(0.08, sp.sfMeters * (baseTaper + (cut.smgRatio - 0.607) * shoulderArch));

      const headTaper = Math.pow(1 - Math.pow(v, 3.2), 0.75);
      const lr = cut.luffRound * hoistScale;
      const er = cut.leechRound * hoistScale;
      if (isSym) {
        // Symmetric spinnaker: solve exact horizontal shoulder expansion so the 3D cloth mesh
        // carries the true ORC SMG width across both pole & non-pole sides of the forestay!
        const localCamber = designedCamber * headTaper;
        const localArcRatio = 1 + (8 / 3) * localCamber * localCamber;
        const reqChord = targetGirth / localArcRatio;
        const rawSecChord = Math.max(0.05, Math.hypot(tx - lx, tz - lz));
        const symEnv = Math.sin(Math.PI * Math.pow(v, 0.78));
        const extraSpan = Math.max(0, reqChord - rawSecChord) * symEnv;
        const halfFlare = extraSpan * 0.52;
        const fwd = lr * 0.48 * symEnv;
        lx += -chX * halfFlare + outX * fwd;
        lz += -chZ * halfFlare + outZ * fwd;
        tx += chX * halfFlare + outX * fwd;
        tz += chZ * halfFlare + outZ * fwd;
      } else {
        // Asymmetric cut: sweeping forward/windward luff shoulder ("big ear" on A2/A4, tauter on A1/A3)
        // paired with a much straighter, cleaner, shorter leech (driven by cut.leechRound << cut.luffRound)!
        const luffEnv = Math.sin(Math.PI * Math.pow(v, 0.76));
        const leechEnv = Math.sin(Math.PI * Math.pow(v, 0.92));
        lx += (-chX * 0.45 + outX * 0.34 + wind * 0.46) * lr * luffEnv;
        lz += (-chZ * 0.64 + outZ * 0.42) * lr * luffEnv;
        tx += (chX * 0.14 + outX * 0.12) * er * leechEnv;
        tz += (chZ * 0.14 + outZ * 0.12) * er * leechEnv;
      }

      const secDx = tx - lx;
      const secDz = tz - lz;
      const secChord = Math.max(0.08, Math.hypot(secDx, secDz));
      const sChX = secDx / secChord;
      const sChZ = secDz / secChord;
      const nx = lee * sChZ;
      const nz = -lee * sChX;

      // Exact depth to hit targetGirth along the actual section chord
      const excess = Math.max(0.05, targetGirth / secChord - 1);
      const rawDepth = secChord * Math.sqrt(0.375 * excess);
      const maxRatio = isSym ? lerp(0.26, 0.42, runnerFrac) : lerp(0.18, 0.38, runnerFrac);
      const depth = clamp(rawDepth, secChord * 0.10, secChord * maxRatio) * headTaper;

      const profileU = isSym ? Math.pow(Math.sin(Math.PI * u), 0.88) : evalAirfoil(u, cut.draftPos);
      const bulge = profileU * depth;
      const footArchProfile = isSym ? Math.sin(Math.PI * u) : Math.sin(Math.PI * Math.pow(u, 0.84));
      const footArchY = (isSym ? 0.62 : 0.24) * footArchProfile * Math.pow(1 - v, 2.2);

      const rx = lerp(lx, tx, u) + nx * bulge;
      const ry = lerp(ly, ty, u) + footArchY;
      const rz = lerp(lz, tz, u) + nz * bulge;
      return useCurrentCorners ? clampSpinVertexOutOfForetriangle(rig, rx, ry, rz, lee, v) : [rx, ry, rz];
    };

    let needWarmup = false;
    if (cutKey !== this.lastSpinCutKey) {
      this.lastSpinCutKey = cutKey;
      // Apply real cut-specific ripstop nylon weight (0.5 oz A1/S1 .. 1.5 oz A4/S4) + hanging sheet weight!
      this.spinSim.setMaterialWeights(cut.arealDensityKgM2, cut.sheetMassKg);
      this.spinSim.buildFromCut((u, v) => evalDesignedCut(u, v, false), true);
      this.spinSim.teleportToCut((u, v) => evalDesignedCut(u, v, true));
      needWarmup = true;
    } else if (tackChanged) {
      this.spinSim.teleportToCut((u, v) => evalDesignedCut(u, v, true));
      needWarmup = true;
    }

    this.spinSim.leechTapeScale = 1.0;
    this.spinSim.luffTapeScale = 1.0;
    this.spinSim.footTapeScale = 1.0;

    // --- REAL 3-CORNER TETHERING (ONLY HEAD, TACK, CLEW ARE CONSTRAINED — CLOTH FLIES FREE!) ---
    const pins: PinConstraint[] = [];
    const tethers: RopeTether[] = [];

    // 1. Head row (iv = SPIN_SIM_V) gathers cleanly to the spinnaker head ring, tethered by SPINNAKER HALYARD!
    // Orient the small 5cm head-ring spread strictly ALONG tack -> clew so row iv=19 NEVER twists 180° on starboard tack!
    const hoistPt = getMastPoint(rig, rig.spinHalyardMastT);
    const hcDx = sp.clewLocal[0] - sp.tackLocal[0];
    const hcDz = sp.clewLocal[2] - sp.tackLocal[2];
    const hcLen = Math.hypot(hcDx, hcDz) || 1;
    const hcUx = hcDx / hcLen;
    const hcUz = hcDz / hcLen;
    const halyardLen = 0.08 + Math.max(0, 0.985 - state.spinnaker.spinHalyard) * 2.15;
    for (let iu = 0; iu <= SPIN_SIM_U; iu++) {
      const idx = this.spinSim.nodeIndex(iu, SPIN_SIM_V);
      const ringOff = (iu / SPIN_SIM_U - 0.5) * 0.05;
      if (state.spinnaker.spinHalyard >= 0.985) {
        // Hard masthead hoist aligned cleanly with tack -> clew chord!
        pins.push({
          nodeIndex: idx,
          x: hoistPt[0] + hcUx * ringOff,
          y: hoistPt[1] - 0.05,
          z: hoistPt[2] - 0.24 + hcUz * ringOff,
          weight: 1.0,
        });
      } else {
        // Continuous eased halyard rope tether! Head floats forward & down smoothly in the wind!
        tethers.push({
          nodeIndex: idx,
          ax: hoistPt[0] + hcUx * ringOff,
          ay: hoistPt[1] - 0.03,
          az: hoistPt[2] - 0.18 + hcUz * ringOff,
          maxLength: halyardLen,
          compliance: 0.00018,
        });
      }
    }

    // 2. Tack corner (iu = 0, iv = 0):
    const tackIdx = this.spinSim.nodeIndex(0, 0);
    const isSymDipGybe = isSym && state.maneuver.active && state.maneuver.type === 'gybe';
    const isAsymGybe = !isSym && state.maneuver.active && state.maneuver.type === 'gybe';
    if (isSym) {
      if (rig.poleDetached) {
        // REAL DIP-POLE GYBE: Pole is OFF! Tack floats freely ahead of the forestay on the windward guy!
        const guyLead = sp.guyLeadLocal;
        const floatGuyLen = Math.max(
          2.2,
          Math.hypot(
            sp.tackLocal[0] - guyLead[0],
            sp.tackLocal[1] - guyLead[1],
            sp.tackLocal[2] - guyLead[2]
          ) + Math.sin(Math.PI * state.maneuver.progress) * 2.4
        );
        tethers.push({
          nodeIndex: tackIdx,
          ax: guyLead[0],
          ay: guyLead[1],
          az: guyLead[2],
          maxLength: floatGuyLen,
          compliance: 0.0003,
        });
        // Symmetric gentle height restraint on BOTH floating corners (guy + sheet) during dip-pole gybe
        // so both clews float level at ~3.6m and swapping roles at p=0.500 has ZERO height jump!
        pins.push({
          nodeIndex: tackIdx,
          x: 0,
          y: sp.clewLocal[1] + 0.85,
          z: 0,
          weight: 0.09,
          yOnly: true,
        });
      } else if (isSymDipGybe && state.maneuver.progress >= 0.78 && state.maneuver.progress < 0.96) {
        // Gentle, smooth pole-jaw re-capture right after the pole rises on the new windward side!
        // Start with ultra-soft weight (0.015) so 7 XPBD sub-iterations glide the tack smoothly into the jaws!
        const tCap = clamp((state.maneuver.progress - 0.78) / 0.18, 0, 1);
        const sCap = tCap * tCap * (3 - 2 * tCap);
        const capW = lerp(0.015, 1.0, sCap * sCap);
        pins.push({
          nodeIndex: tackIdx,
          x: rig.poleTipLocal[0],
          y: rig.poleTipLocal[1],
          z: rig.poleTipLocal[2],
          weight: capW,
        });
      } else {
        // Symmetrical: pinned directly to the fixed-length (4.55m) Spinnaker Pole tip!
        pins.push({
          nodeIndex: tackIdx,
          x: rig.poleTipLocal[0],
          y: rig.poleTipLocal[1],
          z: rig.poleTipLocal[2],
          weight: 1.0,
        });
      }
    } else if (sp.type === 'asym_pole') {
      if (rig.poleDetached) {
        // During an Asym-on-Pole dip-pole gybe, pole detaches at p=0.18 to dip under forestay.
        // Smoothly glide tack along sp.tackLocal (which already interpolates poleTip -> bow over p=0.18..0.46)
        // so tack NEVER teleports at p=0.18!
        const bowAnchor = rig.bowspritTipLocal;
        const pDet = clamp((state.maneuver.progress - 0.18) / 0.28, 0, 1);
        const sDet = pDet * pDet * (3 - 2 * pDet);
        const smoothBowLen = lerp(4.6, 0.72, sDet);
        tethers.push({
          nodeIndex: tackIdx,
          ax: bowAnchor[0],
          ay: bowAnchor[1] + 0.25,
          az: bowAnchor[2],
          maxLength: smoothBowLen,
          compliance: 0.00028,
        });
        pins.push({
          nodeIndex: tackIdx,
          x: sp.tackLocal[0],
          y: sp.tackLocal[1],
          z: sp.tackLocal[2],
          weight: lerp(0.55, 0.24, sDet),
        });
      } else if (isAsymGybe && state.maneuver.progress >= 0.78 && state.maneuver.progress < 0.96) {
        // Smoothly glide tack along sp.tackLocal (bow -> new poleTip over p=0.78..0.96) with zero 1-frame snap!
        const tCap = clamp((state.maneuver.progress - 0.78) / 0.18, 0, 1);
        const sCap = tCap * tCap * (3 - 2 * tCap);
        pins.push({
          nodeIndex: tackIdx,
          x: sp.tackLocal[0],
          y: sp.tackLocal[1],
          z: sp.tackLocal[2],
          weight: lerp(0.24, 1.0, sCap),
        });
      } else {
        // Asym-on-Pole: all the way in (>= 0.94) -> tack sits directly ON the pole tip jaws!
        // Easing lets out a short controlled gap line (up to ~26cm).
        const anchor = rig.poleTipLocal;
        if (state.spinnaker.spinTackLine >= 0.94) {
          pins.push({
            nodeIndex: tackIdx,
            x: anchor[0],
            y: anchor[1] + 0.03,
            z: anchor[2],
            weight: 1.0,
          });
        } else {
          const gapRopeLen = 0.03 + (0.94 - state.spinnaker.spinTackLine) * 0.28;
          tethers.push({
            nodeIndex: tackIdx,
            ax: anchor[0],
            ay: anchor[1],
            az: anchor[2],
            maxLength: gapRopeLen,
            compliance: 0.00002,
          });
        }
      }
    } else {
      // Asym on Bowsprit or Stemhead: all the way in (>= 0.94) -> tack sits directly ON the bowsprit/bow!
      // Easing lets the tack rise and project forward/windward on the tack line!
      const anchor = sp.tackAnchorLocal;
      if (state.spinnaker.spinTackLine >= 0.94) {
        pins.push({
          nodeIndex: tackIdx,
          x: anchor[0],
          y: anchor[1] + 0.04,
          z: anchor[2],
          weight: 1.0,
        });
      } else {
        const tackRopeLen = 0.04 + (0.94 - state.spinnaker.spinTackLine) * 2.05;
        tethers.push({
          nodeIndex: tackIdx,
          ax: anchor[0],
          ay: anchor[1],
          az: anchor[2],
          maxLength: tackRopeLen,
          compliance: 0.00004,
        });
      }
    }

    // 3. Clew corner (iu = SPIN_SIM_U, iv = 0): REAL SPINNAKER SHEET ROPE TETHER to Sheet Lead / Twing Block!
    const clewIdx = this.spinSim.nodeIndex(SPIN_SIM_U, 0);
    const sheetLead = sp.sheetLeadLocal;
    const rawSheetDist = Math.hypot(
      sp.clewLocal[0] - sheetLead[0],
      sp.clewLocal[1] - sheetLead[1],
      sp.clewLocal[2] - sheetLead[2]
    );
    const extraEaseSlack = clamp((0.28 - state.spinnaker.spinSheet) / 0.28, 0, 1) * 0.28;
    const tightStrapScale = 1.0 + extraEaseSlack - clamp((state.spinnaker.spinSheet - 0.64) / 0.36, 0, 1) * 0.22;
    const gybeSlackBonus = isAsymGybe
      ? Math.sin(Math.PI * state.maneuver.progress) * 5.2
      : isSymDipGybe
        ? Math.sin(Math.PI * state.maneuver.progress) * 2.4
        : 0;
    const activeSheetLen = Math.max(0.45, rawSheetDist * tightStrapScale + gybeSlackBonus);

    tethers.push({
      nodeIndex: clewIdx,
      ax: sheetLead[0],
      ay: sheetLead[1],
      az: sheetLead[2],
      maxLength: activeSheetLen,
      compliance: 0.00022,
    });

    // Smooth re-engagement ramp after dip-pole reattaches at p=0.78 so sheet strap / twing never yanks clew in 1 frame!
    const dipReattachRamp =
      (isSymDipGybe || isAsymGybe) && state.maneuver.progress >= 0.78
        ? (() => {
            const tr = clamp((state.maneuver.progress - 0.78) / 0.18, 0, 1);
            return tr * tr * (3 - 2 * tr);
          })()
        : 1.0;

    if (isAsymGybe) {
      // Crew hauls the lazy sheet smoothly around the FRONT of the forestay/bowsprit onto the new leeward side!
      // Smooth sin^2(PI*p) ramp has zero derivative at p=0 and p=1, blending seamlessly from/to post-gybe sheetStrap!
      const pGybe = state.maneuver.progress;
      const sinP = Math.sin(Math.PI * pGybe);
      const gybeHaulW = 0.34 * sinP * sinP;
      const postStrap = clamp((state.spinnaker.spinSheet - 0.68) * 2.4, 0, 0.85) * 0.72;
      const startFade = pGybe < 0.16 ? (() => { const e = clamp(pGybe / 0.16, 0, 1); return 1 - e * e * (3 - 2 * e); })() : 0;
      const endBlend = pGybe > 0.78 ? (() => { const e = clamp((pGybe - 0.78) / 0.22, 0, 1); return e * e * (3 - 2 * e); })() : 0;
      const blendedW = Math.max(gybeHaulW, postStrap * Math.max(startFade, endBlend));
      if (blendedW > 0.002) {
        pins.push({
          nodeIndex: clewIdx,
          x: sp.clewLocal[0],
          y: sp.clewLocal[1],
          z: sp.clewLocal[2],
          weight: blendedW,
        });
      }
      const twBlend = Math.max(startFade, endBlend);
      if (blendedW <= 0.02 && twBlend > 0.01 && state.spinnaker.spinTwingSheet > 0.04) {
        const twStrength = clamp((state.spinnaker.spinTwingSheet - 0.04) / 0.96, 0, 1) * twBlend;
        pins.push({
          nodeIndex: clewIdx,
          x: 0,
          y: sp.clewLocal[1],
          z: 0,
          weight: twStrength * 0.24,
          yOnly: true,
        });
      }
    } else if (rig.poleDetached) {
      // While Sym pole is detached & dipping below, crew keeps gentle symmetric height tension on sheet & guy
      // so both floating corners stay level (~3.6m) with ZERO vertical jump when roles swap at p=0.50!
      pins.push({
        nodeIndex: clewIdx,
        x: 0,
        y: sp.clewLocal[1] + 0.85,
        z: 0,
        weight: 0.09,
        yOnly: true,
      });
    } else {
      // Only engage rigid strap pin when strapped in for tight reaching (>= 0.78) with positive fill/pressure;
      // across broad reaching & running trims (0.35..0.78) the unilateral rope tether lets the filled kite
      // naturally lift the clew skyward unless pulled down by the Sheet Twing!
      const fillStrapGate = clamp((this.spinSim.totals.cavityPressure - 0.12) / 0.34, 0, 1);
      const sheetStrap = clamp((state.spinnaker.spinSheet - 0.78) * 3.8, 0, 0.85) * dipReattachRamp * fillStrapGate;
      if (sheetStrap > 0.04) {
        pins.push({
          nodeIndex: clewIdx,
          x: sp.clewLocal[0],
          y: sp.clewLocal[1],
          z: sp.clewLocal[2],
          weight: sheetStrap * 0.72,
        });
      } else if (state.spinnaker.spinTwingSheet > 0.04) {
        const twStrength = clamp((state.spinnaker.spinTwingSheet - 0.04) / 0.96, 0, 1) * dipReattachRamp;
        pins.push({
          nodeIndex: clewIdx,
          x: 0,
          y: sp.clewLocal[1],
          z: 0,
          weight: twStrength * 0.24,
          yOnly: true,
        });
      }
    }

    // Snuffer Sock axis for radial compression above sockBottomV
    const sockActive = sp.snufferSock > 0.02;
    const sockBottomV = sp.sockBottomV;
    this.spinSim.snuffBottomV = sockActive ? sockBottomV : 1.05;
    const tackRef = this.spinSim.totals.tackPos;
    const headRef = this.spinSim.totals.headPos;

    // Collision: Foretriangle keep-out + Foredeck clearance + Snuffer Sock compression!
    // During a Sym dip-pole gybe, keep the entire floating kite strictly AHEAD of the forestay so
    // the sail NEVER passes through the foretriangle while the bare pole dips cleanly behind/underneath!
    const symWallFade =
      isSymDipGybe
        ? state.maneuver.progress < 0.76
          ? 1.0
          : (() => {
              const e = clamp((state.maneuver.progress - 0.76) / 0.20, 0, 1);
              return 1 - e * e * (3 - 2 * e);
            })()
        : 0;
    this.spinSim.resolveCollision = (pos, i3, _iu, _iv, u, v) => {
      const [cx, cy, cz] = clampSpinVertexOutOfForetriangle(
        rig,
        pos[i3],
        pos[i3 + 1],
        pos[i3 + 2],
        lee,
        v
      );
      pos[i3] = cx;
      pos[i3 + 1] = Math.max(BOAT_DIMS.deckY + 0.35, cy);
      pos[i3 + 2] = cz;

      if (isSymDipGybe && v < 0.92) {
        const forestayTop = getMastPoint(rig, rig.forestayMastT);
        if (pos[i3 + 1] <= forestayTop[1]) {
          const stayT = clamp((pos[i3 + 1] - BOAT_DIMS.forestayDeckY) / Math.max(0.1, forestayTop[1] - BOAT_DIMS.forestayDeckY), 0, 1);
          const stayPt = getForestayPoint(rig, stayT, lee);
          // Keep centerline (|x| <= 0.95m) strictly ahead of the forestay throughout the entire dip-pole gybe,
          // while relaxing the outboard wing (|x| > 0.95m) smoothly over p=0.76..0.96 so clew sheets aft cleanly!
          const outboardRelax = Math.max(0, Math.abs(pos[i3]) - 0.95) * (1 - symWallFade) * 2.2;
          const gybeMaxZ =
            stayPt[2] - 0.55 * (1 - Math.pow(v, 2.5)) + 0.25 * pos[i3] * pos[i3] + outboardRelax;
          if (pos[i3 + 2] > gybeMaxZ) {
            pos[i3 + 2] = gybeMaxZ;
          }
        }
      }

      // Snuffer Sock radial constraint: everything above sockBottomV gathers tightly inside the sleeve!
      if (sockActive && v >= sockBottomV - 0.04) {
        const axX = lerp(tackRef[0], headRef[0], v);
        const axY = lerp(tackRef[1], headRef[1], v);
        const axZ = lerp(tackRef[2], headRef[2], v) - Math.sin(Math.PI * v) * 0.42;
        const [sx, sy, sz] = clampSpinVertexOutOfForetriangle(rig, axX, axY, axZ, lee, v);
        const pull = clamp((v - (sockBottomV - 0.04)) / 0.10, 0, 1);
        const angle = u * Math.PI * 2;
        const targetR = 0.14;
        const tx = sx + Math.cos(angle) * targetR;
        const tz = sz + Math.sin(angle) * targetR;
        pos[i3] = lerp(pos[i3], tx, pull * 0.85);
        pos[i3 + 1] = lerp(pos[i3 + 1], sy, pull * 0.65);
        pos[i3 + 2] = lerp(pos[i3 + 2], tz, pull * 0.85);
      }
    };

    if (needWarmup) {
      for (let w = 0; w < 44; w++) {
        this.spinSim.step(0.016, windCtx, pins, tethers, 6, true);
      }
    } else {
      this.spinSim.step(dt, windCtx, pins, tethers, 8, false);
    }

    this.telemetry.spinHead = this.spinSim.totals.headPos;
    this.telemetry.spinTack = this.spinSim.totals.tackPos;
    this.telemetry.spinClew = this.spinSim.totals.clewPos;
  }

  private stepStaysail(
    dt: number,
    state: AppState,
    phys: PhysicsOutput,
    windCtx: ReturnType<typeof buildWindFieldContext>,
    tackChanged: boolean
  ): void {
    const gs = phys.staysail;
    const rig = phys.rig;
    const side = gs.sideSign;
    const cutKey = `${rig.rigType}_gs`;

    const evalCutShape = (u: number, v: number, useCurrent: boolean): [number, number, number] => {
      const refRig = useCurrent ? rig : { ...rig, forestaySag: 0.05 };
      const luff = getStaysailStayPoint(refRig, v * 0.985, phys.leewardSign);
      const head = getStaysailStayPoint(refRig, 0.985, phys.leewardSign);
      const clew = useCurrent
        ? gs.clewLocal
        : [side * gs.footLength * 0.36, 2.35, -3.45 + gs.footLength * 0.90];
      const lx = lerp(clew[0], head[0], Math.pow(v, 0.96));
      const ly = lerp(clew[1], head[1], Math.pow(v, 0.96));
      const lz = lerp(clew[2], head[2], Math.pow(v, 0.96));

      const chX = lx - luff[0];
      const chZ = lz - luff[2];
      const hLen = Math.hypot(chX, chZ) || 1;
      const nx = (side * chZ) / hLen;
      const nz = (-side * chX) / hLen;
      const depth = 0.075 * hLen * (1 - 0.16 * v * v);
      const off = evalAirfoil(u, 0.40) * depth;

      return [
        luff[0] + chX * u + nx * off,
        luff[1] + (ly - luff[1]) * u,
        luff[2] + chZ * u + nz * off,
      ];
    };

    let needWarmup = false;
    if (cutKey !== this.lastStaysailCutKey) {
      this.lastStaysailCutKey = cutKey;
      this.staysailSim.buildFromCut((u, v) => evalCutShape(u, v, false), true);
      this.staysailSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    } else if (tackChanged) {
      this.staysailSim.teleportToCut((u, v) => evalCutShape(u, v, true));
      needWarmup = true;
    }

    this.staysailSim.luffTapeScale = lerp(1.04, 0.985, state.staysail.gsHalyard);
    this.staysailSim.targetDraftPos = gs.draftPos;
    this.staysailSim.leechTapeScale = lerp(1.03, 0.97, state.staysail.gsLead);
    this.staysailSim.footTapeScale = lerp(0.978, 1.032, state.staysail.gsLead);

    const pins: PinConstraint[] = [];
    for (let iv = 0; iv <= STAYSAIL_SIM_V; iv++) {
      const v = iv / STAYSAIL_SIM_V;
      const sp = getStaysailStayPoint(rig, v * 0.985, phys.leewardSign);
      pins.push({
        nodeIndex: this.staysailSim.nodeIndex(0, iv),
        x: sp[0],
        y: sp[1],
        z: sp[2],
        weight: 1.0,
      });
    }
    const gsHeadPt = getStaysailStayPoint(rig, 0.985, phys.leewardSign);
    for (let iu = 1; iu <= STAYSAIL_SIM_U; iu++) {
      pins.push({
        nodeIndex: this.staysailSim.nodeIndex(iu, STAYSAIL_SIM_V),
        x: gsHeadPt[0],
        y: gsHeadPt[1],
        z: gsHeadPt[2] + (iu / STAYSAIL_SIM_U) * 0.05,
        weight: 1.0,
      });
    }

    const tethers: RopeTether[] = [];
    const clewIdx = this.staysailSim.nodeIndex(STAYSAIL_SIM_U, 0);
    const lead = gs.leadPointLocal;
    const gsManeuverSlack = state.maneuver.active
      ? Math.sin(Math.PI * state.maneuver.progress) * 3.0
      : 0;
    const sheetLen = Math.max(
      0.5,
      Math.hypot(gs.clewLocal[0] - lead[0], gs.clewLocal[1] - lead[1], gs.clewLocal[2] - lead[2]) +
        gsManeuverSlack
    );
    tethers.push({
      nodeIndex: clewIdx,
      ax: lead[0],
      ay: lead[1],
      az: lead[2],
      maxLength: sheetLen,
      compliance: 0.00014,
    });

    const gsManeuverFade = state.maneuver.active
      ? clamp(Math.abs(state.maneuver.progress - 0.5) / 0.16, 0, 1)
      : 1.0;
    const baseGsWeight = lerp(0.06, 0.18, state.staysail.gsSheet) * gsManeuverFade;
    for (let iv = 1; iv < STAYSAIL_SIM_V; iv++) {
      const vFrac = iv / STAYSAIL_SIM_V;
      const luffPt = getStaysailStayPoint(rig, vFrac * 0.985, phys.leewardSign);
      const baseX = lerp(gs.clewLocal[0], gsHeadPt[0], Math.pow(vFrac, 0.96));
      const baseY = lerp(gs.clewLocal[1], gsHeadPt[1], Math.pow(vFrac, 0.96));
      const baseZ = lerp(gs.clewLocal[2], gsHeadPt[2], Math.pow(vFrac, 0.96));
      const chX = baseX - luffPt[0];
      const chZ = baseZ - luffPt[2];
      const tw = side * gs.twistRad * Math.pow(vFrac, 1.15);
      const cosT = Math.cos(tw), sinT = Math.sin(tw);
      const env = Math.pow(Math.sin(Math.PI * vFrac), 0.6);
      pins.push({
        nodeIndex: this.staysailSim.nodeIndex(STAYSAIL_SIM_U, iv),
        x: luffPt[0] + (chX * cosT + chZ * sinT),
        y: baseY,
        z: luffPt[2] + (-chX * sinT + chZ * cosT),
        weight: baseGsWeight * env,
      });
    }
    if (state.maneuver.active) {
      pins.push({
        nodeIndex: clewIdx,
        x: gs.clewLocal[0],
        y: gs.clewLocal[1],
        z: gs.clewLocal[2],
        weight: 0.34,
      });
    }

    this.staysailSim.resolveCollision = (pos, i3, iu, _iv, _u, v) => {
      if (iu === 0) return;
      if (pos[i3 + 1] < BOAT_DIMS.deckY + 0.34) pos[i3 + 1] = BOAT_DIMS.deckY + 0.34;
      const mastPt = getMastPoint(rig, clamp((pos[i3 + 1] - rig.mastBaseY) / rig.mastHeight, 0, 1));
      const rM = Math.hypot(pos[i3] - mastPt[0], pos[i3 + 2] - mastPt[2]);
      const mastClearR = lerp(0.22, 0.08, clamp((v - 0.75) / 0.22, 0, 1));
      if (rM < mastClearR && v < 0.94) {
        if (state.maneuver.active) {
          pos[i3 + 2] = Math.min(pos[i3 + 2], mastPt[2] - mastClearR);
        } else {
          pos[i3] = mastPt[0] + side * mastClearR;
        }
      }
    };

    if (needWarmup) {
      for (let w = 0; w < 20; w++) {
        this.staysailSim.step(0.016, windCtx, pins, tethers, 6);
      }
    } else {
      this.staysailSim.step(dt, windCtx, pins, tethers, 7);
    }

    this.telemetry.staysailHead = this.staysailSim.totals.headPos;
    this.telemetry.staysailClew = this.staysailSim.totals.clewPos;
  }

  private updateTelemetryAndTelltales(phys: PhysicsOutput, dt: number): void {
    const t = this.telemetry;

    // 1. Live VSPARS cross-section scans directly from actual simulated 3D cloth!
    t.mainProfiles = phys.main.active
      ? this.mainSim.scanHorizontalProfiles([0.26, 0.52, 0.76], phys.leewardSign)
      : [];
    t.genoaProfiles =
      phys.genoa.active && phys.genoa.furlAmount < 0.94
        ? this.genoaSim.scanHorizontalProfiles([0.26, 0.52, 0.76], phys.genoa.sideSign)
        : [];
    t.spinProfiles = phys.spinnaker.active
      ? this.spinSim.scanHorizontalProfiles([0.25, 0.50, 0.75], phys.leewardSign)
      : [];
    t.staysailProfiles = phys.staysail.active
      ? this.staysailSim.scanHorizontalProfiles([0.26, 0.52, 0.76], phys.staysail.sideSign)
      : [];

    // 2. Real physics-driven telltales read straight from local cloth triangle aerodynamics!
    const mapFlowToRibbon = (flow: number): number => {
      if (flow < -1.3) return 0; // shadowed/limp
      if (flow < -0.35) return -1; // luffing/lifting!
      if (flow < 0.45) return 0; // stalled/drooping!
      return 1; // attached streaming aft!
    };

    if (phys.main.active) {
      const vCut = phys.main.reefCutV;
      t.mainLeechTelltales = [0.25, 0.48, 0.70, 0.88].map((vFull) => {
        if (vFull <= vCut + 0.03) return 1; // Bundled onto boom
        const vAct = clamp((vFull - vCut) / Math.max(0.1, 1 - vCut), 0.04, 0.96);
        return mapFlowToRibbon(this.mainSim.sampleFlowState(0.96, vAct));
      });
    }

    if (phys.genoa.active && phys.genoa.furlAmount < 0.92) {
      const heights = [0.24, 0.50, 0.76];
      t.genoaWindTelltales = heights.map((v) => {
        const f = this.genoaSim.sampleFlowState(0.18, v);
        // Windward telltale lifts & flutters when luffing (negative incidence), streams when attached or stalled!
        return f < -0.25 ? -1 : f < -1.4 ? 0 : 1;
      });
      t.genoaLeeTelltales = heights.map((v) => {
        const f = this.genoaSim.sampleFlowState(0.18, v);
        // Leeward telltale stalls & drops when over-trimmed/stalled (flow ~ 0), streams when attached or slightly pinching!
        return f > -0.25 && f < 0.45 ? 0 : f < -1.4 ? 0 : 1;
      });
      t.genoaLeechTelltales = heights.map((v) =>
        mapFlowToRibbon(this.genoaSim.sampleFlowState(0.95, v))
      );
    }

    if (phys.spinnaker.active) {
      const heights = [0.28, 0.55, 0.80];
      t.spinLuffTelltales = heights.map((v) =>
        mapFlowToRibbon(this.spinSim.sampleFlowState(0.10, v))
      );
      t.spinLeechTelltales = heights.map((v) =>
        mapFlowToRibbon(this.spinSim.sampleFlowState(0.94, v))
      );
    }

    if (phys.staysail.active) {
      const heights = [0.24, 0.50, 0.76];
      t.gsWindTelltales = heights.map((v) => {
        const f = this.staysailSim.sampleFlowState(0.18, v);
        return f < -0.25 ? -1 : f < -1.4 ? 0 : 1;
      });
      t.gsLeeTelltales = heights.map((v) => {
        const f = this.staysailSim.sampleFlowState(0.18, v);
        return f > -0.25 && f < 0.45 ? 0 : f < -1.4 ? 0 : 1;
      });
      t.gsLeechTelltales = heights.map((v) =>
        mapFlowToRibbon(this.staysailSim.sampleFlowState(0.95, v))
      );
    }

    // 3. Aggregate real 3D aerodynamic efficiency & SIGNED heeling moment from all simulated cloth forces!
    // Collapsed, shadowed, heavily luffing, or stalled sails contribute ZERO (or near-zero) heeling force!
    let effSum = 0;
    let wSum = 0;
    let totalHeelMomNm = 0;
    if (phys.main.active) {
      const mt = this.mainSim.totals;
      const mainAttach =
        clamp(1 - mt.luffingFrac * 1.15, 0, 1) *
        clamp(1 - mt.stallFrac * 0.55, 0.25, 1);
      effSum += mt.avgEfficiency * 0.52;
      wSum += 0.52;
      totalHeelMomNm += (mt.heelMomentNm / 1.55) * mainAttach;
    }
    if (phys.genoa.active && phys.genoa.furlScale > 0.08) {
      const gt = this.genoaSim.totals;
      const genoaAttach =
        clamp(1 - gt.luffingFrac * 1.15, 0, 1) *
        clamp(1 - gt.shadowFrac * 1.05, 0, 1) *
        clamp(1 - gt.stallFrac * 0.55, 0.25, 1);
      const gw = 0.48 * phys.genoa.furlScale;
      effSum += gt.avgEfficiency * gw;
      wSum += gw;
      totalHeelMomNm += (gt.heelMomentNm / 1.60) * genoaAttach;
    }

    let liveSpinFill = 0;
    if (phys.spinnaker.active && phys.spinnaker.snufferSock < 0.92) {
      const st = this.spinSim.totals;
      const openFrac = 1 - phys.spinnaker.snufferSock;
      // Live spinnaker power/fill drops cleanly to ZERO when collapsed (low cavityPressure),
      // heavily curling/luffing, blanketed in the mainsail wake, or severely choked/stalled by over-sheeting!
      liveSpinFill = clamp(
        clamp((st.cavityPressure - 0.12) / 0.55, 0, 1) *
          clamp(1 - st.luffingFrac * 1.35, 0, 1) *
          clamp(1 - st.shadowFrac * 1.35, 0, 1) *
          clamp(1 - st.stallFrac * 1.15, 0, 1) *
          clamp(1 - Math.max(0, st.cavityChoke - 0.28) * 1.45, 0.12, 1) *
          openFrac,
        0,
        1
      );
      const sw = 0.58 * openFrac;
      effSum += st.avgEfficiency * sw;
      wSum += sw;
      totalHeelMomNm += (st.heelMomentNm / 2.45) * liveSpinFill;
    }
    if (phys.staysail.active) {
      const gst = this.staysailSim.totals;
      const gsAttach =
        clamp(1 - gst.luffingFrac * 1.15, 0, 1) *
        clamp(1 - gst.shadowFrac * 1.05, 0, 1) *
        clamp(1 - gst.stallFrac * 0.55, 0.25, 1);
      effSum += gst.avgEfficiency * 0.22;
      wSum += 0.22;
      totalHeelMomNm += (gst.heelMomentNm / 1.55) * gsAttach;
    }
    t.spinFillFactor = liveSpinFill;
    t.aeroEfficiency = wSum > 0 ? clamp(effSum / wSum, 0.08, 1.0) : 0;

    // Righting moment stiffness for a ~5,800 kg 38-ft keelboat (~74,000 N*m/rad, rising past 24°).
    // Note sign: negative fx (port force on stbd tack) -> positive rotation.z (leeward heel to port)!
    const signedRawRad = -totalHeelMomNm / 74000;
    const absRad = Math.abs(signedRawRad);
    const softRad = absRad <= 0.42 ? absRad : 0.42 + 0.18 * Math.tanh((absRad - 0.42) / 0.25);
    const targetRollRad = Math.sign(signedRawRad) * clamp(softRad, 0, 0.58);
    // Framerate-independent hull roll inertia so dynamic force vector changes roll the boat organically without jitter
    const rollAlpha = 1 - Math.exp(-clamp(dt, 0.004, 0.05) * 9.4);
    this.smoothedAeroRollRad += (targetRollRad - this.smoothedAeroRollRad) * rollAlpha;
    t.aeroRollRad = this.smoothedAeroRollRad;
    t.aeroHeelDeg = (this.smoothedAeroRollRad * 180) / Math.PI;
  }
}
