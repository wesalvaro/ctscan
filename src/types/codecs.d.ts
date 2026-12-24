declare module 'dicom-parser' {
  export interface Element {
    tag: string;
    vr?: string;
    dataOffset: number;
    length: number;
    encapsulatedPixelData?: boolean;
    basicOffsetTable?: number[];
    fragments?: Array<{ offset: number; position: number; length: number }>;
    items?: Array<{ dataSet?: DataSet }>;
  }

  export interface DataSet {
    byteArray: Uint8Array;
    elements: Record<string, Element>;
    string(tag: string, index?: number): string | undefined;
    uint16(tag: string, index?: number): number | undefined;
    int16(tag: string, index?: number): number | undefined;
    uint32(tag: string, index?: number): number | undefined;
    int32(tag: string, index?: number): number | undefined;
    floatString(tag: string, index?: number): number | undefined;
    intString(tag: string, index?: number): number | undefined;
  }

  export function parseDicom(
    byteArray: Uint8Array,
    options?: {
      TransferSyntaxUID?: string;
      untilTag?: string;
      inflater?: (buffer: Uint8Array) => Uint8Array;
    }
  ): DataSet;

  export function readEncapsulatedImageFrame(
    dataSet: DataSet,
    pixelDataElement: Element,
    frameIndex: number,
    basicOffsetTable?: number[],
    fragments?: Array<{ offset: number; position: number; length: number }>
  ): Uint8Array;

  export function readEncapsulatedPixelDataFromFragments(
    dataSet: DataSet,
    pixelDataElement: Element,
    startFragmentIndex: number,
    numFragments?: number,
    fragments?: Array<{ offset: number; position: number; length: number }>
  ): Uint8Array;

  export function createJPEGBasicOffsetTable(
    dataSet: DataSet,
    pixelDataElement: Element,
    fragments?: Array<{ offset: number; position: number; length: number }>
  ): number[];
}

declare module 'jpeg-lossless-decoder-js' {
  export interface LosslessDecoder {
    decompress(
      buffer: ArrayBuffer,
      byteOffset?: number,
      length?: number
    ): ArrayBuffer;
  }
  export type DecoderConstructor = new () => LosslessDecoder;
  export const Decoder: DecoderConstructor | undefined;
  export const lossless: { Decoder?: DecoderConstructor } | undefined;
  const jpeg: {
    Decoder?: DecoderConstructor;
    lossless?: { Decoder?: DecoderConstructor };
  };
  export default jpeg;
}

declare module '@cornerstonejs/codec-openjpeg/dist/openjpegwasm_decode.js' {
  interface FrameInfo {
    width: number;
    height: number;
    bitsPerSample: number;
    componentCount: number;
    isSigned: boolean;
  }
  interface J2KDecoder {
    getEncodedBuffer(size: number): Uint8Array;
    getDecodedBuffer(): Uint8Array;
    decode(): void;
    getFrameInfo(): FrameInfo;
    delete(): void;
  }
  interface OpenJPEGModule {
    J2KDecoder: new () => J2KDecoder;
  }
  function OpenJPEGWASM(options?: { wasmBinary?: Uint8Array }): Promise<OpenJPEGModule>;
  export default OpenJPEGWASM;
}

/** Injected at build time by scripts/build.mjs (base64 encoded openjpegwasm_decode.wasm) */
declare const __OPENJPEG_WASM_B64__: string;

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

interface LaunchParams {
  readonly files: ReadonlyArray<{ getFile(): Promise<File> }>;
}

interface LaunchQueue {
  setConsumer(consumer: (launchParams: LaunchParams) => void): void;
}

interface Window {
  launchQueue?: LaunchQueue;
}
