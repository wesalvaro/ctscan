import type { ParsedSlice } from './parser';
import { groupSlicesIntoSeries, type SeriesSummary } from './volume';

function ellipDist(
  x: number,
  y: number,
  z: number,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number
): number {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  const dz = (z - cz) / rz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates an offline synthetic 3D anatomical Head & Sinus CT phantom
 * calibrated in true Hounsfield Units (-1000 air, +40 soft tissue, +1100 bone)
 * so users can immediately explore 3D slicing without loading personal files first.
 */
export function createSyntheticHeadPhantom(): SeriesSummary {
  const W = 160;
  const H = 160;
  const D = 128;
  const spacingXY = 1.35; // mm
  const spacingZ = 1.65; // mm
  const slices: ParsedSlice[] = [];

  for (let zIdx = 0; zIdx < D; zIdx++) {
    const pixels = new Float32Array(W * H);
    const pz = (zIdx - D * 0.46) * spacingZ;

    for (let yIdx = 0; yIdx < H; yIdx++) {
      const py = (yIdx - H * 0.5) * spacingXY;
      const rowOff = yIdx * W;

      for (let xIdx = 0; xIdx < W; xIdx++) {
        const px = (xIdx - W * 0.5) * spacingXY;
        let hu = -1000;

        // 1. Cranium + face outer soft-tissue envelope (smooth anti-aliased skin)
        const dHead = ellipDist(px, py, pz, 0, 2, 18, 76, 94, 96);
        const dFace = ellipDist(px, py, pz, 0, -26, -24, 62, 66, 68);
        const dNeck = ellipDist(px, py, pz, 0, 14, -92, 46, 46, 52);
        const dNose = ellipDist(px, py, pz, 0, -86, -14, 15, 22, 22);
        const dChin = ellipDist(px, py, pz, 0, -64, -66, 30, 32, 26);

        const skinField = Math.min(dHead, dFace, dNeck, dNose, dChin);
        const skinMask = smoothstep(1.03, 0.96, skinField);
        if (skinMask > 0) {
          hu = -1000 + skinMask * 1035;
        }

        // 2. Smooth cranial vault shell & brain parenchyma
        const dSkullOut = ellipDist(px, py, pz, 0, 4, 24, 68, 84, 82);
        const dSkullIn = ellipDist(px, py, pz, 0, 4, 24, 60, 76, 74);
        const zSkullCut = smoothstep(-38, -28, pz);
        const skullShell = smoothstep(1.03, 0.97, dSkullOut) * smoothstep(0.96, 1.03, dSkullIn) * zSkullCut;
        if (skullShell > 0) {
          hu = Math.max(hu, 40 + skullShell * 1240);
        }
        if (dSkullIn <= 1.0 && pz > -30) {
          hu = Math.max(hu, 38);
          const dVentL = ellipDist(px, py, pz, 11, 2, 34, 7, 26, 9);
          const dVentR = ellipDist(px, py, pz, -11, 2, 34, 7, 26, 9);
          if (dVentL < 1.0 || dVentR < 1.0) hu = 8;
        }

        // 3. Facial skeleton: maxilla, zygomatic arches, mandible
        const dMidFace = ellipDist(px, py, pz, 0, -48, -14, 52, 32, 34);
        const midFaceMask =
          smoothstep(1.04, 0.96, dMidFace) *
          smoothstep(0.68, 0.78, dMidFace) *
          smoothstep(-10, -20, py);
        if (midFaceMask > 0) {
          hu = Math.max(hu, 40 + midFaceMask * 940);
        }

        // Rounded anatomical mandible (jawbone tapering at chin)
        const dJawOut = ellipDist(px, py, pz, 0, -34, -52, 48, 46, 30);
        const dJawIn = ellipDist(px, py, pz, 0, -28, -46, 39, 38, 28);
        const jawMask =
          smoothstep(1.04, 0.96, dJawOut) *
          smoothstep(0.94, 1.04, dJawIn) *
          smoothstep(-22, -32, pz) *
          smoothstep(16, 4, py);
        if (jawMask > 0) {
          hu = Math.max(hu, 40 + jawMask * 1140);
        }

        // Dental arch (bright enamel)
        if (pz < -36 && pz > -56) {
          const toothR = Math.hypot(px / 30, (py + 46) / 28);
          const toothMask =
            smoothstep(1.03, 0.96, toothR) *
            smoothstep(0.79, 0.86, toothR) *
            smoothstep(-42, -48, py);
          if (toothMask > 0) {
            hu = Math.max(hu, 200 + toothMask * 1950);
          }
        }

        // Cervical vertebrae & spinal canal
        if (pz < -22) {
          const dVert = ellipDist(px, py, pz, 0, 14, pz, 19, 17, 100);
          const dCanal = ellipDist(px, py, pz, 0, 22, pz, 8, 7, 100);
          const discMask = smoothstep(-0.62, -0.35, Math.sin(pz * 0.42));
          const vertMask = smoothstep(1.05, 0.94, dVert) * smoothstep(0.92, 1.05, dCanal) * discMask;
          if (vertMask > 0) {
            hu = Math.max(hu, 40 + vertMask * 780);
          } else if (dCanal <= 1.0) {
            hu = 25;
          }
        }

        // 4. Eye orbits & globes
        const dOrbL = ellipDist(px, py, pz, 28, -68, 4, 17, 20, 15);
        const dOrbR = ellipDist(px, py, pz, -28, -68, 4, 17, 20, 15);
        const orbMask = smoothstep(1.04, 0.92, Math.min(dOrbL, dOrbR));
        if (orbMask > 0) {
          hu = hu * (1 - orbMask) + -55 * orbMask;
          const dEyeL = ellipDist(px, py, pz, 28, -73, 4, 11, 11, 11);
          const dEyeR = ellipDist(px, py, pz, -28, -73, 4, 11, 11, 11);
          if (dEyeL < 1.0 || dEyeR < 1.0) hu = 18;
        }

        // 5. Paranasal Sinuses & Nasal Airway (true -960 HU air cavities)
        const dMaxL = ellipDist(px, py, pz, 27, -50, -24, 14, 17, 14);
        const dMaxR = ellipDist(px, py, pz, -27, -50, -24, 14, 17, 14);
        const dFrontL = ellipDist(px, py, pz, 11, -72, 24, 10, 8, 12);
        const dFrontR = ellipDist(px, py, pz, -11, -72, 24, 10, 8, 12);
        const dSphen = ellipDist(px, py, pz, 0, -22, -6, 13, 12, 10);
        const dNasal = ellipDist(px, py, pz, 0, -56, -22, 11, 24, 18);
        const dPharynx = ellipDist(px, py, pz, 0, -12, -58, 11, 10, 44);

        const dSinus = Math.min(dMaxL, dMaxR, dFrontL, dFrontR, dSphen, dPharynx);
        const sinusMask = smoothstep(1.06, 0.92, dSinus);
        if (sinusMask > 0) {
          hu = hu * (1 - sinusMask) + -960 * sinusMask;
        }
        if (dNasal < 1.0) {
          if (Math.abs(px) <= 1.8) {
            hu = 640; // bony nasal septum
          } else {
            const nm = smoothstep(1.05, 0.92, dNasal);
            hu = hu * (1 - nm) + -960 * nm;
          }
        }

        pixels[rowOff + xIdx] = hu;
      }
    }

    slices.push({
      fileName: `phantom_${String(zIdx + 1).padStart(3, '0')}.dcm`,
      transferSyntaxUid: '1.2.840.10008.1.2.1',
      modality: 'CT',
      seriesInstanceUid: 'synthetic-head-phantom',
      seriesNumber: 1,
      seriesDescription: 'Synthetic Head & Sinus CT Phantom',
      imageType: 'ORIGINAL\\PRIMARY\\AXIAL',
      instanceNumber: zIdx + 1,
      rows: H,
      columns: W,
      pixelSpacing: [spacingXY, spacingXY],
      sliceThickness: spacingZ,
      spacingBetweenSlices: spacingZ,
      sliceLocation: pz,
      imagePositionPatient: [-W * 0.5 * spacingXY, -H * 0.5 * spacingXY, pz],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rescaleSlope: 1,
      rescaleIntercept: 0,
      windowCenter: 500,
      windowWidth: 2500,
      bitsAllocated: 16,
      bitsStored: 16,
      pixels,
    });
  }

  return groupSlicesIntoSeries(slices)[0];
}
