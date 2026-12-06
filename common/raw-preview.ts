/**
 * Pure, strictly read-only Camera RAW embedded JPEG preview extractor.
 *
 * Zero DOM, zero MobX, zero `__dirname` dependencies — safe in both Renderer and Web Workers.
 *
 * Strategy:
 *  - Tier 1 (in-process byte-range reads, ~2-5 ms): parses container headers (TIFF/IFD for
 *    CR2/ARW/NEF/NRW/DNG/ORF/PEF/SRW/RW2, ISO-BMFF boxes for CR3, fixed header for Fuji RAF)
 *    and reads ONLY the embedded JPEG preview slice — never loads the 40-100 MB RAW sensor body.
 *  - Lossless EXIF Orientation injection (~0.05 ms): if the outer RAW IFD0 carries Orientation 2..8
 *    and the extracted JPEG lacks an APP1 Orientation tag, injects a minimal 40-byte APP1 EXIF
 *    segment right after `FF D8` so ImageDecoder, createImageBitmap, and <img> all auto-rotate.
 *  - Tier 2 (centralized ExifTool fallback): invokes `exifToolPath` passed explicitly from the
 *    renderer (`-b -PreviewImage` -> `-b -JpgFromRaw` -> `-b -ThumbnailImage`).
 */

import { execFile } from 'child_process';
import * as fs from 'fs';

export const RAW_NO_EMBEDDED_PREVIEW_ERROR = 'RAW file has no embedded preview';

const MAX_HEADER_READ = 256 * 1024;
const PROBE_READ_SIZE = 128 * 1024;
const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const MAX_CR3_BOXES = 512;
const EXIFTOOL_TIMEOUT_MS = 15_000;
const MAX_IFD_DEPTH = 6;
const MAX_IFD_ENTRIES = 256;

interface JpegCandidate {
  offset: number;
  length: number;
}

/**
 * Reads JPEG pixel dimensions from SOF0/SOF1/SOF2 markers (pure header scan, ~0.01 ms).
 * Used both to verify preview size and to avoid redundant double-decodes in `screensaverImage.worker`.
 */
export function readJpegDimensions(
  jpeg: Uint8Array,
): { width: number; height: number } | undefined {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return undefined;
  }
  let pos = 2;
  const limit = Math.min(jpeg.length - 9, 128 * 1024);
  while (pos < limit) {
    if (jpeg[pos] !== 0xff) {
      return undefined;
    }
    while (pos < limit && jpeg[pos] === 0xff) {
      pos++;
    }
    const marker = jpeg[pos++];
    // Standalone markers without length
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (marker === 0xda) {
      // Start of Scan — no SOF after this
      return undefined;
    }
    if (pos + 2 > jpeg.length) {
      return undefined;
    }
    const segLen = (jpeg[pos] << 8) | jpeg[pos + 1];
    if (segLen < 2 || pos + segLen > jpeg.length) {
      return undefined;
    }
    // Only browser-decodable JPEG SOF markers: SOF0 (0xC0 Baseline), SOF1 (0xC1 Extended), SOF2 (0xC2 Progressive).
    // Explicitly reject SOF3 (0xC3 Lossless JPEG), which Canon CR2/DNG use for 14-bit RAW sensor strips!
    if (marker >= 0xc0 && marker <= 0xc2 && segLen >= 7) {
      const height = (jpeg[pos + 3] << 8) | jpeg[pos + 4];
      const width = (jpeg[pos + 5] << 8) | jpeg[pos + 6];
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
    if (marker === 0xc3) {
      return undefined;
    }
    pos += segLen;
  }
  return undefined;
}

/**
 * Checks if a JPEG already carries an EXIF Orientation tag (1..8) in an APP1 segment.
 */
export function readJpegExifOrientation(jpeg: Uint8Array): number | undefined {
  if (jpeg.length < 16 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return undefined;
  }
  let pos = 2;
  const limit = Math.min(jpeg.length - 4, 128 * 1024);
  while (pos < limit) {
    if (jpeg[pos] !== 0xff) {
      break;
    }
    while (pos < limit && jpeg[pos] === 0xff) {
      pos++;
    }
    if (pos >= jpeg.length) {
      break;
    }
    const marker = jpeg[pos++];
    if (marker === 0xda || marker === 0xd9) {
      break;
    }
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (pos + 2 > jpeg.length) {
      break;
    }
    const segLen = (jpeg[pos] << 8) | jpeg[pos + 1];
    if (segLen < 2 || pos + segLen > jpeg.length) {
      break;
    }
    // APP1 with "Exif\0\0"
    if (
      marker === 0xe1 &&
      segLen >= 16 &&
      jpeg[pos + 2] === 0x45 &&
      jpeg[pos + 3] === 0x78 &&
      jpeg[pos + 4] === 0x69 &&
      jpeg[pos + 5] === 0x66 &&
      jpeg[pos + 6] === 0x00 &&
      jpeg[pos + 7] === 0x00
    ) {
      const tiffStart = pos + 8;
      const tiffEnd = pos + segLen;
      const le = jpeg[tiffStart] === 0x49 && jpeg[tiffStart + 1] === 0x49;
      const be = jpeg[tiffStart] === 0x4d && jpeg[tiffStart + 1] === 0x4d;
      if (le || be) {
        const view = new DataView(jpeg.buffer, jpeg.byteOffset + tiffStart, tiffEnd - tiffStart);
        const ifdOffset = view.getUint32(4, le);
        if (ifdOffset + 2 <= view.byteLength) {
          const count = Math.min(view.getUint16(ifdOffset, le), 128);
          for (let i = 0; i < count; i++) {
            const entry = ifdOffset + 2 + i * 12;
            if (entry + 12 > view.byteLength) {
              break;
            }
            if (view.getUint16(entry, le) === 0x0112) {
              const val = view.getUint16(entry + 8, le);
              return val >= 1 && val <= 8 ? val : undefined;
            }
          }
        }
      }
    }
    pos += segLen;
  }
  return undefined;
}

/**
 * Losslessly injects a minimal 36-byte APP1 EXIF Orientation segment after `FF D8` (or after
 * a leading APP0 JFIF segment) when the outer RAW IFD0 specifies Orientation 2..8 and the
 * extracted JPEG does not already carry an EXIF Orientation tag.
 */
export function injectExifOrientation(jpeg: Uint8Array, orientation?: number): Uint8Array {
  if (
    orientation === undefined ||
    orientation < 2 ||
    orientation > 8 ||
    jpeg.length < 4 ||
    jpeg[0] !== 0xff ||
    jpeg[1] !== 0xd8
  ) {
    return jpeg;
  }
  const existing = readJpegExifOrientation(jpeg);
  if (existing !== undefined) {
    return jpeg;
  }

  // Minimal APP1 EXIF segment (36 bytes total):
  // FF E1 | 00 22 (len=34) | "Exif\0\0" (6) | "II" 2A 00 08 00 00 00 (8) |
  // IFD0: count=1 (2) | tag=0x0112 type=3(SHORT) count=1 value=orientation (12) | nextIFD=0 (4)
  const app1 = new Uint8Array([
    0xff,
    0xe1,
    0x00,
    0x22,
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00,
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);

  let insertPos = 2;
  if (jpeg.length >= 6 && jpeg[2] === 0xff && jpeg[3] === 0xe0) {
    const app0Len = (jpeg[4] << 8) | jpeg[5];
    if (app0Len >= 2 && 4 + app0Len <= jpeg.length) {
      insertPos = 4 + app0Len;
    }
  }

  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, insertPos), 0);
  out.set(app1, insertPos);
  out.set(jpeg.subarray(insertPos), insertPos + app1.length);
  return out;
}

/** Reads an exact byte slice from an open read-only FileHandle */
async function readSlice(
  handle: fs.promises.FileHandle,
  offset: number,
  length: number,
): Promise<Uint8Array> {
  if (length <= 0 || length > MAX_PREVIEW_BYTES) {
    return new Uint8Array(0);
  }
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(buf, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead <= 0) {
      break;
    }
    totalRead += bytesRead;
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, totalRead);
}

/**
 * Parses a TIFF/IFD container header (CR2, ARW, NEF, NRW, DNG, ORF, PEF, SRW, RW2)
 * to find embedded JPEG preview candidates and the outer IFD0 Orientation tag.
 */
export function parseTiffPreviewCandidates(
  header: Uint8Array,
  fileSize: number,
): { candidates: JpegCandidate[]; orientation?: number } {
  const candidates: JpegCandidate[] = [];
  if (header.length < 16) {
    return { candidates };
  }
  const le = header[0] === 0x49 && header[1] === 0x49;
  const be = header[0] === 0x4d && header[1] === 0x4d;
  if (!le && !be) {
    return { candidates };
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const magic = view.getUint16(2, le);
  // Standard TIFF (42), Olympus ORF (0x4F52 / 0x5352), Panasonic RW2 (0x0055)
  if (magic !== 42 && magic !== 0x4f52 && magic !== 0x5352 && magic !== 0x0055) {
    return { candidates };
  }

  let orientation: number | undefined;
  const visited = new Set<number>();

  const readUintValue = (entryOffset: number, type: number, count: number): number[] => {
    const out: number[] = [];
    const valueOffset = entryOffset + 8;
    const typeSize = type === 3 ? 2 : type === 4 || type === 13 ? 4 : 0;
    if (typeSize === 0 || count <= 0 || count > 16) {
      return out;
    }
    const byteLen = count * typeSize;
    let dataPos = valueOffset;
    if (byteLen > 4) {
      dataPos = view.getUint32(valueOffset, le);
    }
    if (dataPos + byteLen > view.byteLength) {
      return out;
    }
    for (let i = 0; i < count; i++) {
      out.push(
        typeSize === 2 ? view.getUint16(dataPos + i * 2, le) : view.getUint32(dataPos + i * 4, le),
      );
    }
    return out;
  };

  const walkIfd = (ifdOffset: number, depth: number, isIfd0: boolean): void => {
    if (
      depth > MAX_IFD_DEPTH ||
      ifdOffset === 0 ||
      ifdOffset + 2 > view.byteLength ||
      visited.has(ifdOffset)
    ) {
      return;
    }
    visited.add(ifdOffset);

    const numEntries = Math.min(view.getUint16(ifdOffset, le), MAX_IFD_ENTRIES);
    let compression: number | undefined;
    let stripOffset: number | undefined;
    let stripByteCount: number | undefined;
    let jpegOffset: number | undefined;
    let jpegLength: number | undefined;
    const subIfds: number[] = [];

    for (let i = 0; i < numEntries; i++) {
      const entry = ifdOffset + 2 + i * 12;
      if (entry + 12 > view.byteLength) {
        break;
      }
      const tag = view.getUint16(entry, le);
      const type = view.getUint16(entry + 2, le);
      const count = view.getUint32(entry + 4, le);

      switch (tag) {
        case 0x0103: {
          // Compression (6 = old JPEG, 7 = JPEG)
          const vals = readUintValue(entry, type, 1);
          compression = vals[0];
          break;
        }
        case 0x0112: {
          // Orientation
          if (isIfd0 && orientation === undefined) {
            const vals = readUintValue(entry, type, 1);
            if (vals[0] !== undefined && vals[0] >= 1 && vals[0] <= 8) {
              orientation = vals[0];
            }
          }
          break;
        }
        case 0x0111: {
          // StripOffsets (single-strip JPEG previews, e.g. CR2 IFD0)
          if (count === 1) {
            stripOffset = readUintValue(entry, type, 1)[0];
          }
          break;
        }
        case 0x0117: {
          // StripByteCounts
          if (count === 1) {
            stripByteCount = readUintValue(entry, type, 1)[0];
          }
          break;
        }
        case 0x0201: {
          // JPEGInterchangeFormat (PreviewImageStart / JpgFromRawStart)
          jpegOffset = readUintValue(entry, type, 1)[0];
          break;
        }
        case 0x0202: {
          // JPEGInterchangeFormatLength
          jpegLength = readUintValue(entry, type, 1)[0];
          break;
        }
        case 0x014a: {
          // SubIFDs (NEF, ARW, DNG store full preview in SubIFDs)
          subIfds.push(...readUintValue(entry, type, count));
          break;
        }
        case 0x8769: {
          // ExifIFD
          subIfds.push(...readUintValue(entry, type, 1));
          break;
        }
        case 0x002e: {
          // Panasonic RW2 JpgFromRaw (embedded inline as UNDEFINED tag)
          if (count > 8192) {
            const dataOffset = view.getUint32(entry + 8, le);
            if (dataOffset > 0 && dataOffset + count <= fileSize) {
              candidates.push({ offset: dataOffset, length: count });
            }
          }
          break;
        }
      }
    }

    if (
      jpegOffset !== undefined &&
      jpegLength !== undefined &&
      jpegLength > 1024 &&
      jpegOffset + jpegLength <= fileSize
    ) {
      candidates.push({ offset: jpegOffset, length: jpegLength });
    }
    if (
      (compression === 6 || compression === 7) &&
      stripOffset !== undefined &&
      stripByteCount !== undefined &&
      stripByteCount > 1024 &&
      stripOffset + stripByteCount <= fileSize
    ) {
      candidates.push({ offset: stripOffset, length: stripByteCount });
    }

    for (const sub of subIfds) {
      walkIfd(sub, depth + 1, false);
    }

    // Follow chained IFDs (IFD0 -> IFD1 -> IFD2 ...)
    const nextPos = ifdOffset + 2 + numEntries * 12;
    if (nextPos + 4 <= view.byteLength) {
      const nextIfd = view.getUint32(nextPos, le);
      if (nextIfd > 0) {
        walkIfd(nextIfd, depth + 1, false);
      }
    }
  };

  const firstIfd = view.getUint32(4, le);
  walkIfd(firstIfd, 0, true);
  return { candidates, orientation };
}

/**
 * Parses a Fuji `.RAF` fixed header (bytes 0x54..0x5B hold big-endian embedded JPEG offset & length).
 */
export function parseRafPreviewCandidate(
  header: Uint8Array,
  fileSize: number,
): JpegCandidate | undefined {
  if (header.length < 0x60) {
    return undefined;
  }
  // Magic: "FUJIFILMCCD-RAW "
  const magic = String.fromCharCode(...header.subarray(0, 15));
  if (magic !== 'FUJIFILMCCD-RAW') {
    return undefined;
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const offset = view.getUint32(0x54, false);
  const length = view.getUint32(0x58, false);
  if (offset > 0 && length > 1024 && offset + length <= fileSize) {
    return { offset, length };
  }
  return undefined;
}

/**
 * Parses Canon `.CR3` ISO-BMFF boxes to locate the `PRVW` (full-size preview) JPEG slice
 * and the `CMT1` IFD0 EXIF Orientation inside `moov` -> `uuid`.
 */
async function extractCr3Preview(
  handle: fs.promises.FileHandle,
  fileSize: number,
): Promise<Uint8Array | undefined> {
  const headerBuf = await readSlice(handle, 0, Math.min(fileSize, MAX_HEADER_READ));
  if (headerBuf.length < 24) {
    return undefined;
  }
  // Check ISO-BMFF ftyp box with 'crx ' major brand
  const boxType = String.fromCharCode(headerBuf[4], headerBuf[5], headerBuf[6], headerBuf[7]);
  const brand = String.fromCharCode(headerBuf[8], headerBuf[9], headerBuf[10], headerBuf[11]);
  if (boxType !== 'ftyp' || brand !== 'crx ') {
    return undefined;
  }

  const headerView = new DataView(headerBuf.buffer, headerBuf.byteOffset, headerBuf.byteLength);
  const readBoxHeader = async (
    boxPos: number,
  ): Promise<{ size: number; type: string; headerLen: number } | undefined> => {
    if (boxPos + 8 > fileSize) {
      return undefined;
    }
    let size = 0;
    let type = '';
    let headerLen = 8;

    if (boxPos + 16 <= headerBuf.length) {
      size = headerView.getUint32(boxPos, false);
      type = String.fromCharCode(
        headerBuf[boxPos + 4],
        headerBuf[boxPos + 5],
        headerBuf[boxPos + 6],
        headerBuf[boxPos + 7],
      );
      if (size === 1) {
        size =
          headerView.getUint32(boxPos + 8, false) * 0x100000000 +
          headerView.getUint32(boxPos + 12, false);
        headerLen = 16;
      }
    } else {
      const boxHead = await readSlice(handle, boxPos, 16);
      if (boxHead.length < 8) {
        return undefined;
      }
      const bv = new DataView(boxHead.buffer, boxHead.byteOffset, boxHead.byteLength);
      size = bv.getUint32(0, false);
      type = String.fromCharCode(boxHead[4], boxHead[5], boxHead[6], boxHead[7]);
      if (size === 1 && boxHead.length >= 16) {
        size = bv.getUint32(8, false) * 0x100000000 + bv.getUint32(12, false);
        headerLen = 16;
      }
    }

    if (size < headerLen) {
      return undefined;
    }
    return { size, type, headerLen };
  };

  let orientation: number | undefined;
  let previewJpeg: Uint8Array | undefined;
  let boxesVisited = 0;

  // Walk top-level boxes looking for moov (CMT1 orientation) and UUID box containing PRVW
  let pos = 0;
  while (pos + 8 <= fileSize && boxesVisited < MAX_CR3_BOXES) {
    boxesVisited++;
    const box = await readBoxHeader(pos);
    if (box === undefined) {
      break;
    }
    const { size, type, headerLen } = box;

    if (type === 'moov' && orientation === undefined) {
      const moovEnd = Math.min(pos + size, fileSize);
      let childPos = pos + headerLen;
      while (childPos + 8 <= moovEnd && boxesVisited < MAX_CR3_BOXES && orientation === undefined) {
        boxesVisited++;
        const child = await readBoxHeader(childPos);
        if (child === undefined) {
          break;
        }
        if (child.type === 'uuid' && child.size > child.headerLen + 16) {
          const uuidEnd = Math.min(childPos + child.size, moovEnd);
          let subPos = childPos + child.headerLen + 16;
          while (subPos + 8 <= uuidEnd && boxesVisited < MAX_CR3_BOXES) {
            boxesVisited++;
            const sub = await readBoxHeader(subPos);
            if (sub === undefined) {
              break;
            }
            if (sub.type === 'CMT1' && sub.size > sub.headerLen + 16) {
              const cmt1Len = Math.min(sub.size - sub.headerLen, 64 * 1024);
              const cmt1Offset = subPos + sub.headerLen;
              const cmt1Buf =
                cmt1Offset + cmt1Len <= headerBuf.length
                  ? headerBuf.subarray(cmt1Offset, cmt1Offset + cmt1Len)
                  : await readSlice(handle, cmt1Offset, cmt1Len);
              orientation = parseTiffPreviewCandidates(cmt1Buf, cmt1Buf.length).orientation;
              break;
            }
            subPos += sub.size;
          }
        }
        childPos += child.size;
      }
    }

    // Canon PRVW UUID box (eaf42b5e-1c98-4b88-b9fb-b7dc406e4d16) starts right after moov
    if (type === 'uuid' && previewJpeg === undefined && size > 64) {
      const uuidHead = await readSlice(handle, pos + headerLen, 64);
      // Locate 'PRVW' sub-box inside UUID payload (handles both 0-byte and 8-byte UUID sub-header padding)
      let prvwIdx = -1;
      for (let i = 16; i + 20 <= uuidHead.length; i++) {
        if (
          uuidHead[i] === 0x50 &&
          uuidHead[i + 1] === 0x52 &&
          uuidHead[i + 2] === 0x56 &&
          uuidHead[i + 3] === 0x57
        ) {
          prvwIdx = i;
          break;
        }
      }
      if (prvwIdx !== -1) {
        const uv = new DataView(uuidHead.buffer, uuidHead.byteOffset, uuidHead.byteLength);
        const jpegLen = uv.getUint32(prvwIdx + 16, false);
        const jpegOffset = pos + headerLen + prvwIdx + 20;
        if (jpegLen > 1024 && jpegLen <= MAX_PREVIEW_BYTES && jpegOffset + jpegLen <= fileSize) {
          const jpeg = await readSlice(handle, jpegOffset, jpegLen);
          if (jpeg.length >= 2 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
            previewJpeg = jpeg;
          }
        }
      }
    }

    if (previewJpeg !== undefined && orientation !== undefined) {
      break;
    }

    pos += size;
  }

  return previewJpeg !== undefined ? injectExifOrientation(previewJpeg, orientation) : undefined;
}

/**
 * Tier 1: Fast in-process byte-range extraction of the largest embedded JPEG preview
 * from a Camera RAW file, with lossless EXIF Orientation injection.
 * Returns `undefined` if no valid embedded JPEG preview could be located.
 */
export async function extractRawPreviewFast(filePath: string): Promise<Uint8Array | undefined> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const stat = await handle.stat();
    const fileSize = stat.size;
    if (fileSize < 64) {
      return undefined;
    }

    const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'cr3') {
      return await extractCr3Preview(handle, fileSize);
    }

    const header = await readSlice(handle, 0, Math.min(fileSize, MAX_HEADER_READ));

    if (ext === 'raf') {
      const rafCand = parseRafPreviewCandidate(header, fileSize);
      if (rafCand !== undefined) {
        const jpeg = await readSlice(handle, rafCand.offset, rafCand.length);
        if (jpeg.length >= 2 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
          return jpeg;
        }
      }
      return undefined;
    }

    const { candidates, orientation } = parseTiffPreviewCandidates(header, fileSize);
    if (candidates.length === 0) {
      return undefined;
    }

    // Sort largest byte length first so full-res PreviewImage / JpgFromRaw wins over 160x120 ThumbnailImage
    candidates.sort((a, b) => b.length - a.length);

    for (const cand of candidates) {
      if (cand.length > MAX_PREVIEW_BYTES) {
        continue;
      }
      // Probe only the first 128 KB first to verify SOI + browser-decodable SOF0/1/2 (skips 17 MB SOF3 lossless RAW strips instantly!)
      const probeLen = Math.min(cand.length, PROBE_READ_SIZE);
      const probe = await readSlice(handle, cand.offset, probeLen);
      const dims = readJpegDimensions(probe);
      if (dims === undefined || Math.max(dims.width, dims.height) < 320) {
        continue;
      }
      const jpeg =
        probeLen === cand.length ? probe : await readSlice(handle, cand.offset, cand.length);
      return injectExifOrientation(jpeg, orientation);
    }

    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Tier 2 fallback: invokes bundled ExifTool directly with `-b` to extract the embedded JPEG
 * preview, and injects EXIF Orientation if the extracted JPEG lacks one.
 * Callers should serialize/rate-limit this (e.g. concurrency <= 2) from a central
 * queue initialized with `exifToolPath` from the renderer (never using `__dirname` in a worker).
 */
export async function extractRawPreviewWithExifTool(
  filePath: string,
  exifToolPath: string,
): Promise<Uint8Array | undefined> {
  const tags = ['-PreviewImage', '-JpgFromRaw', '-ThumbnailImage'];
  for (const tag of tags) {
    try {
      const stdout = await new Promise<Buffer>((resolve, reject) => {
        execFile(
          exifToolPath,
          ['-charset', 'filename=utf8', '-b', tag, filePath],
          {
            encoding: 'buffer',
            maxBuffer: 64 * 1024 * 1024,
            timeout: EXIFTOOL_TIMEOUT_MS,
            windowsHide: true,
          },
          (err, out) => {
            if (err && (!out || out.length < 1024)) {
              reject(err);
            } else {
              resolve(out);
            }
          },
        );
      });
      if (stdout.length > 1024 && stdout[0] === 0xff && stdout[1] === 0xd8) {
        const jpeg = new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength);
        if (readJpegExifOrientation(jpeg) !== undefined) {
          return jpeg;
        }
        try {
          const orientOut = await new Promise<string>((resolve, reject) => {
            execFile(
              exifToolPath,
              ['-charset', 'filename=utf8', '-n', '-s3', '-Orientation', filePath],
              { encoding: 'utf8', timeout: EXIFTOOL_TIMEOUT_MS, windowsHide: true },
              (err, out) => (out ? resolve(out) : reject(err)),
            );
          });
          const orientation = Number.parseInt(orientOut.trim(), 10);
          if (orientation >= 2 && orientation <= 8) {
            return injectExifOrientation(jpeg, orientation);
          }
        } catch {
          // Best-effort orientation read
        }
        return jpeg;
      }
    } catch {
      // Try next tag
    }
  }
  return undefined;
}
