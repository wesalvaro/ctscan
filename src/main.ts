import {
  collectFilesFromDataTransfer,
  loadDicomFiles,
  type LoadProgress,
} from './dicom/loader';
import { createSyntheticHeadPhantom } from './dicom/phantom';
import {
  buildVolumeFromSeries,
  type SeriesSummary,
  type VolumeData,
} from './dicom/volume';
import { VolumeRenderer, type ClipState } from './render/gl-volume';
import { OrientationGizmo } from './render/gizmo';
import { MprSliceView, type HoverProbe, type MprState, type SliceAxis } from './render/mpr2d';
import {
  buildTransferFunctionLUT,
  MRI_PRESET,
  SLICE_WINDOW_PRESETS,
  VOLUME_PRESETS,
  type VolumePreset,
} from './render/presets';
import { renderHistogramCanvas } from './ui/histogram';
import { DualRangeSlider } from './ui/range-slider';

function mustEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

class CtViewerApp {
  // DOM elements
  private landingView = mustEl<HTMLElement>('landing-view');
  private landingDropCard = mustEl<HTMLElement>('landing-drop-card');
  private workspace = mustEl<HTMLElement>('workspace');
  private viewportArea = mustEl<HTMLElement>('viewport-area');
  private inspectorPanel = mustEl<HTMLElement>('inspector-panel');
  private globalDropOverlay = mustEl<HTMLElement>('global-drop-overlay');
  private loadingOverlay = mustEl<HTMLElement>('loading-overlay');
  private loadingMessage = mustEl<HTMLElement>('loading-message');
  private loadingProgress = mustEl<HTMLElement>('loading-progress');
  private toastBanner = mustEl<HTMLElement>('toast-banner');

  private inputFolder = mustEl<HTMLInputElement>('input-folder');
  private inputFiles = mustEl<HTMLInputElement>('input-files');
  private seriesSelect = mustEl<HTMLSelectElement>('series-select');
  private presetDock = mustEl<HTMLElement>('preset-dock');
  private wlPresetsEl = mustEl<HTMLElement>('wl-presets');
  private metaGrid = mustEl<HTMLElement>('meta-grid');
  private histogramCanvas = mustEl<HTMLCanvasElement>('histogram-canvas');

  private hudSeriesName = mustEl<HTMLElement>('hud-series-name');
  private hudSeriesDims = mustEl<HTMLElement>('hud-series-dims');

  // Renderers & UI controls
  private renderer: VolumeRenderer | null = null;
  private gizmo: OrientationGizmo | null = null;
  private mprViews: Record<SliceAxis, MprSliceView> | null = null;
  private axialRange!: DualRangeSlider;
  private coronalRange!: DualRangeSlider;
  private sagittalRange!: DualRangeSlider;

  // App state
  private seriesList: SeriesSummary[] = [];
  private volumeCache = new Map<string, VolumeData>();
  private activeVolume: VolumeData | null = null;
  private activePreset: VolumePreset = VOLUME_PRESETS[0];
  private activeLayout: 'split' | '3d' | 'quad' = 'split';
  private huShift = 0;
  private density = 1.0;
  private shading = 0.85;
  private currentLut: Uint8Array = new Uint8Array(512 * 4);
  private toastTimer: number | null = null;

  private mprState: MprState = {
    axial: 0.5,
    coronal: 0.5,
    sagittal: 0.5,
    window: 2500,
    level: 500,
    showCrosshairs: true,
  };

  private lastClip: ClipState = {
    axialMin: 0,
    axialMax: 1,
    coronalMin: 0,
    coronalMax: 1,
    sagittalMin: 0,
    sagittalMax: 1,
    obliqueEnabled: false,
    obliqueYawDeg: 35,
    obliquePitchDeg: 15,
    obliqueOffset: 0,
    showCutCap: true,
    showGuides: true,
  };

  init(): void {
    this.setupLandingControls();
    this.setupGlobalDragDrop();
    this.setupInspectorControls();
    this.setupTopbarControls();
    this.setupKeyboardShortcuts();
    this.setupPwaAndOfflineInstall();
  }

  private setupPwaAndOfflineInstall(): void {
    const isWeb =
      window.location.protocol === 'https:' ||
      window.location.protocol === 'http:';
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((navigator as { standalone?: boolean }).standalone);

    const actionsBar = mustEl<HTMLElement>('landing-app-actions');
    const installLandingBtn = mustEl<HTMLButtonElement>('btn-install-landing');
    const installTopBtn = mustEl<HTMLButtonElement>('btn-install-top');

    // Only show Install / Download Offline HTML bar when served over HTTP(S)
    if (isWeb) {
      actionsBar.classList.remove('hidden');
      if (isStandalone) {
        installLandingBtn.classList.add('hidden');
      }
    }

    // Register offline Service Worker on HTTPS or localhost (never over file://)
    const canRegisterSw =
      'serviceWorker' in navigator &&
      (window.location.protocol === 'https:' ||
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1');

    if (canRegisterSw) {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Ignore if opened in private browsing / disabled SW context
      });
    }

    let deferredPrompt: BeforeInstallPromptEvent | null = null;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e as BeforeInstallPromptEvent;
      if (!isStandalone) {
        installLandingBtn.classList.remove('hidden');
        installTopBtn.classList.remove('hidden');
      }
    });

    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      installLandingBtn.classList.add('hidden');
      installTopBtn.classList.add('hidden');
      this.showToast('CT Volume Viewer installed — available offline anytime.');
    });

    const handleInstallClick = async () => {
      if (deferredPrompt) {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          deferredPrompt = null;
          installLandingBtn.classList.add('hidden');
          installTopBtn.classList.add('hidden');
        }
        return;
      }

      // Helpful native browser fallback (Safari / Firefox)
      const ua = navigator.userAgent;
      const isIos = /iPad|iPhone|iPod/.test(ua);
      const isSafari = /Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua);
      if (isIos) {
        this.showToast('In Safari, tap Share → "Add to Home Screen" to install offline.');
      } else if (isSafari) {
        this.showToast('In Safari on macOS, choose File → "Add to Dock…" to install as a desktop app.');
      } else {
        this.showToast('Use your browser menu → "Install CT Volume Viewer" (or download the offline HTML file).');
      }
    };

    installLandingBtn.addEventListener('click', () => void handleInstallClick());
    installTopBtn.addEventListener('click', () => void handleInstallClick());

    // Handle OS file associations when installed as a desktop PWA (.dcm / .zip)
    if (window.launchQueue && typeof window.launchQueue.setConsumer === 'function') {
      window.launchQueue.setConsumer(async (launchParams) => {
        if (!launchParams.files || launchParams.files.length === 0) return;
        const files: File[] = [];
        for (const handle of launchParams.files) {
          try {
            files.push(await handle.getFile());
          } catch {
            // Skip unreadable handle
          }
        }
        if (files.length > 0) {
          await this.ingestFiles(files);
        }
      });
    }
  }

  private ensureRenderers(): void {
    if (this.renderer) return;

    const glCanvas = mustEl<HTMLCanvasElement>('gl-canvas');
    const gizmoCanvas = mustEl<HTMLCanvasElement>('gizmo-canvas');

    this.gizmo = new OrientationGizmo(gizmoCanvas, (yaw, pitch) => {
      this.renderer?.setCamera({ yaw, pitch }, false);
    });

    this.renderer = new VolumeRenderer(glCanvas, (cam) => {
      this.gizmo?.render(cam);
    });
    this.gizmo.render(this.renderer.getCamera());

    const makeMpr = (axis: SliceAxis, id: string) =>
      new MprSliceView(axis, mustEl<HTMLCanvasElement>(id), {
        getState: () => this.mprState,
        onSliceChange: (ax, val) => {
          this.mprState[ax] = val;
          this.renderAllMpr();
        },
        onCrosshairMove: (partial) => {
          Object.assign(this.mprState, partial);
          this.renderAllMpr();
        },
        onWindowLevelDelta: (dW, dL) => {
          const vol = this.activeVolume;
          const maxW = vol && !vol.isCT ? Math.max(100, (vol.maxVal - vol.minVal) * 2) : 5000;
          this.setSliceWindowLevel(
            Math.max(20, Math.min(maxW, this.mprState.window + dW)),
            this.mprState.level + dL,
            true
          );
        },
        onHover: (probe) => this.updateHoverProbe(axis, probe),
      });

    this.mprViews = {
      axial: makeMpr('axial', 'mpr-axial'),
      coronal: makeMpr('coronal', 'mpr-coronal'),
      sagittal: makeMpr('sagittal', 'mpr-sagittal'),
    };

    const ro = new ResizeObserver(() => {
      this.resizeViewports();
    });
    ro.observe(this.viewportArea);
  }

  private resizeViewports(): void {
    this.renderer?.resize();
    if (this.mprViews) {
      this.mprViews.axial.resize();
      this.mprViews.coronal.resize();
      this.mprViews.sagittal.resize();
    }
    if (this.activeVolume) {
      renderHistogramCanvas(
        this.histogramCanvas,
        this.activeVolume.histogram,
        this.currentLut,
        this.activeVolume.tfMin,
        this.activeVolume.tfMax,
        this.activeVolume.isCT
      );
    }
  }

  private setupLandingControls(): void {
    mustEl('btn-open-folder').addEventListener('click', () => {
      this.inputFolder.value = '';
      this.inputFolder.click();
    });
    mustEl('btn-open-files').addEventListener('click', () => {
      this.inputFiles.value = '';
      this.inputFiles.click();
    });
    mustEl('btn-load-phantom').addEventListener('click', () => {
      this.loadPhantom();
    });

    this.inputFolder.addEventListener('change', () => {
      const files = Array.from(this.inputFolder.files ?? []);
      if (files.length > 0) void this.ingestFiles(files);
    });
    this.inputFiles.addEventListener('change', () => {
      const files = Array.from(this.inputFiles.files ?? []);
      if (files.length > 0) void this.ingestFiles(files);
    });
  }

  private setupGlobalDragDrop(): void {
    let dragDepth = 0;

    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      if (!this.landingView.classList.contains('hidden')) {
        this.landingDropCard.classList.add('drag-active');
      } else {
        this.globalDropOverlay.classList.remove('hidden');
      }
    });

    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        this.landingDropCard.classList.remove('drag-active');
        this.globalDropOverlay.classList.add('hidden');
      }
    });

    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.landingDropCard.classList.remove('drag-active');
      this.globalDropOverlay.classList.add('hidden');

      if (!e.dataTransfer) return;
      this.showLoading({
        phase: 'scanning',
        processed: 0,
        total: 1,
        message: 'Reading dropped folder…',
      });
      try {
        const files = await collectFilesFromDataTransfer(e.dataTransfer);
        if (files.length === 0) {
          this.hideLoading();
          this.showToast('No files found in dropped item.');
          return;
        }
        await this.ingestFiles(files);
      } catch (err) {
        this.hideLoading();
        this.showToast(`Failed to read dropped files: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  private setupTopbarControls(): void {
    this.seriesSelect.addEventListener('change', () => {
      const selected = this.seriesList.find((s) => s.id === this.seriesSelect.value);
      if (selected) this.activateSeries(selected);
    });

    const layoutButtons = document.querySelectorAll<HTMLButtonElement>('[data-layout]');
    layoutButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const layout = btn.dataset.layout as 'split' | '3d' | 'quad';
        this.setLayout(layout);
      });
    });

    mustEl('btn-load-new').addEventListener('click', () => {
      this.inputFolder.value = '';
      this.inputFolder.click();
    });
    mustEl('btn-load-files-top').addEventListener('click', () => {
      this.inputFiles.value = '';
      this.inputFiles.click();
    });

    const toggleInspBtn = mustEl<HTMLButtonElement>('btn-toggle-inspector');
    const closeInspBtn = mustEl<HTMLButtonElement>('btn-close-inspector');

    const setInspectorOpen = (open: boolean) => {
      this.inspectorPanel.classList.toggle('collapsed', !open);
      toggleInspBtn.classList.toggle('active', open);
      this.workspace.classList.toggle(
        'mobile-sheet-open',
        open && window.innerWidth <= 780
      );
      requestAnimationFrame(() => this.resizeViewports());
    };

    // Start with controls collapsed on mobile phones so the full 3D head is visible immediately
    if (window.innerWidth <= 780) {
      setInspectorOpen(false);
    }

    toggleInspBtn.addEventListener('click', () => {
      const isCurrentlyCollapsed = this.inspectorPanel.classList.contains('collapsed');
      setInspectorOpen(isCurrentlyCollapsed);
    });

    closeInspBtn.addEventListener('click', () => {
      setInspectorOpen(false);
    });

    window.addEventListener('resize', () => {
      const open = !this.inspectorPanel.classList.contains('collapsed');
      this.workspace.classList.toggle('mobile-sheet-open', open && window.innerWidth <= 780);
    });

    // Camera snap buttons
    mustEl('snap-front').addEventListener('click', () => {
      this.renderer?.setCamera({ yaw: 0, pitch: 0, panX: 0, panY: 0, panZ: 0 });
    });
    mustEl('snap-side').addEventListener('click', () => {
      this.renderer?.setCamera({ yaw: Math.PI / 2, pitch: 0, panX: 0, panY: 0, panZ: 0 });
    });
    mustEl('snap-top').addEventListener('click', () => {
      this.renderer?.setCamera({ yaw: 0, pitch: Math.PI * 0.49, panX: 0, panY: 0, panZ: 0 });
    });
    mustEl('snap-reset').addEventListener('click', () => {
      this.renderer?.resetCamera();
    });
  }

  private setupInspectorControls(): void {
    // Build dual-handle anatomical slice sliders
    this.axialRange = new DualRangeSlider({
      minLabel: 'Axial inferior slice',
      maxLabel: 'Axial superior slice',
      accentColor: '#5b9bd5',
      onChange: (low, high, interactive) => {
        const prevLow = this.lastClip.axialMin;
        const prevHigh = this.lastClip.axialMax;
        this.updateClip({ axialMin: low, axialMax: high }, interactive);
        if (Math.abs(high - prevHigh) > Math.abs(low - prevLow)) {
          this.mprState.axial = high;
        } else if (Math.abs(low - prevLow) > 1e-4) {
          this.mprState.axial = low;
        }
        this.renderAllMpr();
        this.clearActiveCutChip();
      },
    });
    mustEl('mount-range-axial').append(this.axialRange.element);

    this.coronalRange = new DualRangeSlider({
      minLabel: 'Coronal posterior slice',
      maxLabel: 'Coronal anterior slice',
      accentColor: '#63b083',
      onChange: (low, high, interactive) => {
        const prevLow = this.lastClip.coronalMin;
        const prevHigh = this.lastClip.coronalMax;
        this.updateClip({ coronalMin: low, coronalMax: high }, interactive);
        if (Math.abs(high - prevHigh) > Math.abs(low - prevLow)) {
          this.mprState.coronal = high;
        } else if (Math.abs(low - prevLow) > 1e-4) {
          this.mprState.coronal = low;
        }
        this.renderAllMpr();
        this.clearActiveCutChip();
      },
    });
    mustEl('mount-range-coronal').append(this.coronalRange.element);

    this.sagittalRange = new DualRangeSlider({
      minLabel: 'Sagittal right slice',
      maxLabel: 'Sagittal left slice',
      accentColor: '#d47a6a',
      onChange: (low, high, interactive) => {
        const prevLow = this.lastClip.sagittalMin;
        const prevHigh = this.lastClip.sagittalMax;
        this.updateClip({ sagittalMin: low, sagittalMax: high }, interactive);
        if (Math.abs(high - prevHigh) > Math.abs(low - prevLow)) {
          this.mprState.sagittal = high;
        } else if (Math.abs(low - prevLow) > 1e-4) {
          this.mprState.sagittal = low;
        }
        this.renderAllMpr();
        this.clearActiveCutChip();
      },
    });
    mustEl('mount-range-sagittal').append(this.sagittalRange.element);

    // Quick Cut Presets
    document.querySelectorAll<HTMLButtonElement>('[data-cut]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.applyCutPreset(btn.dataset.cut ?? 'full');
      });
    });

    mustEl('btn-reset-cuts').addEventListener('click', () => {
      this.applyCutPreset('full');
    });

    // Cut toggles
    const toggleCutCap = mustEl<HTMLInputElement>('toggle-cut-cap');
    toggleCutCap.addEventListener('change', () => {
      this.updateClip({ showCutCap: toggleCutCap.checked }, false);
    });

    const toggleGuides = mustEl<HTMLInputElement>('toggle-guides');
    toggleGuides.addEventListener('change', () => {
      this.updateClip({ showGuides: toggleGuides.checked }, false);
    });

    const toggleOblique = mustEl<HTMLInputElement>('toggle-oblique');
    const obliqueControls = mustEl<HTMLElement>('oblique-controls');
    toggleOblique.addEventListener('change', () => {
      obliqueControls.classList.toggle('hidden', !toggleOblique.checked);
      this.updateClip({ obliqueEnabled: toggleOblique.checked }, false);
    });

    // Oblique plane sliders
    const rangeObOff = mustEl<HTMLInputElement>('range-oblique-offset');
    const rangeObYaw = mustEl<HTMLInputElement>('range-oblique-yaw');
    const rangeObPitch = mustEl<HTMLInputElement>('range-oblique-pitch');

    const bindRange = (
      el: HTMLInputElement,
      handler: (val: number, interactive: boolean) => void
    ) => {
      el.addEventListener('input', () => handler(Number.parseFloat(el.value), true));
      el.addEventListener('change', () => handler(Number.parseFloat(el.value), false));
    };

    bindRange(rangeObOff, (val, interactive) => {
      this.updateClip({ obliqueOffset: val }, interactive);
    });
    bindRange(rangeObYaw, (val, interactive) => {
      this.updateClip({ obliqueYawDeg: val }, interactive);
    });
    bindRange(rangeObPitch, (val, interactive) => {
      this.updateClip({ obliquePitchDeg: val }, interactive);
    });

    // Appearance sliders
    bindRange(mustEl<HTMLInputElement>('range-hu-shift'), (val, interactive) => {
      this.huShift = val;
      this.updateTransferFunction(interactive);
    });

    bindRange(mustEl<HTMLInputElement>('range-density'), (val, interactive) => {
      this.density = val;
      this.updateTransferFunction(interactive);
    });

    bindRange(mustEl<HTMLInputElement>('range-shading'), (val, interactive) => {
      this.shading = val;
      mustEl('val-shading').textContent = `${Math.round(val * 100)}%`;
      this.renderer?.setSettings({ shading: val }, interactive);
    });

    mustEl('btn-reset-appearance').addEventListener('click', () => {
      this.applyPreset(this.activePreset);
    });

    // 2D Window / Level presets and sliders
    for (const wl of SLICE_WINDOW_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wl-chip';
      btn.dataset.wl = wl.id;
      btn.textContent = wl.label;
      btn.addEventListener('click', () => {
        this.setSliceWindowLevel(wl.window, wl.level, false);
      });
      this.wlPresetsEl.append(btn);
    }

    bindRange(mustEl<HTMLInputElement>('range-slice-window'), (val, interactive) => {
      this.setSliceWindowLevel(val, this.mprState.level, interactive);
    });
    bindRange(mustEl<HTMLInputElement>('range-slice-level'), (val, interactive) => {
      this.setSliceWindowLevel(this.mprState.window, val, interactive);
    });
  }

  private setupKeyboardShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      if (this.workspace.classList.contains('hidden')) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;

      const key = e.key.toLowerCase();
      if (key === 'r') {
        this.renderer?.resetCamera();
      } else if (key === '0') {
        this.applyCutPreset('full');
      } else if (key === 'c') {
        const el = mustEl<HTMLInputElement>('toggle-cut-cap');
        el.checked = !el.checked;
        this.updateClip({ showCutCap: el.checked }, false);
      } else if (key === 'g') {
        const el = mustEl<HTMLInputElement>('toggle-guides');
        el.checked = !el.checked;
        this.updateClip({ showGuides: el.checked }, false);
      } else if (key === 'm') {
        const order: Array<'split' | '3d' | 'quad'> = ['split', '3d', 'quad'];
        const next = order[(order.indexOf(this.activeLayout) + 1) % order.length];
        this.setLayout(next);
      } else if (key >= '1' && key <= '7') {
        const idx = Number.parseInt(key, 10) - 1;
        if (VOLUME_PRESETS[idx]) this.applyPreset(VOLUME_PRESETS[idx]);
      }
    });
  }

  private setLayout(layout: 'split' | '3d' | 'quad'): void {
    this.activeLayout = layout;
    this.viewportArea.classList.remove('layout-3d', 'layout-quad');
    if (layout === '3d') this.viewportArea.classList.add('layout-3d');
    if (layout === 'quad') this.viewportArea.classList.add('layout-quad');

    document.querySelectorAll<HTMLButtonElement>('[data-layout]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.layout === layout);
    });
    requestAnimationFrame(() => this.resizeViewports());
  }

  private clearActiveCutChip(): void {
    document.querySelectorAll('[data-cut]').forEach((el) => el.classList.remove('active'));
  }

  private applyCutPreset(cutId: string): void {
    const toggleOblique = mustEl<HTMLInputElement>('toggle-oblique');
    const obliqueControls = mustEl<HTMLElement>('oblique-controls');

    let next: Partial<ClipState> = {
      axialMin: 0,
      axialMax: 1,
      coronalMin: 0,
      coronalMax: 1,
      sagittalMin: 0,
      sagittalMax: 1,
      obliqueEnabled: false,
    };

    if (cutId === 'axial') {
      next = { ...next, axialMax: 0.52 };
      this.mprState.axial = 0.52;
    } else if (cutId === 'coronal') {
      next = { ...next, coronalMax: 0.56 };
      this.mprState.coronal = 0.56;
    } else if (cutId === 'sagittal') {
      next = { ...next, sagittalMax: 0.5 };
      this.mprState.sagittal = 0.5;
    } else if (cutId === 'corner') {
      // Peels away anterior-right-superior quadrant to expose inner skull & sinuses!
      next = { ...next, sagittalMin: 0.48, coronalMax: 0.55, axialMax: 0.65 };
      this.mprState.sagittal = 0.48;
      this.mprState.coronal = 0.55;
      this.mprState.axial = 0.65;
    } else if (cutId === 'slab') {
      next = { ...next, axialMin: 0.36, axialMax: 0.62 };
      this.mprState.axial = 0.62;
    }

    toggleOblique.checked = Boolean(next.obliqueEnabled);
    obliqueControls.classList.toggle('hidden', !toggleOblique.checked);

    this.updateClip(next, false);
    this.axialRange.setValues(this.lastClip.axialMin, this.lastClip.axialMax);
    this.coronalRange.setValues(this.lastClip.coronalMin, this.lastClip.coronalMax);
    this.sagittalRange.setValues(this.lastClip.sagittalMin, this.lastClip.sagittalMax);
    this.renderAllMpr();

    document.querySelectorAll<HTMLButtonElement>('[data-cut]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cut === cutId);
    });
  }

  private updateClip(partial: Partial<ClipState>, interactive: boolean): void {
    Object.assign(this.lastClip, partial);
    this.renderer?.setClip(this.lastClip, interactive);

    const fmtPct = (a: number, b: number) => `${Math.round(a * 100)} – ${Math.round(b * 100)}%`;
    mustEl('val-axial-range').textContent = fmtPct(this.lastClip.axialMin, this.lastClip.axialMax);
    mustEl('val-coronal-range').textContent = fmtPct(this.lastClip.coronalMin, this.lastClip.coronalMax);
    mustEl('val-sagittal-range').textContent = fmtPct(this.lastClip.sagittalMin, this.lastClip.sagittalMax);

    const maxMm = this.activeVolume?.maxExtentMm ?? 200;
    mustEl('val-oblique-offset').textContent = `${Math.round(this.lastClip.obliqueOffset * maxMm)} mm`;
    mustEl('val-oblique-yaw').textContent = `${Math.round(this.lastClip.obliqueYawDeg)}°`;
    mustEl('val-oblique-pitch').textContent = `${Math.round(this.lastClip.obliquePitchDeg)}°`;
  }

  private buildPresetDock(isCT: boolean): void {
    this.presetDock.innerHTML = '';
    const list = isCT ? VOLUME_PRESETS : [MRI_PRESET, ...VOLUME_PRESETS.slice(5)];
    for (const preset of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-pill';
      btn.dataset.presetId = preset.id;
      btn.textContent = preset.shortLabel;
      btn.title = preset.label;
      btn.addEventListener('click', () => this.applyPreset(preset));
      this.presetDock.append(btn);
    }
  }

  private applyPreset(preset: VolumePreset): void {
    this.activePreset = preset;
    this.huShift = 0;
    this.density = preset.defaultDensity;
    this.shading = preset.defaultShading;

    mustEl<HTMLInputElement>('range-hu-shift').value = '0';
    mustEl<HTMLInputElement>('range-density').value = String(this.density);
    mustEl<HTMLInputElement>('range-shading').value = String(this.shading);
    mustEl('val-shading').textContent = `${Math.round(this.shading * 100)}%`;

    this.presetDock.querySelectorAll<HTMLButtonElement>('.preset-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetId === preset.id);
    });

    if (this.activeVolume?.isCT) {
      this.setSliceWindowLevel(preset.defaultSliceWindow, preset.defaultSliceLevel, false);
    }

    this.renderer?.setSettings(
      {
        mode: preset.mode,
        shading: this.shading,
        density: this.density,
        cutCapMinHu: this.activeVolume?.isCT
          ? preset.cutCapMinHu
          : (this.activeVolume?.minVal ?? 0) +
            ((this.activeVolume?.maxVal ?? 1) - (this.activeVolume?.minVal ?? 0)) * 0.08,
      },
      false
    );

    this.updateTransferFunction(false);
  }

  private updateTransferFunction(interactive: boolean): void {
    const vol = this.activeVolume;
    if (!vol) return;

    const unit = vol.isCT ? ' HU' : '';
    const sign = this.huShift > 0 ? '+' : '';
    mustEl('val-hu-shift').textContent = `${sign}${Math.round(this.huShift)}${unit}`;
    mustEl('val-density').textContent = `${Math.round(this.density * 100)}%`;

    this.currentLut = buildTransferFunctionLUT(
      this.activePreset,
      vol.tfMin,
      vol.tfMax,
      this.huShift,
      this.density,
      512
    );

    this.renderer?.setSettings({ density: this.density }, interactive);
    this.renderer?.setTransferFunctionLUT(this.currentLut);
    renderHistogramCanvas(
      this.histogramCanvas,
      vol.histogram,
      this.currentLut,
      vol.tfMin,
      vol.tfMax,
      vol.isCT
    );
  }

  private setSliceWindowLevel(windowVal: number, levelVal: number, interactive: boolean): void {
    this.mprState.window = Math.round(windowVal);
    this.mprState.level = Math.round(levelVal);

    const wSlider = mustEl<HTMLInputElement>('range-slice-window');
    const lSlider = mustEl<HTMLInputElement>('range-slice-level');
    wSlider.value = String(Math.max(Number(wSlider.min), Math.min(Number(wSlider.max), this.mprState.window)));
    lSlider.value = String(Math.max(Number(lSlider.min), Math.min(Number(lSlider.max), this.mprState.level)));

    mustEl('val-slice-window').textContent = String(this.mprState.window);
    mustEl('val-slice-level').textContent = String(this.mprState.level);

    this.wlPresetsEl.querySelectorAll<HTMLButtonElement>('.wl-chip').forEach((btn) => {
      const p = SLICE_WINDOW_PRESETS.find((x) => x.id === btn.dataset.wl);
      btn.classList.toggle(
        'active',
        Boolean(p && Math.abs(p.window - this.mprState.window) < 15 && Math.abs(p.level - this.mprState.level) < 15)
      );
    });

    this.renderer?.setSettings(
      { sliceWindow: this.mprState.window, sliceLevel: this.mprState.level },
      interactive
    );
    this.renderAllMpr();
  }

  private renderAllMpr(): void {
    if (!this.mprViews || !this.activeVolume) return;
    this.mprViews.axial.render();
    this.mprViews.coronal.render();
    this.mprViews.sagittal.render();

    const [sx, sy, sz] = this.activeVolume.worldSizeMm;
    mustEl('readout-mpr-axial').textContent = `${Math.round(this.mprState.axial * sy)} / ${Math.round(sy)} mm`;
    mustEl('readout-mpr-coronal').textContent = `${Math.round(this.mprState.coronal * sz)} / ${Math.round(sz)} mm`;
    mustEl('readout-mpr-sagittal').textContent = `${Math.round(this.mprState.sagittal * sx)} / ${Math.round(sx)} mm`;
  }

  private updateHoverProbe(axis: SliceAxis, probe: HoverProbe | null): void {
    const el = mustEl(`probe-${axis}`);
    if (!probe) {
      el.classList.add('hidden');
      return;
    }
    const unit = this.activeVolume?.isCT ? ' HU' : '';
    el.textContent = `${Math.round(probe.hu)}${unit} · ${probe.tissueLabel}`;
    el.classList.remove('hidden');
  }

  private populateSeriesDropdown(series: SeriesSummary[], activeId: string): void {
    this.seriesSelect.innerHTML = '';
    for (const s of series) {
      const opt = document.createElement('option');
      opt.value = s.id;
      const tag = s.isLocalizer ? ' [Scout]' : '';
      opt.textContent = `#${s.seriesNumber || '-'} ${s.description} (${s.sliceCount} ${s.sliceCount === 1 ? 'slice' : 'slices'})${tag}`;
      if (s.id === activeId) opt.selected = true;
      this.seriesSelect.append(opt);
    }
  }

  private renderMetadata(vol: VolumeData): void {
    const [w, h, d] = vol.dims;
    const [vx, vy, vz] = vol.voxelSpacingMm;
    const [fx, fy, fz] = vol.worldSizeMm;
    const rows: Array<[string, string]> = [
      ['Modality', vol.modality],
      ['Matrix', `${w} × ${h} × ${d}`],
      ['Voxel Size', `${vx.toFixed(2)} × ${vy.toFixed(2)} × ${vz.toFixed(2)} mm`],
      ['Field of View', `${Math.round(fx)} × ${Math.round(fy)} × ${Math.round(fz)} mm`],
      ['Intensity Range', `${Math.round(vol.minVal)} .. ${Math.round(vol.maxVal)}${vol.isCT ? ' HU' : ''}`],
      ['Transfer Syntax', vol.transferSyntax],
    ];
    this.metaGrid.innerHTML = '';
    for (const [k, v] of rows) {
      const dt = document.createElement('dt');
      dt.className = 'meta-key';
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.className = 'meta-val';
      dd.textContent = v;
      dd.title = v;
      this.metaGrid.append(dt, dd);
    }
  }

  private activateSeries(series: SeriesSummary): void {
    this.ensureRenderers();

    let vol = this.volumeCache.get(series.id);
    if (!vol) {
      vol = buildVolumeFromSeries(series);
      this.volumeCache.set(series.id, vol);
    }
    this.activeVolume = vol;

    // Reveal workspace before sizing WebGL canvas
    this.landingView.classList.add('hidden');
    this.workspace.classList.remove('hidden');

    this.hudSeriesName.textContent = vol.description;
    this.hudSeriesDims.textContent = `${vol.dims[0]}×${vol.dims[1]}×${vol.dims[2]} · ${vol.voxelSpacingMm[0].toFixed(2)}×${vol.voxelSpacingMm[2].toFixed(2)} mm`;

    // Configure dynamic slider ranges for non-CT scans (e.g. MRI)
    const huShiftSlider = mustEl<HTMLInputElement>('range-hu-shift');
    const wSlider = mustEl<HTMLInputElement>('range-slice-window');
    const lSlider = mustEl<HTMLInputElement>('range-slice-level');
    if (vol.isCT) {
      huShiftSlider.min = '-450';
      huShiftSlider.max = '650';
      huShiftSlider.step = '5';
      wSlider.min = '40';
      wSlider.max = '4500';
      wSlider.step = '10';
      lSlider.min = '-1000';
      lSlider.max = '2000';
      lSlider.step = '10';
    } else {
      const span = Math.max(10, vol.maxVal - vol.minVal);
      huShiftSlider.min = String(-Math.round(span * 0.4));
      huShiftSlider.max = String(Math.round(span * 0.4));
      huShiftSlider.step = String(Math.max(1, Math.round(span / 200)));
      wSlider.min = String(Math.max(1, Math.round(span * 0.05)));
      wSlider.max = String(Math.round(span * 2));
      wSlider.step = String(Math.max(1, Math.round(span / 200)));
      lSlider.min = String(Math.round(vol.minVal));
      lSlider.max = String(Math.round(vol.maxVal));
      lSlider.step = String(Math.max(1, Math.round(span / 200)));
    }

    this.mprState.axial = 0.5;
    this.mprState.coronal = 0.5;
    this.mprState.sagittal = 0.5;

    this.renderer!.setVolume(vol);
    this.mprViews!.axial.setVolume(vol);
    this.mprViews!.coronal.setVolume(vol);
    this.mprViews!.sagittal.setVolume(vol);

    this.buildPresetDock(vol.isCT);
    const defaultPreset = vol.isCT ? VOLUME_PRESETS[0] : MRI_PRESET;
    this.applyPreset(defaultPreset);
    if (!vol.isCT) {
      this.setSliceWindowLevel(vol.defaultWindow, vol.defaultLevel, false);
    }

    this.applyCutPreset('full');
    this.renderer!.resetCamera();
    this.renderMetadata(vol);

    requestAnimationFrame(() => {
      this.resizeViewports();
      this.renderAllMpr();
    });
  }

  private async ingestFiles(files: File[]): Promise<void> {
    this.showLoading({
      phase: 'scanning',
      processed: 0,
      total: files.length,
      message: `Scanning ${files.length} files…`,
    });

    try {
      const result = await loadDicomFiles(files, (p) => this.showLoading(p));
      this.hideLoading();

      if (result.series.length === 0) {
        const detail = result.errors.length > 0 ? ` (${result.errors[0]})` : '';
        this.showToast(`No readable DICOM image slices found${detail}`);
        return;
      }

      this.seriesList = result.series;
      this.volumeCache.clear();

      const best = this.seriesList[0];
      this.populateSeriesDropdown(this.seriesList, best.id);
      this.activateSeries(best);

      if (result.errors.length > 0) {
        this.showToast(`Loaded ${result.parsedSliceCount} slices (${result.errors[0]})`);
      }
    } catch (err) {
      this.hideLoading();
      this.showToast(`Error loading DICOMs: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private loadPhantom(): void {
    this.showLoading({
      phase: 'building',
      processed: 1,
      total: 1,
      message: 'Generating synthetic 3D head CT phantom…',
    });
    setTimeout(() => {
      try {
        const phantom = createSyntheticHeadPhantom();
        this.seriesList = [phantom];
        this.volumeCache.clear();
        this.populateSeriesDropdown(this.seriesList, phantom.id);
        this.activateSeries(phantom);
      } finally {
        this.hideLoading();
      }
    }, 16);
  }

  private showLoading(p: LoadProgress): void {
    this.loadingOverlay.classList.remove('hidden');
    this.loadingMessage.textContent = p.message;
    const pct = p.total > 0 ? Math.min(100, Math.round((p.processed / p.total) * 100)) : 10;
    this.loadingProgress.style.width = `${Math.max(4, pct)}%`;
  }

  private hideLoading(): void {
    this.loadingOverlay.classList.add('hidden');
  }

  private showToast(msg: string): void {
    this.toastBanner.textContent = msg;
    this.toastBanner.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastBanner.classList.add('hidden');
      this.toastTimer = null;
    }, 5500);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new CtViewerApp();
  app.init();
});
