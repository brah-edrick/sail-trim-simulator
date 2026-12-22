import * as THREE from 'three';
import { AppState, PhysicsOutput } from '../types';

export interface EnvironmentHandle {
  update: (state: AppState, phys: PhysicsOutput, dt: number, timeSec: number) => void;
}

/**
 * Builds crisp daytime nautical sky, lighting, subtly animated ocean surface,
 * and a clear 3D Water Wind Compass Ring showing True Wind (cyan) & Apparent Wind (amber).
 */
export function createEnvironment(scene: THREE.Scene): EnvironmentHandle {
  // Bright, crisp marine sky background + subtle horizon fog
  scene.background = new THREE.Color(0xdbeafe);
  scene.fog = new THREE.FogExp2(0xdbeafe, 0.0085);

  // Soft realistic daylight lighting
  const hemiLight = new THREE.HemisphereLight(0xf0f9ff, 0x0c4a6e, 1.15);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfffbeb, 1.65);
  sunLight.position.set(18, 28, 16);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 70;
  const d = 18;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);

  // Cool sky fill light from opposite side so leeward/shaded sides of sails remain super legible
  const fillLight = new THREE.DirectionalLight(0xbae6fd, 0.72);
  fillLight.position.set(-16, 12, -14);
  scene.add(fillLight);

  // Clean stylized ocean surface with subtle moving wave grid
  const oceanGeo = new THREE.PlaneGeometry(240, 240, 72, 72);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x0369a1,
    roughness: 0.28,
    metalness: 0.18,
    transparent: true,
    opacity: 0.88,
    flatShading: false,
  });
  const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
  oceanMesh.receiveShadow = true;
  scene.add(oceanMesh);

  // Subtle translucent depth plane below so fin keel & bulb read cleanly underwater
  const deepPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshBasicMaterial({ color: 0x0c4a6e })
  );
  deepPlane.rotation.x = -Math.PI / 2;
  deepPlane.position.y = -3.8;
  scene.add(deepPlane);

  // Subtle wake foam trail behind transom (rotates with boat heading!)
  const wakeGroup = new THREE.Group();
  const wakeMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  for (const side of [-1, 1]) {
    const wakeGeo = new THREE.PlaneGeometry(0.45, 16);
    wakeGeo.rotateX(-Math.PI / 2);
    const w = new THREE.Mesh(wakeGeo, wakeMat);
    w.position.set(side * 1.15, 0.04, 13.0);
    w.rotation.y = side * -0.11;
    wakeGroup.add(w);
  }
  scene.add(wakeGroup);

  // --- 3D Water Compass Ring & Wind Arrows ---
  const compassGroup = new THREE.Group();
  compassGroup.position.y = 0.08;
  scene.add(compassGroup);

  const ringRadius = 9.2;
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius - 0.10, ringRadius + 0.10, 96),
    new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  ringMesh.rotation.x = -Math.PI / 2;
  compassGroup.add(ringMesh);

  // Degree tick marks every 15 degrees around the ring (rotates with boat heading so bow=0°!)
  const tickGroup = new THREE.Group();
  for (let deg = 0; deg < 360; deg += 15) {
    const rad = (deg * Math.PI) / 180;
    const isMajor = deg % 45 === 0;
    const tickLen = isMajor ? 0.65 : 0.30;
    const tickWidth = isMajor ? 0.09 : 0.045;
    const tick = new THREE.Mesh(
      new THREE.PlaneGeometry(tickWidth, tickLen),
      new THREE.MeshBasicMaterial({
        color: deg === 0 ? 0xf8fafc : 0xbae6fd,
        transparent: true,
        opacity: isMajor ? 0.85 : 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    tick.rotation.x = -Math.PI / 2;
    tick.rotation.z = -rad;
    const r = ringRadius + tickLen * 0.5 + 0.08;
    tick.position.set(Math.sin(rad) * r, 0.01, -Math.cos(rad) * r);
    tickGroup.add(tick);
  }
  compassGroup.add(tickGroup);

  // True Wind Arrow (Cyan) — sits on ring pointing INWARD from True Wind direction!
  const trueWindArrow = buildWindArrow(0x38bdf8, 2.75);
  compassGroup.add(trueWindArrow);

  // Apparent Wind Arrow (Amber) — slightly inside ring pointing INWARD from Apparent Wind direction!
  const apparentWindArrow = buildWindArrow(0xf59e0b, 2.05);
  compassGroup.add(apparentWindArrow);

  // Store base ocean XZ positions for fast wave animation
  const posAttr = oceanGeo.getAttribute('position') as THREE.BufferAttribute;
  const baseX = new Float32Array(posAttr.count);
  const baseZ = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    baseX[i] = posAttr.getX(i);
    baseZ[i] = posAttr.getZ(i);
  }

  let waveOffsetX = 0;
  let waveOffsetZ = 0;

  const update = (state: AppState, phys: PhysicsOutput, dt: number, timeSec: number) => {
    // Move waves backward along boat heading proportional to boat speed
    const spd = phys.boatSpeedKnots * 0.45;
    // Boat bow points along (-sin(heading), 0, -cos(heading)) when rotation.y = heading
    const heading = state.boatHeadingRad;
    waveOffsetX -= Math.sin(heading) * spd * dt;
    waveOffsetZ -= Math.cos(heading) * spd * dt;

    const waveAmp = 0.06 + (state.twsKnots / 30) * 0.14;
    const windFromX = Math.sin(state.worldWindFromRad);
    const windFromZ = -Math.cos(state.worldWindFromRad);

    for (let i = 0; i < posAttr.count; i++) {
      const wx = baseX[i] + waveOffsetX;
      const wz = baseZ[i] + waveOffsetZ;
      const proj = wx * windFromX + wz * windFromZ;
      const cross = -wx * windFromZ + wz * windFromX;
      const y =
        Math.sin(proj * 0.34 + timeSec * 1.8) * waveAmp +
        Math.cos(cross * 0.22 - timeSec * 1.2) * waveAmp * 0.45;
      posAttr.setY(i, y);
    }
    posAttr.needsUpdate = true;
    oceanGeo.computeVertexNormals();

    // Align wake & compass ticks with boat heading
    wakeGroup.rotation.y = heading;
    wakeMat.opacity = Math.min(0.42, phys.boatSpeedKnots * 0.045);

    compassGroup.visible = state.toggles.compass;
    if (compassGroup.visible) {
      tickGroup.rotation.y = heading;

      // True wind world angle: wind blows FROM worldWindFromRad
      // Remember: in our convention, boat yaw `heading` rotates bow (0,0,-1) to (-sin(h), 0, -cos(h)).
      // And in boat frame, wind FROM signedTwa is (sin(twa), 0, -cos(twa)).
      // Rotating that local vector by boat yaw `heading`:
      // worldX = sin(twa)*cos(h) - cos(twa)*sin(h) = sin(twa - h)
      // worldZ = -sin(twa)*sin(h) - cos(twa)*cos(h) = -cos(twa - h)
      // Let worldAngle = signedTwa - heading! (Let's check: when heading = 0, worldAngle = signedTwa.
      // When boat turns right/starboard by -delta heading, signedTwa decreases by delta -> worldAngle stays constant!)
      const twaRad = (state.signedTwaDeg * Math.PI) / 180;
      const awaRad = (phys.signedAwaDeg * Math.PI) / 180;
      const worldTrueFrom = twaRad - heading;
      const worldAppFrom = awaRad - heading;

      positionArrowOnRing(trueWindArrow, worldTrueFrom, ringRadius + 1.55);
      positionArrowOnRing(apparentWindArrow, worldAppFrom, ringRadius - 0.85);
    }
  };

  return { update };
}

function buildWindArrow(colorHex: number, length: number): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });

  // Shaft + arrowhead pointing toward +Z (inward toward boat when placed at -Z)
  const shaftLen = length * 0.68;
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, shaftLen), mat);
  shaft.position.z = -length * 0.16;
  g.add(shaft);

  const head = new THREE.Mesh(new THREE.ConeGeometry(0.38, length * 0.38, 4), mat);
  head.rotation.x = Math.PI / 2;
  head.rotation.y = Math.PI / 4;
  head.scale.set(1, 1, 0.16);
  head.position.z = length * 0.34;
  g.add(head);

  return g;
}

function positionArrowOnRing(arrow: THREE.Group, worldFromAngle: number, radius: number) {
  // Position at angle worldFromAngle (x = sin(a)*r, z = -cos(a)*r), pointing INWARD toward origin
  const x = Math.sin(worldFromAngle) * radius;
  const z = -Math.cos(worldFromAngle) * radius;
  arrow.position.set(x, 0.08, z);
  arrow.lookAt(0, 0.08, 0);
}
