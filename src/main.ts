import './styles.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LiveSailTelemetry, SailPhysicsEngine } from './engine/sailEngine';
import {
  createInitialState,
  degToRad,
  radToDeg,
  solvePhysics,
  stepAutoTrim,
  wrapAngleRad,
} from './physics';
import { KNOTS_TO_MS } from './engine/windModel';
import { createBoatScene } from './scene/boat';
import { createControlLinesVisualizer } from './scene/controlLines';
import { createEnvironment } from './scene/environment';
import { createSailsScene } from './scene/sails';
import { createTelltalesAndFlow } from './scene/telltales';
import { CameraPreset, PhysicsOutput, getSailCapabilities } from './types';
import {
  buildDevExportSnapshot,
  importDevSettingsJson,
  loadSavedSettings,
  saveSettings,
} from './storage';
import { initUI } from './ui';

const container = document.getElementById('viewport')!;
const state = createInitialState();
loadSavedSettings(state);
// Always start in the 3/4 Quarter view across desktop, tablet, and mobile viewports
let activeCameraPreset: CameraPreset = 'quarter';

let saveTimer: number | null = null;
function scheduleSaveSettings() {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    saveSettings(state, activeCameraPreset);
  }, 120);
}
window.addEventListener('beforeunload', () => {
  saveSettings(state, activeCameraPreset);
});

// --- Three.js Renderer, Scene, Camera ---
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', 'Interactive 3D sailboat trim simulator');
container.appendChild(renderer.domElement);

const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
let lastDarkMode: boolean | null = null;
function syncThemeChrome(dark: boolean) {
  if (lastDarkMode === dark) return;
  lastDarkMode = dark;
  const bg = dark ? '#020617' : '#0c4a6e';
  document.documentElement.style.backgroundColor = bg;
  if (themeColorMeta) themeColorMeta.content = bg;
}
syncThemeChrome(state.toggles.darkMode);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.15, 320);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 4.5;
controls.maxDistance = 75;

// Build modular 3D subsystems + real-time XPBD Sail Cloth & Wind Engine
const env = createEnvironment(scene);
const boat = createBoatScene();
const sailEngine = new SailPhysicsEngine();
const sails = createSailsScene();
const controlLines = createControlLinesVisualizer();
const telltales = createTelltalesAndFlow();

// Attach sails, control lines, and telltales inside the heeled hullGroup!
boat.hullGroup.add(sails.group);
boat.hullGroup.add(controlLines.group);
boat.hullGroup.add(telltales.group);
scene.add(boat.root);

// --- Camera Presets (Computed in boat-relative frame then rotated by current boat heading!) ---
interface CamTarget {
  active: boolean;
  pos: THREE.Vector3;
  lookAt: THREE.Vector3;
}

const camTransition: CamTarget = {
  active: false,
  pos: new THREE.Vector3(14, 9.5, 13),
  lookAt: new THREE.Vector3(0, 5.2, 0),
};

const BASE_CAMERA_FOV = 44;
let userManuallyOrbited = false;
let lastWasSpinnaker =
  state.foresail === 'asym' || state.foresail === 'sym' || state.foresail === 'asym_pole';

function isSpinnakerActive(): boolean {
  return state.foresail === 'asym' || state.foresail === 'sym' || state.foresail === 'asym_pole';
}

function setCameraPreset(preset: CameraPreset, instant = false) {
  const lee = state.signedTwaDeg >= 0 ? -1 : 1;
  const hasSpin = isSpinnakerActive();
  let localPos: THREE.Vector3;
  let localLook: THREE.Vector3;
  // Minimum horizontal & vertical half-spans (meters from lookAt) so the hull, masthead,
  // and outermost forward/leeward edge of any hoisted spinnaker stay fully in frame!
  let reqHalfW = 0;
  let reqHalfH = 0;

  switch (preset) {
    case 'quarter':
      localPos = new THREE.Vector3(lee * 16.5, 9.8, 15.5);
      localLook = hasSpin
        ? new THREE.Vector3(lee * 1.1, 5.7, -2.3)
        : new THREE.Vector3(lee * 0.5, 5.5, -1.3);
      reqHalfW = hasSpin ? 8.8 : 7.4;
      reqHalfH = 8.4;
      break;
    case 'leech':
      // Classic sailmaker view looking straight up the leech & draft stripes from aft!
      localPos = new THREE.Vector3(lee * 5.8, 4.5, hasSpin ? 16.8 : 14.2);
      localLook = new THREE.Vector3(lee * (hasSpin ? 1.4 : 0.8), 6.8, -1.2);
      reqHalfW = hasSpin ? 7.4 : 5.2;
      reqHalfH = 8.2;
      break;
    case 'top':
      // Bird's-eye masthead view — best view in sailing to inspect draft stripes, camber & slot!
      localPos = new THREE.Vector3(lee * 1.4, hasSpin ? 31.0 : 27.5, 2.0);
      localLook = new THREE.Vector3(lee * (hasSpin ? 0.9 : 0.2), 4.0, hasSpin ? -2.2 : -1.0);
      reqHalfW = hasSpin ? 7.6 : 5.8;
      reqHalfH = hasSpin ? 8.8 : 6.8;
      break;
    case 'bow':
      // Looking aft from forward leeward bow at headsail/spinnaker entry & slot!
      localPos = new THREE.Vector3(lee * (hasSpin ? 13.5 : 10.8), 6.6, hasSpin ? -18.5 : -14.8);
      localLook = new THREE.Vector3(lee * (hasSpin ? 0.9 : 0.3), 5.8, hasSpin ? -2.0 : -0.8);
      reqHalfW = hasSpin ? 8.6 : 6.8;
      reqHalfH = 8.4;
      break;
    case 'helm':
      // Helmsman cockpit perspective looking forward at telltales & draft!
      localPos = new THREE.Vector3(-lee * 0.9, 2.8, 5.6);
      localLook = new THREE.Vector3(lee * 1.2, 6.2, -4.5);
      break;
  }

  // Fit distance cleanly to unobstructed viewport aspect ratio so the outermost spinnaker edge is never cropped
  if (preset !== 'helm' && reqHalfW > 0 && reqHalfH > 0) {
    const isDesktopLayout = window.innerWidth > 820 && window.innerHeight > 520;
    const clearWidth = isDesktopLayout
      ? Math.max(window.innerWidth * 0.48, window.innerWidth - 620)
      : window.innerWidth;
    const aspect = Math.max(0.38, clearWidth / Math.max(1, window.innerHeight));
    const tanHalfFov = Math.tan(degToRad(BASE_CAMERA_FOV * 0.5));
    const offset = localPos.clone().sub(localLook);
    const baseDist = offset.length();
    const minDistVert = reqHalfH / tanHalfFov;
    const minDistHoriz = reqHalfW / (tanHalfFov * aspect);
    const targetDist = Math.min(controls.maxDistance - 2, Math.max(baseDist, minDistVert, minDistHoriz));
    if (targetDist > baseDist) {
      offset.multiplyScalar(targetDist / baseDist);
      localPos.copy(localLook).add(offset);
    }
  }

  // Rotate local camera coordinates by current boatHeadingRad around Y
  const rot = new THREE.Euler(0, state.boatHeadingRad, 0);
  localPos.applyEuler(rot);
  localLook.applyEuler(rot);

  userManuallyOrbited = false;

  if (instant) {
    camera.position.copy(localPos);
    controls.target.copy(localLook);
    controls.update();
    camTransition.active = false;
  } else {
    camTransition.pos.copy(localPos);
    camTransition.lookAt.copy(localLook);
    camTransition.active = true;
  }
}

// Cancel smooth camera lerp immediately if user grabs OrbitControls
controls.addEventListener('start', () => {
  camTransition.active = false;
  userManuallyOrbited = true;
});

setCameraPreset(activeCameraPreset, true);

// --- Tack & Gybe Maneuver Engine ---
function startManeuver(type: 'tack' | 'gybe') {
  if (state.maneuver.active) return;
  const caps = getSailCapabilities(state);
  const absTwa = Math.abs(state.signedTwaDeg);
  if (type === 'tack' && (!caps.canTack || absTwa > 125)) return;
  if (type === 'gybe' && (!caps.canGybe || absTwa < 75)) return;

  const startTwa = state.signedTwaDeg;
  const targetTwa = -startTwa;

  // World wind stays FIXED during the turn!
  // Recall: worldWindFrom = signedTwa - boatHeading  =>  boatHeading = signedTwa - worldWindFrom
  const worldWind = degToRad(startTwa) - state.boatHeadingRad;
  const startHeading = state.boatHeadingRad;

  // Compute signed deltaTwa through 0° (for Tack) or through ±180° (for Gybe)!
  let deltaTwaRad: number;
  if (type === 'tack') {
    // Turn bow through 0°: e.g., +45° -> 0° -> -45° => deltaTwa = -90°
    deltaTwaRad = degToRad(targetTwa - startTwa);
  } else {
    // Turn stern through 180°:
    // e.g. +135° -> +180° (-180°) -> -135° => deltaTwa = +90°!
    // e.g. -135° -> -180° (+180°) -> +135° => deltaTwa = -90°!
    deltaTwaRad =
      startTwa >= 0
        ? degToRad(360 - 2 * startTwa)
        : degToRad(-(360 + 2 * startTwa));
  }

  state.maneuver = {
    active: true,
    type,
    progress: 0,
    duration: type === 'tack' ? 3.8 : 4.6,
    startHeadingRad: startHeading,
    targetHeadingRad: startHeading + deltaTwaRad,
    worldWindFromRad: worldWind,
    startTwaDeg: startTwa,
    targetTwaDeg: targetTwa,
  };
}

function stepManeuver(dt: number) {
  const m = state.maneuver;
  if (!m.active) return;

  m.progress = Math.min(1, m.progress + dt / m.duration);
  // Smooth ease-in-out cubic
  const t = m.progress < 0.5 ? 4 * m.progress * m.progress * m.progress : 1 - Math.pow(-2 * m.progress + 2, 3) / 2;

  const currentHeading = m.startHeadingRad + (m.targetHeadingRad - m.startHeadingRad) * t;
  state.boatHeadingRad = currentHeading;
  state.worldWindFromRad = m.worldWindFromRad;

  // Derive signedTwa from fixed worldWindFrom + rotating boatHeading:
  // signedTwa = wrap(worldWindFrom + boatHeading)
  const signedTwaRad = wrapAngleRad(m.worldWindFromRad + currentHeading);
  state.signedTwaDeg = radToDeg(signedTwaRad);

  if (m.progress >= 1) {
    m.active = false;
    state.signedTwaDeg = m.targetTwaDeg;
    state.boatHeadingRad = wrapAngleRad(m.targetHeadingRad);
    state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;
    scheduleSaveSettings();
  }
}

// Latest live physics/cloth frame for dev snapshot export
let latestPhys: PhysicsOutput | null = null;
let latestLive: LiveSailTelemetry | null = null;

let touchSteerDir: -1 | 0 | 1 = 0;
let targetInsetBottomPx = 0;
let targetInsetRightPx = 0;
let smoothInsetBottomPx = 0;
let smoothInsetRightPx = 0;
let smoothFovDeg = BASE_CAMERA_FOV;

// --- Initialize UI ---
const ui = initUI(
  state,
  {
    onSelectCamera: (preset) => {
      activeCameraPreset = preset;
      setCameraPreset(preset, false);
      scheduleSaveSettings();
    },
    onStartManeuver: (type) => startManeuver(type),
    onStateChanged: () => {
      const nowSpin = isSpinnakerActive();
      if (nowSpin !== lastWasSpinnaker) {
        lastWasSpinnaker = nowSpin;
        if (!userManuallyOrbited && activeCameraPreset !== 'helm') {
          setCameraPreset(activeCameraPreset, false);
        }
      }
      scheduleSaveSettings();
    },
    onTouchSteer: (dir) => {
      touchSteerDir = dir;
    },
    onViewportInsetChange: ({ bottomPx, rightPx }) => {
      targetInsetBottomPx = bottomPx;
      targetInsetRightPx = rightPx;
    },
    onGetDevExportJson: () => buildDevExportSnapshot(state, activeCameraPreset, latestPhys, latestLive),
    onImportDevJson: (jsonText) => {
      const res = importDevSettingsJson(state, jsonText, activeCameraPreset);
      if (res.ok) {
        activeCameraPreset = res.cameraPreset;
        setCameraPreset(activeCameraPreset, true);
        saveSettings(state, activeCameraPreset);
      }
      return res;
    },
  },
  activeCameraPreset
);

// Resize handling
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (!userManuallyOrbited) {
    setCameraPreset(activeCameraPreset, true);
  }
});

// --- Keyboard Helm Steering (A = Turn Left/Port, D = Turn Right/Starboard) ---
const heldKeys = new Set<string>();
let steerSmooth = 0;

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
  const k = e.key.toLowerCase();
  if (k === 'a' || k === 'd') {
    heldKeys.add(k);
  }
});

window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'a' || k === 'd') {
    heldKeys.delete(k);
  }
});

window.addEventListener('blur', () => {
  heldKeys.clear();
  touchSteerDir = 0;
});

// --- Main Animation Loop ---
const clock = new THREE.Clock();
let elapsed = 0;
let lastBoatSpeedKnots = 6.5;

function stepBoatNavigation(dt: number) {
  const keySteer = (heldKeys.has('a') ? 1 : 0) - (heldKeys.has('d') ? 1 : 0);
  const rawSteer = keySteer !== 0 ? keySteer : touchSteerDir;
  if (rawSteer !== 0 && state.maneuver.active) {
    // Manual helm input takes immediate control from automated Tack/Gybe
    state.maneuver.active = false;
  }

  // Smooth helm servo response so turning feels weighty & authentic
  const steerAlpha = 1 - Math.exp(-dt * 7.5);
  steerSmooth += (rawSteer - steerSmooth) * steerAlpha;
  if (Math.abs(steerSmooth) < 0.002 && rawSteer === 0) steerSmooth = 0;
  state.steerInput = steerSmooth;

  if (!state.maneuver.active && Math.abs(steerSmooth) > 0.002) {
    // Rudder authority scales realistically with boat speed through the water
    const turnAuthority = Math.max(0.32, Math.min(1.25, 0.34 + (lastBoatSpeedKnots / 7.2) * 0.68));
    const turnRateRad = degToRad(29) * turnAuthority;
    state.boatHeadingRad = wrapAngleRad(state.boatHeadingRad + steerSmooth * turnRateRad * dt);
    // Keep base world wind fixed while boat turns -> TWA updates naturally (even through tacks & gybes!)
    const nextTwaDeg = radToDeg(wrapAngleRad(state.worldWindFromRad + state.boatHeadingRad));
    // Avoid dead 0.000 sign ambiguity
    state.signedTwaDeg = Math.abs(nextTwaDeg) < 0.2 ? (nextTwaDeg >= 0 ? 0.2 : -0.2) : nextTwaDeg;
    if (Math.abs(state.signedTwaDeg) < 140) {
      state.wingOnWing = false;
    }
  }

  // Boat continuously sails forward through the water at its live speed along its current heading!
  // Bow points along (-sin(heading), 0, -cos(heading))
  const spdMs = lastBoatSpeedKnots * KNOTS_TO_MS;
  state.boatPosX += -Math.sin(state.boatHeadingRad) * spdMs * dt;
  state.boatPosZ += -Math.cos(state.boatHeadingRad) * spdMs * dt;
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  // 1. Advance Tack/Gybe animation OR manual A/D helm steering + continuous forward boat movement!
  stepManeuver(dt);
  stepBoatNavigation(dt);

  // 2. Solve rig kinematics & localized wind/polar state at boat's live world position
  let phys = solvePhysics(state, elapsed);

  // 2b. Continuous Auto-Trim: smoothly trims active sails to the boat's current course & localized wind!
  // Pause during automated Tack/Gybe so sliders don't thrash to 0°/180° mid-turn.
  if (state.autoTrim && !state.maneuver.active) {
    stepAutoTrim(state, phys.absTwaDeg, phys.effectiveTwsKnots, dt);
    phys = solvePhysics(state, elapsed);
  }
  lastBoatSpeedKnots = phys.boatSpeedKnots;

  // 3. Apply boat world heading & update rigid hull/rig/boom BEFORE cloth physics so pins match exact spar positions!
  syncThemeChrome(state.toggles.darkMode);
  boat.root.rotation.y = state.boatHeadingRad;
  boat.update(phys, state.toggles.darkMode);

  // 4. Step real-time XPBD anisotropic cloth + 3D aerodynamic pressure engine!
  const liveTelemetry = sailEngine.step(dt, state, phys, boat, elapsed);

  // 4b. Feed real integrated 3D sail force-vector roll moment into boat heel!
  // Gate the spinnaker's heel contribution strictly by live simulated cloth fill/attachment (`spinFillFactor`),
  // so a collapsed, shadowed, or stalled kite applies ZERO heeling force until it actually fills!
  const livePhysHeelRad = phys.whiteSailHeelRad + phys.spinHeelDeltaRad * liveTelemetry.spinFillFactor;
  phys.heelRad = livePhysHeelRad * 0.50 + liveTelemetry.aeroRollRad * 0.50;
  boat.hullGroup.rotation.z = phys.heelRad;

  // 5. Sync 3D sail meshes, control lines (to real simulated cloth corners!), physics telltales, and ocean/wind ring
  sails.update(state, phys, sailEngine, boat);
  controlLines.update(state, phys, sailEngine, boat, elapsed);
  telltales.update(state, phys, liveTelemetry, sails, elapsed);
  env.update(state, phys, dt, elapsed);

  // 6. Smooth camera preset transitions
  if (camTransition.active) {
    camera.position.lerp(camTransition.pos, Math.min(1, dt * 5.2));
    controls.target.lerp(camTransition.lookAt, Math.min(1, dt * 5.2));
    if (
      camera.position.distanceTo(camTransition.pos) < 0.05 &&
      controls.target.distanceTo(camTransition.lookAt) < 0.05
    ) {
      camTransition.active = false;
    }
  }
  controls.update();

  // 6b. Smoothly frame the 3D sailboat ABOVE (portrait) or BESIDE (landscape) open mobile drawers
  // so trim controls never overlap the main boat view!
  const insetAlpha = 1 - Math.exp(-dt * 9.5);
  smoothInsetBottomPx += (targetInsetBottomPx - smoothInsetBottomPx) * insetAlpha;
  smoothInsetRightPx += (targetInsetRightPx - smoothInsetRightPx) * insetAlpha;
  if (Math.abs(smoothInsetBottomPx - targetInsetBottomPx) < 0.25) smoothInsetBottomPx = targetInsetBottomPx;
  if (Math.abs(smoothInsetRightPx - targetInsetRightPx) < 0.25) smoothInsetRightPx = targetInsetRightPx;

  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  let targetFov = BASE_CAMERA_FOV;
  let offsetX = 0;
  let offsetY = 0;

  if (smoothInsetBottomPx > 0.5) {
    // Gentle upward nudge (~24% of bottom inset, capped at 11% of viewport height)
    // so the boat clears the translucent sheet without jumping too high on screen
    offsetY = Math.min(vh * 0.11, smoothInsetBottomPx * 0.24);
    const visFrac = Math.max(0.5, (vh - smoothInsetBottomPx) / vh);
    targetFov = Math.min(49, BASE_CAMERA_FOV + (1 - visFrac) * 10);
  } else if (smoothInsetRightPx > 0.5) {
    offsetX = Math.min(vw * 0.14, smoothInsetRightPx * 0.34);
    const visWFrac = Math.max(0.54, (vw - smoothInsetRightPx) / vw);
    targetFov = Math.min(48, BASE_CAMERA_FOV + (1 - visWFrac) * 8);
  }

  smoothFovDeg += (targetFov - smoothFovDeg) * insetAlpha;
  if (Math.abs(smoothFovDeg - targetFov) < 0.03) smoothFovDeg = targetFov;

  if (offsetX > 0.35 || offsetY > 0.35 || Math.abs(smoothFovDeg - BASE_CAMERA_FOV) > 0.04) {
    camera.fov = smoothFovDeg;
    camera.setViewOffset(vw, vh, offsetX, offsetY, vw, vh);
  } else if (camera.view && camera.view.enabled) {
    camera.fov = BASE_CAMERA_FOV;
    camera.clearViewOffset();
  }

  // 7. Sync HUD telemetry + live VSPARS draft scan
  latestPhys = phys;
  latestLive = liveTelemetry;
  ui.syncTelemetry(phys, liveTelemetry);

  renderer.render(scene, camera);
}

animate();
