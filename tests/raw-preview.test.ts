import {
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
});
