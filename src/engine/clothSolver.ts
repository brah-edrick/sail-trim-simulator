import { clamp, lerp } from '../physics';
import { LocalWindSample, WindFieldContext, sampleLocalWind } from './windField';

export type SailKind = 'main' | 'genoa' | 'spinnaker';

export interface RopeTether {
  nodeIndex: number;
  ax: number;
  ay: number;
  az: number;
  maxLength: number;
  compliance: number;
  /** Optional bilateral (rod/pinned) vs unilateral (rope: pulls only when taut) */
  bilateral?: boolean;
}

export interface PinConstraint {
  nodeIndex: number;
  x: number;
  y: number;
  z: number;
  /** Stiffness 1.0 = hard pin, <1 = soft anchor */
  weight?: number;
  /** If true, constrains ONLY Y (used by spinnaker sheet twing downhaul so X/Z fly 100% free!) */
  yOnly?: boolean;
}

export interface ClothAeroTotals {
  driveForceN: number;        // Forward drive (-Z) in Newtons
  sideForceN: number;         // Lateral force (+X) in Newtons
  heelMomentNm: number;       // Heeling moment around waterline (N*m)
  avgEfficiency: number;      // 0..1 attached flow efficiency
  luffingFrac: number;        // 0..1 fraction of leading-edge triangles with negative pressure
  stallFrac: number;          // 0..1 fraction of triangles in separated stall
  shadowFrac: number;         // 0..1 fraction of triangles blanketed in wake
  backwindFrac: number;       // 0..1 fraction of luff backwinded by genoa/spinnaker slot
  /** Live internal spinnaker cavity stagnation core & dome pressure (for physics & 3D internal streamlines!) */
  cavityStagU: number;        // 0.25 (reaching) .. 0.50 (running dome center)
  cavityStagV: number;        // 0.45 .. 0.56
  cavityPressure: number;     // 0..1 normalized internal pressurization inside concave canopy
  cavityChoke: number;        // 0..1 aft recirculation choke when over-sheeted
  clewPos: [number, number, number];
  headPos: [number, number, number];
  tackPos: [number, number, number];
}

export interface SailSliceProfile {
  heightFrac: number;         // e.g. 0.25, 0.50, 0.75
  depthPct: number;           // Measured max camber / chord (%)
  draftPosPct: number;        // Measured % chord of max camber
  chordAngleDeg: number;      // Measured chord yaw from centerline (deg)
  /** Normalized 2D points [x in 0..1, y = camber/chord] for live VSPARS HUD scan */
  points: [number, number][];
}

export interface ClothConfig {
  kind: SailKind;
  segU: number;               // Chordwise segments (luff -> leech)
  segV: number;               // Spanwise segments (foot -> head)
  arealDensityKgM2: number;   // Physical fabric weight: ~0.38 Main, ~0.28 Genoa, ~0.032 (0.5oz)..0.088 (1.5oz) Kite
  addedAirDensityKgM2?: number; // FSI entrained air boundary-layer inertia (adds inertial mass, NOT gravity weight!)
  clewSheetMassKg?: number;   // Hanging clew hardware + unsupported sheet weight (kg)
  velDamp: number;            // Light internal velocity damping (main/genoa ~0.962, flowing nylon ~0.986)
  aeroLoadScale: number;      // Scales wind pressure vs membrane inertia for crisp vs flowing response
  warpCompliance: number;     // Vertical stretch compliance
  weftCompliance: number;     // Horizontal stretch compliance
  shearCompliance: number;    // Diagonal bias compliance
  bendCompliance: number;     // Out-of-plane cloth bending compliance
  enableLra: boolean;         // Long-Range Attachment constraints (eliminates rubber stretch on stiff Main/Genoa!)
  lraCompliance: number;      // LRA compliance (0 = inextensible laminate, higher = softer nylon)
  battenRows?: number[];      // Specific iv rows reinforced as stiff fiberglass battens (mainsail!)
  battenStartU?: number[];    // Starting u fraction for each batten (0 = full batten, 0.45 = partial)
  battenCompliance?: number;
  leechEdgeCompliance: number;
}

interface DistConstraint {
  i: number;
  j: number;
  rest: number;
  baseRest: number;
  compliance: number;
  /** True = membrane tension-only (buckles freely under compression -> REAL wrinkles & curl!) */
  tensionOnly: boolean;
  /** Category for dynamic control-line rest-length scaling */
  tag: 0 | 1 | 2 | 3 | 4 | 5; // 0=interior warp/shear/bend, 1=leechTape, 2=luffTape, 3=footTape, 4=batten, 5=chordWeft/LRA
}

const AIR_DENSITY = 1.225; // kg/m^3

/**
 * Real-time XPBD Anisotropic Membrane + Coupled 3D Aerodynamic Pressure Solver.
 * Operates in flat typed arrays for ~1ms/frame performance with unconditional stability.
 */
export class SailClothSim {
  readonly kind: SailKind;
  readonly segU: number;
  readonly segV: number;
  readonly cols: number;
  readonly rows: number;
  readonly nodeCount: number;

  // Particle buffers (boat-local meters)
  readonly pos: Float32Array;
  readonly renderPos: Float32Array;  // Output-only visual positions (faired for stiff laminates, ZERO feedback into XPBD!)
  readonly prevPos: Float32Array;
  readonly vel: Float32Array;
  readonly gravMass: Float32Array;   // True fabric + hardware + sheet weight mass (subject to Earth gravity g = -9.81!)
  readonly invMass: Float32Array;    // Inverse of FSI inertial mass (gravMass + entrained added air mass!)
  readonly force: Float32Array;
  readonly normals: Float32Array;
  // Cyclic oscillation / corner wig-out detector buffers
  private readonly prevFrameVel: Float32Array;
  private readonly frameStartPos: Float32Array;
  private readonly oscEnergy: Float32Array;

  // Per-vertex live aerodynamic diagnostics (drives pressure heatmap + real physics telltales!)
  // flowState: +1 = clean attached lift, 0 = stalled/separated, -1 = luffing/negative pressure, -2 = wake shadow
  readonly vertexFlowState: Float32Array;
  readonly vertexPressure: Float32Array;
  readonly vertexShadow: Float32Array;
  readonly vertexAoADeg: Float32Array;

  // 2D Elliptic Internal Spinnaker Cavity Pressure & Tangential Flow Field (Viola & Flay two-sided pressure model):
  // Models Pascal pressure equalization, volumetric inflation/venting inertia (Knacke τ_fill = C·L/V),
  // and cross-canopy internal airflow inside the concave spinnaker dome!
  readonly cavityCpField: Float32Array;
  private readonly cavityTargetCp: Float32Array;
  readonly cavityFlowU: Float32Array;
  readonly cavityFlowV: Float32Array;
  private readonly cavityRamSrc: Float32Array;
  private readonly cavityExposed: Float32Array;
  // Persistent bi-stable spinnaker collapse state (0 = open & pressurized dome, 1 = collapsed / folded / thrashing)
  // Models real parachute/spinnaker mouth-buckling hysteresis: collapses fast, resists re-inflation until clean!
  private spinCollapseState = 0;

  // Triangle index list (matches Three.js grid BufferGeometry!)
  readonly indices: Uint16Array;
  readonly triCount: number;

  private constraints: DistConstraint[] = [];
  private config: ClothConfig;
  private windScratch: LocalWindSample = { vx: 0, vy: 0, vz: 0, speed: 0, shadowFactor: 0, backwindFactor: 0 };

  // Dynamic rest-length multipliers driven by control lines
  leechTapeScale = 1.0;
  luffTapeScale = 1.0;
  footTapeScale = 1.0;
  /** Target chordwise draft apex (0.32..0.56) driven by halyard/cunningham luff tension on Main, Genoa & GS */
  targetDraftPos = 0.41;
  /** Optional mid-sail horizontal flattening scale from mast bend (fractional backstay!) */
  midChordFlatten = 0.0;
  /** Optional snuffer sock lower mouth v-coordinate (triangles above this are inside the sock -> zero wind pressure) */
  snuffBottomV = 1.05;

  // Optional custom per-particle collision callback resolved inside every XPBD substep
  resolveCollision?: (pos: Float32Array, idx3: number, iu: number, iv: number, u: number, v: number) => void;

  // Cached aerodynamic totals from the last step
  totals: ClothAeroTotals = {
    driveForceN: 0,
    sideForceN: 0,
    heelMomentNm: 0,
    avgEfficiency: 0.9,
    luffingFrac: 0,
    stallFrac: 0,
    shadowFrac: 0,
    backwindFrac: 0,
    cavityStagU: 0.35,
    cavityStagV: 0.50,
    cavityPressure: 0,
    cavityChoke: 0,
    clewPos: [0, 0, 0],
    headPos: [0, 0, 0],
    tackPos: [0, 0, 0],
  };

  constructor(config: ClothConfig) {
    this.config = config;
    this.kind = config.kind;
    this.segU = config.segU;
    this.segV = config.segV;
    this.cols = config.segU + 1;
    this.rows = config.segV + 1;
    this.nodeCount = this.cols * this.rows;

    this.pos = new Float32Array(this.nodeCount * 3);
    this.renderPos = new Float32Array(this.nodeCount * 3);
    this.prevPos = new Float32Array(this.nodeCount * 3);
    this.vel = new Float32Array(this.nodeCount * 3);
    this.gravMass = new Float32Array(this.nodeCount);
    this.invMass = new Float32Array(this.nodeCount);
    this.force = new Float32Array(this.nodeCount * 3);
    this.normals = new Float32Array(this.nodeCount * 3);
    this.prevFrameVel = new Float32Array(this.nodeCount * 3);
    this.frameStartPos = new Float32Array(this.nodeCount * 3);
    this.oscEnergy = new Float32Array(this.nodeCount);

    this.vertexFlowState = new Float32Array(this.nodeCount);
    this.vertexPressure = new Float32Array(this.nodeCount);
    this.vertexShadow = new Float32Array(this.nodeCount);
    this.vertexAoADeg = new Float32Array(this.nodeCount);

    this.cavityCpField = new Float32Array(this.nodeCount);
    this.cavityTargetCp = new Float32Array(this.nodeCount);
    this.cavityFlowU = new Float32Array(this.nodeCount);
    this.cavityFlowV = new Float32Array(this.nodeCount);
    this.cavityRamSrc = new Float32Array(this.nodeCount);
    this.cavityExposed = new Float32Array(this.nodeCount);

    this.triCount = this.segU * this.segV * 2;
    this.indices = new Uint16Array(this.triCount * 3);
    let ptr = 0;
    for (let iv = 0; iv < this.segV; iv++) {
      for (let iu = 0; iu < this.segU; iu++) {
        const a = iv * this.cols + iu;
        const b = a + 1;
        const c = (iv + 1) * this.cols + iu + 1;
        const d = (iv + 1) * this.cols + iu;
        this.indices[ptr++] = a;
        this.indices[ptr++] = b;
        this.indices[ptr++] = d;
        this.indices[ptr++] = b;
        this.indices[ptr++] = c;
        this.indices[ptr++] = d;
      }
    }
  }

  nodeIndex(iu: number, iv: number): number {
    return iv * this.cols + iu;
  }

  /** Update active batten rows before rebuilding cut (used when slab reefing chops lower battens off). */
  setBattens(battenRows: number[], battenStartU: number[]): void {
    this.config.battenRows = battenRows;
    this.config.battenStartU = battenStartU;
  }

  /** Update real cloth areal density (e.g. 0.5 oz A1 vs 1.5 oz A4) and hanging sheet weight before cut rebuild. */
  setMaterialWeights(arealDensityKgM2: number, clewSheetMassKg: number): void {
    this.config.arealDensityKgM2 = arealDensityKgM2;
    this.config.clewSheetMassKg = clewSheetMassKg;
  }

  /**
   * Initialize (or rebuild when sail cut / rig / reef changes) the cloth's 3D rest geometry
   * and build all warp, weft, shear, batten, and edge-tape constraints from that real cut!
   *
   * `evalCutRestPos(u, v)` returns the designed 3D unstretched cut shape of the sail
   * (including built-in broadseaming camber, roach, or A/S spinnaker SF/SMG/SLU/SLE panel cut!).
   * `preservePositions` allows updating rest lengths smoothly without snapping velocity on minor changes.
   */
  buildFromCut(
    evalCutRestPos: (u: number, v: number) => [number, number, number],
    resetState = true
  ): void {
    const restPos = new Float32Array(this.nodeCount * 3);
    for (let iv = 0; iv < this.rows; iv++) {
      const v = iv / this.segV;
      for (let iu = 0; iu < this.cols; iu++) {
        const u = iu / this.segU;
        const [x, y, z] = evalCutRestPos(u, v);
        const i3 = (iv * this.cols + iu) * 3;
        restPos[i3] = x;
        restPos[i3 + 1] = y;
        restPos[i3 + 2] = z;
        if (resetState) {
          this.pos[i3] = x;
          this.pos[i3 + 1] = y;
          this.pos[i3 + 2] = z;
          this.prevPos[i3] = x;
          this.prevPos[i3 + 1] = y;
          this.prevPos[i3 + 2] = z;
          this.vel[i3] = 0;
          this.vel[i3 + 1] = 0;
          this.vel[i3 + 2] = 0;
        }
      }
    }

    // Compute realistic vertex gravitational mass (fabric + tapes + battens + shackles + sheets)
    // AND FSI inertial mass (gravMass + entrained boundary-layer air mass)!
    // Gravity acts strictly on true physical weight (gravMass), while inertial acceleration
    // resists rapid filling against both cloth weight AND entrained air mass!
    const fabricMass = new Float32Array(this.nodeCount);
    const nodeArea = new Float32Array(this.nodeCount);
    const rho = this.config.arealDensityKgM2;
    const rhoAirEntrain = this.config.addedAirDensityKgM2 ?? (this.kind === 'spinnaker' ? 0.042 : 0.020);
    for (let t = 0; t < this.triCount; t++) {
      const ia = this.indices[t * 3];
      const ib = this.indices[t * 3 + 1];
      const ic = this.indices[t * 3 + 2];
      const ax = restPos[ia * 3], ay = restPos[ia * 3 + 1], az = restPos[ia * 3 + 2];
      const bx = restPos[ib * 3], by = restPos[ib * 3 + 1], bz = restPos[ib * 3 + 2];
      const cx = restPos[ic * 3], cy = restPos[ic * 3 + 1], cz = restPos[ic * 3 + 2];
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      const area = 0.5 * Math.hypot(nx, ny, nz);
      const triAreaThird = area / 3;
      const minTriMass = this.kind === 'spinnaker' ? 0.0015 : 0.008;
      const triMass = Math.max(minTriMass, area * rho);
      fabricMass[ia] += triMass / 3;
      fabricMass[ib] += triMass / 3;
      fabricMass[ic] += triMass / 3;
      nodeArea[ia] += triAreaThird;
      nodeArea[ib] += triAreaThird;
      nodeArea[ic] += triAreaThird;
    }

    // Add real fiberglass batten weight along active mainsail batten rows (~0.38 kg per batten)
    if (this.config.battenRows && this.config.battenStartU) {
      for (let b = 0; b < this.config.battenRows.length; b++) {
        const iv = this.config.battenRows[b];
        const startIu = Math.floor(this.config.battenStartU[b] * this.segU);
        const spanNodes = Math.max(1, this.segU - startIu + 1);
        const perNode = 0.38 / spanNodes;
        for (let iu = startIu; iu <= this.segU; iu++) {
          fabricMass[this.nodeIndex(iu, iv)] += perNode;
        }
      }
    }

    // Add real perimeter edge-tape reinforcement & hanging clew/tack shackle + sheet mass!
    const iTack = this.nodeIndex(0, 0);
    const iClew = this.nodeIndex(this.segU, 0);
    const iHead = this.nodeIndex(0, this.segV);
    const clewSheetMass = this.config.clewSheetMassKg ?? (this.kind === 'spinnaker' ? 0.90 : 0.65);

    // Distribute hanging sheet/shackle weight naturally into the clew & immediate foot/leech patch
    // so the clew drops briskly and realistically under gravity whenever the kite collapses or wind dies!
    fabricMass[iClew] += clewSheetMass * 0.68;
    if (this.segU >= 2) {
      fabricMass[this.nodeIndex(this.segU - 1, 0)] += clewSheetMass * 0.16;
      fabricMass[this.nodeIndex(this.segU, 1)] += clewSheetMass * 0.16;
    }
    fabricMass[iTack] += this.kind === 'spinnaker' ? 0.16 : 0.32;
    fabricMass[iHead] += this.kind === 'spinnaker' ? 0.14 : 0.38;

    const minGravMass = this.kind === 'spinnaker' ? 0.012 : 0.048;
    const minInertMass = this.kind === 'spinnaker' ? 0.038 : 0.088;
    for (let i = 0; i < this.nodeCount; i++) {
      const gm = Math.max(minGravMass, fabricMass[i]);
      const im = Math.max(minInertMass, gm + nodeArea[i] * rhoAirEntrain);
      this.gravMass[i] = gm;
      this.invMass[i] = 1.0 / im;
    }
    this.renderPos.set(this.pos);

    // Build anisotropic membrane constraints from exact restPos distances!
    const dist = (i: number, j: number): number => {
      const dx = restPos[i * 3] - restPos[j * 3];
      const dy = restPos[i * 3 + 1] - restPos[j * 3 + 1];
      const dz = restPos[i * 3 + 2] - restPos[j * 3 + 2];
      return Math.max(0.02, Math.hypot(dx, dy, dz));
    };

    const list: DistConstraint[] = [];
    const cfg = this.config;
    const battenRowSet = new Map<number, number>();
    if (cfg.battenRows && cfg.battenStartU) {
      for (let k = 0; k < cfg.battenRows.length; k++) {
        battenRowSet.set(cfg.battenRows[k], cfg.battenStartU[k]);
      }
    }

    // 1. Weft (horizontal u) & Warp (vertical v) structural tension-only constraints
    for (let iv = 0; iv < this.rows; iv++) {
      for (let iu = 0; iu < this.cols; iu++) {
        const i = iv * this.cols + iu;

        // Horizontal (weft)
        if (iu < this.segU) {
          const j = i + 1;
          const r = dist(i, j);
          const isFoot = iv === 0;
          const battenStart = battenRowSet.get(iv);
          const isBatten = battenStart !== undefined && iu / this.segU >= battenStart;
          const isHeadRing = this.kind === 'spinnaker' && iv === this.segV;
          list.push({
            i,
            j,
            rest: r,
            baseRest: r,
            compliance: isHeadRing
              ? 0.00001
              : isBatten
                ? (cfg.battenCompliance ?? 0.00015)
                : cfg.weftCompliance,
            // Battens & spinnaker head ring resist compression too; cloth weft is tension-only!
            tensionOnly: !isBatten && !isHeadRing,
            tag: isBatten ? 4 : isFoot ? 3 : 5,
          });
        }

        // Vertical (warp)
        if (iv < this.segV) {
          const j = i + this.cols;
          const r = dist(i, j);
          const isLuff = iu === 0;
          const isLeech = iu === this.segU;
          list.push({
            i,
            j,
            rest: r,
            baseRest: r,
            compliance: isLeech ? cfg.leechEdgeCompliance : cfg.warpCompliance,
            tensionOnly: true,
            tag: isLeech ? 1 : isLuff ? 2 : 0,
          });
        }

        // Diagonal shear (bias)
        if (iu < this.segU && iv < this.segV) {
          const d1 = dist(i, i + this.cols + 1);
          const d2 = dist(i + 1, i + this.cols);
          list.push({
            i,
            j: i + this.cols + 1,
            rest: d1,
            baseRest: d1,
            compliance: cfg.shearCompliance,
            tensionOnly: true,
            tag: 0,
          });
          list.push({
            i: i + 1,
            j: i + this.cols,
            rest: d2,
            baseRest: d2,
            compliance: cfg.shearCompliance,
            tensionOnly: true,
            tag: 0,
          });
        }

        // 2-hop bending resistance (horizontal battens & material cloth stiffness)
        // Stiff Dacron/laminate (main & genoa) resists both directions gently; nylon spinnaker buckles freely!
        const stiffCloth = cfg.kind !== 'spinnaker';
        if (iu < this.segU - 1) {
          const j = i + 2;
          const r = dist(i, j);
          const battenStart = battenRowSet.get(iv);
          const isBatten = battenStart !== undefined && iu / this.segU >= battenStart;
          list.push({
            i,
            j,
            rest: r,
            baseRest: r,
            compliance: isBatten ? (cfg.battenCompliance ?? 0.00005) : cfg.bendCompliance,
            tensionOnly: !isBatten && !stiffCloth,
            tag: isBatten ? 4 : 0,
          });
        }
        if (iv < this.segV - 1) {
          const j = i + this.cols * 2;
          const r = dist(i, j);
          list.push({
            i,
            j,
            rest: r,
            baseRest: r,
            compliance: cfg.bendCompliance * (stiffCloth ? 1.15 : 1.5),
            tensionOnly: !stiffCloth,
            tag: 0,
          });
        }
      }
    }

    // 2. Long-Range Attachment (LRA) inextensibility constraints!
    // Eliminates multi-hop Gauss-Seidel rubber stretch on stiff Mainsail & Genoa while keeping
    // unilateral compression buckling (so luff wrinkles, backstay flattening & curl still work!)
    if (cfg.enableLra) {
      const iHead = this.nodeIndex(0, this.segV);
      const iClew = this.nodeIndex(this.segU, 0);
      const iTack = this.nodeIndex(0, 0);

      for (let iv = 0; iv < this.rows; iv++) {
        const iLuff = this.nodeIndex(0, iv);
        // Horizontal chord inextensibility: every interior/leech node cannot stretch beyond its cut arc from luff!
        for (let iu = 2; iu <= this.segU; iu++) {
          const idx = this.nodeIndex(iu, iv);
          const r = dist(iLuff, idx);
          list.push({
            i: iLuff,
            j: idx,
            rest: r,
            baseRest: r,
            compliance: cfg.lraCompliance,
            tensionOnly: true,
            tag: iv === 0 ? 3 : 5,
          });
        }

        // Direct Leech-to-Clew & Leech-to-Head LRA: transmits boom/sheet/vang tension instantaneously up the leech!
        if (iv > 0 && iv < this.segV) {
          const iLeech = this.nodeIndex(this.segU, iv);
          const rClew = dist(iClew, iLeech);
          const rHead = dist(iHead, iLeech);
          list.push({
            i: iClew,
            j: iLeech,
            rest: rClew,
            baseRest: rClew,
            compliance: cfg.lraCompliance,
            tensionOnly: true,
            tag: 1, // Responds directly to mainsheet/vang/leechLine/jibCar!
          });
          list.push({
            i: iHead,
            j: iLeech,
            rest: rHead,
            baseRest: rHead,
            compliance: cfg.lraCompliance,
            tensionOnly: true,
            tag: 1,
          });
        }
      }

      // Diagonal clew-to-luff load paths (real radial/miter load fibers in racing laminates!)
      for (let iv = 2; iv < this.segV; iv += 2) {
        const iLuff = this.nodeIndex(0, iv);
        const r = dist(iClew, iLuff);
        list.push({
          i: iClew,
          j: iLuff,
          rest: r,
          baseRest: r,
          compliance: cfg.lraCompliance * 1.5,
          tensionOnly: true,
          tag: 0,
        });
      }
      // Foot clew-to-tack LRA
      const rFoot = dist(iTack, iClew);
      list.push({
        i: iTack,
        j: iClew,
        rest: rFoot,
        baseRest: rFoot,
        compliance: cfg.lraCompliance,
        tensionOnly: true,
        tag: 3,
      });
    } else if (cfg.kind === 'spinnaker') {
      // Tri-radial tension-only LRA on spinnaker: real ripstop nylon is inextensible in tension
      // (zero rubber corner stretching!) while having zero compression/bending stiffness (supple, flowing, curls freely!).
      const iHead = this.nodeIndex(Math.floor(this.segU / 2), this.segV);
      const iTack = this.nodeIndex(0, 0);
      const iClew = this.nodeIndex(this.segU, 0);
      const spinLraComp = 0.00003;
      for (let iv = 1; iv < this.segV; iv++) {
        const iLuff = this.nodeIndex(0, iv);
        const iLeech = this.nodeIndex(this.segU, iv);
        const rHL = dist(iHead, iLuff) * 1.015;
        const rHT = dist(iHead, iLeech) * 1.015;
        list.push({ i: iHead, j: iLuff, rest: rHL, baseRest: rHL, compliance: spinLraComp, tensionOnly: true, tag: 2 });
        list.push({ i: iHead, j: iLeech, rest: rHT, baseRest: rHT, compliance: spinLraComp, tensionOnly: true, tag: 1 });
        if (iv <= this.segV - 2) {
          const rTL = dist(iTack, iLuff) * 1.02;
          const rCT = dist(iClew, iLeech) * 1.02;
          list.push({ i: iTack, j: iLuff, rest: rTL, baseRest: rTL, compliance: spinLraComp * 1.4, tensionOnly: true, tag: 2 });
          list.push({ i: iClew, j: iLeech, rest: rCT, baseRest: rCT, compliance: spinLraComp * 1.4, tensionOnly: true, tag: 1 });
        }
      }
      // Radial load-path fibers down the center panel from head (keeps dome height true without rubber-stretching)
      const iMidU = Math.floor(this.segU / 2);
      for (let iv = 2; iv < this.segV - 1; iv += 2) {
        const iMid = this.nodeIndex(iMidU, iv);
        const rHM = dist(iHead, iMid) * 1.02;
        list.push({ i: iHead, j: iMid, rest: rHM, baseRest: rHM, compliance: spinLraComp * 1.8, tensionOnly: true, tag: 0 });
      }
      // Foot chord limit (allows full designed girth & billowing while preventing foot over-stretch)
      const rFoot = dist(iTack, iClew) * 1.04;
      list.push({ i: iTack, j: iClew, rest: rFoot, baseRest: rFoot, compliance: spinLraComp * 1.5, tensionOnly: true, tag: 3 });
    }

    this.constraints = list;
  }

  /**
   * Warm-reset / nudge cloth toward a new side (e.g. when switching sail plan or flipping tack instantaneously).
   */
  teleportToCut(evalPos: (u: number, v: number) => [number, number, number]): void {
    for (let iv = 0; iv < this.rows; iv++) {
      const v = iv / this.segV;
      for (let iu = 0; iu < this.cols; iu++) {
        const u = iu / this.segU;
        const [x, y, z] = evalPos(u, v);
        const i3 = (iv * this.cols + iu) * 3;
        this.pos[i3] = x;
        this.pos[i3 + 1] = y;
        this.pos[i3 + 2] = z;
        this.prevPos[i3] = x;
        this.prevPos[i3 + 1] = y;
        this.prevPos[i3 + 2] = z;
        this.vel[i3] = 0;
        this.vel[i3 + 1] = 0;
        this.vel[i3 + 2] = 0;
      }
    }
    this.prevFrameVel.fill(0);
    this.oscEnergy.fill(0);
    this.cavityCpField.fill(0);
    this.cavityTargetCp.fill(0);
    this.spinCollapseState = 0;
    this.renderPos.set(this.pos);
  }

  /**
   * Reverses cloth columns (u <-> 1-u) in-place without moving any 3D vertex!
   * Used on a Symmetrical spinnaker at the exact instant of a dip-pole gybe crossover so the
   * old tack seamlessly becomes the new clew (and old clew becomes the new tack) while the kite
   * stays floating continuously out in front of the forestay with ZERO twisting or foretriangle crossing!
   */
  flipHorizontalInPlace(): void {
    const halfU = Math.floor(this.cols / 2);
    for (let iv = 0; iv < this.rows; iv++) {
      for (let iu = 0; iu < halfU; iu++) {
        const iA = iv * this.cols + iu;
        const iB = iv * this.cols + (this.segU - iu);
        const a3 = iA * 3;
        const b3 = iB * 3;
        for (let k = 0; k < 3; k++) {
          let tmp = this.pos[a3 + k]; this.pos[a3 + k] = this.pos[b3 + k]; this.pos[b3 + k] = tmp;
          tmp = this.prevPos[a3 + k]; this.prevPos[a3 + k] = this.prevPos[b3 + k]; this.prevPos[b3 + k] = tmp;
          tmp = this.renderPos[a3 + k]; this.renderPos[a3 + k] = this.renderPos[b3 + k]; this.renderPos[b3 + k] = tmp;
          tmp = this.vel[a3 + k]; this.vel[a3 + k] = this.vel[b3 + k]; this.vel[b3 + k] = tmp;
          tmp = this.prevFrameVel[a3 + k]; this.prevFrameVel[a3 + k] = this.prevFrameVel[b3 + k]; this.prevFrameVel[b3 + k] = tmp;
        }
        let tmpS = this.oscEnergy[iA]; this.oscEnergy[iA] = this.oscEnergy[iB]; this.oscEnergy[iB] = tmpS;
        tmpS = this.cavityCpField[iA]; this.cavityCpField[iA] = this.cavityCpField[iB]; this.cavityCpField[iB] = tmpS;
        tmpS = this.cavityFlowU[iA]; this.cavityFlowU[iA] = -this.cavityFlowU[iB]; this.cavityFlowU[iB] = -tmpS;
        tmpS = this.cavityFlowV[iA]; this.cavityFlowV[iA] = this.cavityFlowV[iB]; this.cavityFlowV[iB] = tmpS;
      }
    }
  }

  /**
   * Advance the coupled aerodynamic + XPBD cloth simulation by `dt` seconds.
   * Automatically subdivides slow frames (`dt > 1/60 s`) into <= 16.7 ms aero+XPBD ticks
   * and scales velocity damping & soft-pin stiffness continuously by `subDt` so cloth physics
   * are 100% framerate-independent and CFL-stable across 20Hz–144Hz displays!
   */
  step(
    dt: number,
    windCtx: WindFieldContext,
    pins: PinConstraint[],
    tethers: RopeTether[],
    substeps = 7,
    fastCavityWarmup = false
  ): void {
    const safeDt = clamp(dt, 0.004, 0.050);
    // Split slow frames (>17ms) into multiple full aero+XPBD ticks so explicit aerodynamic forces
    // never stay stale for 33-50ms (eliminates 30fps spinnaker CFL limit-cycle oscillations!)
    const aeroTicks = safeDt > 0.0175 ? Math.min(3, Math.ceil(safeDt / 0.01667)) : 1;
    const tickDt = safeDt / aeroTicks;
    const subDt = tickDt / substeps;
    const invSubDt = 1.0 / subDt;
    const invSubDt2 = invSubDt * invSubDt;
    // Reference 60fps substep duration for exact continuous framerate-independent damping & soft pins!
    const refSubDt = 0.016 / substeps;
    const dtRatio = subDt / refSubDt;

    // 1. Update dynamic rest lengths for control lines (leech line, halyard/cunningham, outhaul, mast bend)
    // On stiff sails (Main/Genoa/GS), luff tension (halyard + cunningham) physically shifts excess cloth
    // camber forward or aft along the chord (moving measured XPBD draftPosPct between ~38% and ~50%)!
    const draftShift = this.kind !== 'spinnaker' ? clamp(0.45 - this.targetDraftPos, -0.14, 0.14) : 0;
    for (let c = 0; c < this.constraints.length; c++) {
      const con = this.constraints[c];
      if (con.tag === 1) con.rest = con.baseRest * this.leechTapeScale;
      else if (con.tag === 2) con.rest = con.baseRest * this.luffTapeScale;
      else if (con.tag === 3) con.rest = con.baseRest * this.footTapeScale;
      else if (con.tag === 5 || con.tag === 4) {
        const iv = (con.i / this.cols) | 0;
        const vFrac = iv / this.segV;
        let mult = 1.0;
        if (this.midChordFlatten > 0.001) {
          // Mast bend flattens ONLY horizontal chordwise weft/LRA/battens uniformly across rows
          const bendEnv = Math.sin(Math.PI * vFrac);
          mult *= 1 - this.midChordFlatten * bendEnv;
        }
        // Anisotropic luff-vs-aft camber redistribution from halyard/cunningham tension:
        // Pulling cunningham/halyard tightens luff fibers & shifts the camber peak smoothly forward (~38%);
        // easing lets the draft blow aft (~50%) while conserving total chord length!
        if (Math.abs(draftShift) > 0.004 && con.tag === 5) {
          const iuI = con.i % this.cols;
          const iuJ = con.j % this.cols;
          if (Math.abs(iuJ - iuI) === 1) {
            const uMidEdge = (iuI + iuJ) / (2 * this.segU);
            const chordBias = Math.cos(Math.PI * clamp(uMidEdge, 0, 1)); // +1 near luff, -1 near leech
            const weftGain = this.kind === 'genoa' ? 0.62 : 0.46;
            mult *= 1 + draftShift * weftGain * chordBias;
          } else if (iuI === 0 && iuJ >= 2 && iuJ < this.segU) {
            // Matching LRA arc-length redistribution so inextensible laminate LRA allows smooth draft shift!
            const uNode = iuJ / this.segU;
            const fwdBell = Math.sin(Math.PI * clamp(uNode / 0.65, 0, 1)) * (uNode < 0.65 ? 1 : 0);
            const aftBell = Math.sin(Math.PI * clamp((uNode - 0.35) / 0.65, 0, 1)) * (uNode > 0.35 ? 1 : 0);
            const lraGain = this.kind === 'genoa' ? 0.38 : 0.30;
            mult *= 1 + draftShift * (lraGain * fwdBell - 0.14 * aftBell);
          }
        }
        con.rest = con.baseRest * mult;
      } else {
        con.rest = con.baseRest;
      }
    }

    // Build quick pin lookup
    const pinMap = new Map<number, PinConstraint>();
    for (let k = 0; k < pins.length; k++) {
      pinMap.set(pins[k].nodeIndex, pins[k]);
    }

    // Real Earth gravity (-9.81 m/s²) acting on EVERY sail's true physical fabric + hardware + sheet mass!
    const gravity = -9.81;
    const effVelDamp = Math.pow(this.config.velDamp, dtRatio);

    const solveTethers = () => {
      for (let t = 0; t < tethers.length; t++) {
        const th = tethers[t];
        const i3 = th.nodeIndex * 3;
        const dx = this.pos[i3] - th.ax;
        const dy = this.pos[i3 + 1] - th.ay;
        const dz = this.pos[i3 + 2] - th.az;
        const d = Math.hypot(dx, dy, dz);
        if (d < 1e-6) continue;

        const err = d - th.maxLength;
        if (!th.bilateral && err <= 0) continue; // Slack rope pulls with zero force!

        const w = this.invMass[th.nodeIndex];
        const alpha = th.compliance * invSubDt2;
        const corr = (err / (w + alpha)) * (w / d);
        this.pos[i3] -= dx * corr;
        this.pos[i3 + 1] -= dy * corr;
        this.pos[i3 + 2] -= dz * corr;
      }
    };

    for (let tick = 0; tick < aeroTicks; tick++) {
      // 2. Refresh real 3D Aerodynamic Forces & Volumetric Cavity Pressure every <= 16.7ms tick!
      this.computeAerodynamicForces(windCtx, tickDt, fastCavityWarmup);

      // Snapshot tick-start positions for cyclic corner oscillation detection & stabilization
      this.frameStartPos.set(this.pos);

      // 3. XPBD Substeps (predict -> tethers -> constraints -> tethers -> collisions -> update velocity)
      // On spinnakers, allow pure downward gravity fall (vy < 0) to fall freely without artificial
      // isotropic molasses damping so collapsed sails & heavy clew sheets drop briskly!
      const fallDampY = this.kind === 'spinnaker' ? Math.pow(0.996, dtRatio) : effVelDamp;
      for (let step = 0; step < substeps; step++) {
        // 3a. Symplectic Euler prediction
        for (let i = 0; i < this.nodeCount; i++) {
          const i3 = i * 3;
          this.prevPos[i3] = this.pos[i3];
          this.prevPos[i3 + 1] = this.pos[i3 + 1];
          this.prevPos[i3 + 2] = this.pos[i3 + 2];

          const pin = pinMap.get(i);
          if (pin && (pin.weight === undefined || pin.weight >= 0.99)) {
            this.pos[i3] = pin.x;
            this.pos[i3 + 1] = pin.y;
            this.pos[i3 + 2] = pin.z;
            continue;
          }

          const im = this.invMass[i];
          const weightForceY = this.gravMass[i] * gravity;
          const ax = this.force[i3] * im;
          const ay = (this.force[i3 + 1] + weightForceY) * im;
          const az = this.force[i3 + 2] * im;

          // Clamp acceleration while keeping snappy, crisp filling response
          const aMag = Math.hypot(ax, ay, az);
          const maxAccel = this.kind === 'spinnaker' ? 360 : 320;
          const aScale = aMag > maxAccel ? maxAccel / aMag : 1;

          this.vel[i3] = (this.vel[i3] + ax * aScale * subDt) * effVelDamp;
          const rawVy = this.vel[i3 + 1] + ay * aScale * subDt;
          this.vel[i3 + 1] = rawVy * (rawVy < 0 ? fallDampY : effVelDamp);
          this.vel[i3 + 2] = (this.vel[i3 + 2] + az * aScale * subDt) * effVelDamp;

          // Clamp max particle velocity
          const vMag = Math.hypot(this.vel[i3], this.vel[i3 + 1], this.vel[i3 + 2]);
          if (vMag > 34) {
            const vs = 34 / vMag;
            this.vel[i3] *= vs;
            this.vel[i3 + 1] *= vs;
            this.vel[i3 + 2] *= vs;
          }

          this.pos[i3] += this.vel[i3] * subDt;
          this.pos[i3 + 1] += this.vel[i3 + 1] * subDt;
          this.pos[i3 + 2] += this.vel[i3 + 2] * subDt;

          // Soft pins (framerate-independent continuous exponential blend; yOnly is strictly unilateral downward!)
          if (pin && pin.weight !== undefined && pin.weight < 0.99) {
            const w = 1 - Math.pow(Math.max(0.001, 1 - pin.weight), dtRatio);
            if (pin.yOnly) {
              if (this.pos[i3 + 1] > pin.y) {
                this.pos[i3 + 1] += (pin.y - this.pos[i3 + 1]) * w;
              }
            } else {
              this.pos[i3] += (pin.x - this.pos[i3]) * w;
              this.pos[i3 + 1] += (pin.y - this.pos[i3 + 1]) * w;
              this.pos[i3 + 2] += (pin.z - this.pos[i3 + 2]) * w;
            }
          }
        }

        // 3b-pre. Enforce rope tethers BEFORE cloth constraints so sheet/tack/halyard tension
        // propagates seamlessly into neighboring cloth nodes without corner rubber-banding!
        solveTethers();

        // 3b. Solve Anisotropic Membrane & Batten Distance Constraints
        for (let c = 0; c < this.constraints.length; c++) {
          const con = this.constraints[c];
          const i3 = con.i * 3;
          const j3 = con.j * 3;
          const dx = this.pos[j3] - this.pos[i3];
          const dy = this.pos[j3 + 1] - this.pos[i3 + 1];
          const dz = this.pos[j3 + 2] - this.pos[i3 + 2];
          const d = Math.hypot(dx, dy, dz);
          if (d < 1e-6) continue;

          const err = d - con.rest;
          // Tension-only membranes exert ZERO force under compression -> real wrinkles & curl!
          if (con.tensionOnly && err <= 0) continue;

          const w1 = pinMap.has(con.i) && (pinMap.get(con.i)!.weight ?? 1) >= 0.99 ? 0 : this.invMass[con.i];
          const w2 = pinMap.has(con.j) && (pinMap.get(con.j)!.weight ?? 1) >= 0.99 ? 0 : this.invMass[con.j];
          const wSum = w1 + w2;
          if (wSum <= 0) continue;

          const alpha = con.compliance * invSubDt2;
          const lambda = err / (wSum + alpha);
          const corr = lambda / d;

          if (w1 > 0) {
            const s1 = corr * w1;
            this.pos[i3] += dx * s1;
            this.pos[i3 + 1] += dy * s1;
            this.pos[i3 + 2] += dz * s1;
          }
          if (w2 > 0) {
            const s2 = corr * w2;
            this.pos[j3] -= dx * s2;
            this.pos[j3 + 1] -= dy * s2;
            this.pos[j3 + 2] -= dz * s2;
          }
        }

        // 3c. Re-enforce rope tethers after cloth constraints (symmetric Gauss-Seidel!)
        solveTethers();

        // 3d. Re-enforce hard pins & resolve rig/foretriangle/snuffer collisions
        for (let k = 0; k < pins.length; k++) {
          const pin = pins[k];
          if (pin.weight === undefined || pin.weight >= 0.99) {
            const i3 = pin.nodeIndex * 3;
            this.pos[i3] = pin.x;
            this.pos[i3 + 1] = pin.y;
            this.pos[i3 + 2] = pin.z;
          }
        }

        if (this.resolveCollision) {
          for (let iv = 0; iv < this.rows; iv++) {
            const v = iv / this.segV;
            for (let iu = 0; iu < this.cols; iu++) {
              const idx = iv * this.cols + iu;
              if (pinMap.has(idx) && (pinMap.get(idx)!.weight ?? 1) >= 0.99) continue;
              this.resolveCollision(this.pos, idx * 3, iu, iv, iu / this.segU, v);
            }
          }
        }

        // 3e. Update velocities from XPBD position deltas
        for (let i = 0; i < this.nodeCount; i++) {
          const i3 = i * 3;
          this.vel[i3] = (this.pos[i3] - this.prevPos[i3]) * invSubDt;
          this.vel[i3 + 1] = (this.pos[i3 + 1] - this.prevPos[i3 + 1]) * invSubDt;
          this.vel[i3 + 2] = (this.pos[i3 + 2] - this.prevPos[i3 + 2]) * invSubDt;
        }
      }

      // 3e-2. Active Cyclic Corner & Edge Oscillation Detector & Suppressor!
      // Detects high-frequency velocity reversals (limit-cycle corner "wig-out" from tether/LRA/collision conflict)
      // and smoothly kills the oscillation without slowing normal unidirectional filling or billowing!
      for (let iv = 0; iv < this.rows; iv++) {
        for (let iu = 0; iu < this.cols; iu++) {
          const idx = iv * this.cols + iu;
          const pin = pinMap.get(idx);
          if (pin && (pin.weight === undefined || pin.weight >= 0.99)) {
            this.oscEnergy[idx] = 0;
            continue;
          }
          // Never suppress genuine aerodynamic luffing/flogging waves on Main/Genoa OR a curling/collapsing spinnaker!
          // (Keep oscEnergy active ONLY on steady attached flying sails so attached flight stays 100% jitter-free!)
          if (
            this.vertexFlowState[idx] < -0.20 ||
            (this.kind === 'spinnaker' && this.spinCollapseState > 0.25)
          ) {
            this.oscEnergy[idx] *= 0.60;
            continue;
          }
          const i3 = idx * 3;
          const vx = this.vel[i3], vy = this.vel[i3 + 1], vz = this.vel[i3 + 2];
          const pvx = this.prevFrameVel[i3], pvy = this.prevFrameVel[i3 + 1], pvz = this.prevFrameVel[i3 + 2];
          const spd = Math.hypot(vx, vy, vz);
          const prevSpd = Math.hypot(pvx, pvy, pvz);

          const isCorner = (iu <= 1 || iu >= this.segU - 1) && (iv <= 1 || iv >= this.segV - 1);
          const isEdge = iu === 0 || iu === this.segU || iv === 0 || iv === this.segV;
          const minSpd = isCorner ? 0.18 : isEdge ? 0.30 : 0.45;

          if (spd > minSpd && prevSpd > minSpd) {
            const cosAng = (vx * pvx + vy * pvy + vz * pvz) / (spd * prevSpd);
            if (cosAng < -0.20) {
              const severity = clamp((-0.20 - cosAng) / 0.80, 0.25, 1.0) * (isCorner ? 0.65 : 0.48);
              this.oscEnergy[idx] = Math.min(1.0, this.oscEnergy[idx] + severity);
            } else if (cosAng > 0.40) {
              this.oscEnergy[idx] *= 0.72;
            } else {
              this.oscEnergy[idx] *= 0.88;
            }
          } else {
            this.oscEnergy[idx] *= 0.86;
          }

          const oe = this.oscEnergy[idx];
          if (oe > 0.20) {
            const suppress = clamp((oe - 0.20) / 0.80, 0, 1);
            const vKeep = 1 - suppress * (isCorner ? 0.88 : 0.78);
            this.vel[i3] *= vKeep;
            // Never freeze downward gravity drop on a collapsing/luffing spinnaker!
            if (!(this.kind === 'spinnaker' && this.vel[i3 + 1] < -0.15)) {
              this.vel[i3 + 1] *= vKeep;
            }
            this.vel[i3 + 2] *= vKeep;
            const pBack = suppress * (isCorner ? 0.58 : 0.42);
            this.pos[i3] = lerp(this.pos[i3], this.frameStartPos[i3], pBack);
            if (!(this.kind === 'spinnaker' && this.pos[i3 + 1] < this.frameStartPos[i3 + 1])) {
              this.pos[i3 + 1] = lerp(this.pos[i3 + 1], this.frameStartPos[i3 + 1], pBack);
            }
            this.pos[i3 + 2] = lerp(this.pos[i3 + 2], this.frameStartPos[i3 + 2], pBack);
            if (this.resolveCollision) {
              this.resolveCollision(this.pos, i3, iu, iv, iu / this.segU, iv / this.segV);
            }
          }

          this.prevFrameVel[i3] = this.vel[i3];
          this.prevFrameVel[i3 + 1] = this.vel[i3 + 1];
          this.prevFrameVel[i3 + 2] = this.vel[i3 + 2];
        }
      }
    }

    // 3f. Output-only curvature-preserving thin-shell laminate fairing (Taubin lambda/mu) for stiff Main & Genoa!
    // Writes STRICTLY to `renderPos` (never mutating XPBD `pos`!), eliminating any Taubin-vs-XPBD
    // velocity feedback buzz/shroud-popping while preserving silky-smooth laminate visuals!
    if (this.kind !== 'spinnaker') {
      this.fairLaminateSurface(pinMap);
    } else {
      this.renderPos.set(this.pos);
    }

    // 4. Update cached corner positions
    const iTack = this.nodeIndex(0, 0) * 3;
    const iClew = this.nodeIndex(this.segU, 0) * 3;
    const iHead = this.nodeIndex(0, this.segV) * 3;
    this.totals.tackPos = [this.pos[iTack], this.pos[iTack + 1], this.pos[iTack + 2]];
    this.totals.clewPos = [this.pos[iClew], this.pos[iClew + 1], this.pos[iClew + 2]];
    this.totals.headPos = [this.pos[iHead], this.pos[iHead + 1], this.pos[iHead + 2]];
  }

  /**
   * Curvature- & volume-preserving Taubin (lambda / mu) thin-shell surface fairing for stiff laminate sails.
   * Removes high-frequency XPBD mesh wrinkles without flattening real aerodynamic camber depth!
   */
  private fairLaminateSurface(pinMap: Map<number, PinConstraint>): void {
    this.renderPos.set(this.pos);
    const tmp = new Float32Array(this.renderPos.length);
    const slackLuffAmt = clamp((this.luffTapeScale - 1.008) / 0.03, 0, 1);

    const taubinPass = (factor: number) => {
      tmp.set(this.renderPos);
      for (let iv = 0; iv < this.rows; iv++) {
        const v = iv / this.segV;
        for (let iu = 0; iu < this.cols; iu++) {
          const idx = iv * this.cols + iu;
          const pin = pinMap.get(idx);
          if (pin && (pin.weight === undefined || pin.weight >= 0.99)) continue;

          // Fade fairing down where cloth is genuinely luffing or has slack-halyard luff wrinkles
          const u = iu / this.segU;
          const flow = this.vertexFlowState[idx];
          const luffKeep = flow < -0.2 ? clamp((-0.2 - flow) / 0.7, 0, 0.85) : 0;
          const wrinkleKeep = slackLuffAmt * Math.pow(clamp(1 - u / 0.35, 0, 1), 1.4) * 0.85;
          const smoothMask = clamp(1 - Math.max(luffKeep, wrinkleKeep), 0.12, 1.0);
          const f = factor * smoothMask;

          const i3 = idx * 3;
          let ax = 0, ay = 0, az = 0, wSum = 0;

          if (iu > 0 && iu < this.segU && iv > 0 && iv < this.segV) {
            // Interior laminate shell node: 4-connected smooth biharmonic neighborhood
            const nL = (idx - 1) * 3;
            const nR = (idx + 1) * 3;
            const nD = (idx - this.cols) * 3;
            const nU = (idx + this.cols) * 3;
            ax = (tmp[nL] + tmp[nR] + tmp[nD] + tmp[nU]) * 0.25;
            ay = (tmp[nL + 1] + tmp[nR + 1] + tmp[nD + 1] + tmp[nU + 1]) * 0.25;
            az = (tmp[nL + 2] + tmp[nR + 2] + tmp[nD + 2] + tmp[nU + 2]) * 0.25;
            wSum = 1;
          } else if (iu === this.segU && iv > 0 && iv < this.segV) {
            // Free leech curve: fair strictly along the 1D vertical leech spline (preserves roach & hook!)
            const nD = (idx - this.cols) * 3;
            const nU = (idx + this.cols) * 3;
            ax = (tmp[nD] + tmp[nU]) * 0.5;
            ay = (tmp[nD + 1] + tmp[nU + 1]) * 0.5;
            az = (tmp[nD + 2] + tmp[nU + 2]) * 0.5;
            wSum = 1;
          } else if (iv === 0 && iu > 0 && iu < this.segU) {
            // Loose-footed shelf curve: fair along 1D foot spline
            const nL = (idx - 1) * 3;
            const nR = (idx + 1) * 3;
            ax = (tmp[nL] + tmp[nR]) * 0.5;
            ay = (tmp[nL + 1] + tmp[nR + 1]) * 0.5;
            az = (tmp[nL + 2] + tmp[nR + 2]) * 0.5;
            wSum = 1;
          }

          if (wSum > 0) {
            this.renderPos[i3] = tmp[i3] + (ax - tmp[i3]) * f;
            this.renderPos[i3 + 1] = tmp[i3 + 1] + (ay - tmp[i3 + 1]) * f;
            this.renderPos[i3 + 2] = tmp[i3 + 2] + (az - tmp[i3 + 2]) * f;
          }

          // Re-enforce rig/shroud/boom collision immediately on renderPos if active
          if (this.resolveCollision) {
            this.resolveCollision(this.renderPos, i3, iu, iv, u, v);
          }
        }
      }
    };

    // 4 curvature-preserving Taubin pairs (|mu| slightly < lambda guarantees monotonic high-freq crease decay!)
    for (let iter = 0; iter < 4; iter++) {
      taubinPass(0.50);
      taubinPass(-0.475);
    }
  }

  /**
   * Computes real 3D aerodynamic forces using Strip-Theory Bound Circulation (Thin-Airfoil Kutta condition)
   * coupled with local 3D triangle inflation, wind shear, wake shadow, genoa slot backwinding,
   * and progressive leading-edge luff curl / stall / collapse!
   */
  private computeAerodynamicForces(
    windCtx: WindFieldContext,
    tickDt = 0.016,
    fastCavityWarmup = false
  ): void {
    this.force.fill(0);
    this.normals.fill(0);
    this.vertexFlowState.fill(0);
    this.vertexPressure.fill(0);
    this.vertexShadow.fill(0);
    this.vertexAoADeg.fill(0);

    const vWeight = new Float32Array(this.nodeCount);
    let totalDrive = 0;
    let totalSide = 0;
    let totalHeelMom = 0;
    let effAreaSum = 0;
    let totalArea = 0;
    let luffArea = 0;
    let luffEdgeArea = 0;
    let stallArea = 0;
    let shadowArea = 0;
    let backwindArea = 0;

    const wSample = this.windScratch;
    const activeSide =
      this.kind === 'genoa' && windCtx.genoaWingOnWing ? windCtx.tackSign : windCtx.leewardSign;

    // 1. Precompute Strip-Theory Chord AoA, Leading-Edge Entry Incidence (for real spinnaker luff curl!),
    //    and Trailing-Edge Hook per horizontal row iv!
    const stripAoADeg = new Float32Array(this.rows);
    const stripLuffEntryAoADeg = new Float32Array(this.rows);
    const stripOutX = new Float32Array(this.rows);
    const stripOutZ = new Float32Array(this.rows);
    const stripLeechHook = new Float32Array(this.rows);

    for (let iv = 0; iv < this.rows; iv++) {
      const iL = this.nodeIndex(0, iv) * 3;
      const iT = this.nodeIndex(this.segU, iv) * 3;
      const lx = this.pos[iL], ly = this.pos[iL + 1], lz = this.pos[iL + 2];
      const tx = this.pos[iT], ty = this.pos[iT + 1], tz = this.pos[iT + 2];

      const chX = tx - lx;
      const chZ = tz - lz;
      const chLen = Math.max(0.15, Math.hypot(chX, chZ));
      const ux = chX / chLen;
      const uz = chZ / chLen;
      const nx = activeSide * uz;
      const nz = -activeSide * ux;
      stripOutX[iv] = nx;
      stripOutZ[iv] = nz;

      sampleLocalWind(
        windCtx,
        this.kind,
        lx + chX * 0.30,
        (ly + ty) * 0.5,
        lz + chZ * 0.30,
        wSample
      );
      const spdH = Math.hypot(wSample.vx, wSample.vz) || 1;
      const vnChord = wSample.vx * nx + wSample.vz * nz;
      const sinA = clamp(vnChord / spdH, -1, 1);
      stripAoADeg[iv] = (Math.asin(sinA) * 180) / Math.PI;

      // Measure ACTUAL leading-edge tangent (u=0 -> u=2/segU) vs local wind!
      // On a spinnaker, when the sheet is eased too far or the boat heads up, the curved luff entry
      // turns past the apparent wind -> negative entry incidence -> REAL 3D LUFF CURL!
      const iEntry = this.nodeIndex(Math.min(2, this.segU), iv) * 3;
      const ex = this.pos[iEntry] - lx;
      const ez = this.pos[iEntry + 2] - lz;
      const eLen = Math.max(0.05, Math.hypot(ex, ez));
      const eNx = (activeSide * ez) / eLen;
      const eNz = (-activeSide * ex) / eLen;
      const vnEntry = wSample.vx * eNx + wSample.vz * eNz;
      stripLuffEntryAoADeg[iv] = (Math.asin(clamp(vnEntry / spdH, -1, 1)) * 180) / Math.PI;

      if (this.segU >= 4) {
        const iPre = this.nodeIndex(this.segU - 2, iv) * 3;
        const tailX = tx - this.pos[iPre];
        const tailZ = tz - this.pos[iPre + 2];
        const tailLen = Math.max(0.05, Math.hypot(tailX, tailZ));
        const hookDot = -(tailX * nx + tailZ * nz) / tailLen;
        // Normal cambered airfoil exit slope is ~0.28..0.33; windward leech hooking exceeds 0.345!
        stripLeechHook[iv] = clamp(hookDot - 0.345, 0, 1);
      }
    }

    const isDownwindDrag = windCtx.absTwaDeg > 122;

    // 1b. 2D Elliptic Internal Spinnaker Cavity Pressure & Cross-Flow Solver:
    // Grounded in Viola & Flay (Univ. of Auckland wind-tunnel & full-scale pressure-tap studies)
    // and Aubin et al. (2021 URANS spinnaker aerodynamics):
    // - Total spinnaker inflation is the two-sided pressure difference ΔP = P_in(u,v) - P_out(u,v).
    // - Inside the connected concave bowl, clean air striking the exposed windward/pole half builds
    //   a stagnation pocket that EQUALIZES LATERALLY across the concave interior via 2D pressure
    //   diffusion (∇²P_in + k_src(P_ram - P_in) - k_vent P_in = 0), driving an internal cross-canopy
    //   jet (-∇P_in) that keeps the leeward half behind the mainsail pressurized and full!
    // - Only when BOTH halves are blanketed (zero clean capture area feeding the cavity) or when
    //   luff curl vents the open luff edge (spinLuffLeak) does internal pressure collapse across the sail.
    let spinRunBlend = 0;
    let spinStagU = 0.35;
    let spinStagV = 0.50;
    let spinCavityCp = 0;
    let spinLeechChoke = 0;
    let spinLuffLeak = 0;
    let spinCanRecover = true;
    let spinSheetDeficit = 0;
    let spinSlackReachMask = 1;
    const freeAx = -windCtx.twsMs * Math.sin(windCtx.signedTwaRad);
    const freeAz = windCtx.twsMs * Math.cos(windCtx.signedTwaRad) + windCtx.boatSpeedMs;
    const freeSpdSq = Math.max(0.25, freeAx * freeAx + freeAz * freeAz);
    const qFree = 0.5 * AIR_DENSITY * freeSpdSq;

    if (this.kind === 'spinnaker') {
      spinRunBlend = clamp((windCtx.absTwaDeg - 102) / 56, 0, 1);

      // Unsupported tension-stabilized membrane physics:
      // Unlike a mainsail (on a mast) or genoa (on a forestay), a free-flying spinnaker's luff is held open
      // ONLY by sheet tension pulling aft against the tack & head!
      // - Easing 4-7% below razor-edge ideal drops upper-luff tension -> visible upper-luff curl!
      // - Easing 8-12% below ideal drops luff tension across the canopy -> top-down collapse & thrashing!
      // - On dead-downwind symmetric runs (>164° TWA), wind fills the parachute straight from astern.
      const prevCavNorm = clamp(this.totals.cavityPressure, 0, 1);
      const isSymSpin = windCtx.spinType === 'sym';
      spinSlackReachMask = isSymSpin ? clamp((168 - windCtx.absTwaDeg) / 14, 0.15, 1.0) : 1.0;
      spinSheetDeficit = Math.max(0, windCtx.spinIdealSheet - windCtx.spinSheetTightness);
      const hardPinchLeak = clamp(((isSymSpin ? 88 : 74) - windCtx.absTwaDeg) / 14, 0, 1);

      let bowlDepthSum = 0;
      let inflowSum = 0;
      let aeroLeakSum = 0;
      let upperLeakSum = 0;
      let upperRows = 0;
      let hookSum = 0;
      let backFaceFracSum = 0;
      let nRows = 0;

      const midCol = Math.floor(this.segU / 2);
      const luffQuarterCol = Math.max(2, Math.floor(this.segU * 0.24));
      for (let iv = Math.max(2, Math.floor(this.segV * 0.2)); iv <= Math.min(this.segV - 2, Math.floor(this.segV * 0.8)); iv++) {
        const vFrac = iv / this.segV;
        if (vFrac > this.snuffBottomV - 0.04) continue;
        const iL = this.nodeIndex(0, iv) * 3;
        const iQ = this.nodeIndex(luffQuarterCol, iv) * 3;
        const iM = this.nodeIndex(midCol, iv) * 3;
        const iT = this.nodeIndex(this.segU, iv) * 3;
        const chLen = Math.max(0.2, Math.hypot(this.pos[iT] - this.pos[iL], this.pos[iT + 2] - this.pos[iL + 2]));
        const midDx = this.pos[iM] - (this.pos[iL] + this.pos[iT]) * 0.5;
        const midDz = this.pos[iM + 2] - (this.pos[iL + 2] + this.pos[iT + 2]) * 0.5;
        const bulge = midDx * stripOutX[iv] + midDz * stripOutZ[iv];
        // Allow negative bulge detection (luff/belly folding INWARD into the bowl!)
        bowlDepthSum += clamp(bulge / chLen, -0.22, 0.48);

        // Measure actual forward-quarter luff bulge: when the luff folds inward (qBulge < 0), the mouth collapses!
        const qDx = this.pos[iQ] - lerp(this.pos[iL], this.pos[iT], luffQuarterCol / this.segU);
        const qDz = this.pos[iQ + 2] - lerp(this.pos[iL + 2], this.pos[iT + 2], luffQuarterCol / this.segU);
        const qBulge = (qDx * stripOutX[iv] + qDz * stripOutZ[iv]) / chLen;
        const foldInward = clamp((0.02 - qBulge) / 0.08, 0, 1);
        backFaceFracSum += foldInward;

        inflowSum += clamp(Math.sin(((stripAoADeg[iv] - 4.0) * Math.PI) / 180), 0, 1);

        // Combine pure 3D aerodynamic AoA/entry leak (ONLY when canopy is actually inflated, prevCavNorm > 0.35!)
        // with slack-luff tension buckling. Gating `entryLeak` by `inflatedWeight` prevents crumpled creases during
        // re-inflation from re-triggering collapse while the kite is peeling back open!
        const hystMarginDeg = this.spinCollapseState * 5.0;
        const aoaLeak = clamp((19.5 + hystMarginDeg - stripAoADeg[iv]) / 8.0, 0, 1);
        const inflatedWeight = clamp((prevCavNorm - 0.55) / 0.25, 0, 1) * clamp(1 - this.spinCollapseState * 1.6, 0, 1);
        const upperCurlBias = 3.0 * clamp((vFrac - 0.35) / 0.45, 0, 1);
        const deadRunFade = clamp((168 - windCtx.absTwaDeg) / 10, 0, 1);
        const entryCurlStartDeg = -43.5 + 2.5 * spinRunBlend + upperCurlBias;
        const entryLeak =
          inflatedWeight > 0.01 && deadRunFade > 0.01
            ? clamp((entryCurlStartDeg - stripLuffEntryAoADeg[iv]) / 9.5, 0, 1) * deadRunFade * inflatedWeight
            : 0;
        // Two-stage slack-luff membrane buckling:
        // - Stage 1 (~4-6% ease): upper luff visibly curls inward as a warning ("ease until it curls")!
        // - Stage 2 (~9-12% ease): curl cascades down, dumping the whole kite into violent thrashing collapse!
        // - Hysteresis (+0.024 while collapsed) keeps a collapsed kite collapsed on partial re-trim (-5%)
        //   while dropping cleanly to 0 when trimmed back to ideal (deficit = 0)!
        const slackHyst = this.spinCollapseState * 0.024;
        const upperSlackStart = 0.048 - 0.020 * clamp((vFrac - 0.38) / 0.45, 0, 1) - slackHyst;
        const slackLeak = clamp((spinSheetDeficit - upperSlackStart) / 0.056, 0, 1) * spinSlackReachMask;

        const rowLeak = Math.max(aoaLeak, entryLeak, slackLeak, hardPinchLeak);
        aeroLeakSum += rowLeak;
        if (vFrac >= 0.45) {
          upperLeakSum += rowLeak;
          upperRows++;
        }
        hookSum += stripLeechHook[iv];
        nRows++;
      }

      const avgBowl = nRows > 0 ? bowlDepthSum / nRows : 0.18;
      const avgHook = nRows > 0 ? hookSum / nRows : 0;
      const avgInwardFold = nRows > 0 ? backFaceFracSum / nRows : 0;
      const avgRowInflow = nRows > 0 ? inflowSum / nRows : 0;
      const meanAeroLeak = nRows > 0 ? aeroLeakSum / nRows : 0;
      const upperAeroLeak = upperRows > 0 ? upperLeakSum / upperRows : meanAeroLeak;

      // Top-down collapse cascade:
      // - Stage 1 (4-6% ease): upperAeroLeak ~0.25..0.52 -> visible upper-luff curl, belly stays filled!
      // - Stage 2 (9-12% ease): upperAeroLeak > 0.56 -> cascades down and dumps cavity into full collapse!
      const cascadeLeak = clamp((upperAeroLeak - 0.56) / 0.28, 0, 1) * 0.90;
      const aeroLeak = Math.max(meanAeroLeak, cascadeLeak);

      // Clean bi-stable recovery check:
      // - Partial re-trim (-5% while collapsed) keeps slackHyst active -> stays collapsed & thrashing!
      // - Full re-trim back to ideal (deficit <= 0.015 & clean inflow & not pinching) flips canRecover=true ->
      //   thrashing calms, wind peels the folded cloth outward, and the kite pops smoothly back to full!
      const freeSpdNow = Math.sqrt(freeSpdSq);
      const recoveryDeficitMax = 0.026 - this.spinCollapseState * 0.014;
      const canRecover =
        hardPinchLeak < 0.15 &&
        spinSheetDeficit * spinSlackReachMask <= recoveryDeficitMax &&
        aeroLeak < 0.28 &&
        avgRowInflow > 0.22;
      spinCanRecover = canRecover;

      spinLuffLeak = Math.max(aeroLeak, avgInwardFold * (canRecover ? 0.04 : 0.72));

      const collapseTrigger = clamp(
        Math.max(
          clamp((aeroLeak - 0.42) / 0.26, 0, 1),
          !canRecover ? clamp((avgInwardFold - 0.34) / 0.34, 0, 1) : 0,
          !fastCavityWarmup && !canRecover && prevCavNorm < 0.18 ? clamp((0.18 - prevCavNorm) / 0.14, 0, 1) : 0
        ),
        0,
        1
      );
      const targetCollapse =
        collapseTrigger > 0.25
          ? clamp(collapseTrigger * 1.18, 0, 1)
          : canRecover
            ? 0
            : Math.max(this.spinCollapseState * 0.96, collapseTrigger);
      if (fastCavityWarmup) {
        this.spinCollapseState = collapseTrigger > 0.42 ? collapseTrigger : 0;
      } else {
        const clothWt = 0.72 + (this.config.arealDensityKgM2 / 0.060) * 0.45;
        const tauCollapse = clamp(1.05 / Math.max(2.2, freeSpdNow), 0.12, 0.25);
        // Re-filling from collapsed takes realistic ~0.6–1.2s as the mouth peels open and catches wind!
        const tauRecover = clamp((2.6 / Math.max(2.0, freeSpdNow)) * clothWt, 0.35, 0.90);
        const cAlpha =
          targetCollapse >= this.spinCollapseState
            ? 1 - Math.exp(-tickDt / tauCollapse)
            : 1 - Math.exp(-tickDt / tauRecover);
        this.spinCollapseState += (targetCollapse - this.spinCollapseState) * cAlpha;
      }

      // NO free-inflation floor when poorly trimmed! Only when cleanly trimmed (canRecover) can a mouth
      // opening seed gradual re-inflation from a collapsed state!
      const cleanSeed = canRecover
        ? lerp(0.68, 0.52, this.spinCollapseState) * clamp((avgRowInflow - 0.18) / 0.26, 0, 1)
        : 0;
      const rawCapture = clamp((avgBowl - 0.025) / 0.165, 0, 1.24);
      const captureFactor = Math.max(rawCapture, cleanSeed) * lerp(1.0, canRecover ? 0.78 : 0.26, this.spinCollapseState);
      const luffRetention =
        clamp(1 - spinLuffLeak * 2.15, 0, 1) * clamp(1 - this.spinCollapseState * (canRecover ? 0.22 : 0.84), 0.08, 1);

      // Over-sheeting leech-exit choke uses the EXACT shared razor-edge ideal sheet!
      const sheetChoke = clamp((windCtx.spinSheetTightness - (windCtx.spinIdealSheet + 0.13)) * 3.8, 0, 1);
      const extremeHook = clamp((avgHook - 0.45) * 2.2, 0, 1);
      spinLeechChoke = clamp((sheetChoke * 0.90 + extremeHook * 0.30) * (1 - spinRunBlend * 0.25), 0, 1);

      // Step 1b-i: Sample 3D ram-pressure inflow source across EVERY node of the concave canopy!
      let stagW = 0;
      let stagUSum = 0;
      let stagVSum = 0;
      for (let iv = 0; iv < this.rows; iv++) {
        const vFrac = iv / this.segV;
        // Pure inflow (NO 0.28 artificial floor! Zero incidence -> zero ram pressure!)
        const rowInflow = clamp(Math.sin(((stripAoADeg[iv] - 4.0) * Math.PI) / 180), 0, 1);
        const inSock = vFrac > this.snuffBottomV - 0.02;
        for (let iu = 0; iu < this.cols; iu++) {
          const idx = iv * this.cols + iu;
          if (inSock) {
            this.cavityRamSrc[idx] = 0;
            this.cavityExposed[idx] = 0;
            this.cavityCpField[idx] = 0;
            continue;
          }
          const i3 = idx * 3;
          sampleLocalWind(windCtx, 'spinnaker', this.pos[i3], this.pos[i3 + 1], this.pos[i3 + 2], wSample);
          const locSpdSq = wSample.vx * wSample.vx + wSample.vz * wSample.vz;
          const locQRatio = clamp(locSpdSq / freeSpdSq, 0.02, 1.35);
          const exposed = clamp(1 - wSample.shadowFactor * 0.94, 0.03, 1.0);
          // Concave belly captures ram pressure most strongly in the interior bowl
          const uFrac = iu / this.segU;
          const bellyWeight = 0.65 + 0.35 * Math.sin(Math.PI * uFrac) * Math.sin(Math.PI * vFrac);
          const ramCp =
            0.96 *
            captureFactor *
            rowInflow *
            locQRatio *
            exposed *
            bellyWeight *
            luffRetention;

          this.cavityRamSrc[idx] = ramCp;
          this.cavityExposed[idx] = exposed;
          this.cavityTargetCp[idx] = ramCp * 0.75;

          if (iu > 0 && iu < this.segU && iv > 1 && iv < this.segV - 1) {
            const w = ramCp * ramCp;
            stagW += w;
            stagUSum += uFrac * w;
            stagVSum += vFrac * w;
          }
        }
      }

      // Step 1b-ii: Solve 2D Elliptic Target Internal Pressure across the connected concave bowl via SOR!
      const kDiffU = lerp(4.0, 6.8, spinRunBlend); // Strong horizontal Pascal equalization across deep concave bowl
      const kDiffV = 1.85; // Vertical dome equalization (foot <-> shoulders)
      const kVentInterior = 0.020 + spinLuffLeak * 1.95;
      const luffEdgeKeep = lerp(0.48, 0.64, spinRunBlend) * clamp(1 - spinLuffLeak * 1.4, 0, 1);
      const leechEdgeKeep = clamp(lerp(0.54, 0.74, spinRunBlend) + spinLeechChoke * 0.10, 0.45, 0.80);
      const footEdgeKeep = 0.50;
      const headEdgeKeep = 0.90;

      const sorOmega = 1.58;
      for (let pass = 0; pass < 24; pass++) {
        for (let iv = 1; iv < this.segV; iv++) {
          if (iv / this.segV > this.snuffBottomV - 0.02) continue;
          const rowOff = iv * this.cols;
          for (let iu = 1; iu < this.segU; iu++) {
            const idx = rowOff + iu;
            const pL = this.cavityTargetCp[idx - 1];
            const pR = this.cavityTargetCp[idx + 1];
            const pD = this.cavityTargetCp[idx - this.cols];
            const pU = this.cavityTargetCp[idx + this.cols];
            const exp = this.cavityExposed[idx];
            const kSrc = 0.025 + 0.68 * exp * exp;
            const denom = 2 * (kDiffU + kDiffV) + kSrc + kVentInterior;
            const gsVal = (kDiffU * (pL + pR) + kDiffV * (pD + pU) + kSrc * this.cavityRamSrc[idx]) / denom;
            const nextVal = this.cavityTargetCp[idx] + sorOmega * (gsVal - this.cavityTargetCp[idx]);
            this.cavityTargetCp[idx] = nextVal > 0 ? nextVal : 0;
          }
        }
        for (let iv = 1; iv < this.segV; iv++) {
          const rowOff = iv * this.cols;
          this.cavityTargetCp[rowOff] = this.cavityTargetCp[rowOff + 1] * luffEdgeKeep;
          this.cavityTargetCp[rowOff + this.segU] = this.cavityTargetCp[rowOff + this.segU - 1] * leechEdgeKeep;
        }
        for (let iu = 0; iu < this.cols; iu++) {
          this.cavityTargetCp[iu] = this.cavityTargetCp[this.cols + iu] * footEdgeKeep;
          const headIdx = this.segV * this.cols + iu;
          this.cavityTargetCp[headIdx] = this.cavityTargetCp[headIdx - this.cols] * headEdgeKeep;
        }
      }

      // Step 1b-ii-b: Real Volumetric Canopy Inflation / Deflation Time Constant (Knacke / Wolf τ_fill = C·L/V)!
      // Filling a ~60 m³ spinnaker dome with air takes real physical time (slower in light air & heavier 1.5 oz cloth,
      // crisp in heavy breeze), while venting/collapsing dumps pressure 3–4× faster when the luff curls or blankets!
      const freeSpd = Math.sqrt(freeSpdSq);
      const clothWtFactor = 0.72 + (this.config.arealDensityKgM2 / 0.060) * 0.45;
      // Filling a collapsed dome takes real volumetric time (slower when starting from collapsed state!),
      // while venting/collapsing dumps cavity pressure 4-6× faster!
      const collapseSlowdown = 1 + this.spinCollapseState * (spinCanRecover ? 0.30 : 1.15);
      const tauFill = clamp((4.4 / Math.max(2.2, freeSpd)) * clothWtFactor * collapseSlowdown, 0.42, 1.85);
      const tauVent = clamp(1.10 / Math.max(2.0, freeSpd), 0.10, 0.28);
      const fillAlpha = fastCavityWarmup ? 1.0 : 1 - Math.exp(-tickDt / tauFill);
      const ventAlpha = fastCavityWarmup ? 1.0 : 1 - Math.exp(-tickDt / tauVent);
      for (let i = 0; i < this.nodeCount; i++) {
        const tgt = this.cavityTargetCp[i];
        const cur = this.cavityCpField[i];
        const a = tgt >= cur ? fillAlpha : ventAlpha;
        this.cavityCpField[i] = cur + (tgt - cur) * a;
      }

      // Step 1b-iii: Compute internal tangential cross-flow vector (-∇P_in) & global cavity telemetry!
      let cavSum = 0;
      let cavCnt = 0;
      for (let iv = 0; iv < this.rows; iv++) {
        const ivD = Math.max(0, iv - 1);
        const ivU = Math.min(this.segV, iv + 1);
        for (let iu = 0; iu < this.cols; iu++) {
          const iuL = Math.max(0, iu - 1);
          const iuR = Math.min(this.segU, iu + 1);
          const idx = iv * this.cols + iu;
          const pL = this.cavityCpField[iv * this.cols + iuL];
          const pR = this.cavityCpField[iv * this.cols + iuR];
          const pD = this.cavityCpField[ivD * this.cols + iu];
          const pU = this.cavityCpField[ivU * this.cols + iu];
          // Flow moves down the pressure gradient (-∇P): from windward stagnation core -> leeward side & edges!
          this.cavityFlowU[idx] = -(pR - pL);
          this.cavityFlowV[idx] = -(pU - pD);

          if (iu >= 2 && iu <= this.segU - 2 && iv >= 2 && iv <= this.segV - 2 && iv / this.segV < this.snuffBottomV - 0.04) {
            cavSum += this.cavityCpField[idx];
            cavCnt++;
          }
        }
      }

      spinCavityCp = cavCnt > 0 ? clamp(cavSum / cavCnt, 0, 0.72) : 0;
      if (stagW > 1e-4) {
        spinStagU = clamp(stagUSum / stagW, 0.16, 0.78);
        spinStagV = clamp(stagVSum / stagW, 0.34, 0.68);
      } else {
        spinStagU = lerp(0.24, 0.50, spinRunBlend);
        spinStagV = lerp(0.46, 0.55, spinRunBlend);
      }

      this.totals.cavityStagU = spinStagU;
      this.totals.cavityStagV = spinStagV;
      this.totals.cavityPressure = clamp(spinCavityCp / 0.52, 0, 1);
      this.totals.cavityChoke = spinLeechChoke;
    }

    // 2. Integrate aerodynamic pressure & lift/drag forces over every cloth triangle
    for (let t = 0; t < this.triCount; t++) {
      const ia = this.indices[t * 3];
      const ib = this.indices[t * 3 + 1];
      const ic = this.indices[t * 3 + 2];

      const a3 = ia * 3, b3 = ib * 3, c3 = ic * 3;
      const ax = this.pos[a3], ay = this.pos[a3 + 1], az = this.pos[a3 + 2];
      const bx = this.pos[b3], by = this.pos[b3 + 1], bz = this.pos[b3 + 2];
      const cx = this.pos[c3], cy = this.pos[c3 + 1], cz = this.pos[c3 + 2];

      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;

      let nx = aby * acz - abz * acy;
      let ny = abz * acx - abx * acz;
      let nz = abx * acy - aby * acx;
      const doubleArea = Math.hypot(nx, ny, nz);
      if (doubleArea < 1e-6) continue;
      const area = 0.5 * doubleArea;
      nx /= doubleArea;
      ny /= doubleArea;
      nz /= doubleArea;

      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      const mvx = (this.vel[a3] + this.vel[b3] + this.vel[c3]) / 3;
      const mvy = (this.vel[a3 + 1] + this.vel[b3 + 1] + this.vel[c3 + 1]) / 3;
      const mvz = (this.vel[a3 + 2] + this.vel[b3 + 2] + this.vel[c3 + 2]) / 3;

      const iuA = ia % this.cols, iuB = ib % this.cols, iuC = ic % this.cols;
      const ivA = (ia / this.cols) | 0, ivB = (ib / this.cols) | 0, ivC = (ic / this.cols) | 0;
      const uMid = (iuA + iuB + iuC) / (3 * this.segU);
      const vMid = (ivA + ivB + ivC) / (3 * this.segV);
      const ivRow = clamp(Math.round(vMid * this.segV), 0, this.segV);

      // Cloth enclosed inside the snuffer sock sleeve receives zero wind pressure
      if (this.kind === 'spinnaker' && vMid > this.snuffBottomV) {
        this.normals[a3] += nx * area; this.normals[a3 + 1] += ny * area; this.normals[a3 + 2] += nz * area;
        this.normals[b3] += nx * area; this.normals[b3 + 1] += ny * area; this.normals[b3 + 2] += nz * area;
        this.normals[c3] += nx * area; this.normals[c3 + 1] += ny * area; this.normals[c3 + 2] += nz * area;
        continue;
      }

      sampleLocalWind(windCtx, this.kind, mx, my, mz, wSample);

      const rvx = wSample.vx - mvx;
      const rvy = wSample.vy - mvy;
      const rvz = wSample.vz - mvz;
      const relSpdSq = rvx * rvx + rvy * rvy + rvz * rvz;
      const relSpd = Math.sqrt(relSpdSq);
      if (relSpd < 0.05) continue;

      // Use TRUE parametric outward surface normal!
      // For our (u: luff->leech, v: foot->head) grid, `(-activeSide) * (ab x ac)` ALWAYS points strictly
      // outward everywhere on the canopy — INCLUDING wrapped spinnaker luff & leech shoulders past 90°!
      // Flipping by dot(n, stripOut) previously crushed curved spinnaker shoulders inward!
      const sOutX = stripOutX[ivRow];
      const sOutZ = stripOutZ[ivRow];
      const triSign = -activeSide;
      const lnx = nx * triSign;
      const lny = ny * triSign;
      const lnz = nz * triSign;

      const clothVn = mvx * lnx + mvy * lny + mvz * lnz;

      const chordAoADeg = stripAoADeg[ivRow];
      const entryAoADeg = stripLuffEntryAoADeg[ivRow];
      const sinChordA = Math.sin((chordAoADeg * Math.PI) / 180);
      const q = 0.5 * AIR_DENSITY * relSpdSq;

      let cpPressure: number;
      let flowState: number; // +1 attached, 0 stalled, -1 luffing/curl, -2 shadow

      // Real Birnbaum / Glauert chordwise pressure distribution:
      // In thin-airfoil theory, the suction pressure peak sits ~7-9% ahead of the geometric max-camber apex!
      const pTarget = clamp(this.targetDraftPos - (this.kind === 'genoa' ? 0.095 : 0.075), 0.19, 0.52);
      const suctionExp = Math.log(0.5) / Math.log(pTarget);
      const airfoilSuction =
        this.kind === 'spinnaker'
          ? 0.72 + 0.56 * Math.sin(Math.PI * clamp(uMid, 0.02, 0.98))
          : 0.28 + 1.28 * Math.sin(Math.PI * Math.pow(clamp(uMid, 0.02, 0.98), suctionExp));

      const luffThresholdDeg =
        this.kind === 'spinnaker' ? 16.5 + this.spinCollapseState * 6.5 : this.kind === 'genoa' ? 10.5 : 10.0;
      const stallThresholdDeg = this.kind === 'spinnaker' ? 58 : 28;

      // Local 3D surface incidence against true outward normal:
      // On a spinnaker, when wind hits the CONVEX/OUTSIDE face (localCosN < 0), it physically slams
      // the cloth inward and folds the luff back into the bowl (true FSI buckling feedback)!
      const localCosN = (rvx * lnx + rvy * lny + rvz * lnz) / relSpd;

      // Smooth continuous aerodynamic pressure across attached / stall / luff / wake regimes
      // On a spinnaker there is NO rigid mast/stay holding an airfoil, so lift drops cleanly to 0 at low AoA!
      const liftFactor =
        this.kind === 'spinnaker'
          ? isDownwindDrag
            ? clamp(0.18 + 1.15 * Math.max(0, sinChordA - 0.06), 0.0, 1.35)
            : clamp(2.95 * Math.max(0, sinChordA - 0.08), 0.0, 1.42)
          : isDownwindDrag
            ? clamp(0.62 + 0.72 * sinChordA, 0.42, 1.35)
            : clamp(0.32 + 2.8 * sinChordA, 0.32, 1.42);
      const attachedCp = liftFactor * airfoilSuction;
      const stallBlend = isDownwindDrag
        ? 0
        : clamp((chordAoADeg - (stallThresholdDeg - 3.0)) / 9.0, 0, 1);
      const stallDepth = clamp((chordAoADeg - stallThresholdDeg) / 20, 0, 1);
      const stalledCp = lerp(1.32, 0.92, stallDepth) * (0.65 + 0.45 * uMid);

      let baseCp = lerp(attachedCp, stalledCp, stallBlend);
      flowState = stallBlend > 0.55 ? 0 : 1;

      if (uMid > 0.72 && stripLeechHook[ivRow] > 0.25 && !isDownwindDrag) {
        flowState = 0;
        baseCp *= 0.68;
      }

      // Smooth luffing / negative-incidence blend
      const luffBlend = clamp(
        (luffThresholdDeg + 2.0 - chordAoADeg) / (this.kind === 'spinnaker' ? 7.5 : 4.2),
        0,
        1
      );
      if (luffBlend > 0.01) {
        const deficit = clamp(
          (luffThresholdDeg + 1.5 - chordAoADeg) / (this.kind === 'spinnaker' ? 16.0 : 9.0),
          0,
          1.55
        );
        const luffEdgeMask = Math.pow(clamp(1 - uMid / 0.48, 0, 1), 1.15);
        if (this.kind === 'spinnaker') {
          // Real violent nylon flogging & inward buckling when a spinnaker luffs!
          const luffCp =
            uMid < 0.44
              ? -1.25 * deficit * luffEdgeMask
              : Math.max(-0.35, 0.16 * (1 - deficit * 1.15) * airfoilSuction);
          baseCp = lerp(baseCp, luffCp, luffBlend);
        } else {
          // Real traveling cloth wave propagating aft at ~11 rad/s (faster in strong breeze) + inward luff bubble!
          const waveFreq = 9.5 + clamp(relSpd * 0.45, 0, 6.0);
          const travelWave = Math.sin(uMid * 10.5 - windCtx.timeSec * waveFreq + vMid * 3.8);
          const secondHarm = 0.35 * Math.sin(uMid * 18.0 - windCtx.timeSec * (waveFreq * 1.45) - vMid * 2.4);
          const flogAmp = (1.35 + 1.45 * clamp(deficit, 0, 1.2)) * (0.45 + 0.55 * uMid);
          const flogOsc = (travelWave + secondHarm) * flogAmp * clamp(deficit, 0.25, 1.35);
          // Distinct inward reverse-camber bubble near the luff when pinching/luffing!
          const bubbleInward = -1.55 * deficit * luffEdgeMask;
          // Full flog (>0.55 deficit) drops aft lift to zero & flogs full chord; soft pinch keeps aft partially filled
          const aftResidual = 0.28 * clamp(1 - deficit * 1.15, 0, 1) * airfoilSuction;
          const luffCp =
            uMid < 0.38
              ? bubbleInward + flogOsc * 0.75
              : aftResidual + flogOsc;
          baseCp = lerp(baseCp, luffCp, luffBlend);
        }
        if (luffBlend > 0.38 && (uMid < 0.44 || deficit > 0.42)) {
          flowState = -1;
        }
      }

      // Real spinnaker leading-edge luff curl & local 3D back-face wind slap (NO chordAoA<28° lockout!):
      // Active across ALL reaching & broad-reaching angles: upper luff (v=0.50..0.85) curls FIRST as soon as
      // the curved luff shoulder turns past the apparent wind (~ -37°..-41°), then wind strikes the convex front
      // face (localCosN < -0.05) and actively folds the entire luff inward into full collapse!
      let spinCurlBlend = 0;
      if (this.kind === 'spinnaker' && vMid > 0.08 && vMid < 0.96) {
        const deadRunFade = clamp((168 - windCtx.absTwaDeg) / 10, 0, 1);
        if (uMid < 0.44 && deadRunFade > 0.01) {
          const hyst = this.spinCollapseState * 5.0;
          const inflatedW =
            clamp((this.totals.cavityPressure - 0.55) / 0.25, 0, 1) * clamp(1 - this.spinCollapseState * 1.6, 0, 1);
          const upperBias = 3.0 * clamp((vMid - 0.35) / 0.45, 0, 1);
          const entryStart = -43.0 + 2.5 * spinRunBlend + upperBias;
          const entryGate = inflatedW > 0.01 ? clamp((entryStart - entryAoADeg) / 9.5, 0, 1) * inflatedW : 0;
          const lowChordGate = clamp((21.0 + hyst - chordAoADeg) / 8.0, 0, 1);
          // Slack-luff upper-first curl: easing 4-6% visibly folds the upper luff edge inward!
          const slackHyst = this.spinCollapseState * 0.024;
          const vCurlStart = 0.048 - 0.022 * clamp((vMid - 0.35) / 0.50, 0, 1) - slackHyst;
          const slackCurlGate = clamp((spinSheetDeficit - vCurlStart) / 0.056, 0, 1) * spinSlackReachMask;
          // Upper luff curls FIRST just like a real spinnaker!
          const heightBias = 0.78 + 0.42 * clamp((vMid - 0.28) / 0.55, 0, 1);
          const rawCurl = Math.max(entryGate, lowChordGate, slackCurlGate);
          spinCurlBlend = clamp(rawCurl * heightBias * deadRunFade, 0, 1);
          if (spinCurlBlend > 0.02) {
            const edgeMask = Math.pow(clamp(1 - uMid / 0.46, 0, 1), 1.0);
            const curlCp = -1.35 * (0.35 + 1.10 * rawCurl) * edgeMask;
            baseCp = lerp(baseCp, curlCp, spinCurlBlend);
            if (spinCurlBlend > 0.26) flowState = -1;
          }
        }
        // True 3D back-face wind impingement: whenever wind hits the convex outside of the luff/forward fold
        // (and not actively recovering under clean trim!), it actively pushes the fold DEEPER inward!
        if (
          localCosN < -0.05 &&
          uMid < 0.72 &&
          (spinCurlBlend > 0.08 || luffBlend > 0.08 || (!spinCanRecover && this.spinCollapseState > 0.12))
        ) {
          const backFaceStr = Math.pow(clamp((-localCosN - 0.05) / 0.50, 0, 1), 0.82);
          const backFaceMask = lerp(1.0, 0.38, uMid / 0.72);
          baseCp -= 1.48 * backFaceStr * backFaceMask;
          if (backFaceStr > 0.18) flowState = -1;
        }
      }

      // Real aerodynamic cavity-dump collapse propagation:
      // Once the luff folds inward (spinLuffLeak > 0.20) or collapseState rises, positive inflation vents away —
      // while allowing a gentle mouth-peeling fill force (0.34) ONLY once cleanly re-trimmed (spinCanRecover)!
      if (this.kind === 'spinnaker' && (spinLuffLeak > 0.20 || this.spinCollapseState > 0.22)) {
        const dumpFrac = clamp(
          Math.max((spinLuffLeak - 0.20) / 0.36, (this.spinCollapseState - 0.22) / 0.55),
          0,
          1
        );
        if (baseCp > 0) {
          baseCp *= lerp(1.0, spinCanRecover ? 0.72 : 0.0, dumpFrac);
        }
        if (dumpFrac > 0.45 && uMid < 0.70 && !spinCanRecover) {
          flowState = -1;
        }
      }

      // Smooth wake-shadow attenuation & soft eddy buffeting (no jump at shadowFactor = 0.42!)
      const shadowBlend = clamp((wSample.shadowFactor - 0.18) / 0.42, 0, 1);
      if (shadowBlend > 0.01) {
        const eddyBuffet =
          Math.sin(windCtx.timeSec * 4.8 + vMid * 5.0 + uMid * 3.8) * 0.05 * shadowBlend;
        const wakeCp = lerp(0.16, -0.02, shadowBlend) * Math.max(0.2, sinChordA) + eddyBuffet;
        cpPressure = lerp(baseCp * (1 - wSample.shadowFactor * 0.45), wakeCp, shadowBlend);
        if (wSample.shadowFactor > 0.42) flowState = -2;
      } else {
        cpPressure = baseCp * clamp(1 - wSample.shadowFactor * 0.85, 0.35, 1.0);
      }

      // Continuous attachment weight (non-luffing gate for internal cavity equalization!)
      const nonLuffAttach =
        clamp(1 - luffBlend, 0, 1) *
        clamp(1 - spinCurlBlend, 0, 1);
      const smoothAttach = clamp(1 - shadowBlend, 0, 1) * nonLuffAttach;

      // Two-sided spinnaker pressure (Viola & Flay): ΔP = P_in(u,v) - P_out(u,v).
      // - Avoid double-counting internal stagnation on the exposed windward lobe: scale local external
      //   cpPressure down cleanly as deep-run dome mode takes over, while adding BOTH:
      //   1) 2D elliptic internal concave cavity pressure P_in(u,v) equalized laterally across both halves
      //   2) Convex exterior front base-suction (-P_out > 0) acting across the forward-facing convex dome
      //      (which faces open ambient air ahead of the bow even on the leeward half behind the main!).
      let internalCavPa = 0;
      let triCavCp = 0;
      let cavFlowU = 0;
      let cavFlowV = 0;
      if (this.kind === 'spinnaker') {
        triCavCp = (this.cavityCpField[ia] + this.cavityCpField[ib] + this.cavityCpField[ic]) / 3;
        cavFlowU = (this.cavityFlowU[ia] + this.cavityFlowU[ib] + this.cavityFlowU[ic]) / 3;
        cavFlowV = (this.cavityFlowV[ia] + this.cavityFlowV[ib] + this.cavityFlowV[ic]) / 3;

        if (triCavCp > 0.015 && nonLuffAttach > 0.02) {
          // On deep runs, prevent windward-side double-counting so leeward & windward lobes balance realistically!
          const extShare = lerp(0.82, 0.36, spinRunBlend);
          if (cpPressure > 0) {
            cpPressure *= extShare;
          }

          // Internal concave cavity pressure + forward-facing convex exterior base suction (Viola & Flay: ΔCp ≈ 1.3–1.45)
          // PLUS Euler centrifugal turning pressure (ρ V_cav² δ/R) where internal cross-canopy flow sweeps
          // laterally from the exposed windward pocket into the curved outer leeward shoulder & turns to exit!
          const cavInnerCp = triCavCp * (0.90 + 0.44 * spinRunBlend) * nonLuffAttach;
          const convexBaseSuctionCp =
            0.48 * spinRunBlend * clamp(triCavCp / 0.42, 0, 1) * nonLuffAttach;
          // Outward shoulder centrifugal turning boost on the leeward lobe (u = 0.55..0.95) when cross-flow (cavFlowU > 0) is active
          const shoulderTurnMask = Math.sin(Math.PI * clamp((uMid - 0.45) / 0.55, 0, 1)) * (uMid > 0.45 ? 1 : 0);
          const crossFlowBoost =
            clamp(cavFlowU * 14.0, 0, 1.0) * shoulderTurnMask * spinRunBlend * 0.42 * nonLuffAttach;
          let cavCpEff = cavInnerCp + convexBaseSuctionCp + crossFlowBoost;

          // Choked aft exit recirculation when over-sheeted: aft cavity slows, stalls & loses drive!
          if (spinLeechChoke > 0.20 && uMid > 0.48) {
            const aftMask = clamp((uMid - 0.48) / 0.45, 0, 1) * spinLeechChoke;
            const swirlRipple = Math.sin(windCtx.timeSec * 6.0 + vMid * 5.5 - uMid * 4.0) * 0.05 * aftMask;
            cpPressure = cpPressure * (1 - aftMask * 0.48) + swirlRipple;
            cavCpEff *= 1 - aftMask * 0.45;
            if (aftMask > 0.38) flowState = 0;
          }

          internalCavPa = qFree * cavCpEff;

          // If internal cross-flow from the exposed windward half is actively pressurizing this shadowed
          // leeward triangle (triCavCp >= 0.24), the cloth stays round, filled, and attached instead of
          // collapsing limp in the mainsail's wake!
          if (flowState === -2 && triCavCp >= 0.24) {
            flowState = 1;
          }
        }
      }

      // Also bleed external positive pressure smoothly by volumetric cavity fill state during re-inflation
      // so a freshly un-collapsed kite cannot snap full instantaneously before air fills the canopy!
      if (this.kind === 'spinnaker' && cpPressure > 0 && !fastCavityWarmup) {
        const minFillFloor = spinCanRecover ? 0.62 : 0.05;
        const volFillGate = clamp(minFillFloor + (triCavCp / 0.42) * (1 - minFillFloor), minFillFloor, 1.0);
        cpPressure *= volFillGate * clamp(1 - this.spinCollapseState * (spinCanRecover ? 0.24 : 0.72), 0.14, 1.0);
      }

      // Real High-Energy Ripstop Nylon Thrashing & Flogging when a spinnaker curls, collapses, or blows out!
      // Driven by unsteady Kármán vortex shedding & traveling whip waves along the slack nylon sheet —
      // zero when attached & filled, violent & visceral when collapsed in breeze, calming cleanly on refill!
      let spinThrashLevel = 0;
      if (this.kind === 'spinnaker' && !fastCavityWarmup) {
        const collapseWhip = clamp((this.spinCollapseState - 0.18) / 0.62, 0, 1) * (spinCanRecover ? 0.28 : 1.0);
        const rawUnstable = Math.max(luffBlend * 0.95, spinCurlBlend * 0.85, collapseWhip);
        // Shadowed/blanketed kite behind main still buffets softly in wake eddies, while exposed collapsed
        // nylon thrashes violently in full apparent wind!
        const windExpose = clamp(1 - wSample.shadowFactor * 0.65, 0.25, 1.0);
        spinThrashLevel = clamp(rawUnstable * windExpose, 0, 1);
        if (spinThrashLevel > 0.04) {
          const wFreq1 = 10.5 + clamp(relSpd * 0.72, 0, 8.5);
          const wFreq2 = wFreq1 * 1.68;
          const wSlow = 4.6 + clamp(relSpd * 0.25, 0, 3.0);
          // Multi-mode traveling nylon whip waves propagating luff -> leech with vertical phase shear
          const wave1 = Math.sin(uMid * 9.5 - windCtx.timeSec * wFreq1 + vMid * 4.4);
          const wave2 = 0.52 * Math.sin(uMid * 16.5 - windCtx.timeSec * wFreq2 - vMid * 3.1);
          const billow = 0.65 * Math.sin(vMid * 5.8 - windCtx.timeSec * wSlow + uMid * 3.5);
          // Free edges (leech, foot, curling luff) whip far harder than the head pin!
          const freeAmpMask = (0.45 + 0.75 * Math.sin(Math.PI * clamp(vMid, 0.05, 0.95))) * (0.65 + 0.55 * uMid);
          const whipCp = (wave1 + wave2 + billow) * 1.45 * spinThrashLevel * freeAmpMask;
          cpPressure += whipCp;
        }
      }

      // Physically grounded orientation- & flow-regime-aware normal aerodynamic damping (FSI added-air resistance):
      // - Attached / pressurized canopies experience real unsteady-lift damping (~ρ V A v_n) from Δα = -v_n/V.
      // - Collapsed / thrashing nylon has NO attached circulation -> linear damping drops way down so light
      //   0.75 oz ripstop actually whips violently and drops briskly under gravity instead of moving in molasses!
      const baseDampGain = this.kind === 'spinnaker' ? 1.75 : 2.15;
      const totalPressurePa = q * cpPressure + internalCavPa;
      const isFillingWithWind = clothVn * totalPressurePa > 0;
      const effDampGain =
        this.kind === 'spinnaker'
          ? isFillingWithWind
            ? baseDampGain * 1.25
            : baseDampGain * 0.70
          : isFillingWithWind
            ? baseDampGain * 0.85
            : baseDampGain * 1.35;
      // Extra damping on tiny upper-head spinnaker triangles near the head shackle to prevent high-v whipping
      const headCalm = this.kind === 'spinnaker' && vMid > 0.78 ? 1 + (vMid - 0.78) * 5.5 : 1.0;
      const dampSpd =
        this.kind === 'spinnaker'
          ? Math.max(relSpd, Math.sqrt(freeSpdSq) * clamp(triCavCp * 1.35, 0, 0.70))
          : relSpd;
      const spinAttachDamp =
        this.kind === 'spinnaker'
          ? clamp(Math.max(smoothAttach, triCavCp * 1.65) * (1 - spinThrashLevel * 0.88), 0.05, 1.0)
          : 1.0;
      const minLinearSpd =
        this.kind === 'spinnaker'
          ? lerp(0.12, 1.02, spinAttachDamp)
          : lerp(2.6, 0.45, luffBlend);
      const aeroDampScale =
        this.kind === 'spinnaker'
          ? spinAttachDamp
          : lerp(1.0, 0.32, luffBlend);
      const linAeroDamp = Math.max(minLinearSpd, dampSpd * effDampGain * aeroDampScale);
      const quadBluffDamp =
        Math.abs(clothVn) * (this.kind === 'spinnaker' ? lerp(0.68, 0.32, spinThrashLevel) : 0.85);
      const dampForce =
        -clothVn * area * AIR_DENSITY * (linAeroDamp + quadBluffDamp) * headCalm;
      // Smoothly attenuate normal aerodynamic load right across dead-centerline tack/gybe crossover (0° or 180°)
      // so flipping activeSide never slams an instantaneous 1-frame reverse-camber shock across the whole sail!
      const crossNeutralFade =
        this.kind === 'spinnaker'
          ? 1.0
          : clamp(Math.min(windCtx.absTwaDeg, 180 - windCtx.absTwaDeg) / 7.5, 0.12, 1.0);
      const normalForceMag = totalPressurePa * area * this.config.aeroLoadScale * crossNeutralFade + dampForce;

      // Apply internal inflation pressure strictly along the TRUE outward normal on inflated spinnakers
      // (so curved shoulders & upper dome inflate cleanly outward like a real pressurized canopy!),
      // while during re-inflation from a crumpled/inverted collapse (spinCanRecover && cavP < 0.45),
      // blend toward the strip outward chord normal so incoming wind physically un-inverts folded creases!
      const spinRefillBlend =
        this.kind === 'spinnaker' && spinCanRecover && totalPressurePa > 0 && this.totals.cavityPressure < 0.58
          ? clamp((0.58 - this.totals.cavityPressure) / 0.58, 0, 1)
          : 0;
      const localWeight = this.kind === 'spinnaker' ? lerp(0.96, 0.14, spinRefillBlend) : 0.78;
      const chordWeight = 1 - localWeight;
      const dirX = lnx * localWeight + sOutX * chordWeight;
      const dirY = lny * localWeight;
      const dirZ = lnz * localWeight + sOutZ * chordWeight;

      // Attached laminar skin friction is ~0.032; a collapsed thrashing nylon chute experiences ~8x higher
      // turbulent streaming flag drag so the wind physically streams & whips the collapsed sail downwind!
      const dragTan = this.kind === 'spinnaker' ? lerp(0.032, 0.26, spinThrashLevel) : 0.032;
      let fx = dirX * normalForceMag + q * area * dragTan * (rvx / relSpd);
      let fy = dirY * normalForceMag + q * area * dragTan * (rvy / relSpd);
      let fz = dirZ * normalForceMag + q * area * dragTan * (rvz / relSpd);

      // Real Spinnaker Upward Aerodynamic Lift Vector:
      // Pressurized concave canopy generates upward lift across BOTH exposed and cross-pressurized halves!
      if (this.kind === 'spinnaker' && normalForceMag > 0 && triCavCp > 0.08 && nonLuffAttach > 0.02) {
        const effAirSpd = Math.max(relSpd, Math.sqrt(freeSpdSq) * clamp(triCavCp * 1.9, 0, 0.95));
        const breezeLiftRamp = clamp((effAirSpd - 0.90) / 1.10, 0.16, 1.0);
        const upLiftGain = (0.80 + 0.30 * vMid) * clamp((triCavCp - 0.08) / 0.25, 0, 1) * breezeLiftRamp * nonLuffAttach;
        fy += normalForceMag * upLiftGain;
      }

      // Internal Spinnaker Surface Outflow Shear + Lateral Cross-Canopy Turning Impulse driven by REAL -∇P_in!
      if (this.kind === 'spinnaker' && triCavCp > 0.05 && nonLuffAttach > 0.02) {
        const duOut = uMid - spinStagU;
        const dvOut = vMid - spinStagV;
        // Blend solved -∇P_in gradient with geometric radial outflow so air physically sweeps
        // from the high-pressure windward pocket laterally across the leeward half and out the edges!
        const gradScale = 7.5;
        const flowU = cavFlowU * gradScale + lerp(Math.max(0.12, duOut + 0.25), duOut * 1.15, spinRunBlend);
        const flowV = cavFlowV * gradScale + dvOut * lerp(0.35, 0.9, spinRunBlend);
        const fMag = Math.hypot(flowU, flowV) || 1;

        // Approximate local cloth surface tangents along +u (luff->leech) and +v (foot->head)
        const iU0 = this.nodeIndex(Math.max(0, iuA - 1), ivRow) * 3;
        const iU1 = this.nodeIndex(Math.min(this.segU, iuA + 1), ivRow) * 3;
        let tUx = this.pos[iU1] - this.pos[iU0];
        let tUy = this.pos[iU1 + 1] - this.pos[iU0 + 1];
        let tUz = this.pos[iU1 + 2] - this.pos[iU0 + 2];
        const tULen = Math.hypot(tUx, tUy, tUz) || 1;
        tUx /= tULen; tUy /= tULen; tUz /= tULen;

        const iV0 = this.nodeIndex(iuA, Math.max(0, ivRow - 1)) * 3;
        const iV1 = this.nodeIndex(iuA, Math.min(this.segV, ivRow + 1)) * 3;
        let tVx = this.pos[iV1] - this.pos[iV0];
        let tVy = this.pos[iV1 + 1] - this.pos[iV0 + 1];
        let tVz = this.pos[iV1 + 2] - this.pos[iV0 + 2];
        const tVLen = Math.hypot(tVx, tVy, tVz) || 1;
        tVx /= tVLen; tVy /= tVLen; tVz /= tVLen;

        // Stronger lateral outflow momentum on deep runs expands the inflated parachute mouth wide
        // across BOTH pole & non-pole sides of the forestay (real radial parachute expansion)!
        const shearGain = lerp(0.085, 0.24, spinRunBlend);
        const shearMag = qFree * area * shearGain * triCavCp * this.config.aeroLoadScale;
        const wu = flowU / fMag;
        const wv = flowV / fMag;
        fx += (tUx * wu + tVx * wv) * shearMag;
        fy += (tUy * wu + tVy * wv) * shearMag;
        fz += (tUz * wu + tVz * wv) * shearMag;
      }

      // Trailing-edge vortex flutter when leech line is slack or stalled (crisp subtle flutter without slow sail wobble)
      if (uMid > 0.84 && (this.leechTapeScale > 1.015 || flowState === 0)) {
        const flutterAmp =
          (this.leechTapeScale > 1.015 ? (this.leechTapeScale - 1.015) * 12 : 0.09) *
          q *
          area *
          0.22;
        const vortex = Math.sin(windCtx.timeSec * 22 + my * 3.8 + uMid * 9);
        fx += sOutX * flutterAmp * vortex;
        fz += sOutZ * flutterAmp * vortex;
      }

      const f3x = fx / 3, f3y = fy / 3, f3z = fz / 3;
      this.force[a3] += f3x; this.force[a3 + 1] += f3y; this.force[a3 + 2] += f3z;
      this.force[b3] += f3x; this.force[b3 + 1] += f3y; this.force[b3 + 2] += f3z;
      this.force[c3] += f3x; this.force[c3 + 1] += f3y; this.force[c3 + 2] += f3z;

      this.normals[a3] += lnx * area; this.normals[a3 + 1] += lny * area; this.normals[a3 + 2] += lnz * area;
      this.normals[b3] += lnx * area; this.normals[b3 + 1] += lny * area; this.normals[b3 + 2] += lnz * area;
      this.normals[c3] += lnx * area; this.normals[c3 + 1] += lny * area; this.normals[c3 + 2] += lnz * area;

      const effCpNorm =
        this.kind === 'spinnaker'
          ? clamp((totalPressurePa / Math.max(0.5, qFree)) / 1.35, -1, 1)
          : clamp(cpPressure / 1.4, -1, 1);
      const effShadowDiag =
        this.kind === 'spinnaker'
          ? wSample.shadowFactor * clamp((0.36 - triCavCp) / 0.24, 0, 1)
          : wSample.shadowFactor;
      for (const idx of [ia, ib, ic]) {
        this.vertexFlowState[idx] += flowState * area;
        this.vertexPressure[idx] += effCpNorm * area;
        this.vertexShadow[idx] += effShadowDiag * area;
        this.vertexAoADeg[idx] += chordAoADeg * area;
        vWeight[idx] += area;
      }

      totalDrive += -fz;
      totalSide += fx;
      totalHeelMom += Math.max(0.5, my) * fx;
      totalArea += area;

      const triEff = flowState === 1 ? 1.0 : flowState === 0 ? 0.52 : flowState === -2 ? 0.18 : 0.14;
      effAreaSum += triEff * area;
      if (uMid < 0.32) {
        luffEdgeArea += area;
        if (flowState === -1) luffArea += area;
        if (wSample.backwindFactor > 0.30 && (chordAoADeg < 14 || wSample.backwindFactor > 0.55)) {
          backwindArea += area;
        }
      }
      if (flowState === 0) stallArea += area;
      // Only count a spinnaker triangle as genuinely blanketed when internal cavity pressure has ALSO collapsed!
      if (this.kind === 'spinnaker' ? flowState === -2 : wSample.shadowFactor > 0.40) {
        shadowArea += area;
      }
    }

    for (let i = 0; i < this.nodeCount; i++) {
      const w = vWeight[i];
      if (w > 1e-6) {
        this.vertexFlowState[i] /= w;
        this.vertexPressure[i] /= w;
        this.vertexShadow[i] /= w;
        this.vertexAoADeg[i] /= w;
      }
      const i3 = i * 3;
      const nLen = Math.hypot(this.normals[i3], this.normals[i3 + 1], this.normals[i3 + 2]);
      if (nLen > 1e-6) {
        this.normals[i3] /= nLen;
        this.normals[i3 + 1] /= nLen;
        this.normals[i3 + 2] /= nLen;
      }
    }

    const safeArea = Math.max(0.1, totalArea);
    this.totals.driveForceN = totalDrive;
    this.totals.sideForceN = totalSide;
    this.totals.heelMomentNm = totalHeelMom;
    this.totals.avgEfficiency = clamp(effAreaSum / safeArea, 0.05, 1.0);
    this.totals.luffingFrac = luffEdgeArea > 0.05 ? clamp(luffArea / luffEdgeArea, 0, 1) : 0;
    this.totals.stallFrac = clamp(stallArea / safeArea, 0, 1);
    this.totals.shadowFrac = clamp(shadowArea / safeArea, 0, 1);
    this.totals.backwindFrac = luffEdgeArea > 0.05 ? clamp(backwindArea / luffEdgeArea, 0, 1) : 0;
  }

  /**
   * VSPARS-style live geometric scan of ACTUAL simulated horizontal draft stripes!
   * Measures real draft depth %, draft position %, chord angle (twist), and 2D camber polyline.
   */
  scanHorizontalProfiles(heights = [0.26, 0.52, 0.76], leewardSign: number): SailSliceProfile[] {
    const profiles: SailSliceProfile[] = [];
    for (const vFrac of heights) {
      const iv = clamp(Math.round(vFrac * this.segV), 0, this.segV);
      const iLuff = this.nodeIndex(0, iv) * 3;
      const iLeech = this.nodeIndex(this.segU, iv) * 3;
      const lx = this.pos[iLuff], lz = this.pos[iLuff + 2];
      const tx = this.pos[iLeech], tz = this.pos[iLeech + 2];

      const chX = tx - lx;
      const chZ = tz - lz;
      const chordLen = Math.max(0.15, Math.hypot(chX, chZ));
      const ux = chX / chordLen;
      const uz = chZ / chordLen;
      // Outward/leeward perpendicular unit vector
      const nx = leewardSign * uz;
      const nz = -leewardSign * ux;

      let maxCamber = 0;
      let maxDraftU = 0.40;
      let maxIdx = 0;
      const points: [number, number][] = [];

      for (let iu = 0; iu <= this.segU; iu++) {
        const i3 = this.nodeIndex(iu, iv) * 3;
        const rx = this.pos[i3] - lx;
        const rz = this.pos[i3 + 2] - lz;
        const projU = clamp((rx * ux + rz * uz) / chordLen, 0, 1);
        const camber = (rx * nx + rz * nz) / chordLen;
        points.push([projU, camber]);
        if (camber > maxCamber) {
          maxCamber = camber;
          maxDraftU = projU;
          maxIdx = iu;
        }
      }

      // Continuous sub-grid parabolic (3-point VSPARS spline) vertex interpolation around max camber node
      if (maxIdx > 0 && maxIdx < this.segU && maxCamber > 0.01) {
        const [u0, y0] = points[maxIdx - 1];
        const [u1, y1] = points[maxIdx];
        const [u2, y2] = points[maxIdx + 1];
        const denom = y0 - 2 * y1 + y2;
        if (denom < -1e-5) {
          const delta = clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
          maxDraftU = delta >= 0 ? lerp(u1, u2, delta) : lerp(u1, u0, -delta);
          maxCamber = Math.max(maxCamber, y1 - 0.25 * (y0 - y2) * delta);
        }
      }

      const chordAngleDeg = Math.abs((Math.atan2(chX, chZ) * 180) / Math.PI);
      profiles.push({
        heightFrac: vFrac,
        depthPct: clamp(maxCamber * 100, 0, 48),
        draftPosPct: clamp(maxDraftU * 100, 10, 85),
        chordAngleDeg,
        points,
      });
    }
    return profiles;
  }

  /**
   * Sample interpolated flow state (+1 attached, 0 stalled, -1 luffing, -2 shadow) at (u, v).
   */
  sampleFlowState(u: number, v: number): number {
    const iu = clamp(Math.round(u * this.segU), 0, this.segU);
    const iv = clamp(Math.round(v * this.segV), 0, this.segV);
    return this.vertexFlowState[this.nodeIndex(iu, iv)];
  }
}
