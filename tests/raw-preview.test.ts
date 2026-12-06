import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  extractRawPreviewFast,
  injectExifOrientation,
  parseRafPreviewCandidate,
  parseTiffPreviewCandidates,
  readJpegDimensions,
  readJpegExifOrientation,
} from 'common/raw-preview';

/** Builds a tiny valid JPEG with SOF0 dimensions (width x height) */
function makeMinimalJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0, // SOF0
    0x00,
    0x0b, // length = 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01, // components
    0x01,
    0x11,
    0x00,
    0xff,
    0xd9, // EOI
  ]);
}

describe('common/raw-preview', () => {
  test('readJpegDimensions parses SOF0 width and height and rejects SOF3 lossless RAW strips', () => {
    const jpeg = makeMinimalJpeg(4032, 3024);
    expect(readJpegDimensions(jpeg)).toEqual({ width: 4032, height: 3024 });

    // SOF3 (0xC3) is 14-bit Lossless JPEG used by Canon CR2 sensor strips — not browser-decodable
    const sof3 = new Uint8Array(jpeg);
    sof3[3] = 0xc3;
    expect(readJpegDimensions(sof3)).toBeUndefined();
  });

  test('injectExifOrientation prepends lossless APP1 Orientation segment when missing', () => {
    const jpeg = makeMinimalJpeg(6000, 4000);
    expect(readJpegExifOrientation(jpeg)).toBeUndefined();

    const rotated = injectExifOrientation(jpeg, 6);
    expect(rotated.length).toBe(jpeg.length + 36);
    expect(readJpegExifOrientation(rotated)).toBe(6);
    // Original SOF0 dimensions remain intact right after the injected APP1
    expect(readJpegDimensions(rotated)).toEqual({ width: 6000, height: 4000 });

    // Does not double-inject if already present
    const again = injectExifOrientation(rotated, 8);
    expect(again).toBe(rotated);
    expect(readJpegExifOrientation(again)).toBe(6);
  });

  test('parseTiffPreviewCandidates finds JPEGInterchangeFormat preview and IFD0 orientation', () => {
    // Build a little-endian TIFF header with IFD0 containing:
    //  - Orientation (0x0112) = 6
    //  - JPEGInterchangeFormat (0x0201) = 512
    //  - JPEGInterchangeFormatLength (0x0202) = 8192
    const buf = new ArrayBuffer(256);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    bytes[0] = 0x49; // 'I'
    bytes[1] = 0x49; // 'I'
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true); // IFD0 at offset 8

    view.setUint16(8, 3, true); // 3 entries

    // Entry 0: Orientation = 6
    view.setUint16(10, 0x0112, true);
    view.setUint16(12, 3, true); // SHORT
    view.setUint32(14, 1, true);
    view.setUint16(18, 6, true);

    // Entry 1: JPEGInterchangeFormat = 512
    view.setUint16(22, 0x0201, true);
    view.setUint16(24, 4, true); // LONG
    view.setUint32(26, 1, true);
    view.setUint32(30, 512, true);

    // Entry 2: JPEGInterchangeFormatLength = 8192
    view.setUint16(34, 0x0202, true);
    view.setUint16(36, 4, true); // LONG
    view.setUint32(38, 1, true);
    view.setUint32(42, 8192, true);

    // Next IFD = 0
    view.setUint32(46, 0, true);

    const parsed = parseTiffPreviewCandidates(bytes, 100_000);
    expect(parsed.orientation).toBe(6);
    expect(parsed.candidates).toEqual([{ offset: 512, length: 8192 }]);
  });

  test('parseRafPreviewCandidate parses Fuji RAF header offset and length', () => {
    const buf = new ArrayBuffer(0x80);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    const magic = 'FUJIFILMCCD-RAW ';
    for (let i = 0; i < magic.length; i++) {
      bytes[i] = magic.charCodeAt(i);
    }
    view.setUint32(0x54, 1024, false);
    view.setUint32(0x58, 65536, false);

    expect(parseRafPreviewCandidate(bytes, 200_000)).toEqual({ offset: 1024, length: 65536 });
  });

  test('parseTiffPreviewCandidates follows SubIFDs (0x014a) encoded with TIFF type 13 (IFD)', () => {
    const buf = new ArrayBuffer(256);
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    bytes[0] = 0x49;
    bytes[1] = 0x49;
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true); // IFD0 at 8

    // IFD0: 1 entry -> SubIFDs (0x014a), type = 13 (IFD), count = 1, offset = 64
    view.setUint16(8, 1, true);
    view.setUint16(10, 0x014a, true);
    view.setUint16(12, 13, true); // TIFF type 13 = IFD
    view.setUint32(14, 1, true);
    view.setUint32(18, 64, true);
    view.setUint32(22, 0, true);

    // SubIFD at 64: 2 entries -> JPEGInterchangeFormat + Length
    view.setUint16(64, 2, true);
    view.setUint16(66, 0x0201, true);
    view.setUint16(68, 4, true);
    view.setUint32(70, 1, true);
    view.setUint32(74, 2048, true);

    view.setUint16(78, 0x0202, true);
    view.setUint16(80, 4, true);
    view.setUint32(82, 1, true);
    view.setUint32(86, 16384, true);
    view.setUint32(90, 0, true);

    const parsed = parseTiffPreviewCandidates(bytes, 100_000);
    expect(parsed.candidates).toEqual([{ offset: 2048, length: 16384 }]);
  });

  test('injectExifOrientation skips duplicate APP1 when Orientation=1 exists and inserts after APP0 JFIF', () => {
    // Build a JPEG with APP1 Orientation = 1
    const base = makeMinimalJpeg(4000, 3000);
    const withOrient1 = injectExifOrientation(base, 6);
    // Patch Orientation byte from 6 -> 1 inside the injected APP1
    const patched = new Uint8Array(withOrient1);
    patched[2 + 28] = 1;
    expect(readJpegExifOrientation(patched)).toBe(1);

    // Must NOT prepend a second APP1 when Orientation=1 already exists
    const unchanged = injectExifOrientation(patched, 6);
    expect(unchanged).toBe(patched);
    expect(readJpegExifOrientation(unchanged)).toBe(1);

    // Build a JPEG starting with APP0 JFIF (FF D8 FF E0 00 10 ...)
    const app0 = new Uint8Array([
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
      0x01, 0x00, 0x00,
    ]);
    const jfif = new Uint8Array(2 + app0.length + (base.length - 2));
    jfif[0] = 0xff;
    jfif[1] = 0xd8;
    jfif.set(app0, 2);
    jfif.set(base.subarray(2), 2 + app0.length);

    const injected = injectExifOrientation(jfif, 8);
    // APP0 must still immediately follow SOI, with APP1 right after APP0
    expect(injected[2]).toBe(0xff);
    expect(injected[3]).toBe(0xe0);
    expect(injected[2 + app0.length]).toBe(0xff);
    expect(injected[2 + app0.length + 1]).toBe(0xe1);
    expect(readJpegExifOrientation(injected)).toBe(8);
    expect(readJpegDimensions(injected)).toEqual({ width: 4000, height: 3000 });
  });

  test('readJpegExifOrientation skips 0xFF fill bytes before markers', () => {
    const rotated = injectExifOrientation(makeMinimalJpeg(2000, 1500), 6);
    // Insert two extra 0xFF fill bytes before the APP1 marker (FF FF FF E1 ...)
    const padded = new Uint8Array(rotated.length + 2);
    padded[0] = 0xff;
    padded[1] = 0xd8;
    padded[2] = 0xff;
    padded[3] = 0xff;
    padded.set(rotated.subarray(2), 4);

    expect(readJpegExifOrientation(padded)).toBe(6);
  });

  test('extractRawPreviewFast probes up to 128 KB so large APP1 MakerNote headers do not truncate SOF0', async () => {
    const tmpFile = path.join(os.tmpdir(), `atlas-raw-128k-${process.pid}-${Date.now()}.dng`);
    try {
      // Build a JPEG with a 65533-byte APP2 segment before SOF0 (SOF0 sits past 64 KB)
      const sofJpeg = makeMinimalJpeg(2400, 1600);
      const bigSegLen = 65533;
      const bigJpeg = new Uint8Array(2 + 2 + bigSegLen + (sofJpeg.length - 2));
      bigJpeg[0] = 0xff;
      bigJpeg[1] = 0xd8;
      bigJpeg[2] = 0xff;
      bigJpeg[3] = 0xe2; // APP2
      bigJpeg[4] = (bigSegLen >> 8) & 0xff;
      bigJpeg[5] = bigSegLen & 0xff;
      bigJpeg.set(sofJpeg.subarray(2), 4 + bigSegLen);

      const jpegOffset = 256;
      const fileBuf = new Uint8Array(jpegOffset + bigJpeg.length);
      const view = new DataView(fileBuf.buffer);
      fileBuf[0] = 0x49;
      fileBuf[1] = 0x49;
      view.setUint16(2, 42, true);
      view.setUint32(4, 8, true);
      view.setUint16(8, 2, true);
      // JPEGInterchangeFormat
      view.setUint16(10, 0x0201, true);
      view.setUint16(12, 4, true);
      view.setUint32(14, 1, true);
      view.setUint32(18, jpegOffset, true);
      // JPEGInterchangeFormatLength
      view.setUint16(22, 0x0202, true);
      view.setUint16(24, 4, true);
      view.setUint32(26, 1, true);
      view.setUint32(30, bigJpeg.length, true);
      view.setUint32(34, 0, true);
      fileBuf.set(bigJpeg, jpegOffset);

      await fs.promises.writeFile(tmpFile, fileBuf);
      const extracted = await extractRawPreviewFast(tmpFile);
      expect(extracted).toBeDefined();
      if (extracted) {
        expect(readJpegDimensions(extracted)).toEqual({ width: 2400, height: 1600 });
      }
    } finally {
      await fs.promises.unlink(tmpFile).catch(() => undefined);
    }
  });

  test('extractRawPreviewFast extracts CR3 CMT1 orientation and caps CR3 box iterations', async () => {
    const makeBox = (type: string, payload: Uint8Array): Uint8Array => {
      const box = new Uint8Array(8 + payload.length);
      const view = new DataView(box.buffer);
      view.setUint32(0, box.length, false);
      for (let i = 0; i < 4; i++) {
        box[4 + i] = type.charCodeAt(i);
      }
      box.set(payload, 8);
      return box;
    };

    // ftyp box with 'crx ' major brand
    const ftypPayload = new Uint8Array(16);
    ftypPayload.set([0x63, 0x72, 0x78, 0x20], 0); // 'crx '
    const ftyp = makeBox('ftyp', ftypPayload);

    // CMT1 TIFF payload with Orientation = 6
    const cmt1Tiff = new Uint8Array(32);
    const cmt1View = new DataView(cmt1Tiff.buffer);
    cmt1Tiff[0] = 0x49;
    cmt1Tiff[1] = 0x49;
    cmt1View.setUint16(2, 42, true);
    cmt1View.setUint32(4, 8, true);
    cmt1View.setUint16(8, 1, true);
    cmt1View.setUint16(10, 0x0112, true);
    cmt1View.setUint16(12, 3, true);
    cmt1View.setUint32(14, 1, true);
    cmt1View.setUint16(18, 6, true);
    const cmt1Box = makeBox('CMT1', cmt1Tiff);

    const moovUuidPayload = new Uint8Array(16 + cmt1Box.length);
    moovUuidPayload.set(cmt1Box, 16);
    const moov = makeBox('moov', makeBox('uuid', moovUuidPayload));

    // PRVW UUID box with >1024 byte JPEG
    const rawJpeg = makeMinimalJpeg(3000, 2000);
    const paddedJpeg = new Uint8Array(1200);
    paddedJpeg.set(rawJpeg, 0);
    const prvwUuidPayload = new Uint8Array(16 + 20 + paddedJpeg.length);
    prvwUuidPayload.set([0x50, 0x52, 0x56, 0x57], 16); // 'PRVW'
    new DataView(prvwUuidPayload.buffer).setUint32(16 + 16, paddedJpeg.length, false);
    prvwUuidPayload.set(paddedJpeg, 16 + 20);
    const prvwBox = makeBox('uuid', prvwUuidPayload);

    const cr3OrientFile = path.join(
      os.tmpdir(),
      `atlas-cr3-orient-${process.pid}-${Date.now()}.cr3`,
    );
    const cr3CapFile = path.join(os.tmpdir(), `atlas-cr3-cap-${process.pid}-${Date.now()}.cr3`);
    try {
      const cr3Bytes = new Uint8Array(ftyp.length + moov.length + prvwBox.length);
      cr3Bytes.set(ftyp, 0);
      cr3Bytes.set(moov, ftyp.length);
      cr3Bytes.set(prvwBox, ftyp.length + moov.length);
      await fs.promises.writeFile(cr3OrientFile, cr3Bytes);

      const extracted = await extractRawPreviewFast(cr3OrientFile);
      expect(extracted).toBeDefined();
      if (extracted) {
        expect(readJpegExifOrientation(extracted)).toBe(6);
        expect(readJpegDimensions(extracted)).toEqual({ width: 3000, height: 2000 });
      }

      // Now place 600 empty 8-byte 'free' boxes before PRVW -> exceeds 512-box cap
      const freeBox = makeBox('free', new Uint8Array(0));
      const capBytes = new Uint8Array(ftyp.length + 600 * freeBox.length + prvwBox.length);
      capBytes.set(ftyp, 0);
      let off = ftyp.length;
      for (let i = 0; i < 600; i++) {
        capBytes.set(freeBox, off);
        off += freeBox.length;
      }
      capBytes.set(prvwBox, off);
      await fs.promises.writeFile(cr3CapFile, capBytes);

      const capped = await extractRawPreviewFast(cr3CapFile);
      expect(capped).toBeUndefined();
    } finally {
      await fs.promises.unlink(cr3OrientFile).catch(() => undefined);
      await fs.promises.unlink(cr3CapFile).catch(() => undefined);
    }
  });
});
