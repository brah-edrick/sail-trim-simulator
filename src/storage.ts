import { clamp, degToRad } from './physics';
import {
  ASYM_CUTS,
  AppState,
  AsymCutId,
  CameraPreset,
  ForesailType,
  KiteHoistType,
  MainReefLevel,
  RigType,
  SYM_CUTS,
  SymCutId,
} from './types';

const STORAGE_KEY = 'sail-control-studio:settings:v1';

interface PersistedSettings {
  version: 1;
  cameraPreset: CameraPreset;
  rigType: RigType;
  kiteHoist: KiteHoistType;
  bowsprit: boolean;
  mainUp: boolean;
  mainReef: MainReefLevel;
  foresail: ForesailType;
  staysailUp: boolean;
  asymCut: AsymCutId;
  symCut: SymCutId;
  wingOnWing: boolean;
  twsKnots: number;
  signedTwaDeg: number;
  main: AppState['main'];
  genoa: AppState['genoa'];
  spinnaker: AppState['spinnaker'];
  staysail: AppState['staysail'];
  toggles: AppState['toggles'];
  collapsedPanels: AppState['collapsedPanels'];
}

const VALID_CAMERAS: CameraPreset[] = ['quarter', 'leech', 'top', 'bow', 'helm'];
const VALID_RIGS: RigType[] = ['fractional', 'masthead'];
const VALID_HOISTS: KiteHoistType[] = ['masthead', 'fractional'];
const VALID_FORESAILS: ForesailType[] = ['none', 'genoa', 'asym', 'sym', 'asym_pole'];

function numOr(val: unknown, fallback: number, min: number, max: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? clamp(val, min, max) : fallback;
}

function boolOr(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

/**
 * Loads persisted settings from localStorage and merges them safely into `state`.
 * Returns the restored camera preset (defaults to 'quarter').
 */
export function loadSavedSettings(state: AppState): CameraPreset {
  let cameraPreset: CameraPreset = 'quarter';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return cameraPreset;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    if (!parsed || typeof parsed !== 'object') return cameraPreset;

    if (VALID_CAMERAS.includes(parsed.cameraPreset as CameraPreset)) {
      cameraPreset = parsed.cameraPreset as CameraPreset;
    }
    if (VALID_RIGS.includes(parsed.rigType as RigType)) {
      state.rigType = parsed.rigType as RigType;
    }
    if (VALID_HOISTS.includes(parsed.kiteHoist as KiteHoistType)) {
      state.kiteHoist = state.rigType === 'masthead' ? 'masthead' : (parsed.kiteHoist as KiteHoistType);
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
    if (parsed.asymCut && parsed.asymCut in ASYM_CUTS) {
      state.asymCut = parsed.asymCut as AsymCutId;
    }
    if (parsed.symCut && parsed.symCut in SYM_CUTS) {
      state.symCut = parsed.symCut as SymCutId;
    }
    state.wingOnWing = boolOr(parsed.wingOnWing, state.wingOnWing) && state.mainUp && state.foresail === 'genoa';
    state.twsKnots = numOr(parsed.twsKnots, state.twsKnots, 5, 30);
    state.signedTwaDeg = numOr(parsed.signedTwaDeg, state.signedTwaDeg, -178, 178);
    state.boatHeadingRad = 0;
    state.worldWindFromRad = degToRad(state.signedTwaDeg);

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
  } catch {
    // Ignore storage access or JSON parse errors (e.g. private browsing)
  }
  return cameraPreset;
}

/**
 * Persists all user-configurable sail, wind, rig, and display settings to localStorage.
 */
export function saveSettings(state: AppState, cameraPreset: CameraPreset): void {
  try {
    const payload: PersistedSettings = {
      version: 1,
      cameraPreset,
      rigType: state.rigType,
      kiteHoist: state.kiteHoist,
      bowsprit: state.bowsprit,
      mainUp: state.mainUp,
      mainReef: state.mainReef,
      foresail: state.foresail,
      staysailUp: state.staysailUp,
      asymCut: state.asymCut,
      symCut: state.symCut,
      wingOnWing: state.wingOnWing,
      twsKnots: state.twsKnots,
      signedTwaDeg: state.signedTwaDeg,
      main: { ...state.main },
      genoa: { ...state.genoa },
      spinnaker: { ...state.spinnaker },
      staysail: { ...state.staysail },
      toggles: { ...state.toggles },
      collapsedPanels: { ...state.collapsedPanels },
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota / security errors gracefully
  }
}
