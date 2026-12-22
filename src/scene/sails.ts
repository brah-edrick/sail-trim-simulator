import * as THREE from 'three';
import {
  BOAT_DIMS,
  clamp,
  clampMainVertexToRig,
  clampSpinVertexOutOfForetriangle,
  getForestayPoint,
  getMainClewT,
  getMastPoint,
  lerp,
} from '../physics';
import { ASYM_CUTS, AppState, KiteCutSpec, PhysicsOutput, SYM_CUTS } from '../types';
import { BoatSceneHandle, createUniformTube, updateTubeGeometry } from './boat';

export interface SailSurfaceSample {
  position: THREE.Vector3;
  tangentChord: THREE.Vector3; // unit vector pointing from luff -> leech
  normalLeeward: THREE.Vector3; // unit vector pointing toward leeward side of sail
}

export interface SailsSceneHandle {
  group: THREE.Group;
  update: (state: AppState, phys: PhysicsOutput, boat: BoatSceneHandle, timeSec: number) => void;
  sampleMain: (u: number, v: number) => SailSurfaceSample;
  sampleGenoa: (u: number, v: number) => SailSurfaceSample;
  sampleSpin: (u: number, v: number) => SailSurfaceSample;
}

const MAIN_U = 30;
const MAIN_V = 42;
const GENOA_U = 26;
const GENOA_V = 38;
const SPIN_U = 36;
const SPIN_V = 40;
const FURL_SEGMENTS = 20;
const SOCK_SEGMENTS = 18;

/**
 * Asymmetric NACA-style sail camber profile f(u) in [0, 1] peaking at u = draftPos with f(draftPos) = 1.
 */
function evalAirfoilCamber(u: number, draftPos: number): number {
  const x = clamp(u, 0, 1);
  const p = clamp(draftPos, 0.25, 0.65);
  if (x <= 0 || x >= 1) return 0;
  if (x < p) {
    const s = x / p;
    return Math.sin((s * Math.PI) / 2);
  } else {
    const s = (x - p) / (1 - p);
    return Math.cos((s * Math.PI) / 2);
  }
}

export function createSailsScene(): SailsSceneHandle {
  const group = new THREE.Group();

  // --- Procedural High-Contrast Sail Textures ---
  const mainTexStripes = createSailTexture('main', true);
  const mainTexPlain = createSailTexture('main', false);
  const genoaTexStripes = createSailTexture('genoa', true);
  const genoaTexPlain = createSailTexture('genoa', false);

  // Per-cut spinnaker texture cache (distinct colors + patterns for A1-A4 & S1-S4!)
  const spinTexCache = new Map<string, THREE.CanvasTexture>();
  const getSpinTexture = (cut: KiteCutSpec, withStripes: boolean): THREE.CanvasTexture => {
    const key = `${cut.id}_${withStripes ? 's' : 'p'}`;
    let tex = spinTexCache.get(key);
    if (!tex) {
      tex = createKiteTexture(cut, withStripes);
      spinTexCache.set(key, tex);
    }
    return tex;
  };

  const mainMat = new THREE.MeshStandardMaterial({
    map: mainTexStripes,
    roughness: 0.42,
    metalness: 0.04,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.94,
  });

  const genoaMat = new THREE.MeshStandardMaterial({
    map: genoaTexStripes,
    roughness: 0.38,
    metalness: 0.05,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.91,
  });

  const spinMat = new THREE.MeshStandardMaterial({
    map: getSpinTexture(ASYM_CUTS.A2, true),
    roughness: 0.36,
    metalness: 0.03,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.92,
  });

  // --- Grid Geometries ---
  const mainGeo = createGridGeometry(MAIN_U, MAIN_V);
  const genoaGeo = createGridGeometry(GENOA_U, GENOA_V);
  const spinGeo = createGridGeometry(SPIN_U, SPIN_V);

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

  // --- 1. Mainsail Reefed Slab Bundle (folded sail along top of boom when Reef 1 or Reef 2 is active!) ---
  const reefPts = Array.from({ length: 12 }, () => new THREE.Vector3());
  const reefBundleMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.65,
    metalness: 0.04,
  });
  const reefBundleMesh = new THREE.Mesh(createUniformTube(reefPts, 0.11, 8), reefBundleMat);
  reefBundleMesh.visible = false;
  group.add(reefBundleMesh);

  const reefTieMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 });
  const reefTies: THREE.Mesh[] = Array.from({ length: 4 }, () => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.015, 6, 12), reefTieMat);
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
  const furlRollMesh = new THREE.Mesh(createUniformTube(furlRollPts, 0.06, 10), furlRollMat);
  furlRollMesh.visible = false;
  group.add(furlRollMesh);

  // UV sacrificial sun-strip spiral accent on furled genoa
  const furlStripMat = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    roughness: 0.5,
  });
  const furlBandMesh = new THREE.Mesh(createUniformTube(furlRollPts, 0.064, 10), furlStripMat);
  furlBandMesh.visible = false;
  group.add(furlBandMesh);

  // --- 3. Gennaker / Spinnaker Snuffer Sock Sleeve + Fiberglass Mouth Bell ---
  const sockPts = Array.from({ length: SOCK_SEGMENTS + 1 }, () => new THREE.Vector3());
  const sockMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.52,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const sockSleeveMesh = new THREE.Mesh(createUniformTube(sockPts, 0.22, 12), sockMat);
  sockSleeveMesh.castShadow = true;
  sockSleeveMesh.visible = false;
  group.add(sockSleeveMesh);

  // Rigid flared fiberglass snuffer bell mouth hoop at the bottom of the sock
  const bellGroup = new THREE.Group();
  const bellMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.28,
    metalness: 0.22,
    side: THREE.DoubleSide,
  });
  const bellCone = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.44, 0.52, 18, 1, true), bellMat);
  bellGroup.add(bellCone);
  const bellRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.44, 0.032, 8, 22),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 })
  );
  bellRim.rotation.x = Math.PI / 2;
  bellRim.position.y = -0.26;
  bellGroup.add(bellRim);
  bellGroup.visible = false;
  group.add(bellGroup);

  let stripesEnabled = true;
  let activeSpinTexKey = '';

  const updateMainMesh = (state: AppState, phys: PhysicsOutput, boat: BoatSceneHandle, timeSec: number) => {
    mainMesh.visible = phys.main.active;
    if (!phys.main.active) {
      reefBundleMesh.visible = false;
      reefTies.forEach((t) => (t.visible = false));
      return;
    }

    const pos = mainGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const m = phys.main;
    const lee = phys.leewardSign;
    const rig = phys.rig;
    const gooseneck = boat.getGooseneckPos();
    const clewT = getMainClewT(state.main.outhaul, m.footScale);
    const clewPos = boat.getBoomPoint(clewT);
    const boomRise = clewPos.y - gooseneck.y;
    const baseFootHoriz = Math.hypot(clewPos.x - gooseneck.x, clewPos.z - gooseneck.z);
    const boomTopOffset = m.reefLevel > 0 ? 0.14 + m.reefLevel * 0.04 : 0.08;

    // Reefing lowers the head proportionally down the mast!
    const fullSpanT = 0.985 - BOAT_DIMS.gooseneckT;
    const reefedMaxT = BOAT_DIMS.gooseneckT + fullSpanT * m.hoistScale;
    const maxT = Math.max(BOAT_DIMS.gooseneckT + 0.25, reefedMaxT - m.headDrop / rig.mastHeight);

    for (let iv = 0; iv <= MAIN_V; iv++) {
      const v = iv / MAIN_V; // 0 = foot, 1 = head
      const mastT = lerp(BOAT_DIMS.gooseneckT, maxT, v);
      const luffPt = getMastPoint(rig, mastT);

      const roach = 0.56 * m.roachScale * Math.sin(Math.PI * Math.pow(v, 0.78));
      const chordLen = Math.max(0.26, baseFootHoriz * (1 - 0.84 * Math.pow(v, 1.32)) + roach);

      const localYaw = m.boomAngleRad + lee * m.twistRad * Math.pow(v, 1.15);
      const dirX = Math.sin(localYaw);
      const dirZ = Math.cos(localYaw);
      const normX = lee * dirZ;
      const normZ = -lee * dirX;

      const footWeight = Math.pow(1 - v, 2.2);
      const headTaper = 1 - 0.25 * Math.pow(v, 2.2);
      const localDepth = lerp(m.camberDepth * headTaper, m.footCamber, footWeight);
      const luffScale = m.luffingAmount;

      for (let iu = 0; iu <= MAIN_U; iu++) {
        const u = iu / MAIN_U;
        const airfoil = evalAirfoilCamber(u, m.draftPos);
        let offset = airfoil * localDepth * chordLen;

        if (m.leechHook > 0.001 && u > 0.65) {
          const hFactor = Math.pow((u - 0.65) / 0.35, 1.6) * Math.sin(Math.PI * v);
          offset -= m.leechHook * chordLen * hFactor;
        }
        if (m.leechFlutter > 0.02 && u > 0.78) {
          const flt = Math.pow((u - 0.78) / 0.22, 1.5) * Math.sin(Math.PI * v);
          offset += Math.sin(timeSec * 24 + v * 14) * 0.075 * m.leechFlutter * flt;
        }
        if (m.luffWrinkles > 0.02 && u < 0.38) {
          const wMask = Math.pow(1 - u / 0.38, 1.3) * Math.sin(Math.PI * v);
          offset += Math.sin(v * 34 + u * 5) * 0.045 * m.luffWrinkles * wMask;
        }
        if (luffScale > 0.03) {
          const flogWave =
            Math.sin(u * 10 - timeSec * 14 + v * 4) *
            0.26 *
            luffScale *
            Math.pow(u, 0.55) *
            Math.sin(Math.PI * Math.min(1, v * 0.92 + 0.08));
          offset = offset * (1 - luffScale * 0.72) + flogWave;
        }

        const footAnchorScale = lerp(0.45 * (1 - state.main.outhaul * 0.85), 1.0, Math.min(1, v / 0.14));
        offset *= footAnchorScale;

        const rawX = luffPt[0] + dirX * (u * chordLen) + normX * offset;
        const rawY = luffPt[1] + boomTopOffset * (1 - v) + boomRise * u * (1 - v);
        const rawZ = luffPt[2] + dirZ * (u * chordLen) + normZ * offset;
        const [x, y, z] = clampMainVertexToRig(rig, rawX, rawY, rawZ, luffPt[2], lee, u);

        const idx = (iv * (MAIN_U + 1) + iu) * 3;
        arr[idx] = x;
        arr[idx + 1] = y;
        arr[idx + 2] = z;
      }
    }

    pos.needsUpdate = true;
    mainGeo.computeVertexNormals();

    // Update visible Reefed Sail Bundle tucked neatly on top of the boom!
    const showReef = m.reefLevel > 0;
    reefBundleMesh.visible = showReef;
    if (showReef) {
      const bundleRadius = m.reefLevel === 1 ? 0.095 : 0.145;
      for (let i = 0; i < reefPts.length; i++) {
        const f = i / (reefPts.length - 1);
        const p = boat.getBoomPoint(0.03 + f * (clewT - 0.03));
        reefPts[i].set(p.x, p.y + 0.09 + bundleRadius * 0.55, p.z);
      }
      updateTubeGeometry(reefBundleMesh.geometry as THREE.BufferGeometry, reefPts, bundleRadius, bundleRadius * 0.85, 8);

      const boomDir = new THREE.Vector3().subVectors(clewPos, gooseneck).normalize();
      for (let i = 0; i < reefTies.length; i++) {
        const tie = reefTies[i];
        tie.visible = true;
        const tFrac = 0.18 + (i / (reefTies.length - 1)) * 0.64;
        const p = boat.getBoomPoint(tFrac * clewT);
        tie.position.set(p.x, p.y + 0.09 + bundleRadius * 0.55, p.z);
        tie.scale.setScalar(bundleRadius / 0.105);
        tie.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), boomDir);
      }
    } else {
      reefTies.forEach((t) => (t.visible = false));
    }
  };

  const updateGenoaMesh = (phys: PhysicsOutput, timeSec: number) => {
    const g = phys.genoa;
    const showCloth = g.active && g.furlAmount < 0.96;
    genoaMesh.visible = showCloth;

    // Update Roller-Furled Sail Sausage wrapped along the forestay!
    const showFurlRoll = g.active && g.furlAmount > 0.03;
    furlRollMesh.visible = showFurlRoll;
    furlBandMesh.visible = showFurlRoll;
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
        10
      );
      // Thin blue UV strip band near lower-mid section of furled genoa
      const bandPts = furlRollPts.slice(3, 7);
      if (bandPts.length >= 2) {
        updateTubeGeometry(
          furlBandMesh.geometry as THREE.BufferGeometry,
          furlRollPts,
          rollRadius * 0.72,
          rollRadius * 0.45,
          10
        );
        furlBandMesh.visible = false; // keep clean crisp single roll
      }
    }

    if (!showCloth) return;

    const pos = genoaGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const side = g.sideSign;
    const rig = phys.rig;

    const maxStayT = Math.max(0.58, 0.99 - g.headDrop / 12.2);
    const clew = new THREE.Vector3(g.clewLocal[0], g.clewLocal[1], g.clewLocal[2]);
    const headPtArr = getForestayPoint(rig, maxStayT, phys.leewardSign);
    const head = new THREE.Vector3(headPtArr[0], headPtArr[1], headPtArr[2]);

    for (let iv = 0; iv <= GENOA_V; iv++) {
      const v = iv / GENOA_V;
      const luffArr = getForestayPoint(rig, v * maxStayT, phys.leewardSign);
      const luff = new THREE.Vector3(luffArr[0], luffArr[1], luffArr[2]);

      const leechBase = new THREE.Vector3().lerpVectors(clew, head, Math.pow(v, 0.96));
      const chordVec = new THREE.Vector3().subVectors(leechBase, luff);
      const chordLen = Math.max(0.10, chordVec.length());
      const twistAngle = side * g.twistRad * Math.pow(v, 1.15);

      const cosT = Math.cos(twistAngle);
      const sinT = Math.sin(twistAngle);
      const rx = chordVec.x * cosT + chordVec.z * sinT;
      const rz = -chordVec.x * sinT + chordVec.z * cosT;
      const twistedChord = new THREE.Vector3(rx, chordVec.y, rz);

      const horizLen = Math.hypot(rx, rz) || 1;
      const normX = (side * rz) / horizLen;
      const normZ = (-side * rx) / horizLen;

      const localDepth = g.camberDepth * (1 - 0.18 * Math.pow(v, 1.8));
      const luffScale = g.luffingAmount;

      for (let iu = 0; iu <= GENOA_U; iu++) {
        const u = iu / GENOA_U;
        const airfoil = evalAirfoilCamber(u, g.draftPos);

        let offset = airfoil * localDepth * chordLen;

        if (g.blanketing > 0.08) {
          offset +=
            Math.sin(u * 8 + timeSec * 5.5 + v * 5) * 0.16 * g.blanketing * Math.sin(Math.PI * v);
        }
        if (g.luffWrinkles > 0.02 && u < 0.35) {
          const wMask = Math.pow(1 - u / 0.35, 1.3) * Math.sin(Math.PI * v);
          offset += Math.sin(v * 32 + u * 4) * 0.045 * g.luffWrinkles * wMask;
        }
        if (luffScale > 0.03) {
          const flog =
            Math.sin(u * 10 - timeSec * 15 + v * 4.5) *
            0.24 *
            luffScale *
            Math.pow(u, 0.55) *
            Math.sin(Math.PI * Math.min(1, v * 0.92 + 0.08));
          offset = offset * (1 - luffScale * 0.7) + flog;
        }

        const footRoundY = -0.22 * g.furlScale * Math.sin(Math.PI * u) * Math.pow(1 - v, 2.8);

        const x = luff.x + twistedChord.x * u + normX * offset;
        const y = luff.y + twistedChord.y * u + footRoundY;
        const z = luff.z + twistedChord.z * u + normZ * offset;

        const idx = (iv * (GENOA_U + 1) + iu) * 3;
        arr[idx] = x;
        arr[idx + 1] = y;
        arr[idx + 2] = z;
      }
    }

    pos.needsUpdate = true;
    genoaGeo.computeVertexNormals();
  };

  const updateSpinMesh = (state: AppState, phys: PhysicsOutput, timeSec: number) => {
    const sp = phys.spinnaker;
    spinMesh.visible = sp.active;
    if (!sp.active) {
      sockSleeveMesh.visible = false;
      bellGroup.visible = false;
      return;
    }

    // Swap distinct texture immediately whenever cut (A1-A4 / S1-S4) or stripes toggle changes!
    const isSym = sp.type === 'sym';
    const cutSpec: KiteCutSpec = isSym ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];
    const desiredKey = `${cutSpec.id}_${stripesEnabled ? 's' : 'p'}`;
    if (desiredKey !== activeSpinTexKey) {
      activeSpinTexKey = desiredKey;
      spinMat.map = getSpinTexture(cutSpec, stripesEnabled);
      spinMat.needsUpdate = true;
    }

    const pos = spinGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const lee = phys.leewardSign;
    const wind = phys.tackSign;

    const tack = new THREE.Vector3(sp.tackLocal[0], sp.tackLocal[1], sp.tackLocal[2]);
    const clew = new THREE.Vector3(sp.clewLocal[0], sp.clewLocal[1], sp.clewLocal[2]);
    const head = new THREE.Vector3(sp.headLocal[0], sp.headLocal[1], sp.headLocal[2]);

    // Consistent horizontal foot chord & outward (leeward-forward / downwind) normal — NEVER flips sign!
    const footDx = clew.x - tack.x;
    const footDz = clew.z - tack.z;
    const footHorizLen = Math.hypot(footDx, footDz) || 1;
    const footChX = footDx / footHorizLen;
    const footChZ = footDz / footHorizLen;
    // Outward downwind normal in XZ plane: (lee * footChZ, 0, -lee * footChX)
    const baseOutX = lee * footChZ;
    const baseOutZ = -lee * footChX;

    const rollShiftX = sp.rollOscillation * 0.52;
    const smgRatio = sp.smgMeters / Math.max(1, sp.sfMeters);

    // Real sailmaker cloth horizontal girth G(v): hits SF at v=0, SMG at v=0.50, 0 at v=1!
    const girthAt = (v: number): number => {
      const baseTaper = Math.pow(1 - v, 0.72); // 1.0 at v=0, 0.607 at v=0.5, 0 at v=1
      const shoulderArch = Math.sin(Math.PI * Math.pow(v, 0.84));
      return Math.max(0.08, sp.sfMeters * (baseTaper + (smgRatio - 0.607) * shoulderArch));
    };

    // Snuffer sock axis (runs cleanly from tack area up to head, curved gently forward in wind)
    const sockAxisPoint = (v: number): THREE.Vector3 => {
      const p = new THREE.Vector3().lerpVectors(tack, head, v);
      const bowCurve = Math.sin(Math.PI * v) * 0.48;
      p.x += baseOutX * bowCurve;
      p.z += baseOutZ * bowCurve;
      const [cx, cy, cz] = clampSpinVertexOutOfForetriangle(phys.rig, p.x, p.y, p.z, lee, v);
      return new THREE.Vector3(cx, cy, cz);
    };

    const sockBottomV = sp.sockBottomV;
    const snufferActive = sp.snufferSock > 0.02;

    for (let iv = 0; iv <= SPIN_V; iv++) {
      const v = iv / SPIN_V; // 0 = foot, 1 = head

      // 1. Construct realistic Luff edge L(v) and Leech edge T(v)
      const luffPt = new THREE.Vector3().lerpVectors(tack, head, v);
      const leechPt = new THREE.Vector3().lerpVectors(clew, head, v);

      const pressureFill = clamp(sp.fullness, 0.15, 1.15);

      if (isSym) {
        // SYMMETRICAL (S-SAIL): Mirror-symmetric lateral shoulder flare + forward canopy arch!
        const symEnv = Math.sin(Math.PI * Math.pow(v, 0.78));
        const lateralFlare = sp.luffRound * 0.68 * symEnv * pressureFill;
        const forwardEdgeArch = sp.luffRound * 0.52 * symEnv * pressureFill;

        // Expand Luff toward -footCh and Leech equally toward +footCh
        luffPt.x += -footChX * lateralFlare + baseOutX * forwardEdgeArch;
        luffPt.z += -footChZ * lateralFlare + baseOutZ * forwardEdgeArch;

        leechPt.x += footChX * lateralFlare + baseOutX * forwardEdgeArch;
        leechPt.z += footChZ * lateralFlare + baseOutZ * forwardEdgeArch;
      } else {
        // ASYMMETRICAL (A-SAIL): Long sweeping forward/windward luff round + straighter, cleaner genoa-like leech!
        const luffEnv = Math.sin(Math.PI * Math.pow(v, 0.76));
        const leechEnv = Math.sin(Math.PI * Math.pow(v, 0.90));

        // Luff projects strongly FORWARD (-Z / -footCh) and slightly WINDWARD (out of main shadow!)
        luffPt.x +=
          (-footChX * 0.42 + baseOutX * 0.30 + wind * 0.48) * sp.luffRound * luffEnv * pressureFill;
        luffPt.z +=
          (-footChZ * 0.62 + baseOutZ * 0.38) * sp.luffRound * luffEnv * pressureFill;

        // Leech stays much straighter and cleaner (exits aft like a reaching genoa!)
        leechPt.x += (footChX * 0.16 + baseOutX * 0.22) * sp.luffRound * leechEnv * pressureFill;
        leechPt.z += (footChZ * 0.16 + baseOutZ * 0.22) * sp.luffRound * leechEnv * pressureFill;
      }

      // Gentle downwind roll sway when twings are off
      const rollFactor = Math.sin(Math.PI * v) * rollShiftX;
      luffPt.x += rollFactor;
      leechPt.x += rollFactor;

      // 2. Local horizontal chord & exact outward normal at height v
      const secDx = leechPt.x - luffPt.x;
      const secDz = leechPt.z - luffPt.z;
      const chordHoriz = Math.max(0.16, Math.hypot(secDx, secDz));
      const secChX = secDx / chordHoriz;
      const secChZ = secDz / chordHoriz;
      const normX = lee * secChZ;
      const normZ = -lee * secChX;

      // 3. Derive true physical belly depth D(v) from actual cloth girth G(v) vs chord C(v)!
      // Parabolic arc-length law: G / C = 1 + (8/3) * (D / C)^2  =>  D = C * sqrt(3/8 * (G/C - 1))
      const targetGirth = girthAt(v);
      const excessRatio = Math.max(0.05, targetGirth / chordHoriz - 1);
      const rawArcDepth = chordHoriz * Math.sqrt(0.375 * excessRatio);
      // Cap camber depth ratio realistically (reacher cuts stay flatter ~0.16-0.28, runners fill ~0.34-0.46)
      const maxDepthRatio = isSym ? lerp(0.24, 0.46, clamp((smgRatio - 0.78) / 0.26, 0, 1)) : lerp(0.18, 0.38, clamp((smgRatio - 0.75) / 0.25, 0, 1));
      const baseDepth = clamp(rawArcDepth, chordHoriz * 0.10, chordHoriz * maxDepthRatio);
      // Taper depth smoothly to zero at head (v -> 1), while keeping REAL forward curve at the foot (v = 0)!
      const headTaper = Math.pow(1 - Math.pow(v, 3.2), 0.75);
      // Vertical dome crown: symmetrical runners carry slightly fuller vertical belly in upper-mid dome
      const vertDomeBoost = 1 + (isSym ? 0.24 : 0.12) * Math.sin(Math.PI * v);
      const sectionDepth = baseDepth * headTaper * vertDomeBoost * clamp(sp.fullness, 0.18, 1.15);

      // Snuffer sock compression factor: 0 below sock mouth, smoothly -> 1 inside sock above mouth
      const inSock = snufferActive ? smoothstep(sockBottomV - 0.08, sockBottomV + 0.04, v) : 0;
      const axisPt = inSock > 0.001 ? sockAxisPoint(v) : null;

      for (let iu = 0; iu <= SPIN_U; iu++) {
        const u = iu / SPIN_U; // 0 = luff (tack->head), 1 = leech (clew->head)
        const base = new THREE.Vector3().lerpVectors(luffPt, leechPt, u);

        // Cross-section shape:
        // - Symmetrical (S-sail): centered spherical dome peaking at u = 0.50!
        // - Asymmetrical (A-sail): gennaker airfoil peaking forward at u = draftPos (0.36..0.42) with flatter exit!
        const profileU = isSym
          ? Math.pow(Math.sin(Math.PI * u), 0.88)
          : evalAirfoilCamber(u, sp.draftPos);

        let outwardBelly = profileU * sectionDepth;

        // Realistic foot arch (symmetrical high arch vs lower swept asym foot)
        const footArchY =
          (isSym ? 0.65 : 0.28) * Math.sin(Math.PI * u) * Math.pow(1 - v, 2.2) * clamp(sp.fullness, 0.2, 1.0);

        // --- REALISTIC LUFF CURL & COLLAPSE MECHANICS ---
        let gravitySagY = 0;

        if (inSock < 0.85) {
          const openMask = 1 - inSock;

          // 1. Progressive Luff Curl ("edge of curl" -> "banana fold" along upper-mid luff!)
          if (sp.luffCurl > 0.03) {
            const curlZoneU = lerp(0.16, 0.34, sp.luffCurl);
            if (u < curlZoneU) {
              const uMask = Math.pow(1 - u / curlZoneU, 1.45);
              // Curl initiates in the upper-middle third (v ~ 0.55..0.82) first, then propagates down!
              const vPeak = Math.sin(Math.PI * clamp((v - 0.08) / 0.88, 0, 1));
              const vWeight = Math.pow(vPeak, 0.75) * (0.45 + 0.55 * v);
              const flutter = 0.86 + 0.14 * Math.sin(timeSec * 9.0 + v * 7.0);
              const curlDepth = sp.luffCurl * Math.max(0.55, sectionDepth * 1.15) * uMask * vWeight * flutter * openMask;
              outwardBelly -= curlDepth;
            }
          }

          // 2. Full Collapse / Deflation / Gravity Sag (hollows inward & sags downward cleanly!)
          if (sp.collapseAmount > 0.04) {
            const collMask = Math.sin(Math.PI * v) * Math.sin(Math.PI * u) * openMask;
            // Concave inward hollowing + soft organic flogging wave
            const hollow = sp.collapseAmount * sectionDepth * 0.85 * Math.pow(1 - u * 0.5, 1.2) * Math.sin(Math.PI * v);
            const flogWave =
              Math.sin(u * 7.5 - timeSec * 6.5 + v * 5.0) * 0.22 * sp.collapseAmount * collMask;
            outwardBelly = outwardBelly * (1 - sp.collapseAmount * 0.45) - hollow * 0.55 + flogWave;
            // Real gravity sag on deflated fabric
            gravitySagY = -1.25 * sp.collapseAmount * collMask;
          }

          // 3. Over-Trimmed / Choked Exit (flattens trailing 35% of sail & hooks exit slightly!)
          if (sp.overTrim > 0.05 && u > 0.62) {
            const oMask = Math.pow((u - 0.62) / 0.38, 1.4) * Math.sin(Math.PI * v) * openMask;
            outwardBelly -= sp.overTrim * sectionDepth * 0.48 * oMask;
          }
        }

        const rawX = base.x + normX * outwardBelly;
        const rawY = base.y + footArchY + gravitySagY;
        const rawZ = base.z + normZ * outwardBelly;
        let [x, y, z] = clampSpinVertexOutOfForetriangle(phys.rig, rawX, rawY, rawZ, lee, v);

        // Compress spinnaker cloth cleanly inside the Snuffer Sock above sockBottomV!
        if (axisPt && inSock > 0.001) {
          const angle = u * Math.PI * 2;
          const compressedR = 0.13;
          const sockX = axisPt.x + Math.cos(angle) * compressedR;
          const sockY = axisPt.y;
          const sockZ = axisPt.z + Math.sin(angle) * compressedR;
          x = lerp(x, sockX, inSock);
          y = lerp(y, sockY, inSock);
          z = lerp(z, sockZ, inSock);
        }

        const idx = (iv * (SPIN_U + 1) + iu) * 3;
        arr[idx] = x;
        arr[idx + 1] = y;
        arr[idx + 2] = z;
      }
    }

    pos.needsUpdate = true;
    spinGeo.computeVertexNormals();

    // Update 3D Snuffer Sock Sleeve & Rigid Mouth Bell!
    // Show neatly bunched at top when snufferSock > 0.01 (or always show compact collar when snuffer > 0)
    const showSock = sp.snufferSock > 0.01;
    sockSleeveMesh.visible = showSock;
    bellGroup.visible = showSock;
    if (showSock) {
      const topV = 0.99;
      const botV = clamp(sockBottomV, 0.03, 0.94);
      for (let i = 0; i <= SOCK_SEGMENTS; i++) {
        const f = i / SOCK_SEGMENTS;
        const sv = lerp(botV, topV, f);
        sockPts[i].copy(sockAxisPoint(sv));
      }
      const sleeveR = 0.21 + (1 - sp.snufferSock) * 0.06;
      updateTubeGeometry(
        sockSleeveMesh.geometry as THREE.BufferGeometry,
        sockPts,
        sleeveR,
        0.14,
        12
      );

      // Position & align the fiberglass snuffer mouth bell right at the bottom of the sleeve!
      const mouthPos = sockPts[0];
      const mouthNext = sockPts[1];
      const upTangent = new THREE.Vector3().subVectors(mouthNext, mouthPos).normalize();
      bellGroup.position.copy(mouthPos);
      bellGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), upTangent);
    }
  };

  const update = (state: AppState, phys: PhysicsOutput, boat: BoatSceneHandle, timeSec: number) => {
    if (state.toggles.stripes !== stripesEnabled) {
      stripesEnabled = state.toggles.stripes;
      mainMat.map = stripesEnabled ? mainTexStripes : mainTexPlain;
      genoaMat.map = stripesEnabled ? genoaTexStripes : genoaTexPlain;
      mainMat.needsUpdate = true;
      genoaMat.needsUpdate = true;
      activeSpinTexKey = ''; // Force kite texture refresh
    }

    updateMainMesh(state, phys, boat, timeSec);
    updateGenoaMesh(phys, timeSec);
    updateSpinMesh(state, phys, timeSec);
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
    sampleMain: (u, v) => sampleGrid(mainGeo, MAIN_U, MAIN_V, u, v),
    sampleGenoa: (u, v) => sampleGrid(genoaGeo, GENOA_U, GENOA_V, u, v),
    sampleSpin: (u, v) => sampleGrid(spinGeo, SPIN_U, SPIN_V, u, v),
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function createGridGeometry(segU: number, segV: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segU + 1) * (segV + 1);
  const positions = new Float32Array(vertCount * 3);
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
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Distinct procedural textures for A-sails (asymmetric swept color blocks) and S-sails (symmetric chevron/star panels),
 * always featuring crisp VERTICAL draft stripes when enabled!
 */
function createKiteTexture(cut: KiteCutSpec, withStripes: boolean): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (cut.kind === 'asym') {
    // Swept diagonal asymmetric racing color-blocking (distinct from symmetric kites!)
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, cut.colors[0]);
    grad.addColorStop(0.52, cut.colors[1]);
    grad.addColorStop(1, cut.colors[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Bold sweeping diagonal luff-to-clew accent band unique to A-sails
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, size * 0.18);
    ctx.lineTo(size, size * 0.54);
    ctx.lineTo(size, size * 0.72);
    ctx.lineTo(0, size * 0.36);
    ctx.closePath();
    ctx.fill();

    // Distinct dark luff band on A-sail (makes the longer curved luff immediately obvious!)
    ctx.fillStyle = cut.colors[0];
    ctx.fillRect(0, 0, size * 0.08, size);
  } else {
    // Classic symmetrical tri-radial / star-panel symmetrical color-blocking!
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, cut.colors[0]);
    grad.addColorStop(0.55, cut.colors[1]);
    grad.addColorStop(1, cut.colors[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Symmetrical center diamond / chevron panel unique to S-sails
    ctx.fillStyle = 'rgba(255,255,255,0.24)';
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.14);
    ctx.lineTo(size * 0.88, size * 0.52);
    ctx.lineTo(size * 0.5, size * 0.86);
    ctx.lineTo(size * 0.12, size * 0.52);
    ctx.closePath();
    ctx.fill();

    // Matching bold side panels along BOTH luff & leech (visually screaming SYMMETRY!)
    ctx.fillStyle = cut.colors[0];
    ctx.fillRect(0, 0, size * 0.06, size);
    ctx.fillRect(size * 0.94, 0, size * 0.06, size);
  }

  // Subtle ripstop horizontal seams
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 16; i++) {
    const y = (i / 16) * size;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Crisp VERTICAL draft lines in the spinnaker
  if (withStripes) {
    const vertPositions = [0.16, 0.33, 0.50, 0.67, 0.84];
    for (const u of vertPositions) {
      const x = u * size;
      ctx.fillStyle = 'rgba(255,255,255,0.86)';
      ctx.fillRect(x - 9, 0, 18, size);
      ctx.fillStyle = cut.stripeColor;
      ctx.fillRect(x - 5, 0, 10, size);
    }
    ctx.fillStyle = 'rgba(15,23,42,0.45)';
    for (const v of [0.25, 0.50, 0.75]) {
      const y = (1 - v) * size;
      for (const u of vertPositions) {
        ctx.fillRect(u * size - 20, y - 3, 40, 6);
      }
    }
  }

  // Crisp sail-code stencil badge (A1..A4 or S1..S4) in the center-upper panel
  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.beginPath();
  ctx.roundRect(size * 0.41, size * 0.36, size * 0.18, size * 0.11, 20);
  ctx.fill();
  ctx.font = '800 68px Inter, -apple-system, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(cut.id, size * 0.5, size * 0.418);
  ctx.restore();

  // Reinforced luff & leech tapes
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 12, size);
  ctx.fillRect(size - 12, 0, 12, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates crisp procedural canvas textures for Mainsail & Genoa (horizontal draft stripes + battens).
 */
function createSailTexture(kind: 'main' | 'genoa', withStripes: boolean): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = kind === 'main' ? '#f8fafc' : '#f1f5f9';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(148,163,184,0.28)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 12; i++) {
    const y = (i / 12) * size;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  if (kind === 'main') {
    const battens = [0.22, 0.44, 0.66, 0.84];
    ctx.fillStyle = 'rgba(51,65,85,0.35)';
    for (let i = 0; i < battens.length; i++) {
      const y = (1 - battens[i]) * size;
      const startX = i >= 2 ? 0 : size * 0.45;
      ctx.fillRect(startX, y - 5, size - startX, 10);
    }
  }

  if (withStripes) {
    const stripeHeights = [0.26, 0.52, 0.76];
    const stripeColor = kind === 'main' ? '#0f172a' : '#0369a1';
    for (const v of stripeHeights) {
      const y = (1 - v) * size;
      ctx.fillStyle = stripeColor;
      ctx.fillRect(0, y - 7, size, 14);

      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(size * 0.40 - 3, y - 16, 6, 32);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(size * 0.50 - 2, y - 13, 4, 26);
    }
  }

  ctx.fillStyle = 'rgba(15,23,42,0.18)';
  ctx.fillRect(0, 0, 12, size);
  ctx.fillRect(size - 10, 0, 10, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
