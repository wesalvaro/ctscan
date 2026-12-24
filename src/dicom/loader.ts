import { unzipSync } from 'fflate';
import { parseDicomFile, type ParsedSlice } from './parser';
import { groupSlicesIntoSeries, type SeriesSummary } from './volume';

export interface LoadProgress {
  phase: 'scanning' | 'unzipping' | 'parsing' | 'building';
  processed: number;
  total: number;
  message: string;
}

export interface LoadResult {
  series: SeriesSummary[];
  totalFilesScanned: number;
  parsedSliceCount: number;
  skippedCount: number;
  errors: string[];
}

interface NamedBytes {
  name: string;
  getBuffer: () => Promise<ArrayBuffer>;
}

const SKIP_EXTENSIONS = new Set([
  '.ds_store',
  '.txt',
  '.md',
  '.pdf',
  '.html',
  '.htm',
  '.xml',
  '.json',
  '.js',
  '.css',
  '.exe',
  '.dll',
  '.bat',
  '.sh',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.svg',
  '.ico',
  '.ini',
  '.inf',
]);

function shouldSkipFileName(name: string): boolean {
  const base = name.split('/').pop()?.toLowerCase() ?? '';
  if (!base || base.startsWith('.') || base === 'dicomdir' || base === 'thumbs.db') {
    return true;
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = base.slice(dotIdx);
    if (SKIP_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Recursively collect all files from a DragEvent's DataTransferItemList,
 * properly looping FileSystemDirectoryReader.readEntries() until empty
 * (Chromium caps each call to 100 entries).
 */
export async function collectFilesFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<File[]> {
  const files: File[] = [];
  const items = Array.from(dataTransfer.items ?? []);

  const entries: FileSystemEntry[] = [];
  for (const item of items) {
    const webkitEntry =
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (webkitEntry) {
      entries.push(webkitEntry);
    } else if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }

  async function walkEntry(entry: FileSystemEntry): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File | null>((resolve) => {
        fileEntry.file(
          (f) => resolve(f),
          () => resolve(null)
        );
      });
      if (file) files.push(file);
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      // Must loop readEntries until an empty array is returned
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve) => {
          reader.readEntries(
            (res) => resolve(res),
            () => resolve([])
          );
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          await walkEntry(child);
        }
      }
    }
  }

  for (const entry of entries) {
    await walkEntry(entry);
  }

  // Fallback if webkitGetAsEntry was unsupported
  if (files.length === 0 && dataTransfer.files.length > 0) {
    files.push(...Array.from(dataTransfer.files));
  }

  return files;
}

/**
 * Ingests any mix of .dcm files, extensionless DICOM files, and .zip archives,
 * parses them in non-blocking batches, and groups them into 3D SeriesSummary objects.
 */
export async function loadDicomFiles(
  files: File[],
  onProgress?: (p: LoadProgress) => void
): Promise<LoadResult> {
  const candidates: NamedBytes[] = [];
  const errors: string[] = [];

  onProgress?.({
    phase: 'scanning',
    processed: 0,
    total: files.length,
    message: `Scanning ${files.length} file${files.length === 1 ? '' : 's'}…`,
  });

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      onProgress?.({
        phase: 'unzipping',
        processed: i,
        total: files.length,
        message: `Extracting ${f.name}…`,
      });
      await yieldToUi();
      try {
        const ab = await f.arrayBuffer();
        const unzipped = unzipSync(new Uint8Array(ab));
        for (const [innerPath, bytes] of Object.entries(unzipped)) {
          if (innerPath.endsWith('/') || shouldSkipFileName(innerPath) || bytes.byteLength < 132) {
            continue;
          }
          const copy = bytes;
          candidates.push({
            name: innerPath,
            getBuffer: async () => {
              const out = new ArrayBuffer(copy.byteLength);
              new Uint8Array(out).set(copy);
              return out;
            },
          });
        }
      } catch (err) {
        errors.push(`Could not unzip ${f.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (!shouldSkipFileName(f.name) && f.size >= 132) {
      candidates.push({
        name: f.name,
        getBuffer: () => f.arrayBuffer(),
      });
    }
  }

  const allSlices: ParsedSlice[] = [];
  let skippedCount = 0;
  const total = candidates.length;
  const BATCH_SIZE = 12;

  for (let i = 0; i < total; i++) {
    const item = candidates[i];
    try {
      const buf = await item.getBuffer();
      const parsed = await parseDicomFile(buf, item.name);
      if (parsed.length > 0) {
        allSlices.push(...parsed);
      } else {
        skippedCount++;
      }
    } catch (err) {
      skippedCount++;
      const msg = err instanceof Error ? err.message : String(err);
      if (errors.length < 5 && !errors.includes(msg)) {
        errors.push(`${item.name}: ${msg}`);
      }
    }

    if ((i + 1) % BATCH_SIZE === 0 || i + 1 === total) {
      onProgress?.({
        phase: 'parsing',
        processed: i + 1,
        total,
        message: `Parsing DICOM images (${i + 1} / ${total})…`,
      });
      await yieldToUi();
    }
  }

  onProgress?.({
    phase: 'building',
    processed: total,
    total,
    message: 'Assembling 3D volume geometry…',
  });
  await yieldToUi();

  const series = groupSlicesIntoSeries(allSlices);
  return {
    series,
    totalFilesScanned: files.length,
    parsedSliceCount: allSlices.length,
    skippedCount,
    errors,
  };
}
