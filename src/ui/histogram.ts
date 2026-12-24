/**
 * Renders the loaded scan's intensity histogram overlaid with the active
 * Transfer Function RGBA opacity & color curve.
 */
export function renderHistogramCanvas(
  canvas: HTMLCanvasElement,
  histogram: Float32Array,
  lut: Uint8Array,
  tfMin: number,
  tfMax: number,
  isCT: boolean
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(120, Math.floor((rect.width || 272) * dpr));
  const h = Math.max(48, Math.floor((rect.height || 66) * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  ctx.clearRect(0, 0, w, h);

  const padB = 14 * dpr;
  const padT = 5 * dpr;
  const plotH = h - padB - padT;

  // Background
  ctx.fillStyle = 'rgba(10, 12, 15, 0.7)';
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal midline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, padT + plotH * 0.5);
  ctx.lineTo(w, padT + plotH * 0.5);
  ctx.stroke();

  // Histogram bars
  const bins = histogram.length;
  const barW = w / bins;
  ctx.fillStyle = 'rgba(148, 156, 168, 0.24)';
  for (let i = 0; i < bins; i++) {
    const bh = histogram[i] * plotH * 0.92;
    ctx.fillRect(i * barW, padT + plotH - bh, Math.max(1, barW - 0.5), bh);
  }

  // Colored transfer function area & opacity curve
  const lutLen = lut.byteLength / 4;
  for (let x = 0; x < w; x++) {
    const idx = Math.min(lutLen - 1, Math.floor((x / w) * lutLen)) * 4;
    const r = lut[idx];
    const g = lut[idx + 1];
    const b = lut[idx + 2];
    const a = lut[idx + 3] / 255;
    if (a > 0.004) {
      const yTop = padT + plotH * (1 - a);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.45, a * 0.55)})`;
      ctx.fillRect(x, yTop, 1, padT + plotH - yTop);
    }
  }

  // Crisp opacity curve stroke
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
    const idx = Math.min(lutLen - 1, Math.floor((x / w) * lutLen)) * 4;
    const a = lut[idx + 3] / 255;
    const y = padT + plotH * (1 - a);
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(217, 155, 67, 0.92)';
  ctx.lineWidth = 1.5 * dpr;
  ctx.stroke();

  // Bottom axis ticks
  ctx.font = `500 ${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = 'rgba(148, 156, 168, 0.65)';
  ctx.textBaseline = 'bottom';
  const unit = isCT ? ' HU' : '';

  ctx.textAlign = 'left';
  ctx.fillText(`${Math.round(tfMin)}`, 4 * dpr, h - 2 * dpr);

  if (isCT && tfMin < 0 && tfMax > 0) {
    const zeroX = ((0 - tfMin) / (tfMax - tfMin)) * w;
    ctx.textAlign = 'center';
    ctx.fillText('0 HU', zeroX, h - 2 * dpr);
  }

  ctx.textAlign = 'right';
  const maxPrefix = isCT && tfMax > 0 ? '+' : '';
  ctx.fillText(`${maxPrefix}${Math.round(tfMax)}${isCT ? '' : unit}`, w - 4 * dpr, h - 2 * dpr);
}
