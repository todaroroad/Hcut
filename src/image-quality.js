"use strict";

/**
 * Screenshot quality presets & real 300 DPI metadata injection for Hcut.
 *
 * Quality tiers (persisted in config.snip.quality; governs disk file exports):
 * - "low"    : 低 · 300 DPI 轻巧 (JPEG Q=84 + JFIF/EXIF 300 DPI; auto PNG fallback >16,000px)
 * - "medium" : 中 · 300 DPI 高清 (JPEG Q=94 + JFIF/EXIF 300 DPI; auto PNG fallback >16,000px)
 * - "high"   : 高 · 原画质无损   (100% original lossless PNG + pHYs 300 DPI, zero pixel loss)
 *
 * Note: Clipboard copy & OCR always preserve lossless original pixels regardless of file export tier.
 */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_DPI = 300;
const MAX_JPEG_HEIGHT = 16000;
const METERS_PER_INCH = 0.0254;

const QUALITY_PRESETS = {
  low: {
    id: "low",
    shortLabel: "低",
    label: "低 (300 DPI)",
    desc: "300 DPI 轻巧清晰 · JPEG 84% 节省体积",
    format: "jpg",
    jpegQuality: 84,
    pngCompressionLevel: 9,
    dpi: 300
  },
  medium: {
    id: "medium",
    shortLabel: "中",
    label: "中 (高清)",
    desc: "300 DPI 高清均衡 · JPEG 94% 兼顾锐度与体积",
    format: "jpg",
    jpegQuality: 94,
    pngCompressionLevel: 6,
    dpi: 300
  },
  high: {
    id: "high",
    shortLabel: "高",
    label: "高 (原画质)",
    desc: "100% 原始无损像素 PNG · 写入 300 DPI 元数据",
    format: "png",
    jpegQuality: 100,
    pngCompressionLevel: 3,
    dpi: 300
  }
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf, offset = 0, len = buf.length - offset) {
  let c = 0xffffffff;
  const end = offset + len;
  for (let i = offset; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeQualityId(val) {
  const s = String(val || "").trim().toLowerCase();
  if (s === "low" || s === "medium" || s === "high") return s;
  return "high";
}

function getQualityPreset(val) {
  return QUALITY_PRESETS[normalizeQualityId(val)];
}

function dpiToPixelsPerMeter(dpi = MIN_DPI) {
  const safeDpi = Math.max(MIN_DPI, Math.round(Number(dpi) || MIN_DPI));
  return Math.round(safeDpi / METERS_PER_INCH);
}

function buildPngPhysChunk(dpi = MIN_DPI) {
  const ppm = dpiToPixelsPerMeter(dpi);
  const out = Buffer.allocUnsafe(21); // 4 len + 4 type + 9 data + 4 crc
  out.writeUInt32BE(9, 0);
  out.write("pHYs", 4, 4, "ascii");
  out.writeUInt32BE(ppm, 8);
  out.writeUInt32BE(ppm, 12);
  out[16] = 1; // unit = meters
  out.writeUInt32BE(crc32(out, 4, 13), 17);
  return out;
}

/**
 * Structurally validates a PNG buffer (signature, IHDR first with valid dims,
 * chunk boundaries, at least one IDAT, and terminating IEND).
 */
function inspectPngBuffer(pngBuf) {
  if (!Buffer.isBuffer(pngBuf) || pngBuf.length < 45) {
    return { valid: false, error: "too-short" };
  }
  for (let i = 0; i < 8; i++) {
    if (pngBuf[i] !== PNG_SIG[i]) return { valid: false, error: "bad-signature" };
  }

  let pos = 8;
  let chunkIndex = 0;
  let width = 0;
  let height = 0;
  let hasIdat = false;
  let hasIend = false;

  while (pos + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const total = 12 + len;
    if (len > 0x7fffffff || pos + total > pngBuf.length) {
      return { valid: false, error: "truncated-chunk" };
    }
    const type = pngBuf.toString("ascii", pos + 4, pos + 8);
    if (chunkIndex === 0) {
      if (type !== "IHDR" || len !== 13) {
        return { valid: false, error: "missing-ihdr" };
      }
      width = pngBuf.readUInt32BE(pos + 8);
      height = pngBuf.readUInt32BE(pos + 12);
      if (width <= 0 || height <= 0) {
        return { valid: false, error: "invalid-dimensions" };
      }
    } else if (type === "IDAT") {
      hasIdat = true;
    } else if (type === "IEND") {
      if (len !== 0) return { valid: false, error: "invalid-iend" };
      hasIend = true;
      pos += total;
      break;
    }
    pos += total;
    chunkIndex++;
  }

  if (!hasIdat) return { valid: false, error: "missing-idat" };
  if (!hasIend) return { valid: false, error: "missing-iend" };
  return { valid: true, width, height };
}

/**
 * Injects or replaces the PNG pHYs chunk with at least 300 DPI without touching a single pixel.
 * Returns null if input is not a structurally valid PNG.
 */
function ensurePngDpi(pngBuf, dpi = MIN_DPI) {
  const info = inspectPngBuffer(pngBuf);
  if (!info.valid) return null;

  const safeDpi = Math.max(MIN_DPI, Math.round(Number(dpi) || MIN_DPI));
  const physChunk = buildPngPhysChunk(safeDpi);

  const parts = [PNG_SIG];
  let pos = 8;
  let inserted = false;
  while (pos + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const total = 12 + len;
    if (pos + total > pngBuf.length) break;
    const type = pngBuf.toString("ascii", pos + 4, pos + 8);
    if (type === "pHYs") {
      if (!inserted) {
        parts.push(physChunk);
        inserted = true;
      }
    } else {
      parts.push(pngBuf.subarray(pos, pos + total));
      if (type === "IHDR" && !inserted) {
        parts.push(physChunk);
        inserted = true;
      }
    }
    pos += total;
    if (type === "IEND") break;
  }
  if (pos < pngBuf.length) {
    parts.push(pngBuf.subarray(pos));
  }
  return Buffer.concat(parts);
}

/**
 * Reads DPI from a structurally valid PNG buffer's pHYs chunk.
 */
function readPngDpi(pngBuf) {
  const info = inspectPngBuffer(pngBuf);
  if (!info.valid) return null;

  let pos = 8;
  while (pos + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const total = 12 + len;
    if (pos + total > pngBuf.length) break;
    const type = pngBuf.toString("ascii", pos + 4, pos + 8);
    if (type === "pHYs" && len === 9) {
      const ppmX = pngBuf.readUInt32BE(pos + 8);
      const ppmY = pngBuf.readUInt32BE(pos + 12);
      const unit = pngBuf[pos + 16];
      if (unit === 1) {
        return {
          xDpi: Math.round(ppmX * METERS_PER_INCH),
          yDpi: Math.round(ppmY * METERS_PER_INCH),
          ppmX,
          ppmY
        };
      }
      return null;
    }
    if (type === "IDAT" || type === "IEND") break;
    pos += total;
  }
  return null;
}

/**
 * Iterates JPEG header segments before SOS (0xFFDA) / EOI (0xFFD9),
 * properly skipping consecutive 0xFF fill bytes and standalone markers (TEM, RST0..7).
 */
function iterateJpegHeaderSegments(jpgBuf) {
  const segs = [];
  if (!Buffer.isBuffer(jpgBuf) || jpgBuf.length < 4 || jpgBuf[0] !== 0xff || jpgBuf[1] !== 0xd8) {
    return segs;
  }
  let pos = 2;
  while (pos < jpgBuf.length) {
    if (jpgBuf[pos] !== 0xff) break;
    // Skip legal consecutive 0xFF padding bytes (ITU-T T.81 B.1.1.2)
    while (pos < jpgBuf.length && jpgBuf[pos] === 0xff) pos++;
    if (pos >= jpgBuf.length) break;
    const marker = jpgBuf[pos];
    pos++;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue; // Stuffed byte / standalone marker without length
    }
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
    if (pos + 2 > jpgBuf.length) break;
    const segLen = jpgBuf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > jpgBuf.length) break;
    segs.push({
      marker,
      segLen,
      dataStart: pos + 2,
      dataEnd: pos + segLen
    });
    pos += segLen;
  }
  return segs;
}

function isJfifSegment(buf, seg) {
  return (
    seg.marker === 0xe0 &&
    seg.segLen >= 16 &&
    buf[seg.dataStart] === 0x4a && // 'J'
    buf[seg.dataStart + 1] === 0x46 && // 'F'
    buf[seg.dataStart + 2] === 0x49 && // 'I'
    buf[seg.dataStart + 3] === 0x46 && // 'F'
    buf[seg.dataStart + 4] === 0x00
  );
}

/**
 * If an EXIF APP1 segment contains TIFF IFD0 resolution tags (0x011A XResolution,
 * 0x011B YResolution, 0x0128 ResolutionUnit), updates them in-place to match safeDpi
 * so EXIF-first decoders (Pillow, Photoshop, Explorer) never conflict with JFIF APP0.
 */
function patchExifResolutionInPlace(buf, seg, safeDpi) {
  if (seg.marker !== 0xe1 || seg.dataEnd - seg.dataStart < 14) return false;
  const s = seg.dataStart;
  if (
    buf[s] !== 0x45 || // 'E'
    buf[s + 1] !== 0x78 || // 'x'
    buf[s + 2] !== 0x69 || // 'i'
    buf[s + 3] !== 0x66 || // 'f'
    buf[s + 4] !== 0x00 ||
    buf[s + 5] !== 0x00
  ) {
    return false;
  }
  const tiffStart = s + 6;
  const tiffEnd = seg.dataEnd;
  if (tiffStart + 8 > tiffEnd) return false;

  const b0 = buf[tiffStart];
  const b1 = buf[tiffStart + 1];
  const le = b0 === 0x49 && b1 === 0x49; // 'II'
  const be = b0 === 0x4d && b1 === 0x4d; // 'MM'
  if (!le && !be) return false;

  const r16 = (off) => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const r32 = (off) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  const w16 = (val, off) => (le ? buf.writeUInt16LE(val, off) : buf.writeUInt16BE(val, off));
  const w32 = (val, off) => (le ? buf.writeUInt32LE(val, off) : buf.writeUInt32BE(val, off));

  if (r16(tiffStart + 2) !== 42) return false;
  const ifd0Off = r32(tiffStart + 4);
  const ifd0Pos = tiffStart + ifd0Off;
  if (ifd0Pos + 2 > tiffEnd) return false;

  const numEntries = r16(ifd0Pos);
  let patched = false;
  for (let i = 0; i < numEntries; i++) {
    const entryPos = ifd0Pos + 2 + i * 12;
    if (entryPos + 12 > tiffEnd) break;
    const tag = r16(entryPos);
    const type = r16(entryPos + 2);
    const count = r32(entryPos + 4);
    if ((tag === 0x011a || tag === 0x011b) && type === 5 && count === 1) {
      // RATIONAL (two 32-bit unsigned ints: numerator / denominator)
      const valOff = r32(entryPos + 8);
      const ratPos = tiffStart + valOff;
      if (ratPos + 8 <= tiffEnd) {
        w32(safeDpi, ratPos);
        w32(1, ratPos + 4);
        patched = true;
      }
    } else if (tag === 0x0128 && type === 3 && count === 1) {
      // SHORT ResolutionUnit: 2 = inches
      w16(2, entryPos + 8);
      patched = true;
    }
  }
  return patched;
}

/**
 * Injects or updates JPEG JFIF APP0 (and any EXIF APP1 resolution tags) to carry
 * explicit DPI (minimum 300 DPI) without creating duplicate JFIF segments.
 */
function ensureJpegDpi(jpgBuf, dpi = MIN_DPI) {
  if (!Buffer.isBuffer(jpgBuf) || jpgBuf.length < 4 || jpgBuf[0] !== 0xff || jpgBuf[1] !== 0xd8) {
    return jpgBuf;
  }
  const safeDpi = Math.max(MIN_DPI, Math.min(65535, Math.round(Number(dpi) || MIN_DPI)));
  const out = Buffer.from(jpgBuf);
  const segs = iterateJpegHeaderSegments(out);

  let updatedJfif = false;
  for (const seg of segs) {
    if (isJfifSegment(out, seg)) {
      out[seg.dataStart + 7] = 1; // units = 1 (dots per inch)
      out.writeUInt16BE(safeDpi, seg.dataStart + 8);
      out.writeUInt16BE(safeDpi, seg.dataStart + 10);
      updatedJfif = true;
    } else if (seg.marker === 0xe1) {
      patchExifResolutionInPlace(out, seg, safeDpi);
    }
  }

  if (updatedJfif) {
    return out;
  }

  // No JFIF APP0 present -> insert a standard 18-byte JFIF APP0 right after SOI (FF D8)
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01,
    0x01, // dots per inch
    (safeDpi >> 8) & 0xff, safeDpi & 0xff,
    (safeDpi >> 8) & 0xff, safeDpi & 0xff,
    0x00, 0x00
  ]);
  return Buffer.concat([out.subarray(0, 2), app0, out.subarray(2)]);
}

/**
 * Reads DPI from a JPEG JFIF APP0 header (returns { xDpi, yDpi } or null).
 */
function readJpegDpi(jpgBuf) {
  if (!Buffer.isBuffer(jpgBuf) || jpgBuf.length < 20 || jpgBuf[0] !== 0xff || jpgBuf[1] !== 0xd8) {
    return null;
  }
  const segs = iterateJpegHeaderSegments(jpgBuf);
  for (const seg of segs) {
    if (isJfifSegment(jpgBuf, seg)) {
      const units = jpgBuf[seg.dataStart + 7];
      const x = jpgBuf.readUInt16BE(seg.dataStart + 8);
      const y = jpgBuf.readUInt16BE(seg.dataStart + 10);
      if (units === 1) return { xDpi: x, yDpi: y };
      if (units === 2) return { xDpi: Math.round(x * 2.54), yDpi: Math.round(y * 2.54) };
      return null;
    }
  }
  return null;
}

/**
 * Encodes a source image Buffer according to the selected quality tier
 * ("low" | "medium" | "high") and optional forced format ("png" | "jpg").
 *
 * Guarantees:
 * - Validates PNG structure (and normalizes non-PNG buffers via nativeImage when available).
 * - Automatically inspects real IHDR height so >16,000px ultra-tall images never bypass guards.
 * - NEVER silently returns PNG bytes when caller explicitly forced "jpg" (returns { ok: false, error }).
 * - Always embeds >= 300 DPI metadata in valid PNG (pHYs) or JPEG (JFIF APP0 + EXIF sync).
 */
function encodeScreenshotForQuality(sourceBuf, {
  quality = "high",
  forceFormat = null,
  height = 0,
  nativeImage = null
} = {}) {
  const preset = getQualityPreset(quality);
  let normalizedPng = sourceBuf;
  let pngInfo = inspectPngBuffer(normalizedPng);

  if (!pngInfo.valid && nativeImage && Buffer.isBuffer(sourceBuf) && sourceBuf.length > 0) {
    try {
      const img = nativeImage.createFromBuffer(sourceBuf);
      if (img && !img.isEmpty()) {
        const converted = img.toPNG();
        const convInfo = inspectPngBuffer(converted);
        if (convInfo.valid) {
          normalizedPng = converted;
          pngInfo = convInfo;
        }
      }
    } catch {}
  }

  if (!pngInfo.valid) {
    return {
      ok: false,
      error: "invalid-source-image",
      detail: pngInfo.error || "invalid-png",
      quality: preset.id
    };
  }

  const effHeight = Math.max(Number(height) || 0, pngInfo.height || 0);
  const explicitJpg = forceFormat === "jpg";
  const wantFormat =
    forceFormat === "png" || forceFormat === "jpg"
      ? forceFormat
      : preset.format;

  if (wantFormat === "jpg") {
    if (effHeight > MAX_JPEG_HEIGHT) {
      if (explicitJpg) {
        return {
          ok: false,
          error: "jpeg-height-exceeded",
          maxJpegHeight: MAX_JPEG_HEIGHT,
          height: effHeight,
          width: pngInfo.width,
          quality: preset.id
        };
      }
    } else if (nativeImage) {
      try {
        const img = nativeImage.createFromBuffer(normalizedPng);
        if (img && !img.isEmpty()) {
          const rawJpg = img.toJPEG(preset.jpegQuality);
          if (Buffer.isBuffer(rawJpg) && rawJpg.length > 2 && rawJpg[0] === 0xff && rawJpg[1] === 0xd8) {
            const jpgWithDpi = ensureJpegDpi(rawJpg, preset.dpi);
            return {
              ok: true,
              buffer: jpgWithDpi,
              format: "jpg",
              ext: "jpg",
              mime: "image/jpeg",
              quality: preset.id,
              dpi: preset.dpi,
              jpegQuality: preset.jpegQuality,
              width: pngInfo.width,
              height: effHeight
            };
          }
        }
      } catch {}
    }

    if (explicitJpg) {
      return {
        ok: false,
        error: "jpeg-encode-failed",
        width: pngInfo.width,
        height: effHeight,
        quality: preset.id
      };
    }
  }

  const pngWithDpi = ensurePngDpi(normalizedPng, preset.dpi);
  if (!pngWithDpi) {
    return {
      ok: false,
      error: "png-metadata-failed",
      quality: preset.id
    };
  }
  return {
    ok: true,
    buffer: pngWithDpi,
    format: "png",
    ext: "png",
    mime: "image/png",
    quality: preset.id,
    dpi: preset.dpi,
    jpegQuality: null,
    width: pngInfo.width,
    height: effHeight,
    fallbackFromJpeg: wantFormat === "jpg"
  };
}

module.exports = {
  MIN_DPI,
  MAX_JPEG_HEIGHT,
  QUALITY_PRESETS,
  normalizeQualityId,
  getQualityPreset,
  dpiToPixelsPerMeter,
  buildPngPhysChunk,
  inspectPngBuffer,
  ensurePngDpi,
  readPngDpi,
  iterateJpegHeaderSegments,
  ensureJpegDpi,
  readJpegDpi,
  encodeScreenshotForQuality
};
