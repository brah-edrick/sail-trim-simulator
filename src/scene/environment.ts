import * as THREE from 'three';
import { BOAT_DIMS } from '../physics';
import { KNOTS_TO_MS } from '../engine/windModel';
import { AppState, PhysicsOutput } from '../types';

export interface EnvironmentHandle {
  update: (state: AppState, phys: PhysicsOutput, dt: number, timeSec: number) => void;
}

/**
 * Builds daytime/dark-mode nautical sky, lighting, world-anchored animated ocean surface,
 * a 1-to-1 GLSL localized 2D wind/puff/shift water visualizer (matching `sampleLocalizedWorldWind`),
 * a dynamic curved world-space wake ribbon behind the transom, and the 3D Water Wind Compass Ring.
 */
export function createEnvironment(scene: THREE.Scene): EnvironmentHandle {
  const daySkyColor = new THREE.Color(0xdbeafe);
  const darkSkyColor = new THREE.Color(0x071324);
  scene.background = daySkyColor.clone();
  const fog = new THREE.FogExp2(0xdbeafe, 0.0085);
  scene.fog = fog;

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

  const fillLight = new THREE.DirectionalLight(0xbae6fd, 0.72);
  fillLight.position.set(-16, 12, -14);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.0);
  rimLight.position.set(14, 10, -18);
  scene.add(rimLight);

  // World-anchored animated ocean surface (floating-origin centered on boat at (0,0))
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

  // --- Localized 2D Wind Field & Puff/Shift Water Overlay ---
  // Evaluates the EXACT mathematical twin of `sampleLocalizedWorldWind(worldX, worldZ, ...)` in GLSL:
  // - Dark cat's-paw patches + longer, brighter, faster streaks show incoming PUFFS on the water!
  // - Lighter glassy calm patches + short, faint streaks show LULLS!
  // - Rotated streak lanes show localized HEADERS & LIFTS before your bow enters them!
  const windLinesGeo = new THREE.PlaneGeometry(210, 210, 68, 68);
  windLinesGeo.rotateX(-Math.PI / 2);
  const windLinesUniforms = {
    uBaseDir: { value: new THREE.Vector2(-0.707, 0.707) }, // Base world wind travel unit vector (XZ)
    uBasePerp: { value: new THREE.Vector2(0.707, 0.707) }, // Base cross-wind unit vector
    uWindFrom: { value: new THREE.Vector2(0.707, -0.707) }, // Wave propagation direction
    uBoatPos: { value: new THREE.Vector2(0, 0) }, // Boat live world position (floating origin!)
    uWaveAmp: { value: 0.12 },
    uTime: { value: 0 },
    uDrift: { value: 0 },
    uBaseTws: { value: 14.0 },
    uAdvSpeed: { value: 4.5 },
    uVarOn: { value: 0.0 },
    uDarkMode: { value: 0.0 },
  };

  const windLinesMat = new THREE.ShaderMaterial({
    uniforms: windLinesUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform vec2 uWindFrom;
      uniform vec2 uBoatPos;
      uniform float uWaveAmp;
      uniform float uTime;
      varying vec2 vLocalXZ;
      varying vec2 vWorldXZ;

      void main() {
        vec3 p = position;
        vec2 w = p.xz + uBoatPos;
        float proj = dot(w, uWindFrom);
        float crossW = -w.x * uWindFrom.y + w.y * uWindFrom.x;
        float waveY =
          sin(proj * 0.34 + uTime * 1.8) * uWaveAmp +
          cos(crossW * 0.22 - uTime * 1.2) * uWaveAmp * 0.45;
        p.y = waveY + 0.048;
        vLocalXZ = p.xz;
        vWorldXZ = w;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uBaseDir;
      uniform vec2 uBasePerp;
      uniform float uTime;
      uniform float uDrift;
      uniform float uBaseTws;
      uniform float uAdvSpeed;
      uniform float uVarOn;
      uniform float uDarkMode;
      varying vec2 vLocalXZ;
      varying vec2 vWorldXZ;

      float hash11(float p) {
        p = fract(p * 0.1031);
        p *= p + 33.33;
        p *= p + p;
        return fract(p);
      }

      float hash21(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      float streakLayer(
        float along,
        float across,
        float laneSpacing,
        float cellLen,
        float lineWidth,
        float speedMult,
        float twsNorm,
        float seedOffset
      ) {
        float laneId = floor(across / laneSpacing);
        float laneLocal = fract(across / laneSpacing) - 0.5;

        float rnd1 = hash11(laneId * 1.37 + seedOffset);
        float rnd2 = hash11(laneId * 2.91 + seedOffset + 19.7);
        float crossCenter = (rnd1 - 0.5) * 0.52;
        float distCross = abs(laneLocal - crossCenter) * laneSpacing;

        float widthMask = 1.0 - smoothstep(lineWidth * 0.35, lineWidth, distCross);
        if (widthMask <= 0.001) return 0.0;

        float s = (along - uDrift * speedMult) / cellLen + rnd2 * 3.7;
        float cellId = floor(s);
        float f = fract(s);

        float lenVar = 0.82 + 0.30 * hash11(cellId * 7.13 + laneId * 3.17 + seedOffset);
        float lineFrac = clamp(mix(0.08, 0.84, twsNorm) * lenVar, 0.055, 0.90);

        float tail = smoothstep(0.0, lineFrac * 0.72, f);
        float head = 1.0 - smoothstep(lineFrac * 0.90, lineFrac, f);
        float headBoost = 1.0 + 0.45 * smoothstep(lineFrac * 0.65, lineFrac * 0.92, f) * head;

        return widthMask * tail * head * headBoost;
      }

      void main() {
        float r = length(vLocalXZ);
        float innerFade = smoothstep(2.2, 4.8, r);
        float outerFade = 1.0 - smoothstep(38.0, 96.0, r);
        float radMask = innerFade * outerFade;
        if (radMask <= 0.002) discard;

        // Exact 1-to-1 twin of sampleLocalizedWorldWind(vWorldXZ, ...) in windModel.ts!
        float uAlong = dot(vWorldXZ, uBaseDir);
        float uCross = dot(vWorldXZ, uBasePerp);
        float adv = uAlong - uTime * uAdvSpeed;

        float gustFrac = 0.0;
        float shiftRad = 0.0;
        float localTws = uBaseTws;

        if (uVarOn > 0.5) {
          float p1 = sin(adv * 0.088 + uCross * 0.062 + 0.65);
          float p2 = sin(adv * 0.052 - uCross * 0.078 + 2.15);
          float p3 = sin(adv * 0.135 + uCross * 0.044 - 1.10);
          float p4 = cos(adv * 0.036 + uCross * 0.095 + 0.30);
          float speedNorm = clamp(0.42 * p1 + 0.30 * p2 + 0.18 * p3 + 0.10 * p4, -1.0, 1.0);
          gustFrac = speedNorm >= 0.0
            ? pow(speedNorm, 1.15) * 0.32
            : -pow(-speedNorm, 1.05) * 0.25;
          float gustScale = max(uBaseTws, 7.5);
          localTws = clamp(uBaseTws + gustScale * gustFrac, 4.0, 34.0);

          float s1 = sin(adv * 0.064 - uCross * 0.054 + 0.40);
          float s2 = sin(adv * 0.102 + uCross * 0.071 - 1.35);
          float s3 = cos(adv * 0.041 + uCross * 0.086 + 2.50);
          float shiftNorm = clamp(0.48 * s1 + 0.32 * s2 + 0.20 * s3, -1.0, 1.0);
          float shiftDeg = clamp(shiftNorm * 11.5 + gustFrac * 8.5, -14.5, 14.5);
          shiftRad = shiftDeg * 0.0174532925;
        }

        float localTwsNorm = clamp((localTws - 4.0) / 26.0, 0.0, 1.0);

        // Rotate local streak direction smoothly by localized world wind shift!
        // Use a local-space rotation around the patch so streaks bend smoothly into shifted lanes
        float cS = cos(shiftRad);
        float sS = sin(shiftRad);
        vec2 localDir = vec2(uBaseDir.x * cS - uBaseDir.y * sS, uBaseDir.x * sS + uBaseDir.y * cS);
        vec2 localPerp = vec2(localDir.y, -localDir.x);

        // Evaluate streaks in smoothly warped world coordinates so wind direction bends seamlessly across shift bands
        float along = dot(vWorldXZ, uBaseDir) + dot(vLocalXZ, localDir - uBaseDir);
        float across = dot(vWorldXZ, uBasePerp) + dot(vLocalXZ, localPerp - uBasePerp);

        float l1 = streakLayer(along, across, 2.35, 15.5, 0.088, 1.0, localTwsNorm, 1.0);
        float l2 = streakLayer(along + 4.3, across + 1.18, 1.85, 10.5, 0.056, 0.78, localTwsNorm, 47.3) * 0.62;
        float streakIntensity = clamp(l1 + l2, 0.0, 1.0);

        // Subtle world-anchored capillary sea-foam flecks so boat speed over water always reads clearly!
        vec2 cellF = floor(vWorldXZ * 0.24);
        vec2 fracF = fract(vWorldXZ * 0.24) - 0.5;
        float fSeed = hash21(cellF);
        float fleck = fSeed > 0.72
          ? (1.0 - smoothstep(0.04, 0.14, length(fracF - (vec2(hash21(cellF + 7.3), hash21(cellF + 19.1)) - 0.5) * 0.65))) * 0.22
          : 0.0;

        // Water puff & lull patch shading (cat's-paws on the ocean surface when Gusts & Shifts is ON!)
        float puffMask = uVarOn * smoothstep(0.03, 0.27, gustFrac);
        float lullMask = uVarOn * smoothstep(-0.03, -0.21, gustFrac);
        // Fine cat's-paw capillary ripple texture inside puffs!
        float catsPaw = 0.75 + 0.25 * sin(along * 1.65 - uTime * 4.2 + sin(across * 0.9) * 1.4);

        vec3 puffWaterCol = mix(vec3(0.015, 0.11, 0.26), vec3(0.008, 0.05, 0.15), uDarkMode);
        vec3 lullWaterCol = mix(vec3(0.32, 0.72, 0.92), vec3(0.08, 0.26, 0.42), uDarkMode);
        float patchAlpha = puffMask * (0.42 * catsPaw) * outerFade + lullMask * 0.24 * outerFade;
        vec3 patchCol = puffMask >= lullMask ? puffWaterCol : lullWaterCol;

        // Streak color responds to local wind strength & puffs (bright crisp cyan -> luminous gold-white in puffs!)
        vec3 dayStreak = mix(vec3(0.68, 0.91, 1.0), vec3(0.95, 0.99, 1.0), localTwsNorm);
        vec3 nightStreak = mix(vec3(0.22, 0.76, 0.98), vec3(0.78, 0.96, 1.0), localTwsNorm);
        vec3 streakCol = mix(dayStreak, nightStreak, uDarkMode);
        // Highlight strong puffs with subtle warm crisp tint & dim lulls cleanly
        streakCol = mix(streakCol, vec3(1.0, 0.96, 0.78), puffMask * 0.42);

        float streakAlpha =
          streakIntensity *
          radMask *
          mix(0.24, 0.60, localTwsNorm) *
          mix(1.0, 1.28, uDarkMode) *
          (1.0 + puffMask * 0.32 - lullMask * 0.38);

        float fleckAlpha = fleck * radMask * (0.55 + localTwsNorm * 0.45);
        float totalAlpha = clamp(patchAlpha + streakAlpha + fleckAlpha, 0.0, 0.88);
        if (totalAlpha <= 0.004) discard;

        vec3 finalCol =
          (patchCol * patchAlpha + streakCol * streakAlpha + vec3(0.88, 0.96, 1.0) * fleckAlpha) /
          max(0.001, patchAlpha + streakAlpha + fleckAlpha);

        gl_FragColor = vec4(finalCol, totalAlpha);
      }
    `,
  });

  const windLinesMesh = new THREE.Mesh(windLinesGeo, windLinesMat);
  windLinesMesh.renderOrder = 1;
  scene.add(windLinesMesh);

  // Deep translucent seabed plane so fin keel & bulb read cleanly underwater
  const deepPlaneMat = new THREE.MeshBasicMaterial({ color: 0x0c4a6e });
  const deepPlane = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), deepPlaneMat);
  deepPlane.rotation.x = -Math.PI / 2;
  deepPlane.position.y = -3.8;
  scene.add(deepPlane);

  // --- Dynamic Curved World-Space Wake Ribbon behind the Transom! ---
  // Tracks the boat's actual path through the water so turning with A/D carves a real curved wake!
  const WAKE_SEGS = 48;
  const wakePositions = new Float32Array((WAKE_SEGS + 1) * 2 * 3);
  const wakeColors = new Float32Array((WAKE_SEGS + 1) * 2 * 3);
  const wakeIndices: number[] = [];
  for (let i = 0; i < WAKE_SEGS; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 3;
    const dIdx = a + 2;
    wakeIndices.push(a, dIdx, b, b, dIdx, c);
  }
  const wakeGeo = new THREE.BufferGeometry();
  wakeGeo.setAttribute('position', new THREE.BufferAttribute(wakePositions, 3));
  wakeGeo.setAttribute('color', new THREE.BufferAttribute(wakeColors, 3));
  wakeGeo.setIndex(wakeIndices);

  const wakeMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
  wakeMesh.renderOrder = 2;
  scene.add(wakeMesh);

  interface WakeSample {
    wx: number;
    wz: number;
    rightX: number;
    rightZ: number;
    speedNorm: number;
  }
  const wakeTrail: WakeSample[] = [];
  let lastWakePosX = 0;
  let lastWakePosZ = 0;
  let wakeInitialized = false;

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

  const trueWindArrow = buildWindArrow(0x38bdf8, 2.75);
  compassGroup.add(trueWindArrow);

  const apparentWindArrow = buildWindArrow(0xf59e0b, 2.05);
  compassGroup.add(apparentWindArrow);

  const posAttr = oceanGeo.getAttribute('position') as THREE.BufferAttribute;
  const baseX = new Float32Array(posAttr.count);
  const baseZ = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    baseX[i] = posAttr.getX(i);
    baseZ[i] = posAttr.getZ(i);
  }

  let windDrift = 0;
  let lastDarkMode: boolean | null = null;

  const update = (state: AppState, phys: PhysicsOutput, dt: number, timeSec: number) => {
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
      ringMat.color.setHex(dark ? 0x38bdf8 : 0xe0f2fe);
      ringMat.opacity = dark ? 0.48 : 0.55;
      windLinesUniforms.uDarkMode.value = dark ? 1.0 : 0.0;
    }

    const heading = state.boatHeadingRad;
    const liveTws = phys.effectiveTwsKnots;
    const liveSignedTwa = phys.effectiveSignedTwaDeg;
    const waveAmp = 0.06 + (liveTws / 30) * 0.14;

    // Base world wind angle (for the 2D localized field) & live wind angle at boat (for compass arrow)
    const baseWorldFrom = state.worldWindFromRad;
    const baseDirX = -Math.sin(baseWorldFrom);
    const baseDirZ = Math.cos(baseWorldFrom);
    const basePerpX = baseDirZ;
    const basePerpZ = -baseDirX;

    const liveTwaRad = (liveSignedTwa * Math.PI) / 180;
    const worldTrueFrom = liveTwaRad - heading;
    const waveFromX = Math.sin(baseWorldFrom);
    const waveFromZ = -Math.cos(baseWorldFrom);

    // Advance wind-streak drift smoothly proportional to base TWS
    windDrift += (1.1 + state.twsKnots * 0.28) * dt;
    const advSpeed = Math.max(2.2, state.twsKnots * KNOTS_TO_MS * 0.62);

    windLinesUniforms.uBaseDir.value.set(baseDirX, baseDirZ);
    windLinesUniforms.uBasePerp.value.set(basePerpX, basePerpZ);
    windLinesUniforms.uWindFrom.value.set(waveFromX, waveFromZ);
    windLinesUniforms.uBoatPos.value.set(state.boatPosX, state.boatPosZ);
    windLinesUniforms.uWaveAmp.value = waveAmp;
    windLinesUniforms.uTime.value = timeSec;
    windLinesUniforms.uDrift.value = windDrift;
    windLinesUniforms.uBaseTws.value = state.twsKnots;
    windLinesUniforms.uAdvSpeed.value = advSpeed;
    windLinesUniforms.uVarOn.value = state.windVariability ? 1.0 : 0.0;

    // World-anchored ocean waves scroll seamlessly beneath the boat!
    for (let i = 0; i < posAttr.count; i++) {
      const wx = baseX[i] + state.boatPosX;
      const wz = baseZ[i] + state.boatPosZ;
      const proj = wx * waveFromX + wz * waveFromZ;
      const cross = -wx * waveFromZ + wz * waveFromX;
      const y =
        Math.sin(proj * 0.34 + timeSec * 1.8) * waveAmp +
        Math.cos(cross * 0.22 - timeSec * 1.2) * waveAmp * 0.45;
      posAttr.setY(i, y);
    }
    posAttr.needsUpdate = true;
    oceanGeo.computeVertexNormals();

    // --- Update Curved World-Space Wake Trail behind Transom ---
    // Stern local = (0, 0, sternZ); rotated by boat heading Y:
    // worldOffset = (sin(h)*sternZ, cos(h)*sternZ)
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    const sternWX = state.boatPosX + sinH * (BOAT_DIMS.sternZ - 0.15);
    const sternWZ = state.boatPosZ + cosH * (BOAT_DIMS.sternZ - 0.15);
    const rightX = cosH;
    const rightZ = -sinH;
    const spdNorm = Math.min(1.0, phys.boatSpeedKnots / 8.5);

    if (!wakeInitialized) {
      wakeInitialized = true;
      wakeTrail.length = 0;
      for (let i = 0; i <= WAKE_SEGS; i++) {
        const back = i * 0.72;
        wakeTrail.push({
          wx: sternWX + sinH * back,
          wz: sternWZ + cosH * back,
          rightX,
          rightZ,
          speedNorm: spdNorm,
        });
      }
      lastWakePosX = sternWX;
      lastWakePosZ = sternWZ;
    } else {
      // Keep head of wake pinned right at the moving transom
      wakeTrail[0].wx = sternWX;
      wakeTrail[0].wz = sternWZ;
      wakeTrail[0].rightX = rightX;
      wakeTrail[0].rightZ = rightZ;
      wakeTrail[0].speedNorm = spdNorm;

      const moved = Math.hypot(sternWX - lastWakePosX, sternWZ - lastWakePosZ);
      if (moved >= 0.72) {
        wakeTrail.unshift({
          wx: sternWX,
          wz: sternWZ,
          rightX,
          rightZ,
          speedNorm: spdNorm,
        });
        if (wakeTrail.length > WAKE_SEGS + 1) {
          wakeTrail.pop();
        }
        lastWakePosX = sternWX;
        lastWakePosZ = sternWZ;
      }
    }

    const wPosAttr = wakeGeo.getAttribute('position') as THREE.BufferAttribute;
    const wColAttr = wakeGeo.getAttribute('color') as THREE.BufferAttribute;
    const wPos = wPosAttr.array as Float32Array;
    const wCol = wColAttr.array as Float32Array;
    const foamR = state.toggles.darkMode ? 0.48 : 0.88;
    const foamG = state.toggles.darkMode ? 0.82 : 0.96;
    const foamB = 1.0;

    for (let i = 0; i <= WAKE_SEGS; i++) {
      const s = wakeTrail[Math.min(i, wakeTrail.length - 1)];
      const f = i / WAKE_SEGS;
      // Wake fans out smoothly behind the transom as it ages
      const halfW = 1.05 + f * 3.1;
      const lx = s.wx - state.boatPosX;
      const lz = s.wz - state.boatPosZ;
      const fade = Math.pow(1 - f, 1.45) * Math.min(1, s.speedNorm * 1.15);

      const idx0 = i * 2 * 3;
      const idx1 = (i * 2 + 1) * 3;
      wPos[idx0] = lx - s.rightX * halfW;
      wPos[idx0 + 1] = 0.065;
      wPos[idx0 + 2] = lz - s.rightZ * halfW;
      wPos[idx1] = lx + s.rightX * halfW;
      wPos[idx1 + 1] = 0.065;
      wPos[idx1 + 2] = lz + s.rightZ * halfW;

      wCol[idx0] = foamR * fade;
      wCol[idx0 + 1] = foamG * fade;
      wCol[idx0 + 2] = foamB * fade;
      wCol[idx1] = foamR * fade;
      wCol[idx1 + 1] = foamG * fade;
      wCol[idx1 + 2] = foamB * fade;
    }
    wPosAttr.needsUpdate = true;
    wColAttr.needsUpdate = true;
    wakeMat.opacity = Math.min(0.45, 0.14 + spdNorm * 0.32);

    // --- 3D Water Compass Ring ---
    compassGroup.visible = state.toggles.compass;
    if (compassGroup.visible) {
      tickGroup.rotation.y = heading;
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
  const x = Math.sin(worldFromAngle) * radius;
  const z = -Math.cos(worldFromAngle) * radius;
  arrow.position.set(x, 0.08, z);
  arrow.lookAt(0, 0.08, 0);
}
