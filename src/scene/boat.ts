import * as THREE from 'three';
import { BOAT_DIMS, getForestayPoint, getMastPoint } from '../physics';
import { PhysicsOutput } from '../types';

export interface BoatSceneHandle {
  root: THREE.Group;
  hullGroup: THREE.Group; // Heeled & pitched boat body + rig + sails container
  update: (phys: PhysicsOutput, darkMode?: boolean) => void;
  getBoomPoint: (t: number) => THREE.Vector3;
  getGooseneckPos: () => THREE.Vector3;
}

const MAST_SEGMENTS = 56;
const MAST_RADIAL = 20;
const STAY_SEGMENTS = 36;
const STAY_RADIAL = 12;

export function createBoatScene(): BoatSceneHandle {
  const root = new THREE.Group();
  const hullGroup = new THREE.Group();
  root.add(hullGroup);

  // --- Materials (clean, high-contrast, easy to read) ---
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.32,
    metalness: 0.08,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3ec,
    roughness: 0.65,
    metalness: 0.05,
  });
  const cockpitMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.72,
    metalness: 0.04,
  });
  const bootStripeMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.4,
    metalness: 0.15,
  });
  const keelMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.45,
    metalness: 0.25,
  });
  const sparMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.35,
    metalness: 0.55,
  });
  const alloyMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.32,
    metalness: 0.7,
  });
  const trackMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.4,
    metalness: 0.6,
  });
  const hardwareAccentMat = new THREE.MeshStandardMaterial({
    color: 0x0284c7,
    roughness: 0.35,
    metalness: 0.4,
  });
  const wireMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.3,
    metalness: 0.8,
  });
  const bowspritMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.28,
    metalness: 0.45,
  });
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.3,
    metalness: 0.5,
  });

  // 1. Clean Sculpted Sloop Hull & Deck
  buildCleanHull(hullGroup, hullMat, deckMat, cockpitMat, bootStripeMat, keelMat, alloyMat);

  // Rudder (NACA-0012 hydrofoil blade that rotates cleanly during maneuvers)
  const rudderPivot = new THREE.Group();
  rudderPivot.position.set(0, -0.05, 4.72);
  const rudderGeo = createHydrofoilBladeGeometry(0.54, 0.34, 1.48, 0.14, 24, 10);
  const rudderMesh = new THREE.Mesh(rudderGeo, keelMat);
  rudderMesh.position.set(0, -0.68, 0.14);
  rudderPivot.add(rudderMesh);
  hullGroup.add(rudderPivot);

  // 2. Retractable Carbon Bowsprit
  const bowspritGroup = new THREE.Group();
  const spritTube = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.068, BOAT_DIMS.bowspritLength + 0.65, 28),
    bowspritMat
  );
  spritTube.rotation.x = Math.PI / 2;
  spritTube.position.set(0, BOAT_DIMS.forestayDeckY + 0.05, BOAT_DIMS.forestayDeckZ - BOAT_DIMS.bowspritLength * 0.5 + 0.3);
  bowspritGroup.add(spritTube);

  const spritTipRing = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.018, 16, 36), hardwareAccentMat);
  spritTipRing.position.set(0, BOAT_DIMS.forestayDeckY + 0.07, BOAT_DIMS.forestayDeckZ - BOAT_DIMS.bowspritLength);
  bowspritGroup.add(spritTipRing);
  hullGroup.add(bowspritGroup);

  // 3. Deck Tracks (Traveler & Port/Starboard Jib Tracks)
  const travelerTrack = new THREE.Mesh(
    new THREE.BoxGeometry(BOAT_DIMS.travelerHalfSpan * 2 + 0.16, 0.06, 0.08),
    trackMat
  );
  travelerTrack.position.set(0, BOAT_DIMS.travelerY, BOAT_DIMS.travelerZ);
  hullGroup.add(travelerTrack);

  const travelerCar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.14), hardwareAccentMat);
  travelerCar.position.set(0, BOAT_DIMS.travelerY + 0.05, BOAT_DIMS.travelerZ);
  hullGroup.add(travelerCar);

  const jibTrackLen = BOAT_DIMS.jibTrackAftZ - BOAT_DIMS.jibTrackFwdZ;
  const jibTrackMidZ = (BOAT_DIMS.jibTrackFwdZ + BOAT_DIMS.jibTrackAftZ) * 0.5;
  for (const side of [-1, 1]) {
    const track = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, jibTrackLen), trackMat);
    track.position.set(side * BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY, jibTrackMidZ);
    hullGroup.add(track);
  }
  const jibCarPort = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.20), hardwareAccentMat);
  const jibCarStbd = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.20), hardwareAccentMat);
  hullGroup.add(jibCarPort, jibCarStbd);

  // 4. Dynamic Bending Mast (updated cylinder segments / tube)
  const mastCurvePoints = Array.from({ length: MAST_SEGMENTS + 1 }, () => new THREE.Vector3());
  const mastMesh = new THREE.Mesh(
    createTubeAlongPoints(mastCurvePoints, 0.085, 0.052, MAST_RADIAL),
    sparMat
  );
  mastMesh.castShadow = true;
  hullGroup.add(mastMesh);

  // 2 Pairs of Swept Spreaders (follow bent mast & match BOAT_DIMS.spreaders!)
  const spreaderMeshes: THREE.Mesh[] = [];
  for (const spec of BOAT_DIMS.spreaders) {
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.032, spec.span, 20), alloyMat);
      m.userData = { t: spec.t, side, span: spec.span, sweep: spec.sweep, yLift: spec.yLift };
      hullGroup.add(m);
      spreaderMeshes.push(m);
    }
  }

  // Masthead Windex (points into Apparent Wind!)
  const windexGroup = new THREE.Group();
  const windexStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.42, 12), alloyMat);
  windexStem.position.y = 0.21;
  windexGroup.add(windexStem);
  const windexVane = new THREE.Group();
  windexVane.position.y = 0.42;
  const arrowRod = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.68, 12), new THREE.MeshStandardMaterial({ color: 0xf43f5e }));
  arrowRod.rotation.x = Math.PI / 2;
  windexVane.add(arrowRod);
  const arrowTip = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.16, 16), new THREE.MeshStandardMaterial({ color: 0xf43f5e }));
  arrowTip.rotation.x = -Math.PI / 2;
  arrowTip.position.z = -0.34;
  windexVane.add(arrowTip);
  windexGroup.add(windexVane);
  hullGroup.add(windexGroup);

  // 5. Standing Rigging: Forestay (curved with sag), Shrouds (Port/Stbd), Backstay
  const forestayPoints = Array.from({ length: STAY_SEGMENTS + 1 }, () => new THREE.Vector3());
  const forestayMesh = new THREE.Mesh(createUniformTube(forestayPoints, 0.016, STAY_RADIAL), wireMat);
  hullGroup.add(forestayMesh);

  // Hound collar ring on mast showing clearly where forestay attaches (Fractional vs Masthead!)
  const houndCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.12, 28), hardwareAccentMat);
  hullGroup.add(houndCollar);

  // Genoa Roller Furler Drum at base of forestay
  const furlerDrumGroup = new THREE.Group();
  const drumCore = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.16, 36), sparMat);
  const drumFlangeTop = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.025, 36), alloyMat);
  drumFlangeTop.position.y = 0.085;
  const drumFlangeBot = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.025, 36), alloyMat);
  drumFlangeBot.position.y = -0.085;
  furlerDrumGroup.add(drumCore, drumFlangeTop, drumFlangeBot);
  furlerDrumGroup.position.set(0, BOAT_DIMS.forestayDeckY + 0.11, BOAT_DIMS.forestayDeckZ);
  hullGroup.add(furlerDrumGroup);

  const shroudLines: { mesh: THREE.Mesh; side: number; upper: boolean }[] = [];
  for (const side of [-1, 1]) {
    const capMesh = new THREE.Mesh(
      createUniformTube([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], 0.013, STAY_RADIAL),
      wireMat
    );
    hullGroup.add(capMesh);
    shroudLines.push({ mesh: capMesh, side, upper: true });

    const lowMesh = new THREE.Mesh(
      createUniformTube([new THREE.Vector3(), new THREE.Vector3()], 0.012, STAY_RADIAL),
      wireMat
    );
    hullGroup.add(lowMesh);
    shroudLines.push({ mesh: lowMesh, side, upper: false });
  }

  // 6. Boom (sleek oval-section racing spar pivoting from gooseneck on bent mast)
  const boomGeo = new THREE.CylinderGeometry(0.08, 0.08, BOAT_DIMS.boomLength, 24, 12);
  boomGeo.rotateX(Math.PI / 2);
  boomGeo.scale(0.68, 1.0, 1.0);
  const boomMesh = new THREE.Mesh(boomGeo, sparMat);
  boomMesh.castShadow = true;
  hullGroup.add(boomMesh);

  // 7. Fixed-Length Spinnaker Pole & Fixed-Length Whisker Pole (never stretched/scaled!)
  const spinPoleMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.042, BOAT_DIMS.poleLength, 24, 8),
    poleMat
  );
  spinPoleMesh.castShadow = true;
  hullGroup.add(spinPoleMesh);

  const whiskerPoleMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.034, 0.034, BOAT_DIMS.whiskerPoleLength, 24, 8),
    alloyMat
  );
  whiskerPoleMesh.castShadow = true;
  hullGroup.add(whiskerPoleMesh);

  const poleTipRing = new THREE.Mesh(new THREE.SphereGeometry(0.068, 20, 20), hardwareAccentMat);
  hullGroup.add(poleTipRing);

  const poleCarMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.18, 0.16), hardwareAccentMat);
  hullGroup.add(poleCarMesh);

  // Cached gooseneck & boom end for external queries
  const gooseneckVec = new THREE.Vector3(0, 2.25, BOAT_DIMS.mastBaseZ);
  const boomEndVec = new THREE.Vector3(0, 2.25, BOAT_DIMS.mastBaseZ + BOAT_DIMS.boomLength);

  // Pre-allocated scratch vectors for zero-GC per-frame updates
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpChainplate = new THREE.Vector3();
  const tmpShroudTop = new THREE.Vector3();
  const tmpBoomMid = new THREE.Vector3();
  const tmpBoomZ = new THREE.Vector3();
  const tmpBoomX = new THREE.Vector3();
  const tmpBoomY = new THREE.Vector3();
  const tmpBoomBasis = new THREE.Matrix4();
  const localUp = new THREE.Vector3(0, 1, 0);
  const spreaderTips: Record<string, THREE.Vector3> = {
    '-1_0.34': new THREE.Vector3(),
    '1_0.34': new THREE.Vector3(),
    '-1_0.65': new THREE.Vector3(),
    '1_0.65': new THREE.Vector3(),
  };
  const shroudPts4: THREE.Vector3[] = [tmpChainplate, tmpA, tmpB, tmpShroudTop];
  const shroudPts2: THREE.Vector3[] = [tmpChainplate, tmpShroudTop];
  let lastDarkMode: boolean | null = null;

  const update = (phys: PhysicsOutput, darkMode = false) => {
    // Switch boat materials cleanly between crisp daylight white and high-contrast dark carbon!
    if (darkMode !== lastDarkMode) {
      lastDarkMode = darkMode;
      hullMat.color.setHex(darkMode ? 0x1e293b : 0xf1f5f9);
      hullMat.roughness = darkMode ? 0.28 : 0.32;
      hullMat.metalness = darkMode ? 0.22 : 0.08;

      deckMat.color.setHex(darkMode ? 0x2c3b52 : 0xdbe3ec);
      deckMat.roughness = darkMode ? 0.56 : 0.65;

      cockpitMat.color.setHex(darkMode ? 0x141e30 : 0xcbd5e1);
      // Luminous cyan sheer/boot stripe makes the dark hull silhouette pop crisply against dark water!
      bootStripeMat.color.setHex(darkMode ? 0x38bdf8 : 0x0f172a);
      bootStripeMat.emissive.setHex(darkMode ? 0x0284c7 : 0x000000);
      bootStripeMat.emissiveIntensity = darkMode ? 0.45 : 0.0;

      keelMat.color.setHex(darkMode ? 0x0b1220 : 0x1e293b);
      sparMat.color.setHex(darkMode ? 0x111827 : 0x1e293b);
      sparMat.metalness = darkMode ? 0.68 : 0.55;
      alloyMat.color.setHex(darkMode ? 0xcbd5e1 : 0x94a3b8);
      trackMat.color.setHex(darkMode ? 0x475569 : 0x334155);
      hardwareAccentMat.color.setHex(darkMode ? 0x38bdf8 : 0x0284c7);
      hardwareAccentMat.emissive.setHex(darkMode ? 0x0ea5e9 : 0x000000);
      hardwareAccentMat.emissiveIntensity = darkMode ? 0.40 : 0.0;
      wireMat.color.setHex(darkMode ? 0x94a3b8 : 0x64748b);
      bowspritMat.color.setHex(darkMode ? 0x1e293b : 0x0f172a);
      poleMat.color.setHex(darkMode ? 0x64748b : 0xe2e8f0);
    }

    // Boat heel & pitch
    hullGroup.rotation.z = phys.heelRad;
    hullGroup.rotation.x = phys.pitchRad;
    rudderPivot.rotation.y = phys.rudderAngleRad;

    // Bowsprit visibility & extension
    bowspritGroup.visible = phys.rig.bowspritOut > 0.05;

    // Update bent & raked mast geometry in-place
    for (let i = 0; i <= MAST_SEGMENTS; i++) {
      const t = i / MAST_SEGMENTS;
      const p = getMastPoint(phys.rig, t);
      mastCurvePoints[i].set(p[0], p[1], p[2]);
    }
    updateTubeGeometry(mastMesh.geometry as THREE.BufferGeometry, mastCurvePoints, 0.085, 0.052, MAST_RADIAL);

    // Hound collar at forestay attachment
    const houndPt = getMastPoint(phys.rig, phys.rig.forestayMastT);
    houndCollar.position.set(houndPt[0], houndPt[1], houndPt[2]);

    // Windex at masthead
    const headPt = getMastPoint(phys.rig, 1.0);
    windexGroup.position.set(headPt[0], headPt[1], headPt[2]);
    // Point arrow tip (-Z) into Apparent Wind!
    // In boat frame, wind comes FROM (sin(awa), 0, -cos(awa)).
    // Rotating (0,0,-1) around Y by yaw gives (-sin(yaw), 0, -cos(yaw)), so yaw = -signedAwaRad!
    windexVane.rotation.y = -(phys.signedAwaDeg * Math.PI) / 180;

    // Update spreaders
    for (const sp of spreaderMeshes) {
      const { t, side, span, sweep, yLift } = sp.userData as {
        t: number;
        side: number;
        span: number;
        sweep: number;
        yLift: number;
      };
      const rootP = getMastPoint(phys.rig, t);
      tmpA.set(rootP[0], rootP[1], rootP[2]);
      const tip = spreaderTips[`${side}_${t}`];
      tip.set(rootP[0] + side * span, rootP[1] + yLift, rootP[2] + sweep);
      positionCylinderBetween(sp, tmpA, tip);
    }

    // Update shrouds (cap shroud runs chainplate -> lower tip -> upper tip -> hound/masthead)
    for (const s of shroudLines) {
      tmpChainplate.set(
        s.side * BOAT_DIMS.shroudChainplateX,
        BOAT_DIMS.shroudChainplateY,
        BOAT_DIMS.mastBaseZ + BOAT_DIMS.shroudChainplateZOffset
      );
      if (s.upper) {
        const topP = getMastPoint(phys.rig, Math.min(0.97, phys.rig.forestayMastT + 0.02));
        tmpShroudTop.set(topP[0], topP[1], topP[2]);
        shroudPts4[1] = spreaderTips[`${s.side}_0.34`];
        shroudPts4[2] = spreaderTips[`${s.side}_0.65`];
        updateTubeGeometry(
          s.mesh.geometry as THREE.BufferGeometry,
          shroudPts4,
          0.013,
          0.013,
          STAY_RADIAL
        );
      } else {
        const lowerRoot = getMastPoint(phys.rig, 0.34);
        tmpShroudTop.set(lowerRoot[0], lowerRoot[1], lowerRoot[2]);
        updateTubeGeometry(
          s.mesh.geometry as THREE.BufferGeometry,
          shroudPts2,
          0.012,
          0.012,
          STAY_RADIAL
        );
      }
    }

    // Update Forestay (with dynamic sag!)
    for (let i = 0; i <= STAY_SEGMENTS; i++) {
      const t = i / STAY_SEGMENTS;
      const p = getForestayPoint(phys.rig, t, phys.leewardSign);
      forestayPoints[i].set(p[0], p[1], p[2]);
    }
    updateTubeGeometry(forestayMesh.geometry as THREE.BufferGeometry, forestayPoints, 0.016, 0.016, STAY_RADIAL);

    // Update Boom
    const gn = getMastPoint(phys.rig, BOAT_DIMS.gooseneckT);
    gooseneckVec.set(gn[0], gn[1], gn[2]);
    const cosPitch = Math.cos(phys.main.boomPitchRad);
    const sinPitch = Math.sin(phys.main.boomPitchRad);
    const sinYaw = Math.sin(phys.main.boomAngleRad);
    const cosYaw = Math.cos(phys.main.boomAngleRad);
    boomEndVec.set(
      gooseneckVec.x + sinYaw * cosPitch * BOAT_DIMS.boomLength,
      gooseneckVec.y + sinPitch * BOAT_DIMS.boomLength,
      gooseneckVec.z + cosYaw * cosPitch * BOAT_DIMS.boomLength
    );

    tmpBoomMid.lerpVectors(gooseneckVec, boomEndVec, 0.5);
    boomMesh.position.copy(tmpBoomMid);
    // Orient boom strictly in hullGroup-local space (never world-space lookAt!)
    tmpBoomZ.subVectors(boomEndVec, gooseneckVec).normalize();
    tmpBoomX.crossVectors(localUp, tmpBoomZ).normalize();
    tmpBoomY.crossVectors(tmpBoomZ, tmpBoomX).normalize();
    tmpBoomBasis.makeBasis(tmpBoomX, tmpBoomY, tmpBoomZ);
    boomMesh.quaternion.setFromRotationMatrix(tmpBoomBasis);

    // Update Traveler Car
    travelerCar.position.set(phys.main.travelerX, BOAT_DIMS.travelerY + 0.06, BOAT_DIMS.travelerZ);

    // Update Jib Cars (mirror active car Z on both tracks)
    const carZ = phys.genoa.carLocal[2];
    jibCarPort.position.set(-BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.05, carZ);
    jibCarStbd.position.set(BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.05, carZ);

    // Update Fixed-Length Spinnaker Pole OR Fixed-Length Whisker Pole (scale stays strictly 1,1,1!)
    const showWhiskerPole = !phys.rig.polePresent && phys.genoa.wingOnWingActive;
    spinPoleMesh.visible = phys.rig.polePresent;
    whiskerPoleMesh.visible = showWhiskerPole;
    poleTipRing.visible = phys.rig.polePresent || showWhiskerPole;
    poleCarMesh.visible = phys.rig.polePresent || showWhiskerPole;

    if (phys.rig.polePresent) {
      const mastPoleT = (phys.rig.poleInboardY - phys.rig.mastBaseY) / phys.rig.mastHeight;
      const inboardP = getMastPoint(phys.rig, mastPoleT);
      tmpA.set(inboardP[0], inboardP[1], inboardP[2] - 0.08);
      tmpB.set(phys.rig.poleTipLocal[0], phys.rig.poleTipLocal[1], phys.rig.poleTipLocal[2]);
      orientFixedLengthCylinder(spinPoleMesh, tmpA, tmpB);
      poleTipRing.position.copy(tmpB);
      poleCarMesh.position.copy(tmpA);
    } else if (showWhiskerPole) {
      tmpA.set(
        phys.genoa.whiskerInboardLocal[0],
        phys.genoa.whiskerInboardLocal[1],
        phys.genoa.whiskerInboardLocal[2]
      );
      tmpB.set(phys.genoa.clewLocal[0], phys.genoa.clewLocal[1], phys.genoa.clewLocal[2]);
      orientFixedLengthCylinder(whiskerPoleMesh, tmpA, tmpB);
      poleTipRing.position.copy(tmpB);
      poleCarMesh.position.copy(tmpA);
    }
  };

  const getBoomPoint = (t: number): THREE.Vector3 => {
    return gooseneckVec.clone().lerp(boomEndVec, t);
  };

  const getGooseneckPos = (): THREE.Vector3 => gooseneckVec.clone();

  return { root, hullGroup, update, getBoomPoint, getGooseneckPos };
}

/**
 * Build a crisp, clean, easy-to-read modern sloop hull + deck + cockpit + keel.
 */
function buildCleanHull(
  parent: THREE.Group,
  hullMat: THREE.Material,
  deckMat: THREE.Material,
  cockpitMat: THREE.Material,
  bootStripeMat: THREE.Material,
  keelMat: THREE.Material,
  alloyMat: THREE.Material
) {
  // High-resolution parametric lofted hull from bow (-5.65) to stern (+5.45) (>4.5x polygons!)
  const zStations = 64;
  const crossStations = 28; // half-profile mirrored left/right

  const halfBeamAt = (u: number): number => {
    // u = 0 at bow, u = 1 at stern
    if (u <= 0) return 0.01;
    const bowCurve = Math.pow(Math.sin(Math.min(1, u * 1.48) * (Math.PI / 2)), 0.78);
    const sternTaper = u > 0.65 ? 1 - 0.22 * Math.pow((u - 0.65) / 0.35, 1.4) : 1;
    return BOAT_DIMS.maxBeamHalf * bowCurve * sternTaper;
  };

  const sheerYAt = (u: number): number => {
    return 1.28 - 0.28 * Math.sin(u * Math.PI * 0.78) - (u > 0.7 ? (u - 0.7) * 0.14 : 0);
  };

  const keelYAt = (u: number): number => {
    // Plumb bow drops cleanly to -0.54 canoe body draft, rising cleanly toward stern transom
    if (u < 0.08) return -0.50 * (u / 0.08);
    return -0.54 + 0.48 * Math.pow(Math.max(0, (u - 0.50) / 0.50), 1.45);
  };

  const hullSectionPoint = (u: number, s: number): [number, number] => {
    // s in [-1, +1]: -1 = port sheer, 0 = keel centerline, +1 = stbd sheer
    const hb = halfBeamAt(u);
    const sy = sheerYAt(u);
    const ky = keelYAt(u);
    const absS = Math.abs(s);
    const sign = s < 0 ? -1 : 1;
    const x = sign * hb * Math.pow(absS, 0.72);
    const y = ky + (sy - ky) * Math.pow(absS, 1.55);
    return [x, y];
  };

  // Build hull outer shell (port + starboard)
  const positions: number[] = [];
  const indices: number[] = [];
  const totalRingPts = crossStations * 2 + 1; // from port sheer -> keel -> stbd sheer

  for (let iz = 0; iz <= zStations; iz++) {
    const u = iz / zStations;
    const z = BOAT_DIMS.bowZ + u * (BOAT_DIMS.sternZ - BOAT_DIMS.bowZ);

    for (let ic = 0; ic < totalRingPts; ic++) {
      const s = (ic / (totalRingPts - 1)) * 2 - 1;
      const [x, y] = hullSectionPoint(u, s);
      positions.push(x, y, z);
    }
  }

  for (let iz = 0; iz < zStations; iz++) {
    for (let ic = 0; ic < totalRingPts - 1; ic++) {
      const a = iz * totalRingPts + ic;
      const b = (iz + 1) * totalRingPts + ic;
      const c = (iz + 1) * totalRingPts + ic + 1;
      const d = iz * totalRingPts + ic + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const hullGeo = new THREE.BufferGeometry();
  hullGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  hullGeo.setIndex(indices);
  hullGeo.computeVertexNormals();
  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  parent.add(hullMesh);

  // Smooth parabolic cambered deck cap matching exact sheerline (9 cross-stations -> zero centerline ridge!)
  const deckCross = 8; // 9 points from port sheer (-1) to stbd sheer (+1)
  const deckPos: number[] = [];
  const deckIdx: number[] = [];
  for (let iz = 0; iz <= zStations; iz++) {
    const u = iz / zStations;
    const z = BOAT_DIMS.bowZ + u * (BOAT_DIMS.sternZ - BOAT_DIMS.bowZ);
    const hb = halfBeamAt(u);
    const sy = sheerYAt(u);
    for (let ic = 0; ic <= deckCross; ic++) {
      const s = (ic / deckCross) * 2 - 1; // -1..+1
      const camber = 0.085 * (1 - s * s);
      deckPos.push(s * hb, sy + camber, z);
    }
  }
  const deckRowPts = deckCross + 1;
  for (let iz = 0; iz < zStations; iz++) {
    const row = iz * deckRowPts;
    const next = (iz + 1) * deckRowPts;
    for (let ic = 0; ic < deckCross; ic++) {
      deckIdx.push(row + ic, next + ic, row + ic + 1);
      deckIdx.push(row + ic + 1, next + ic, next + ic + 1);
    }
  }
  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();
  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.receiveShadow = true;
  parent.add(deckMesh);

  // Watertight Transom Cap using the EXACT stern hull section vertices (zero gaps!)
  const sternSY = sheerYAt(1);
  const transomPos: number[] = [0, sternSY + 0.08, BOAT_DIMS.sternZ]; // center-top vertex 0
  const transomIdx: number[] = [];
  for (let ic = 0; ic < totalRingPts; ic++) {
    const s = (ic / (totalRingPts - 1)) * 2 - 1;
    const [x, y] = hullSectionPoint(1, s);
    transomPos.push(x, y, BOAT_DIMS.sternZ);
  }
  // Outward normal at stern is +Z: as ic increases from port (-X) -> keel -> stbd (+X),
  // triangle (0, ic+1, ic+2) winds CCW when viewed from +Z!
  for (let ic = 0; ic < totalRingPts - 1; ic++) {
    transomIdx.push(0, ic + 1, ic + 2);
  }
  const transomGeo = new THREE.BufferGeometry();
  transomGeo.setAttribute('position', new THREE.Float32BufferAttribute(transomPos, 3));
  transomGeo.setIndex(transomIdx);
  transomGeo.computeVertexNormals();
  const transomMesh = new THREE.Mesh(transomGeo, hullMat);
  transomMesh.castShadow = true;
  transomMesh.receiveShadow = true;
  parent.add(transomMesh);

  // Watertight Bow Stem Cap (closes the narrow 0.02m plumb bow edge cleanly)
  const bowSY = sheerYAt(0);
  const bowPos: number[] = [0, bowSY + 0.08, BOAT_DIMS.bowZ];
  const bowIdx: number[] = [];
  for (let ic = 0; ic < totalRingPts; ic++) {
    const s = (ic / (totalRingPts - 1)) * 2 - 1;
    const [x, y] = hullSectionPoint(0, s);
    bowPos.push(x, y, BOAT_DIMS.bowZ);
  }
  for (let ic = 0; ic < totalRingPts - 1; ic++) {
    bowIdx.push(0, ic + 2, ic + 1);
  }
  const bowGeo = new THREE.BufferGeometry();
  bowGeo.setAttribute('position', new THREE.Float32BufferAttribute(bowPos, 3));
  bowGeo.setIndex(bowIdx);
  bowGeo.computeVertexNormals();
  parent.add(new THREE.Mesh(bowGeo, hullMat));

  // Crisp Boot Stripe hugging the exact hull surface near the waterline
  const stripePtsPort: THREE.Vector3[] = [];
  const stripePtsStbd: THREE.Vector3[] = [];
  for (let iz = 0; iz <= zStations; iz++) {
    const u = iz / zStations;
    const z = BOAT_DIMS.bowZ + u * (BOAT_DIMS.sternZ - BOAT_DIMS.bowZ);
    const sy = sheerYAt(u);
    const ky = keelYAt(u);
    const stripeY = Math.max(ky + 0.08, 0.22);
    const frac = Math.max(0, Math.min(1, (stripeY - ky) / Math.max(0.01, sy - ky)));
    const absS = Math.pow(frac, 1 / 1.55);
    const [px, py] = hullSectionPoint(u, -absS);
    const [sx, syPt] = hullSectionPoint(u, absS);
    stripePtsPort.push(new THREE.Vector3(px - 0.012, py, z));
    stripePtsStbd.push(new THREE.Vector3(sx + 0.012, syPt, z));
  }
  parent.add(new THREE.Mesh(createUniformTube(stripePtsPort, 0.04, 12), bootStripeMat));
  parent.add(new THREE.Mesh(createUniformTube(stripePtsStbd, 0.04, 12), bootStripeMat));

  // Sculpted Low-Profile Coachroof smoothly blending forward into the foredeck
  buildSmoothCoachroof(parent, hullMat, sheerYAt);

  // Clean Cockpit Coamings & Floor Accent
  const cockpitFloor = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.05, 3.65), cockpitMat);
  cockpitFloor.position.set(0, 1.07, 3.25);
  parent.add(cockpitFloor);

  for (const side of [-1, 1]) {
    const coaming = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 3.55), hullMat);
    coaming.position.set(side * 1.12, 1.14, 3.22);
    parent.add(coaming);

    // Primary Winches (clean visual reference for sheets!)
    const winch = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 28), alloyMat);
    winch.position.set(side * 1.18, 1.32, 2.35);
    parent.add(winch);

    // Secondary Spinnaker Winches
    const spinWinch = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.16, 28), alloyMat);
    spinWinch.position.set(side * 1.15, 1.31, 3.45);
    parent.add(spinWinch);
  }

  // Helm Pedestal & High-Detail Spoked Wheel
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.72, 24), hullMat);
  pedestal.position.set(0, 1.42, 4.18);
  parent.add(pedestal);

  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.025, 16, 48), alloyMat);
  wheel.position.set(0, 1.68, 4.25);
  parent.add(wheel);

  const wheelHub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.08, 20), alloyMat);
  wheelHub.rotation.x = Math.PI / 2;
  wheelHub.position.set(0, 1.68, 4.25);
  parent.add(wheelHub);

  for (let sp = 0; sp < 6; sp++) {
    const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.90, 10), alloyMat);
    spoke.position.set(0, 1.68, 4.25);
    spoke.rotation.z = (sp / 6) * Math.PI;
    parent.add(spoke);
  }

  // Hydrofoil Fin Keel & Streamlined Torpedo Bulb (visible through clear water!)
  const keelFin = new THREE.Mesh(createHydrofoilBladeGeometry(1.25, 0.95, 2.15, 0.13, 24, 10), keelMat);
  keelFin.position.set(0, -1.55, -0.12);
  parent.add(keelFin);

  const bulb = new THREE.Mesh(createTorpedoBulbGeometry(2.05, 0.25, 28, 28), keelMat);
  bulb.position.set(0, -2.55, -0.15);
  parent.add(bulb);
}

/**
 * Lofted symmetrical NACA-00xx hydrofoil blade (used for fin keel and spade rudder).
 */
function createHydrofoilBladeGeometry(
  rootChord: number,
  tipChord: number,
  span: number,
  thicknessRatio: number,
  profileSegs: number,
  spanSegs: number
): THREE.BufferGeometry {
  const ringPts = profileSegs * 2 + 1; // TE -> port side -> LE -> stbd side -> TE
  const positions: number[] = [];
  const indices: number[] = [];

  for (let iv = 0; iv <= spanSegs; iv++) {
    const v = iv / spanSegs; // 0 = top (root), 1 = bottom (tip)
    const y = span * 0.5 - v * span;
    const chord = rootChord + (tipChord - rootChord) * v;
    const sweepZ = v * (rootChord - tipChord) * 0.35;
    for (let ip = 0; ip < ringPts; ip++) {
      const s = (ip / (ringPts - 1)) * 2 - 1; // -1..+1 (0 = leading edge)
      const c = Math.abs(s); // 0 = LE, 1 = TE
      const side = s < 0 ? -1 : 1;
      // Classic NACA 4-digit symmetric thickness distribution
      const yt =
        5 *
        thicknessRatio *
        chord *
        (0.2969 * Math.sqrt(Math.max(0, c)) - 0.126 * c - 0.3516 * c * c + 0.2843 * c * c * c - 0.1015 * c * c * c * c);
      const x = side * yt;
      const z = (c - 0.45) * chord + sweepZ;
      positions.push(x, y, z);
    }
  }

  for (let iv = 0; iv < spanSegs; iv++) {
    for (let ip = 0; ip < ringPts - 1; ip++) {
      const a = iv * ringPts + ip;
      const b = (iv + 1) * ringPts + ip;
      const c = (iv + 1) * ringPts + ip + 1;
      const d = iv * ringPts + ip + 1;
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  // Bottom tip cap
  const tipCenterIdx = positions.length / 3;
  positions.push(0, -span * 0.5, (rootChord - tipChord) * 0.35);
  const botStart = spanSegs * ringPts;
  for (let ip = 0; ip < ringPts - 1; ip++) {
    indices.push(tipCenterIdx, botStart + ip, botStart + ip + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Streamlined NACA-profile lathed lead torpedo keel bulb aligned along Z.
 */
function createTorpedoBulbGeometry(
  length: number,
  maxRadius: number,
  lengthSegs: number,
  radialSegs: number
): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs; // 0 = nose (-Z), 1 = tail (+Z)
    const rNorm =
      t <= 0 || t >= 1
        ? 0.004
        : Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.82);
    pts.push(new THREE.Vector2(maxRadius * rNorm, (t - 0.5) * length));
  }
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.rotateX(Math.PI / 2);
  geo.scale(1.12, 0.84, 1.0); // slight racing flattened-oval bulb section
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted low-profile coachroof whose forward slope blends smoothly flush into the foredeck.
 */
function buildSmoothCoachroof(
  parent: THREE.Group,
  hullMat: THREE.Material,
  sheerYAt: (u: number) => number
) {
  const zFront = -3.35;
  const zAft = 1.25;
  const stations = 56;
  const ringSegs = 16; // 17 smooth rounded-shoulder points across coachroof section
  const ringPts = ringSegs + 1;

  const smooth = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  const evalProfile = (t: number) => {
    const z = zFront + t * (zAft - zFront);
    const uHull = (z - BOAT_DIMS.bowZ) / (BOAT_DIMS.sternZ - BOAT_DIMS.bowZ);
    const baseY = sheerYAt(uHull) - 0.02; // tucked slightly below deck camber so zero seam gap
    // Height ramps smoothly from flush foredeck (t=0) up to 0.36m full coachroof height
    const height = 0.36 * smooth(t / 0.48);
    // Width tapers gently forward in a sleek modern sloop planform
    const halfW = 0.38 + 0.52 * Math.pow(Math.sin(Math.min(1, t * 1.38) * (Math.PI / 2)), 0.8);
    const crown = 0.04 + height * 0.14;
    return { z, baseY, height, halfW, crown };
  };

  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const { z, baseY, height, halfW, crown } = evalProfile(t);

    for (let j = 0; j < ringPts; j++) {
      // Smooth superellipse-like cabin profile from port base (-1) over rounded crown (0) to stbd base (+1)
      const ang = (j / ringSegs) * Math.PI; // 0 = port base, PI/2 = crown, PI = stbd base
      const c = -Math.cos(ang); // -1..+1
      const s = Math.sin(ang);  // 0..1..0
      const sign = c < 0 ? -1 : 1;
      const x = sign * halfW * Math.pow(Math.abs(c), 0.72);
      const y = baseY + (height + crown) * Math.pow(s, 0.48);
      positions.push(x, y, z);
    }
  }

  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < ringPts - 1; j++) {
      const a = i * ringPts + j;
      const b = (i + 1) * ringPts + j;
      const c = (i + 1) * ringPts + j + 1;
      const d = i * ringPts + j + 1;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  // Watertight Aft Bulkhead Cap at z = zAft (outward normal +Z)
  const aftCenterIdx = positions.length / 3;
  const aft = evalProfile(1);
  positions.push(0, aft.baseY, zAft);
  const lastRowStart = stations * ringPts;
  for (let j = 0; j < ringPts - 1; j++) {
    // From +Z looking toward -Z: port (-X) is left, crown is top, stbd (+X) is right -> CCW is (aftCenter, j+1, j)
    indices.push(aftCenterIdx, lastRowStart + j + 1, lastRowStart + j);
  }

  const cabinGeo = new THREE.BufferGeometry();
  cabinGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  cabinGeo.setIndex(indices);
  cabinGeo.computeVertexNormals();
  const cabinMesh = new THREE.Mesh(cabinGeo, hullMat);
  cabinMesh.castShadow = true;
  cabinMesh.receiveShadow = true;
  parent.add(cabinMesh);

  // Sleek tapered side portlight strips hugging the coachroof sides cleanly
  const winMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.16,
    metalness: 0.4,
    side: THREE.DoubleSide,
  });
  const winStations = 28;
  for (const side of [-1, 1]) {
    const wPos: number[] = [];
    const wIdx: number[] = [];
    for (let i = 0; i <= winStations; i++) {
      const s = i / winStations;
      const t = 0.28 + s * 0.64; // runs along mid-aft sleek coachroof side
      const { z, baseY, height, halfW } = evalProfile(t);
      const winH = Math.max(0.02, height * 0.34 * Math.sin(Math.min(1, s * 2.2) * (Math.PI / 2)));
      const yMid = baseY + height * 0.56;
      const xBot = side * (halfW * 0.97 + 0.008);
      const xTop = side * (halfW * 0.94 + 0.008);
      wPos.push(xBot, yMid - winH * 0.5, z);
      wPos.push(xTop, yMid + winH * 0.5, z);
    }
    for (let i = 0; i < winStations; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = (i + 1) * 2 + 1;
      const d = (i + 1) * 2;
      wIdx.push(a, b, d);
      wIdx.push(b, c, d);
    }
    const winGeo = new THREE.BufferGeometry();
    winGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
    winGeo.setIndex(wIdx);
    winGeo.computeVertexNormals();
    parent.add(new THREE.Mesh(winGeo, winMat));
  }
}

const _cylDir = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);
const _tubeTangent = new THREE.Vector3();
const _tubeNormal = new THREE.Vector3();
const _tubeBinormal = new THREE.Vector3();
const _tubeRef = new THREE.Vector3();

/**
 * Position a Y-aligned cylinder mesh between points a and b, scaling length to fit.
 */
function positionCylinderBetween(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) {
  _cylDir.subVectors(b, a);
  const len = _cylDir.length();
  if (len < 0.0001) return;
  mesh.position.copy(a).addScaledVector(_cylDir, 0.5);
  mesh.scale.set(1, len / (mesh.geometry as THREE.CylinderGeometry).parameters.height, 1);
  mesh.quaternion.setFromUnitVectors(_upY, _cylDir.multiplyScalar(1 / len));
}

/**
 * Orient a fixed-length Y-aligned pole mesh starting at `a` toward `b` WITHOUT altering scale.
 */
function orientFixedLengthCylinder(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) {
  _cylDir.subVectors(b, a);
  if (_cylDir.lengthSq() < 1e-8) return;
  _cylDir.normalize();
  const halfLen = (mesh.geometry as THREE.CylinderGeometry).parameters.height * 0.5;
  mesh.position.copy(a).addScaledVector(_cylDir, halfLen);
  mesh.scale.set(1, 1, 1);
  mesh.quaternion.setFromUnitVectors(_upY, _cylDir);
}

/**
 * Create a tapered tubular geometry along N points that can be updated in-place every frame.
 */
function createTubeAlongPoints(
  pts: THREE.Vector3[],
  rBottom: number,
  rTop: number,
  radialSegments: number
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const n = pts.length;
  const vertCount = n * (radialSegments + 1);
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * (radialSegments + 1) + j;
      const b = (i + 1) * (radialSegments + 1) + j;
      const c = (i + 1) * (radialSegments + 1) + j + 1;
      const d = i * (radialSegments + 1) + j + 1;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  updateTubeGeometry(geo, pts, rBottom, rTop, radialSegments);
  return geo;
}

export function createUniformTube(
  pts: THREE.Vector3[],
  radius: number,
  radialSegments: number
): THREE.BufferGeometry {
  return createTubeAlongPoints(pts, radius, radius, radialSegments);
}

export function updateTubeGeometry(
  geo: THREE.BufferGeometry,
  pts: THREE.Vector3[],
  rBottom: number,
  rTop: number,
  radialSegments: number
) {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const n = pts.length;

  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0;
    const r = rBottom + (rTop - rBottom) * t;
    if (i === 0) {
      _tubeTangent.subVectors(pts[1], pts[0]);
    } else if (i === n - 1) {
      _tubeTangent.subVectors(pts[n - 1], pts[n - 2]);
    } else {
      _tubeTangent.subVectors(pts[i + 1], pts[i - 1]);
    }
    if (_tubeTangent.lengthSq() < 1e-8) _tubeTangent.set(0, 1, 0);
    else _tubeTangent.normalize();

    if (Math.abs(_tubeTangent.x) < 0.85) _tubeRef.set(1, 0, 0);
    else _tubeRef.set(0, 1, 0);

    _tubeNormal.crossVectors(_tubeTangent, _tubeRef).normalize();
    _tubeBinormal.crossVectors(_tubeTangent, _tubeNormal).normalize();

    for (let j = 0; j <= radialSegments; j++) {
      const angle = (j / radialSegments) * Math.PI * 2;
      const cos = Math.cos(angle) * r;
      const sin = Math.sin(angle) * r;
      const idx = (i * (radialSegments + 1) + j) * 3;
      arr[idx] = pts[i].x + _tubeNormal.x * cos + _tubeBinormal.x * sin;
      arr[idx + 1] = pts[i].y + _tubeNormal.y * cos + _tubeBinormal.y * sin;
      arr[idx + 2] = pts[i].z + _tubeNormal.z * cos + _tubeBinormal.z * sin;
    }
  }
  posAttr.needsUpdate = true;
  geo.computeVertexNormals();
}
