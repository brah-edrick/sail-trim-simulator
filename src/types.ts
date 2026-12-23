export type RigType = 'fractional' | 'masthead';
export type KiteHoistType = 'masthead' | 'fractional';
export type ForesailType = 'none' | 'genoa' | 'asym' | 'sym' | 'asym_pole';
export type SpinnakerType = 'none' | 'asym' | 'sym' | 'asym_pole';
export type AsymCutId = 'A1' | 'A2' | 'A3' | 'A4';
export type SymCutId = 'S1' | 'S2' | 'S3' | 'S4';
export type JibCutId = 'J1' | 'J2' | 'J3' | 'J4';
export type MainReefLevel = 0 | 1 | 2 | 3;

export interface JibCutSpec {
  id: JibCutId;
  label: string;
  shortLabel: string;
  lpLabel: string;
  shortDesc: string;
  clothWeightOz: number;     // Racing laminate weight in oz/yd² (5.5 light .. 13.5 heavy storm)
  arealDensityKgM2: number;  // Physical areal mass (kg/m²)
  clewSheetMassKg: number;   // Hanging clew hardware & sheet weight (kg)
  footScale: number;         // Foot length multiplier relative to baseline J2 (1.00)
  hoistFrac: number;         // Forestay hoist fraction (1.00 full .. 0.74 J4 storm)
  clewHeightOffset: number;  // Clew elevation offset in meters (-0.32 deck-sweeper .. +0.76 high storm clew)
  camberDelta: number;       // Built-in draft depth delta (+0.024 deep light air .. -0.036 flat storm)
  areaScale: number;         // Relative sail area factor for polar & heeling moment
  idealMinTws: number;
  idealMaxTws: number;
  accentColor: string;
}

export const JIB_CUTS: Record<JibCutId, JibCutSpec> = {
  J1: {
    id: 'J1',
    label: 'J1 Light Genoa',
    shortLabel: 'Light',
    lpLabel: '150% / 118% LP',
    shortDesc: '5.5 oz full-hoist deck-sweeping genoa — max light-air power (5–12 kt)',
    clothWeightOz: 5.5,
    arealDensityKgM2: 0.20,
    clewSheetMassKg: 0.90,
    footScale: 1.12,
    hoistFrac: 1.00,
    clewHeightOffset: -0.32,
    camberDelta: 0.024,
    areaScale: 1.14,
    idealMinTws: 5,
    idealMaxTws: 12,
    accentColor: '#38bdf8',
  },
  J2: {
    id: 'J2',
    label: 'J2 Medium AP',
    shortLabel: 'Med AP',
    lpLabel: '135% / 108% LP',
    shortDesc: '8.0 oz all-purpose overlapping headsail — balanced pointing & drive (10–18 kt)',
    clothWeightOz: 8.0,
    arealDensityKgM2: 0.28,
    clewSheetMassKg: 1.15,
    footScale: 1.00,
    hoistFrac: 1.00,
    clewHeightOffset: 0.0,
    camberDelta: 0.0,
    areaScale: 1.00,
    idealMinTws: 10,
    idealMaxTws: 18,
    accentColor: '#10b981',
  },
  J3: {
    id: 'J3',
    label: 'J3 Heavy Blade',
    shortLabel: 'Blade',
    lpLabel: '98% Blade',
    shortDesc: '10.5 oz flat non-overlapping blade — cuts heel & points high in fresh breeze (16–24 kt)',
    clothWeightOz: 10.5,
    arealDensityKgM2: 0.36,
    clewSheetMassKg: 1.25,
    footScale: 0.80,
    hoistFrac: 0.92,
    clewHeightOffset: 0.34,
    camberDelta: -0.022,
    areaScale: 0.78,
    idealMinTws: 16,
    idealMaxTws: 24,
    accentColor: '#f59e0b',
  },
  J4: {
    id: 'J4',
    label: 'J4 Storm Jib',
    shortLabel: 'Heavy',
    lpLabel: '72% Heavy',
    shortDesc: '13.5 oz compact high-clew heavy jib — low CE for control in 22–30+ kt',
    clothWeightOz: 13.5,
    arealDensityKgM2: 0.46,
    clewSheetMassKg: 1.35,
    footScale: 0.62,
    hoistFrac: 0.74,
    clewHeightOffset: 0.76,
    camberDelta: -0.036,
    areaScale: 0.54,
    idealMinTws: 22,
    idealMaxTws: 32,
    accentColor: '#ef4444',
  },
};

export interface KiteCutSpec {
  id: AsymCutId | SymCutId;
  kind: 'asym' | 'sym';
  label: string;
  shortDesc: string;
  clothWeightOz: number;     // Sailmaker ripstop nylon weight in oz/yd² (0.5 light .. 1.5 heavy storm)
  arealDensityKgM2: number;  // Physical areal mass incl. seams/tapes (kg/m²)
  sheetMassKg: number;       // Hanging clew hardware + unsupported sheet weight (kg)
  sfMeters: number;          // Real foot cloth length (SF)
  smgRatio: number;          // Real Mid-Girth / Foot ratio (SMG / SF, e.g. 0.78 reacher .. 1.02 runner)
  draftPos: number;          // Horizontal draft position (0.34-0.40 Asym, 0.50 Sym)
  luffRound: number;         // Forward/windward luff round projection (stronger on runners, flatter on reachers)
  leechRound: number;        // Leech edge round (equal to luffRound on Sym; much straighter/smaller on Asym!)
  clewRiseMeters: number;    // Flattened clew elevation above tack (0m on Sym; 1.50–2.00m on Asym!)
  fullnessMult: number;      // Belly depth multiplier
  areaScale: number;         // Overall kite size multiplier
  idealMinTwa: number;       // Optimal TWA lower bound
  idealMaxTwa: number;       // Optimal TWA upper bound
  idealTwsMid: number;       // Sweet-spot TWS
  colors: [string, string, string]; // 3-stop distinct cloth gradient
  stripeColor: string;       // Crisp vertical draft stripe color
}

export const ASYM_CUTS: Record<AsymCutId, KiteCutSpec> = {
  A1: {
    id: 'A1',
    kind: 'asym',
    label: 'A1 Light VMG',
    shortDesc: '0.5 oz ultralight nylon, SMG 83% (1.75×J) — floats & fills in light air',
    clothWeightOz: 0.5,
    arealDensityKgM2: 0.030,
    sheetMassKg: 0.45,
    sfMeters: 8.35,
    smgRatio: 0.83,
    draftPos: 0.36,
    luffRound: 1.30,
    leechRound: 0.22,
    clewRiseMeters: 1.80,
    fullnessMult: 0.84,
    areaScale: 0.98,
    idealMinTwa: 74,
    idealMaxTwa: 122,
    idealTwsMid: 9,
    colors: ['#1d4ed8', '#3b82f6', '#dbeafe'],
    stripeColor: '#0f172a',
  },
  A2: {
    id: 'A2',
    kind: 'asym',
    label: 'A2 Runner',
    shortDesc: '0.75 oz runner, SMG 98% (1.94×J) — deep windward-projecting luff',
    clothWeightOz: 0.75,
    arealDensityKgM2: 0.044,
    sheetMassKg: 0.62,
    sfMeters: 9.25,
    smgRatio: 0.98,
    draftPos: 0.40,
    luffRound: 1.82,
    leechRound: 0.38,
    clewRiseMeters: 1.60,
    fullnessMult: 1.12,
    areaScale: 1.08,
    idealMinTwa: 112,
    idealMaxTwa: 158,
    idealTwsMid: 14,
    colors: ['#dc2626', '#f97316', '#fde047'],
    stripeColor: '#0f172a',
  },
  A3: {
    id: 'A3',
    kind: 'asym',
    label: 'A3 Reacher',
    shortDesc: '0.9 oz reacher, SMG 78% (1.65×J) — straight luff, high clew, tight exit',
    clothWeightOz: 0.9,
    arealDensityKgM2: 0.055,
    sheetMassKg: 0.74,
    sfMeters: 7.85,
    smgRatio: 0.78,
    draftPos: 0.34,
    luffRound: 0.94,
    leechRound: 0.14,
    clewRiseMeters: 2.00,
    fullnessMult: 0.76,
    areaScale: 0.92,
    idealMinTwa: 70,
    idealMaxTwa: 126,
    idealTwsMid: 16,
    colors: ['#047857', '#10b981', '#a7f3d0'],
    stripeColor: '#0f172a',
  },
  A4: {
    id: 'A4',
    kind: 'asym',
    label: 'A4 Heavy Run',
    shortDesc: '1.5 oz heavy nylon, SMG 92% (1.72×J) — heavier cloth for fresh breeze',
    clothWeightOz: 1.5,
    arealDensityKgM2: 0.086,
    sheetMassKg: 1.20,
    sfMeters: 8.20,
    smgRatio: 0.92,
    draftPos: 0.39,
    luffRound: 1.52,
    leechRound: 0.30,
    clewRiseMeters: 1.50,
    fullnessMult: 0.95,
    areaScale: 0.88,
    idealMinTwa: 120,
    idealMaxTwa: 162,
    idealTwsMid: 23,
    colors: ['#1e3a8a', '#f59e0b', '#fef3c7'],
    stripeColor: '#0f172a',
  },
};

export const SYM_CUTS: Record<SymCutId, KiteCutSpec> = {
  S1: {
    id: 'S1',
    kind: 'sym',
    label: 'S1 Light VMG',
    shortDesc: '0.5 oz ultralight sym, SMG 94% (1.83×J) — floats & fills in light air',
    clothWeightOz: 0.5,
    arealDensityKgM2: 0.030,
    sheetMassKg: 0.45,
    sfMeters: 8.75,
    smgRatio: 0.94,
    draftPos: 0.50,
    luffRound: 1.24,
    leechRound: 1.24,
    clewRiseMeters: 0,
    fullnessMult: 0.94,
    areaScale: 1.00,
    idealMinTwa: 94,
    idealMaxTwa: 155,
    idealTwsMid: 9,
    colors: ['#7c3aed', '#c026d3', '#f5d0fe'],
    stripeColor: '#1e1b4b',
  },
  S2: {
    id: 'S2',
    kind: 'sym',
    label: 'S2 Full Runner',
    shortDesc: '0.75 oz ORC runner, SMG 102% (1.96×J) — wide dome straddling forestay',
    clothWeightOz: 0.75,
    arealDensityKgM2: 0.044,
    sheetMassKg: 0.62,
    sfMeters: 9.35,
    smgRatio: 1.02,
    draftPos: 0.50,
    luffRound: 1.56,
    leechRound: 1.56,
    clewRiseMeters: 0,
    fullnessMult: 1.18,
    areaScale: 1.08,
    idealMinTwa: 118,
    idealMaxTwa: 178,
    idealTwsMid: 14,
    colors: ['#0e7490', '#06b6d4', '#cffafe'],
    stripeColor: '#0f172a',
  },
  S3: {
    id: 'S3',
    kind: 'sym',
    label: 'S3 Reacher',
    shortDesc: '0.9 oz reaching sym, SMG 84% (1.71×J) — narrow shoulders for reaching',
    clothWeightOz: 0.9,
    arealDensityKgM2: 0.055,
    sheetMassKg: 0.74,
    sfMeters: 8.15,
    smgRatio: 0.84,
    draftPos: 0.50,
    luffRound: 0.88,
    leechRound: 0.88,
    clewRiseMeters: 0,
    fullnessMult: 0.78,
    areaScale: 0.93,
    idealMinTwa: 84,
    idealMaxTwa: 136,
    idealTwsMid: 16,
    colors: ['#ca8a04', '#facc15', '#fef9c3'],
    stripeColor: '#1e293b',
  },
  S4: {
    id: 'S4',
    kind: 'sym',
    label: 'S4 Heavy Run',
    shortDesc: '1.5 oz heavy sym, SMG 91% (1.65×J) — heavier cloth, compact & stable',
    clothWeightOz: 1.5,
    arealDensityKgM2: 0.086,
    sheetMassKg: 1.20,
    sfMeters: 7.85,
    smgRatio: 0.91,
    draftPos: 0.50,
    luffRound: 1.06,
    leechRound: 1.06,
    clewRiseMeters: 0,
    fullnessMult: 0.92,
    areaScale: 0.86,
    idealMinTwa: 126,
    idealMaxTwa: 178,
    idealTwsMid: 24,
    colors: ['#991b1b', '#e11d48', '#ffe4e6'],
    stripeColor: '#0f172a',
  },
};

export type CameraPreset = 'quarter' | 'leech' | 'top' | 'bow' | 'helm';

export type ControlLineId =
  // Mainsail & Rig
  | 'mainSheet'
  | 'traveler'
  | 'mainCunningham'
  | 'mainHalyard'
  | 'outhaul'
  | 'boomVang'
  | 'leechLine'
  | 'backstay'
  | 'mastRake'
  // Genoa / Headsail
  | 'jibSheet'
  | 'jibCunningham'
  | 'jibHalyard'
  | 'jibCar'
  | 'genoaFurler'
  | 'inhauler'
  | 'outhauler'
  // Spinnaker
  | 'spinSheet'
  | 'spinGuy'
  | 'spinTackLine'
  | 'spinHalyard'
  | 'spinSnuffer'
  | 'spinTwingSheet'
  | 'spinTwingGuy'
  | 'poleToppingLift'
  | 'poleDownhaul'
  | 'poleCar'
  // Genoa Staysail (GS)
  | 'gsSheet'
  | 'gsHalyard'
  | 'gsLead';

export interface MainControls {
  mainSheet: number;       // 0 = fully eased, 1 = fully trimmed
  traveler: number;        // -1 = full leeward, 0 = centerline, +1 = full windward
  mainCunningham: number;  // 0 = slack, 1 = max tension
  mainHalyard: number;     // 0 = eased/slack, 1 = full hoist & tight
  outhaul: number;         // 0 = eased (full foot), 1 = tight (flat foot)
  boomVang: number;        // 0 = slack, 1 = max down tension
  leechLine: number;       // 0 = slack (flutter), 0.45 = ideal, 1 = hooked
  backstay: number;        // 0 = slack, 1 = max tension
  mastRake: number;        // -1 = forward, 0 = neutral, +1 = heavy aft rake
}

export interface GenoaControls {
  jibSheet: number;        // 0 = eased, 1 = trimmed hard
  jibCunningham: number;   // 0 = slack, 1 = tight
  jibHalyard: number;      // 0 = slack, 1 = full hoist & tight
  jibCar: number;          // 0 = full aft, 0.5 = mid, 1 = full forward
  furlAmount: number;      // 0 = full unfurled, 1 = completely furled on forestay
  useInhauler: boolean;
  inhauler: number;        // 0 = off, 1 = pulled inboard
  useOuthauler: boolean;
  outhauler: number;       // 0 = off, 1 = pulled outboard to rail
}

export interface SpinnakerControls {
  spinSheet: number;       // 0 = eased, 1 = trimmed tight
  spinGuy: number;         // 0 = eased forward (pole near forestay), 1 = squared aft
  spinTackLine: number;    // 0 = eased (high/projected tack), 1 = trimmed down tight
  spinHalyard: number;     // 0 = eased/lowered, 1 = full hoist
  useSnufferSock: boolean; // Optional snuffer sock & control lines (hidden when disabled)
  snufferSock: number;     // 0 = hoisted open at head, 1 = fully snuffed/doused down to foot
  spinTwingSheet: number;  // 0 = off/high, 1 = pulled down to deck
  spinTwingGuy: number;    // 0 = off/high, 1 = pulled down to deck
  poleToppingLift: number; // 0 = low outer pole end, 0.5 = level, 1 = high outer pole end
  poleDownhaul: number;    // 0 = slack, 1 = tight downhaul/foreguy (symmetrical spinnaker pole only)
  poleCar: number;         // 0 = low on mast, 0.5 = mid, 1 = high on mast
}

export interface StaysailControls {
  gsSheet: number;         // 0 = eased, 1 = trimmed tight
  gsHalyard: number;       // 0 = slack luff, 1 = tight luff
  gsLead: number;          // 0 = aft (open leech), 1 = forward (closed leech)
}

export interface CollapsedPanels {
  main: boolean;
  genoa: boolean;
  spinnaker: boolean;
  staysail: boolean;
}

export interface VisualToggles {
  stripes: boolean;
  telltales: boolean;
  lines: boolean;
  pressure: boolean;
  wireframe: boolean;
  flow: boolean;
  compass: boolean;
  darkMode: boolean;
}

export interface PointOfSailDef {
  id: string;
  label: string;
  twaDeg: number; // Unsigned magnitude 0..180
  shortDesc: string;
}

export interface ManeuverState {
  active: boolean;
  type: 'tack' | 'gybe' | null;
  progress: number;          // 0..1
  duration: number;          // seconds
  startHeadingRad: number;
  targetHeadingRad: number;
  worldWindFromRad: number;
  startTwaDeg: number;
  targetTwaDeg: number;
}

export interface AppState {
  rigType: RigType;
  kiteHoist: KiteHoistType;
  bowsprit: boolean;
  mainUp: boolean;
  mainReef: MainReefLevel;
  foresail: ForesailType;
  staysailUp: boolean;       // Optional Genoa Staysail (GS) hoisted inside foretriangle when a headsail/kite is up
  jibCut: JibCutId;          // Headsail size J1 (Light) .. J4 (Heavy/Storm)
  asymCut: AsymCutId;
  symCut: SymCutId;
  wingOnWing: boolean;
  twsKnots: number;          // Base/mean true wind speed (5..30 kt)
  signedTwaDeg: number;      // Base/mean -178..+178 (+ = Starboard tack, - = Port tack)
  windVariability: boolean;  // Toggle localized 2D wind puffs/lulls & headers/lifts across the water
  autoTrim: boolean;         // Continuously trims active sails to the boat's current course & wind
  boatHeadingRad: number;    // World heading of bow (0 = -Z North, + = Port/Left, - = Stbd/Right)
  boatPosX: number;          // Live world X position on the water (meters)
  boatPosZ: number;          // Live world Z position on the water (meters)
  steerInput: number;        // Live helm steering command (-1 = D/Starboard, 0 = straight, +1 = A/Port)
  worldWindFromRad: number;  // Base world angle wind blows FROM
  main: MainControls;
  genoa: GenoaControls;
  spinnaker: SpinnakerControls;
  staysail: StaysailControls;
  toggles: VisualToggles;
  collapsedPanels: CollapsedPanels;
  highlightedLine: ControlLineId | null;
  maneuver: ManeuverState;
}

export interface SailDiagnostic {
  sail: 'Mainsail' | 'Genoa' | 'Spinnaker' | 'Genoa Staysail (GS)';
  status: 'optimal' | 'warning' | 'alert';
  summary: string;
  metrics: string;
}

export interface RigState {
  rigType: RigType;
  kiteHoist: KiteHoistType;
  forestayMastT: number;     // ~0.83 fractional, ~0.985 masthead
  spinHalyardMastT: number;  // ~0.855 fractional kite, ~0.99 masthead kite
  mastRakeRad: number;       // Positive = aft tilt (static turnbuckle rake)
  mastBend: number;          // Meters of mid-mast forward bow below forestay hounds
  houndPullAft: number;      // Meters of aft pull at forestay hounds when backstay tensions headstay
  forestaySag: number;       // Meters of leeward/aft sag at mid forestay
  mastHeight: number;
  mastBaseZ: number;
  mastBaseY: number;
  bowspritOut: number;       // 0 or 1
  bowspritTipLocal: [number, number, number];
  polePresent: boolean;
  poleDetached: boolean;     // True when pole jaws are tripped off the sail during a Sym dip-pole gybe!
  poleYawRad: number;        // Signed angle from bow toward windward/aft
  polePitchRad: number;      // Outer end elevation angle
  poleInboardY: number;      // Pole car height on mast
  poleLength: number;
  poleTipLocal: [number, number, number];
}

export interface MainAeroState {
  active: boolean;
  reefLevel: MainReefLevel;
  reefCutV: number;          // Fraction of full mainsail chopped off bottom (0, 0.18, 0.36, 0.54)
  hoistScale: number;        // 1 - reefCutV (1.00 Full, 0.82 Reef 1, 0.64 Reef 2, 0.46 Reef 3)
  footScale: number;         // Exact full-sail chord ratio at vFull = reefCutV
  roachScale: number;        // Rig roach factor (constant across reefs — sail is chopped, not scaled!)
  boomAngleRad: number;      // Signed yaw from centerline (leeward side)
  boomPitchRad: number;      // Slight upward lift when sheet & vang eased
  travelerX: number;         // Car X position on track
  camberDepth: number;       // Max camber ratio (0.04..0.22)
  footCamber: number;        // Lower camber ratio driven by outhaul
  draftPos: number;          // 0.30..0.60 (fraction aft from luff)
  twistRad: number;          // Total head-to-foot twist in radians
  leechHook: number;         // 0..+0.085 (positive = hooked to windward)
  leechFlutter: number;      // 0..1 flutter amplitude when leech line slack
  luffWrinkles: number;      // 0..1 horizontal speed wrinkles when halyard/cunningham slack
  headDrop: number;          // Meters dropped when halyard eased
  luffingAmount: number;     // 0..1 intensity of luffing/flogging
  stallAmount: number;       // 0..1 intensity of leech stall
  efficiency: number;        // 0..1
  aoaFootDeg: number;
  aoaMidDeg: number;
  aoaHeadDeg: number;
  leechTelltaleFlow: number[]; // Per height: +1 smooth aft, 0 stall/wrap, -1 luffing
}

export interface GenoaAeroState {
  active: boolean;
  cutId: JibCutId;           // J1..J4 headsail size
  hoistScale: number;        // Forestay hoist fraction (1.00 J1/J2, 0.92 J3, 0.74 J4)
  areaScale: number;         // Relative area multiplier (1.14 J1 .. 0.54 J4)
  furlAmount: number;        // 0 = full, 1 = fully rolled onto forestay
  furlScale: number;         // 1 - furlAmount (visible sail exposure)
  sideSign: 1 | -1;          // Leeward normally, or windward when Wing-on-Wing!
  wingOnWingActive: boolean;
  whiskerInboardLocal: [number, number, number];
  blanketing: number;        // 0..1 mainsail shadow collapse when running same-side
  footLength: number;        // Larger overlapping genoa on masthead rig
  clewLocal: [number, number, number];
  leadPointLocal: [number, number, number];
  carLocal: [number, number, number];
  camberDepth: number;       // 0.06..0.22
  draftPos: number;          // 0.30..0.58
  twistRad: number;
  luffWrinkles: number;
  headDrop: number;
  luffingAmount: number;
  stallAmount: number;
  efficiency: number;
  sheetingAngleDeg: number;
  windwardTelltale: number[];
  leewardTelltale: number[];
  leechTelltale: number[];
}

export interface SpinnakerAeroState {
  active: boolean;
  type: SpinnakerType;
  cutId: AsymCutId | SymCutId;
  snufferSock: number;       // 0 = hoisted open, 1 = fully snuffed/doused
  sockBottomV: number;       // Normalized height v in [0, 1] of the snuffer mouth bell
  areaScale: number;
  sfMeters: number;          // Real foot cloth length (SF)
  smgMeters: number;         // Real mid-girth cloth width (SMG)
  draftPos: number;          // Horizontal draft position (0.36-0.42 Asym, 0.50 Sym)
  luffRound: number;         // Effective luff projection (responds to tackline & cut!)
  tackAnchorLocal: [number, number, number]; // Bowsprit tip, stemhead, or pole tip
  tackLocal: [number, number, number];
  clewLocal: [number, number, number];
  headLocal: [number, number, number];
  sheetLeadLocal: [number, number, number];
  guyLeadLocal: [number, number, number];
  fullness: number;          // 0.12..1.15 billow factor
  shoulderWidth: number;     // Width multiplier
  luffCurl: number;          // 0..1 inward curl along leading edge
  collapseAmount: number;    // 0..1 full deflation/inversion/gravity sag
  overTrim: number;          // 0..1 choked/over-sheeted
  blanketing: number;        // 0..1 mainsail wind shadow collapse
  rollOscillation: number;   // -1..1 side-to-side instability
  idealSheet: number;        // 0..1 razor-edge ideal sheet trim for current AWA & cut
  efficiency: number;
  luffTelltale: number[];
  leechTelltale: number[];
}

export interface StaysailAeroState {
  active: boolean;
  sideSign: 1 | -1;
  stayMastT: number;
  tackLocal: [number, number, number];
  headLocal: [number, number, number];
  clewLocal: [number, number, number];
  leadPointLocal: [number, number, number];
  footLength: number;
  camberDepth: number;
  draftPos: number;
  twistRad: number;
  luffingAmount: number;
  stallAmount: number;
  efficiency: number;
  sheetingAngleDeg: number;
  windwardTelltale: number[];
  leewardTelltale: number[];
  leechTelltale: number[];
}

export interface PhysicsOutput {
  tackSign: 1 | -1;          // +1 = Starboard tack (wind from +X), -1 = Port tack (wind from -X)
  leewardSign: 1 | -1;       // -tackSign
  effectiveTwsKnots: number; // Live 10m TWS at boat's world position (includes localized puffs/lulls)
  effectiveSignedTwaDeg: number; // Live signed TWA at boat's world position (includes localized headers/lifts)
  worldShiftDeg: number;     // Live localized world wind direction shift (+ = clockwise/veering)
  windShiftDeg: number;      // Live shift relative to base TWA on current tack (+ = LIFT, - = HEADER)
  windGustDeltaKnots: number;// Live wind speed delta from base TWS (+ = PUFF/GUST, - = LULL)
  shearDeckTwsKnots: number; // True wind speed near water/deck (y=1.5m) from water-surface MABL shear
  shearHeadTwsKnots: number; // True wind speed at masthead (y=14.8m)
  shearTwistDeg: number;     // Apparent wind angle twist (deg) from deck (1.5m) to masthead (14.8m)
  waterRoughnessZ0M: number; // Charnock sea-surface aerodynamic roughness length z0 (m)
  absTwaDeg: number;
  signedAwaDeg: number;
  absAwaDeg: number;
  awsKnots: number;
  boatSpeedKnots: number;
  heelRad: number;
  whiteSailHeelRad: number;   // Heel from Mainsail + Genoa + GS (without spinnaker)
  spinHeelDeltaRad: number;   // Additional heel contributed by a filled spinnaker (scaled by live cloth fill!)
  pitchRad: number;
  rudderAngleRad: number;
  totalEfficiency: number;
  rig: RigState;
  main: MainAeroState;
  genoa: GenoaAeroState;
  spinnaker: SpinnakerAeroState;
  staysail: StaysailAeroState;
  diagnostics: SailDiagnostic[];
}

export interface SailCapabilities {
  hasMain: boolean;
  hasGenoa: boolean;
  spinnaker: SpinnakerType;
  validPointsOfSail: PointOfSailDef[];
  canTack: boolean;
  canGybe: boolean;
  minTwaDeg: number;
  maxTwaDeg: number;
}

export function getSailCapabilities(state: Pick<AppState, 'mainUp' | 'foresail' | 'bowsprit'>): SailCapabilities {
  const hasMain = state.mainUp;
  const hasGenoa = state.foresail === 'genoa';
  const spinnaker: SpinnakerType =
    state.foresail === 'asym' || state.foresail === 'sym' || state.foresail === 'asym_pole'
      ? state.foresail
      : 'none';

  if (spinnaker === 'asym') {
    // Asym on bowsprit projects cleaner deeper than stemhead asym, still doesn't sail upwind or dead 180° run
    const deepTwa = state.bowsprit ? 152 : 144;
    return {
      hasMain,
      hasGenoa: false,
      spinnaker,
      canTack: false,
      canGybe: true,
      minTwaDeg: 72,
      maxTwaDeg: state.bowsprit ? 160 : 152,
      validPointsOfSail: [
        { id: 'tight_reach', label: 'Tight Reach', twaDeg: 88, shortDesc: 'Tight tackline, flat luff' },
        { id: 'beam_reach', label: 'Beam Reach', twaDeg: 102, shortDesc: 'Fast asymmetric reaching' },
        { id: 'broad_reach', label: 'Broad Reach', twaDeg: 132, shortDesc: 'Optimal downwind VMG' },
        { id: 'deep_reach', label: 'Deep Reach', twaDeg: deepTwa, shortDesc: 'Eased tackline, projected shoulders' },
      ],
    };
  }

  if (spinnaker === 'sym') {
    return {
      hasMain,
      hasGenoa: false,
      spinnaker,
      canTack: false,
      canGybe: true,
      minTwaDeg: 85,
      maxTwaDeg: 178,
      validPointsOfSail: [
        { id: 'beam_reach', label: 'Beam Reach', twaDeg: 95, shortDesc: 'Pole forward near forestay' },
        { id: 'broad_reach', label: 'Broad Reach', twaDeg: 130, shortDesc: 'Pole squared ~45° aft' },
        { id: 'deep_reach', label: 'Deep Reach', twaDeg: 155, shortDesc: 'Pole squared well aft' },
        { id: 'dead_run', label: 'Dead Run', twaDeg: 174, shortDesc: 'Pole squared perpendicular to wind' },
      ],
    };
  }

  if (spinnaker === 'asym_pole') {
    return {
      hasMain,
      hasGenoa: false,
      spinnaker,
      canTack: false,
      canGybe: true,
      minTwaDeg: 78,
      maxTwaDeg: 174,
      validPointsOfSail: [
        { id: 'beam_reach', label: 'Beam Reach', twaDeg: 102, shortDesc: 'Pole forward, tackline snug' },
        { id: 'broad_reach', label: 'Broad Reach', twaDeg: 130, shortDesc: 'Pole rotated windward' },
        { id: 'deep_reach', label: 'Deep Reach', twaDeg: 154, shortDesc: 'Tack projected clear of main' },
        { id: 'dead_run', label: 'Dead Run', twaDeg: 170, shortDesc: 'Pole squared aft for deep VMG' },
      ],
    };
  }

  // Upwind / white sails (Main + Genoa, Main Only, Genoa Only)
  return {
    hasMain,
    hasGenoa,
    spinnaker: 'none',
    canTack: true,
    canGybe: true,
    minTwaDeg: 35,
    maxTwaDeg: 176,
    validPointsOfSail: [
      { id: 'close_hauled', label: 'Close Hauled', twaDeg: hasMain && hasGenoa ? 42 : 45, shortDesc: 'Upwind beating' },
      { id: 'close_reach', label: 'Close Reach', twaDeg: 62, shortDesc: 'Fast footing angle' },
      { id: 'beam_reach', label: 'Beam Reach', twaDeg: 90, shortDesc: 'Wind abeam, max power' },
      { id: 'broad_reach', label: 'Broad Reach', twaDeg: 130, shortDesc: 'Downwind reaching' },
      { id: 'dead_run', label: 'Run', twaDeg: 168, shortDesc: 'Deep downwind' },
    ],
  };
}

export interface SliderMeta {
  id: ControlLineId;
  group: 'main' | 'genoa' | 'spinnaker' | 'staysail';
  label: string;
  min: number;
  max: number;
  step: number;
  leftLabel: string;
  rightLabel: string;
  effectHint: string;
  color: string;
}

export const CONTROL_METADATA: Record<ControlLineId, SliderMeta> = {
  mainSheet: {
    id: 'mainSheet',
    group: 'main',
    label: 'Main Sheet',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Trimmed',
    effectHint: 'Controls boom angle & leech tension. Trimming pulls boom in and closes upper twist.',
    color: '#38bdf8',
  },
  traveler: {
    id: 'traveler',
    group: 'main',
    label: 'Traveler',
    min: -1,
    max: 1,
    step: 0.01,
    leftLabel: 'Leeward',
    rightLabel: 'Windward',
    effectHint: 'Moves boom athwartships without changing leech tension—ideal for upwind angle of attack.',
    color: '#22d3ee',
  },
  mainCunningham: {
    id: 'mainCunningham',
    group: 'main',
    label: 'Cunningham',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Tight',
    effectHint: 'Tensions lower luff, pulling draft forward, removing wrinkles & slightly opening upper leech.',
    color: '#f59e0b',
  },
  mainHalyard: {
    id: 'mainHalyard',
    group: 'main',
    label: 'Main Halyard',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Hoisted',
    effectHint: 'Sets hoist height and overall luff tension. Easing lets draft shift aft and creates luff wrinkles.',
    color: '#fb923c',
  },
  outhaul: {
    id: 'outhaul',
    group: 'main',
    label: 'Outhaul',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased (Full)',
    rightLabel: 'Tight (Flat)',
    effectHint: 'Tensions the foot along the boom, flattening the lower third of the mainsail.',
    color: '#a78bfa',
  },
  boomVang: {
    id: 'boomVang',
    group: 'main',
    label: 'Boom Vang',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Tight',
    effectHint: 'Pulls boom downward to control leech twist off the wind and induce lower mast bend.',
    color: '#f43f5e',
  },
  leechLine: {
    id: 'leechLine',
    group: 'main',
    label: 'Leech Line',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Hooked',
    effectHint: 'Stops leech flutter when snug; over-tightening hooks the leech to windward and stalls telltales.',
    color: '#ec4899',
  },
  backstay: {
    id: 'backstay',
    group: 'main',
    label: 'Backstay',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Max Tension',
    effectHint: 'Pulls masthead & hounds aft—bending a fractional mast forward to flatten the main while tensioning the headstay to remove jib sag.',
    color: '#ef4444',
  },
  mastRake: {
    id: 'mastRake',
    group: 'main',
    label: 'Mast Rake',
    min: -1,
    max: 1,
    step: 0.01,
    leftLabel: 'Upright',
    rightLabel: 'Aft',
    effectHint: 'Adjusts static fore/aft mast lean (headstay length), shifting Center of Effort and weather helm balance.',
    color: '#facc15',
  },
  jibSheet: {
    id: 'jibSheet',
    group: 'genoa',
    label: 'Genoa Sheet',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Trimmed',
    effectHint: 'Controls headsail angle of attack and slot width with the mainsail.',
    color: '#34d399',
  },
  jibCunningham: {
    id: 'jibCunningham',
    group: 'genoa',
    label: 'Genoa Cunningham',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Tight',
    effectHint: 'Fine-tunes headsail luff tension to pull draft forward in puffs.',
    color: '#fbbf24',
  },
  jibHalyard: {
    id: 'jibHalyard',
    group: 'genoa',
    label: 'Genoa Halyard',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Tight',
    effectHint: 'Controls headsail hoist & luff tension. Tightening pulls draft forward and smooths luff scallops.',
    color: '#fb923c',
  },
  jibCar: {
    id: 'jibCar',
    group: 'genoa',
    label: 'Jib Car Position',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Aft (Open)',
    rightLabel: 'Fwd (Closed)',
    effectHint: 'Forward car pulls clew down (closes upper leech, deeper foot). Aft car flattens foot & opens twist.',
    color: '#60a5fa',
  },
  genoaFurler: {
    id: 'genoaFurler',
    group: 'genoa',
    label: 'Genoa Furler',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Full (0%)',
    rightLabel: 'Furled (100%)',
    effectHint: 'Rolls the headsail onto the forestay foil to reduce area & heel in heavy air; move jib car forward as you furl.',
    color: '#38bdf8',
  },
  inhauler: {
    id: 'inhauler',
    group: 'genoa',
    label: 'Inhauler',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Off',
    rightLabel: 'Inboard',
    effectHint: 'Pulls sheeting lead inboard for closer upwind pointing and a tighter slot.',
    color: '#2dd4bf',
  },
  outhauler: {
    id: 'outhauler',
    group: 'genoa',
    label: 'Outhauler (Barber)',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Off',
    rightLabel: 'Outboard',
    effectHint: 'Pulls sheeting lead outboard to the rail to open the leech and slot when reaching.',
    color: '#c084fc',
  },
  spinSheet: {
    id: 'spinSheet',
    group: 'spinnaker',
    label: 'Spinnaker Sheet',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased (Curl)',
    rightLabel: 'Trimmed',
    effectHint: 'Controls leeward clew. Ease until luff is just on the verge of curling; over-trimming chokes flow.',
    color: '#4ade80',
  },
  spinGuy: {
    id: 'spinGuy',
    group: 'spinnaker',
    label: 'Guy / Afterguy',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Fwd (Forestay)',
    rightLabel: 'Squared Aft',
    effectHint: 'Squares the spinnaker pole aft perpendicular to apparent wind, projecting the sail clear of main shadow.',
    color: '#f87171',
  },
  spinTackLine: {
    id: 'spinTackLine',
    group: 'spinnaker',
    label: 'Tack Line',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased (High)',
    rightLabel: 'Trimmed Down',
    effectHint: 'Trimmed down flattens luff for tighter reaching; eased lifts & projects shoulders windward downwind.',
    color: '#38bdf8',
  },
  spinHalyard: {
    id: 'spinHalyard',
    group: 'spinnaker',
    label: 'Spin Halyard',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Full Hoist',
    effectHint: 'Full hoist for tight reaching; easing slightly projects the head forward & clear of the mainsail.',
    color: '#fb923c',
  },
  spinSnuffer: {
    id: 'spinSnuffer',
    group: 'spinnaker',
    label: 'Snuffer Sock',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Open (Flying)',
    rightLabel: 'Snuffed (Doused)',
    effectHint: 'Slides the fiberglass mouth & fabric sleeve down over the kite from head to foot for controlled dousing & hoists.',
    color: '#e2e8f0',
  },
  spinTwingSheet: {
    id: 'spinTwingSheet',
    group: 'spinnaker',
    label: 'Sheet Twing / Tweaker',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Off (Open)',
    rightLabel: 'Down (Closed)',
    effectHint: 'Pulls active sheet down toward the rail, closing the leech and damping downwind roll.',
    color: '#e879f9',
  },
  spinTwingGuy: {
    id: 'spinTwingGuy',
    group: 'spinnaker',
    label: 'Guy Twing / Tweaker',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Off',
    rightLabel: 'Down (Locked)',
    effectHint: 'Pulls the afterguy down toward the midship rail to widen the sheeting base and damp pole bounce.',
    color: '#f472b6',
  },
  poleToppingLift: {
    id: 'poleToppingLift',
    group: 'spinnaker',
    label: 'Pole Topping Lift',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Low Tip',
    rightLabel: 'High Tip',
    effectHint: 'Raises or lowers outer pole tip to level the clews and open/close the luff shoulders.',
    color: '#facc15',
  },
  poleDownhaul: {
    id: 'poleDownhaul',
    group: 'spinnaker',
    label: 'Pole Downhaul',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Tight (Down)',
    effectHint: 'Pulls the outer spinnaker pole down against the topping lift to stop pole skying and stabilize downwind roll.',
    color: '#fb7185',
  },
  poleCar: {
    id: 'poleCar',
    group: 'spinnaker',
    label: 'Pole Mast Car',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Low',
    rightLabel: 'High',
    effectHint: 'Adjusts inboard pole height on the mast track so the pole stays horizontal across wind angles.',
    color: '#93c5fd',
  },
  gsSheet: {
    id: 'gsSheet',
    group: 'staysail',
    label: 'GS Sheet',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Eased',
    rightLabel: 'Trimmed',
    effectHint: 'Trims the Genoa Staysail (GS) inside the foretriangle to fill the lower slot and boost reaching speed.',
    color: '#fbbf24',
  },
  gsHalyard: {
    id: 'gsHalyard',
    group: 'staysail',
    label: 'GS Halyard / Luff',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Slack',
    rightLabel: 'Tight',
    effectHint: 'Tensions the free-flying staysail luff cable to flatten the entry and pull draft forward.',
    color: '#f59e0b',
  },
  gsLead: {
    id: 'gsLead',
    group: 'staysail',
    label: 'GS Sheet Lead',
    min: 0,
    max: 1,
    step: 0.01,
    leftLabel: 'Aft (Open)',
    rightLabel: 'Fwd (Closed)',
    effectHint: 'Shifts the staysail sheet lead fore/aft to balance foot camber vs. upper leech twist.',
    color: '#fcd34d',
  },
};
