import * as dicomParser from 'dicom-parser';
import { inflateSync } from 'fflate';
import * as jpegLosslessNs from 'jpeg-lossless-decoder-js';
import OpenJPEGWASM from '@cornerstonejs/codec-openjpeg/dist/openjpegwasm_decode.js';

export interface ParsedSlice {
  fileName: string;
  transferSyntaxUid: string;
  modality: string;
  seriesInstanceUid: string;
  seriesNumber: number;
  seriesDescription: string;
  imageType: string;
  instanceNumber: number;
  rows: number;
  columns: number;
  pixelSpacing: [number, number]; // [rowSpacingMm, colSpacingMm]
  sliceThickness: number;
  spacingBetweenSlices: number | null;
  sliceLocation: number | null;
  imagePositionPatient: [number, number, number];
  imageOrientationPatient: [number, number, number, number, number, number];
  rescaleSlope: number;
  rescaleIntercept: number;
  windowCenter: number | null;
  windowWidth: number | null;
  bitsAllocated: number;
  bitsStored: number;
  /** Calibrated intensity values (HU for CT), length = rows * columns */
  pixels: Float32Array;
}

const TS_NAMES: Record<string, string> = {
  '1.2.840.10008.1.2': 'Implicit VR Little Endian',
  '1.2.840.10008.1.2.1': 'Explicit VR Little Endian',
  '1.2.840.10008.1.2.2': 'Explicit VR Big Endian',
  '1.2.840.10008.1.2.1.99': 'Deflated Explicit VR Little Endian',
  '1.2.840.10008.1.2.5': 'RLE Lossless',
  '1.2.840.10008.1.2.4.50': 'JPEG Baseline (8-bit)',
  '1.2.840.10008.1.2.4.51': 'JPEG Extended (12-bit)',
  '1.2.840.10008.1.2.4.57': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.70': 'JPEG Lossless SV1',
  '1.2.840.10008.1.2.4.80': 'JPEG-LS Lossless',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS Near-Lossless',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 Lossless',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
};

export function transferSyntaxName(uid: string): string {
  return TS_NAMES[uid] ?? uid;
}

// Lazily instantiated inline-WASM OpenJPEG module (zero fetch, works on file://!)
let openJpegPromise: Promise<Awaited<ReturnType<typeof OpenJPEGWASM>>> | null = null;

function getOpenJpeg() {
  if (!openJpegPromise) {
    const b64 = typeof __OPENJPEG_WASM_B64__ !== 'undefined' ? __OPENJPEG_WASM_B64__ : '';
    const binStr = atob(b64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    openJpegPromise = OpenJPEGWASM({ wasmBinary: bytes });
  }
  return openJpegPromise;
}

function parseNumberList(raw: string | undefined, expected: number): number[] | null {
  if (!raw) return null;
  const parts = raw
    .split('\\')
    .map((s) => Number.parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n));
  if (parts.length < expected) return null;
  return parts;
}

function parseFirstFloat(raw: string | undefined): number | null {
  if (!raw) return null;
  const first = raw.split('\\')[0]?.trim();
  if (!first) return null;
  const n = Number.parseFloat(first);
  return Number.isFinite(n) ? n : null;
}

/**
 * Checks quickly whether a buffer looks like a DICOM file (Part 10 DICM magic or valid initial tag)
 */
export function looksLikeDicom(bytes: Uint8Array): boolean {
  if (bytes.length < 132) return false;
  if (
    bytes[128] === 0x44 && // D
    bytes[129] === 0x49 && // I
    bytes[130] === 0x43 && // C
    bytes[131] === 0x4d // M
  ) {
    return true;
  }
  // Check for headerless DICOM starting with group 0x0008 (little endian)
  const g0 = bytes[0] | (bytes[1] << 8);
  const e0 = bytes[2] | (bytes[3] << 8);
  if (g0 === 0x0008 && (e0 === 0x0000 || e0 === 0x0005 || e0 === 0x0008 || e0 === 0x0016)) {
    return true;
  }
  return false;
}

/**
 * Decode DICOM RLE Lossless (Transfer Syntax 1.2.840.10008.1.2.5)
 */
function decodeRleFrame(
  compressed: Uint8Array,
  rows: number,
  columns: number,
  bitsAllocated: number,
  samplesPerPixel: number
): Uint8Array {
  const view = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
  const numSegments = view.getUint32(0, true);
  const offsets: number[] = [];
  for (let i = 0; i < numSegments; i++) {
    offsets.push(view.getUint32(4 + i * 4, true));
  }

  const bytesPerSample = bitsAllocated > 8 ? 2 : 1;
  const numPixels = rows * columns;
  const out = new Uint8Array(numPixels * bytesPerSample * samplesPerPixel);

  for (let seg = 0; seg < numSegments; seg++) {
    const start = offsets[seg];
    const end = seg + 1 < numSegments ? offsets[seg + 1] : compressed.byteLength;
    let inPos = start;
    let outIdx = 0;

    // For 16-bit grayscale, DICOM RLE stores MSB in segment 0, LSB in segment 1
    // Output buffer is little-endian (LSB first, MSB second)
    const byteOffsetInSample =
      bytesPerSample === 2 ? (seg % 2 === 0 ? 1 : 0) : 0;
    const sampleIdx = bytesPerSample === 2 ? Math.floor(seg / 2) : seg;
    const stride = bytesPerSample * samplesPerPixel;

    while (inPos < end && outIdx < numPixels) {
      const header = view.getInt8(inPos++);
      if (header >= 0) {
        const count = header + 1;
        for (let k = 0; k < count && inPos < end && outIdx < numPixels; k++) {
          out[outIdx * stride + sampleIdx * bytesPerSample + byteOffsetInSample] =
            compressed[inPos++];
          outIdx++;
        }
      } else if (header !== -128) {
        const count = -header + 1;
        const val = compressed[inPos++];
        for (let k = 0; k < count && outIdx < numPixels; k++) {
          out[outIdx * stride + sampleIdx * bytesPerSample + byteOffsetInSample] = val;
          outIdx++;
        }
      }
    }
  }
  return out;
}

async function decodeBrowserJpeg(
  jpegBytes: Uint8Array,
  rows: number,
  columns: number
): Promise<Uint8Array> {
  const copy = new Uint8Array(jpegBytes.byteLength);
  copy.set(jpegBytes);
  const blob = new Blob([copy], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = columns;
  canvas.height = rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not obtain 2D context for JPEG decode');
  }
  ctx.drawImage(bitmap, 0, 0, columns, rows);
  bitmap.close();
  const img = ctx.getImageData(0, 0, columns, rows);
  const gray = new Uint8Array(rows * columns);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    gray[i] = Math.round(0.299 * img.data[p] + 0.587 * img.data[p + 1] + 0.114 * img.data[p + 2]);
  }
  return gray;
}

function convertRawBytesToCalibrated(
  rawBytes: Uint8Array,
  rows: number,
  columns: number,
  bitsAllocated: number,
  bitsStored: number,
  highBit: number,
  pixelRepresentation: number,
  samplesPerPixel: number,
  photometric: string,
  bigEndian: boolean,
  rescaleSlope: number,
  rescaleIntercept: number
): Float32Array {
  const numPixels = rows * columns;
  const out = new Float32Array(numPixels);
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const invert = photometric === 'MONOCHROME1';

  const shiftRight = Math.max(0, highBit + 1 - bitsStored);
  const mask = bitsStored >= 32 ? 0xffffffff : (1 << bitsStored) - 1;
  const signBit = pixelRepresentation === 1 ? 1 << (bitsStored - 1) : 0;
  const signSub = pixelRepresentation === 1 ? 1 << bitsStored : 0;
  const maxVal = (1 << bitsStored) - 1;

  if (samplesPerPixel === 3 && bitsAllocated === 8) {
    for (let i = 0; i < numPixels; i++) {
      const p = i * 3;
      const r = rawBytes[p] ?? 0;
      const g = rawBytes[p + 1] ?? 0;
      const b = rawBytes[p + 2] ?? 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      out[i] = (invert ? 255 - lum : lum) * rescaleSlope + rescaleIntercept;
    }
    return out;
  }

  if (bitsAllocated === 16) {
    const limit = Math.min(numPixels, Math.floor(rawBytes.byteLength / 2));
    for (let i = 0; i < limit; i++) {
      let v = view.getUint16(i * 2, !bigEndian);
      if (shiftRight > 0) v = v >>> shiftRight;
      v = v & mask;
      if (signBit && (v & signBit)) {
        v = v - signSub;
      }
      if (invert) {
        v = maxVal - v;
      }
      out[i] = v * rescaleSlope + rescaleIntercept;
    }
  } else if (bitsAllocated === 8) {
    const limit = Math.min(numPixels, rawBytes.byteLength);
    for (let i = 0; i < limit; i++) {
      let v = rawBytes[i];
      if (shiftRight > 0) v = v >>> shiftRight;
      v = v & mask;
      if (signBit && (v & signBit)) {
        v = v - signSub;
      }
      if (invert) {
        v = maxVal - v;
      }
      out[i] = v * rescaleSlope + rescaleIntercept;
    }
  } else {
    throw new Error(`Unsupported BitsAllocated: ${bitsAllocated}`);
  }

  return out;
}

function getEncapsulatedFrame(
  dataSet: dicomParser.DataSet,
  pixelDataElement: dicomParser.Element,
  frameIndex: number,
  numberOfFrames: number
): Uint8Array {
  const fragments = pixelDataElement.fragments ?? [];
  if (fragments.length === 0) {
    throw new Error('Encapsulated pixel data contains no fragments');
  }
  if (numberOfFrames === 1) {
    return dicomParser.readEncapsulatedPixelDataFromFragments(
      dataSet,
      pixelDataElement,
      0,
      fragments.length
    );
  }
  if (pixelDataElement.basicOffsetTable && pixelDataElement.basicOffsetTable.length > 0) {
    return dicomParser.readEncapsulatedImageFrame(dataSet, pixelDataElement, frameIndex);
  }
  if (fragments.length === numberOfFrames) {
    return dicomParser.readEncapsulatedPixelDataFromFragments(
      dataSet,
      pixelDataElement,
      frameIndex,
      1
    );
  }
  const bot = dicomParser.createJPEGBasicOffsetTable(dataSet, pixelDataElement);
  return dicomParser.readEncapsulatedImageFrame(dataSet, pixelDataElement, frameIndex, bot);
}

/**
 * Parses a single DICOM file buffer and returns one or more ParsedSlice objects
 * (handles multi-frame DICOMs seamlessly). Returns empty array for non-image DICOMs
 * (such as DICOMDIR, Structured Reports, Presentation States).
 */
export async function parseDicomFile(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ParsedSlice[]> {
  const byteArray = new Uint8Array(buffer);
  if (!looksLikeDicom(byteArray)) {
    return [];
  }

  let dataSet: dicomParser.DataSet;
  try {
    dataSet = dicomParser.parseDicom(byteArray, {
      inflater: (buf) => inflateSync(buf),
    });
  } catch {
    // Retry as headerless Implicit VR Little Endian
    try {
      dataSet = dicomParser.parseDicom(byteArray, {
        TransferSyntaxUID: '1.2.840.10008.1.2',
      });
    } catch {
      return [];
    }
  }

  const pixelDataElement = dataSet.elements.x7fe00010;
  if (!pixelDataElement) {
    return [];
  }

  const rows = dataSet.uint16('x00280010') ?? 0;
  const columns = dataSet.uint16('x00280011') ?? 0;
  if (rows <= 0 || columns <= 0) {
    return [];
  }

  const transferSyntaxUid = (dataSet.string('x00020010') ?? '1.2.840.10008.1.2.1').trim();
  const modality = (dataSet.string('x00080060') ?? 'CT').trim().toUpperCase();
  const seriesInstanceUid = (dataSet.string('x0020000e') ?? 'default-series').trim();
  const seriesNumber = dataSet.intString('x00200011') ?? 0;
  const seriesDescription = (dataSet.string('x0008103e') ?? `Series ${seriesNumber || 1}`).trim();
  const imageType = (dataSet.string('x00080008') ?? '').trim().toUpperCase();
  const instanceNumber = dataSet.intString('x00200013') ?? 0;

  const bitsAllocated = dataSet.uint16('x00280100') ?? 16;
  const bitsStored = dataSet.uint16('x00280101') ?? bitsAllocated;
  const highBit = dataSet.uint16('x00280102') ?? bitsStored - 1;
  const pixelRepresentation = dataSet.uint16('x00280103') ?? 0;
  const samplesPerPixel = dataSet.uint16('x00280002') ?? 1;
  const photometric = (dataSet.string('x00280004') ?? 'MONOCHROME2').trim().toUpperCase();
  const numberOfFrames = Math.max(1, dataSet.intString('x00280008') ?? 1);

  const psRaw = parseNumberList(dataSet.string('x00280030'), 2);
  const pixelSpacing: [number, number] = psRaw
    ? [Math.max(1e-4, psRaw[0]), Math.max(1e-4, psRaw[1])]
    : [1.0, 1.0];

  const sliceThickness = Math.max(0.1, parseFirstFloat(dataSet.string('x00180050')) ?? 1.0);
  const spacingBetweenSlices = parseFirstFloat(dataSet.string('x00180088'));
  const sliceLocation = parseFirstFloat(dataSet.string('x00201041'));

  const ippRaw = parseNumberList(dataSet.string('x00200032'), 3);
  const baseIpp: [number, number, number] = ippRaw
    ? [ippRaw[0], ippRaw[1], ippRaw[2]]
    : [0, 0, sliceLocation ?? instanceNumber * (spacingBetweenSlices ?? sliceThickness)];

  const iopRaw = parseNumberList(dataSet.string('x00200037'), 6);
  const iop: [number, number, number, number, number, number] = iopRaw
    ? [iopRaw[0], iopRaw[1], iopRaw[2], iopRaw[3], iopRaw[4], iopRaw[5]]
    : [1, 0, 0, 0, 1, 0];

  const rescaleSlope = parseFirstFloat(dataSet.string('x00281053')) ?? 1.0;
  const rescaleIntercept = parseFirstFloat(dataSet.string('x00281052')) ?? 0.0;
  const windowCenter = parseFirstFloat(dataSet.string('x00281050'));
  const windowWidth = parseFirstFloat(dataSet.string('x00281051'));

  const isBigEndian = transferSyntaxUid === '1.2.840.10008.1.2.2';
  const isEncapsulated = Boolean(pixelDataElement.encapsulatedPixelData);

  // Compute slice normal for multi-frame offset progression
  const nx = iop[1] * iop[5] - iop[2] * iop[4];
  const ny = iop[2] * iop[3] - iop[0] * iop[5];
  const nz = iop[0] * iop[4] - iop[1] * iop[3];
  const frameStep = spacingBetweenSlices ?? sliceThickness;

  const slices: ParsedSlice[] = [];
  const bytesPerPixel = (bitsAllocated > 8 ? 2 : 1) * samplesPerPixel;
  const frameByteSize = rows * columns * bytesPerPixel;

  for (let frameIdx = 0; frameIdx < numberOfFrames; frameIdx++) {
    let pixels: Float32Array;

    if (!isEncapsulated) {
      const start = pixelDataElement.dataOffset + frameIdx * frameByteSize;
      const end = Math.min(dataSet.byteArray.byteLength, start + frameByteSize);
      const rawFrame = dataSet.byteArray.subarray(start, end);
      pixels = convertRawBytesToCalibrated(
        rawFrame,
        rows,
        columns,
        bitsAllocated,
        bitsStored,
        highBit,
        pixelRepresentation,
        samplesPerPixel,
        photometric,
        isBigEndian,
        rescaleSlope,
        rescaleIntercept
      );
    } else {
      const frameBytes = getEncapsulatedFrame(dataSet, pixelDataElement, frameIdx, numberOfFrames);

      if (transferSyntaxUid === '1.2.840.10008.1.2.5') {
        const rawFrame = decodeRleFrame(frameBytes, rows, columns, bitsAllocated, samplesPerPixel);
        pixels = convertRawBytesToCalibrated(
          rawFrame,
          rows,
          columns,
          bitsAllocated,
          bitsStored,
          highBit,
          pixelRepresentation,
          samplesPerPixel,
          photometric,
          false,
          rescaleSlope,
          rescaleIntercept
        );
      } else if (
        transferSyntaxUid === '1.2.840.10008.1.2.4.57' ||
        transferSyntaxUid === '1.2.840.10008.1.2.4.70'
      ) {
        const DecoderCtor =
          jpegLosslessNs.Decoder ??
          jpegLosslessNs.lossless?.Decoder ??
          jpegLosslessNs.default?.lossless?.Decoder ??
          jpegLosslessNs.default?.Decoder;
        if (!DecoderCtor) {
          throw new Error('JPEG Lossless decoder unavailable in bundle');
        }
        const decoder = new DecoderCtor();
        const aligned = new Uint8Array(frameBytes.byteLength);
        aligned.set(frameBytes);
        const decodedBuf = decoder.decompress(aligned.buffer, 0, aligned.byteLength);
        const decodedBytes = new Uint8Array(decodedBuf);
        pixels = convertRawBytesToCalibrated(
          decodedBytes,
          rows,
          columns,
          bitsAllocated,
          bitsStored,
          highBit,
          pixelRepresentation,
          samplesPerPixel,
          photometric,
          false,
          rescaleSlope,
          rescaleIntercept
        );
      } else if (
        transferSyntaxUid === '1.2.840.10008.1.2.4.90' ||
        transferSyntaxUid === '1.2.840.10008.1.2.4.91'
      ) {
        const openjpeg = await getOpenJpeg();
        const j2k = new openjpeg.J2KDecoder();
        try {
          const enc = j2k.getEncodedBuffer(frameBytes.byteLength);
          enc.set(frameBytes);
          j2k.decode();
          const info = j2k.getFrameInfo();
          const decodedView = j2k.getDecodedBuffer();
          const copy = new Uint8Array(decodedView.byteLength);
          copy.set(decodedView);
          const outBits = info.bitsPerSample > 8 ? 16 : 8;
          pixels = convertRawBytesToCalibrated(
            copy,
            info.height || rows,
            info.width || columns,
            outBits,
            info.bitsPerSample || bitsStored,
            (info.bitsPerSample || bitsStored) - 1,
            info.isSigned ? 1 : pixelRepresentation,
            info.componentCount || samplesPerPixel,
            photometric,
            false,
            rescaleSlope,
            rescaleIntercept
          );
        } finally {
          j2k.delete();
        }
      } else if (
        transferSyntaxUid === '1.2.840.10008.1.2.4.50' ||
        transferSyntaxUid === '1.2.840.10008.1.2.4.51'
      ) {
        const gray = await decodeBrowserJpeg(frameBytes, rows, columns);
        pixels = convertRawBytesToCalibrated(
          gray,
          rows,
          columns,
          8,
          8,
          7,
          0,
          1,
          photometric,
          false,
          rescaleSlope,
          rescaleIntercept
        );
      } else {
        throw new Error(
          `Unsupported DICOM compression: ${transferSyntaxName(transferSyntaxUid)}`
        );
      }
    }

    const ipp: [number, number, number] =
      numberOfFrames > 1
        ? [
            baseIpp[0] + nx * frameIdx * frameStep,
            baseIpp[1] + ny * frameIdx * frameStep,
            baseIpp[2] + nz * frameIdx * frameStep,
          ]
        : baseIpp;

    slices.push({
      fileName,
      transferSyntaxUid,
      modality,
      seriesInstanceUid,
      seriesNumber,
      seriesDescription,
      imageType,
      instanceNumber: numberOfFrames > 1 ? frameIdx + 1 : instanceNumber,
      rows,
      columns,
      pixelSpacing,
      sliceThickness,
      spacingBetweenSlices,
      sliceLocation,
      imagePositionPatient: ipp,
      imageOrientationPatient: iop,
      rescaleSlope,
      rescaleIntercept,
      windowCenter,
      windowWidth,
      bitsAllocated,
      bitsStored,
      pixels,
    });
  }

  return slices;
}
