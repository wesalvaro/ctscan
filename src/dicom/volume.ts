import type { ParsedSlice } from './parser';
import { transferSyntaxName } from './parser';

export interface SeriesSummary {
  id: string;
  seriesNumber: number;
  description: string;
  modality: string;
  imageType: string;
  sliceCount: number;
  rows: number;
  columns: number;
  pixelSpacing: [number, number];
  sliceSpacing: number;
  transferSyntax: string;
  isLocalizer: boolean;
  isDerived: boolean;
  score: number;
  slices: ParsedSlice[];
}

export interface VolumeData {
  id: string;
  description: string;
  modality: string;
  isCT: boolean;
  transferSyntax: string;
  /** Raw texture dimensions (columns, rows, slices) */
  dims: [number, number, number];
  /** Physical spacing along (col, row, slice) in mm */
  voxelSpacingMm: [number, number, number];
  /** Anatomical world extents (Left-Right, Superior-Inferior, Anterior-Posterior) in mm */
  worldSizeMm: [number, number, number];
  /** Normalized half-box in viewer space [-boxHalf..+boxHalf], max axis extent = 1.0 */
  boxHalf: [number, number, number];
  /** Max physical extent in mm (maps normalized world units <-> mm) */
  maxExtentMm: number;
  /** Column-major 3x3 matrix: texCoord = worldToTex * worldPos + vec3(0.5) */
  worldToTex: Float32Array;
  /** Column-major 3x3 matrix: worldPos = texToWorld * (texCoord - vec3(0.5)) */
  texToWorld: Float32Array;
  /** Physical step size per texture axis for isotropic world-space gradient computation */
  gradStepWorld: number;
  /** Calibrated voxel intensities (length = W * H * D) */
  data: Float32Array;
  /** Half-float packed voxel intensities for WebGL2 R16F 3D texture */
  halfFloatData: Uint16Array;
  minVal: number;
  maxVal: number;
  /** Transfer function domain [tfMin, tfMax] */
  tfMin: number;
  tfMax: number;
  /** Default 2D slice Window / Level */
  defaultWindow: number;
  defaultLevel: number;
  /** 128-bin intensity histogram over [tfMin, tfMax] (log-scaled 0..1) */
  histogram: Float32Array;
}

type Vec3 = [number, number, number];

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function length3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalize3(v: Vec3): Vec3 {
  const len = length3(v);
  if (len < 1e-8) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Convert LPS patient coordinates to right-handed viewer world space (X=+L, Y=+S, Z=-P=+A) */
function lpsToWorld(v: Vec3): Vec3 {
  return [v[0], v[2], -v[1]];
}

/** Invert a 3x3 matrix stored in column-major order [c0x,c0y,c0z, c1x,c1y,c1z, c2x,c2y,c2z] */
function invertMat3ColMajor(m: Float32Array): Float32Array {
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[3], a11 = m[4], a21 = m[5];
  const a02 = m[6], a12 = m[7], a22 = m[8];

  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;

  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-12) {
    return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  det = 1.0 / det;

  return new Float32Array([
    b01 * det,
    b11 * det,
    b21 * det,
    (-a22 * a01 + a02 * a21) * det,
    (a22 * a00 - a02 * a20) * det,
    (-a21 * a00 + a01 * a20) * det,
    (a12 * a01 - a02 * a11) * det,
    (-a12 * a00 + a02 * a10) * det,
    (a11 * a00 - a01 * a10) * det,
  ]);
}

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatToHalfScalar(val: number): number {
  if (!Number.isFinite(val)) return 0;
  if (val > 65504) val = 65504;
  if (val < -65504) val = -65504;
  _f32[0] = val;
  const bits = _u32[0];
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127;
  const mant = bits & 0x7fffff;

  if (exp > 15) {
    return sign | 0x7bff;
  }
  if (exp < -14) {
    if (exp < -24) return sign;
    const sub = (mant | 0x800000) >>> (-14 - exp + 13);
    return sign | sub;
  }
  return sign | ((exp + 15) << 10) | ((mant + 0x1000) >>> 13);
}

// Fast lookup table for integer values [-10000 .. +22767]
const LUT_MIN = -10000;
const LUT_MAX = 22767;
let halfLut: Uint16Array | null = null;

function getHalfLut(): Uint16Array {
  if (!halfLut) {
    halfLut = new Uint16Array(LUT_MAX - LUT_MIN + 1);
    for (let i = LUT_MIN; i <= LUT_MAX; i++) {
      halfLut[i - LUT_MIN] = floatToHalfScalar(i);
    }
  }
  return halfLut;
}

export function packFloat32ToHalf(src: Float32Array, scale = 1, offset = 0): Uint16Array {
  const dst = new Uint16Array(src.length);
  const lut = getHalfLut();
  const useDirectInt = scale === 1 && offset === 0;

  if (useDirectInt) {
    for (let i = 0; i < src.length; i++) {
      const v = src[i];
      const iv = Math.round(v);
      if (iv === v && iv >= LUT_MIN && iv <= LUT_MAX) {
        dst[i] = lut[iv - LUT_MIN];
      } else {
        dst[i] = floatToHalfScalar(v);
      }
    }
  } else {
    for (let i = 0; i < src.length; i++) {
      dst[i] = floatToHalfScalar(src[i] * scale + offset);
    }
  }
  return dst;
}

/**
 * Group parsed slices into distinct volumetric series, sort slices spatially,
 * and rank series so the primary 3D CT stack is selected automatically.
 */
export function groupSlicesIntoSeries(allSlices: ParsedSlice[]): SeriesSummary[] {
  // Group by SeriesInstanceUID + dimensions so mismatched geometry never collides
  const buckets = new Map<string, ParsedSlice[]>();

  for (const s of allSlices) {
    const key = `${s.seriesInstanceUid}__${s.columns}x${s.rows}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(s);
  }

  const summaries: SeriesSummary[] = [];

  for (const [id, slices] of buckets.entries()) {
    const ref = slices[0];
    const iop = ref.imageOrientationPatient;
    const rowDir = normalize3([iop[0], iop[1], iop[2]]);
    const colDir = normalize3([iop[3], iop[4], iop[5]]);
    const normal = normalize3(cross(rowDir, colDir));

    // Sort along slice normal projection of ImagePositionPatient
    const withProj = slices.map((s) => ({
      slice: s,
      proj: dot(s.imagePositionPatient, normal),
    }));
    withProj.sort((a, b) => {
      if (Math.abs(a.proj - b.proj) > 1e-4) return a.proj - b.proj;
      return a.slice.instanceNumber - b.slice.instanceNumber;
    });

    // Deduplicate identical slice positions (rare duplicate exports)
    const sorted: ParsedSlice[] = [];
    const projs: number[] = [];
    for (const item of withProj) {
      if (sorted.length > 0 && Math.abs(item.proj - projs[projs.length - 1]) < 1e-4) {
        continue;
      }
      sorted.push(item.slice);
      projs.push(item.proj);
    }

    // Compute median slice spacing
    let sliceSpacing = ref.spacingBetweenSlices ?? ref.sliceThickness ?? 1.0;
    if (projs.length > 1) {
      const diffs: number[] = [];
      for (let i = 1; i < projs.length; i++) {
        const d = Math.abs(projs[i] - projs[i - 1]);
        if (d > 1e-3) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        sliceSpacing = diffs[Math.floor(diffs.length / 2)];
      }
    }

    const isLocalizer =
      ref.imageType.includes('LOCALIZER') ||
      ref.imageType.includes('SCOUT') ||
      ref.seriesDescription.toLowerCase().includes('topogram') ||
      sorted.length < 2;
    const isDerived =
      ref.imageType.includes('DERIVED') || ref.imageType.includes('SECONDARY');

    // Score series for automatic selection:
    // Strongly prefer volumetric ORIGINAL/PRIMARY axial stacks with high resolution
    let score = sorted.length * 10;
    if (isLocalizer) score -= 100000;
    if (!isDerived) score += 2000;
    if (ref.imageType.includes('AXIAL')) score += 500;
    if (ref.modality === 'CT') score += 300;
    // Prefer sharp bone/sinus kernel slightly over soft kernel if tied on count
    const descLower = ref.seriesDescription.toLowerCase();
    if (descLower.includes('bone') || descLower.includes('hr60') || descLower.includes('hr5')) {
      score += 80;
    }
    if (sliceSpacing > 0) {
      score += Math.min(200, 100 / sliceSpacing);
    }

    summaries.push({
      id,
      seriesNumber: ref.seriesNumber,
      description: ref.seriesDescription || `Series ${ref.seriesNumber}`,
      modality: ref.modality,
      imageType: ref.imageType,
      sliceCount: sorted.length,
      rows: ref.rows,
      columns: ref.columns,
      pixelSpacing: ref.pixelSpacing,
      sliceSpacing,
      transferSyntax: transferSyntaxName(ref.transferSyntaxUid),
      isLocalizer,
      isDerived,
      score,
      slices: sorted,
    });
  }

  summaries.sort((a, b) => b.score - a.score);
  return summaries;
}

export function buildVolumeFromSeries(series: SeriesSummary): VolumeData {
  const { slices, columns: W, rows: H } = series;
  const D = slices.length;
  const totalVoxels = W * H * D;
  const data = new Float32Array(totalVoxels);

  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let z = 0; z < D; z++) {
    const px = slices[z].pixels;
    const offset = z * W * H;
    const len = Math.min(W * H, px.length);
    for (let i = 0; i < len; i++) {
      const v = px[i];
      data[offset + i] = v;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || maxVal <= minVal) {
    minVal = -1000;
    maxVal = 2000;
  }

  const ref = slices[0];
  const iop = ref.imageOrientationPatient;
  const rowDir = normalize3([iop[0], iop[1], iop[2]]);
  const colDir = normalize3([iop[3], iop[4], iop[5]]);
  const normal = normalize3(cross(rowDir, colDir));

  // Physical spacing: DICOM PixelSpacing is [rowSpacing, colSpacing]
  const rowSpacing = ref.pixelSpacing[0];
  const colSpacing = ref.pixelSpacing[1];
  const zSpacing = Math.max(0.05, series.sliceSpacing);

  // Actual slice progression vector (captures gantry tilt / oblique stacks if present)
  let sliceVecLps: Vec3;
  if (D > 1) {
    const firstIpp = slices[0].imagePositionPatient;
    const lastIpp = slices[D - 1].imagePositionPatient;
    const span: Vec3 = [
      (lastIpp[0] - firstIpp[0]) / (D - 1),
      (lastIpp[1] - firstIpp[1]) / (D - 1),
      (lastIpp[2] - firstIpp[2]) / (D - 1),
    ];
    sliceVecLps = length3(span) > 1e-4 ? span : [normal[0] * zSpacing, normal[1] * zSpacing, normal[2] * zSpacing];
  } else {
    sliceVecLps = [normal[0] * zSpacing, normal[1] * zSpacing, normal[2] * zSpacing];
  }

  // Texture basis vectors in canonical viewer world space (X=+L, Y=+S, Z=-P=+A), in mm
  const eU = lpsToWorld(rowDir).map((c) => c * W * colSpacing) as Vec3;
  const eV = lpsToWorld(colDir).map((c) => c * H * rowSpacing) as Vec3;
  const eW = lpsToWorld(sliceVecLps).map((c) => c * D) as Vec3;

  // World-space AABB extents in mm
  const sizeX = Math.abs(eU[0]) + Math.abs(eV[0]) + Math.abs(eW[0]);
  const sizeY = Math.abs(eU[1]) + Math.abs(eV[1]) + Math.abs(eW[1]);
  const sizeZ = Math.abs(eU[2]) + Math.abs(eV[2]) + Math.abs(eW[2]);
  const maxExtentMm = Math.max(1e-3, sizeX, sizeY, sizeZ);

  const boxHalf: [number, number, number] = [
    (0.5 * sizeX) / maxExtentMm,
    (0.5 * sizeY) / maxExtentMm,
    (0.5 * sizeZ) / maxExtentMm,
  ];

  // Column-major matrix mapping (tex - 0.5) -> normalized worldPos
  const texToWorld = new Float32Array([
    eU[0] / maxExtentMm, eU[1] / maxExtentMm, eU[2] / maxExtentMm,
    eV[0] / maxExtentMm, eV[1] / maxExtentMm, eV[2] / maxExtentMm,
    eW[0] / maxExtentMm, eW[1] / maxExtentMm, eW[2] / maxExtentMm,
  ]);
  const worldToTex = invertMat3ColMajor(texToWorld);

  // Isotropic physical gradient step in normalized world units (~1.1x max/mid voxel size)
  const physStepMm = Math.max(Math.min(colSpacing, rowSpacing) * 1.4, Math.min(zSpacing * 0.75, 1.5));
  const gradStepWorld = physStepMm / maxExtentMm;

  const isCT =
    series.modality === 'CT' ||
    (minVal <= -400 && maxVal >= 400);

  const tfMin = isCT ? -1024 : minVal;
  const tfMax = isCT ? 3071 : maxVal;

  // Pack float16 texture storing calibrated HU directly (sub-HU precision across [-1024..+3071]!)
  const halfFloatData = packFloat32ToHalf(data);

  // Compute 128-bin log-scaled histogram over [tfMin, tfMax]
  const bins = 128;
  const rawHist = new Uint32Array(bins);
  const invSpan = 1 / Math.max(1e-5, tfMax - tfMin);
  const stride = Math.max(1, Math.floor(totalVoxels / 400000));
  for (let i = 0; i < totalVoxels; i += stride) {
    const t = (data[i] - tfMin) * invSpan;
    if (t >= 0 && t <= 1) {
      const b = Math.min(bins - 1, Math.floor(t * bins));
      rawHist[b]++;
    }
  }
  const histogram = new Float32Array(bins);
  let maxLog = 0;
  for (let i = 0; i < bins; i++) {
    const lv = Math.log1p(rawHist[i]);
    histogram[i] = lv;
    if (lv > maxLog) maxLog = lv;
  }
  if (maxLog > 0) {
    for (let i = 0; i < bins; i++) histogram[i] /= maxLog;
  }

  const defaultWindow = isCT
    ? ref.windowWidth && ref.windowWidth > 50
      ? ref.windowWidth
      : 2500
    : Math.max(1, maxVal - minVal);
  const defaultLevel = isCT
    ? ref.windowCenter !== null
      ? ref.windowCenter
      : 500
    : (minVal + maxVal) * 0.5;

  return {
    id: series.id,
    description: series.description,
    modality: series.modality,
    isCT,
    transferSyntax: series.transferSyntax,
    dims: [W, H, D],
    voxelSpacingMm: [colSpacing, rowSpacing, zSpacing],
    worldSizeMm: [sizeX, sizeY, sizeZ],
    boxHalf,
    maxExtentMm,
    worldToTex,
    texToWorld,
    gradStepWorld,
    data,
    halfFloatData,
    minVal,
    maxVal,
    tfMin,
    tfMax,
    defaultWindow,
    defaultLevel,
    histogram,
  };
}
