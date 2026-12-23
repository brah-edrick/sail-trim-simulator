import * as THREE from 'three';
import { BOAT_DIMS, clamp, getForestayPoint, getMainClewT, getMastPoint, lerp } from '../physics';
import { AppState, CONTROL_METADATA, ControlLineId, PhysicsOutput, RigState } from '../types';
import { BoatSceneHandle, createUniformTube, updateTubeGeometry } from './boat';
import {
  GENOA_SIM_U,
  GENOA_SIM_V,
  MAIN_SIM_U,
  MAIN_SIM_V,
  SPIN_SIM_U,
  SPIN_SIM_V,
  STAYSAIL_SIM_U,
  STAYSAIL_SIM_V,
  SailPhysicsEngine,
} from '../engine/sailEngine';

export interface ControlLinesHandle {
  group: THREE.Group;
  update: (
    state: AppState,
    phys: PhysicsOutput,
    engine: SailPhysicsEngine,
    boat: BoatSceneHandle,
    timeSec: number
  ) => void;
  /** Expose live 3D line polylines for automated collision verification & debugging */
  getVisibleLinePoints: () => Map<ControlLineId, THREE.Vector3[]>;
}

interface LineVisual {
  id: ControlLineId;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  pts: THREE.Vector3[];
  baseRadius: number;
  baseColor: THREE.Color;
}

interface WireSeg {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  radius: number;
  kind: 'shroud' | 'spreader' | 'forestay' | 'backstay';
  side: number; // -1 port, +1 stbd, 0 center
}

interface ObstacleContext {
  rig: RigState;
  lee: 1 | -1;
  wind: 1 | -1;
  gooseneck: THREE.Vector3;
  boomEnd: THREE.Vector3;
  mainActive: boolean;
  mainPos: Float32Array;
  mainHeadY: number;
  mainFootY: number;
  genoaActive: boolean;
  genoaPos: Float32Array;
  genoaHeadY: number;
  genoaFootY: number;
  gsActive: boolean;
  gsPos: Float32Array;
  gsHeadY: number;
  gsFootY: number;
  spinActive: boolean;
  spinPos: Float32Array;
  spinHeadY: number;
  spinFootY: number;
  wires: WireSeg[];
  shroudOuterAtY: (y: number, side: number) => number;
}

interface RouteOptions {
  avoidMast?: boolean;
  avoidBoom?: boolean;
  avoidMainsail?: boolean;
  avoidGenoa?: boolean;
  avoidGS?: boolean;
  avoidSpinnaker?: boolean;
  avoidRigging?: boolean;
  avoidForestay?: boolean;
  /** Keep spinnaker sheets & guys strictly OUTSIDE all shrouds (real sailing routing!) */
  outsideShroudsSide?: 1 | -1 | 0;
  /** Wrap wide-eased genoa/GS sheets cleanly around the OUTSIDE-AFT face of the shroud on this side */
  wrapShroudOutsideSide?: 1 | -1 | 0;
  /** Preferred lateral side (+1 stbd / -1 port / 0 auto) when pushing clear of mast/sails/boom */
  preferredSide?: 1 | -1 | 0;
  /** Keep forward of forestay (true for kite lines ahead of headstay) */
  keepForwardOfForestay?: boolean;
  /** Keep strictly below boom (true for mainsheet/vang) */
  keepBelowBoom?: boolean;
  /** Keep above deck */
  deckClearance?: number;
}

function closestPointOnSeg(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number
): [number, number, number, number] {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-8) return [ax, ay, az, 0];
  const t = clamp(((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq, 0, 1);
  return [ax + abx * t, ay + aby * t, az + abz * t, t];
}

function buildObstacleContext(
  phys: PhysicsOutput,
  engine: SailPhysicsEngine,
  boat: BoatSceneHandle
): ObstacleContext {
  const rig = phys.rig;
  const lee = phys.leewardSign;
  const wind = phys.tackSign;
  const gooseneck = boat.getGooseneckPos();
  const boomEnd = boat.getBoomPoint(1.0);
  const wires: WireSeg[] = [];

  // 1. Spreaders & Shrouds (matching exact geometry in boat.ts)
  const spreaderTips: Record<string, [number, number, number]> = {};
  for (const spec of BOAT_DIMS.spreaders) {
    const rootP = getMastPoint(rig, spec.t);
    for (const side of [-1, 1] as const) {
      const tip: [number, number, number] = [
        rootP[0] + side * spec.span,
        rootP[1] + spec.yLift,
        rootP[2] + spec.sweep,
      ];
      spreaderTips[`${side}_${spec.t}`] = tip;
      wires.push({
        ax: rootP[0], ay: rootP[1], az: rootP[2],
        bx: tip[0], by: tip[1], bz: tip[2],
        radius: 0.055,
        kind: 'spreader',
        side,
      });
    }
  }

  const topP = getMastPoint(rig, Math.min(0.97, rig.forestayMastT + 0.02));
  const lowerRootP = getMastPoint(rig, 0.34);
  for (const side of [-1, 1] as const) {
    const cp: [number, number, number] = [
      side * BOAT_DIMS.shroudChainplateX,
      BOAT_DIMS.shroudChainplateY,
      BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset,
    ];
    const lowTip = spreaderTips[`${side}_0.34`];
    const upTip = spreaderTips[`${side}_0.65`];
    // Cap shroud 3 segments
    wires.push(
      { ax: cp[0], ay: cp[1], az: cp[2], bx: lowTip[0], by: lowTip[1], bz: lowTip[2], radius: 0.045, kind: 'shroud', side },
      { ax: lowTip[0], ay: lowTip[1], az: lowTip[2], bx: upTip[0], by: upTip[1], bz: upTip[2], radius: 0.045, kind: 'shroud', side },
      { ax: upTip[0], ay: upTip[1], az: upTip[2], bx: topP[0], by: topP[1], bz: topP[2], radius: 0.045, kind: 'shroud', side },
      // Lower shroud
      { ax: cp[0], ay: cp[1], az: cp[2], bx: lowerRootP[0], by: lowerRootP[1], bz: lowerRootP[2], radius: 0.042, kind: 'shroud', side }
    );
  }

  // 2. Curved Forestay (8 segments)
  const fsN = 8;
  for (let i = 0; i < fsN; i++) {
    const p0 = getForestayPoint(rig, i / fsN, lee);
    const p1 = getForestayPoint(rig, (i + 1) / fsN, lee);
    wires.push({
      ax: p0[0], ay: p0[1], az: p0[2],
      bx: p1[0], by: p1[1], bz: p1[2],
      radius: 0.045,
      kind: 'forestay',
      side: 0,
    });
  }

  // 3. Backstay (upper single + lower split bridle)
  const mastHead = getMastPoint(rig, 1.0);
  const splitPt: [number, number, number] = [0, 2.35, BOAT_DIMS.sternZ - 0.12];
  wires.push(
    { ax: mastHead[0], ay: mastHead[1] - 0.04, az: mastHead[2] + 0.06, bx: splitPt[0], by: splitPt[1], bz: splitPt[2], radius: 0.04, kind: 'backstay', side: 0 },
    { ax: splitPt[0], ay: splitPt[1], az: splitPt[2], bx: 0.45, by: 1.0, bz: BOAT_DIMS.sternZ - 0.06, radius: 0.04, kind: 'backstay', side: 1 },
    { ax: splitPt[0], ay: splitPt[1], az: splitPt[2], bx: -0.45, by: 1.0, bz: BOAT_DIMS.sternZ - 0.06, radius: 0.04, kind: 'backstay', side: -1 }
  );

  // Outer shroud envelope X(y) on either side for clean outside-shrouds kite sheet/guy routing
  const yCp = BOAT_DIMS.shroudChainplateY;
  const yLow = spreaderTips['1_0.34'][1];
  const yUp = spreaderTips['1_0.65'][1];
  const yTop = topP[1];
  const shroudOuterAtY = (y: number, side: number): number => {
    let absX: number;
    if (y <= yCp) absX = BOAT_DIMS.shroudChainplateX;
    else if (y <= yLow) absX = lerp(BOAT_DIMS.shroudChainplateX, BOAT_DIMS.spreaders[0].span, (y - yCp) / Math.max(0.1, yLow - yCp));
    else if (y <= yUp) absX = lerp(BOAT_DIMS.spreaders[0].span, BOAT_DIMS.spreaders[1].span, (y - yLow) / Math.max(0.1, yUp - yLow));
    else absX = lerp(BOAT_DIMS.spreaders[1].span, 0.12, clamp((y - yUp) / Math.max(0.1, yTop - yUp), 0, 1));
    return side * absX;
  };

  const mainPos = engine.mainSim.renderPos;
  const headIdx = engine.mainSim.nodeIndex(0, MAIN_SIM_V) * 3;
  const mainHeadY = phys.main.active ? mainPos[headIdx + 1] : gooseneck.y;
  const mainFootY = gooseneck.y;

  const genoaActive = phys.genoa.active && phys.genoa.furlAmount < 0.92;
  const genoaPos = engine.genoaSim.renderPos;
  const genoaFootY = genoaActive
    ? Math.min(genoaPos[1], genoaPos[GENOA_SIM_U * 3 + 1])
    : BOAT_DIMS.deckY;
  const genoaHeadY = genoaActive
    ? genoaPos[engine.genoaSim.nodeIndex(0, GENOA_SIM_V) * 3 + 1]
    : BOAT_DIMS.deckY;

  const gsActive = phys.staysail.active;
  const gsPos = engine.staysailSim.renderPos;
  const gsFootY = gsActive
    ? Math.min(gsPos[1], gsPos[STAYSAIL_SIM_U * 3 + 1])
    : BOAT_DIMS.deckY;
  const gsHeadY = gsActive
    ? gsPos[engine.staysailSim.nodeIndex(0, STAYSAIL_SIM_V) * 3 + 1]
    : BOAT_DIMS.deckY;

  const spinActive = phys.spinnaker.active;
  const spinPos = engine.spinSim.renderPos;
  const spinFootY = spinActive
    ? Math.min(spinPos[1], spinPos[SPIN_SIM_U * 3 + 1])
    : BOAT_DIMS.deckY;
  const spinHeadY = spinActive
    ? spinPos[engine.spinSim.nodeIndex(0, SPIN_SIM_V) * 3 + 1]
    : BOAT_DIMS.deckY;

  return {
    rig,
    lee,
    wind,
    gooseneck,
    boomEnd,
    mainActive: phys.main.active,
    mainPos,
    mainHeadY,
    mainFootY,
    genoaActive,
    genoaPos,
    genoaHeadY,
    genoaFootY,
    gsActive,
    gsPos,
    gsHeadY,
    gsFootY,
    spinActive,
    spinPos,
    spinHeadY,
    spinFootY,
    wires,
    shroudOuterAtY,
  };
}

function pushOutOfClothSurface(
  p: THREE.Vector3,
  pos: Float32Array,
  segU: number,
  segV: number,
  yBot: number,
  yTop: number,
  minClear: number,
  preferredSide: number,
  defaultSide: number,
  biasBelowNearFoot: boolean
): void {
  if (p.y < yBot - 0.10 || p.y > yTop + 0.10) return;
  const vFrac = clamp((p.y - yBot) / Math.max(0.2, yTop - yBot), 0, 1);
  const ivCenter = clamp(Math.round(vFrac * segV), 0, segV);
  const cols = segU + 1;

  let bestDistSq = Infinity;
  let bestCx = 0, bestCy = 0, bestCz = 0;
  let bestSegTx = 0, bestSegTz = 1;
  const ivMin = Math.max(0, ivCenter - 1);
  const ivMax = Math.min(segV, ivCenter + 1);
  for (let iv = ivMin; iv <= ivMax; iv++) {
    const rowOff = iv * cols;
    for (let iu = 0; iu < segU; iu++) {
      const a3 = (rowOff + iu) * 3;
      const b3 = (rowOff + iu + 1) * 3;
      const [cx, cy, cz] = closestPointOnSeg(
        p.x, p.y, p.z,
        pos[a3], pos[a3 + 1], pos[a3 + 2],
        pos[b3], pos[b3 + 1], pos[b3 + 2]
      );
      const dSq = (p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestCx = cx; bestCy = cy; bestCz = cz;
        bestSegTx = pos[b3] - pos[a3];
        bestSegTz = pos[b3 + 2] - pos[a3 + 2];
      }
    }
  }

  if (bestDistSq < minClear * minClear) {
    const dx = p.x - bestCx, dy = p.y - bestCy, dz = p.z - bestCz;
    const dist = Math.sqrt(bestDistSq);
    if (biasBelowNearFoot) {
      // Mainsail: push cleanly outward along horizontal strip normal on preferred side
      const sLen = Math.hypot(bestSegTx, bestSegTz) || 1;
      const pref = preferredSide || defaultSide;
      let nx = (pref * bestSegTz) / sLen;
      let nz = (-pref * bestSegTx) / sLen;
      if (dx * nx + dz * nz < 0 && preferredSide === 0) {
        nx = -nx;
        nz = -nz;
      }
      p.x = bestCx + nx * minClear;
      p.z = bestCz + nz * minClear;
      if (p.y < yBot + 0.08) {
        p.y = Math.min(p.y, bestCy - 0.04);
      }
    } else if (dist > 1e-4) {
      // Other sails (Genoa, GS, Spinnaker): push radially clear of the 3D cloth surface
      const sc = minClear / dist;
      p.x = bestCx + dx * sc;
      p.y = bestCy + dy * sc;
      p.z = bestCz + dz * sc;
    } else {
      const sLen = Math.hypot(bestSegTx, bestSegTz) || 1;
      const pref = preferredSide || defaultSide;
      p.x = bestCx + ((pref * bestSegTz) / sLen) * minClear;
      p.z = bestCz + ((-pref * bestSegTx) / sLen) * minClear;
    }
  }
}

function projectPointOutOfObstacles(
  p: THREE.Vector3,
  obs: ObstacleContext,
  opts: RouteOptions
): void {
  const rig = obs.rig;

  // 1. Deck clearance
  const minDeckY = opts.deckClearance ?? BOAT_DIMS.deckY - 0.04;
  if (p.y < minDeckY && Math.abs(p.x) < BOAT_DIMS.maxBeamHalf + 0.15 && p.z > BOAT_DIMS.bowZ && p.z < BOAT_DIMS.sternZ) {
    p.y = minDeckY;
  }

  // 2. Bent Mast Cylinder clearance
  if (opts.avoidMast !== false) {
    const mastT = clamp((p.y - rig.mastBaseY) / rig.mastHeight, 0, 1);
    if (p.y >= rig.mastBaseY - 0.05 && p.y <= rig.mastBaseY + rig.mastHeight + 0.05) {
      const mp = getMastPoint(rig, mastT);
      const mastR = lerp(0.09, 0.055, mastT) + 0.048;
      const dx = p.x - mp[0];
      const dz = p.z - mp[2];
      const d = Math.hypot(dx, dz);
      if (d < mastR) {
        if (d > 1e-4) {
          const sc = mastR / d;
          p.x = mp[0] + dx * sc;
          p.z = mp[2] + dz * sc;
        } else {
          const s = opts.preferredSide || obs.lee;
          p.x = mp[0] + s * mastR;
        }
      }
    }
  }

  // 3. Boom Spar Cylinder clearance (oval spar radius ~0.08m + line clearance = 0.135m)
  if (opts.avoidBoom !== false) {
    const [cx, cy, cz] = closestPointOnSeg(
      p.x, p.y, p.z,
      obs.gooseneck.x, obs.gooseneck.y, obs.gooseneck.z,
      obs.boomEnd.x, obs.boomEnd.y, obs.boomEnd.z
    );
    const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
    const dist = Math.hypot(dx, dy, dz);
    const minBoomR = 0.14;
    if (dist < minBoomR) {
      if (opts.keepBelowBoom) {
        p.y = Math.min(p.y, cy - minBoomR);
      } else if (dist > 1e-4) {
        // Push outward/below boom so sheets clear cleanly around the spar
        const pushX = dx / dist;
        const pushY = dy / dist;
        const pushZ = dz / dist;
        p.x = cx + pushX * minBoomR;
        p.y = cy + pushY * minBoomR;
        p.z = cz + pushZ * minBoomR;
      } else {
        const s = opts.preferredSide || obs.lee;
        p.x = cx + s * minBoomR;
        p.y = cy - 0.05;
      }
    }
  }

  // 4. Live 3D Sail Cloth Surface clearances (never slice through Mainsail, Genoa, GS Staysail, or Spinnaker!)
  if (opts.avoidMainsail && obs.mainActive) {
    pushOutOfClothSurface(
      p, obs.mainPos, MAIN_SIM_U, MAIN_SIM_V,
      obs.mainFootY, obs.mainHeadY, 0.16,
      opts.preferredSide ?? 0, obs.lee, true
    );
  }
  if (opts.avoidGenoa && obs.genoaActive) {
    pushOutOfClothSurface(
      p, obs.genoaPos, GENOA_SIM_U, GENOA_SIM_V,
      obs.genoaFootY, obs.genoaHeadY, 0.14,
      opts.preferredSide ?? 0, obs.lee, false
    );
  }
  if (opts.avoidGS && obs.gsActive) {
    pushOutOfClothSurface(
      p, obs.gsPos, STAYSAIL_SIM_U, STAYSAIL_SIM_V,
      obs.gsFootY, obs.gsHeadY, 0.14,
      opts.preferredSide ?? 0, obs.lee, false
    );
  }
  if (opts.avoidSpinnaker && obs.spinActive) {
    pushOutOfClothSurface(
      p, obs.spinPos, SPIN_SIM_U, SPIN_SIM_V,
      obs.spinFootY, obs.spinHeadY, 0.14,
      opts.preferredSide ?? 0, obs.lee, false
    );
  }

  // 5. Spinnaker Sheet / Guy real-world OUTSIDE-ALL-SHROUDS routing!
  if (opts.outsideShroudsSide) {
    const s = opts.outsideShroudsSide;
    const shroudZ = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;
    if (p.z > BOAT_DIMS.mastBaseZ - 0.55 && p.z < shroudZ + 1.15 && p.y < rig.mastBaseY + rig.mastHeight * 0.96) {
      const outerX = obs.shroudOuterAtY(p.y, s);
      const minAbsX = Math.abs(outerX) + 0.10;
      if (p.x * s < minAbsX) {
        p.x = s * minAbsX;
      }
    }
  }

  // 5b. Wide-eased Genoa/GS sheets wrapping cleanly around the OUTSIDE-AFT face of the shroud
  //     (when clew is blown far outboard/forward of the chainplate, the sheet wraps outside the shroud
  //      before turning inboard to the jib car — never slicing diagonally across the shroud wire!)
  if (opts.wrapShroudOutsideSide) {
    const s = opts.wrapShroudOutsideSide;
    const shroudZ = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;
    if (p.z > shroudZ - 0.65 && p.z < shroudZ + 0.14 && p.y < rig.mastBaseY + rig.mastHeight * 0.92) {
      const outerX = obs.shroudOuterAtY(p.y, s);
      const minAbsX = Math.abs(outerX) + 0.11;
      if (p.x * s < minAbsX) {
        p.x = s * minAbsX;
      }
    }
  }

  // 6. Standing Rigging Wire clearance (Shrouds, Spreaders, Forestay, Backstay)
  if (opts.avoidRigging !== false) {
    for (let w = 0; w < obs.wires.length; w++) {
      const wire = obs.wires[w];
      if (wire.kind === 'forestay' && opts.avoidForestay === false) continue;
      const [cx, cy, cz] = closestPointOnSeg(
        p.x, p.y, p.z,
        wire.ax, wire.ay, wire.az,
        wire.bx, wire.by, wire.bz
      );
      const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
      const dist = Math.hypot(dx, dy, dz);
      const minR = wire.kind === 'shroud' ? wire.radius + 0.068 : wire.radius + 0.042;
      if (dist < minR) {
        if (wire.kind === 'forestay' && opts.keepForwardOfForestay) {
          // Keep spinnaker lines strictly FORWARD/OUTBOARD of the forestay (never cutting behind it!)
          const sidePush = opts.preferredSide || (p.x >= 0 ? 1 : -1);
          p.z = Math.min(p.z, cz - minR * 0.85);
          if (Math.abs(p.x - cx) < minR * 0.6) p.x = cx + sidePush * minR * 0.7;
        } else if (
          wire.kind === 'shroud' &&
          ((opts.outsideShroudsSide && opts.outsideShroudsSide === wire.side) ||
            (opts.wrapShroudOutsideSide && opts.wrapShroudOutsideSide === wire.side))
        ) {
          p.x = wire.side * Math.max(Math.abs(p.x), Math.abs(cx) + minR);
          if (opts.wrapShroudOutsideSide === wire.side) {
            p.z = Math.max(p.z, cz + 0.04);
          }
        } else if (dist > 1e-4) {
          const sc = minR / dist;
          p.x = cx + dx * sc;
          p.y = cy + dy * sc;
          p.z = cz + dz * sc;
        } else {
          const s = opts.preferredSide || wire.side || obs.lee;
          p.x = cx + s * minR;
        }
      }
    }
  }
}

/**
 * Route a subdivided 3D rope span from `a` to `b` with optional catenary sag,
 * wrapping smoothly and tautly around the mast, boom, live sails, shrouds, spreaders, and forestay!
 */
function routeClearSpan(
  a: [number, number, number],
  b: [number, number, number],
  numSamples: number,
  sag: number,
  opts: RouteOptions,
  obs: ObstacleContext
): [number, number, number][] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < numSamples; i++) {
    const t = i / (numSamples - 1);
    const sagOff = sag > 0 ? Math.sin(Math.PI * t) * sag : 0;
    pts.push(
      new THREE.Vector3(
        lerp(a[0], b[0], t),
        lerp(a[1], b[1], t) - sagOff,
        lerp(a[2], b[2], t)
      )
    );
  }

  // Iterative collision projection + elastic string tension fairing so ropes wrap smoothly around obstacles
  const probe = new THREE.Vector3();
  const delta = new THREE.Vector3();
  for (let iter = 0; iter < 10; iter++) {
    for (let i = 1; i < numSamples - 1; i++) {
      projectPointOutOfObstacles(pts[i], obs, opts);
    }
    // Check sub-segment points (25%, 50%, 75%) so NO chord can ever slice across a thin wire, spar, or cloth!
    for (let i = 0; i < numSamples - 1; i++) {
      for (const f of [0.25, 0.5, 0.75]) {
        probe.lerpVectors(pts[i], pts[i + 1], f);
        const ox = probe.x, oy = probe.y, oz = probe.z;
        projectPointOutOfObstacles(probe, obs, opts);
        const dx = probe.x - ox, dy = probe.y - oy, dz = probe.z - oz;
        if (dx * dx + dy * dy + dz * dz > 1e-6) {
          delta.set(dx, dy, dz);
          const w0 = 1 - f;
          const w1 = f;
          if (i > 0) pts[i].addScaledVector(delta, 0.75 * w0 + 0.25);
          if (i + 1 < numSamples - 1) pts[i + 1].addScaledVector(delta, 0.75 * w1 + 0.25);
        }
      }
    }
    // Elastic string tension (keep taut except on final 2 passes!)
    if (iter < 7) {
      for (let i = 1; i < numSamples - 1; i++) {
        pts[i].x = lerp(pts[i].x, (pts[i - 1].x + pts[i + 1].x) * 0.5, 0.34);
        pts[i].y = lerp(pts[i].y, (pts[i - 1].y + pts[i + 1].y) * 0.5, 0.34);
        pts[i].z = lerp(pts[i].z, (pts[i - 1].z + pts[i + 1].z) * 0.5, 0.34);
      }
    }
  }
  // Final strict clearance guarantee on every interior vertex
  for (let i = 1; i < numSamples - 1; i++) {
    projectPointOutOfObstacles(pts[i], obs, opts);
  }

  return pts.map((v) => [v.x, v.y, v.z]);
}

/**
 * Renders every control line on the boat as a clear 3D rope with real lead blocks & routing.
 * Hovering or dragging any slider highlights that specific control line in bright glowing color!
 */
export function createControlLinesVisualizer(): ControlLinesHandle {
  const group = new THREE.Group();
  const lines = new Map<ControlLineId, LineVisual>();

  const registerLine = (id: ControlLineId, numPts: number, baseRadius = 0.017) => {
    const pts = Array.from({ length: numPts }, () => new THREE.Vector3());
    const baseColor = new THREE.Color(CONTROL_METADATA[id].color);
    const mat = new THREE.MeshStandardMaterial({
      color: baseColor.clone(),
      emissive: baseColor.clone(),
      emissiveIntensity: 0.14,
      roughness: 0.45,
      metalness: 0.1,
    });
    const mesh = new THREE.Mesh(createUniformTube(pts, baseRadius, 10), mat);
    group.add(mesh);
    lines.set(id, { id, mesh, mat, pts, baseRadius, baseColor });
  };

  // Mainsail & Rig lines (higher point counts follow bent mast, boom, and curved sail leech cleanly!)
  registerLine('mainSheet', 5, 0.020);
  registerLine('traveler', 3, 0.016);
  registerLine('mainCunningham', 5, 0.017);
  registerLine('mainHalyard', 14, 0.016);
  registerLine('outhaul', 6, 0.017);
  registerLine('boomVang', 5, 0.024);
  registerLine('leechLine', 16, 0.014);
  registerLine('backstay', 6, 0.019);
  registerLine('mastRake', 14, 0.022); // visual highlight along bent mast centerline when adjusting rake

  // Genoa lines
  registerLine('jibSheet', 16, 0.020);
  registerLine('jibCunningham', 5, 0.016);
  registerLine('jibHalyard', 14, 0.016);
  registerLine('jibCar', 3, 0.018);
  registerLine('genoaFurler', 8, 0.016);
  registerLine('inhauler', 7, 0.017);
  registerLine('outhauler', 7, 0.017);

  // Spinnaker lines (multi-segment spans wrap cleanly outside shrouds, boom, mainsail, and forestay!)
  registerLine('spinSheet', 20, 0.020);
  registerLine('spinGuy', 18, 0.020);
  registerLine('spinTackLine', 14, 0.019);
  registerLine('spinHalyard', 14, 0.017);
  registerLine('spinSnuffer', 16, 0.016);
  registerLine('spinTwingSheet', 7, 0.017);
  registerLine('spinTwingGuy', 7, 0.017);
  registerLine('poleToppingLift', 14, 0.018);
  registerLine('poleDownhaul', 14, 0.018);
  registerLine('poleCar', 6, 0.018);

  // Genoa Staysail (GS) lines
  registerLine('gsSheet', 16, 0.018);
  registerLine('gsHalyard', 14, 0.015);
  registerLine('gsLead', 3, 0.016);

  // Extra visual indicator ring for active inhauler/outhauler floating block
  const floatingRingMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.35,
  });
  const jibLeadRing = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.016, 8, 16), floatingRingMat);
  group.add(jibLeadRing);

  // --- High-Visibility Highlight FX Overlay (Glowing Halo + Tracing 3D Arrows + Beacons + Floating Label) ---
  const fxGroup = new THREE.Group();
  fxGroup.visible = false;
  group.add(fxGroup);

  const HALO_SAMPLES = 24;
  const haloPts = Array.from({ length: HALO_SAMPLES }, () => new THREE.Vector3());
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.38,
    depthTest: false,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(createUniformTube(haloPts, 0.07, 8), haloMat);
  haloMesh.renderOrder = 15;
  fxGroup.add(haloMesh);

  // 4 Floating 3D Arrows tracing along the highlighted line's path
  const ARROW_COUNT = 4;
  const arrowCoreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    depthTest: false,
    depthWrite: false,
  });
  const arrowAccentMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    depthTest: false,
    depthWrite: false,
  });
  const arrows: THREE.Group[] = [];
  for (let i = 0; i < ARROW_COUNT; i++) {
    const aGroup = new THREE.Group();
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.42, 10), arrowAccentMat);
    head.position.y = 0.16;
    head.renderOrder = 21;
    aGroup.add(head);

    const coreHead = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.28, 8), arrowCoreMat);
    coreHead.position.y = 0.14;
    coreHead.renderOrder = 22;
    aGroup.add(coreHead);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 8), arrowAccentMat);
    shaft.position.y = -0.18;
    shaft.renderOrder = 21;
    aGroup.add(shaft);

    fxGroup.add(aGroup);
    arrows.push(aGroup);
  }

  // Pulsing Endpoint / Hardware Beacon Spheres
  const beaconMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    depthTest: false,
    depthWrite: false,
  });
  const beaconStart = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), beaconMat);
  const beaconEnd = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), beaconMat);
  beaconStart.renderOrder = 18;
  beaconEnd.renderOrder = 18;
  fxGroup.add(beaconStart, beaconEnd);

  // Floating 3D Pill Label Sprite (cached per ControlLineId)
  const labelTextures = new Map<ControlLineId, THREE.CanvasTexture>();
  const labelSpriteMat = new THREE.SpriteMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const labelSprite = new THREE.Sprite(labelSpriteMat);
  labelSprite.renderOrder = 25;
  fxGroup.add(labelSprite);
  let activeLabelId: ControlLineId | null = null;

  const setLine = (
    id: ControlLineId,
    visible: boolean,
    coords: [number, number, number][],
    highlighted: ControlLineId | null,
    showNormalLines: boolean
  ) => {
    const lv = lines.get(id);
    if (!lv) return;
    const isHighlighted = highlighted === id;
    const shouldShow = visible && (showNormalLines || isHighlighted);
    lv.mesh.visible = shouldShow;
    if (!shouldShow) return;

    const isDimmed = highlighted !== null && !isHighlighted;
    const radius = isHighlighted ? lv.baseRadius * 2.5 : isDimmed ? lv.baseRadius * 0.72 : lv.baseRadius;

    for (let i = 0; i < lv.pts.length; i++) {
      const c = coords[Math.min(i, coords.length - 1)];
      lv.pts[i].set(c[0], c[1], c[2]);
    }
    updateTubeGeometry(lv.mesh.geometry as THREE.BufferGeometry, lv.pts, radius, radius, 10);

    if (isHighlighted) {
      lv.mat.color.setHex(0xffffff);
      lv.mat.emissive.copy(lv.baseColor);
      lv.mat.emissiveIntensity = 1.35;
      lv.mat.opacity = 1;
      lv.mat.transparent = false;
    } else if (isDimmed) {
      lv.mat.color.copy(lv.baseColor).multiplyScalar(0.45);
      lv.mat.emissiveIntensity = 0.02;
      lv.mat.opacity = 0.28;
      lv.mat.transparent = true;
    } else {
      lv.mat.color.copy(lv.baseColor);
      lv.mat.emissive.copy(lv.baseColor);
      lv.mat.emissiveIntensity = 0.16;
      lv.mat.opacity = 0.95;
      lv.mat.transparent = false;
    }
  };

  const update = (
    state: AppState,
    phys: PhysicsOutput,
    engine: SailPhysicsEngine,
    boat: BoatSceneHandle,
    timeSec: number
  ) => {
    const showNormalLines = state.toggles.lines;
    const hl = state.highlightedLine;
    group.visible = showNormalLines || hl !== null;
    if (!group.visible) return;

    const rig = phys.rig;
    const lee = phys.leewardSign;
    const wind = phys.tackSign;

    const mastBase = getMastPoint(rig, 0);
    const mastHead = getMastPoint(rig, 1);
    const gooseneck = boat.getGooseneckPos();
    const boomSheetPt = boat.getBoomPoint(BOAT_DIMS.boomSheetAttachT);
    const boomVangPt = boat.getBoomPoint(BOAT_DIMS.boomVangAttachT);
    const boomEnd = boat.getBoomPoint(0.98);
    const fullMainSpanT = 0.985 - BOAT_DIMS.gooseneckT;
    const reefedMainMaxT = Math.max(
      BOAT_DIMS.gooseneckT + 0.20,
      BOAT_DIMS.gooseneckT + fullMainSpanT * phys.main.hoistScale - phys.main.headDrop / rig.mastHeight
    );
    const mainHead = getMastPoint(rig, reefedMainMaxT);

    const emit = (id: ControlLineId, visible: boolean, coords: [number, number, number][]) =>
      setLine(id, visible, coords, hl, showNormalLines);

    // Build live 3D obstacle set (bent mast, boom, live mainsail cloth, shrouds, spreaders, forestay, backstay)
    const obs = buildObstacleContext(phys, engine, boat);

    // Helper: sample along bent mast outside tube so halyards NEVER slice chord-wise through a bent mast!
    const sampleBentMastTrack = (
      tStart: number,
      tEnd: number,
      count: number,
      xOff: number,
      zOff: number
    ): [number, number, number][] => {
      const out: [number, number, number][] = [];
      for (let i = 0; i < count; i++) {
        const t = lerp(tStart, tEnd, i / (count - 1));
        const mp = getMastPoint(rig, t);
        const r = lerp(0.095, 0.062, t) + 0.055;
        const mag = Math.hypot(xOff, zOff) || 1;
        out.push([mp[0] + (xOff / mag) * r, mp[1], mp[2] + (zOff / mag) * r]);
      }
      return out;
    };

    // --- MAINSAIL & RIG LINES ---
    const mainOn = phys.main.active;

    // Mainsheet: multi-purchase zig-zag cleanly below boom underside to traveler car
    const travCar: [number, number, number] = [phys.main.travelerX, BOAT_DIMS.travelerY + 0.08, BOAT_DIMS.travelerZ];
    emit('mainSheet', mainOn, [
      [travCar[0] - 0.04, travCar[1], travCar[2]],
      [boomSheetPt.x - 0.04, boomSheetPt.y - 0.11, boomSheetPt.z],
      [travCar[0] + 0.04, travCar[1], travCar[2]],
      [boomSheetPt.x + 0.04, boomSheetPt.y - 0.11, boomSheetPt.z],
      [travCar[0], travCar[1] + 0.02, travCar[2] + 0.35],
    ]);

    // Traveler control line across track
    emit('traveler', mainOn, [
      [-BOAT_DIMS.travelerHalfSpan, BOAT_DIMS.travelerY + 0.07, BOAT_DIMS.travelerZ],
      travCar,
      [BOAT_DIMS.travelerHalfSpan, BOAT_DIMS.travelerY + 0.07, BOAT_DIMS.travelerZ],
    ]);

    // Main Cunningham (runs cleanly down the windward/side face of mast clear of the boom gooseneck!)
    const cunnSide = -lee;
    const cunnPts = sampleBentMastTrack(0.015, BOAT_DIMS.gooseneckT + 0.065, 4, cunnSide * 0.13, 0.04);
    cunnPts.unshift([mastBase[0] + cunnSide * 0.22, mastBase[1] + 0.10, mastBase[2] + 0.65]);
    emit('mainCunningham', mainOn, cunnPts);

    // Main Halyard (hugs side-aft face of bent mast clear of boom gooseneck -> masthead -> sail head)
    const mainHalSide = -lee;
    const mainHalPts = sampleBentMastTrack(0.015, 0.992, 12, mainHalSide * 0.11, 0.07);
    mainHalPts.push(
      [mainHead[0], mainHead[1], mainHead[2] + 0.15],
      [mainHead[0], mainHead[1] - 0.10, mainHead[2] + 0.16]
    );
    emit('mainHalyard', mainOn, mainHalPts);

    // Outhaul (runs strictly along top surface of boom to reefed/full clew)
    const clewT = getMainClewT(state.main.outhaul, phys.main.footScale);
    const outhaulPts: [number, number, number][] = [];
    for (let i = 0; i < 5; i++) {
      const p = boat.getBoomPoint(lerp(0.02, clewT, i / 4));
      outhaulPts.push([p.x, p.y + 0.115, p.z]);
    }
    outhaulPts.push([boomEnd.x, boomEnd.y + 0.105, boomEnd.z]);
    emit('outhaul', mainOn, outhaulPts);

    // Boom Vang (mast base diagonally up to underside of boom — strictly clear of boom!)
    emit('boomVang', mainOn, [
      [mastBase[0], mastBase[1] + 0.14, mastBase[2] + 0.13],
      [
        lerp(mastBase[0], boomVangPt.x, 0.35),
        lerp(mastBase[1] + 0.14, boomVangPt.y - 0.12, 0.35),
        lerp(mastBase[2] + 0.13, boomVangPt.z, 0.35),
      ],
      [
        lerp(mastBase[0], boomVangPt.x, 0.70),
        lerp(mastBase[1] + 0.14, boomVangPt.y - 0.12, 0.70),
        lerp(mastBase[2] + 0.13, boomVangPt.z, 0.70),
      ],
      [boomVangPt.x, boomVangPt.y - 0.12, boomVangPt.z],
      [boomVangPt.x, boomVangPt.y - 0.10, boomVangPt.z],
    ]);

    // Leech line traces the ACTUAL faired trailing-edge cloth vertices of the mainsail!
    const leechPts: [number, number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const iv = Math.round((i / 15) * MAIN_SIM_V);
      const idx3 = engine.mainSim.nodeIndex(MAIN_SIM_U, iv) * 3;
      leechPts.push([
        engine.mainSim.renderPos[idx3],
        engine.mainSim.renderPos[idx3 + 1],
        engine.mainSim.renderPos[idx3 + 2],
      ]);
    }
    emit('leechLine', mainOn, leechPts);

    // Backstay (always visible on the rig!)
    const splitPt: [number, number, number] = [0, 2.35, BOAT_DIMS.sternZ - 0.12];
    emit('backstay', true, [
      [mastHead[0], mastHead[1] - 0.04, mastHead[2] + 0.08],
      [lerp(mastHead[0], splitPt[0], 0.5), lerp(mastHead[1] - 0.04, splitPt[1], 0.5), lerp(mastHead[2] + 0.08, splitPt[2], 0.5)],
      splitPt,
      [0.45, 1.0, BOAT_DIMS.sternZ - 0.06],
      splitPt,
      [-0.45, 1.0, BOAT_DIMS.sternZ - 0.06],
    ]);

    // Mast Rake highlight line (hugs bent mast centerline)
    const mastRakePts: [number, number, number][] = [];
    for (let i = 0; i < 14; i++) {
      mastRakePts.push(getMastPoint(rig, i / 13));
    }
    emit('mastRake', hl === 'mastRake', mastRakePts);

    // --- GENOA / HEADSAIL LINES ---
    const genoaOn = phys.genoa.active;
    const gSide = phys.genoa.sideSign; // Leeward normally, or windward when Wing-on-Wing!
    const winchPos: [number, number, number] = [gSide * 1.18, 1.32, 2.35];
    const jibHead = getForestayPoint(rig, Math.max(0.55, 0.99 - phys.genoa.headDrop / 12.2), lee);
    const jibTack = getForestayPoint(rig, 0.0, lee);
    const jibCunnPt = getForestayPoint(rig, 0.07, lee);

    // Genoa sheet attaches directly to REAL simulated cloth clew & routes strictly clear of mast, boom, mainsail, GS, and shrouds!
    const liveGenoaClew = phys.genoa.furlAmount < 0.95 ? engine.telemetry.genoaClew : phys.genoa.clewLocal;
    if (genoaOn) {
      const shroudZ = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;
      const jibClewOutboard =
        liveGenoaClew[0] * gSide > BOAT_DIMS.shroudChainplateX - 0.15 && liveGenoaClew[2] < shroudZ + 0.08;
      const jibWrapSide: 1 | -1 | 0 = jibClewOutboard ? gSide : 0;
      const jibFreeSpan = routeClearSpan(
        liveGenoaClew,
        phys.genoa.leadPointLocal,
        14,
        0,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGS: true,
          avoidRigging: true,
          avoidForestay: true,
          wrapShroudOutsideSide: jibWrapSide,
          preferredSide: gSide,
          deckClearance: BOAT_DIMS.deckY + 0.05,
        },
        obs
      );
      const jibTail = routeClearSpan(
        phys.genoa.leadPointLocal,
        phys.genoa.carLocal,
        3,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, preferredSide: gSide },
        obs
      );
      const jibToWinch = routeClearSpan(
        phys.genoa.carLocal,
        winchPos,
        3,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, preferredSide: gSide },
        obs
      );
      emit('jibSheet', true, [...jibFreeSpan, jibTail[1], jibTail[2], jibToWinch[1], jibToWinch[2]]);
    } else {
      emit('jibSheet', false, []);
    }

    emit('jibCar', genoaOn, [
      [gSide * BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.06, BOAT_DIMS.jibTrackFwdZ],
      phys.genoa.carLocal,
      [gSide * BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.06, BOAT_DIMS.jibTrackAftZ],
    ]);

    // Jib Halyard hugs side-forward face of bent mast cleanly clear of mast bend up to hounds, then forward to shackle!
    const jibHalPts = sampleBentMastTrack(0.015, rig.forestayMastT - 0.006, 12, -0.09, -0.09);
    const jibShackle: [number, number, number] = [jibHead[0], jibHead[1], jibHead[2] - 0.09];
    jibHalPts.push(jibShackle, [jibShackle[0], jibShackle[1] - 0.10, jibShackle[2] - 0.04]);
    emit('jibHalyard', genoaOn, jibHalPts);

    emit('jibCunningham', genoaOn && phys.genoa.furlAmount < 0.95, [
      jibCunnPt,
      getForestayPoint(rig, 0.035, lee),
      jibTack,
      [0, BOAT_DIMS.forestayDeckY + 0.02, BOAT_DIMS.forestayDeckZ + 0.40],
      [0, BOAT_DIMS.forestayDeckY - 0.02, BOAT_DIMS.forestayDeckZ + 0.80],
    ]);

    // Genoa Furling Line (furler drum at bow -> starboard stanchions outside shrouds -> cockpit!)
    emit('genoaFurler', genoaOn, [
      [0.14, BOAT_DIMS.forestayDeckY + 0.08, BOAT_DIMS.forestayDeckZ],
      [0.92, 1.18, -3.9],
      [1.48, 1.14, -2.1],
      [1.76, 1.12, -0.25], // strictly outside starboard chainplate (1.68)
      [1.74, 1.12, 0.85],
      [1.62, 1.12, 1.85],
      [1.42, 1.18, 2.55],
      [1.22, 1.26, 3.1],
    ]);

    const showInhauler = genoaOn && state.genoa.useInhauler;
    if (showInhauler) {
      const inhSpan = routeClearSpan(
        [gSide * BOAT_DIMS.inhaulerX, BOAT_DIMS.inhaulerY, BOAT_DIMS.inhaulerZ],
        phys.genoa.leadPointLocal,
        6,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, preferredSide: gSide },
        obs
      );
      inhSpan.push([gSide * BOAT_DIMS.inhaulerX, BOAT_DIMS.inhaulerY - 0.04, BOAT_DIMS.inhaulerZ + 0.5]);
      emit('inhauler', true, inhSpan);
    } else {
      emit('inhauler', false, []);
    }

    const showOuthauler = genoaOn && state.genoa.useOuthauler;
    if (showOuthauler) {
      const outhSpan = routeClearSpan(
        [gSide * BOAT_DIMS.outhaulerX, BOAT_DIMS.outhaulerY, BOAT_DIMS.outhaulerZ],
        phys.genoa.leadPointLocal,
        6,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, preferredSide: gSide },
        obs
      );
      outhSpan.push([gSide * BOAT_DIMS.outhaulerX, BOAT_DIMS.outhaulerY, BOAT_DIMS.outhaulerZ + 0.6]);
      emit('outhauler', true, outhSpan);
    } else {
      emit('outhauler', false, []);
    }

    jibLeadRing.visible = genoaOn && (showInhauler || showOuthauler);
    if (jibLeadRing.visible) {
      jibLeadRing.position.set(
        phys.genoa.leadPointLocal[0],
        phys.genoa.leadPointLocal[1],
        phys.genoa.leadPointLocal[2]
      );
    }

    // --- SPINNAKER LINES ---
    const spinOn = phys.spinnaker.active;
    const isPoleSpin = phys.spinnaker.type === 'sym' || phys.spinnaker.type === 'asym_pole';
    const hasTackLine = phys.spinnaker.type === 'asym' || phys.spinnaker.type === 'asym_pole';
    const spinWinchLee: [number, number, number] = [lee * 1.15, 1.32, 3.45];
    const spinWinchWind: [number, number, number] = [wind * 1.15, 1.32, 3.45];
    const spinSternLee: [number, number, number] = [lee * BOAT_DIMS.sternBlockX, BOAT_DIMS.sternBlockY + 0.05, BOAT_DIMS.sternBlockZ];
    const spinSternWind: [number, number, number] = [wind * BOAT_DIMS.sternBlockX, BOAT_DIMS.sternBlockY + 0.05, BOAT_DIMS.sternBlockZ];

    // Spinnaker lines attach directly to REAL simulated cloth head, tack, and clew!
    const liveSpinClew = engine.telemetry.spinClew;
    const liveSpinTack = engine.telemetry.spinTack;
    const liveSpinHead = engine.telemetry.spinHead;

    // Spinnaker sheet: gravity catenary sag in light air/collapse, routed strictly OUTSIDE all shrouds,
    // boom, mainsail, and forestay!
    if (spinOn) {
      const sheetLoad = clamp(engine.telemetry.spinFillFactor * clamp((phys.effectiveTwsKnots - 4) / 5.5, 0, 1), 0, 1);
      const sheetSag = (1 - sheetLoad) * 0.65;
      const sheetFree = routeClearSpan(
        liveSpinClew,
        phys.spinnaker.sheetLeadLocal,
        16,
        sheetSag,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGS: true,
          avoidRigging: true,
          avoidForestay: true,
          outsideShroudsSide: lee,
          preferredSide: lee,
          keepForwardOfForestay: false,
          deckClearance: BOAT_DIMS.deckY - 0.02,
        },
        obs
      );
      const sheetAft = routeClearSpan(
        phys.spinnaker.sheetLeadLocal,
        spinSternLee,
        4,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, outsideShroudsSide: lee, preferredSide: lee },
        obs
      );
      emit('spinSheet', true, [...sheetFree, sheetAft[1], sheetAft[2], spinSternLee, spinWinchLee]);
    } else {
      emit('spinSheet', false, []);
    }

    // Spinnaker Guy: runs strictly OUTSIDE all windward shrouds, boom, mainsail, GS, and clear of forestay!
    const guyAttachPt = rig.poleDetached ? liveSpinTack : rig.poleTipLocal;
    if (spinOn && isPoleSpin) {
      const guyFree = routeClearSpan(
        guyAttachPt,
        phys.spinnaker.guyLeadLocal,
        14,
        0,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGS: true,
          avoidRigging: true,
          avoidForestay: true,
          outsideShroudsSide: wind,
          preferredSide: wind,
          keepForwardOfForestay: false,
          deckClearance: BOAT_DIMS.deckY + 0.02,
        },
        obs
      );
      const guyAft = routeClearSpan(
        phys.spinnaker.guyLeadLocal,
        spinSternWind,
        4,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, outsideShroudsSide: wind, preferredSide: wind },
        obs
      );
      emit('spinGuy', true, [...guyFree, guyAft[1], guyAft[2], spinSternWind, spinWinchWind]);
    } else {
      emit('spinGuy', false, []);
    }

    // Spinnaker Tack Line: foredeck block -> bowsprit/pole tip -> live tack, strictly clear of forestay, GS & rigging!
    const tackLineMid =
      phys.spinnaker.type === 'asym_pole'
        ? rig.poleDetached
          ? rig.bowspritTipLocal
          : rig.poleTipLocal
        : phys.spinnaker.tackAnchorLocal;
    if (spinOn && hasTackLine) {
      // Route tack line cleanly alongside the forestay/furler drum (never slicing through the stemhead stay!)
      const tackDeck: [number, number, number] = [0.18, BOAT_DIMS.forestayDeckY + 0.06, BOAT_DIMS.forestayDeckZ + 0.65];
      const tackSpan1 = routeClearSpan(
        tackDeck,
        tackLineMid,
        8,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, avoidForestay: true, preferredSide: 1, keepForwardOfForestay: false },
        obs
      );
      const tackSpan2 = routeClearSpan(
        tackLineMid,
        liveSpinTack,
        7,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidGS: true, avoidRigging: true, avoidForestay: true, preferredSide: wind, keepForwardOfForestay: true },
        obs
      );
      emit('spinTackLine', true, [...tackSpan1, ...tackSpan2.slice(1)]);
    } else {
      emit('spinTackLine', false, []);
    }

    // Spinnaker Halyard hugs forward face of bent mast up to kite hoist crane, then forward to live head!
    const spinHalPts = sampleBentMastTrack(0.015, rig.spinHalyardMastT, 12, 0.02, -0.14);
    spinHalPts.push(liveSpinHead, [liveSpinHead[0], liveSpinHead[1] - 0.08, liveSpinHead[2]]);
    emit('spinHalyard', spinOn, spinHalPts);

    // Snuffer Sock Control Line (routed forward of forestay & clear of mast/boom/rigging!)
    const sV = phys.spinnaker.sockBottomV;
    const mouthApprox: [number, number, number] = [
      liveSpinTack[0] + (liveSpinHead[0] - liveSpinTack[0]) * sV,
      liveSpinTack[1] + (liveSpinHead[1] - liveSpinTack[1]) * sV,
      liveSpinTack[2] + (liveSpinHead[2] - liveSpinTack[2]) * sV - 0.35,
    ];
    if (spinOn && state.spinnaker.useSnufferSock) {
      const snuf1 = routeClearSpan(
        [0, BOAT_DIMS.forestayDeckY + 0.1, BOAT_DIMS.forestayDeckZ + 0.9],
        mouthApprox,
        8,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidRigging: true, avoidForestay: true, preferredSide: lee, keepForwardOfForestay: true },
        obs
      );
      const snuf2 = routeClearSpan(
        mouthApprox,
        liveSpinHead,
        8,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidRigging: true, avoidForestay: true, preferredSide: lee, keepForwardOfForestay: true },
        obs
      );
      emit('spinSnuffer', true, [...snuf1, ...snuf2.slice(1), [0.18, BOAT_DIMS.forestayDeckY + 0.1, BOAT_DIMS.forestayDeckZ + 1.3]]);
    } else {
      emit('spinSnuffer', false, []);
    }

    if (spinOn) {
      const twS = routeClearSpan(
        [lee * BOAT_DIMS.twingDeckX, BOAT_DIMS.twingDeckY, BOAT_DIMS.twingDeckZ],
        phys.spinnaker.sheetLeadLocal,
        6,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidRigging: true, outsideShroudsSide: lee, preferredSide: lee },
        obs
      );
      twS.push([lee * (BOAT_DIMS.twingDeckX - 0.35), BOAT_DIMS.twingDeckY + 0.04, BOAT_DIMS.twingDeckZ + 0.65]);
      emit('spinTwingSheet', true, twS);
    } else {
      emit('spinTwingSheet', false, []);
    }

    if (spinOn && isPoleSpin) {
      const twG = routeClearSpan(
        [wind * BOAT_DIMS.twingDeckX, BOAT_DIMS.twingDeckY, BOAT_DIMS.twingDeckZ],
        phys.spinnaker.guyLeadLocal,
        6,
        0,
        { avoidMast: true, avoidBoom: true, avoidMainsail: true, avoidRigging: true, outsideShroudsSide: wind, preferredSide: wind },
        obs
      );
      twG.push([wind * (BOAT_DIMS.twingDeckX - 0.35), BOAT_DIMS.twingDeckY + 0.04, BOAT_DIMS.twingDeckZ + 0.65]);
      emit('spinTwingGuy', true, twG);
    } else {
      emit('spinTwingGuy', false, []);
    }

    // Pole Topping Lift: exits mast front, runs cleanly clear of mast, shrouds, spreaders, forestay, GS & mainsail to pole!
    if (spinOn && isPoleSpin) {
      const topLiftExit = getMastPoint(rig, BOAT_DIMS.toppingLiftMastT);
      const liftSpan = routeClearSpan(
        [topLiftExit[0], topLiftExit[1], topLiftExit[2] - 0.12],
        rig.poleTipLocal,
        14,
        0,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGS: true,
          avoidRigging: true,
          avoidForestay: true,
          preferredSide: wind,
        },
        obs
      );
      emit('poleToppingLift', true, liftSpan);
    } else {
      emit('poleToppingLift', false, []);
    }

    // Pole Downhaul (Foreguy): Symmetric Spinnaker ONLY!
    // Runs from foredeck mast-base organizer -> centerline foredeck padeye block -> outer pole tip,
    // staying cleanly clear of forestay, GS staysail, mast, shrouds, and boom!
    if (spinOn && phys.spinnaker.type === 'sym') {
      const downhaulPadeye: [number, number, number] = [0, BOAT_DIMS.deckY + 0.14, -2.45];
      const downhaulLead: [number, number, number] = [wind * 0.18, BOAT_DIMS.deckY + 0.11, BOAT_DIMS.mastBaseZ - 0.12];
      const downSpan = routeClearSpan(
        downhaulPadeye,
        rig.poleTipLocal,
        13,
        0,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGS: true,
          avoidRigging: true,
          avoidForestay: true,
          preferredSide: wind,
          deckClearance: BOAT_DIMS.deckY + 0.06,
        },
        obs
      );
      emit('poleDownhaul', true, [downhaulLead, ...downSpan]);
    } else {
      emit('poleDownhaul', false, []);
    }

    const poleTrackPts = sampleBentMastTrack(
      (BOAT_DIMS.poleTrackMinY - rig.mastBaseY) / rig.mastHeight,
      (BOAT_DIMS.poleTrackMaxY - rig.mastBaseY) / rig.mastHeight,
      6,
      0,
      -0.13
    );
    emit('poleCar', spinOn && isPoleSpin, poleTrackPts);

    // --- GENOA STAYSAIL (GS) LINES ---
    const gsOn = phys.staysail.active;
    const gsSide = phys.staysail.sideSign;
    const gsWinch: [number, number, number] = [gsSide * 1.12, 1.32, 2.85];
    const liveGsClew = engine.telemetry.staysailClew;
    const liveGsHead = engine.telemetry.staysailHead;

    if (gsOn) {
      const shroudZ = BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset;
      const gsClewOutboard =
        liveGsClew[0] * gsSide > BOAT_DIMS.shroudChainplateX - 0.15 && liveGsClew[2] < shroudZ + 0.08;
      const gsWrapSide: 1 | -1 | 0 = gsClewOutboard ? gsSide : 0;
      const gsFree = routeClearSpan(
        liveGsClew,
        phys.staysail.leadPointLocal,
        14,
        0,
        {
          avoidMast: true,
          avoidBoom: true,
          avoidMainsail: true,
          avoidGenoa: true,
          avoidSpinnaker: true,
          avoidRigging: true,
          avoidForestay: true,
          wrapShroudOutsideSide: gsWrapSide,
          preferredSide: gsSide,
          deckClearance: BOAT_DIMS.deckY + 0.05,
        },
        obs
      );
      const gsMidBlock: [number, number, number] = [gsSide * (BOAT_DIMS.jibTrackX + 0.12), BOAT_DIMS.jibTrackY + 0.08, 2.35];
      emit('gsSheet', true, [...gsFree, gsMidBlock, gsWinch, gsWinch]);
    } else {
      emit('gsSheet', false, []);
    }

    const gsHalPts = sampleBentMastTrack(0.015, phys.staysail.stayMastT, 12, 0.09, -0.09);
    const gsShackle: [number, number, number] = [liveGsHead[0], liveGsHead[1], liveGsHead[2] - 0.09];
    gsHalPts.push(gsShackle, [gsShackle[0], gsShackle[1] - 0.10, gsShackle[2] - 0.04]);
    emit('gsHalyard', gsOn, gsHalPts);

    emit('gsLead', gsOn, [
      [gsSide * (BOAT_DIMS.jibTrackX + 0.24), BOAT_DIMS.jibTrackY + 0.06, 0.80],
      phys.staysail.leadPointLocal,
      [gsSide * (BOAT_DIMS.jibTrackX + 0.24), BOAT_DIMS.jibTrackY + 0.06, 2.30],
    ]);

    // --- UPDATE HIGH-VISIBILITY HIGHLIGHT FX (Halo + Tracing Arrows + Beacons + Floating Label) ---
    const hlVisual = hl ? lines.get(hl) : undefined;
    const hlCoords = hlVisual && hlVisual.mesh.visible ? hlVisual.pts : null;
    const hlId = hlCoords && hl ? hl : null;
    if (hlCoords && hlId) {
      fxGroup.visible = true;
      const meta = CONTROL_METADATA[hlId];
      const accentColor = new THREE.Color(meta.color);

      // Build clean arc-length table skipping zero-length segments
      const cleanPts: THREE.Vector3[] = [hlCoords[0].clone()];
      for (let i = 1; i < hlCoords.length; i++) {
        if (hlCoords[i].distanceToSquared(cleanPts[cleanPts.length - 1]) > 1e-4) {
          cleanPts.push(hlCoords[i].clone());
        }
      }

      if (cleanPts.length >= 2) {
        const cumLen: number[] = [0];
        let totalLen = 0;
        for (let i = 1; i < cleanPts.length; i++) {
          totalLen += cleanPts[i].distanceTo(cleanPts[i - 1]);
          cumLen.push(totalLen);
        }

        const samplePolyline = (u: number): { pos: THREE.Vector3; dir: THREE.Vector3 } => {
          const target = Math.max(0, Math.min(1, u)) * totalLen;
          let seg = 0;
          while (seg < cumLen.length - 2 && cumLen[seg + 1] < target) seg++;
          const segStart = cumLen[seg];
          const segLen = Math.max(1e-5, cumLen[seg + 1] - segStart);
          const localT = Math.max(0, Math.min(1, (target - segStart) / segLen));
          const pos = new THREE.Vector3().lerpVectors(cleanPts[seg], cleanPts[seg + 1], localT);
          const dir = new THREE.Vector3().subVectors(cleanPts[seg + 1], cleanPts[seg]).normalize();
          return { pos, dir };
        };

        // 1. Pulsing outer halo tube (visible even through sails!)
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * 7.5);
        for (let i = 0; i < HALO_SAMPLES; i++) {
          haloPts[i].copy(samplePolyline(i / (HALO_SAMPLES - 1)).pos);
        }
        const haloRadius = 0.068 + pulse * 0.024;
        updateTubeGeometry(haloMesh.geometry as THREE.BufferGeometry, haloPts, haloRadius, haloRadius, 8);
        haloMat.color.copy(accentColor);
        haloMat.opacity = 0.28 + pulse * 0.22;

        // 2. Floating 3D Arrows continuously tracing along the line's path
        arrowAccentMat.color.copy(accentColor);
        const upAxis = new THREE.Vector3(0, 1, 0);
        // Constant-ish visual travel speed scaled nicely to short vs long lines
        const cyclesPerSec = Math.max(0.28, Math.min(0.85, 3.2 / Math.max(1.2, totalLen)));
        const activeArrowCount = totalLen < 2.2 ? 2 : totalLen < 5.0 ? 3 : ARROW_COUNT;

        for (let i = 0; i < ARROW_COUNT; i++) {
          const arrow = arrows[i];
          if (i >= activeArrowCount) {
            arrow.visible = false;
            continue;
          }
          arrow.visible = true;
          const u = (i / activeArrowCount + timeSec * cyclesPerSec) % 1;
          const { pos, dir } = samplePolyline(u);
          arrow.position.copy(pos);
          arrow.quaternion.setFromUnitVectors(upAxis, dir);
          // Smooth pop-in / pop-out scale near start & end of path
          const edgeScale = Math.min(1, Math.min(u, 1 - u) * 7.0);
          const s = (0.88 + 0.16 * pulse) * edgeScale;
          arrow.scale.setScalar(s);
        }

        // 3. Pulsing Endpoint / Car Beacons
        beaconMat.color.copy(accentColor);
        beaconMat.opacity = 0.5 + pulse * 0.35;
        const isCarLine =
          hlId === 'traveler' ||
          hlId === 'jibCar' ||
          hlId === 'poleCar';
        if (isCarLine && hlCoords.length >= 2) {
          // Place beacon prominently on the movable car itself!
          beaconStart.position.copy(hlCoords[1]);
          beaconEnd.visible = false;
        } else {
          beaconStart.position.copy(cleanPts[0]);
          beaconEnd.position.copy(cleanPts[cleanPts.length - 1]);
          beaconEnd.visible = true;
        }
        const bScale = 0.9 + pulse * 0.45;
        beaconStart.scale.setScalar(bScale);
        beaconEnd.scale.setScalar(bScale);

        // 4. Floating 3D Pill Label right above the path midpoint
        if (activeLabelId !== hlId) {
          activeLabelId = hlId;
          let tex = labelTextures.get(hlId);
          if (!tex) {
            tex = createLineLabelTexture(meta.label, meta.color);
            labelTextures.set(hlId, tex);
          }
          labelSpriteMat.map = tex;
          labelSpriteMat.needsUpdate = true;
        }
        const midSample = samplePolyline(0.5);
        labelSprite.position.set(
          midSample.pos.x,
          midSample.pos.y + 0.62 + Math.sin(timeSec * 4) * 0.06,
          midSample.pos.z
        );
        labelSprite.scale.set(2.8, 0.7, 1);
      } else {
        fxGroup.visible = false;
      }
    } else {
      fxGroup.visible = false;
    }
  };

  const getVisibleLinePoints = (): Map<ControlLineId, THREE.Vector3[]> => {
    const out = new Map<ControlLineId, THREE.Vector3[]>();
    for (const [id, lv] of lines.entries()) {
      if (lv.mesh.visible) {
        out.set(id, lv.pts.map((p) => p.clone()));
      }
    }
    return out;
  };

  return { group, update, getVisibleLinePoints };
}

function createLineLabelTexture(text: string, accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  const padX = 24;
  const padY = 18;
  const w = canvas.width - padX * 2;
  const h = canvas.height - padY * 2;
  const r = h / 2;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Dark frosted pill background
  ctx.beginPath();
  ctx.roundRect(padX, padY, w, h, r);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.fill();

  // Bright accent border
  ctx.lineWidth = 6;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Glowing dot on left
  ctx.beginPath();
  ctx.arc(padX + 42, canvas.height / 2, 13, 0, Math.PI * 2);
  ctx.fillStyle = accentHex;
  ctx.fill();

  // Crisp label text
  ctx.font = '700 36px Inter, -apple-system, sans-serif';
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2 + 14, canvas.height / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
