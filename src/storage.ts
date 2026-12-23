import { ClothAeroTotals, SailSliceProfile } from './engine/clothSolver';
import { LiveSailTelemetry } from './engine/sailEngine';
import { clamp, degToRad, radToDeg } from './physics';
import {
  ASYM_CUTS,
  AppState,
  AsymCutId,
  CameraPreset,
  ForesailType,
  JIB_CUTS,
  JibCutId,
  KiteHoistType,
  MainReefLevel,
  PhysicsOutput,
  RigType,
  SYM_CUTS,
  SymCutId,
} from './types';

const STORAGE_KEY = 'sail-control-studio:settings:v1';

export interface PersistedSettings {
  version: 1;
  cameraPreset: CameraPreset;
  rigType: RigType;
  kiteHoist: KiteHoistType;
  bowsprit: boolean;
  mainUp: boolean;
  mainReef: MainReefLevel;
  foresail: ForesailType;
  staysailUp: boolean;
  jibCut: JibCutId;
  asymCut: AsymCutId;
  symCut: SymCutId;
  wingOnWing: boolean;
  twsKnots: number;
  signedTwaDeg: number;
  windVariability: boolean;
  autoTrim: boolean;
  main: AppState['main'];
  genoa: AppState['genoa'];
  spinnaker: AppState['spinnaker'];
  staysail: AppState['staysail'];
  toggles: AppState['toggles'];
  collapsedPanels: AppState['collapsedPanels'];
}

export interface DevSettingsSnapshot {
  schema: 'sail-control-studio-dev-snapshot';
  version: 1;
  exportedAt: string;
  settings: PersistedSettings;
  telemetry?: Record<string, unknown>;
}

const VALID_CAMERAS: CameraPreset[] = ['quarter', 'leech', 'top', 'bow', 'helm'];
const VALID_RIGS: RigType[] = ['fractional', 'masthead'];
const VALID_HOISTS: KiteHoistType[] = ['masthead', 'fractional'];
const VALID_FORESAILS: ForesailType[] = ['none', 'genoa', 'asym', 'sym', 'asym_pole'];

const KNOWN_SETTINGS_KEYS = new Set([
  'cameraPreset',
  'rigType',
  'kiteHoist',
  'bowsprit',
  'mainUp',
  'mainReef',
  'foresail',
  'staysailUp',
  'jibCut',
  'asymCut',
  'symCut',
  'wingOnWing',
  'twsKnots',
  'signedTwaDeg',
  'windVariability',
  'autoTrim',
  'main',
  'genoa',
  'spinnaker',
  'staysail',
  'toggles',
  'collapsedPanels',
]);

function numOr(val: unknown, fallback: number, min: number, max: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? clamp(val, min, max) : fallback;
}

function boolOr(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function roundTo(val: number, digits = 3): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function roundObject<T extends object>(obj: T, digits = 3): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === 'number' ? roundTo(v, digits) : v;
  }
  return out as T;
}

export function buildSettingsPayload(
  state: AppState,
  cameraPreset: CameraPreset,
  roundNumbers = false
): PersistedSettings {
  const r = (v: number) => (roundNumbers ? roundTo(v, 3) : v);
  const rec = <T extends object>(obj: T): T => (roundNumbers ? roundObject(obj, 3) : { ...obj });

  return {
    version: 1,
    cameraPreset,
    rigType: state.rigType,
    kiteHoist: state.kiteHoist,
    bowsprit: state.bowsprit,
    mainUp: state.mainUp,
    mainReef: state.mainReef,
    foresail: state.foresail,
    staysailUp: state.staysailUp,
    jibCut: state.jibCut,
    asymCut: state.asymCut,
    symCut: state.symCut,
    wingOnWing: state.wingOnWing,
    twsKnots: r(state.twsKnots),
    signedTwaDeg: r(state.signedTwaDeg),
    windVariability: state.windVariability,
    autoTrim: state.autoTrim,
    main: rec(state.main),
    genoa: rec(state.genoa),
    spinnaker: rec(state.spinnaker),
    staysail: rec(state.staysail),
    toggles: { ...state.toggles },
    collapsedPanels: { ...state.collapsedPanels },
  };
}

function applySettingsObject(
  state: AppState,
  parsed: Partial<PersistedSettings>,
  fallbackCamera: CameraPreset,
  resetHeading: boolean
): CameraPreset {
  let cameraPreset: CameraPreset = fallbackCamera;

  if (VALID_CAMERAS.includes(parsed.cameraPreset as CameraPreset)) {
    cameraPreset = parsed.cameraPreset as CameraPreset;
  }
  if (VALID_RIGS.includes(parsed.rigType as RigType)) {
    state.rigType = parsed.rigType as RigType;
  }
  if (VALID_HOISTS.includes(parsed.kiteHoist as KiteHoistType)) {
    state.kiteHoist = state.rigType === 'masthead' ? 'masthead' : (parsed.kiteHoist as KiteHoistType);
  } else if (state.rigType === 'masthead') {
    state.kiteHoist = 'masthead';
  }
  state.bowsprit = boolOr(parsed.bowsprit, state.bowsprit);
  state.mainUp = boolOr(parsed.mainUp, state.mainUp);
  if (parsed.mainReef === 0 || parsed.mainReef === 1 || parsed.mainReef === 2 || parsed.mainReef === 3) {
    state.mainReef = parsed.mainReef;
  }
  if (VALID_FORESAILS.includes(parsed.foresail as ForesailType)) {
    state.foresail = parsed.foresail as ForesailType;
  }
  if (!state.mainUp && state.foresail === 'none') {
    state.mainUp = true;
  }
  state.staysailUp = boolOr(parsed.staysailUp, state.staysailUp) && state.foresail !== 'none';
  if (parsed.jibCut && parsed.jibCut in JIB_CUTS) {
    state.jibCut = parsed.jibCut as JibCutId;
  }
  if (parsed.asymCut && parsed.asymCut in ASYM_CUTS) {
    state.asymCut = parsed.asymCut as AsymCutId;
  }
  if (parsed.symCut && parsed.symCut in SYM_CUTS) {
    state.symCut = parsed.symCut as SymCutId;
  }
  state.wingOnWing = boolOr(parsed.wingOnWing, state.wingOnWing) && state.mainUp && state.foresail === 'genoa';
  state.twsKnots = numOr(parsed.twsKnots, state.twsKnots, 5, 30);
  state.signedTwaDeg = numOr(parsed.signedTwaDeg, state.signedTwaDeg, -178, 178);
  state.windVariability = boolOr(parsed.windVariability, state.windVariability);
  state.autoTrim = boolOr(parsed.autoTrim, state.autoTrim);
  state.maneuver.active = false;
  if (resetHeading) {
    state.boatHeadingRad = 0;
    state.boatPosX = 0;
    state.boatPosZ = 0;
  }
  state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;

  if (parsed.main && typeof parsed.main === 'object') {
    const m = parsed.main;
    state.main.mainSheet = numOr(m.mainSheet, state.main.mainSheet, 0, 1);
    state.main.traveler = numOr(m.traveler, state.main.traveler, -1, 1);
    state.main.mainCunningham = numOr(m.mainCunningham, state.main.mainCunningham, 0, 1);
    state.main.mainHalyard = numOr(m.mainHalyard, state.main.mainHalyard, 0, 1);
    state.main.outhaul = numOr(m.outhaul, state.main.outhaul, 0, 1);
    state.main.boomVang = numOr(m.boomVang, state.main.boomVang, 0, 1);
    state.main.leechLine = numOr(m.leechLine, state.main.leechLine, 0, 1);
    state.main.backstay = numOr(m.backstay, state.main.backstay, 0, 1);
    state.main.mastRake = numOr(m.mastRake, state.main.mastRake, -1, 1);
  }

  if (parsed.genoa && typeof parsed.genoa === 'object') {
    const g = parsed.genoa;
    state.genoa.jibSheet = numOr(g.jibSheet, state.genoa.jibSheet, 0, 1);
    state.genoa.jibCunningham = numOr(g.jibCunningham, state.genoa.jibCunningham, 0, 1);
    state.genoa.jibHalyard = numOr(g.jibHalyard, state.genoa.jibHalyard, 0, 1);
    state.genoa.jibCar = numOr(g.jibCar, state.genoa.jibCar, 0, 1);
    state.genoa.furlAmount = numOr(g.furlAmount, state.genoa.furlAmount, 0, 1);
    state.genoa.useInhauler = boolOr(g.useInhauler, state.genoa.useInhauler);
    state.genoa.inhauler = numOr(g.inhauler, state.genoa.inhauler, 0, 1);
    state.genoa.useOuthauler = boolOr(g.useOuthauler, state.genoa.useOuthauler);
    state.genoa.outhauler = numOr(g.outhauler, state.genoa.outhauler, 0, 1);
  }

  if (parsed.spinnaker && typeof parsed.spinnaker === 'object') {
    const sp = parsed.spinnaker;
    state.spinnaker.spinSheet = numOr(sp.spinSheet, state.spinnaker.spinSheet, 0, 1);
    state.spinnaker.spinGuy = numOr(sp.spinGuy, state.spinnaker.spinGuy, 0, 1);
    state.spinnaker.spinTackLine = numOr(sp.spinTackLine, state.spinnaker.spinTackLine, 0, 1);
    state.spinnaker.spinHalyard = numOr(sp.spinHalyard, state.spinnaker.spinHalyard, 0, 1);
    state.spinnaker.useSnufferSock = boolOr(sp.useSnufferSock, state.spinnaker.useSnufferSock);
    state.spinnaker.snufferSock = state.spinnaker.useSnufferSock
      ? numOr(sp.snufferSock, state.spinnaker.snufferSock, 0, 1)
      : 0;
    state.spinnaker.spinTwingSheet = numOr(sp.spinTwingSheet, state.spinnaker.spinTwingSheet, 0, 1);
    state.spinnaker.spinTwingGuy = numOr(sp.spinTwingGuy, state.spinnaker.spinTwingGuy, 0, 1);
    state.spinnaker.poleToppingLift = numOr(sp.poleToppingLift, state.spinnaker.poleToppingLift, 0, 1);
    state.spinnaker.poleDownhaul = numOr(sp.poleDownhaul, state.spinnaker.poleDownhaul, 0, 1);
    state.spinnaker.poleCar = numOr(sp.poleCar, state.spinnaker.poleCar, 0, 1);
  }

  if (parsed.toggles && typeof parsed.toggles === 'object') {
    const t = parsed.toggles;
    state.toggles.stripes = boolOr(t.stripes, state.toggles.stripes);
    state.toggles.telltales = boolOr(t.telltales, state.toggles.telltales);
    state.toggles.lines = boolOr(t.lines, state.toggles.lines);
    state.toggles.pressure = boolOr(t.pressure, state.toggles.pressure);
    state.toggles.wireframe = boolOr(t.wireframe, state.toggles.wireframe);
    state.toggles.flow = boolOr(t.flow, state.toggles.flow);
    state.toggles.compass = boolOr(t.compass, state.toggles.compass);
    state.toggles.darkMode = boolOr(t.darkMode, state.toggles.darkMode);
  }

  if (parsed.staysail && typeof parsed.staysail === 'object') {
    const gs = parsed.staysail;
    state.staysail.gsSheet = numOr(gs.gsSheet, state.staysail.gsSheet, 0, 1);
    state.staysail.gsHalyard = numOr(gs.gsHalyard, state.staysail.gsHalyard, 0, 1);
    state.staysail.gsLead = numOr(gs.gsLead, state.staysail.gsLead, 0, 1);
  }

  if (parsed.collapsedPanels && typeof parsed.collapsedPanels === 'object') {
    const cp = parsed.collapsedPanels;
    state.collapsedPanels.main = boolOr(cp.main, state.collapsedPanels.main);
    state.collapsedPanels.genoa = boolOr(cp.genoa, state.collapsedPanels.genoa);
    state.collapsedPanels.spinnaker = boolOr(cp.spinnaker, state.collapsedPanels.spinnaker);
    state.collapsedPanels.staysail = boolOr(cp.staysail, state.collapsedPanels.staysail);
  }

  return cameraPreset;
}

function summarizeSailCloth(
  totals: ClothAeroTotals,
  profiles: SailSliceProfile[],
  includeCavity = false
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    driveForceN: roundTo(totals.driveForceN, 1),
    sideForceN: roundTo(totals.sideForceN, 1),
    heelMomentNm: roundTo(totals.heelMomentNm, 1),
    avgEfficiency: roundTo(totals.avgEfficiency, 3),
    luffingFrac: roundTo(totals.luffingFrac, 3),
    stallFrac: roundTo(totals.stallFrac, 3),
    shadowFrac: roundTo(totals.shadowFrac, 3),
    backwindFrac: roundTo(totals.backwindFrac, 3),
    profiles: profiles.map((p) => ({
      heightFrac: roundTo(p.heightFrac, 2),
      depthPct: roundTo(p.depthPct, 1),
      draftPosPct: roundTo(p.draftPosPct, 1),
      chordAngleDeg: roundTo(p.chordAngleDeg, 1),
    })),
  };
  if (includeCavity) {
    summary.cavityPressure = roundTo(totals.cavityPressure, 3);
    summary.cavityChoke = roundTo(totals.cavityChoke, 3);
  }
  return summary;
}

/**
 * Builds a clean, paste-friendly JSON snapshot of all current simulator settings
 * plus live physics/cloth telemetry for bug reports and debugging.
 */
export function buildDevExportSnapshot(
  state: AppState,
  cameraPreset: CameraPreset,
  phys: PhysicsOutput | null,
  live: LiveSailTelemetry | null
): string {
  const snapshot: DevSettingsSnapshot = {
    schema: 'sail-control-studio-dev-snapshot',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: buildSettingsPayload(state, cameraPreset, true),
  };

  if (phys) {
    const activeCloth: Record<string, unknown> = {};
    if (live) {
      if (phys.main.active) {
        activeCloth.main = summarizeSailCloth(live.mainTotals, live.mainProfiles);
      }
      if (phys.genoa.active) {
        activeCloth.genoa = summarizeSailCloth(live.genoaTotals, live.genoaProfiles);
      }
      if (phys.spinnaker.active) {
        activeCloth.spinnaker = summarizeSailCloth(live.spinTotals, live.spinProfiles, true);
      }
      if (phys.staysail.active) {
        activeCloth.staysail = summarizeSailCloth(live.staysailTotals, live.staysailProfiles);
      }
    }

    snapshot.telemetry = {
      boatHeadingDeg: roundTo((((-radToDeg(state.boatHeadingRad)) % 360) + 360) % 360, 1),
      boatPosM: [roundTo(state.boatPosX, 1), roundTo(state.boatPosZ, 1)],
      absTwaDeg: roundTo(phys.absTwaDeg, 1),
      effectiveTwsKnots: roundTo(phys.effectiveTwsKnots, 2),
      windShiftDeg: roundTo(phys.windShiftDeg, 1),
      windGustDeltaKnots: roundTo(phys.windGustDeltaKnots, 2),
      shearDeckTwsKnots: roundTo(phys.shearDeckTwsKnots, 2),
      shearHeadTwsKnots: roundTo(phys.shearHeadTwsKnots, 2),
      shearTwistDeg: roundTo(phys.shearTwistDeg, 1),
      absAwaDeg: roundTo(phys.absAwaDeg, 1),
      awsKnots: roundTo(phys.awsKnots, 2),
      boatSpeedKnots: roundTo(phys.boatSpeedKnots, 2),
      heelDeg: roundTo(Math.abs(radToDeg(phys.heelRad)), 1),
      totalEfficiency: roundTo(phys.totalEfficiency, 3),
      ...(live
        ? {
            aeroEfficiency: roundTo(live.aeroEfficiency, 3),
            spinFillFactor: roundTo(live.spinFillFactor, 3),
          }
        : {}),
      diagnostics: phys.diagnostics.map((d) => ({
        sail: d.sail,
        status: d.status,
        summary: d.summary,
        metrics: d.metrics,
      })),
      ...(live ? { cloth: activeCloth } : {}),
    };
  }

  return JSON.stringify(snapshot, null, 2);
}

/**
 * Parses and applies either a full DevSettingsSnapshot or a bare PersistedSettings JSON object
 * into `state`. Returns the restored camera preset or an error message if invalid.
 */
export function importDevSettingsJson(
  state: AppState,
  jsonText: string,
  fallbackCamera: CameraPreset
): { ok: boolean; cameraPreset: CameraPreset; error?: string } {
  const trimmed = jsonText.trim();
  if (!trimmed) {
    return { ok: false, cameraPreset: fallbackCamera, error: 'Paste JSON before loading.' };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { ok: false, cameraPreset: fallbackCamera, error: `Invalid JSON: ${msg}` };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, cameraPreset: fallbackCamera, error: 'Expected a JSON object.' };
  }

  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? (obj.settings as Partial<PersistedSettings>)
      : (obj as Partial<PersistedSettings>);

  const hasRecognizedKey = Object.keys(candidate).some((k) => KNOWN_SETTINGS_KEYS.has(k));
  if (!hasRecognizedKey) {
    return {
      ok: false,
      cameraPreset: fallbackCamera,
      error: 'No recognized Sail Control Studio settings found in JSON.',
    };
  }

  const cameraPreset = applySettingsObject(state, candidate, fallbackCamera, false);
  return { ok: true, cameraPreset };
}

/**
 * Loads persisted settings from localStorage and merges them safely into `state`.
 * Returns the restored camera preset (defaults to 'quarter').
 */
export function loadSavedSettings(state: AppState): CameraPreset {
  const fallbackCamera: CameraPreset = 'quarter';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallbackCamera;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    if (!parsed || typeof parsed !== 'object') return fallbackCamera;
    return applySettingsObject(state, parsed, fallbackCamera, true);
  } catch {
    // Ignore storage access or JSON parse errors (e.g. private browsing)
  }
  return fallbackCamera;
}

/**
 * Persists all user-configurable sail, wind, rig, and display settings to localStorage.
 */
export function saveSettings(state: AppState, cameraPreset: CameraPreset): void {
  try {
    const payload = buildSettingsPayload(state, cameraPreset, false);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota / security errors gracefully
  }
}
