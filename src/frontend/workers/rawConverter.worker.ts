import { expose, transfer } from 'comlink';

import { extractRawPreviewFast, extractRawPreviewWithExifTool } from 'common/raw-preview';

const MAX_EXIFTOOL_CONCURRENCY = 2;
let activeExifToolJobs = 0;
const exifToolWaiters: Array<() => void> = [];

async function withExifToolSlot<T>(fn: () => Promise<T>): Promise<T> {
  while (activeExifToolJobs >= MAX_EXIFTOOL_CONCURRENCY) {
    await new Promise<void>((resolve) => exifToolWaiters.push(resolve));
  }
  activeExifToolJobs++;
  try {
    return await fn();
  } finally {
    activeExifToolJobs--;
    const next = exifToolWaiters.shift();
    next?.();
  }
}

export class RawConverterWorker {
  /**
   * Extracts the embedded JPEG preview of a Camera RAW file without blocking the UI thread.
   * Tier 1: fast in-process byte-range read. Tier 2: rate-limited ExifTool fallback.
   */
  async extractPreview(
    filePath: string,
    exifToolPath?: string,
  ): Promise<{ data: ArrayBuffer; type: string } | undefined> {
    let jpeg = await extractRawPreviewFast(filePath);
    if (jpeg === undefined && exifToolPath !== undefined) {
      jpeg = await withExifToolSlot(() => extractRawPreviewWithExifTool(filePath, exifToolPath));
    }
    if (jpeg === undefined) {
      return undefined;
    }
    const copy = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
    return transfer({ data: copy, type: 'image/jpeg' }, [copy]);
  }
}

expose(RawConverterWorker);
