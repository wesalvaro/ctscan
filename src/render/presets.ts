export type RenderMode = 'dvr' | 'mip' | 'xray';

export interface TfPoint {
  /** Hounsfield Unit (for CT) or normalized 0..1 (when normalized=true, e.g. MRI) */
  hu: number;
  r: number; // 0..1
  g: number; // 0..1
  b: number; // 0..1
  a: number; // 0..1
}

export interface VolumePreset {
  id: string;
  label: string;
  shortLabel: string;
  mode: RenderMode;
  normalized?: boolean;
  defaultShading: number;
  defaultDensity: number;
  defaultSliceWindow: number;
  defaultSliceLevel: number;
  /** Minimum HU rendered on active cut-plane CT caps (hides surrounding air) */
  cutCapMinHu: number;
  points: TfPoint[];
}

export interface SliceWindowPreset {
  id: string;
  label: string;
  window: number;
  level: number;
}

export const SLICE_WINDOW_PRESETS: SliceWindowPreset[] = [
  { id: 'bone', label: 'Bone / Sinus', window: 2500, level: 500 },
  { id: 'soft', label: 'Soft Tissue', window: 350, level: 50 },
  { id: 'brain', label: 'Brain', window: 80, level: 40 },
  { id: 'wide', label: 'Wide CT', window: 4000, level: 1000 },
  { id: 'lung', label: 'Airway', window: 1500, level: -500 },
];

export const VOLUME_PRESETS: VolumePreset[] = [
  {
    id: 'bone',
    label: 'Skull & Bone',
    shortLabel: 'Bone',
    mode: 'dvr',
    defaultShading: 0.85,
    defaultDensity: 1.0,
    defaultSliceWindow: 2500,
    defaultSliceLevel: 500,
    cutCapMinHu: -380,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: 110, r: 0.62, g: 0.52, b: 0.40, a: 0.0 },
      { hu: 220, r: 0.78, g: 0.68, b: 0.55, a: 0.16 },
      { hu: 420, r: 0.92, g: 0.87, b: 0.77, a: 0.55 },
      { hu: 850, r: 0.97, g: 0.95, b: 0.90, a: 0.88 },
      { hu: 1800, r: 1.0, g: 0.99, b: 0.97, a: 0.98 },
      { hu: 3071, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
  {
    id: 'skin-bone',
    label: 'Skin + Skull',
    shortLabel: 'Skin + Bone',
    mode: 'dvr',
    defaultShading: 0.90,
    defaultDensity: 1.0,
    defaultSliceWindow: 2000,
    defaultSliceLevel: 400,
    cutCapMinHu: -380,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -320, r: 0.76, g: 0.58, b: 0.49, a: 0.0 },
      { hu: -160, r: 0.84, g: 0.67, b: 0.57, a: 0.055 },
      { hu: -40, r: 0.78, g: 0.56, b: 0.48, a: 0.028 },
      { hu: 110, r: 0.72, g: 0.44, b: 0.38, a: 0.022 },
      { hu: 210, r: 0.84, g: 0.75, b: 0.63, a: 0.22 },
      { hu: 480, r: 0.95, g: 0.91, b: 0.83, a: 0.72 },
      { hu: 1100, r: 0.99, g: 0.98, b: 0.94, a: 0.94 },
      { hu: 3071, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
  {
    id: 'skin',
    label: 'Surface / Skin',
    shortLabel: 'Skin',
    mode: 'dvr',
    defaultShading: 0.95,
    defaultDensity: 1.15,
    defaultSliceWindow: 400,
    defaultSliceLevel: 40,
    cutCapMinHu: -500,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -380, r: 0.76, g: 0.62, b: 0.54, a: 0.0 },
      { hu: -200, r: 0.85, g: 0.71, b: 0.62, a: 0.52 },
      { hu: -50, r: 0.89, g: 0.76, b: 0.67, a: 0.85 },
      { hu: 200, r: 0.90, g: 0.79, b: 0.71, a: 0.92 },
      { hu: 1200, r: 0.94, g: 0.88, b: 0.82, a: 0.96 },
      { hu: 3071, r: 0.98, g: 0.95, b: 0.92, a: 1.0 },
    ],
  },
  {
    id: 'soft',
    label: 'Soft Tissue',
    shortLabel: 'Soft Tissue',
    mode: 'dvr',
    defaultShading: 0.85,
    defaultDensity: 1.0,
    defaultSliceWindow: 350,
    defaultSliceLevel: 50,
    cutCapMinHu: -450,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -140, r: 0.68, g: 0.45, b: 0.36, a: 0.0 },
      { hu: -40, r: 0.78, g: 0.54, b: 0.40, a: 0.06 },
      { hu: 35, r: 0.76, g: 0.37, b: 0.32, a: 0.24 },
      { hu: 110, r: 0.82, g: 0.42, b: 0.36, a: 0.32 },
      { hu: 240, r: 0.91, g: 0.84, b: 0.73, a: 0.52 },
      { hu: 700, r: 0.97, g: 0.95, b: 0.89, a: 0.88 },
      { hu: 3071, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
  {
    id: 'sinus',
    label: 'Sinus & Airway Walls',
    shortLabel: 'Sinus',
    mode: 'dvr',
    defaultShading: 0.80,
    defaultDensity: 1.05,
    defaultSliceWindow: 2200,
    defaultSliceLevel: 200,
    cutCapMinHu: -380,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -620, r: 0.22, g: 0.56, b: 0.78, a: 0.0 },
      { hu: -400, r: 0.34, g: 0.72, b: 0.88, a: 0.09 },
      { hu: -180, r: 0.28, g: 0.55, b: 0.72, a: 0.015 },
      { hu: 120, r: 0.52, g: 0.46, b: 0.38, a: 0.0 },
      { hu: 260, r: 0.88, g: 0.78, b: 0.62, a: 0.24 },
      { hu: 650, r: 0.97, g: 0.93, b: 0.84, a: 0.78 },
      { hu: 1600, r: 1.0, g: 0.99, b: 0.95, a: 0.96 },
      { hu: 3071, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
  {
    id: 'mip',
    label: 'MIP (Max Intensity)',
    shortLabel: 'MIP',
    mode: 'mip',
    defaultShading: 0.0,
    defaultDensity: 1.0,
    defaultSliceWindow: 2500,
    defaultSliceLevel: 500,
    cutCapMinHu: -380,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -100, r: 0.05, g: 0.06, b: 0.08, a: 0.0 },
      { hu: 200, r: 0.45, g: 0.48, b: 0.52, a: 0.4 },
      { hu: 1000, r: 0.92, g: 0.94, b: 0.96, a: 0.9 },
      { hu: 2200, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
  {
    id: 'xray',
    label: 'X-Ray (DRR)',
    shortLabel: 'X-Ray',
    mode: 'xray',
    defaultShading: 0.0,
    defaultDensity: 1.0,
    defaultSliceWindow: 2500,
    defaultSliceLevel: 500,
    cutCapMinHu: -380,
    points: [
      { hu: -1024, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
      { hu: -500, r: 0.1, g: 0.1, b: 0.12, a: 0.02 },
      { hu: 100, r: 0.5, g: 0.52, b: 0.55, a: 0.16 },
      { hu: 1000, r: 0.95, g: 0.96, b: 0.98, a: 0.72 },
      { hu: 2500, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
    ],
  },
];

export const MRI_PRESET: VolumePreset = {
  id: 'mri',
  label: 'MRI / Intensity',
  shortLabel: 'MRI',
  mode: 'dvr',
  normalized: true,
  defaultShading: 0.75,
  defaultDensity: 1.0,
  defaultSliceWindow: 1000,
  defaultSliceLevel: 500,
  cutCapMinHu: 0,
  points: [
    { hu: 0.0, r: 0.0, g: 0.0, b: 0.0, a: 0.0 },
    { hu: 0.12, r: 0.18, g: 0.20, b: 0.24, a: 0.0 },
    { hu: 0.28, r: 0.56, g: 0.52, b: 0.48, a: 0.15 },
    { hu: 0.55, r: 0.85, g: 0.83, b: 0.78, a: 0.55 },
    { hu: 0.85, r: 0.97, g: 0.96, b: 0.94, a: 0.90 },
    { hu: 1.0, r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
  ],
};

/**
 * Generates a 512x1 RGBA8 Transfer Function LUT covering [tfMin, tfMax].
 * `huShift` shifts the transfer function left/right along the intensity axis
 * so users can smoothly peel tissue or tighten bone thresholds.
 */
export function buildTransferFunctionLUT(
  preset: VolumePreset,
  tfMin: number,
  tfMax: number,
  huShift: number,
  densityScale: number,
  size = 512
): Uint8Array {
  const lut = new Uint8Array(size * 4);
  const pts = preset.points;
  const range = Math.max(1e-5, tfMax - tfMin);

  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    const val = tfMin + t * range;
    const samplePos = preset.normalized ? t - huShift / range : val - huShift;

    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;

    if (samplePos <= pts[0].hu) {
      ({ r, g, b, a } = pts[0]);
    } else if (samplePos >= pts[pts.length - 1].hu) {
      ({ r, g, b, a } = pts[pts.length - 1]);
    } else {
      for (let j = 0; j < pts.length - 1; j++) {
        const p0 = pts[j];
        const p1 = pts[j + 1];
        if (samplePos >= p0.hu && samplePos <= p1.hu) {
          const span = Math.max(1e-6, p1.hu - p0.hu);
          const f = (samplePos - p0.hu) / span;
          r = p0.r + (p1.r - p0.r) * f;
          g = p0.g + (p1.g - p0.g) * f;
          b = p0.b + (p1.b - p0.b) * f;
          a = p0.a + (p1.a - p0.a) * f;
          break;
        }
      }
    }

    const scaledA = Math.max(0, Math.min(1, a * densityScale));
    const idx = i * 4;
    lut[idx] = Math.round(Math.max(0, Math.min(1, r)) * 255);
    lut[idx + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
    lut[idx + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
    lut[idx + 3] = Math.round(scaledA * 255);
  }

  return lut;
}
