import { LiveSailTelemetry } from './engine/sailEngine';
import { SailSliceProfile } from './engine/clothSolver';
import { computeIdealTrim, degToRad, radToDeg } from './physics';
import { buildFlattenedKitePlanform, renderFlattenedKiteSvg } from './spinnakerCut';
import {
  ASYM_CUTS,
  AppState,
  AsymCutId,
  CONTROL_METADATA,
  CameraPreset,
  ControlLineId,
  ForesailType,
  JIB_CUTS,
  JibCutId,
  KiteCutSpec,
  KiteHoistType,
  MainReefLevel,
  PhysicsOutput,
  RigType,
  SYM_CUTS,
  SymCutId,
  VisualToggles,
  getSailCapabilities,
} from './types';

export interface UIActions {
  onSelectCamera: (preset: CameraPreset) => void;
  onStartManeuver: (type: 'tack' | 'gybe') => void;
  onStateChanged: () => void;
  onTouchSteer?: (dir: -1 | 0 | 1) => void;
  onViewportInsetChange?: (insets: { bottomPx: number; rightPx: number }) => void;
  onGetDevExportJson: () => string;
  onImportDevJson: (jsonText: string) => { ok: boolean; cameraPreset: CameraPreset; error?: string };
}

export interface UIController {
  rebuildControls: () => void;
  syncTelemetry: (phys: PhysicsOutput, live: LiveSailTelemetry) => void;
  syncSlidersFromState: () => void;
}

export function initUI(
  state: AppState,
  actions: UIActions,
  initialCameraPreset: CameraPreset = 'quarter'
): UIController {
  // DOM refs
  const appEl = document.getElementById('app')!;
  const hudLeftEl = document.getElementById('hud-left')!;
  const hudBottomEl = document.getElementById('hud-bottom')!;
  const controlPanelEl = document.getElementById('control-panel')!;
  const mobileHudPill = document.getElementById('mobile-hud-pill') as HTMLButtonElement;
  const mobilePortfolioPill = document.getElementById('mobile-portfolio-pill') as HTMLAnchorElement;
  const pillTackDot = document.getElementById('pill-tack-dot')!;
  const pillTwa = document.getElementById('pill-twa')!;
  const pillBsp = document.getElementById('pill-bsp')!;
  const pillHeel = document.getElementById('pill-heel')!;
  const mobileRigPill = document.getElementById('mobile-rig-pill')!;
  const btnOpenControls = document.getElementById('btn-open-controls') as HTMLButtonElement;
  const btnCloseControls = document.getElementById('btn-close-controls') as HTMLButtonElement;
  const btnCloseControlsMobile = document.getElementById('btn-close-controls-mobile') as HTMLButtonElement;
  const btnCloseHud = document.getElementById('btn-close-hud') as HTMLButtonElement;
  const btnCloseBottom = document.getElementById('btn-close-bottom') as HTMLButtonElement;
  const controlSheetHeader = document.getElementById('control-sheet-header')!;
  const btnDockControls = document.getElementById('btn-dock-controls') as HTMLButtonElement;
  const btnDockView = document.getElementById('btn-dock-view') as HTMLButtonElement;
  const btnDockHud = document.getElementById('btn-dock-hud') as HTMLButtonElement;
  const btnMobileSteerL = document.getElementById('btn-mobile-steer-l') as HTMLButtonElement;
  const btnMobileSteerR = document.getElementById('btn-mobile-steer-r') as HTMLButtonElement;

  const tackBadge = document.getElementById('tack-badge')!;
  const valTwa = document.getElementById('val-twa')!;
  const valAwa = document.getElementById('val-awa')!;
  const valAws = document.getElementById('val-aws')!;
  const valBsp = document.getElementById('val-bsp')!;
  const valHeel = document.getElementById('val-heel')!;
  const valEff = document.getElementById('val-eff')!;
  const windVarBadges = document.getElementById('wind-var-badges')!;
  const badgeWindShift = document.getElementById('badge-wind-shift')!;
  const badgeWindGust = document.getElementById('badge-wind-gust')!;
  const valShear = document.getElementById('val-shear')!;
  const valHdg = document.getElementById('val-hdg')!;
  const keySteerA = document.getElementById('key-steer-a')!;
  const keySteerD = document.getElementById('key-steer-d')!;
  const diagnosticsList = document.getElementById('diagnostics-list')!;
  const vsparsSailName = document.getElementById('vspars-sail-name')!;
  const vsparsSvg = document.getElementById('vspars-svg')!;
  const vsparsReadout = document.getElementById('vspars-readout')!;
  const pressureLegend = document.getElementById('pressure-legend')!;
  const calloutBox = document.getElementById('active-line-callout')!;
  const calloutTitle = document.getElementById('callout-title')!;
  const calloutDesc = document.getElementById('callout-desc')!;

  const rigSummaryPill = document.getElementById('rig-summary-pill')!;
  const rigSegBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#rig-type-seg .seg-btn'));
  const btnBowsprit = document.getElementById('btn-bowsprit') as HTMLButtonElement;
  const kiteHoistWrap = document.getElementById('kite-hoist-wrap')!;
  const kiteHoistBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#kite-hoist-wrap .mini-seg'));
  const btnMainToggle = document.getElementById('btn-main-toggle') as HTMLButtonElement;
  const btnGsToggle = document.getElementById('btn-gs-toggle') as HTMLButtonElement;
  const foresailBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#foresail-grid .plan-btn'));

  const posButtonsEl = document.getElementById('pos-buttons')!;
  const btnWindVar = document.getElementById('btn-wind-var') as HTMLButtonElement;
  const btnAutoTrim = document.getElementById('btn-auto-trim') as HTMLButtonElement;
  const btnTack = document.getElementById('btn-tack') as HTMLButtonElement;
  const btnGybe = document.getElementById('btn-gybe') as HTMLButtonElement;
  const btnWing = document.getElementById('btn-wing') as HTMLButtonElement;
  const maneuverStatus = document.getElementById('maneuver-status')!;
  const windSlidersEl = document.getElementById('wind-sliders')!;
  const controlsScrollEl = document.getElementById('controls-scroll')!;

  const camBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-cam]'));
  const toggleBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-toggle]'));

  const devToolbarDivider = document.getElementById('dev-toolbar-divider')!;
  const devToolbarGroup = document.getElementById('dev-toolbar-group')!;
  const btnDevExport = document.getElementById('btn-dev-export') as HTMLButtonElement;

  // Only reveal Dev JSON export/import tool when enabled via URL query parameter (?dev, ?dev=1, ?dev=true)
  const urlParams = new URLSearchParams(window.location.search);
  const devParam = urlParams.get('dev');
  const isDevMode = urlParams.has('dev') && devParam !== '0' && devParam !== 'false';
  devToolbarDivider.classList.toggle('hidden', !isDevMode);
  devToolbarGroup.classList.toggle('hidden', !isDevMode);
  const devModalBackdrop = document.getElementById('dev-modal-backdrop')!;
  const devModalStatus = document.getElementById('dev-modal-status')!;
  const devJsonTextarea = document.getElementById('dev-json-textarea') as HTMLTextAreaElement;
  const btnDevClose = document.getElementById('btn-dev-close') as HTMLButtonElement;
  const btnDevRefresh = document.getElementById('btn-dev-refresh') as HTMLButtonElement;
  const btnDevLoad = document.getElementById('btn-dev-load') as HTMLButtonElement;
  const btnDevDownload = document.getElementById('btn-dev-download') as HTMLButtonElement;
  const btnDevCopy = document.getElementById('btn-dev-copy') as HTMLButtonElement;

  const kitePopoverEl = document.getElementById('kite-planform-popover')!;
  const planformSwatchEl = document.getElementById('planform-swatch')!;
  const planformTitleEl = document.getElementById('planform-title')!;
  const planformSymBadgeEl = document.getElementById('planform-sym-badge')!;
  const planformSvgHostEl = document.getElementById('planform-svg-host')!;
  const planformStatsEl = document.getElementById('planform-stats')!;
  const planformDescEl = document.getElementById('planform-desc')!;

  // --- Responsive Dismissible Panels & Mobile Bottom Sheet State ---
  const mobileMedia = window.matchMedia('(max-width: 820px), (max-height: 520px)');
  const coarsePointerMedia = window.matchMedia('(pointer: coarse)');
  let isMobile = mobileMedia.matches;
  let controlsOpen = !isMobile;
  let hudOpen = !isMobile;
  let viewOpen = !isMobile;

  // --- See-through Ghost Mode While Dragging Any Slider ---
  let activeSlidingRow: HTMLElement | null = null;
  let slideReleaseTimer: number | null = null;

  function beginSliderGhost(row: HTMLElement) {
    if (slideReleaseTimer !== null) {
      window.clearTimeout(slideReleaseTimer);
      slideReleaseTimer = null;
    }
    if (activeSlidingRow && activeSlidingRow !== row) {
      activeSlidingRow.classList.remove('slider-active');
    }
    activeSlidingRow = row;
    row.classList.add('slider-active');
    controlPanelEl.classList.add('is-sliding');
    appEl.classList.add('is-sliding');
  }

  function clearSliderGhostNow() {
    if (slideReleaseTimer !== null) {
      window.clearTimeout(slideReleaseTimer);
      slideReleaseTimer = null;
    }
    if (activeSlidingRow) {
      activeSlidingRow.classList.remove('slider-active');
      activeSlidingRow = null;
    }
    controlPanelEl.classList.remove('is-sliding');
    appEl.classList.remove('is-sliding');
  }

  function endSliderGhost(delayMs = 120) {
    if (!activeSlidingRow) return;
    if (slideReleaseTimer !== null) window.clearTimeout(slideReleaseTimer);
    slideReleaseTimer = window.setTimeout(() => {
      clearSliderGhostNow();
    }, delayMs);
  }

  const onSliderStart = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (!target || !target.classList.contains('slider-input')) return;
    const row = target.closest<HTMLElement>('.slider-row');
    if (row) beginSliderGhost(row);
  };
  controlPanelEl.addEventListener('pointerdown', onSliderStart);
  controlPanelEl.addEventListener('touchstart', onSliderStart, { passive: true });
  controlPanelEl.addEventListener('input', onSliderStart);
  controlPanelEl.addEventListener('change', () => endSliderGhost(110));
  controlPanelEl.addEventListener('focusout', () => endSliderGhost(100));
  window.addEventListener('pointerup', () => endSliderGhost(120));
  window.addEventListener('pointercancel', () => endSliderGhost(80));
  window.addEventListener('touchend', () => endSliderGhost(120), { passive: true });
  window.addEventListener('touchcancel', () => endSliderGhost(80), { passive: true });

  // Notify 3D camera of mobile sheet height/width so the boat cleanly frames outside the drawer
  function notifyViewportInsets() {
    if (!actions.onViewportInsetChange) return;
    if (!isMobile) {
      actions.onViewportInsetChange({ bottomPx: 0, rightPx: 0 });
      return;
    }
    const isLandscapeDrawer = window.innerHeight <= 520 && window.innerWidth > window.innerHeight * 1.15;
    if (controlsOpen) {
      if (isLandscapeDrawer) {
        actions.onViewportInsetChange({ bottomPx: 0, rightPx: Math.round(controlPanelEl.offsetWidth + 16) });
      } else {
        actions.onViewportInsetChange({ bottomPx: Math.round(controlPanelEl.offsetHeight + 68), rightPx: 0 });
      }
      return;
    }
    if (viewOpen) {
      actions.onViewportInsetChange({ bottomPx: Math.round(hudBottomEl.offsetHeight + 68), rightPx: 0 });
      return;
    }
    actions.onViewportInsetChange({ bottomPx: 0, rightPx: 0 });
  }

  function applyDrawerState() {
    controlPanelEl.classList.toggle('dismissed', !controlsOpen);
    hudLeftEl.classList.toggle('dismissed', !hudOpen);
    hudBottomEl.classList.toggle('dismissed', !viewOpen);
    appEl.classList.toggle('controls-dismissed', !controlsOpen);
    mobileHudPill.classList.toggle('hidden', hudOpen);
    mobilePortfolioPill.classList.toggle('hidden', hudOpen);
    btnOpenControls.classList.toggle('hidden', controlsOpen || isMobile);

    btnDockControls.classList.toggle('active', controlsOpen);
    btnDockControls.setAttribute('aria-expanded', String(controlsOpen));
    btnDockView.classList.toggle('active', viewOpen);
    btnDockView.setAttribute('aria-expanded', String(viewOpen));
    btnDockHud.classList.toggle('active', hudOpen);
    btnDockHud.setAttribute('aria-expanded', String(hudOpen));

    if (!controlsOpen) {
      clearSliderGhostNow();
      hideKitePlanformPreview();
      setHighlight(null);
    }

    notifyViewportInsets();
    window.requestAnimationFrame(notifyViewportInsets);
  }

  window.addEventListener('resize', () => {
    window.requestAnimationFrame(notifyViewportInsets);
  });

  function setControlsOpen(open: boolean) {
    controlsOpen = open;
    if (isMobile && open) {
      hudOpen = false;
      viewOpen = false;
    }
    applyDrawerState();
  }

  function setHudOpen(open: boolean) {
    hudOpen = open;
    if (isMobile && open) {
      controlsOpen = false;
      viewOpen = false;
    }
    applyDrawerState();
  }

  function setViewOpen(open: boolean) {
    viewOpen = open;
    if (isMobile && open) {
      controlsOpen = false;
      hudOpen = false;
    }
    applyDrawerState();
  }

  btnOpenControls.addEventListener('click', () => setControlsOpen(true));
  btnCloseControls.addEventListener('click', () => setControlsOpen(false));
  btnCloseControlsMobile.addEventListener('click', () => setControlsOpen(false));
  btnCloseHud.addEventListener('click', () => setHudOpen(false));
  btnCloseBottom.addEventListener('click', () => setViewOpen(false));
  mobileHudPill.addEventListener('click', () => setHudOpen(true));

  btnDockControls.addEventListener('click', () => setControlsOpen(!controlsOpen));
  btnDockView.addEventListener('click', () => setViewOpen(!viewOpen));
  btnDockHud.addEventListener('click', () => setHudOpen(!hudOpen));

  // Swipe down on the mobile trim sheet grab header to dismiss smoothly (portrait bottom sheet)
  let sheetTouchStartY: number | null = null;
  let sheetDragDy = 0;
  controlSheetHeader.addEventListener(
    'touchstart',
    (e) => {
      const isLandscapeDrawer = window.innerHeight <= 520 && window.innerWidth > window.innerHeight * 1.15;
      if (!isMobile || isLandscapeDrawer || e.touches.length !== 1) return;
      sheetTouchStartY = e.touches[0].clientY;
      sheetDragDy = 0;
      controlPanelEl.style.transition = 'none';
    },
    { passive: true }
  );
  controlSheetHeader.addEventListener(
    'touchmove',
    (e) => {
      if (sheetTouchStartY === null || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - sheetTouchStartY;
      if (dy > 0) {
        sheetDragDy = dy;
        controlPanelEl.style.transform = `translateY(${Math.min(dy, 260)}px)`;
      }
    },
    { passive: true }
  );
  const finishSheetDrag = () => {
    if (sheetTouchStartY === null) return;
    controlPanelEl.style.transition = '';
    controlPanelEl.style.transform = '';
    const shouldDismiss = sheetDragDy > 48;
    sheetTouchStartY = null;
    sheetDragDy = 0;
    if (shouldDismiss) setControlsOpen(false);
  };
  controlSheetHeader.addEventListener('touchend', finishSheetDrag, { passive: true });
  controlSheetHeader.addEventListener('touchcancel', finishSheetDrag, { passive: true });

  // Sync cleanly when crossing the desktop/mobile breakpoint (e.g. rotating tablet or resizing window)
  const onBreakpointChange = (e: MediaQueryListEvent) => {
    isMobile = e.matches;
    if (isMobile) {
      controlsOpen = false;
      hudOpen = false;
      viewOpen = false;
    } else {
      controlsOpen = true;
      hudOpen = true;
      viewOpen = true;
    }
    applyDrawerState();
  };
  mobileMedia.addEventListener('change', onBreakpointChange);

  // Touch & pointer hold steering on mobile dock arrows + HUD A/D keys
  function bindSteerHold(el: HTMLElement, dir: -1 | 1) {
    const start = (e: PointerEvent) => {
      e.preventDefault();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture unsupported
      }
      actions.onTouchSteer?.(dir);
    };
    const stop = () => {
      actions.onTouchSteer?.(0);
    };
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('lostpointercapture', stop);
  }
  bindSteerHold(btnMobileSteerL, 1);
  bindSteerHold(btnMobileSteerR, -1);
  bindSteerHold(keySteerA, 1);
  bindSteerHold(keySteerD, -1);

  applyDrawerState();

  function showKitePlanformPreview(cut: KiteCutSpec, anchorEl: HTMLElement) {
    if (isMobile || coarsePointerMedia.matches) return;
    const hoist: KiteHoistType = state.rigType === 'masthead' ? 'masthead' : state.kiteHoist;
    const plan = buildFlattenedKitePlanform(cut, hoist);
    const { svg } = renderFlattenedKiteSvg(plan);
    const isSym = cut.kind === 'sym';

    planformSwatchEl.style.background = `linear-gradient(135deg,${cut.colors[0]},${cut.colors[1]})`;
    planformTitleEl.textContent = `${cut.label} (${hoist === 'fractional' ? 'Frac' : 'MH'} Loft Cut)`;
    planformSymBadgeEl.textContent = isSym
      ? 'SYM • SLU 1.00× SLE'
      : `ASYM • SLU ${plan.sluSleRatio.toFixed(2)}× SLE`;
    planformSymBadgeEl.className = `planform-sym-badge ${isSym ? 'sym' : 'asym'}`;
    planformSvgHostEl.innerHTML = svg;
    const sailKg = plan.areaM2 * cut.arealDensityKgM2 + cut.sheetMassKg;
    planformStatsEl.innerHTML = `
      <div class="planform-stat">
        <span class="planform-stat-lbl">SMG / SF</span>
        <span class="planform-stat-val">${Math.round(plan.smgPct)}%</span>
      </div>
      <div class="planform-stat">
        <span class="planform-stat-lbl">CLOTH WT</span>
        <span class="planform-stat-val">${cut.clothWeightOz} oz</span>
      </div>
      <div class="planform-stat">
        <span class="planform-stat-lbl">AREA / WT</span>
        <span class="planform-stat-val">${plan.areaM2.toFixed(0)}m²·${sailKg.toFixed(1)}kg</span>
      </div>
      <div class="planform-stat">
        <span class="planform-stat-lbl">SWEET TWA</span>
        <span class="planform-stat-val">${cut.idealMinTwa}°–${cut.idealMaxTwa}°</span>
      </div>
    `;
    planformDescEl.textContent = `${cut.shortDesc} • Ideal ~${cut.idealTwsMid} kt TWS`;

    kitePopoverEl.classList.remove('hidden');
    // Vertically align near the hovered button, clamped cleanly inside the viewport
    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = kitePopoverEl.getBoundingClientRect();
    const panelWidth = window.innerWidth <= 900 ? 295 : 344;
    kitePopoverEl.style.right = `${panelWidth + 24}px`;
    const idealTop = anchorRect.top + anchorRect.height * 0.5 - popRect.height * 0.5;
    const clampedTop = Math.max(14, Math.min(window.innerHeight - popRect.height - 14, idealTop));
    kitePopoverEl.style.top = `${Math.round(clampedTop)}px`;
  }

  function hideKitePlanformPreview() {
    kitePopoverEl.classList.add('hidden');
  }

  const sliderInputs = new Map<string, { input: HTMLInputElement; valEl: HTMLSpanElement }>();

  // --- Wind Sliders (TWA & TWS) ---
  function buildWindSliders() {
    windSlidersEl.innerHTML = '';

    // True Wind Angle slider (-178 Port .. +178 Starboard)
    const twaRow = document.createElement('div');
    twaRow.className = 'slider-row';
    twaRow.innerHTML = `
      <div class="slider-top">
        <label class="slider-label-wrap" for="wind-twa-input"><span class="line-swatch" style="background:#38bdf8" aria-hidden="true"></span>Wind Angle (TWA)</label>
        <span class="slider-val" id="wind-twa-val">45° Stbd</span>
      </div>
      <input class="slider-input" id="wind-twa-input" type="range" min="-178" max="178" step="1" value="${state.signedTwaDeg}" style="--thumb-color:#38bdf8" />
      <div class="slider-ends"><span>Port Run (-178°)</span><span>Bow (0°)</span><span>Stbd Run (+178°)</span></div>
    `;
    windSlidersEl.appendChild(twaRow);
    const twaInput = twaRow.querySelector<HTMLInputElement>('#wind-twa-input')!;
    const twaValEl = twaRow.querySelector<HTMLSpanElement>('#wind-twa-val')!;
    twaInput.addEventListener('input', () => {
      state.maneuver.active = false;
      state.signedTwaDeg = parseFloat(twaInput.value);
      if (Math.abs(state.signedTwaDeg) < 140) {
        state.wingOnWing = false;
      }
      // Keep boat steady in world when manually dragging wind angle; shift world wind instead
      state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;
      updateWindSliderLabels();
      updatePosActiveStates();
      actions.onStateChanged();
    });

    // True Wind Speed slider (5..30 kt)
    const twsRow = document.createElement('div');
    twsRow.className = 'slider-row';
    twsRow.innerHTML = `
      <div class="slider-top">
        <label class="slider-label-wrap" for="wind-tws-input"><span class="line-swatch" style="background:#f59e0b" aria-hidden="true"></span>Wind Speed (TWS)</label>
        <span class="slider-val" id="wind-tws-val">${state.twsKnots.toFixed(0)} kt</span>
      </div>
      <input class="slider-input" id="wind-tws-input" type="range" min="5" max="30" step="1" value="${state.twsKnots}" style="--thumb-color:#f59e0b" />
      <div class="slider-ends"><span>Light (5 kt)</span><span>Fresh (15 kt)</span><span>Heavy (30 kt)</span></div>
    `;
    windSlidersEl.appendChild(twsRow);
    const twsInput = twsRow.querySelector<HTMLInputElement>('#wind-tws-input')!;
    const twsValEl = twsRow.querySelector<HTMLSpanElement>('#wind-tws-val')!;
    twsInput.addEventListener('input', () => {
      state.twsKnots = parseFloat(twsInput.value);
      twsValEl.textContent = `${state.twsKnots.toFixed(0)} kt`;
      actions.onStateChanged();
    });

    sliderInputs.set('__twa', { input: twaInput, valEl: twaValEl });
    sliderInputs.set('__tws', { input: twsInput, valEl: twsValEl });
    updateWindSliderLabels();
  }

  function updateWindSliderLabels(liveTwaDeg?: number, liveTwsKnots?: number) {
    const twa = sliderInputs.get('__twa');
    if (twa) {
      if (document.activeElement !== twa.input) {
        twa.input.value = String(Math.round(state.signedTwaDeg));
      }
      const side = state.signedTwaDeg >= 0 ? 'Stbd' : 'Port';
      if (state.windVariability && liveTwaDeg !== undefined) {
        twa.valEl.textContent = `${Math.abs(Math.round(state.signedTwaDeg))}° → ${Math.abs(Math.round(liveTwaDeg))}° ${side}`;
      } else {
        twa.valEl.textContent = `${Math.abs(Math.round(state.signedTwaDeg))}° ${side}`;
      }
    }
    const tws = sliderInputs.get('__tws');
    if (tws) {
      if (document.activeElement !== tws.input) {
        tws.input.value = String(Math.round(state.twsKnots));
      }
      if (state.windVariability && liveTwsKnots !== undefined) {
        tws.valEl.textContent = `${Math.round(state.twsKnots)} → ${liveTwsKnots.toFixed(1)} kt`;
      } else {
        tws.valEl.textContent = `${Math.round(state.twsKnots)} kt`;
      }
    }
  }

  // --- Rig, Bowsprit & Sail Combo Event Handlers ---
  const ensureValidTwaForPlan = (autoTrim: boolean) => {
    const caps = getSailCapabilities(state);
    const sign = state.signedTwaDeg >= 0 ? 1 : -1;
    const abs = Math.abs(state.signedTwaDeg);
    if (abs < caps.minTwaDeg || abs > caps.maxTwaDeg) {
      // When switching from upwind to a spinnaker, land in its prime downwind sweet spot
      // rather than the extreme tight-reach edge!
      if (abs < caps.minTwaDeg && caps.spinnaker !== 'none') {
        const preferred = caps.spinnaker === 'sym' ? 155 : 135;
        let best = caps.validPointsOfSail[0];
        let bestDist = Infinity;
        for (const p of caps.validPointsOfSail) {
          const d = Math.abs(p.twaDeg - preferred);
          if (d < bestDist) {
            bestDist = d;
            best = p;
          }
        }
        state.signedTwaDeg = sign * best.twaDeg;
      } else {
        // Snap cleanly to the nearest valid point of sail!
        let best = caps.validPointsOfSail[0];
        let bestDist = Infinity;
        for (const p of caps.validPointsOfSail) {
          const d = Math.abs(p.twaDeg - abs);
          if (d < bestDist) {
            bestDist = d;
            best = p;
          }
        }
        state.signedTwaDeg = sign * best.twaDeg;
      }
      state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;
    }
    if (autoTrim) {
      applyIdealTrim();
    }
  };

  const applyIdealTrim = () => {
    const ideal = computeIdealTrim(
      state.rigType,
      state.foresail,
      state.bowsprit,
      Math.abs(state.signedTwaDeg),
      state.twsKnots,
      {
        mainUp: state.mainUp,
        mainReef: state.mainReef,
        staysailUp: state.staysailUp,
        wingOnWing: state.wingOnWing,
        jibCut: state.jibCut,
        asymCut: state.asymCut,
        symCut: state.symCut,
        furlAmount: state.genoa.furlAmount,
        snufferSock: state.spinnaker.useSnufferSock ? state.spinnaker.snufferSock : 0,
      }
    );
    const keepSock = state.spinnaker.useSnufferSock;
    const keepSockVal = keepSock ? state.spinnaker.snufferSock : 0;
    state.main = { ...ideal.main };
    state.genoa = { ...ideal.genoa };
    state.spinnaker = { ...ideal.spinnaker, useSnufferSock: keepSock, snufferSock: keepSockVal };
    state.staysail = { ...ideal.staysail };
    syncSlidersFromState();
  };

  for (const btn of rigSegBtns) {
    btn.addEventListener('click', () => {
      const rig = btn.dataset.rig as RigType;
      if (state.rigType === rig) return;
      state.rigType = rig;
      if (rig === 'masthead') state.kiteHoist = 'masthead';
      rebuildControls();
      actions.onStateChanged();
    });
  }

  btnBowsprit.addEventListener('click', () => {
    state.bowsprit = !state.bowsprit;
    ensureValidTwaForPlan(false);
    rebuildControls();
    actions.onStateChanged();
  });

  for (const btn of kiteHoistBtns) {
    btn.addEventListener('click', () => {
      state.kiteHoist = btn.dataset.hoist as KiteHoistType;
      rebuildControls();
      actions.onStateChanged();
    });
  }

  btnMainToggle.addEventListener('click', () => {
    if (state.mainUp && state.foresail === 'none') {
      // Keep at least one sail hoisted
      state.foresail = 'genoa';
    }
    state.mainUp = !state.mainUp;
    if (!state.mainUp) state.wingOnWing = false;
    ensureValidTwaForPlan(true);
    rebuildControls();
    actions.onStateChanged();
  });

  for (const btn of foresailBtns) {
    const foreType = btn.dataset.fore as ForesailType;
    if (foreType === 'asym' || foreType === 'asym_pole' || foreType === 'sym') {
      btn.addEventListener('mouseenter', () => {
        const cut = foreType === 'sym' ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];
        showKitePlanformPreview(cut, btn);
      });
      btn.addEventListener('mouseleave', hideKitePlanformPreview);
      btn.addEventListener('focus', () => {
        const cut = foreType === 'sym' ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];
        showKitePlanformPreview(cut, btn);
      });
      btn.addEventListener('blur', hideKitePlanformPreview);
    }
    btn.addEventListener('click', () => {
      const nextFore = btn.dataset.fore as ForesailType;
      state.foresail = nextFore;
      if (nextFore !== 'genoa') state.wingOnWing = false;
      if (nextFore === 'none') {
        state.staysailUp = false;
        if (!state.mainUp) state.mainUp = true;
      }
      hideKitePlanformPreview();
      ensureValidTwaForPlan(true);
      rebuildControls();
      actions.onStateChanged();
    });
  }

  btnGsToggle.addEventListener('click', () => {
    if (state.foresail === 'none') return;
    state.staysailUp = !state.staysailUp;
    if (state.staysailUp) {
      // Freshly hoisted GS comes up trimmed cleanly to the live apparent wind!
      const ideal = computeIdealTrim(
        state.rigType,
        state.foresail,
        state.bowsprit,
        Math.abs(state.signedTwaDeg),
        state.twsKnots,
        {
          mainUp: state.mainUp,
          mainReef: state.mainReef,
          staysailUp: true,
          wingOnWing: state.wingOnWing,
          jibCut: state.jibCut,
          asymCut: state.asymCut,
          symCut: state.symCut,
        }
      );
      state.staysail = { ...ideal.staysail };
      if (state.autoTrim) {
        state.main = { ...ideal.main };
      }
    }
    rebuildControls();
    actions.onStateChanged();
  });

  btnWindVar.classList.toggle('active', state.windVariability);
  btnWindVar.addEventListener('click', () => {
    state.windVariability = !state.windVariability;
    btnWindVar.classList.toggle('active', state.windVariability);
    updateWindSliderLabels();
    actions.onStateChanged();
  });

  btnAutoTrim.classList.toggle('active', state.autoTrim);
  btnAutoTrim.addEventListener('click', () => {
    state.autoTrim = !state.autoTrim;
    btnAutoTrim.classList.toggle('active', state.autoTrim);
    if (state.autoTrim) {
      applyIdealTrim();
      rebuildControls();
    }
    actions.onStateChanged();
  });

  btnTack.addEventListener('click', () => actions.onStartManeuver('tack'));
  btnGybe.addEventListener('click', () => actions.onStartManeuver('gybe'));
  btnWing.addEventListener('click', () => {
    if (!state.mainUp || state.foresail !== 'genoa') return;
    const next = !state.wingOnWing;
    state.wingOnWing = next;
    if (next && Math.abs(state.signedTwaDeg) < 150) {
      // Snap cleanly to Run (170°) with ideal running trim so wing-on-wing works immediately!
      state.maneuver.active = false;
      const sign = state.signedTwaDeg >= 0 ? 1 : -1;
      state.signedTwaDeg = sign * 170;
      state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;
      applyIdealTrim();
      updateWindSliderLabels();
    }
    updatePosActiveStates();
    rebuildControls();
    actions.onStateChanged();
  });

  // Camera buttons (sync initial restored preset!)
  for (const btn of camBtns) {
    btn.classList.toggle('active', btn.dataset.cam === initialCameraPreset);
    btn.addEventListener('click', () => {
      camBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      actions.onSelectCamera(btn.dataset.cam as CameraPreset);
    });
  }

  // Visual toggles (sync initial restored toggles, e.g. Dark Mode, Flow Map, Airflow!)
  for (const btn of toggleBtns) {
    const key = btn.dataset.toggle as keyof VisualToggles;
    const isOn = Boolean(state.toggles[key]);
    btn.classList.toggle('active', isOn);
    btn.setAttribute('aria-pressed', String(isOn));
    btn.addEventListener('click', () => {
      state.toggles[key] = !state.toggles[key];
      btn.classList.toggle('active', state.toggles[key]);
      btn.setAttribute('aria-pressed', String(state.toggles[key]));
      actions.onStateChanged();
    });
  }

  // --- Dev Settings Export / Import Modal ---
  let devStatusTimer: number | null = null;
  function setDevStatus(message: string, kind: 'ok' | 'err') {
    if (devStatusTimer !== null) {
      window.clearTimeout(devStatusTimer);
      devStatusTimer = null;
    }
    devModalStatus.textContent = message;
    devModalStatus.className = `dev-status-pill ${kind}`;
    devStatusTimer = window.setTimeout(() => {
      devModalStatus.classList.add('hidden');
      devStatusTimer = null;
    }, 3500);
  }

  async function copyDevJsonToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      devJsonTextarea.focus();
      devJsonTextarea.select();
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }

  async function openDevExportModal() {
    const json = actions.onGetDevExportJson();
    devJsonTextarea.value = json;
    devModalBackdrop.classList.remove('hidden');
    devJsonTextarea.focus();
    devJsonTextarea.setSelectionRange(0, json.length);
    const copied = await copyDevJsonToClipboard(json);
    if (copied) {
      setDevStatus('✓ Copied to clipboard', 'ok');
    } else {
      setDevStatus('Ready to copy', 'ok');
    }
  }

  function closeDevExportModal() {
    devModalBackdrop.classList.add('hidden');
  }

  btnDevExport.addEventListener('click', () => {
    void openDevExportModal();
  });

  btnDevClose.addEventListener('click', closeDevExportModal);
  devModalBackdrop.addEventListener('click', (e) => {
    if (e.target === devModalBackdrop) closeDevExportModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!devModalBackdrop.classList.contains('hidden')) {
        closeDevExportModal();
      } else if (isMobile && (controlsOpen || hudOpen || viewOpen)) {
        controlsOpen = false;
        hudOpen = false;
        viewOpen = false;
        applyDrawerState();
      }
    }
  });

  btnDevRefresh.addEventListener('click', () => {
    devJsonTextarea.value = actions.onGetDevExportJson();
    setDevStatus('✓ Snapshot refreshed', 'ok');
  });

  btnDevCopy.addEventListener('click', async () => {
    const copied = await copyDevJsonToClipboard(devJsonTextarea.value);
    setDevStatus(copied ? '✓ Copied to clipboard' : 'Select & press Ctrl/Cmd+C', copied ? 'ok' : 'err');
  });

  btnDevDownload.addEventListener('click', () => {
    const json = devJsonTextarea.value.trim() || actions.onGetDevExportJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const twa = Math.abs(Math.round(state.signedTwaDeg));
    const tws = Math.round(state.twsKnots);
    a.href = url;
    a.download = `sail-snapshot-${state.foresail}-${twa}deg-${tws}kt.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDevStatus('✓ Downloaded .json', 'ok');
  });

  btnDevLoad.addEventListener('click', () => {
    const res = actions.onImportDevJson(devJsonTextarea.value);
    if (!res.ok) {
      setDevStatus(res.error ?? 'Failed to load JSON', 'err');
      return;
    }
    for (const btn of camBtns) {
      btn.classList.toggle('active', btn.dataset.cam === res.cameraPreset);
    }
    for (const btn of toggleBtns) {
      const key = btn.dataset.toggle as keyof VisualToggles;
      btn.classList.toggle('active', Boolean(state.toggles[key]));
    }
    updateWindSliderLabels();
    rebuildControls();
    syncSlidersFromState();
    setDevStatus('✓ Settings applied', 'ok');
  });

  // --- Point of Sail Buttons (Context-filtered so invalid points of sail are NEVER shown!) ---
  function rebuildPosButtons() {
    const caps = getSailCapabilities(state);
    posButtonsEl.innerHTML = '';
    for (const pos of caps.validPointsOfSail) {
      const btn = document.createElement('button');
      btn.className = 'pos-btn';
      btn.textContent = pos.label;
      btn.title = `${pos.twaDeg}° TWA — ${pos.shortDesc}`;
      btn.dataset.twa = String(pos.twaDeg);
      btn.addEventListener('click', () => {
        state.maneuver.active = false;
        const sign = state.signedTwaDeg >= 0 ? 1 : -1;
        state.signedTwaDeg = sign * pos.twaDeg;
        if (pos.twaDeg < 145) {
          state.wingOnWing = false;
        }
        state.worldWindFromRad = degToRad(state.signedTwaDeg) - state.boatHeadingRad;
        // Auto-trim to ideal baseline for the snapped point of sail so the shape immediately demonstrates proper trim
        applyIdealTrim();
        updateWindSliderLabels();
        updatePosActiveStates();
        rebuildControls();
        actions.onStateChanged();
      });
      posButtonsEl.appendChild(btn);
    }
    updatePosActiveStates();
  }

  function updatePosActiveStates() {
    const abs = Math.abs(state.signedTwaDeg);
    const btns = Array.from(posButtonsEl.querySelectorAll<HTMLButtonElement>('.pos-btn'));
    for (const b of btns) {
      const target = Number(b.dataset.twa);
      b.classList.toggle('active', Math.abs(abs - target) <= 9);
    }

    const caps = getSailCapabilities(state);
    const canTackNow = caps.canTack && abs <= 125 && !state.maneuver.active;
    const canGybeNow = caps.canGybe && abs >= 75 && !state.maneuver.active;
    const canShowWing = caps.hasMain && caps.hasGenoa;
    btnWing.classList.toggle('hidden', !canShowWing);
    btnWing.classList.toggle('active', canShowWing && state.wingOnWing && abs >= 140);
    btnTack.disabled = !canTackNow;
    btnTack.title = caps.canTack
      ? abs > 125
        ? 'Bearing too deep to tack — use Gybe instead'
        : 'Tack bow through the wind to opposite tack'
      : 'Cannot tack with a spinnaker hoisted — use Gybe';
    btnGybe.disabled = !canGybeNow;
    btnGybe.title =
      abs < 75
        ? 'Sailing upwind — use Tack instead (or bear away to reach/run to gybe)'
        : 'Gybe stern through the wind to opposite tack';
  }

  // --- Highlight Callout Helpers ---
  function setHighlight(id: ControlLineId | null) {
    state.highlightedLine = id;
    if (id) {
      const meta = CONTROL_METADATA[id];
      calloutTitle.textContent = meta.label;
      calloutTitle.style.color = meta.color;
      calloutDesc.textContent = meta.effectHint;
      calloutBox.classList.remove('hidden');
    } else {
      calloutBox.classList.add('hidden');
    }
  }

  // --- Slider Builder Helper ---
  function appendControlSlider(
    parent: HTMLElement,
    id: ControlLineId,
    value: number,
    onChange: (v: number) => void,
    disabled = false
  ) {
    const meta = CONTROL_METADATA[id];
    const row = document.createElement('div');
    row.className = `slider-row${disabled ? ' disabled' : ''}`;

    const formatVal = (v: number): string => {
      if (id === 'traveler') {
        if (Math.abs(v) < 0.04) return 'Center';
        return v > 0 ? `+${Math.round(v * 100)}% Wind` : `${Math.round(v * 100)}% Lee`;
      }
      if (id === 'mastRake') {
        const deg = 1.8 + v * 4.5;
        return `${deg.toFixed(1)}° Aft`;
      }
      return `${Math.round(v * 100)}%`;
    };

    const inputId = `ctrl-${id}`;
    row.innerHTML = `
      <div class="slider-top">
        <label class="slider-label-wrap" for="${inputId}">
          <span class="line-swatch" style="background:${meta.color}" aria-hidden="true"></span>
          ${meta.label}
        </label>
        <span class="slider-val">${formatVal(value)}</span>
      </div>
      <input id="${inputId}" class="slider-input" type="range" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="${value}" ${disabled ? 'disabled' : ''} style="--thumb-color:${meta.color}" />
      <div class="slider-ends"><span>${meta.leftLabel}</span><span>${meta.rightLabel}</span></div>
    `;

    const input = row.querySelector<HTMLInputElement>('input')!;
    const valEl = row.querySelector<HTMLSpanElement>('.slider-val')!;

    row.addEventListener('mouseenter', () => setHighlight(id));
    row.addEventListener('mouseleave', () => {
      if (document.activeElement !== input) setHighlight(null);
    });
    input.addEventListener('focus', () => setHighlight(id));
    input.addEventListener('blur', () => setHighlight(null));
    input.addEventListener('input', () => {
      const num = parseFloat(input.value);
      onChange(num);
      valEl.textContent = formatVal(num);
      setHighlight(id);
      // Pause continuous Auto-Trim if user manually trims a sail control line
      if (state.autoTrim && id !== 'mastRake' && id !== 'genoaFurler' && id !== 'spinSnuffer') {
        state.autoTrim = false;
        btnAutoTrim.classList.remove('active');
      }
      actions.onStateChanged();
    });

    parent.appendChild(row);
    sliderInputs.set(id, { input, valEl });
  }

  // --- Rebuild Control Panel Groups for Current Rig & Sails ---
  function rebuildControls() {
    const caps = getSailCapabilities(state);

    // Sync top buttons
    rigSegBtns.forEach((b) => b.classList.toggle('active', b.dataset.rig === state.rigType));
    btnBowsprit.classList.toggle('active', state.bowsprit);
    btnBowsprit.setAttribute('aria-pressed', String(state.bowsprit));
    btnMainToggle.classList.toggle('active', state.mainUp);
    btnMainToggle.setAttribute('aria-pressed', String(state.mainUp));
    foresailBtns.forEach((b) => b.classList.toggle('active', b.dataset.fore === state.foresail));

    const hasHeadsail = state.foresail !== 'none';
    if (!hasHeadsail) state.staysailUp = false;
    btnGsToggle.classList.toggle('hidden', !hasHeadsail);
    btnGsToggle.classList.toggle('active', hasHeadsail && state.staysailUp);
    btnGsToggle.setAttribute('aria-pressed', String(hasHeadsail && state.staysailUp));

    const showKiteHoist = caps.spinnaker !== 'none' && state.rigType === 'fractional';
    kiteHoistWrap.classList.toggle('hidden', !showKiteHoist);
    kiteHoistBtns.forEach((b) => b.classList.toggle('active', b.dataset.hoist === state.kiteHoist));

    const rigLabel =
      (state.rigType === 'fractional' ? '7/8 Fractional' : 'Masthead') +
      (state.bowsprit ? ' + Sprit' : '');
    rigSummaryPill.textContent = rigLabel;
    mobileRigPill.textContent = rigLabel;

    rebuildPosButtons();

    // Keep wind sliders keys while resetting control line slider refs
    const twaRef = sliderInputs.get('__twa');
    const twsRef = sliderInputs.get('__tws');
    sliderInputs.clear();
    if (twaRef) sliderInputs.set('__twa', twaRef);
    if (twsRef) sliderInputs.set('__tws', twsRef);

    controlsScrollEl.innerHTML = '';

    // Helper: create a collapsible sail control group with persisted collapsed state!
    const createCollapsibleGroup = (
      panelKey: keyof AppState['collapsedPanels'],
      title: string
    ): { group: HTMLDivElement; body: HTMLDivElement } => {
      const group = document.createElement('div');
      group.className = `control-group${state.collapsedPanels[panelKey] ? ' collapsed' : ''}`;
      const header = document.createElement('button');
      header.type = 'button';
      header.className = 'group-title';
      header.setAttribute('aria-expanded', String(!state.collapsedPanels[panelKey]));
      header.innerHTML = `<span>${title}</span><span class="group-chevron" aria-hidden="true">▾</span>`;
      header.addEventListener('click', () => {
        state.collapsedPanels[panelKey] = !state.collapsedPanels[panelKey];
        group.classList.toggle('collapsed', state.collapsedPanels[panelKey]);
        header.setAttribute('aria-expanded', String(!state.collapsedPanels[panelKey]));
        actions.onStateChanged();
      });
      const body = document.createElement('div');
      body.className = 'group-body';
      group.appendChild(header);
      group.appendChild(body);
      return { group, body };
    };

    // 1. Mainsail & Standing Rig Group
    const { group: mainGroup, body: mainBody } = createCollapsibleGroup(
      'main',
      caps.hasMain ? 'Mainsail & Rig Controls' : 'Standing Rig Controls'
    );

    if (caps.hasMain) {
      // Reefing selector (Full / R1 / R2 / R3 — matches J1–J4 & A1–A4/S1–S4 button grid!)
      const reefRow = document.createElement('div');
      reefRow.className = 'cut-grid';
      const reefOptions: { level: MainReefLevel; label: string; color: string; title: string }[] = [
        { level: 0, label: 'Full', color: '#38bdf8', title: 'Full Mainsail (100% hoist)' },
        { level: 1, label: 'R1', color: '#22c55e', title: 'Reef 1 (chop bottom 18%)' },
        { level: 2, label: 'R2', color: '#f59e0b', title: 'Reef 2 (chop bottom 36%)' },
        { level: 3, label: 'R3', color: '#ef4444', title: 'Reef 3 (deep storm reef, chop 54%)' },
      ];
      for (const opt of reefOptions) {
        const btn = document.createElement('button');
        btn.className = `cut-btn ${state.mainReef === opt.level ? 'active' : ''}`;
        btn.dataset.reef = String(opt.level);
        btn.title = opt.title;
        btn.innerHTML = `<span class="cut-swatch" style="background:${opt.color}"></span><span>${opt.label}</span>`;
        btn.addEventListener('click', () => {
          state.mainReef = opt.level;
          rebuildControls();
          actions.onStateChanged();
        });
        reefRow.appendChild(btn);
      }
      mainBody.appendChild(reefRow);

      appendControlSlider(mainBody, 'mainSheet', state.main.mainSheet, (v) => (state.main.mainSheet = v));
      appendControlSlider(mainBody, 'traveler', state.main.traveler, (v) => (state.main.traveler = v));
      appendControlSlider(mainBody, 'mainCunningham', state.main.mainCunningham, (v) => (state.main.mainCunningham = v));
      appendControlSlider(mainBody, 'mainHalyard', state.main.mainHalyard, (v) => (state.main.mainHalyard = v));
      appendControlSlider(mainBody, 'outhaul', state.main.outhaul, (v) => (state.main.outhaul = v));
      appendControlSlider(mainBody, 'boomVang', state.main.boomVang, (v) => (state.main.boomVang = v));
      appendControlSlider(mainBody, 'leechLine', state.main.leechLine, (v) => (state.main.leechLine = v));
    }
    appendControlSlider(mainBody, 'backstay', state.main.backstay, (v) => (state.main.backstay = v));
    appendControlSlider(mainBody, 'mastRake', state.main.mastRake, (v) => (state.main.mastRake = v));
    controlsScrollEl.appendChild(mainGroup);

    // 2. Genoa / Headsail Group
    if (caps.hasGenoa) {
      const { group: genoaGroup, body: genoaBody } = createCollapsibleGroup(
        'genoa',
        'Genoa / Headsail Controls'
      );

      // J1–J4 Headsail Size Selector
      const jibCutRow = document.createElement('div');
      jibCutRow.className = 'cut-grid';
      for (const cid of ['J1', 'J2', 'J3', 'J4'] as JibCutId[]) {
        const c = JIB_CUTS[cid];
        const btn = document.createElement('button');
        btn.className = `cut-btn ${state.jibCut === cid ? 'active' : ''}`;
        btn.innerHTML = `<span class="cut-swatch" style="background:${c.accentColor}"></span><span>${cid}</span>`;
        btn.addEventListener('click', () => {
          state.jibCut = cid;
          rebuildControls();
          actions.onStateChanged();
        });
        jibCutRow.appendChild(btn);
      }
      genoaBody.appendChild(jibCutRow);

      appendControlSlider(genoaBody, 'genoaFurler', state.genoa.furlAmount, (v) => (state.genoa.furlAmount = v));
      appendControlSlider(genoaBody, 'jibSheet', state.genoa.jibSheet, (v) => (state.genoa.jibSheet = v));
      appendControlSlider(genoaBody, 'jibCar', state.genoa.jibCar, (v) => (state.genoa.jibCar = v));
      appendControlSlider(genoaBody, 'jibHalyard', state.genoa.jibHalyard, (v) => (state.genoa.jibHalyard = v));
      appendControlSlider(genoaBody, 'jibCunningham', state.genoa.jibCunningham, (v) => (state.genoa.jibCunningham = v));

      // Optional Inhauler toggle + slider
      const inLabel = document.createElement('label');
      inLabel.className = 'optional-toggle-row';
      inLabel.innerHTML = `<input type="checkbox" ${state.genoa.useInhauler ? 'checked' : ''}/> Enable Inhauler`;
      inLabel.querySelector('input')!.addEventListener('change', (e) => {
        state.genoa.useInhauler = (e.target as HTMLInputElement).checked;
        if (state.genoa.useInhauler) {
          state.genoa.useOuthauler = false;
          if (state.genoa.inhauler < 0.05) state.genoa.inhauler = 0.45;
        }
        rebuildControls();
        actions.onStateChanged();
      });
      genoaBody.appendChild(inLabel);
      appendControlSlider(
        genoaBody,
        'inhauler',
        state.genoa.inhauler,
        (v) => (state.genoa.inhauler = v),
        !state.genoa.useInhauler
      );

      // Optional Outhauler / Barber hauler toggle + slider
      const outLabel = document.createElement('label');
      outLabel.className = 'optional-toggle-row';
      outLabel.innerHTML = `<input type="checkbox" ${state.genoa.useOuthauler ? 'checked' : ''}/> Enable Outhauler (Barber Hauler)`;
      outLabel.querySelector('input')!.addEventListener('change', (e) => {
        state.genoa.useOuthauler = (e.target as HTMLInputElement).checked;
        if (state.genoa.useOuthauler) {
          state.genoa.useInhauler = false;
          if (state.genoa.outhauler < 0.05) state.genoa.outhauler = 0.55;
        }
        rebuildControls();
        actions.onStateChanged();
      });
      genoaBody.appendChild(outLabel);
      appendControlSlider(
        genoaBody,
        'outhauler',
        state.genoa.outhauler,
        (v) => (state.genoa.outhauler = v),
        !state.genoa.useOuthauler
      );

      controlsScrollEl.appendChild(genoaGroup);
    }

    // 3. Spinnaker Group (Adapts lines + A1-A4 / S1-S4 cut selector + optional Snuffer Sock!)
    if (caps.spinnaker !== 'none') {
      const titleMap = {
        asym: state.bowsprit ? 'Asymmetric Spinnaker (Bowsprit)' : 'Asymmetric Spinnaker (Stemhead)',
        sym: 'Symmetric Spinnaker (Pole)',
        asym_pole: 'Asymmetric on Spinnaker Pole',
      } as const;
      const isSym = caps.spinnaker === 'sym';
      const cuts = isSym ? Object.values(SYM_CUTS) : Object.values(ASYM_CUTS);
      const activeCutId = isSym ? state.symCut : state.asymCut;

      const { group: spinGroup, body: spinBody } = createCollapsibleGroup(
        'spinnaker',
        titleMap[caps.spinnaker]
      );

      // A1-A4 / S1-S4 Sail Cut Selector with live cloth color dots
      const cutRow = document.createElement('div');
      cutRow.className = 'cut-grid';
      for (const cut of cuts) {
        const btn = document.createElement('button');
        btn.className = `cut-btn ${cut.id === activeCutId ? 'active' : ''}`;
        btn.dataset.cut = cut.id;
        btn.title = `${cut.label}: ${cut.shortDesc} (Sweet spot ${cut.idealMinTwa}°–${cut.idealMaxTwa}° TWA)`;
        btn.innerHTML = `<span class="cut-swatch" style="background:linear-gradient(135deg,${cut.colors[0]},${cut.colors[1]})"></span><span>${cut.id}</span>`;
        btn.addEventListener('mouseenter', () => showKitePlanformPreview(cut, btn));
        btn.addEventListener('mouseleave', hideKitePlanformPreview);
        btn.addEventListener('focus', () => showKitePlanformPreview(cut, btn));
        btn.addEventListener('blur', hideKitePlanformPreview);
        btn.addEventListener('click', () => {
          if (isSym) {
            state.symCut = cut.id as SymCutId;
          } else {
            state.asymCut = cut.id as AsymCutId;
          }
          rebuildControls();
          // Keep preview live on the newly clicked cut while cursor stays over it
          const freshBtn = controlsScrollEl.querySelector<HTMLButtonElement>(`.cut-btn[data-cut="${cut.id}"]`);
          if (freshBtn) showKitePlanformPreview(cut, freshBtn);
          actions.onStateChanged();
        });
        cutRow.appendChild(btn);
      }
      cutRow.addEventListener('mouseleave', hideKitePlanformPreview);
      spinBody.appendChild(cutRow);

      // Optional Snuffer Sock toggle + slider (disabled by default to keep foredeck lines clean!)
      const sockLabel = document.createElement('label');
      sockLabel.className = 'optional-toggle-row';
      sockLabel.innerHTML = `<input type="checkbox" ${state.spinnaker.useSnufferSock ? 'checked' : ''}/> Enable Snuffer Sock`;
      sockLabel.querySelector('input')!.addEventListener('change', (e) => {
        state.spinnaker.useSnufferSock = (e.target as HTMLInputElement).checked;
        if (!state.spinnaker.useSnufferSock) {
          state.spinnaker.snufferSock = 0;
        }
        rebuildControls();
        actions.onStateChanged();
      });
      spinBody.appendChild(sockLabel);
      if (state.spinnaker.useSnufferSock) {
        appendControlSlider(spinBody, 'spinSnuffer', state.spinnaker.snufferSock, (v) => (state.spinnaker.snufferSock = v));
      }
      appendControlSlider(spinBody, 'spinSheet', state.spinnaker.spinSheet, (v) => (state.spinnaker.spinSheet = v));

      if (caps.spinnaker === 'sym' || caps.spinnaker === 'asym_pole') {
        appendControlSlider(spinBody, 'spinGuy', state.spinnaker.spinGuy, (v) => (state.spinnaker.spinGuy = v));
      }
      if (caps.spinnaker === 'asym' || caps.spinnaker === 'asym_pole') {
        appendControlSlider(spinBody, 'spinTackLine', state.spinnaker.spinTackLine, (v) => (state.spinnaker.spinTackLine = v));
      }

      appendControlSlider(spinBody, 'spinHalyard', state.spinnaker.spinHalyard, (v) => (state.spinnaker.spinHalyard = v));
      appendControlSlider(spinBody, 'spinTwingSheet', state.spinnaker.spinTwingSheet, (v) => (state.spinnaker.spinTwingSheet = v));

      if (caps.spinnaker === 'sym' || caps.spinnaker === 'asym_pole') {
        appendControlSlider(spinBody, 'spinTwingGuy', state.spinnaker.spinTwingGuy, (v) => (state.spinnaker.spinTwingGuy = v));
        appendControlSlider(spinBody, 'poleToppingLift', state.spinnaker.poleToppingLift, (v) => (state.spinnaker.poleToppingLift = v));
        if (caps.spinnaker === 'sym') {
          appendControlSlider(spinBody, 'poleDownhaul', state.spinnaker.poleDownhaul, (v) => (state.spinnaker.poleDownhaul = v));
        }
        appendControlSlider(spinBody, 'poleCar', state.spinnaker.poleCar, (v) => (state.spinnaker.poleCar = v));
      }

      controlsScrollEl.appendChild(spinGroup);
    }

    // 4. Genoa Staysail (GS) Group (when GS is hoisted alongside a headsail/kite!)
    if (hasHeadsail && state.staysailUp) {
      const { group: gsGroup, body: gsBody } = createCollapsibleGroup(
        'staysail',
        'Genoa Staysail (GS) Controls'
      );
      appendControlSlider(gsBody, 'gsSheet', state.staysail.gsSheet, (v) => (state.staysail.gsSheet = v));
      appendControlSlider(gsBody, 'gsHalyard', state.staysail.gsHalyard, (v) => (state.staysail.gsHalyard = v));
      appendControlSlider(gsBody, 'gsLead', state.staysail.gsLead, (v) => (state.staysail.gsLead = v));
      controlsScrollEl.appendChild(gsGroup);
    }

    if (isMobile && controlsOpen) {
      window.requestAnimationFrame(notifyViewportInsets);
    }
  }

  function syncSlidersFromState() {
    btnWindVar.classList.toggle('active', state.windVariability);
    btnAutoTrim.classList.toggle('active', state.autoTrim);
    updateWindSliderLabels();
    const mapVals: Partial<Record<ControlLineId, number>> = {
      mainSheet: state.main.mainSheet,
      traveler: state.main.traveler,
      mainCunningham: state.main.mainCunningham,
      mainHalyard: state.main.mainHalyard,
      outhaul: state.main.outhaul,
      boomVang: state.main.boomVang,
      leechLine: state.main.leechLine,
      backstay: state.main.backstay,
      mastRake: state.main.mastRake,
      jibSheet: state.genoa.jibSheet,
      jibCunningham: state.genoa.jibCunningham,
      jibHalyard: state.genoa.jibHalyard,
      jibCar: state.genoa.jibCar,
      genoaFurler: state.genoa.furlAmount,
      inhauler: state.genoa.inhauler,
      outhauler: state.genoa.outhauler,
      spinSheet: state.spinnaker.spinSheet,
      spinGuy: state.spinnaker.spinGuy,
      spinTackLine: state.spinnaker.spinTackLine,
      spinHalyard: state.spinnaker.spinHalyard,
      spinSnuffer: state.spinnaker.snufferSock,
      spinTwingSheet: state.spinnaker.spinTwingSheet,
      spinTwingGuy: state.spinnaker.spinTwingGuy,
      poleToppingLift: state.spinnaker.poleToppingLift,
      poleDownhaul: state.spinnaker.poleDownhaul,
      poleCar: state.spinnaker.poleCar,
      gsSheet: state.staysail.gsSheet,
      gsHalyard: state.staysail.gsHalyard,
      gsLead: state.staysail.gsLead,
    };

    for (const [id, val] of Object.entries(mapVals)) {
      const ref = sliderInputs.get(id);
      if (!ref || val === undefined) continue;
      if (document.activeElement !== ref.input) {
        ref.input.value = String(val);
      }
      if (id === 'traveler') {
        ref.valEl.textContent =
          Math.abs(val) < 0.04 ? 'Center' : val > 0 ? `+${Math.round(val * 100)}% Wind` : `${Math.round(val * 100)}% Lee`;
      } else if (id === 'mastRake') {
        ref.valEl.textContent = `${(1.8 + val * 4.5).toFixed(1)}° Aft`;
      } else {
        ref.valEl.textContent = `${Math.round(val * 100)}%`;
      }
    }
  }

  let lastDiagHash = '';
  let lastScanFrame = 0;

  function renderVsparsScan(name: string, profiles: SailSliceProfile[]) {
    vsparsSailName.textContent = name;
    if (profiles.length === 0) {
      vsparsSvg.innerHTML = '';
      vsparsReadout.textContent = 'Sail stowed';
      return;
    }

    const w = 240;
    const h = 68;
    const padX = 12;
    const baseY = 56;
    const maxCamDisplay = 0.36; // 36% camber spans full chart height
    const colors = ['#38bdf8', '#34d399', '#f59e0b']; // Lower, Mid, Upper

    // Reference chord line & 40%/50% draft gridlines
    const x40 = padX + 0.40 * (w - padX * 2);
    const x50 = padX + 0.50 * (w - padX * 2);
    let svg = `
      <line x1="${padX}" y1="${baseY}" x2="${w - padX}" y2="${baseY}" stroke="rgba(148,163,184,0.35)" stroke-width="1"/>
      <line x1="${x40.toFixed(1)}" y1="6" x2="${x40.toFixed(1)}" y2="${baseY}" stroke="rgba(56,189,248,0.28)" stroke-dasharray="2 2" stroke-width="1"/>
      <line x1="${x50.toFixed(1)}" y1="6" x2="${x50.toFixed(1)}" y2="${baseY}" stroke="rgba(245,158,11,0.25)" stroke-dasharray="2 2" stroke-width="1"/>
    `;

    profiles.forEach((prof, idx) => {
      const pts = prof.points
        .map(([u, cam]) => {
          const px = padX + u * (w - padX * 2);
          const py = baseY - (cam / maxCamDisplay) * (baseY - 8);
          return `${px.toFixed(1)},${Math.max(4, Math.min(h - 3, py)).toFixed(1)}`;
        })
        .join(' ');
      svg += `<polyline points="${pts}" fill="none" stroke="${colors[idx % colors.length]}" stroke-width="${idx === 1 ? 2.2 : 1.5}" stroke-linecap="round" stroke-linejoin="round" opacity="${idx === 1 ? 0.98 : 0.72}"/>`;
    });

    vsparsSvg.innerHTML = svg;
    const mid = profiles[1] ?? profiles[0];
    const twistMeasured =
      profiles.length >= 3
        ? Math.max(0, profiles[2].chordAngleDeg - profiles[0].chordAngleDeg)
        : 0;
    vsparsReadout.innerHTML = `
      <span>Mid Depth <b>${mid.depthPct.toFixed(1)}%</b></span>
      <span>Draft <b>${mid.draftPosPct.toFixed(0)}%</b></span>
      <span>Twist <b>${twistMeasured.toFixed(0)}°</b></span>
    `;
  }

  const setText = (el: HTMLElement, next: string) => {
    if (el.textContent !== next) el.textContent = next;
  };
  const setClass = (el: HTMLElement, next: string) => {
    if (el.className !== next) el.className = next;
  };

  function syncTelemetry(phys: PhysicsOutput, live: LiveSailTelemetry) {
    // Tack badge
    const isStbd = phys.tackSign === 1;
    setText(tackBadge, isStbd ? 'STBD TACK' : 'PORT TACK');
    setClass(tackBadge, `badge ${isStbd ? 'badge-starboard' : 'badge-port'}`);

    const twaText = `${Math.round(phys.absTwaDeg)}°`;
    const bspText = `${phys.boatSpeedKnots.toFixed(1)} kt`;
    const heelText = `${Math.round(Math.abs(radToDeg(phys.heelRad)))}°`;
    setText(valTwa, twaText);
    setText(valAwa, `${Math.round(phys.absAwaDeg)}°`);
    setText(valAws, `${phys.awsKnots.toFixed(1)} kt`);
    setText(valBsp, bspText);
    setText(valHeel, heelText);

    // Sync compact mobile / minimized telemetry pill
    setClass(pillTackDot, `pill-tack-dot ${isStbd ? 'stbd' : 'port'}`);
    setText(pillTwa, twaText);
    setText(pillBsp, bspText);
    setText(pillHeel, heelText);

    // Blend real cloth aerodynamic efficiency with tactical trim efficiency
    const effPct = Math.round(((phys.totalEfficiency + live.aeroEfficiency) * 0.5) * 100);
    setText(valEff, `${effPct}%`);
    setClass(valEff, `metric-value ${effPct >= 80 ? 'good' : effPct >= 58 ? 'warn' : 'alert'}`);

    // Live Wind Variability (Headers / Lifts & Puffs / Lulls) + Water-Surface Vertical Wind Shear
    windVarBadges.classList.toggle('hidden', !state.windVariability);
    if (state.windVariability) {
      const sh = phys.windShiftDeg;
      if (sh >= 1.2) {
        setText(badgeWindShift, `LIFT +${Math.round(sh)}°`);
        setClass(badgeWindShift, 'wind-cond-pill lift');
      } else if (sh <= -1.2) {
        setText(badgeWindShift, `HEADER ${Math.round(sh)}°`);
        setClass(badgeWindShift, 'wind-cond-pill header');
      } else {
        setText(badgeWindShift, `STEADY ${sh >= 0 ? '+' : ''}${Math.round(sh)}°`);
        setClass(badgeWindShift, 'wind-cond-pill steady');
      }

      const gd = phys.windGustDeltaKnots;
      if (gd >= 0.8) {
        setText(badgeWindGust, `PUFF +${gd.toFixed(1)} kt (${phys.effectiveTwsKnots.toFixed(1)})`);
        setClass(badgeWindGust, 'wind-cond-pill puff');
      } else if (gd <= -0.8) {
        setText(badgeWindGust, `LULL ${gd.toFixed(1)} kt (${phys.effectiveTwsKnots.toFixed(1)})`);
        setClass(badgeWindGust, 'wind-cond-pill lull');
      } else {
        setText(badgeWindGust, `TWS ${phys.effectiveTwsKnots.toFixed(1)} kt`);
        setClass(badgeWindGust, 'wind-cond-pill steady');
      }

      if (lastScanFrame % 4 === 0) {
        updateWindSliderLabels(phys.effectiveSignedTwaDeg, phys.effectiveTwsKnots);
      }
    }
    setText(
      valShear,
      `Deck ${phys.shearDeckTwsKnots.toFixed(1)} → Head ${phys.shearHeadTwsKnots.toFixed(1)} kt • +${phys.shearTwistDeg.toFixed(0)}°`
    );

    // Live boat compass heading (000° = North/-Z, 090° = East/+X, 180° = South/+Z, 270° = West/-X) & A/D helm keys
    const compassDeg = (((Math.round(-radToDeg(state.boatHeadingRad)) % 360) + 360) % 360);
    setText(valHdg, `${String(compassDeg).padStart(3, '0')}°`);
    keySteerA.classList.toggle('active', state.steerInput > 0.15);
    keySteerD.classList.toggle('active', state.steerInput < -0.15);
    btnMobileSteerL.classList.toggle('active', state.steerInput > 0.15);
    btnMobileSteerR.classList.toggle('active', state.steerInput < -0.15);

    // Sync sliders & TWA live while steering with A/D or while continuous Auto-Trim is active!
    if (Math.abs(state.steerInput) > 0.01) {
      updateWindSliderLabels(
        state.windVariability ? phys.effectiveSignedTwaDeg : undefined,
        state.windVariability ? phys.effectiveTwsKnots : undefined
      );
      if (lastScanFrame % 5 === 0) updatePosActiveStates();
    }
    if (state.autoTrim && lastScanFrame % 4 === 0) {
      syncSlidersFromState();
      if (state.windVariability) {
        updateWindSliderLabels(phys.effectiveSignedTwaDeg, phys.effectiveTwsKnots);
      }
    }

    pressureLegend.classList.toggle('hidden', !state.toggles.pressure);

    // Update live VSPARS draft scan (~12 Hz for crisp smoothness without DOM churn)
    lastScanFrame++;
    if (lastScanFrame % 5 === 0) {
      const hl = state.highlightedLine;
      const hlGroup = hl ? CONTROL_METADATA[hl].group : null;
      if (hlGroup === 'staysail' && live.staysailProfiles.length) {
        renderVsparsScan('Staysail (GS)', live.staysailProfiles);
      } else if ((hlGroup === 'spinnaker' || (!phys.main.active && phys.spinnaker.active)) && live.spinProfiles.length) {
        renderVsparsScan(`${phys.spinnaker.cutId} Kite`, live.spinProfiles);
      } else if ((hlGroup === 'genoa' || (!phys.main.active && phys.genoa.active)) && live.genoaProfiles.length) {
        renderVsparsScan(`${phys.genoa.cutId} Headsail`, live.genoaProfiles);
      } else if (live.mainProfiles.length) {
        renderVsparsScan('Mainsail', live.mainProfiles);
      } else if (live.genoaProfiles.length) {
        renderVsparsScan(`${phys.genoa.cutId} Headsail`, live.genoaProfiles);
      } else if (live.spinProfiles.length) {
        renderVsparsScan(`${phys.spinnaker.cutId} Kite`, live.spinProfiles);
      }
    }

    if (state.maneuver.active) {
      setText(maneuverStatus, state.maneuver.type === 'tack' ? 'Tacking…' : 'Gybing…');
      updateWindSliderLabels();
      updatePosActiveStates();
    } else if (maneuverStatus.textContent) {
      setText(maneuverStatus, '');
      updatePosActiveStates();
    }

    // Enrich diagnostics with REAL measured cloth draft/twist/backwind/shadow!
    const enhancedDiags = phys.diagnostics.map((d) => {
      if (d.sail === 'Mainsail' && live.mainProfiles.length >= 3) {
        const mid = live.mainProfiles[1];
        const tw = Math.max(0, live.mainProfiles[2].chordAngleDeg - live.mainProfiles[0].chordAngleDeg);
        const reefTag = phys.main.reefLevel > 0 ? `Reef ${phys.main.reefLevel} • ` : '';
        const summary =
          live.mainTotals.backwindFrac > 0.30
            ? phys.spinnaker.active
              ? 'Luff backwinded by tight spinnaker slot — ease spinnaker sheet'
              : 'Luff backwinded by tight genoa slot — ease genoa or inhauler'
            : d.summary;
        const status = live.mainTotals.backwindFrac > 0.30 ? 'warning' : d.status;
        return {
          ...d,
          status,
          summary,
          metrics: `${reefTag}Depth ${mid.depthPct.toFixed(1)}% @ ${mid.draftPosPct.toFixed(0)}% • Twist ${tw.toFixed(0)}°`,
        };
      }
      if (d.sail === 'Genoa' && live.genoaProfiles.length >= 3) {
        const mid = live.genoaProfiles[1];
        const tw = Math.max(0, live.genoaProfiles[2].chordAngleDeg - live.genoaProfiles[0].chordAngleDeg);
        const furlTag = phys.genoa.furlAmount > 0.02 ? `Furled ${Math.round(phys.genoa.furlAmount * 100)}% • ` : '';
        return {
          ...d,
          metrics: `${phys.genoa.cutId} • ${furlTag}Depth ${mid.depthPct.toFixed(1)}% @ ${mid.draftPosPct.toFixed(0)}% • Twist ${tw.toFixed(0)}°`,
        };
      }
      if (d.sail === 'Genoa Staysail (GS)' && live.staysailProfiles.length >= 3) {
        const mid = live.staysailProfiles[1];
        const tw = Math.max(0, live.staysailProfiles[2].chordAngleDeg - live.staysailProfiles[0].chordAngleDeg);
        return {
          ...d,
          metrics: `Depth ${mid.depthPct.toFixed(1)}% @ ${mid.draftPosPct.toFixed(0)}% • Twist ${tw.toFixed(0)}°`,
        };
      }
      if (d.sail === 'Spinnaker' && live.spinProfiles.length >= 2) {
        const mid = live.spinProfiles[1];
        const sp = phys.spinnaker;
        const shadowPct = Math.round(live.spinTotals.shadowFrac * 100);
        const curlPct = Math.round(live.spinTotals.luffingFrac * 100);
        const hoistLabel = phys.rig.kiteHoist === 'fractional' ? 'Frac' : 'MH';
        const sockPct = Math.round(sp.snufferSock * 100);
        const sockTag = sp.snufferSock > 0.04 ? ` • Sock ${sockPct}%` : '';
        const cut = sp.type === 'sym' ? SYM_CUTS[state.symCut] : ASYM_CUTS[state.asymCut];

        // Drive spinnaker status & coaching directly from LIVE simulated cloth physics!
        let status: 'optimal' | 'warning' | 'alert' = 'optimal';
        let summary = 'Full pressurized canopy — clean attached flow';

        if (sp.snufferSock >= 0.95) {
          status = 'optimal';
          summary = `${sp.cutId} snuffed cleanly inside sock`;
        } else if (sp.snufferSock > 0.08) {
          status = 'warning';
          summary = `Snuffer sock ${sockPct}% — controlling hoist/douse`;
        } else if (live.spinTotals.shadowFrac > 0.38) {
          status = 'alert';
          const mainOverTrimmedDownwind =
            phys.main.active && phys.absTwaDeg > 125 && Math.abs(phys.main.boomAngleRad) < 0.98;
          summary = mainOverTrimmedDownwind
            ? `Blanketed by over-trimmed mainsail (${shadowPct}%) — ease mainsheet out`
            : sp.type === 'asym'
              ? state.bowsprit
                ? `Blanketed by mainsail wake (${shadowPct}%) — heat up or ease tackline`
                : `Blanketed behind mainsail (${shadowPct}%) — extend bowsprit or heat up`
              : `Blanketed by mainsail wake (${shadowPct}%) — square pole aft with guy`;
        } else if (live.spinTotals.shadowFrac > 0.22) {
          status = 'warning';
          const mainOverTrimmed =
            phys.main.active && phys.absTwaDeg > 110 && Math.abs(phys.main.boomAngleRad) < 0.92;
          summary = mainOverTrimmed
            ? `Mainsail wake disturbing kite (${shadowPct}%) — ease mainsheet`
            : `Partial mainsail wind shadow (${shadowPct}%) — clear air with trim or heading`;
        } else if (live.spinTotals.luffingFrac > 0.45) {
          status = 'alert';
          summary =
            phys.absTwaDeg < 82
              ? 'Too close to wind for spinnaker — bear away'
              : `Luff curling/collapsing (${curlPct}%) — trim spinnaker sheet`;
        } else if (live.spinTotals.luffingFrac > 0.14) {
          status = 'warning';
          summary = `Luff starting to curl (${curlPct}%) — snug spinnaker sheet`;
        } else if (sp.overTrim > 0.40) {
          status = 'warning';
          summary = 'Over-sheeted / choked exit — ease sheet until luff dances';
        } else if (phys.absTwaDeg < cut.idealMinTwa - 10) {
          status = 'warning';
          summary =
            sp.type === 'sym'
              ? `Tight angle for ${sp.cutId} — switch to S3 reacher or bear away`
              : `Tight angle for ${sp.cutId} — switch to A3/A1 reacher or bear away`;
        } else if (Math.abs(sp.rollOscillation) > 0.55) {
          status = 'warning';
          summary = 'Spinnaker rolling — trim sheet & guy twings down';
        }

        return {
          ...d,
          status,
          summary,
          metrics: `${sp.cutId} (${hoistLabel}) • Camber ${mid.depthPct.toFixed(0)}% • Curl ${curlPct}%${shadowPct > 25 ? ` • Shadow ${shadowPct}%` : ''}${sockTag}`,
        };
      }
      return d;
    });

    const diagHash = enhancedDiags.map((d) => `${d.sail}|${d.status}|${d.summary}|${d.metrics}`).join(';;');
    if (diagHash !== lastDiagHash) {
      lastDiagHash = diagHash;
      diagnosticsList.innerHTML = enhancedDiags
        .map(
          (d) => `
        <div class="diag-item ${d.status}">
          <div class="diag-top">
            <span class="diag-sail">${d.sail}</span>
            <span class="diag-metrics">${d.metrics}</span>
          </div>
          <div class="diag-summary">${d.summary}</div>
        </div>`
        )
        .join('');
    }
  }

  buildWindSliders();
  rebuildControls();

  return { rebuildControls, syncTelemetry, syncSlidersFromState };
}
