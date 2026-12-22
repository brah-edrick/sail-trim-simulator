import * as THREE from 'three';
import { AppState, PhysicsOutput } from '../types';
import { LiveSailTelemetry } from '../engine/sailEngine';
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

  // 4. Optional 3D Airflow Streamlines around sails (animated dashed/moving light streaks)
  const streamlineCount = 15;
  const streamPtsPerLine = 28;
  const streamlines: { line: THREE.Line; heightY: number; lateralOff: number; phase: number }[] = [];
  const streamMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.62,
  });

  for (let i = 0; i < streamlineCount; i++) {
    const layer = Math.floor(i / 5); // 3 heights
    const lane = (i % 5) - 2; // -2..+2 lateral offset
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(streamPtsPerLine * 3), 3));
    const line = new THREE.Line(geo, streamMat);
    flowGroup.add(line);
    streamlines.push({
      line,
      heightY: 3.4 + layer * 3.4,
      lateralOff: lane * 1.45,
      phase: i * 1.17,
    });
  }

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

    // --- Update Mainsail Telltales (driven by REAL simulated triangle flow!) ---
    for (let i = 0; i < mainHeights.length; i++) {
      const r = mainLeechRibbons[i];
      r.mesh.visible = phys.main.active && state.toggles.telltales;
      if (!r.mesh.visible) continue;
      const sample = sails.sampleMain(1.0, mainHeights[i]);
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

    // --- Update 3D Airflow Streamlines ---
    if (flowGroup.visible) {
      const awaRad = (phys.signedAwaDeg * Math.PI) / 180;
      // Apparent wind blows TOWARD (-sin(awa), 0, +cos(awa))
      const flowX = -Math.sin(awaRad);
      const flowZ = Math.cos(awaRad);
      const perpX = flowZ;
      const perpZ = -flowX;

      for (const s of streamlines) {
        const pos = s.line.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = pos.array as Float32Array;
        const speedOffset = ((timeSec * Math.max(3, phys.awsKnots * 0.45) + s.phase * 2.2) % 6.0) - 3.0;

        for (let k = 0; k < streamPtsPerLine; k++) {
          const t = (k / (streamPtsPerLine - 1)) * 15 - 7.5 + speedOffset * 0.3;
          // Deflect airflow smoothly around the sails (slot acceleration & leeward wash!)
          const proximity = Math.exp(-Math.pow(t * 0.25, 2)) * Math.exp(-Math.pow(s.lateralOff * 0.35, 2));
          const bend = lee * 1.15 * proximity;
          const wave = Math.sin(t * 0.9 - timeSec * 5 + s.phase) * 0.08 * (1 + phys.main.stallAmount * 2.2);

          arr[k * 3] = flowX * t + perpX * s.lateralOff + bend + perpX * wave;
          arr[k * 3 + 1] = s.heightY + Math.sin(t * 0.4 + s.phase) * 0.12;
          arr[k * 3 + 2] = flowZ * t + perpZ * s.lateralOff + perpZ * wave;
        }
        pos.needsUpdate = true;
      }
    }
  };

  return { group, update };
}
