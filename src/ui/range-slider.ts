export interface DualRangeOptions {
  minLabel: string;
  maxLabel: string;
  accentColor: string;
  min?: number;
  max?: number;
  minGap?: number;
  onChange: (low: number, high: number, interactive: boolean) => void;
}

/**
 * Tactile dual-handle range slider for 3D anatomical slicing.
 * Supports dragging either handle, dragging the center active slab to slide
 * a fixed-thickness slice through the head, and double-click to reset to [0, 1].
 */
export class DualRangeSlider {
  readonly element: HTMLElement;
  private fillEl: HTMLElement;
  private lowThumb: HTMLElement;
  private highThumb: HTMLElement;
  private low = 0;
  private high = 1;
  private minGap: number;
  private onChange: DualRangeOptions['onChange'];

  constructor(opts: DualRangeOptions) {
    this.minGap = opts.minGap ?? 0.015;
    this.onChange = opts.onChange;

    const root = document.createElement('div');
    root.className = 'dual-range';
    root.style.setProperty('--range-accent', opts.accentColor);

    const track = document.createElement('div');
    track.className = 'dual-range-track';

    const fill = document.createElement('div');
    fill.className = 'dual-range-fill';
    fill.title = 'Drag bar to slide slab · Double-click to reset';

    const lowThumb = document.createElement('button');
    lowThumb.type = 'button';
    lowThumb.className = 'dual-range-thumb';
    lowThumb.setAttribute('aria-label', opts.minLabel);

    const highThumb = document.createElement('button');
    highThumb.type = 'button';
    highThumb.className = 'dual-range-thumb';
    highThumb.setAttribute('aria-label', opts.maxLabel);

    track.append(fill, lowThumb, highThumb);
    root.append(track);

    this.element = root;
    this.fillEl = fill;
    this.lowThumb = lowThumb;
    this.highThumb = highThumb;

    this.bindPointer(track, fill, lowThumb, highThumb);
    this.updateVisuals();
  }

  setValues(low: number, high: number): void {
    this.low = Math.max(0, Math.min(1 - this.minGap, low));
    this.high = Math.max(this.low + this.minGap, Math.min(1, high));
    this.updateVisuals();
  }

  getValues(): [number, number] {
    return [this.low, this.high];
  }

  private updateVisuals(): void {
    const lPct = this.low * 100;
    const hPct = this.high * 100;
    this.fillEl.style.left = `${lPct}%`;
    this.fillEl.style.width = `${Math.max(0, hPct - lPct)}%`;
    this.lowThumb.style.left = `${lPct}%`;
    this.highThumb.style.left = `${hPct}%`;
  }

  private bindPointer(
    track: HTMLElement,
    fill: HTMLElement,
    lowThumb: HTMLElement,
    highThumb: HTMLElement
  ): void {
    type DragTarget = 'low' | 'high' | 'slab';
    let target: DragTarget | null = null;
    let startVal = 0;
    let initLow = 0;
    let initHigh = 1;

    const toNorm = (clientX: number): number => {
      const rect = track.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    };

    const startDrag = (t: DragTarget, e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      target = t;
      startVal = toNorm(e.clientX);
      initLow = this.low;
      initHigh = this.high;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      this.element.classList.add('dragging');
    };

    lowThumb.addEventListener('pointerdown', (e) => startDrag('low', e));
    highThumb.addEventListener('pointerdown', (e) => startDrag('high', e));
    fill.addEventListener('pointerdown', (e) => {
      if (this.high - this.low < 0.995) {
        startDrag('slab', e);
      } else {
        // Click near either side starts moving that handle
        const v = toNorm(e.clientX);
        startDrag(v < 0.5 ? 'low' : 'high', e);
      }
    });

    track.addEventListener('pointerdown', (e) => {
      if (e.target === lowThumb || e.target === highThumb || e.target === fill) return;
      const v = toNorm(e.clientX);
      const dLow = Math.abs(v - this.low);
      const dHigh = Math.abs(v - this.high);
      if (dLow <= dHigh) {
        this.low = Math.min(v, this.high - this.minGap);
        this.updateVisuals();
        this.onChange(this.low, this.high, true);
        startDrag('low', e);
      } else {
        this.high = Math.max(v, this.low + this.minGap);
        this.updateVisuals();
        this.onChange(this.low, this.high, true);
        startDrag('high', e);
      }
    });

    const onMove = (e: PointerEvent) => {
      if (!target) return;
      const v = toNorm(e.clientX);
      if (target === 'low') {
        this.low = Math.max(0, Math.min(v, this.high - this.minGap));
      } else if (target === 'high') {
        this.high = Math.min(1, Math.max(v, this.low + this.minGap));
      } else {
        const delta = v - startVal;
        const span = initHigh - initLow;
        let nextLow = initLow + delta;
        let nextHigh = initHigh + delta;
        if (nextLow < 0) {
          nextLow = 0;
          nextHigh = span;
        }
        if (nextHigh > 1) {
          nextHigh = 1;
          nextLow = 1 - span;
        }
        this.low = nextLow;
        this.high = nextHigh;
      }
      this.updateVisuals();
      this.onChange(this.low, this.high, true);
    };

    const onEnd = () => {
      if (!target) return;
      target = null;
      this.element.classList.remove('dragging');
      this.onChange(this.low, this.high, false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);

    this.element.addEventListener('dblclick', () => {
      this.low = 0;
      this.high = 1;
      this.updateVisuals();
      this.onChange(0, 1, false);
    });
  }
}
