import * as THREE from 'three';
import { BOAT_DIMS, getForestayPoint, getMainClewT, getMastPoint } from '../physics';
import { AppState, CONTROL_METADATA, ControlLineId, PhysicsOutput } from '../types';
import { BoatSceneHandle, createUniformTube, updateTubeGeometry } from './boat';
import { MAIN_SIM_U, MAIN_SIM_V, SailPhysicsEngine } from '../engine/sailEngine';

export interface ControlLinesHandle {
  group: THREE.Group;
  update: (
    state: AppState,
    phys: PhysicsOutput,
    engine: SailPhysicsEngine,
    boat: BoatSceneHandle,
    timeSec: number
  ) => void;
}

interface LineVisual {
  id: ControlLineId;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  pts: THREE.Vector3[];
  baseRadius: number;
  baseColor: THREE.Color;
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
    const mesh = new THREE.Mesh(createUniformTube(pts, baseRadius, 6), mat);
    group.add(mesh);
    lines.set(id, { id, mesh, mat, pts, baseRadius, baseColor });
  };

  // Mainsail & Rig lines
  registerLine('mainSheet', 5, 0.020);
  registerLine('traveler', 3, 0.016);
  registerLine('mainCunningham', 3, 0.017);
  registerLine('mainHalyard', 4, 0.016);
  registerLine('outhaul', 3, 0.017);
  registerLine('boomVang', 3, 0.024);
  registerLine('leechLine', 8, 0.014);
  registerLine('backstay', 4, 0.019);
  registerLine('mastRake', 4, 0.022); // visual highlight along mast centerline when adjusting rake

  // Genoa lines
  registerLine('jibSheet', 6, 0.020);
  registerLine('jibCunningham', 3, 0.016);
  registerLine('jibHalyard', 4, 0.016);
  registerLine('jibCar', 3, 0.018);
  registerLine('genoaFurler', 4, 0.016);
  registerLine('inhauler', 3, 0.017);
  registerLine('outhauler', 3, 0.017);

  // Spinnaker lines
  registerLine('spinSheet', 7, 0.020);
  registerLine('spinGuy', 6, 0.020);
  registerLine('spinTackLine', 3, 0.019);
  registerLine('spinHalyard', 4, 0.017);
  registerLine('spinSnuffer', 4, 0.016);
  registerLine('spinTwingSheet', 3, 0.017);
  registerLine('spinTwingGuy', 3, 0.017);
  registerLine('poleToppingLift', 3, 0.018);
  registerLine('poleCar', 3, 0.018);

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
    updateTubeGeometry(lv.mesh.geometry as THREE.BufferGeometry, lv.pts, radius, radius, 6);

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
      BOAT_DIMS.gooseneckT + 0.25,
      BOAT_DIMS.gooseneckT + fullMainSpanT * phys.main.hoistScale - phys.main.headDrop / rig.mastHeight
    );
    const mainHead = getMastPoint(rig, reefedMainMaxT);

    const emit = (id: ControlLineId, visible: boolean, coords: [number, number, number][]) =>
      setLine(id, visible, coords, hl, showNormalLines);

    // --- MAINSAIL & RIG LINES ---
    const mainOn = phys.main.active;

    // Mainsheet: multi-purchase zig-zag between traveler car and boom
    const travCar: [number, number, number] = [phys.main.travelerX, BOAT_DIMS.travelerY + 0.08, BOAT_DIMS.travelerZ];
    emit('mainSheet', mainOn, [
      [travCar[0] - 0.04, travCar[1], travCar[2]],
      [boomSheetPt.x - 0.04, boomSheetPt.y - 0.08, boomSheetPt.z],
      [travCar[0] + 0.04, travCar[1], travCar[2]],
      [boomSheetPt.x + 0.04, boomSheetPt.y - 0.08, boomSheetPt.z],
      [travCar[0], travCar[1] + 0.02, travCar[2] + 0.35],
    ]);

    // Traveler control line across track
    emit('traveler', mainOn, [
      [-BOAT_DIMS.travelerHalfSpan, BOAT_DIMS.travelerY + 0.07, BOAT_DIMS.travelerZ],
      travCar,
      [BOAT_DIMS.travelerHalfSpan, BOAT_DIMS.travelerY + 0.07, BOAT_DIMS.travelerZ],
    ]);

    // Main Cunningham (cringle above gooseneck down to mast base)
    const cunnCringle = getMastPoint(rig, BOAT_DIMS.gooseneckT + 0.055);
    emit('mainCunningham', mainOn, [
      [cunnCringle[0] + lee * 0.06, cunnCringle[1], cunnCringle[2] + 0.14],
      [mastBase[0] + lee * 0.06, mastBase[1] + 0.18, mastBase[2] + 0.14],
      [mastBase[0] + lee * 0.12, mastBase[1] + 0.12, mastBase[2] + 0.75],
    ]);

    // Main Halyard (mast base -> masthead -> sail head)
    emit('mainHalyard', mainOn, [
      [mastBase[0] + 0.07, mastBase[1] + 0.18, mastBase[2] + 0.10],
      [mastHead[0] + 0.05, mastHead[1] - 0.06, mastHead[2] + 0.09],
      [mainHead[0], mainHead[1], mainHead[2] + 0.14],
      [mainHead[0], mainHead[1] - 0.12, mainHead[2] + 0.16],
    ]);

    // Outhaul (runs along top of boom to reefed/full clew)
    const clewPos = boat.getBoomPoint(getMainClewT(state.main.outhaul, phys.main.footScale));
    emit('outhaul', mainOn, [
      [gooseneck.x, gooseneck.y + 0.10, gooseneck.z],
      [clewPos.x, clewPos.y + 0.10, clewPos.z],
      [boomEnd.x, boomEnd.y + 0.08, boomEnd.z],
    ]);

    // Boom Vang (mast base diagonally up to boom)
    emit('boomVang', mainOn, [
      [mastBase[0], mastBase[1] + 0.14, mastBase[2] + 0.10],
      [
        (mastBase[0] + boomVangPt.x) * 0.5,
        (mastBase[1] + 0.14 + boomVangPt.y - 0.06) * 0.5,
        (mastBase[2] + 0.10 + boomVangPt.z) * 0.5,
      ],
      [boomVangPt.x, boomVangPt.y - 0.08, boomVangPt.z],
    ]);

    // Leech line traces the ACTUAL simulated trailing-edge cloth vertices of the mainsail!
    const leechPts: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      const iv = Math.round((i / 7) * MAIN_SIM_V);
      const idx3 = engine.mainSim.nodeIndex(MAIN_SIM_U, iv) * 3;
      leechPts.push([
        engine.mainSim.pos[idx3],
        engine.mainSim.pos[idx3 + 1],
        engine.mainSim.pos[idx3 + 2],
      ]);
    }
    emit('leechLine', mainOn, leechPts);

    // Backstay (always visible on the rig!)
    const splitPt: [number, number, number] = [0, 2.35, BOAT_DIMS.sternZ - 0.12];
    emit('backstay', true, [
      [mastHead[0], mastHead[1] - 0.04, mastHead[2] + 0.06],
      splitPt,
      [0.45, 1.0, BOAT_DIMS.sternZ - 0.06],
      [-0.45, 1.0, BOAT_DIMS.sternZ - 0.06],
    ]);

    // Mast Rake highlight line (only visible when user hovers/drags Mast Rake slider)
    const mastMid1 = getMastPoint(rig, 0.35);
    const mastMid2 = getMastPoint(rig, 0.70);
    emit('mastRake', hl === 'mastRake', [mastBase, mastMid1, mastMid2, mastHead]);

    // --- GENOA / HEADSAIL LINES ---
    const genoaOn = phys.genoa.active;
    const gSide = phys.genoa.sideSign; // Leeward normally, or windward when Wing-on-Wing!
    const winchPos: [number, number, number] = [gSide * 1.18, 1.32, 2.35];
    const jibHead = getForestayPoint(rig, Math.max(0.55, 0.99 - phys.genoa.headDrop / 12.2), lee);
    const jibTack = getForestayPoint(rig, 0.0, lee);
    const jibCunnPt = getForestayPoint(rig, 0.07, lee);
    const forestayTop = getMastPoint(rig, rig.forestayMastT);

    // Helper: route a sheet/guy segment cleanly OUTSIDE the forestay, shrouds, and hull/coachroof!
    const buildCollisionSafeSpan = (
      a: [number, number, number],
      b: [number, number, number],
      sideSign: number,
      clearForestay: boolean,
      samples = 3
    ): [number, number, number][] => {
      const out: [number, number, number][] = [];
      const forestayTop = getMastPoint(rig, rig.forestayMastT);
      const deckY = BOAT_DIMS.forestayDeckY;
      for (let i = 1; i <= samples; i++) {
        const f = i / (samples + 1);
        let x = a[0] + (b[0] - a[0]) * f;
        let y = a[1] + (b[1] - a[1]) * f - Math.sin(Math.PI * f) * 0.14; // subtle natural rope catenary
        let z = a[2] + (b[2] - a[2]) * f;

        // 1. Keep outside hull beam & above cabin coachroof when running along the boat side
        if (z > BOAT_DIMS.bowZ && z < BOAT_DIMS.sternZ) {
          const hullHalfW =
            z < -2.2
              ? 0.45 + Math.max(0, (z - BOAT_DIMS.bowZ) / 3.4) * 1.15
              : z < 2.2
                ? 1.72
                : 1.72 - ((z - 2.2) / 3.0) * 0.35;
          // If line is below sheer/coachroof height inside beam, push cleanly outboard around rail/shroud
          const minY = Math.abs(x) < 1.25 && z > -2.8 && z < 1.2 ? 1.88 : BOAT_DIMS.deckY + 0.16;
          if (y < minY && Math.abs(x) < hullHalfW + 0.14) {
            if (clearForestay) {
              x = sideSign * Math.max(Math.abs(x), hullHalfW + 0.18);
            } else {
              y = minY;
            }
          }
        }

        // 2. Keep outside shrouds near mast chainplate zone (z ~ -0.7..+0.4)
        if (clearForestay && z > BOAT_DIMS.mastBaseZ - 0.55 && z < BOAT_DIMS.mastBaseZ + 0.75) {
          const minShroudX = BOAT_DIMS.shroudChainplateX + 0.22;
          if (x * sideSign < minShroudX) {
            x = sideSign * minShroudX;
          }
        }

        // 3. Never slice through the forestay wire (push cleanly forward/outboard of forestay!)
        if (clearForestay && y <= forestayTop[1] && z > BOAT_DIMS.forestayDeckZ - 0.4 && z < BOAT_DIMS.mastBaseZ) {
          const stayT = Math.max(0, Math.min(1, (y - deckY) / Math.max(0.1, forestayTop[1] - deckY)));
          const stayPt = getForestayPoint(rig, stayT, lee);
          const dx = x - stayPt[0];
          const dz = z - stayPt[2];
          if (Math.hypot(dx, dz) < 0.35 || (dz > -0.15 && Math.abs(dx) < 0.75)) {
            x = sideSign * Math.max(Math.abs(x), 0.92);
          }
        }

        out.push([x, Math.max(BOAT_DIMS.deckY + 0.10, y), z]);
      }
      return out;
    };

    // Genoa sheet attaches directly to the REAL simulated cloth clew and clears cabin/shrouds!
    const liveGenoaClew = phys.genoa.furlAmount < 0.95 ? engine.telemetry.genoaClew : phys.genoa.clewLocal;
    const jibMidPts = buildCollisionSafeSpan(liveGenoaClew, phys.genoa.leadPointLocal, gSide, false, 2);
    emit('jibSheet', genoaOn, [
      liveGenoaClew,
      ...jibMidPts,
      phys.genoa.leadPointLocal,
      phys.genoa.carLocal,
      winchPos,
    ]);

    emit('jibCar', genoaOn, [
      [gSide * BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.06, BOAT_DIMS.jibTrackFwdZ],
      phys.genoa.carLocal,
      [gSide * BOAT_DIMS.jibTrackX, BOAT_DIMS.jibTrackY + 0.06, BOAT_DIMS.jibTrackAftZ],
    ]);

    emit('jibHalyard', genoaOn, [
      [mastBase[0] - 0.06, mastBase[1] + 0.18, mastBase[2] - 0.08],
      [forestayTop[0], forestayTop[1] - 0.05, forestayTop[2] - 0.08],
      jibHead,
      [jibHead[0], jibHead[1] - 0.12, jibHead[2]],
    ]);

    emit('jibCunningham', genoaOn && phys.genoa.furlAmount < 0.95, [
      jibCunnPt,
      jibTack,
      [0, BOAT_DIMS.forestayDeckY - 0.02, BOAT_DIMS.forestayDeckZ + 0.8],
    ]);

    // Genoa Furling Line (furler drum at bow -> side stanchions -> cockpit!)
    emit('genoaFurler', genoaOn, [
      [0.14, BOAT_DIMS.forestayDeckY + 0.08, BOAT_DIMS.forestayDeckZ],
      [1.42, 1.12, -2.1],
      [1.62, 1.12, 1.2],
      [1.22, 1.26, 3.1],
    ]);

    const showInhauler = genoaOn && state.genoa.useInhauler;
    emit('inhauler', showInhauler, [
      [gSide * BOAT_DIMS.inhaulerX, BOAT_DIMS.inhaulerY, BOAT_DIMS.inhaulerZ],
      phys.genoa.leadPointLocal,
      [gSide * BOAT_DIMS.inhaulerX, BOAT_DIMS.inhaulerY - 0.06, BOAT_DIMS.inhaulerZ + 0.5],
    ]);

    const showOuthauler = genoaOn && state.genoa.useOuthauler;
    emit('outhauler', showOuthauler, [
      [gSide * BOAT_DIMS.outhaulerX, BOAT_DIMS.outhaulerY, BOAT_DIMS.outhaulerZ],
      phys.genoa.leadPointLocal,
      [gSide * BOAT_DIMS.outhaulerX, BOAT_DIMS.outhaulerY, BOAT_DIMS.outhaulerZ + 0.6],
    ]);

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
    const spinHoistPt = getMastPoint(rig, rig.spinHalyardMastT);

    // Spinnaker lines attach directly to REAL simulated cloth head, tack, and clew!
    const liveSpinClew = engine.telemetry.spinClew;
    const liveSpinTack = engine.telemetry.spinTack;
    const liveSpinHead = engine.telemetry.spinHead;

    const spinSheetMid = buildCollisionSafeSpan(liveSpinClew, phys.spinnaker.sheetLeadLocal, lee, true, 3);
    emit('spinSheet', spinOn, [
      liveSpinClew,
      ...spinSheetMid,
      phys.spinnaker.sheetLeadLocal,
      spinSternLee,
      spinWinchLee,
    ]);

    const spinGuyMid = buildCollisionSafeSpan(rig.poleTipLocal, phys.spinnaker.guyLeadLocal, wind, true, 2);
    emit('spinGuy', spinOn && isPoleSpin, [
      rig.poleTipLocal,
      ...spinGuyMid,
      phys.spinnaker.guyLeadLocal,
      spinSternWind,
      spinWinchWind,
    ]);

    emit('spinTackLine', spinOn && hasTackLine, [
      [0, BOAT_DIMS.forestayDeckY + 0.05, BOAT_DIMS.forestayDeckZ + 0.65],
      phys.spinnaker.tackAnchorLocal,
      liveSpinTack,
    ]);

    emit('spinHalyard', spinOn, [
      [mastBase[0], mastBase[1] + 0.2, mastBase[2] - 0.12],
      [spinHoistPt[0], spinHoistPt[1], spinHoistPt[2] - 0.14],
      liveSpinHead,
      [liveSpinHead[0], liveSpinHead[1] - 0.1, liveSpinHead[2]],
    ]);

    // Snuffer Sock Control Line (OPTIONAL: only shown when user enables Snuffer Sock!)
    const sV = phys.spinnaker.sockBottomV;
    const mouthApprox: [number, number, number] = [
      liveSpinTack[0] + (liveSpinHead[0] - liveSpinTack[0]) * sV,
      liveSpinTack[1] + (liveSpinHead[1] - liveSpinTack[1]) * sV,
      liveSpinTack[2] + (liveSpinHead[2] - liveSpinTack[2]) * sV - 0.35,
    ];
    emit('spinSnuffer', spinOn && state.spinnaker.useSnufferSock, [
      [0, BOAT_DIMS.forestayDeckY + 0.1, BOAT_DIMS.forestayDeckZ + 0.9],
      mouthApprox,
      liveSpinHead,
      [0.18, BOAT_DIMS.forestayDeckY + 0.1, BOAT_DIMS.forestayDeckZ + 1.3],
    ]);

    emit('spinTwingSheet', spinOn, [
      [lee * BOAT_DIMS.twingDeckX, BOAT_DIMS.twingDeckY, BOAT_DIMS.twingDeckZ],
      phys.spinnaker.sheetLeadLocal,
      [lee * (BOAT_DIMS.twingDeckX - 0.35), BOAT_DIMS.twingDeckY + 0.04, BOAT_DIMS.twingDeckZ + 0.65],
    ]);

    emit('spinTwingGuy', spinOn && isPoleSpin, [
      [wind * BOAT_DIMS.twingDeckX, BOAT_DIMS.twingDeckY, BOAT_DIMS.twingDeckZ],
      phys.spinnaker.guyLeadLocal,
      [wind * (BOAT_DIMS.twingDeckX - 0.35), BOAT_DIMS.twingDeckY + 0.04, BOAT_DIMS.twingDeckZ + 0.65],
    ]);

    const topLiftExit = getMastPoint(rig, BOAT_DIMS.toppingLiftMastT);
    const poleMid: [number, number, number] = [
      rig.poleTipLocal[0] * 0.65,
      rig.poleInboardY * 0.35 + rig.poleTipLocal[1] * 0.65,
      BOAT_DIMS.mastBaseZ * 0.35 + rig.poleTipLocal[2] * 0.65,
    ];
    emit('poleToppingLift', spinOn && isPoleSpin, [
      [topLiftExit[0], topLiftExit[1], topLiftExit[2] - 0.10],
      poleMid,
      rig.poleTipLocal,
    ]);

    const trackBot = getMastPoint(rig, (BOAT_DIMS.poleTrackMinY - rig.mastBaseY) / rig.mastHeight);
    const trackMid = getMastPoint(rig, (rig.poleInboardY - rig.mastBaseY) / rig.mastHeight);
    const trackTop = getMastPoint(rig, (BOAT_DIMS.poleTrackMaxY - rig.mastBaseY) / rig.mastHeight);
    emit('poleCar', spinOn && isPoleSpin, [
      [trackBot[0], trackBot[1], trackBot[2] - 0.12],
      [trackMid[0], trackMid[1], trackMid[2] - 0.12],
      [trackTop[0], trackTop[1], trackTop[2] - 0.12],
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

  return { group, update };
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
