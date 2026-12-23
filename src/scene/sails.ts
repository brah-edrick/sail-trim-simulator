import * as THREE from 'three';
import {
  BOAT_DIMS,
  clamp,
  clampSpinVertexOutOfForetriangle,
  getForestayPoint,
  getMainClewT,
  lerp,
} from '../physics';
import { ASYM_CUTS, AppState, KiteCutSpec, PhysicsOutput, SYM_CUTS } from '../types';
import { BoatSceneHandle, createUniformTube, updateTubeGeometry } from './boat';
import { SailClothSim } from '../engine/clothSolver';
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

export interface SailSurfaceSample {
  position: THREE.Vector3;
  tangentChord: THREE.Vector3;
  normalLeeward: THREE.Vector3;
}

export interface SailsSceneHandle {
  group: THREE.Group;
  update: (
    state: AppState,
    phys: PhysicsOutput,
    engine: SailPhysicsEngine,
    boat: BoatSceneHandle
  ) => void;
  sampleMain: (u: number, v: number) => SailSurfaceSample;
  sampleGenoa: (u: number, v: number) => SailSurfaceSample;
  sampleSpin: (u: number, v: number) => SailSurfaceSample;
  sampleStaysail: (u: number, v: number) => SailSurfaceSample;
}

const FURL_SEGMENTS = 44;
const SOCK_SEGMENTS = 42;
// 2x2 Bicubic Catmull-Rom subdivision on every sail render mesh -> 4x polygons with silky C1 curvature
// while keeping the calibrated XPBD physics grid untouched and blazing fast!
const SAIL_RENDER_SUBDIV = 2;
const MAIN_REN_U = MAIN_SIM_U * SAIL_RENDER_SUBDIV;
const MAIN_REN_V = MAIN_SIM_V * SAIL_RENDER_SUBDIV;
const GENOA_REN_U = GENOA_SIM_U * SAIL_RENDER_SUBDIV;
const GENOA_REN_V = GENOA_SIM_V * SAIL_RENDER_SUBDIV;
const SPIN_REN_U = SPIN_SIM_U * SAIL_RENDER_SUBDIV;
const SPIN_REN_V = SPIN_SIM_V * SAIL_RENDER_SUBDIV;
const STAYSAIL_REN_U = STAYSAIL_SIM_U * SAIL_RENDER_SUBDIV;
const STAYSAIL_REN_V = STAYSAIL_SIM_V * SAIL_RENDER_SUBDIV;

export function createSailsScene(): SailsSceneHandle {
  const group = new THREE.Group();

  // --- Procedural High-Contrast Sail Textures (Daylight White & Dark Carbon 3Di!) ---
  const mainTexStripes = createSailTexture('main', true, false);
  const mainTexPlain = createSailTexture('main', false, false);
  const mainTexStripesDark = createSailTexture('main', true, true);
  const mainTexPlainDark = createSailTexture('main', false, true);
  const genoaTexStripes = createSailTexture('genoa', true, false);
  const genoaTexPlain = createSailTexture('genoa', false, false);
  const genoaTexStripesDark = createSailTexture('genoa', true, true);
  const genoaTexPlainDark = createSailTexture('genoa', false, true);
  const gsTexStripes = createSailTexture('staysail', true, false);
  const gsTexPlain = createSailTexture('staysail', false, false);
  const gsTexStripesDark = createSailTexture('staysail', true, true);
  const gsTexPlainDark = createSailTexture('staysail', false, true);

  const spinTexCache = new Map<string, THREE.CanvasTexture>();
  const getSpinTexture = (cut: KiteCutSpec, withStripes: boolean, darkMode: boolean): THREE.CanvasTexture => {
    const key = `${cut.id}_${withStripes ? 's' : 'p'}_${darkMode ? 'd' : 'l'}`;
    let tex = spinTexCache.get(key);
    if (!tex) {
      tex = createKiteTexture(cut, withStripes, darkMode);
      spinTexCache.set(key, tex);
    }
    return tex;
  };

  // Backlit translucent sailcloth materials (vertexColors toggled dynamically for Flow/Pressure Map!)
  const mainMat = new THREE.MeshStandardMaterial({
    map: mainTexStripes,
    roughness: 0.44,
    metalness: 0.03,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.94,
    vertexColors: false,
  });

  const genoaMat = new THREE.MeshStandardMaterial({
    map: genoaTexStripes,
    roughness: 0.40,
    metalness: 0.04,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.91,
    vertexColors: false,
  });

  const spinMat = new THREE.MeshStandardMaterial({
    map: getSpinTexture(ASYM_CUTS.A2, true, false),
    roughness: 0.36,
    metalness: 0.02,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.93,
    vertexColors: false,
  });

  const gsMat = new THREE.MeshStandardMaterial({
    map: gsTexStripes,
    roughness: 0.40,
    metalness: 0.04,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.91,
    vertexColors: false,
  });

  // --- High-Resolution 2x2 Catmull-Rom Subdivided Cloth BufferGeometries (4x polygons!) ---
  const mainGeo = createGridGeometry(MAIN_REN_U, MAIN_REN_V);
  const genoaGeo = createGridGeometry(GENOA_REN_U, GENOA_REN_V);
  const spinGeo = createGridGeometry(SPIN_REN_U, SPIN_REN_V);
  const gsGeo = createGridGeometry(STAYSAIL_REN_U, STAYSAIL_REN_V);

  const mainMesh = new THREE.Mesh(mainGeo, mainMat);
  mainMesh.castShadow = true;
  mainMesh.receiveShadow = true;
  group.add(mainMesh);

  const genoaMesh = new THREE.Mesh(genoaGeo, genoaMat);
  genoaMesh.castShadow = true;
  genoaMesh.receiveShadow = true;
  group.add(genoaMesh);

  const spinMesh = new THREE.Mesh(spinGeo, spinMat);
  spinMesh.castShadow = true;
  spinMesh.receiveShadow = true;
  group.add(spinMesh);

  const gsMesh = new THREE.Mesh(gsGeo, gsMat);
  gsMesh.castShadow = true;
  gsMesh.receiveShadow = true;
  gsMesh.visible = false;
  group.add(gsMesh);

  // --- OneSails / Sailpack-style CAD Structural Quad Wireframe Overlays ---
  // Clean warp/weft quad grid + crisp perimeter/draft contours (zero messy triangle diagonals!)
  // sharing live 4x-density cloth BufferAttributes directly for zero-copy 60fps deformation!
  const mainWire = createSailWireframeBundle(mainGeo, MAIN_REN_U, MAIN_REN_V, 'horizontal');
  const genoaWire = createSailWireframeBundle(genoaGeo, GENOA_REN_U, GENOA_REN_V, 'horizontal');
  const spinWire = createSailWireframeBundle(spinGeo, SPIN_REN_U, SPIN_REN_V, 'vertical');
  const gsWire = createSailWireframeBundle(gsGeo, STAYSAIL_REN_U, STAYSAIL_REN_V, 'horizontal');
  group.add(mainWire.group, genoaWire.group, spinWire.group, gsWire.group);

  // --- 1. Mainsail Reefed Slab Bundle along boom ---
  const reefPts = Array.from({ length: 28 }, () => new THREE.Vector3());
  const reefBundleMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.65,
    metalness: 0.04,
  });
  const reefBundleMesh = new THREE.Mesh(createUniformTube(reefPts, 0.11, 16), reefBundleMat);
  reefBundleMesh.visible = false;
  group.add(reefBundleMesh);

  const reefTieMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 });
  const reefTies: THREE.Mesh[] = Array.from({ length: 5 }, () => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.015, 12, 28), reefTieMat);
    m.visible = false;
    group.add(m);
    return m;
  });

  // --- 2. Genoa Roller-Furled Roll along Forestay ---
  const furlRollPts = Array.from({ length: FURL_SEGMENTS + 1 }, () => new THREE.Vector3());
  const furlRollMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.55,
    metalness: 0.05,
  });
  const furlRollMesh = new THREE.Mesh(createUniformTube(furlRollPts, 0.06, 20), furlRollMat);
  furlRollMesh.visible = false;
  group.add(furlRollMesh);

  // --- 3. Gennaker / Spinnaker Snuffer Sock Sleeve + Fiberglass Mouth Bell ---
  const sockPts = Array.from({ length: SOCK_SEGMENTS + 1 }, () => new THREE.Vector3());
  const sockMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.52,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const sockSleeveMesh = new THREE.Mesh(createUniformTube(sockPts, 0.22, 24), sockMat);
  sockSleeveMesh.castShadow = true;
  sockSleeveMesh.visible = false;
  group.add(sockSleeveMesh);

  const bellGroup = new THREE.Group();
  const bellMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.28,
    metalness: 0.22,
    side: THREE.DoubleSide,
  });
  const bellCone = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.44, 0.52, 48, 2, true), bellMat);
  bellGroup.add(bellCone);
  const bellRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.44, 0.032, 16, 48),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 })
  );
  bellRim.rotation.x = Math.PI / 2;
  bellRim.position.y = -0.26;
  bellGroup.add(bellRim);
  bellGroup.visible = false;
  group.add(bellGroup);

  let stripesEnabled = true;
  let pressureEnabled = false;
  let wireframeEnabled = false;
  let darkModeEnabled = false;
  let activeSpinTexKey = '';
  let activeSpinWireKey = '';
  let lastMainReefCutV = -1;

  // Reusable scratch buffers for zero-allocation 2x2 separable Catmull-Rom bicubic subdivision
  const maxRenCols = Math.max(MAIN_REN_U, GENOA_REN_U, SPIN_REN_U, STAYSAIL_REN_U) + 1;
  const maxSimRows = Math.max(MAIN_SIM_V, GENOA_SIM_V, SPIN_SIM_V, STAYSAIL_SIM_V) + 1;
  const rowSubScratch = new Float32Array(maxSimRows * maxRenCols * 3);

  const flowToColor = (flow: number, shadow: number, p: number): [number, number, number] => {
    if (shadow > 0.48) {
      return [0.38, 0.46, 0.58];
    } else if (flow < -0.25) {
      const t = clamp(-flow, 0, 1);
      return [lerp(0.55, 0.66, t), lerp(0.45, 0.24, t), lerp(0.95, 0.98, t)];
    } else if (flow < 0.45) {
      const t = clamp((0.45 - flow) / 0.45, 0, 1);
      return [0.96, lerp(0.76, 0.30, t), lerp(0.22, 0.32, t)];
    } else {
      const lift = clamp(p, 0.15, 1.0);
      return [lerp(0.56, 0.12, lift), lerp(0.88, 0.84, lift), lerp(0.96, 0.58, lift)];
    }
  };

  const syncClothToGeometry = (
    sim: SailClothSim,
    geo: THREE.BufferGeometry,
    writePressureColors: boolean
  ) => {
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const dst = posAttr.array as Float32Array;
    const src = sim.renderPos;
    const sCols = sim.cols;
    const sRows = sim.rows;
    const sSegU = sim.segU;
    const sSegV = sim.segV;
    const dCols = sSegU * 2 + 1;

    // Pass 1: 1D Catmull-Rom midpoint subdivision along each horizontal row u (exact at control nodes!)
    for (let iv = 0; iv < sRows; iv++) {
      const sRowOff = iv * sCols;
      const tRowOff = iv * dCols;
      for (let iu = 0; iu < sCols; iu++) {
        const s3 = (sRowOff + iu) * 3;
        const d3 = (tRowOff + iu * 2) * 3;
        rowSubScratch[d3] = src[s3];
        rowSubScratch[d3 + 1] = src[s3 + 1];
        rowSubScratch[d3 + 2] = src[s3 + 2];

        if (iu < sSegU) {
          const i0 = (sRowOff + Math.max(0, iu - 1)) * 3;
          const i1 = s3;
          const i2 = (sRowOff + iu + 1) * 3;
          const i3 = (sRowOff + Math.min(sSegU, iu + 2)) * 3;
          const m3 = d3 + 3;
          rowSubScratch[m3] = (-src[i0] + 9 * src[i1] + 9 * src[i2] - src[i3]) * 0.0625;
          rowSubScratch[m3 + 1] = (-src[i0 + 1] + 9 * src[i1 + 1] + 9 * src[i2 + 1] - src[i3 + 1]) * 0.0625;
          rowSubScratch[m3 + 2] = (-src[i0 + 2] + 9 * src[i1 + 2] + 9 * src[i2 + 2] - src[i3 + 2]) * 0.0625;
        }
      }
    }

    // Pass 2: 1D Catmull-Rom midpoint subdivision along each vertical column v -> silky C1 2x2 curved mesh!
    for (let iv = 0; iv < sRows; iv++) {
      const tRowOff = iv * dCols;
      const dRowOff = iv * 2 * dCols;
      for (let iu = 0; iu < dCols; iu++) {
        const t3 = (tRowOff + iu) * 3;
        const d3 = (dRowOff + iu) * 3;
        dst[d3] = rowSubScratch[t3];
        dst[d3 + 1] = rowSubScratch[t3 + 1];
        dst[d3 + 2] = rowSubScratch[t3 + 2];
      }
      if (iv < sSegV) {
        const r0 = Math.max(0, iv - 1) * dCols;
        const r1 = iv * dCols;
        const r2 = (iv + 1) * dCols;
        const r3 = Math.min(sSegV, iv + 2) * dCols;
        const dmRowOff = (iv * 2 + 1) * dCols;
        for (let iu = 0; iu < dCols; iu++) {
          const i0 = (r0 + iu) * 3;
          const i1 = (r1 + iu) * 3;
          const i2 = (r2 + iu) * 3;
          const i3 = (r3 + iu) * 3;
          const dm3 = (dmRowOff + iu) * 3;
          dst[dm3] = (-rowSubScratch[i0] + 9 * rowSubScratch[i1] + 9 * rowSubScratch[i2] - rowSubScratch[i3]) * 0.0625;
          dst[dm3 + 1] = (-rowSubScratch[i0 + 1] + 9 * rowSubScratch[i1 + 1] + 9 * rowSubScratch[i2 + 1] - rowSubScratch[i3 + 1]) * 0.0625;
          dst[dm3 + 2] = (-rowSubScratch[i0 + 2] + 9 * rowSubScratch[i1 + 2] + 9 * rowSubScratch[i2 + 2] - rowSubScratch[i3 + 2]) * 0.0625;
        }
      }
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();

    if (writePressureColors) {
      const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
      const cArr = colAttr.array as Float32Array;
      const dRows = sSegV * 2 + 1;
      for (let div = 0; div < dRows; div++) {
        const iv0 = div >> 1;
        const iv1 = Math.min(sSegV, (div + 1) >> 1);
        for (let diu = 0; diu < dCols; diu++) {
          const iu0 = diu >> 1;
          const iu1 = Math.min(sSegU, (diu + 1) >> 1);
          const idx00 = iv0 * sCols + iu0;
          const idx10 = iv0 * sCols + iu1;
          const idx01 = iv1 * sCols + iu0;
          const idx11 = iv1 * sCols + iu1;
          const flow = (sim.vertexFlowState[idx00] + sim.vertexFlowState[idx10] + sim.vertexFlowState[idx01] + sim.vertexFlowState[idx11]) * 0.25;
          const shadow = (sim.vertexShadow[idx00] + sim.vertexShadow[idx10] + sim.vertexShadow[idx01] + sim.vertexShadow[idx11]) * 0.25;
          const p = (sim.vertexPressure[idx00] + sim.vertexPressure[idx10] + sim.vertexPressure[idx01] + sim.vertexPressure[idx11]) * 0.25;
          const [r, g, b] = flowToColor(flow, shadow, p);
          const out3 = (div * dCols + diu) * 3;
          cArr[out3] = r;
          cArr[out3 + 1] = g;
          cArr[out3 + 2] = b;
        }
      }
      colAttr.needsUpdate = true;
    }
  };

  const update = (
    state: AppState,
    phys: PhysicsOutput,
    engine: SailPhysicsEngine,
    boat: BoatSceneHandle
  ) => {
    const showPressure = state.toggles.pressure;
    const showWireframe = state.toggles.wireframe;
    const isDark = state.toggles.darkMode;
    if (
      state.toggles.stripes !== stripesEnabled ||
      showPressure !== pressureEnabled ||
      showWireframe !== wireframeEnabled ||
      isDark !== darkModeEnabled
    ) {
      stripesEnabled = state.toggles.stripes;
      pressureEnabled = showPressure;
      wireframeEnabled = showWireframe;
      darkModeEnabled = isDark;

      mainMat.vertexColors = showPressure;
      genoaMat.vertexColors = showPressure;
      spinMat.vertexColors = showPressure;
      gsMat.vertexColors = showPressure;

      // In Flow Map mode always use light neutral cloth so heatmap colors stay crystal-clear
      const useDarkSail = isDark && !showPressure;
      mainMat.map = useDarkSail
        ? stripesEnabled ? mainTexStripesDark : mainTexPlainDark
        : stripesEnabled ? mainTexStripes : mainTexPlain;
      genoaMat.map = useDarkSail
        ? stripesEnabled ? genoaTexStripesDark : genoaTexPlainDark
        : stripesEnabled ? genoaTexStripes : genoaTexPlain;
      gsMat.map = useDarkSail
        ? stripesEnabled ? gsTexStripesDark : gsTexPlainDark
        : stripesEnabled ? gsTexStripes : gsTexPlain;

      // Wireframe mode turns sails into sleek translucent CAD/CFD holographic glass so slot,
      // forestay, internal spinnaker streamlines & draft curvature read through cleanly!
      const wfOpacity = showPressure ? 0.22 : isDark ? 0.14 : 0.19;
      mainMat.opacity = showWireframe ? wfOpacity : 0.94;
      genoaMat.opacity = showWireframe ? wfOpacity : 0.91;
      spinMat.opacity = showWireframe ? (showPressure ? 0.24 : isDark ? 0.16 : 0.21) : 0.93;
      gsMat.opacity = showWireframe ? wfOpacity : 0.91;
      mainMat.depthWrite = !showWireframe;
      genoaMat.depthWrite = !showWireframe;
      spinMat.depthWrite = !showWireframe;
      gsMat.depthWrite = !showWireframe;
      mainMesh.castShadow = !showWireframe;
      genoaMesh.castShadow = !showWireframe;
      spinMesh.castShadow = !showWireframe;
      gsMesh.castShadow = !showWireframe;

      // Style quad structural wireframe lines for Light Mode, Dark Mode, and Flow Map!
      const styleWire = (
        bundle: SailWireframeBundle,
        lightGrid: number,
        lightAccent: number,
        darkGrid: number,
        darkAccent: number
      ) => {
        bundle.gridMat.vertexColors = showPressure;
        bundle.accentMat.vertexColors = showPressure;
        if (showPressure) {
          bundle.gridMat.color.setHex(0xffffff);
          bundle.accentMat.color.setHex(0xffffff);
          bundle.gridMat.opacity = 0.85;
          bundle.accentMat.opacity = 1.0;
        } else {
          bundle.gridMat.color.setHex(isDark ? darkGrid : lightGrid);
          bundle.accentMat.color.setHex(isDark ? darkAccent : lightAccent);
          bundle.gridMat.opacity = isDark ? 0.62 : 0.56;
          bundle.accentMat.opacity = isDark ? 0.96 : 0.92;
        }
        bundle.gridMat.needsUpdate = true;
        bundle.accentMat.needsUpdate = true;
      };
      styleWire(mainWire, 0x0c4a6e, 0x0f172a, 0x38bdf8, 0xe0f2fe);
      styleWire(genoaWire, 0x0369a1, 0x0c4a6e, 0x60a5fa, 0xdbeafe);
      styleWire(gsWire, 0xb45309, 0x78350f, 0xfbbf24, 0xfef3c7);

      // Subtle cool rim-fill emissive in Dark Mode so shaded dark carbon panels never crush to flat black
      mainMat.emissive.setHex(useDarkSail ? 0x102036 : 0x000000);
      mainMat.emissiveIntensity = useDarkSail ? 0.42 : 0.0;
      genoaMat.emissive.setHex(useDarkSail ? 0x122238 : 0x000000);
      genoaMat.emissiveIntensity = useDarkSail ? 0.42 : 0.0;
      gsMat.emissive.setHex(useDarkSail ? 0x132638 : 0x000000);
      gsMat.emissiveIntensity = useDarkSail ? 0.44 : 0.0;
      spinMat.emissive.setHex(useDarkSail ? 0x0c1829 : 0x000000);
      spinMat.emissiveIntensity = useDarkSail ? 0.32 : 0.0;

      reefBundleMat.color.setHex(isDark ? 0x263448 : 0xe2e8f0);
      furlRollMat.color.setHex(isDark ? 0x2a3950 : 0xe2e8f0);
      sockMat.color.setHex(isDark ? 0x334155 : 0xf8fafc);

      mainMat.needsUpdate = true;
      genoaMat.needsUpdate = true;
      gsMat.needsUpdate = true;
      spinMat.needsUpdate = true;
      activeSpinTexKey = '';
      activeSpinWireKey = '';
    }

    // 1. Mainsail cloth & Reef Bundle
    mainMesh.visible = phys.main.active;
    mainWire.group.visible = phys.main.active && showWireframe;
    if (phys.main.active) {
      const m = phys.main;
      // Crop/CHOP mainsail UVs vertically [reefCutV..1.0] so battens, draft stripes & reef lines
      // physically drop down onto the boom instead of shrinking/scaling with the sail!
      if (m.reefCutV !== lastMainReefCutV) {
        lastMainReefCutV = m.reefCutV;
        const uvAttr = mainGeo.getAttribute('uv') as THREE.BufferAttribute;
        const uvArr = uvAttr.array as Float32Array;
        for (let iv = 0; iv <= MAIN_REN_V; iv++) {
          const vAct = iv / MAIN_REN_V;
          const vFull = lerp(m.reefCutV, 1.0, vAct);
          for (let iu = 0; iu <= MAIN_REN_U; iu++) {
            const idx = iv * (MAIN_REN_U + 1) + iu;
            uvArr[idx * 2 + 1] = vFull;
          }
        }
        uvAttr.needsUpdate = true;
      }

      syncClothToGeometry(engine.mainSim, mainGeo, showPressure);

      const showReef = m.reefLevel > 0;
      reefBundleMesh.visible = showReef;
      if (showReef) {
        const gooseneck = boat.getGooseneckPos();
        const clewT = getMainClewT(state.main.outhaul, m.footScale);
        const clewPos = boat.getBoomPoint(clewT);
        const bundleRadius = m.reefLevel === 1 ? 0.095 : m.reefLevel === 2 ? 0.135 : 0.175;
        for (let i = 0; i < reefPts.length; i++) {
          const f = i / (reefPts.length - 1);
          const p = boat.getBoomPoint(0.03 + f * (clewT - 0.03));
          reefPts[i].set(p.x, p.y + 0.09 + bundleRadius * 0.55, p.z);
        }
        updateTubeGeometry(
          reefBundleMesh.geometry as THREE.BufferGeometry,
          reefPts,
          bundleRadius,
          bundleRadius * 0.85,
          16
        );
        const boomDir = new THREE.Vector3().subVectors(clewPos, gooseneck).normalize();
        for (let i = 0; i < reefTies.length; i++) {
          const tie = reefTies[i];
          tie.visible = true;
          const tFrac = 0.14 + (i / (reefTies.length - 1)) * 0.72;
          const p = boat.getBoomPoint(tFrac * clewT);
          tie.position.set(p.x, p.y + 0.09 + bundleRadius * 0.55, p.z);
          tie.scale.setScalar(bundleRadius / 0.105);
          tie.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), boomDir);
        }
      } else {
        reefTies.forEach((t) => (t.visible = false));
      }
    } else {
      reefBundleMesh.visible = false;
      reefTies.forEach((t) => (t.visible = false));
    }

    // 2. Genoa cloth & Roller-Furler Sausage
    const g = phys.genoa;
    const showGenoaCloth = g.active && g.furlAmount < 0.96;
    genoaMesh.visible = showGenoaCloth;
    genoaWire.group.visible = showGenoaCloth && showWireframe;
    if (showGenoaCloth) {
      syncClothToGeometry(engine.genoaSim, genoaGeo, showPressure);
    }

    const showFurlRoll = g.active && g.furlAmount > 0.03;
    furlRollMesh.visible = showFurlRoll;
    if (showFurlRoll) {
      const maxStayT = Math.max(0.58, 0.985 - g.headDrop / 12.2);
      for (let i = 0; i <= FURL_SEGMENTS; i++) {
        const t = (i / FURL_SEGMENTS) * maxStayT;
        const p = getForestayPoint(phys.rig, t, phys.leewardSign);
        furlRollPts[i].set(p[0], p[1], p[2]);
      }
      const rollRadius = 0.035 + Math.pow(g.furlAmount, 0.72) * 0.115;
      updateTubeGeometry(
        furlRollMesh.geometry as THREE.BufferGeometry,
        furlRollPts,
        rollRadius * 1.05,
        rollRadius * 0.65,
        20
      );
    }

    // 3. Spinnaker cloth & Snuffer Sock
    const sp = phys.spinnaker;
    spinMesh.visible = sp.active;
    spinWire.group.visible = sp.active && showWireframe;
    if (sp.active) {
      const isSym = sp.type === 'sym';
      const cutSpec: KiteCutSpec = isSym ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];
      const desiredKey = `${cutSpec.id}_${stripesEnabled ? 's' : 'p'}_${showPressure ? 'pm' : isDark ? 'dk' : 'cl'}`;
      if (desiredKey !== activeSpinTexKey) {
        activeSpinTexKey = desiredKey;
        // In Pressure Map mode use a bright neutral striped texture so flow colors read unmistakably!
        spinMat.map = showPressure
          ? createNeutralKiteStripeTexture(cutSpec.id, stripesEnabled)
          : getSpinTexture(cutSpec, stripesEnabled, isDark);
        spinMat.needsUpdate = true;
      }

      const desiredWireKey = `${cutSpec.id}_${showPressure ? 'pm' : isDark ? 'dk' : 'lt'}`;
      if (showWireframe && desiredWireKey !== activeSpinWireKey) {
        activeSpinWireKey = desiredWireKey;
        spinWire.gridMat.vertexColors = showPressure;
        spinWire.accentMat.vertexColors = showPressure;
        if (showPressure) {
          spinWire.gridMat.color.setHex(0xffffff);
          spinWire.accentMat.color.setHex(0xffffff);
          spinWire.gridMat.opacity = 0.88;
          spinWire.accentMat.opacity = 1.0;
        } else {
          // Cut-matched CAD structural grid: crisp luminous accent in Dark Mode, deep architectural ink in Light Mode
          spinWire.gridMat.color.set(isDark ? cutSpec.colors[1] : cutSpec.colors[0]);
          spinWire.accentMat.color.set(isDark ? cutSpec.colors[2] : '#0f172a');
          spinWire.gridMat.opacity = isDark ? 0.72 : 0.64;
          spinWire.accentMat.opacity = isDark ? 0.96 : 0.90;
        }
        spinWire.gridMat.needsUpdate = true;
        spinWire.accentMat.needsUpdate = true;
      }

      syncClothToGeometry(engine.spinSim, spinGeo, showPressure);

      // Update Snuffer Sock Sleeve & Rigid Mouth Bell aligned to real simulated head & tack!
      const showSock = sp.snufferSock > 0.01;
      sockSleeveMesh.visible = showSock;
      bellGroup.visible = showSock;
      if (showSock) {
        const tack = engine.telemetry.spinTack;
        const head = engine.telemetry.spinHead;
        const topV = 0.99;
        const botV = clamp(sp.sockBottomV, 0.03, 0.94);
        for (let i = 0; i <= SOCK_SEGMENTS; i++) {
          const f = i / SOCK_SEGMENTS;
          const sv = lerp(botV, topV, f);
          const axX = lerp(tack[0], head[0], sv);
          const axY = lerp(tack[1], head[1], sv);
          const axZ = lerp(tack[2], head[2], sv) - Math.sin(Math.PI * sv) * 0.42;
          const [sx, sy, sz] = clampSpinVertexOutOfForetriangle(
            phys.rig,
            axX,
            axY,
            axZ,
            phys.leewardSign,
            sv
          );
          sockPts[i].set(sx, sy, sz);
        }
        const sleeveR = 0.21 + (1 - sp.snufferSock) * 0.06;
        updateTubeGeometry(
          sockSleeveMesh.geometry as THREE.BufferGeometry,
          sockPts,
          sleeveR,
          0.14,
          24
        );
        const mouthPos = sockPts[0];
        const mouthNext = sockPts[1];
        const upTangent = new THREE.Vector3().subVectors(mouthNext, mouthPos).normalize();
        bellGroup.position.copy(mouthPos);
        bellGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upTangent);
      }
    } else {
      sockSleeveMesh.visible = false;
      bellGroup.visible = false;
    }

    // 4. Genoa Staysail (GS) cloth
    gsMesh.visible = phys.staysail.active;
    gsWire.group.visible = phys.staysail.active && showWireframe;
    if (phys.staysail.active) {
      syncClothToGeometry(engine.staysailSim, gsGeo, showPressure);
    }
  };

  const sampleGrid = (
    geo: THREE.BufferGeometry,
    segU: number,
    segV: number,
    u: number,
    v: number
  ): SailSurfaceSample => {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const iu = clamp(Math.round(u * segU), 0, segU);
    const iv = clamp(Math.round(v * segV), 0, segV);
    const idx = iv * (segU + 1) + iu;
    const p = new THREE.Vector3().fromBufferAttribute(pos, idx);

    const iuPrev = Math.max(0, iu - 1);
    const iuNext = Math.min(segU, iu + 1);
    const pPrev = new THREE.Vector3().fromBufferAttribute(pos, iv * (segU + 1) + iuPrev);
    const pNext = new THREE.Vector3().fromBufferAttribute(pos, iv * (segU + 1) + iuNext);
    const tangentChord = new THREE.Vector3().subVectors(pNext, pPrev).normalize();

    const ivPrev = Math.max(0, iv - 1);
    const ivNext = Math.min(segV, iv + 1);
    const pDown = new THREE.Vector3().fromBufferAttribute(pos, ivPrev * (segU + 1) + iu);
    const pUp = new THREE.Vector3().fromBufferAttribute(pos, ivNext * (segU + 1) + iu);
    const tangentUp = new THREE.Vector3().subVectors(pUp, pDown).normalize();

    const normal = new THREE.Vector3().crossVectors(tangentChord, tangentUp).normalize();
    return { position: p, tangentChord, normalLeeward: normal };
  };

  return {
    group,
    update,
    sampleMain: (u, v) => sampleGrid(mainGeo, MAIN_REN_U, MAIN_REN_V, u, v),
    sampleGenoa: (u, v) => sampleGrid(genoaGeo, GENOA_REN_U, GENOA_REN_V, u, v),
    sampleSpin: (u, v) => sampleGrid(spinGeo, SPIN_REN_U, SPIN_REN_V, u, v),
    sampleStaysail: (u, v) => sampleGrid(gsGeo, STAYSAIL_REN_U, STAYSAIL_REN_V, u, v),
  };
}

function createGridGeometry(segU: number, segV: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segU + 1) * (segV + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3).fill(1);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU;
      const idx = iv * (segU + 1) + iu;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * (segU + 1) + iu;
      const b = a + 1;
      const c = (iv + 1) * (segU + 1) + iu + 1;
      const d = (iv + 1) * (segU + 1) + iu;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

interface SailWireframeBundle {
  group: THREE.Group;
  gridMat: THREE.LineBasicMaterial;
  accentMat: THREE.LineBasicMaterial;
}

/**
 * Builds a clean OneSails / Sailpack-style structural QUAD wireframe overlay sharing
 * the live cloth geometry's position & vertex-color attributes (zero diagonal triangle clutter!):
 *  - `gridLines`: fine interior warp + weft structural grid
 *  - `accentLines`: perimeter edges (luff, leech, foot, head) + key draft/meridian contours
 */
function createSailWireframeBundle(
  clothGeo: THREE.BufferGeometry,
  segU: number,
  segV: number,
  contourDir: 'horizontal' | 'vertical'
): SailWireframeBundle {
  const cols = segU + 1;
  const gridIdx: number[] = [];
  const accentIdx: number[] = [];

  const accentRows = new Set(
    contourDir === 'horizontal'
      ? [0, Math.round(segV * 0.26), Math.round(segV * 0.52), Math.round(segV * 0.76), segV]
      : [0, segV]
  );
  const accentCols = new Set(
    contourDir === 'vertical'
      ? [0, Math.round(segU * 0.22), Math.round(segU * 0.50), Math.round(segU * 0.78), segU]
      : [0, segU]
  );

  // Horizontal weft segments (u -> u + 1)
  for (let iv = 0; iv <= segV; iv++) {
    const isAccent = accentRows.has(iv);
    const target = isAccent ? accentIdx : gridIdx;
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * cols + iu;
      target.push(a, a + 1);
    }
  }

  // Vertical warp segments (v -> v + 1)
  for (let iu = 0; iu <= segU; iu++) {
    const isAccent = accentCols.has(iu);
    const target = isAccent ? accentIdx : gridIdx;
    for (let iv = 0; iv < segV; iv++) {
      const a = iv * cols + iu;
      target.push(a, a + cols);
    }
  }

  const posAttr = clothGeo.getAttribute('position');
  const colAttr = clothGeo.getAttribute('color');

  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', posAttr);
  gridGeo.setAttribute('color', colAttr);
  gridGeo.setIndex(gridIdx);

  const accentGeo = new THREE.BufferGeometry();
  accentGeo.setAttribute('position', posAttr);
  accentGeo.setAttribute('color', colAttr);
  accentGeo.setIndex(accentIdx);

  const gridMat = new THREE.LineBasicMaterial({
    color: 0x0c4a6e,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
  });
  const accentMat = new THREE.LineBasicMaterial({
    color: 0x0f172a,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });

  const gridLines = new THREE.LineSegments(gridGeo, gridMat);
  const accentLines = new THREE.LineSegments(accentGeo, accentMat);
  gridLines.renderOrder = 2;
  accentLines.renderOrder = 3;

  const group = new THREE.Group();
  group.add(gridLines, accentLines);
  group.visible = false;
  return { group, gridMat, accentMat };
}

function createNeutralKiteStripeTexture(cutId: string, withStripes: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  if (withStripes) {
    ctx.fillStyle = '#0f172a';
    for (const u of [0.16, 0.33, 0.50, 0.67, 0.84]) {
      ctx.fillRect(u * size - 3, 0, 6, size);
    }
  }
  ctx.font = '800 40px Inter, sans-serif';
  ctx.fillStyle = 'rgba(15,23,42,0.75)';
  ctx.textAlign = 'center';
  ctx.fillText(cutId, size / 2, size * 0.42);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createKiteTexture(cut: KiteCutSpec, withStripes: boolean, darkMode = false): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (cut.kind === 'asym') {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, cut.colors[0]);
    grad.addColorStop(0.52, cut.colors[1]);
    grad.addColorStop(1, cut.colors[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, size * 0.18);
    ctx.lineTo(size, size * 0.54);
    ctx.lineTo(size, size * 0.72);
    ctx.lineTo(0, size * 0.36);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = cut.colors[0];
    ctx.fillRect(0, 0, size * 0.08, size);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, cut.colors[0]);
    grad.addColorStop(0.55, cut.colors[1]);
    grad.addColorStop(1, cut.colors[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = 'rgba(255,255,255,0.24)';
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.14);
    ctx.lineTo(size * 0.88, size * 0.52);
    ctx.lineTo(size * 0.5, size * 0.86);
    ctx.lineTo(size * 0.12, size * 0.52);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = cut.colors[0];
    ctx.fillRect(0, 0, size * 0.06, size);
    ctx.fillRect(size * 0.94, 0, size * 0.06, size);
  }

  // Dark Mode nocturnal kite tint: rich dark carbon-tinted jewel palette with crisp luminous contrast!
  if (darkMode) {
    ctx.fillStyle = 'rgba(9, 16, 30, 0.54)';
    ctx.fillRect(0, 0, size, size);
  }

  ctx.strokeStyle = darkMode ? 'rgba(186,230,253,0.16)' : 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 16; i++) {
    const y = (i / 16) * size;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  if (withStripes) {
    const vertPositions = [0.16, 0.33, 0.50, 0.67, 0.84];
    for (const u of vertPositions) {
      const x = u * size;
      if (darkMode) {
        ctx.fillStyle = 'rgba(15,23,42,0.75)';
        ctx.fillRect(x - 10, 0, 20, size);
        ctx.fillStyle = '#7dd3fc';
        ctx.fillRect(x - 4, 0, 8, size);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.86)';
        ctx.fillRect(x - 9, 0, 18, size);
        ctx.fillStyle = cut.stripeColor;
        ctx.fillRect(x - 5, 0, 10, size);
      }
    }
    ctx.fillStyle = darkMode ? 'rgba(224,242,254,0.72)' : 'rgba(15,23,42,0.45)';
    for (const v of [0.25, 0.50, 0.75]) {
      const y = (1 - v) * size;
      for (const u of vertPositions) {
        ctx.fillRect(u * size - 20, y - 3, 40, 6);
      }
    }
  }

  ctx.save();
  ctx.fillStyle = darkMode ? 'rgba(7, 15, 28, 0.90)' : 'rgba(15, 23, 42, 0.78)';
  ctx.beginPath();
  ctx.roundRect(size * 0.41, size * 0.36, size * 0.18, size * 0.11, 20);
  ctx.fill();
  if (darkMode) {
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  ctx.font = '800 68px Inter, -apple-system, sans-serif';
  ctx.fillStyle = darkMode ? '#e0f2fe' : '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(cut.id, size * 0.5, size * 0.418);
  ctx.restore();

  ctx.fillStyle = darkMode ? '#38bdf8' : '#ffffff';
  ctx.fillRect(0, 0, 10, size);
  ctx.fillRect(size - 10, 0, 10, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createSailTexture(kind: 'main' | 'genoa' | 'staysail', withStripes: boolean, darkMode = false): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (darkMode) {
    // Sleek dark carbon-3Di racing laminate membrane!
    const grad = ctx.createLinearGradient(0, 0, size, size);
    if (kind === 'main') {
      grad.addColorStop(0, '#1e293b');
      grad.addColorStop(0.55, '#273549');
      grad.addColorStop(1, '#1a2435');
    } else if (kind === 'staysail') {
      grad.addColorStop(0, '#1c303d');
      grad.addColorStop(0.55, '#264252');
      grad.addColorStop(1, '#172733');
    } else {
      grad.addColorStop(0, '#223045');
      grad.addColorStop(0.55, '#2d3f58');
      grad.addColorStop(1, '#1e2b3e');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle carbon load-fiber radial lattice
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 2;
    for (let i = 1; i < 14; i++) {
      const y = (i / 14) * size;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
    ctx.strokeStyle = kind === 'staysail' ? 'rgba(251,191,36,0.12)' : 'rgba(56,189,248,0.08)';
    ctx.lineWidth = 1.5;
    for (let i = -8; i < 16; i++) {
      ctx.beginPath();
      ctx.moveTo((i / 10) * size, size);
      ctx.lineTo(((i + 6) / 10) * size, 0);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = kind === 'main' ? '#f8fafc' : kind === 'staysail' ? '#fefce8' : '#f1f5f9';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = kind === 'staysail' ? 'rgba(217,119,6,0.20)' : 'rgba(148,163,184,0.28)';
    ctx.lineWidth = 2;
    for (let i = 1; i < 12; i++) {
      const y = (i / 12) * size;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
  }

  if (kind === 'main') {
    const battens = [0.22, 0.44, 0.66, 0.84];
    ctx.fillStyle = darkMode ? 'rgba(203,213,225,0.28)' : 'rgba(51,65,85,0.35)';
    for (let i = 0; i < battens.length; i++) {
      const y = (1 - battens[i]) * size;
      const startX = i >= 2 ? 0 : size * 0.45;
      ctx.fillRect(startX, y - 5, size - startX, 10);
    }

    // Crisp slab-reef cringle bands & tie grommets at Reef 1 (18%), Reef 2 (36%), Reef 3 (54%)
    // so chopping the bottom of the sail reads unmistakably on screen!
    const reefVs = [0.18, 0.36, 0.54];
    ctx.save();
    ctx.setLineDash([12, 12]);
    ctx.strokeStyle = darkMode ? 'rgba(148,163,184,0.36)' : 'rgba(71,85,105,0.32)';
    ctx.lineWidth = 2.5;
    for (const rv of reefVs) {
      const y = (1 - rv) * size;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();

      // Reinforced luff tack cringle & leech clew cringle rings + intermediate tie points
      ctx.setLineDash([]);
      ctx.fillStyle = darkMode ? 'rgba(226,232,240,0.45)' : 'rgba(30,41,59,0.45)';
      for (const rx of [0.025, 0.28, 0.52, 0.76, 0.975]) {
        ctx.beginPath();
        ctx.arc(rx * size, y, rx < 0.05 || rx > 0.95 ? 9 : 5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.setLineDash([12, 12]);
    }
    ctx.restore();
  }

  if (withStripes) {
    const stripeHeights = [0.26, 0.52, 0.76];
    const stripeColor = darkMode
      ? kind === 'main' ? '#38bdf8' : kind === 'staysail' ? '#fbbf24' : '#7dd3fc'
      : kind === 'main' ? '#0f172a' : kind === 'staysail' ? '#d97706' : '#0369a1';
    for (const v of stripeHeights) {
      const y = (1 - v) * size;
      ctx.fillStyle = stripeColor;
      ctx.fillRect(0, y - 7, size, 14);

      ctx.fillStyle = darkMode ? '#ffffff' : '#38bdf8';
      ctx.fillRect(size * 0.40 - 3, y - 16, 6, 32);
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(size * 0.50 - 2, y - 13, 4, 26);
    }
  }

  // Subtle "GS" badge near mid-leech on staysail so it's unmistakably identifiable in the slot
  if (kind === 'staysail') {
    ctx.save();
    ctx.fillStyle = darkMode ? 'rgba(15, 23, 42, 0.82)' : 'rgba(180, 83, 9, 0.85)';
    ctx.beginPath();
    ctx.roundRect(size * 0.44, size * 0.56, size * 0.16, size * 0.09, 14);
    ctx.fill();
    ctx.font = '800 52px Inter, -apple-system, sans-serif';
    ctx.fillStyle = darkMode ? '#fde68a' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('GS', size * 0.52, size * 0.608);
    ctx.restore();
  }

  // Crisp edge tape so sail perimeter always reads sharply against dark sky/water
  ctx.fillStyle = darkMode ? 'rgba(148,163,184,0.42)' : 'rgba(15,23,42,0.18)';
  ctx.fillRect(0, 0, 12, size);
  ctx.fillRect(size - 10, 0, 10, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
