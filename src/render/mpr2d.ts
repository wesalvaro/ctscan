import type { VolumeData } from '../dicom/volume';

export type SliceAxis = 'axial' | 'coronal' | 'sagittal';

export interface MprState {
  /** Normalized anatomical slice positions [0..1] */
  axial: number; // 0 = Inferior (Bottom), 1 = Superior (Top)
  coronal: number; // 0 = Posterior (Back), 1 = Anterior (Front)
  sagittal: number; // 0 = Right, 1 = Left
  window: number;
  level: number;
  showCrosshairs: boolean;
}

export interface HoverProbe {
  axis: SliceAxis;
  hu: number;
  tissueLabel: string;
  mmX: number;
  mmY: number;
  mmZ: number;
}

function classifyHu(hu: number, isCT: boolean): string {
  if (!isCT) return 'Intensity';
  if (hu < -700) return 'Air';
  if (hu < -150) return 'Air / Mucosa';
  if (hu < -30) return 'Fat';
  if (hu < 15) return 'Fluid / CSF';
  if (hu < 120) return 'Soft Tissue';
  if (hu < 350) return 'Trabecular Bone';
  if (hu < 1500) return 'Cortical Bone';
  return 'Dense Bone / Enamel';
}

export class MprSliceView {
  readonly axis: SliceAxis;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private volume: VolumeData | null = null;
  private imageData: ImageData | null = null;
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private lastDrawRect = { x: 0, y: 0, w: 0, h: 0 };

  private onSliceChange: (axis: SliceAxis, value: number) => void;
  private onCrosshairMove: (partial: Partial<Pick<MprState, 'axial' | 'coronal' | 'sagittal'>>) => void;
  private onWindowLevelDelta: (dWindow: number, dLevel: number) => void;
  private onHover: (probe: HoverProbe | null) => void;
  private getState: () => MprState;

  constructor(
    axis: SliceAxis,
    canvas: HTMLCanvasElement,
    callbacks: {
      getState: () => MprState;
      onSliceChange: (axis: SliceAxis, value: number) => void;
      onCrosshairMove: (partial: Partial<Pick<MprState, 'axial' | 'coronal' | 'sagittal'>>) => void;
      onWindowLevelDelta: (dWindow: number, dLevel: number) => void;
      onHover: (probe: HoverProbe | null) => void;
    }
  ) {
    this.axis = axis;
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;

    this.offscreen = document.createElement('canvas');
    const offCtx = this.offscreen.getContext('2d');
    if (!offCtx) throw new Error('Offscreen 2D canvas unavailable');
    this.offCtx = offCtx;

    this.getState = callbacks.getState;
    this.onSliceChange = callbacks.onSliceChange;
    this.onCrosshairMove = callbacks.onCrosshairMove;
    this.onWindowLevelDelta = callbacks.onWindowLevelDelta;
    this.onHover = callbacks.onHover;

    this.bindEvents();
  }

  setVolume(vol: VolumeData): void {
    this.volume = vol;
    this.imageData = null;
    this.render();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.floor(rect.width * dpr));
    const h = Math.max(2, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.render();
    }
  }

  private getPlaneExtents(vol: VolumeData): { uMm: number; vMm: number } {
    const [sx, sy, sz] = vol.worldSizeMm;
    if (this.axis === 'axial') return { uMm: sx, vMm: sz };
    if (this.axis === 'coronal') return { uMm: sx, vMm: sy };
    return { uMm: sz, vMm: sy };
  }

  /** Map normalized plane coordinates (u in [0..1] left->right, v in [0..1] top->bottom) to worldPos */
  private uvToWorld(vol: VolumeData, u: number, v: number, state: MprState): [number, number, number] {
    const [bx, by, bz] = vol.boxHalf;
    if (this.axis === 'axial') {
      // Radiological axial: Right (-X) on left, Left (+X) on right; Anterior (+Z) at top, Posterior (-Z) at bottom
      const wx = (u * 2 - 1) * bx;
      const wy = (state.axial * 2 - 1) * by;
      const wz = (1 - v * 2) * bz;
      return [wx, wy, wz];
    }
    if (this.axis === 'coronal') {
      // Radiological coronal: Right (-X) on left, Left (+X) on right; Superior (+Y) at top, Inferior (-Y) at bottom
      const wx = (u * 2 - 1) * bx;
      const wy = (1 - v * 2) * by;
      const wz = (state.coronal * 2 - 1) * bz;
      return [wx, wy, wz];
    }
    // Radiological sagittal: Anterior (+Z) on left, Posterior (-Z) on right; Superior (+Y) at top
    const wx = (state.sagittal * 2 - 1) * bx;
    const wy = (1 - v * 2) * by;
    const wz = (1 - u * 2) * bz;
    return [wx, wy, wz];
  }

  private sampleAtWorld(vol: VolumeData, wx: number, wy: number, wz: number): number | null {
    const m = vol.worldToTex;
    const tx = m[0] * wx + m[3] * wy + m[6] * wz + 0.5;
    const ty = m[1] * wx + m[4] * wy + m[7] * wz + 0.5;
    const tz = m[2] * wx + m[5] * wy + m[8] * wz + 0.5;
    if (tx < 0 || tx > 1 || ty < 0 || ty > 1 || tz < 0 || tz > 1) return null;

    const [W, H, D] = vol.dims;
    const ix = Math.min(W - 1, Math.max(0, Math.floor(tx * W)));
    const iy = Math.min(H - 1, Math.max(0, Math.floor(ty * H)));
    const iz = Math.min(D - 1, Math.max(0, Math.floor(tz * D)));
    return vol.data[iz * W * H + iy * W + ix];
  }

  render(): void {
    const vol = this.volume;
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (!vol || cw < 2 || ch < 2) return;

    const state = this.getState();
    const { uMm, vMm } = this.getPlaneExtents(vol);
    const maxDim = 256;
    const aspect = uMm / Math.max(1e-3, vMm);
    const imgW = aspect >= 1 ? maxDim : Math.max(32, Math.round(maxDim * aspect));
    const imgH = aspect >= 1 ? Math.max(32, Math.round(maxDim / aspect)) : maxDim;

    if (!this.imageData || this.imageData.width !== imgW || this.imageData.height !== imgH) {
      this.offscreen.width = imgW;
      this.offscreen.height = imgH;
      this.imageData = this.offCtx.createImageData(imgW, imgH);
    }

    const buf = this.imageData.data;
    const [W, H, D] = vol.dims;
    const [bx, by, bz] = vol.boxHalf;
    const m = vol.worldToTex;
    const data = vol.data;
    const wMin = state.level - state.window * 0.5;
    const invW = 255 / Math.max(1, state.window);

    // Precompute affine step across image U and V in texture space for ultra-fast sampling
    const p00 = this.uvToWorld(vol, 0, 0, state);
    const p10 = this.uvToWorld(vol, 1, 0, state);
    const p01 = this.uvToWorld(vol, 0, 1, state);

    const t00x = m[0] * p00[0] + m[3] * p00[1] + m[6] * p00[2] + 0.5;
    const t00y = m[1] * p00[0] + m[4] * p00[1] + m[7] * p00[2] + 0.5;
    const t00z = m[2] * p00[0] + m[5] * p00[1] + m[8] * p00[2] + 0.5;

    const dux = (m[0] * (p10[0] - p00[0]) + m[3] * (p10[1] - p00[1]) + m[6] * (p10[2] - p00[2])) / Math.max(1, imgW - 1);
    const duy = (m[1] * (p10[0] - p00[0]) + m[4] * (p10[1] - p00[1]) + m[7] * (p10[2] - p00[2])) / Math.max(1, imgW - 1);
    const duz = (m[2] * (p10[0] - p00[0]) + m[5] * (p10[1] - p00[1]) + m[8] * (p10[2] - p00[2])) / Math.max(1, imgW - 1);

    const dvx = (m[0] * (p01[0] - p00[0]) + m[3] * (p01[1] - p00[1]) + m[6] * (p01[2] - p00[2])) / Math.max(1, imgH - 1);
    const dvy = (m[1] * (p01[0] - p00[0]) + m[4] * (p01[1] - p00[1]) + m[7] * (p01[2] - p00[2])) / Math.max(1, imgH - 1);
    const dvz = (m[2] * (p01[0] - p00[0]) + m[5] * (p01[1] - p00[1]) + m[8] * (p01[2] - p00[2])) / Math.max(1, imgH - 1);

    const WH = W * H;
    let outIdx = 0;

    for (let y = 0; y < imgH; y++) {
      let tx = t00x + dvx * y;
      let ty = t00y + dvy * y;
      let tz = t00z + dvz * y;

      for (let x = 0; x < imgW; x++) {
        if (tx >= 0 && tx < 1 && ty >= 0 && ty < 1 && tz >= 0 && tz < 1) {
          const fx = tx * (W - 1);
          const fy = ty * (H - 1);
          const fz = tz * (D - 1);
          const ix = Math.floor(fx);
          const iy = Math.floor(fy);
          const iz = Math.floor(fz);
          const ix1 = ix + 1 < W ? ix + 1 : ix;
          const iy1 = iy + 1 < H ? iy + 1 : iy;
          const ax = fx - ix;
          const ay = fy - iy;

          // Bilinear in-plane sampling (clean & fast)
          const zOff = iz * WH;
          const v00 = data[zOff + iy * W + ix];
          const v10 = data[zOff + iy * W + ix1];
          const v01 = data[zOff + iy1 * W + ix];
          const v11 = data[zOff + iy1 * W + ix1];
          const val =
            (v00 * (1 - ax) + v10 * ax) * (1 - ay) +
            (v01 * (1 - ax) + v11 * ax) * ay;

          let g = (val - wMin) * invW;
          if (g < 0) g = 0;
          else if (g > 255) g = 255;
          buf[outIdx] = g;
          buf[outIdx + 1] = g;
          buf[outIdx + 2] = g;
          buf[outIdx + 3] = 255;
        } else {
          buf[outIdx] = 10;
          buf[outIdx + 1] = 12;
          buf[outIdx + 2] = 15;
          buf[outIdx + 3] = 255;
        }
        outIdx += 4;
        tx += dux;
        ty += duy;
        tz += duz;
      }
    }

    this.offCtx.putImageData(this.imageData, 0, 0);

    // Clear and draw aspect-fitted slice
    ctx.fillStyle = '#0a0c0f';
    ctx.fillRect(0, 0, cw, ch);

    const pad = 6;
    const availW = Math.max(1, cw - pad * 2);
    const availH = Math.max(1, ch - pad * 2);
    const scale = Math.min(availW / imgW, availH / imgH);
    const drawW = Math.round(imgW * scale);
    const drawH = Math.round(imgH * scale);
    const drawX = Math.round((cw - drawW) * 0.5);
    const drawY = Math.round((ch - drawH) * 0.5);
    this.lastDrawRect = { x: drawX, y: drawY, w: drawW, h: drawH };

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.offscreen, drawX, drawY, drawW, drawH);

    // Crosshairs showing synchronized slice positions
    if (state.showCrosshairs) {
      let cxNorm = 0.5;
      let cyNorm = 0.5;
      let vColor = 'rgba(212, 122, 106, 0.55)';
      let hColor = 'rgba(99, 176, 131, 0.55)';

      if (this.axis === 'axial') {
        cxNorm = state.sagittal;
        cyNorm = 1 - state.coronal;
        vColor = 'rgba(212, 122, 106, 0.55)'; // sagittal
        hColor = 'rgba(99, 176, 131, 0.55)'; // coronal
      } else if (this.axis === 'coronal') {
        cxNorm = state.sagittal;
        cyNorm = 1 - state.axial;
        vColor = 'rgba(212, 122, 106, 0.55)'; // sagittal
        hColor = 'rgba(91, 155, 213, 0.55)'; // axial
      } else {
        cxNorm = 1 - state.coronal;
        cyNorm = 1 - state.axial;
        vColor = 'rgba(99, 176, 131, 0.55)'; // coronal
        hColor = 'rgba(91, 155, 213, 0.55)'; // axial
      }

      const cx = drawX + cxNorm * drawW;
      const cy = drawY + cyNorm * drawH;
      const gap = 8;

      ctx.lineWidth = Math.max(1, window.devicePixelRatio || 1);
      ctx.strokeStyle = vColor;
      ctx.beginPath();
      ctx.moveTo(cx, drawY);
      ctx.lineTo(cx, Math.max(drawY, cy - gap));
      ctx.moveTo(cx, Math.min(drawY + drawH, cy + gap));
      ctx.lineTo(cx, drawY + drawH);
      ctx.stroke();

      ctx.strokeStyle = hColor;
      ctx.beginPath();
      ctx.moveTo(drawX, cy);
      ctx.lineTo(Math.max(drawX, cx - gap), cy);
      ctx.moveTo(Math.min(drawX + drawW, cx + gap), cy);
      ctx.lineTo(drawX + drawW, cy);
      ctx.stroke();
    }

    // Subtle anatomical orientation markers (R/L, A/P, S/I)
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.font = `600 ${Math.round(10 * dpr)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(237, 239, 242, 0.42)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const labels =
      this.axis === 'axial'
        ? { top: 'A', bottom: 'P', left: 'R', right: 'L' }
        : this.axis === 'coronal'
          ? { top: 'S', bottom: 'I', left: 'R', right: 'L' }
          : { top: 'S', bottom: 'I', left: 'A', right: 'P' };

    const mPad = 10 * dpr;
    ctx.fillText(labels.top, cw * 0.5, mPad);
    ctx.fillText(labels.bottom, cw * 0.5, ch - mPad);
    ctx.fillText(labels.left, mPad, ch * 0.5);
    ctx.fillText(labels.right, cw - mPad, ch * 0.5);

    // Silence unused-var lint for bx, by, bz (verified via uvToWorld)
    void bx;
    void by;
    void bz;
  }

  private pointerToUv(e: PointerEvent): { u: number; v: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const x = (e.clientX - rect.left) * dpr;
    const y = (e.clientY - rect.top) * dpr;
    const { x: dx, y: dy, w: dw, h: dh } = this.lastDrawRect;
    if (dw < 1 || dh < 1) return null;
    const u = (x - dx) / dw;
    const v = (y - dy) / dh;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    return { u, v };
  }

  private emitCrosshair(u: number, v: number): void {
    const cu = Math.max(0, Math.min(1, u));
    const cv = Math.max(0, Math.min(1, v));
    if (this.axis === 'axial') {
      this.onCrosshairMove({ sagittal: cu, coronal: 1 - cv });
    } else if (this.axis === 'coronal') {
      this.onCrosshairMove({ sagittal: cu, axial: 1 - cv });
    } else {
      this.onCrosshairMove({ coronal: 1 - cu, axial: 1 - cv });
    }
  }

  private bindEvents(): void {
    let dragging = false;
    let wlMode = false;
    let lastX = 0;
    let lastY = 0;

    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      wlMode = e.button === 2 || e.shiftKey;
      lastX = e.clientX;
      lastY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
      if (!wlMode) {
        const uv = this.pointerToUv(e);
        if (uv) this.emitCrosshair(uv.u, uv.v);
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const vol = this.volume;
      if (!vol) return;

      if (dragging && wlMode) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        const scale = vol.isCT ? 6 : Math.max(1, (vol.maxVal - vol.minVal) * 0.004);
        this.onWindowLevelDelta(dx * scale, -dy * scale);
        return;
      }

      const uv = this.pointerToUv(e);
      if (dragging && !wlMode && uv) {
        this.emitCrosshair(uv.u, uv.v);
      }

      if (uv) {
        const state = this.getState();
        const [wx, wy, wz] = this.uvToWorld(vol, uv.u, uv.v, state);
        const hu = this.sampleAtWorld(vol, wx, wy, wz);
        if (hu !== null) {
          this.onHover({
            axis: this.axis,
            hu,
            tissueLabel: classifyHu(hu, vol.isCT),
            mmX: wx * vol.maxExtentMm,
            mmY: wy * vol.maxExtentMm,
            mmZ: wz * vol.maxExtentMm,
          });
          return;
        }
      }
      this.onHover(null);
    });

    const endDrag = () => {
      dragging = false;
      wlMode = false;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener('pointerleave', () => {
      if (!dragging) this.onHover(null);
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const state = this.getState();
        const step = 0.015;
        const dir = e.deltaY > 0 ? -1 : 1;
        const cur = state[this.axis];
        const next = Math.max(0, Math.min(1, cur + dir * step));
        this.onSliceChange(this.axis, next);
      },
      { passive: false }
    );
  }
}
