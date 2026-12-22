import * as THREE from 'three';
import { AppState, PhysicsOutput } from '../types';
import { LiveSailTelemetry } from '../engine/sailEngine';
import {
  KNOTS_TO_MS,
  MS_TO_KNOTS,
  computeWaterBoundaryParams,
  evaluateVerticalWindShear,
} from '../engine/windModel';
import { SailsSceneHandle } from './sails';

export interface TelltalesHandle {
  group: THREE.Group;
  update: (
    state: AppState,
    phys: PhysicsOutput,
    live: LiveSailTelemetry,
    sails: SailsSceneHandle,
    timeSec: number
  ) => void;
}

interface RibbonItem {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  segments: number;
  length: number;
}

function createRibbon(colorHex: number, length: number, width = 0.045, segments = 6): RibbonItem {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segments + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 3;
    const d = a + 2;
    indices.push(a, b, d);
    indices.push(b, c, d);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);

  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData = { width };
  return { mesh, geo, segments, length };
}

/**
 * Updates a ribbon telltale starting at `anchor`, pointing along `flowDir`,
 * reacting smoothly to `flowState`:
 *  +1   = smooth laminar streaming aft
 *   0   = stalled (droops/swirls/wraps behind sail!)
 *  -1   = luffing (lifts upward & flutters wildly!)
 */
function updateRibbon(
  item: RibbonItem,
  anchor: THREE.Vector3,
  flowDir: THREE.Vector3,
  normalOut: THREE.Vector3,
  flowState: number,
  timeSec: number,
  phaseSeed: number
) {
  const pos = item.geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = pos.array as Float32Array;
  const width = (item.mesh.userData.width as number) || 0.045;
  const segs = item.segments;

  const dir = flowDir.clone().normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const widthVec = new THREE.Vector3().crossVectors(dir, normalOut);
  if (widthVec.lengthSq() < 0.01) widthVec.copy(up);
  else widthVec.normalize();

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const dist = t * item.length;
    const pt = anchor.clone();

    if (flowState > 0.5) {
      // Smoothly streaming aft with gentle flutter
      pt.addScaledVector(dir, dist);
      const ripple = Math.sin(timeSec * 14 - t * 5 + phaseSeed) * 0.025 * t;
      pt.addScaledVector(normalOut, ripple);
    } else if (flowState < -0.25) {
      // Luffing / pinching: lifts sharply UPWARD & flutters frantically!
      const liftDir = dir.clone().multiplyScalar(0.32).addScaledVector(up, 0.92).normalize();
      pt.addScaledVector(liftDir, dist);
      const wild = Math.sin(timeSec * 24 - t * 7 + phaseSeed) * 0.14 * t;
      const wildY = Math.cos(timeSec * 19 + t * 5 + phaseSeed) * 0.08 * t;
      pt.addScaledVector(normalOut, wild);
      pt.y += wildY;
    } else {
      // Stalled: droops downward & swirls/curls back toward leeward wake!
      const stallDir = dir.clone().multiplyScalar(0.18).addScaledVector(up, -0.82).normalize();
      pt.addScaledVector(stallDir, dist);
      const swirl = Math.sin(timeSec * 9 + t * 6 + phaseSeed) * 0.11 * t;
      pt.addScaledVector(normalOut, 0.08 * t + swirl);
    }

    const halfW = width * 0.5 * (1 - t * 0.35);
    const idx0 = i * 2 * 3;
    const idx1 = (i * 2 + 1) * 3;
    arr[idx0] = pt.x - widthVec.x * halfW;
    arr[idx0 + 1] = pt.y - widthVec.y * halfW;
    arr[idx0 + 2] = pt.z - widthVec.z * halfW;
    arr[idx1] = pt.x + widthVec.x * halfW;
    arr[idx1 + 1] = pt.y + widthVec.y * halfW;
    arr[idx1 + 2] = pt.z + widthVec.z * halfW;
  }

  pos.needsUpdate = true;
}

export function createTelltalesAndFlow(): TelltalesHandle {
  const group = new THREE.Group();
  const telltaleGroup = new THREE.Group();
  const flowGroup = new THREE.Group();
  group.add(telltaleGroup, flowGroup);

  // 1. Mainsail Leech Telltales (4 heights, vivid crimson-magenta)
  const mainHeights = [0.25, 0.48, 0.70, 0.88];
  const mainLeechRibbons = mainHeights.map(() => {
    const r = createRibbon(0xe11d48, 0.68, 0.055, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });

  // 2. Genoa Paired Luff Telltales (Windward = Red, Leeward = Emerald Green) + Leech Telltales
  const genoaHeights = [0.24, 0.50, 0.76];
  const genoaWindRibbons = genoaHeights.map(() => {
    const r = createRibbon(0xef4444, 0.52, 0.048, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });
  const genoaLeeRibbons = genoaHeights.map(() => {
    const r = createRibbon(0x10b981, 0.52, 0.048, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });
  const genoaLeechRibbons = genoaHeights.map(() => {
    const r = createRibbon(0xf59e0b, 0.55, 0.048, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });

  // 3. Spinnaker Luff & Leech Telltales (High-contrast Cyan & Deep Navy/White)
  const spinHeights = [0.28, 0.55, 0.80];
  const spinLuffRibbons = spinHeights.map(() => {
    const r = createRibbon(0x06b6d4, 0.65, 0.058, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });
  const spinLeechRibbons = spinHeights.map(() => {
    const r = createRibbon(0xfef08a, 0.65, 0.058, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });

  // 3b. Genoa Staysail (GS) Luff & Leech Telltales
  const gsHeights = [0.24, 0.50, 0.76];
  const gsWindRibbons = gsHeights.map(() => {
    const r = createRibbon(0xf97316, 0.44, 0.042, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });
  const gsLeeRibbons = gsHeights.map(() => {
    const r = createRibbon(0x22c55e, 0.44, 0.042, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });
  const gsLeechRibbons = gsHeights.map(() => {
    const r = createRibbon(0xfbbf24, 0.46, 0.042, 6);
    telltaleGroup.add(r.mesh);
    return r;
  });

  // 4. Optional 3D Airflow Streamlines around sails (animated dashed/moving light streaks)
  const streamlineCount = 15;
  const streamPtsPerLine = 28;
  const streamlines: { line: THREE.Line; heightY: number; lateralOff: number; phase: number }[] = [];
  const streamMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.62,
  });

  const streamLayerHeights = [2.2, 6.8, 12.6]; // Near-water deck, mid-sail, and upper masthead (shows vertical shear!)
  for (let i = 0; i < streamlineCount; i++) {
    const layer = Math.floor(i / 5); // 3 heights
    const lane = (i % 5) - 2; // -2..+2 lateral offset
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(streamPtsPerLine * 3), 3));
    const line = new THREE.Line(geo, streamMat);
    flowGroup.add(line);
    streamlines.push({
      line,
      heightY: streamLayerHeights[layer] ?? 3.4 + layer * 3.4,
      lateralOff: lane * 1.45,
      phase: i * 1.17,
    });
  }

  // 4b. Dedicated 3D Internal Spinnaker Cavity Flow Streamlines!
  // Shows caught air entering the concave spinnaker bowl, decelerating in the pressurized stagnation
  // dome, and exhausting out the leech (reaching), radially out all 4 edges (deep running),
  // or swirling downward in an amber recirculation pocket if the leech exit is over-sheeted/choked!
  interface SpinFlowPath {
    line: THREE.Line;
    exitEdge: 'leech' | 'luff' | 'foot' | 'head';
    slot: number; // -1..+1 spread along that exit edge
    phase: number;
  }
  const spinFlowPts = 28;
  const spinFlowMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.90,
  });
  const spinFlowDefs: { exitEdge: SpinFlowPath['exitEdge']; slot: number }[] = [
    { exitEdge: 'leech', slot: -0.78 },
    { exitEdge: 'leech', slot: -0.38 },
    { exitEdge: 'leech', slot: 0.0 },
    { exitEdge: 'leech', slot: 0.40 },
    { exitEdge: 'leech', slot: 0.78 },
    { exitEdge: 'luff', slot: -0.68 },
    { exitEdge: 'luff', slot: -0.22 },
    { exitEdge: 'luff', slot: 0.25 },
    { exitEdge: 'luff', slot: 0.70 },
    { exitEdge: 'foot', slot: -0.55 },
    { exitEdge: 'foot', slot: 0.0 },
    { exitEdge: 'foot', slot: 0.55 },
    { exitEdge: 'head', slot: -0.45 },
    { exitEdge: 'head', slot: 0.45 },
  ];
  const spinFlowPaths: SpinFlowPath[] = spinFlowDefs.map((def, idx) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(spinFlowPts * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(spinFlowPts * 3), 3));
    const line = new THREE.Line(geo, spinFlowMat);
    flowGroup.add(line);
    return { line, exitEdge: def.exitEdge, slot: def.slot, phase: idx * 0.43 };
  });

  const update = (
    state: AppState,
    phys: PhysicsOutput,
    live: LiveSailTelemetry,
    sails: SailsSceneHandle,
    timeSec: number
  ) => {
    telltaleGroup.visible = state.toggles.telltales;
    flowGroup.visible = state.toggles.flow;

    const lee = phys.leewardSign;

    // --- Update Mainsail Telltales (mapped from full-sail batten heights; lower ribbons hide when reefed!) ---
    const mainCutV = phys.main.reefCutV;
    for (let i = 0; i < mainHeights.length; i++) {
      const r = mainLeechRibbons[i];
      const vFull = mainHeights[i];
      const aboveReef = vFull > mainCutV + 0.03;
      r.mesh.visible = phys.main.active && state.toggles.telltales && aboveReef;
      if (!r.mesh.visible) continue;
      const vAct = (vFull - mainCutV) / Math.max(0.1, 1 - mainCutV);
      const sample = sails.sampleMain(1.0, vAct);
      const normalOut = sample.normalLeeward.clone();
      if (normalOut.x * lee < 0) normalOut.negate();
      updateRibbon(
        r,
        sample.position,
        sample.tangentChord,
        normalOut,
        live.mainLeechTelltales[i] ?? 1,
        timeSec,
        i * 2.1
      );
    }

    // --- Update Genoa Telltales (driven by REAL simulated triangle flow!) ---
    for (let i = 0; i < genoaHeights.length; i++) {
      const rw = genoaWindRibbons[i];
      const rl = genoaLeeRibbons[i];
      const rLeech = genoaLeechRibbons[i];
      const vis = phys.genoa.active && phys.genoa.furlAmount < 0.92 && state.toggles.telltales;
      rw.mesh.visible = vis;
      rl.mesh.visible = vis;
      rLeech.mesh.visible = vis;
      if (!vis) continue;

      const gSide = phys.genoa.sideSign;
      const luffSample = sails.sampleGenoa(0.18, genoaHeights[i]);
      const normalLee = luffSample.normalLeeward.clone();
      if (normalLee.x * gSide < 0) normalLee.negate();
      const normalWind = normalLee.clone().negate();

      const anchorWind = luffSample.position.clone().addScaledVector(normalWind, 0.045);
      const anchorLee = luffSample.position.clone().addScaledVector(normalLee, 0.045);

      updateRibbon(rw, anchorWind, luffSample.tangentChord, normalWind, live.genoaWindTelltales[i] ?? 1, timeSec, i * 1.7);
      updateRibbon(rl, anchorLee, luffSample.tangentChord, normalLee, live.genoaLeeTelltales[i] ?? 1, timeSec, i * 1.7 + 0.9);

      const leechSample = sails.sampleGenoa(1.0, genoaHeights[i]);
      const leechNorm = leechSample.normalLeeward.clone();
      if (leechNorm.x * gSide < 0) leechNorm.negate();
      updateRibbon(rLeech, leechSample.position, leechSample.tangentChord, leechNorm, live.genoaLeechTelltales[i] ?? 1, timeSec, i * 3.1);
    }

    // --- Update Spinnaker Telltales (driven by REAL simulated triangle flow!) ---
    for (let i = 0; i < spinHeights.length; i++) {
      const rLuff = spinLuffRibbons[i];
      const rLeech = spinLeechRibbons[i];
      const vis =
        phys.spinnaker.active &&
        spinHeights[i] < phys.spinnaker.sockBottomV - 0.04 &&
        state.toggles.telltales;
      rLuff.mesh.visible = vis;
      rLeech.mesh.visible = vis;
      if (!vis) continue;

      const sLuff = sails.sampleSpin(0.06, spinHeights[i]);
      const nLuff = sLuff.normalLeeward.clone();
      if (nLuff.z > 0) nLuff.negate();
      const aLuff = sLuff.position.clone().addScaledVector(nLuff, 0.05);
      updateRibbon(rLuff, aLuff, sLuff.tangentChord, nLuff, live.spinLuffTelltales[i] ?? 1, timeSec, i * 2.5);

      const sLeech = sails.sampleSpin(1.0, spinHeights[i]);
      const nLeech = sLeech.normalLeeward.clone();
      if (nLeech.z > 0) nLeech.negate();
      updateRibbon(rLeech, sLeech.position, sLeech.tangentChord, nLeech, live.spinLeechTelltales[i] ?? 1, timeSec, i * 2.5 + 1.3);
    }

    // --- Update Genoa Staysail (GS) Telltales ---
    for (let i = 0; i < gsHeights.length; i++) {
      const rw = gsWindRibbons[i];
      const rl = gsLeeRibbons[i];
      const rLeech = gsLeechRibbons[i];
      const vis = phys.staysail.active && state.toggles.telltales;
      rw.mesh.visible = vis;
      rl.mesh.visible = vis;
      rLeech.mesh.visible = vis;
      if (!vis) continue;

      const gsSide = phys.staysail.sideSign;
      const luffSample = sails.sampleStaysail(0.18, gsHeights[i]);
      const normalLee = luffSample.normalLeeward.clone();
      if (normalLee.x * gsSide < 0) normalLee.negate();
      const normalWind = normalLee.clone().negate();

      const anchorWind = luffSample.position.clone().addScaledVector(normalWind, 0.04);
      const anchorLee = luffSample.position.clone().addScaledVector(normalLee, 0.04);
      updateRibbon(rw, anchorWind, luffSample.tangentChord, normalWind, live.gsWindTelltales[i] ?? 1, timeSec, i * 1.9);
      updateRibbon(rl, anchorLee, luffSample.tangentChord, normalLee, live.gsLeeTelltales[i] ?? 1, timeSec, i * 1.9 + 0.8);

      const leechSample = sails.sampleStaysail(1.0, gsHeights[i]);
      const leechNorm = leechSample.normalLeeward.clone();
      if (leechNorm.x * gsSide < 0) leechNorm.negate();
      updateRibbon(rLeech, leechSample.position, leechSample.tangentChord, leechNorm, live.gsLeechTelltales[i] ?? 1, timeSec, i * 2.7);
    }

    // --- Update 3D Airflow Streamlines (height-dependent MABL wind shear + apparent wind twist!) ---
    if (flowGroup.visible) {
      const awaRad = (phys.signedAwaDeg * Math.PI) / 180;
      const flowX = -Math.sin(awaRad);
      const flowZ = Math.cos(awaRad);

      const twsMs10 = phys.effectiveTwsKnots * KNOTS_TO_MS;
      const signedTwaRad = (phys.effectiveSignedTwaDeg * Math.PI) / 180;
      const boatSpdMs = phys.boatSpeedKnots * KNOTS_TO_MS;
      const waterParams = computeWaterBoundaryParams(twsMs10);

      for (const s of streamlines) {
        const pos = s.line.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = pos.array as Float32Array;
        // Sample exact vertical wind shear at this streamline's height above water!
        // Lower near-water streamlines move slower & point tighter forward; upper masthead streamlines move faster & twist aft!
        const sh = evaluateVerticalWindShear(
          s.heightY,
          twsMs10,
          signedTwaRad,
          boatSpdMs,
          waterParams,
          timeSec,
          0,
          0
        );
        const layerFlowX = -Math.sin(sh.signedAwaRad);
        const layerFlowZ = Math.cos(sh.signedAwaRad);
        const layerPerpX = layerFlowZ;
        const layerPerpZ = -layerFlowX;
        const layerAwsKt = sh.awsMs * MS_TO_KNOTS;
        const speedOffset = ((timeSec * Math.max(2.4, layerAwsKt * 0.45) + s.phase * 2.2) % 6.0) - 3.0;

        for (let k = 0; k < streamPtsPerLine; k++) {
          const t = (k / (streamPtsPerLine - 1)) * 15 - 7.5 + speedOffset * 0.3;
          // Deflect airflow smoothly around the sails (slot acceleration & leeward wash!)
          const proximity = Math.exp(-Math.pow(t * 0.25, 2)) * Math.exp(-Math.pow(s.lateralOff * 0.35, 2));
          const bend = lee * 1.15 * proximity;
          const wave = Math.sin(t * 0.9 - timeSec * 5 + s.phase) * 0.08 * (1 + phys.main.stallAmount * 2.2);

          arr[k * 3] = layerFlowX * t + layerPerpX * s.lateralOff + bend + layerPerpX * wave;
          arr[k * 3 + 1] = s.heightY + Math.sin(t * 0.4 + s.phase) * 0.12;
          arr[k * 3 + 2] = layerFlowZ * t + layerPerpZ * s.lateralOff + layerPerpZ * wave;
        }
        pos.needsUpdate = true;
      }
      // --- Update 3D Internal Spinnaker Cavity Flow Streamlines ---
      const showSpinFlow = phys.spinnaker.active && phys.spinnaker.snufferSock < 0.85;
      const runBlend = Math.max(0, Math.min(1, (phys.absTwaDeg - 102) / 56));
      const stagU = live.spinTotals.cavityStagU;
      const stagV = live.spinTotals.cavityStagV;
      const cavityP = live.spinTotals.cavityPressure;
      const choke = live.spinTotals.cavityChoke;
      const shadow = live.spinTotals.shadowFrac;
      const maxOpenV = Math.min(0.94, phys.spinnaker.sockBottomV - 0.04);

      const flowSpeed = Math.max(0.45, phys.awsKnots * 0.085) * (1 - shadow * 0.55);

      for (const path of spinFlowPaths) {
        path.line.visible = showSpinFlow;
        if (!showSpinFlow) continue;

        const pos = path.line.geometry.getAttribute('position') as THREE.BufferAttribute;
        const col = path.line.geometry.getAttribute('color') as THREE.BufferAttribute;
        const pArr = pos.array as Float32Array;
        const cArr = col.array as Float32Array;

        // Determine start (entry inside bowl) and end (escaping edge) in sail (u, v) space!
        let uStart = stagU;
        let vStart = Math.min(maxOpenV * 0.85, stagV);
        let uEnd = 1.0;
        let vEnd = 0.5;

        if (path.exitEdge === 'leech') {
          // Reaching: enters near luff and sweeps cleanly across the concave belly to the leech!
          // Running: starts near central stagnation dome and fans out to the leech!
          const vBand = Math.max(0.14, Math.min(maxOpenV - 0.06, 0.50 + path.slot * 0.34));
          uStart = runBlend * stagU + (1 - runBlend) * 0.08;
          vStart = runBlend * stagV + (1 - runBlend) * vBand;
          uEnd = 0.99;
          vEnd = vBand;
        } else if (path.exitEdge === 'luff') {
          const vBand = Math.max(0.14, Math.min(maxOpenV - 0.06, 0.50 + path.slot * 0.32));
          if (runBlend > 0.38) {
            // Running: air caught in central dome fans OUTWARD around the luff!
            uStart = stagU;
            vStart = stagV;
            uEnd = 0.02;
            vEnd = vBand;
          } else {
            // Reaching: secondary stream sweeping mid-luff -> lower/upper leech exit!
            uStart = 0.14;
            vStart = vBand;
            uEnd = 0.99;
            vEnd = Math.max(0.10, Math.min(maxOpenV - 0.06, vBand - choke * 0.16));
          }
        } else if (path.exitEdge === 'foot') {
          // Air caught inside cavity spills downward and out under the arched foot!
          uStart = stagU + path.slot * 0.12;
          vStart = Math.min(maxOpenV * 0.85, stagV);
          uEnd = Math.max(0.14, Math.min(0.86, 0.50 + path.slot * 0.32));
          vEnd = 0.02;
        } else {
          // Upper dome exhaust: air rises out over the pressurized upper shoulders / head!
          uStart = stagU + path.slot * 0.10;
          vStart = Math.min(maxOpenV * 0.82, stagV + 0.04);
          uEnd = Math.max(0.22, Math.min(0.78, 0.50 + path.slot * 0.24));
          vEnd = Math.max(0.25, maxOpenV);
        }

        // Sample start & exit anchors on the live 3D spinnaker cloth
        const sEntry = sails.sampleSpin(uStart, vStart);
        const sExit = sails.sampleSpin(uEnd, vEnd);

        // Compute inward (concave windward side) normal pointing TOWARD the interior cavity!
        const getInwardNormal = (sample: ReturnType<typeof sails.sampleSpin>): THREE.Vector3 => {
          const n = sample.normalLeeward.clone();
          // Outward spinnaker normal points forward/outward (-Z / leeward); inward cavity normal points back toward boat (+Z)!
          if (n.z < 0) n.negate();
          return n.normalize();
        };

        const nEntry = getInwardNormal(sEntry);
        const nExit = getInwardNormal(sExit);

        // Compute tangent direction leaving the exit edge cleanly into the ambient airflow
        const exitPoint = sExit.position.clone().addScaledVector(nExit, 0.14);
        const entryPoint = sEntry.position.clone().addScaledVector(nEntry, 0.28);
        const exhaustDir = new THREE.Vector3(flowX, 0, flowZ)
          .multiplyScalar(0.65)
          .addScaledVector(exitPoint.clone().sub(entryPoint).normalize(), 0.55)
          .normalize();

        // Traveling bright pulse position along [0..1]
        const pulse = (timeSec * flowSpeed + path.phase) % 1.0;

        for (let k = 0; k < spinFlowPts; k++) {
          const t = k / (spinFlowPts - 1);
          const pt = new THREE.Vector3();

          if (t < 0.26) {
            // Segment 1: Incoming apparent wind approaching the concave bowl from upwind
            const a = 1 - t / 0.26; // 1 upwind -> 0 at entry
            pt.copy(entryPoint)
              .addScaledVector(new THREE.Vector3(flowX, 0, flowZ), -a * 2.6)
              .addScaledVector(nEntry, a * 0.55);
          } else if (t < 0.78) {
            // Segment 2: Caught INSIDE the spinnaker canopy! Hugs the concave inner nylon & curves outward!
            const uT = (t - 0.26) / 0.52;
            // Smooth acceleration out of stagnation core (slow near stag, fast approaching exit edge!)
            const eased = uT * uT * (3 - 2 * uT);
            const curU = Math.max(0.01, Math.min(0.99, uStart + (uEnd - uStart) * eased));
            const curV = Math.max(0.01, Math.min(maxOpenV, vStart + (vEnd - vStart) * eased));
            const samp = sails.sampleSpin(curU, curV);
            const nIn = getInwardNormal(samp);
            // Sit slightly inside the concave bowl (0.28m at stagnation -> 0.14m hugging the exit edge)
            const inset = 0.30 * (1 - eased * 0.52);
            pt.copy(samp.position).addScaledVector(nIn, inset);

            // Choked aft pocket swirl (when over-sheeted on a reach) or wake shadow turbulence!
            if (choke > 0.25 && path.exitEdge === 'leech' && uT > 0.45) {
              const sw = (uT - 0.45) * choke;
              pt.y -= sw * 0.55;
              pt.addScaledVector(nIn, Math.sin(timeSec * 8 + uT * 9 + path.phase) * 0.28 * sw);
            }
            if (shadow > 0.35) {
              pt.x += Math.sin(timeSec * 6.5 + k * 0.6 + path.phase) * 0.22 * shadow;
              pt.y += Math.cos(timeSec * 5.2 + k * 0.5 + path.phase) * 0.18 * shadow;
            }
          } else {
            // Segment 3: Escaping out around the edge and merging downstream!
            const e = (t - 0.78) / 0.22;
            pt.copy(exitPoint).addScaledVector(exhaustDir, e * 2.4);
            if (path.exitEdge === 'foot') pt.y -= e * 0.35;
            if (path.exitEdge === 'head') pt.y += e * 0.35;
          }

          pArr[k * 3] = pt.x;
          pArr[k * 3 + 1] = pt.y;
          pArr[k * 3 + 2] = pt.z;

          // Color encodes internal physics + traveling air pulse!
          // Cyan-white = clean pressurized cavity flow; warm amber = choked/recirculating; slate = wake shadow!
          let distP = Math.abs(t - pulse);
          if (distP > 0.5) distP = 1 - distP;
          const glow = Math.exp(-Math.pow(distP / 0.11, 2));

          let r = 0.22 + glow * 0.75;
          let g = 0.76 + glow * 0.24;
          let b = 0.98;
          if (shadow > 0.42) {
            r = 0.42 + glow * 0.25;
            g = 0.52 + glow * 0.25;
            b = 0.68 + glow * 0.20;
          } else if (choke > 0.32 && path.exitEdge === 'leech' && t > 0.48) {
            r = 0.98;
            g = 0.62 + glow * 0.32;
            b = 0.18 + glow * 0.35;
          } else if (t > 0.26 && t < 0.52 && cavityP > 0.35) {
            // Subtle bright turquoise glow right inside the pressurized stagnation core!
            r = 0.35 + glow * 0.62;
            g = 0.94;
            b = 0.88 + glow * 0.12;
          }
          // Fade endpoints smoothly
          const endFade = Math.min(1, t / 0.12) * Math.min(1, (1 - t) / 0.14);
          cArr[k * 3] = r * endFade;
          cArr[k * 3 + 1] = g * endFade;
          cArr[k * 3 + 2] = b * endFade;
        }
        pos.needsUpdate = true;
        col.needsUpdate = true;
      }
    }
  };

  return { group, update };
}
