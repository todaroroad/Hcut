"use strict";

const assert = require("assert");
const { encodePngRgba, decodePngRgba } = require("../src/scroll-stitcher");
const {
  normalizeQualityId,
  getQualityPreset,
  inspectPngBuffer,
  ensurePngDpi,
  readPngDpi,
  iterateJpegHeaderSegments,
  ensureJpegDpi,
  readJpegDpi,
  encodeScreenshotForQuality
} = require("../src/image-quality");

const t0 = Date.now();

function makeSyntheticRgba(w, h) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (x * 7 + y * 3) & 0xff;
      buf[i + 1] = (y * 5) & 0xff;
      buf[i + 2] = ((x ^ y) * 3) & 0xff;
      buf[i + 3] = 255;
    }
  }
  return buf;
}

// 1. Preset validation & minimum 300 DPI invariant
for (const q of ["low", "medium", "high"]) {
  const p = getQualityPreset(q);
  assert.strictEqual(p.id, q);
  assert.ok(p.dpi >= 300, `Preset ${q} dpi < 300`);
}
assert.strictEqual(normalizeQualityId("unknown"), "high");
assert.strictEqual(getQualityPreset("high").format, "png");
console.log("[PASS] 1. Quality presets & 300 DPI minimum floor");

// 2. PNG pHYs injection, lossless pixel round-trip & strict structural validation
const rgba = makeSyntheticRgba(64, 48);
const pngBase = encodePngRgba(rgba, 64, 48, { compressionLevel: 3, dpi: 300 });
assert.deepStrictEqual(inspectPngBuffer(pngBase), { valid: true, width: 64, height: 48 });
const dpi0 = readPngDpi(pngBase);
assert.ok(dpi0 && dpi0.xDpi === 300 && dpi0.yDpi === 300, `Unexpected PNG DPI: ${JSON.stringify(dpi0)}`);

// Re-injecting pHYs (even with dpi=72 attempt) MUST enforce >= 300 DPI and preserve every pixel bit-for-bit!
const pngForced = ensurePngDpi(pngBase, 72);
const dpi1 = readPngDpi(pngForced);
assert.ok(dpi1 && dpi1.xDpi === 300 && dpi1.yDpi === 300, `Minimum 300 DPI not enforced: ${JSON.stringify(dpi1)}`);
const decoded = decodePngRgba(pngForced);
assert.strictEqual(decoded.width, 64);
assert.strictEqual(decoded.height, 48);
assert.strictEqual(Buffer.compare(decoded.rgba, rgba), 0, "PNG pHYs injection modified pixel data!");

// Truncated PNG (only signature + IHDR, missing IDAT/IEND) MUST be rejected!
const truncatedPng = pngBase.subarray(0, 33);
assert.strictEqual(inspectPngBuffer(truncatedPng).valid, false);
assert.strictEqual(ensurePngDpi(truncatedPng, 300), null);
assert.strictEqual(readPngDpi(truncatedPng), null);
const badEnc = encodeScreenshotForQuality(truncatedPng, { quality: "high" });
assert.strictEqual(badEnc.ok, false);
assert.strictEqual(badEnc.error, "invalid-source-image");
console.log("[PASS] 2. PNG pHYs 300 DPI injection, lossless pixels & corrupt PNG rejection");

// 3. JPEG JFIF APP0 DPI update, missing APP0 insertion, 0xFF fill-byte tolerance & EXIF APP1 sync
const fakeJpegWithApp0 = Buffer.from([
  0xff, 0xd8,
  0xff, 0xe0, 0x00, 0x10,
  0x4a, 0x46, 0x49, 0x46, 0x00,
  0x01, 0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, // 96 DPI
  0xff, 0xda, 0x00, 0x04, 0x00, 0x00,
  0xff, 0xd9
]);
const updJpg = ensureJpegDpi(fakeJpegWithApp0, 300);
assert.deepStrictEqual(readJpegDpi(updJpg), { xDpi: 300, yDpi: 300 });

const fakeJpegNoApp0 = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);
const insJpg = ensureJpegDpi(fakeJpegNoApp0, 300);
assert.deepStrictEqual(readJpegDpi(insJpg), { xDpi: 300, yDpi: 300 });

// Legal consecutive 0xFF fill bytes before APP0 MUST update in-place without inserting a duplicate JFIF!
const fillByteJpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xff]), // extra legal 0xFF fill bytes!
  fakeJpegWithApp0.subarray(2)
]);
const patchedFill = ensureJpegDpi(fillByteJpeg, 300);
const jfifCount = iterateJpegHeaderSegments(patchedFill).filter((s) => s.marker === 0xe0).length;
assert.strictEqual(jfifCount, 1, `Expected exactly 1 APP0 after 0xFF fill bytes, got ${jfifCount}`);
assert.deepStrictEqual(readJpegDpi(patchedFill), { xDpi: 300, yDpi: 300 });

// EXIF APP1 with 72 DPI TIFF IFD0 tags MUST be synced to 300 DPI alongside JFIF APP0
const tiff = Buffer.alloc(64, 0);
tiff.write("II", 0, 2, "ascii");
tiff.writeUInt16LE(42, 2);
tiff.writeUInt32LE(8, 4); // IFD0 offset
tiff.writeUInt16LE(3, 8); // 3 entries
// Entry 0: XResolution (0x011A), type 5 (RATIONAL), count 1, offset 48
tiff.writeUInt16LE(0x011a, 10);
tiff.writeUInt16LE(5, 12);
tiff.writeUInt32LE(1, 14);
tiff.writeUInt32LE(48, 18);
// Entry 1: YResolution (0x011B), type 5 (RATIONAL), count 1, offset 56
tiff.writeUInt16LE(0x011b, 22);
tiff.writeUInt16LE(5, 24);
tiff.writeUInt32LE(1, 26);
tiff.writeUInt32LE(56, 30);
// Entry 2: ResolutionUnit (0x0128), type 3 (SHORT), count 1, value 2 (inches)
tiff.writeUInt16LE(0x0128, 34);
tiff.writeUInt16LE(3, 36);
tiff.writeUInt32LE(1, 38);
tiff.writeUInt16LE(2, 42);
// Values: 72/1
tiff.writeUInt32LE(72, 48);
tiff.writeUInt32LE(1, 52);
tiff.writeUInt32LE(72, 56);
tiff.writeUInt32LE(1, 60);
const exifPayload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
const app1Len = Buffer.alloc(2);
app1Len.writeUInt16BE(exifPayload.length + 2, 0);
const exifJpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe1]),
  app1Len,
  exifPayload,
  fakeJpegWithApp0.subarray(2)
]);
const syncedExifJpg = ensureJpegDpi(exifJpeg, 300);
assert.deepStrictEqual(readJpegDpi(syncedExifJpg), { xDpi: 300, yDpi: 300 });
const syncedApp1 = iterateJpegHeaderSegments(syncedExifJpg).find((s) => s.marker === 0xe1);
const tiffBase = syncedApp1.dataStart + 6;
assert.strictEqual(syncedExifJpg.readUInt32LE(tiffBase + 48), 300, "EXIF XResolution not synced to 300");
assert.strictEqual(syncedExifJpg.readUInt32LE(tiffBase + 56), 300, "EXIF YResolution not synced to 300");
console.log("[PASS] 3. JPEG JFIF APP0 + 0xFF fill-byte handling + EXIF APP1 300 DPI sync");

// 4. encodeScreenshotForQuality routing, non-PNG normalization, IHDR auto-height, and strict forceFormat="jpg" errors
const mockNativeImage = {
  createFromBuffer: (buf) => ({
    isEmpty: () => false,
    toPNG: () => pngBase,
    toJPEG: (q) => Buffer.concat([fakeJpegWithApp0.subarray(0, 20), Buffer.from([q]), fakeJpegWithApp0.subarray(20)])
  })
};
const outHigh = encodeScreenshotForQuality(pngBase, { quality: "high", nativeImage: mockNativeImage });
assert.strictEqual(outHigh.ok, true);
assert.strictEqual(outHigh.format, "png");
assert.strictEqual(readPngDpi(outHigh.buffer).xDpi, 300);

const outLow = encodeScreenshotForQuality(pngBase, { quality: "low", nativeImage: mockNativeImage });
assert.strictEqual(outLow.ok, true);
assert.strictEqual(outLow.format, "jpg");
assert.strictEqual(outLow.jpegQuality, 84);
assert.deepStrictEqual(readJpegDpi(outLow.buffer), { xDpi: 300, yDpi: 300 });

const outMed = encodeScreenshotForQuality(pngBase, { quality: "medium", nativeImage: mockNativeImage });
assert.strictEqual(outMed.ok, true);
assert.strictEqual(outMed.format, "jpg");
assert.strictEqual(outMed.jpegQuality, 94);
assert.deepStrictEqual(readJpegDpi(outMed.buffer), { xDpi: 300, yDpi: 300 });

// Non-PNG JPEG input passed to high without nativeImage MUST fail instead of tagging FFD8 as format:"png"
const rawJpgAsPngFail = encodeScreenshotForQuality(fakeJpegWithApp0, { quality: "high" });
assert.strictEqual(rawJpgAsPngFail.ok, false);
// With nativeImage, non-PNG input is safely normalized to a valid 300 DPI PNG
const rawJpgNormalized = encodeScreenshotForQuality(fakeJpegWithApp0, { quality: "high", nativeImage: mockNativeImage });
assert.strictEqual(rawJpgNormalized.ok, true);
assert.strictEqual(rawJpgNormalized.format, "png");
assert.strictEqual(inspectPngBuffer(rawJpgNormalized.buffer).valid, true);

// Ultra-tall (>16000px) detected AUTOMATICALLY from PNG IHDR even when caller omits `height`!
const tallRgba = makeSyntheticRgba(4, 16001);
const tallPng = encodePngRgba(tallRgba, 4, 16001, { compressionLevel: 1, dpi: 300 });
const outTallAuto = encodeScreenshotForQuality(tallPng, { quality: "low", nativeImage: mockNativeImage });
assert.strictEqual(outTallAuto.ok, true);
assert.strictEqual(outTallAuto.format, "png");
assert.strictEqual(outTallAuto.fallbackFromJpeg, true);
assert.strictEqual(readPngDpi(outTallAuto.buffer).xDpi, 300);

// Explicit forceFormat:"jpg" on >16000px or failing encoder MUST return { ok: false }, NEVER PNG bytes disguised as JPG!
const outTallForceJpg = encodeScreenshotForQuality(tallPng, { quality: "low", forceFormat: "jpg", nativeImage: mockNativeImage });
assert.strictEqual(outTallForceJpg.ok, false);
assert.strictEqual(outTallForceJpg.error, "jpeg-height-exceeded");

const failingNativeImage = {
  createFromBuffer: () => ({ isEmpty: () => false, toJPEG: () => { throw new Error("boom"); } })
};
const outForceJpgErr = encodeScreenshotForQuality(pngBase, { quality: "medium", forceFormat: "jpg", nativeImage: failingNativeImage });
assert.strictEqual(outForceJpgErr.ok, false);
assert.strictEqual(outForceJpgErr.error, "jpeg-encode-failed");

// High preset with explicit forceFormat:"jpg" uses high preset's JPEG quality (100)
const outHighForceJpg = encodeScreenshotForQuality(pngBase, { quality: "high", forceFormat: "jpg", nativeImage: mockNativeImage });
assert.strictEqual(outHighForceJpg.ok, true);
assert.strictEqual(outHighForceJpg.format, "jpg");
assert.strictEqual(outHighForceJpg.jpegQuality, 100);

// Explicit user choice of .png in Save-As dialog overrides format to 300 DPI PNG
const outForcePng = encodeScreenshotForQuality(pngBase, { quality: "low", forceFormat: "png", nativeImage: mockNativeImage });
assert.strictEqual(outForcePng.ok, true);
assert.strictEqual(outForcePng.format, "png");
assert.strictEqual(readPngDpi(outForcePng.buffer).xDpi, 300);
console.log("[PASS] 4. Quality routing, IHDR auto-height, non-PNG normalization & strict forceFormat:\"jpg\" guards");

console.log(`ALL 4 IMAGE-QUALITY TEST SUITES PASSED in ${Date.now() - t0}ms!`);
