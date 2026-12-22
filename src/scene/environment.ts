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
  // Bright, crisp marine sky background + subtle horizon fog (switches cleanly for Dark Mode!)
  const daySkyColor = new THREE.Color(0xdbeafe);
  const darkSkyColor = new THREE.Color(0x071324);
  scene.background = daySkyColor.clone();
  const fog = new THREE.FogExp2(0xdbeafe, 0.0085);
  scene.fog = fog;

  // Soft realistic daylight lighting (dynamically re-tuned in Dark Mode for high-contrast carbon rim lighting!)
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

  // Subtle rim light for crisp Dark Mode separation on dark hull & carbon sails
  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.0);
  rimLight.position.set(14, 10, -18);
  scene.add(rimLight);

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

  // --- TWA Wind-Streak Water Overlay (direction = True Wind, streak length = TWS!) ---
  // Uses a wave-synced GLSL shader so wind lines hug the waves seamlessly with zero clipping,
  // remain fixed in world space during tacks/gybes, and scale smoothly in length & drift with TWS!
  const windLinesGeo = new THREE.PlaneGeometry(190, 190, 64, 64);
  windLinesGeo.rotateX(-Math.PI / 2);
  const windLinesUniforms = {
    uDir: { value: new THREE.Vector2(-0.707, 0.707) }, // Wind travel unit vector (XZ)
    uWindFrom: { value: new THREE.Vector2(0.707, -0.707) },
    uWaveOffset: { value: new THREE.Vector2(0, 0) },
    uWaveAmp: { value: 0.12 },
    uTime: { value: 0 },
    uDrift: { value: 0 },
    uTwsNorm: { value: 0.4 }, // 0 at 4kt -> 1 at 30kt
    uDarkMode: { value: 0 },
  };

  const windLinesMat = new THREE.ShaderMaterial({
    uniforms: windLinesUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform vec2 uWindFrom;
      uniform vec2 uWaveOffset;
      uniform float uWaveAmp;
      uniform float uTime;
      varying vec2 vWorldXZ;

      void main() {
        vec3 p = position;
        vec2 w = p.xz + uWaveOffset;
        float proj = dot(w, uWindFrom);
        float crossW = -w.x * uWindFrom.y + w.y * uWindFrom.x;
        float waveY =
          sin(proj * 0.34 + uTime * 1.8) * uWaveAmp +
          cos(crossW * 0.22 - uTime * 1.2) * uWaveAmp * 0.45;
        p.y = waveY + 0.045;
        vWorldXZ = p.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uDir;
      uniform float uDrift;
      uniform float uTwsNorm;
      uniform float uDarkMode;
      varying vec2 vWorldXZ;

      float hash11(float p) {
        p = fract(p * 0.1031);
        p *= p + 33.33;
        p *= p + p;
        return fract(p);
      }

      float streakLayer(float along, float across, float laneSpacing, float cellLen, float lineWidth, float speedMult, float seedOffset) {
        float laneId = floor(across / laneSpacing);
        float laneLocal = fract(across / laneSpacing) - 0.5;

        // Per-lane jitter in both cross-track offset and along-track phase
        float rnd1 = hash11(laneId * 1.37 + seedOffset);
        float rnd2 = hash11(laneId * 2.91 + seedOffset + 19.7);
        float crossCenter = (rnd1 - 0.5) * 0.52;
        float distCross = abs(laneLocal - crossCenter) * laneSpacing;

        // Crisp anti-aliased line cross-section
        float widthMask = 1.0 - smoothstep(lineWidth * 0.35, lineWidth, distCross);
        if (widthMask <= 0.001) return 0.0;

        float s = (along - uDrift * speedMult) / cellLen + rnd2 * 3.7;
        float cellId = floor(s);
        float f = fract(s);

        // Subtle per-dash length variation (~80%..112%) driven strongly by TWS!
        float lenVar = 0.82 + 0.30 * hash11(cellId * 7.13 + laneId * 3.17 + seedOffset);
        float lineFrac = clamp(mix(0.085, 0.82, uTwsNorm) * lenVar, 0.06, 0.88);

        // Tapered directional streak: smooth fading upwind tail (f=0) -> crisp bright downwind head (f=lineFrac)
        float tail = smoothstep(0.0, lineFrac * 0.72, f);
        float head = 1.0 - smoothstep(lineFrac * 0.90, lineFrac, f);
        float headBoost = 1.0 + 0.45 * smoothstep(lineFrac * 0.65, lineFrac * 0.92, f) * head;

        return widthMask * tail * head * headBoost;
      }

      void main() {
        float r = length(vWorldXZ);
        // Smooth radial fade: clear directly under the hull, fade gracefully into horizon fog
        float innerFade = smoothstep(2.4, 5.2, r);
        float outerFade = 1.0 - smoothstep(32.0, 88.0, r);
        float radMask = innerFade * outerFade;
        if (radMask <= 0.002) discard;

        // Project world XZ into True Wind coordinates: along = wind travel direction, across = perpendicular
        float along = vWorldXZ.x * uDir.x + vWorldXZ.y * uDir.y;
        float across = -vWorldXZ.x * uDir.y + vWorldXZ.y * uDir.x;

        // Layer 1: Primary crisp TWA wind lines (length ~ 1.3m at 4kt -> ~12.5m at 30kt)
        float l1 = streakLayer(along, across, 2.35, 15.5, 0.085, 1.0, 1.0);
        // Layer 2: Finer secondary breeze streaks offset between primary lanes
        float l2 = streakLayer(along + 4.3, across + 1.18, 1.85, 10.5, 0.055, 0.78, 47.3) * 0.62;

        float intensity = clamp(l1 + l2, 0.0, 1.0);
        if (intensity <= 0.004) discard;

        // Crisp sky-cyan tint in light breeze -> brighter white-cyan in strong wind (luminous in Dark Mode!)
        vec3 dayCol = mix(vec3(0.68, 0.91, 1.0), vec3(0.92, 0.98, 1.0), uTwsNorm);
        vec3 nightCol = mix(vec3(0.24, 0.78, 0.98), vec3(0.75, 0.95, 1.0), uTwsNorm);
        vec3 baseCol = mix(dayCol, nightCol, uDarkMode);
        float alpha = intensity * radMask * mix(0.28, 0.56, uTwsNorm) * mix(1.0, 1.28, uDarkMode);
        gl_FragColor = vec4(baseCol, alpha);
      }
    `,
  });

  const windLinesMesh = new THREE.Mesh(windLinesGeo, windLinesMat);
  windLinesMesh.renderOrder = 1;
  scene.add(windLinesMesh);

  // Subtle translucent depth plane below so fin keel & bulb read cleanly underwater
  const deepPlaneMat = new THREE.MeshBasicMaterial({ color: 0x0c4a6e });
  const deepPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    deepPlaneMat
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
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(ringRadius - 0.10, ringRadius + 0.10, 96),
    ringMat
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
  let windDrift = 0;
  let lastDarkMode: boolean | null = null;

  const update = (state: AppState, phys: PhysicsOutput, dt: number, timeSec: number) => {
    // Sync Dark Mode environment palette & studio-night lighting when toggled
    if (state.toggles.darkMode !== lastDarkMode) {
      lastDarkMode = state.toggles.darkMode;
      const dark = lastDarkMode;
      (scene.background as THREE.Color).copy(dark ? darkSkyColor : daySkyColor);
      fog.color.copy(dark ? darkSkyColor : daySkyColor);
      fog.density = dark ? 0.0092 : 0.0085;

      hemiLight.color.setHex(dark ? 0x64748b : 0xf0f9ff);
      hemiLight.groundColor.setHex(dark ? 0x07263d : 0x0c4a6e);
      hemiLight.intensity = dark ? 1.25 : 1.15;

      sunLight.color.setHex(dark ? 0xe2e8f0 : 0xfffbeb);
      sunLight.intensity = dark ? 2.10 : 1.65;

      fillLight.color.setHex(dark ? 0x38bdf8 : 0xbae6fd);
      fillLight.intensity = dark ? 1.25 : 0.72;

      rimLight.intensity = dark ? 0.85 : 0.0;

      oceanMat.color.setHex(dark ? 0x04182b : 0x0369a1);
      oceanMat.roughness = dark ? 0.22 : 0.28;
      oceanMat.metalness = dark ? 0.34 : 0.18;
      oceanMat.opacity = dark ? 0.92 : 0.88;
      deepPlaneMat.color.setHex(dark ? 0x010913 : 0x0c4a6e);
      wakeMat.color.setHex(dark ? 0x7dd3fc : 0xe0f2fe);
      ringMat.color.setHex(dark ? 0x38bdf8 : 0xe0f2fe);
      ringMat.opacity = dark ? 0.48 : 0.55;
      windLinesUniforms.uDarkMode.value = dark ? 1.0 : 0.0;
    }
    // Move waves backward along boat heading proportional to boat speed
    const spd = phys.boatSpeedKnots * 0.45;
    // Boat bow points along (-sin(heading), 0, -cos(heading)) when rotation.y = heading
    const heading = state.boatHeadingRad;
    waveOffsetX -= Math.sin(heading) * spd * dt;
    waveOffsetZ -= Math.cos(heading) * spd * dt;

    const liveTws = phys.effectiveTwsKnots;
    const liveSignedTwa = phys.effectiveSignedTwaDeg;
    const waveAmp = 0.06 + (liveTws / 30) * 0.14;
    const twaRad = (liveSignedTwa * Math.PI) / 180;
    const worldTrueFrom = twaRad - heading;
    const windFromX = Math.sin(worldTrueFrom);
    const windFromZ = -Math.cos(worldTrueFrom);

    // Advance TWA water wind-streak drift smoothly at a rate proportional to live TWS (puffs lengthen & speed streaks!)
    const twsNorm = Math.max(0, Math.min(1, (liveTws - 4) / 26));
    windDrift += (1.1 + liveTws * 0.28) * dt;
    windLinesUniforms.uDir.value.set(-windFromX, -windFromZ);
    windLinesUniforms.uWindFrom.value.set(windFromX, windFromZ);
    windLinesUniforms.uWaveOffset.value.set(waveOffsetX, waveOffsetZ);
    windLinesUniforms.uWaveAmp.value = waveAmp;
    windLinesUniforms.uTime.value = timeSec;
    windLinesUniforms.uDrift.value = windDrift;
    windLinesUniforms.uTwsNorm.value = twsNorm;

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
      const awaRad = (phys.signedAwaDeg * Math.PI) / 180;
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
