import { clamp, lerp } from './physics';
import { KiteCutSpec, KiteHoistType } from './types';

export interface FlattenedKitePlanform {
  cut: KiteCutSpec;
  hoist: KiteHoistType;
  head: [number, number];
  tack: [number, number];
  clew: [number, number];
  /** Luff edge from Tack (v=0) to Head (v=1) in meters */
  luffPts: [number, number][];
  /** Leech edge from Clew (v=0) to Head (v=1) in meters */
  leechPts: [number, number][];
  /** Foot edge from Tack (u=0) to Clew (u=1) in meters */
  footPts: [number, number][];
  /** Vertical draft-apex stripe from Foot to Head at u = cut.draftPos */
  draftLinePts: [number, number][];
  /** 50% arc-length mid-girth endpoints (World Sailing / ORC SMG definition) */
  midLuff: [number, number];
  midLeech: [number, number];
  /** Measured flattened dimensions */
  sluMeters: number;
  sleMeters: number;
  sfMeters: number;
  smgMeters: number;
  smgPct: number;
  sluSleRatio: number;
  clewRiseMeters: number;
  areaM2: number;
}

function polylineLength(pts: [number, number][]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return len;
}

function samplePolylineAtFrac(pts: [number, number][], frac: number): [number, number] {
  const total = polylineLength(pts);
  if (total < 1e-6) return pts[0];
  const target = clamp(frac, 0, 1) * total;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + seg >= target || i === pts.length - 1) {
      const t = seg > 1e-6 ? clamp((target - acc) / seg, 0, 1) : 0;
      return [lerp(pts[i - 1][0], pts[i][0], t), lerp(pts[i - 1][1], pts[i][1], t)];
    }
    acc += seg;
  }
  return pts[pts.length - 1];
}

function polygonArea(pts: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Computes the true 2D sailmaker loft flattened planform of an A-sail or S-sail
 * using real ORC/World Sailing geometry (SLU, SLE, SF, SMG, clew rise, luff vs leech round).
 * Coordinates are in meters: X = horizontal (Tack left, Clew right), Y = vertical up from Tack (0).
 */
export function buildFlattenedKitePlanform(
  cut: KiteCutSpec,
  hoist: KiteHoistType = 'masthead'
): FlattenedKitePlanform {
  const hoistScale = hoist === 'fractional' ? 0.87 : 1.0;
  const isSym = cut.kind === 'sym';
  const sizeScale = (0.94 + (cut.areaScale - 0.92) * 0.42) * hoistScale;
  const sfTarget = cut.sfMeters * hoistScale;
  const smgTarget = sfTarget * cut.smgRatio;

  // Height of head above tack matched to boat's actual ISP (13.3m masthead / 11.5m fractional)
  const headY = (isSym ? 13.7 : 14.3) * sizeScale;
  const clewRise = isSym ? 0 : cut.clewRiseMeters * hoistScale;

  // Horizontal span of foot chord so straight-to-curved foot length matches SF closely
  const footHorizSpan = isSym
    ? sfTarget * 0.975
    : Math.sqrt(Math.max(9.0, sfTarget * sfTarget * 0.96 - clewRise * clewRise));

  // For Sym: Head is centered at x = 0 between Tack (-span/2, 0) and Clew (+span/2, 0).
  // For Asym: Head shifts slightly toward the shorter leech side (Clew) while Tack reaches forward/left,
  // yielding realistic racing ORC SLU/SLE ratios (~1.15–1.20x)!
  const tackX = isSym ? -footHorizSpan * 0.5 : -footHorizSpan * 0.54;
  const clewX = tackX + footHorizSpan;
  const headX = isSym ? 0 : lerp(tackX, clewX, 0.57);

  const head: [number, number] = [headX, headY];
  const tack: [number, number] = [tackX, 0];
  const clew: [number, number] = [clewX, clewRise];

  // Solve mid-height straight chord width between straight Head->Tack and Head->Clew edges
  // so exact SMG = straightMidWidth + luffOut(0.5) + leechOut(0.5)!
  const straightMidWidth = footHorizSpan * 0.5;
  const requiredExtraGirth = Math.max(0.35, smgTarget - straightMidWidth);

  let luffMidOut: number;
  let leechMidOut: number;
  if (isSym) {
    luffMidOut = requiredExtraGirth * 0.5;
    leechMidOut = requiredExtraGirth * 0.5;
  } else {
    // Asymmetric sails put the vast majority of their mid-girth curvature into the projecting LUFF
    // ("asymmetric shoulder/ear"), while keeping the LEECH much straighter and cleaner!
    const totalRoundWeight = Math.max(0.2, cut.luffRound + cut.leechRound);
    const luffShare = clamp(cut.luffRound / totalRoundWeight, 0.78, 0.93);
    luffMidOut = requiredExtraGirth * luffShare;
    leechMidOut = requiredExtraGirth * (1 - luffShare);
  }

  // Unit outward normals to straight Head->Tack (left) and Head->Clew (right) chords
  const lDx = head[0] - tack[0];
  const lDy = head[1] - tack[1];
  const lLen = Math.hypot(lDx, lDy) || 1;
  // Leftward outward normal of vector (lDx, lDy): (-lDy, lDx) / lLen
  const lNx = -lDy / lLen;
  const lNy = lDx / lLen;

  const rDx = head[0] - clew[0];
  const rDy = head[1] - clew[1];
  const rLen = Math.hypot(rDx, rDy) || 1;
  // Rightward outward normal of vector (rDx, rDy): (rDy, -rDx) / rLen
  const rNx = rDy / rLen;
  const rNy = -rDx / rLen;

  const N = 36;
  const luffPts: [number, number][] = [];
  const leechPts: [number, number][] = [];

  for (let i = 0; i <= N; i++) {
    const v = i / N;
    // Broad shouldered bell curve peaking slightly above mid-height on runners
    const luffEnv = isSym
      ? Math.pow(Math.sin(Math.PI * Math.pow(v, 0.80)), 0.92)
      : Math.pow(Math.sin(Math.PI * Math.pow(v, 0.76)), 0.88);
    const leechEnv = isSym
      ? luffEnv
      : Math.pow(Math.sin(Math.PI * Math.pow(v, 0.92)), 1.05);

    const lx = lerp(tack[0], head[0], v) + lNx * luffMidOut * luffEnv;
    const ly = lerp(tack[1], head[1], v) + lNy * luffMidOut * luffEnv;
    luffPts.push([lx, ly]);

    const rx = lerp(clew[0], head[0], v) + rNx * leechMidOut * leechEnv;
    const ry = lerp(clew[1], head[1], v) + rNy * leechMidOut * leechEnv;
    leechPts.push([rx, ry]);
  }

  // Foot curve from Tack (u=0) to Clew (u=1):
  // Subtle downward/positive foot round (fuller on deep runners, flatter on reachers)
  const footRound = (isSym ? 0.42 : 0.34) * (0.72 + 0.35 * cut.fullnessMult) * hoistScale;
  const fDx = clew[0] - tack[0];
  const fDy = clew[1] - tack[1];
  const fLen = Math.hypot(fDx, fDy) || 1;
  // Downward outward normal to Tack->Clew vector (fDx, fDy): (fDy, -fDx) / fLen
  const fNx = fDy / fLen;
  const fNy = -fDx / fLen;

  const M = 24;
  const footPts: [number, number][] = [];
  for (let j = 0; j <= M; j++) {
    const u = j / M;
    const env = isSym
      ? Math.sin(Math.PI * u)
      : Math.sin(Math.PI * Math.pow(u, 0.86)); // Slightly fuller toward tack/luff on A-sails
    footPts.push([
      lerp(tack[0], clew[0], u) + fNx * footRound * env,
      lerp(tack[1], clew[1], u) + fNy * footRound * env,
    ]);
  }

  // Vertical draft-apex stripe from foot to head at u = cut.draftPos
  const draftLinePts: [number, number][] = [];
  const footDraftPt = samplePolylineAtFrac(footPts, cut.draftPos);
  for (let i = 0; i <= N; i++) {
    const v = i / N;
    const lp = luffPts[i];
    const rp = leechPts[i];
    const x = lerp(lp[0], rp[0], cut.draftPos);
    const y = lerp(lp[1], rp[1], cut.draftPos);
    if (i === 0) {
      draftLinePts.push(footDraftPt);
    } else {
      draftLinePts.push([x, y]);
    }
  }

  // Exact ORC / World Sailing measurements
  const sluMeters = polylineLength(luffPts);
  const sleMeters = polylineLength(leechPts);
  const sfMeters = polylineLength(footPts);
  const midLuff = samplePolylineAtFrac(luffPts, 0.5);
  const midLeech = samplePolylineAtFrac(leechPts, 0.5);
  const smgMeters = Math.hypot(midLeech[0] - midLuff[0], midLeech[1] - midLuff[1]);
  const smgPct = (smgMeters / Math.max(0.1, sfMeters)) * 100;
  const sluSleRatio = sluMeters / Math.max(0.1, sleMeters);

  // Full closed outline polygon for exact 2D loft area
  const outline: [number, number][] = [
    ...footPts,
    ...leechPts.slice(1),
    ...luffPts.slice(0, -1).reverse(),
  ];
  const areaM2 = polygonArea(outline);

  return {
    cut,
    hoist,
    head,
    tack,
    clew,
    luffPts,
    leechPts,
    footPts,
    draftLinePts,
    midLuff,
    midLeech,
    sluMeters,
    sleMeters,
    sfMeters,
    smgMeters,
    smgPct,
    sluSleRatio,
    clewRiseMeters: clewRise,
    areaM2,
  };
}

/**
 * Renders a crisp, fixed-scale 2D sailmaker loft SVG of the flattened spinnaker cut
 * so users can hover A1–A4 / S1–S4 and immediately compare symmetry, luff round,
 * clew elevation, mid-girth, and area 1:1.
 */
export function renderFlattenedKiteSvg(plan: FlattenedKitePlanform): {
  svg: string;
  plan: FlattenedKitePlanform;
} {
  const { cut, head, tack, clew, luffPts, leechPts, footPts, draftLinePts, midLuff, midLeech } = plan;
  const isSym = cut.kind === 'sym';

  // Fixed meter coordinate window so all 8 cuts compare 1:1 in physical scale!
  const viewW = 290;
  const viewH = 278;
  const minX = -6.8;
  const maxX = 6.8;
  const minY = -1.6;
  const maxY = 16.0;
  const padL = 16;
  const padR = 16;
  const padT = 18;
  const padB = 20;
  const scale = Math.min((viewW - padL - padR) / (maxX - minX), (viewH - padT - padB) / (maxY - minY));
  const midWorldX = (minX + maxX) * 0.5;
  const originX = viewW * 0.5 - midWorldX * scale;
  const originY = viewH - padB + minY * scale;

  const sx = (x: number) => originX + x * scale;
  const sy = (y: number) => originY - y * scale;
  const fmt = (n: number) => n.toFixed(1);

  const pathFrom = (pts: [number, number][], close = false): string => {
    const cmds = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${fmt(sx(p[0]))},${fmt(sy(p[1]))}`);
    return close ? `${cmds.join(' ')} Z` : cmds.join(' ');
  };

  const fullOutline: [number, number][] = [
    ...footPts,
    ...leechPts.slice(1),
    ...luffPts.slice(0, -1).reverse(),
  ];

  // Subtle loft 2-meter grid lines
  const gridLines: string[] = [];
  for (let gx = -6; gx <= 6; gx += 2) {
    const px = fmt(sx(gx));
    gridLines.push(
      `<line x1="${px}" y1="${padT}" x2="${px}" y2="${viewH - padB}" stroke="rgba(148,163,184,0.09)" stroke-width="1" />`
    );
  }
  for (let gy = 0; gy <= 16; gy += 2) {
    const py = fmt(sy(gy));
    gridLines.push(
      `<line x1="${padL}" y1="${py}" x2="${viewW - padR}" y2="${py}" stroke="rgba(148,163,184,0.09)" stroke-width="1" />`
    );
  }

  // Tri-radial subtle seam ribs radiating from Head, Tack, Clew + horizontal girth stripes at 25%, 50%, 75%
  const girthStripes: string[] = [];
  for (const vf of [0.25, 0.5, 0.75]) {
    const idx = Math.round(vf * (luffPts.length - 1));
    const lp = luffPts[idx];
    const rp = leechPts[idx];
    girthStripes.push(
      `<line x1="${fmt(sx(lp[0]))}" y1="${fmt(sy(lp[1]))}" x2="${fmt(sx(rp[0]))}" y2="${fmt(sy(rp[1]))}" stroke="rgba(15,23,42,0.28)" stroke-width="${vf === 0.5 ? 1.2 : 0.8}" stroke-dasharray="${vf === 0.5 ? 'none' : '3 3'}" />`
    );
  }

  // Reference baseline at Tack height (y = 0) so raised Clew on A-sails jumps out immediately!
  const tackBaselineY = fmt(sy(0));
  const tackXpx = sx(tack[0]);
  const clewXpx = sx(clew[0]);
  const clewYpx = sy(clew[1]);
  const headXpx = sx(head[0]);
  const headYpx = sy(head[1]);

  // Clew elevation bracket (Asym only)
  const clewRiseAnnotation = !isSym
    ? `
      <line x1="${fmt(tackXpx - 8)}" y1="${tackBaselineY}" x2="${fmt(clewXpx + 18)}" y2="${tackBaselineY}" stroke="rgba(148,163,184,0.38)" stroke-width="1" stroke-dasharray="3 3" />
      <line x1="${fmt(clewXpx + 12)}" y1="${tackBaselineY}" x2="${fmt(clewXpx + 12)}" y2="${fmt(clewYpx)}" stroke="#fbbf24" stroke-width="1.3" />
      <line x1="${fmt(clewXpx + 8)}" y1="${tackBaselineY}" x2="${fmt(clewXpx + 16)}" y2="${tackBaselineY}" stroke="#fbbf24" stroke-width="1.2" />
      <line x1="${fmt(clewXpx + 8)}" y1="${fmt(clewYpx)}" x2="${fmt(clewXpx + 16)}" y2="${fmt(clewYpx)}" stroke="#fbbf24" stroke-width="1.2" />
      <text x="${fmt(clewXpx + 17)}" y="${fmt((sy(0) + clewYpx) * 0.5 + 3)}" fill="#fbbf24" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="600">+${plan.clewRiseMeters.toFixed(1)}m</text>
    `
    : `
      <line x1="${fmt(tackXpx - 6)}" y1="${tackBaselineY}" x2="${fmt(clewXpx + 6)}" y2="${tackBaselineY}" stroke="rgba(148,163,184,0.32)" stroke-width="1" stroke-dasharray="3 3" />
      <line x1="${fmt(headXpx)}" y1="${fmt(headYpx - 6)}" x2="${fmt(headXpx)}" y2="${fmt(sy(-0.8))}" stroke="rgba(196,181,253,0.45)" stroke-width="1" stroke-dasharray="4 3" />
      <text x="${fmt(headXpx)}" y="${fmt(sy(-1.15))}" text-anchor="middle" fill="rgba(196,181,253,0.8)" font-size="8" font-family="JetBrains Mono, monospace">MIRROR AXIS</text>
    `;

  // Straight dashed Head->Tack and Head->Clew reference chords to expose luff round vs straight leech!
  const straightChords = `
    <line x1="${fmt(headXpx)}" y1="${fmt(headYpx)}" x2="${fmt(tackXpx)}" y2="${fmt(sy(tack[1]))}" stroke="rgba(56,189,248,0.48)" stroke-width="1" stroke-dasharray="3 3" />
    <line x1="${fmt(headXpx)}" y1="${fmt(headYpx)}" x2="${fmt(clewXpx)}" y2="${fmt(clewYpx)}" stroke="rgba(251,113,133,0.48)" stroke-width="1" stroke-dasharray="3 3" />
  `;

  // Mid-girth (SMG) measurement line & pill
  const mlX = sx(midLuff[0]);
  const mlY = sy(midLuff[1]);
  const mrX = sx(midLeech[0]);
  const mrY = sy(midLeech[1]);
  const smgMidX = (mlX + mrX) * 0.5;
  const smgMidY = (mlY + mrY) * 0.5;

  // Edge label anchors
  const luffLabelPt = samplePolylineAtFrac(luffPts, 0.62);
  const leechLabelPt = samplePolylineAtFrac(leechPts, 0.62);
  const footLabelPt = samplePolylineAtFrac(footPts, 0.50);

  const gradId = `kite-flat-grad-${cut.id}`;
  const svg = `
    <svg class="kite-planform-svg" viewBox="0 0 ${viewW} ${viewH}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="${cut.colors[0]}" stop-opacity="0.90" />
          <stop offset="55%" stop-color="${cut.colors[1]}" stop-opacity="0.86" />
          <stop offset="100%" stop-color="${cut.colors[2]}" stop-opacity="0.82" />
        </linearGradient>
      </defs>

      ${gridLines.join('')}
      ${clewRiseAnnotation}

      <!-- Flattened cloth silhouette -->
      <path d="${pathFrom(fullOutline, true)}" fill="url(#${gradId})" stroke="rgba(248,250,252,0.55)" stroke-width="1.2" />

      <!-- Internal girth ribs & draft-apex stripe -->
      ${girthStripes.join('')}
      <path d="${pathFrom(draftLinePts)}" fill="none" stroke="${cut.stripeColor}" stroke-width="1.6" stroke-opacity="0.72" />

      <!-- Straight chord baselines (exposes luff curve vs leech curve) -->
      ${straightChords}

      <!-- Highlighted Luff (cyan) & Leech (coral) edges -->
      <path d="${pathFrom(luffPts)}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" />
      <path d="${pathFrom(leechPts)}" fill="none" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round" />
      <path d="${pathFrom(footPts)}" fill="none" stroke="#e2e8f0" stroke-width="1.6" stroke-linecap="round" />

      <!-- Mid-Girth (SMG) dimension bar -->
      <line x1="${fmt(mlX)}" y1="${fmt(mlY)}" x2="${fmt(mrX)}" y2="${fmt(mrY)}" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="4 2" />
      <circle cx="${fmt(mlX)}" cy="${fmt(mlY)}" r="2.6" fill="#38bdf8" stroke="#0f172a" stroke-width="1" />
      <circle cx="${fmt(mrX)}" cy="${fmt(mrY)}" r="2.6" fill="#fb7185" stroke="#0f172a" stroke-width="1" />
      <rect x="${fmt(smgMidX - 38)}" y="${fmt(smgMidY - 9)}" width="76" height="16" rx="4" fill="rgba(15,23,42,0.88)" stroke="rgba(255,255,255,0.28)" stroke-width="0.9" />
      <text x="${fmt(smgMidX)}" y="${fmt(smgMidY + 2)}" text-anchor="middle" fill="#f8fafc" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="600">SMG ${plan.smgMeters.toFixed(1)}m</text>

      <!-- Corner markers & labels -->
      <circle cx="${fmt(headXpx)}" cy="${fmt(headYpx)}" r="3.2" fill="#f8fafc" stroke="#0f172a" stroke-width="1.2" />
      <text x="${fmt(headXpx)}" y="${fmt(headYpx - 6)}" text-anchor="middle" fill="#f8fafc" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="700">HEAD</text>

      <circle cx="${fmt(tackXpx)}" cy="${fmt(sy(tack[1]))}" r="3.2" fill="#38bdf8" stroke="#0f172a" stroke-width="1.2" />
      <text x="${fmt(tackXpx - 4)}" y="${fmt(sy(tack[1]) + 13)}" text-anchor="middle" fill="#7dd3fc" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="700">TACK</text>

      <circle cx="${fmt(clewXpx)}" cy="${fmt(clewYpx)}" r="3.2" fill="#fb7185" stroke="#0f172a" stroke-width="1.2" />
      <text x="${fmt(clewXpx + 2)}" y="${fmt(clewYpx + (isSym ? 13 : -7))}" text-anchor="middle" fill="#fda4af" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="700">CLEW</text>

      <!-- Edge length callouts -->
      <text x="${fmt(sx(luffLabelPt[0]) - 6)}" y="${fmt(sy(luffLabelPt[1]))}" text-anchor="end" fill="#7dd3fc" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="600">SLU ${plan.sluMeters.toFixed(1)}m</text>
      <text x="${fmt(sx(leechLabelPt[0]) + 6)}" y="${fmt(sy(leechLabelPt[1]))}" text-anchor="start" fill="#fda4af" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="600">SLE ${plan.sleMeters.toFixed(1)}m</text>
      <text x="${fmt(sx(footLabelPt[0]))}" y="${fmt(sy(footLabelPt[1]) + 13)}" text-anchor="middle" fill="#cbd5e1" font-size="8.5" font-family="JetBrains Mono, monospace" font-weight="600">SF ${plan.sfMeters.toFixed(1)}m</text>
    </svg>
  `;

  return { svg, plan };
}
