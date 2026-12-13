"use strict";

const zlib = require("zlib");

const MAX_STITCH_HEIGHT = 30000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precomputed IEEE 802.3 CRC32 lookup table for zero-dependency pure-Node PNG encoding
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

function crc32Update(crc, buf, offset = 0, len = buf.length - offset) {
  let c = (crc ^ 0xffffffff) >>> 0;
  const end = offset + len;
  for (let i = offset; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const len = dataBuf.length;
  const out = Buffer.allocUnsafe(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(typeAscii, 4, 4, "ascii");
  if (len > 0) {
    dataBuf.copy(out, 8, 0, len);
  }
  const crc = crc32Update(0, out, 4, 4 + len);
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

/**
 * Pure Node zero-dependency 8-bit RGBA PNG encoder.
 * Bypasses Chromium Canvas 16,384px texture limit (supports 18,000px ~ 30,000px+ heights cleanly).
 */
function encodePngRgba(rgbaBuf, width, height, { compressionLevel = 3, dpi = 300 } = {}) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!(w > 0 && h > 0)) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const rowBytes = w * 4;
  const needed = rowBytes * h;
  if (!Buffer.isBuffer(rgbaBuf) && !(rgbaBuf instanceof Uint8Array)) {
    throw new Error("rgbaBuf must be a Buffer or Uint8Array");
  }
  if (rgbaBuf.length < needed) {
    throw new Error(`rgbaBuf too small: got ${rgbaBuf.length}, expected >= ${needed}`);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // ColorType 6 = Truecolor with Alpha (RGBA)
  ihdr[10] = 0; // Deflate compression
  ihdr[11] = 0; // Adaptive filtering
  ihdr[12] = 0; // No interlace

  // Standard PNG pHYs chunk (minimum 300 DPI = 11811 px/m) so Word/PPT/PS/journals recognize crisp print density
  const phys = Buffer.allocUnsafe(9);
  const safeDpi = Math.max(300, Math.round(Number(dpi) || 300));
  const ppm = Math.round(safeDpi / 0.0254);
  phys.writeUInt32BE(ppm, 0);
  phys.writeUInt32BE(ppm, 4);
  phys[8] = 1; // unit = meters

  // Filter 1 (Sub) on each scanline gives fast compression on UI/text screenshots while remaining O(W*H)
  const strideWithFilter = rowBytes + 1;
  const rawScanlines = Buffer.allocUnsafe(strideWithFilter * h);
  const srcBuf = Buffer.isBuffer(rgbaBuf) ? rgbaBuf : Buffer.from(rgbaBuf.buffer, rgbaBuf.byteOffset, rgbaBuf.byteLength);

  for (let y = 0; y < h; y++) {
    const srcOff = y * rowBytes;
    const dstOff = y * strideWithFilter;
    rawScanlines[dstOff] = 1; // Filter type 1: Sub
    rawScanlines[dstOff + 1] = srcBuf[srcOff];
    rawScanlines[dstOff + 2] = srcBuf[srcOff + 1];
    rawScanlines[dstOff + 3] = srcBuf[srcOff + 2];
    rawScanlines[dstOff + 4] = srcBuf[srcOff + 3];
    for (let i = 4; i < rowBytes; i++) {
      rawScanlines[dstOff + 1 + i] = (srcBuf[srcOff + i] - srcBuf[srcOff + i - 4]) & 0xff;
    }
  }

  const deflated = zlib.deflateSync(rawScanlines, {
    level: Math.max(1, Math.min(9, compressionLevel | 0))
  });

  const chunks = [PNG_SIGNATURE, makePngChunk("IHDR", ihdr), makePngChunk("pHYs", phys)];
  const MAX_IDAT_CHUNK = 8 * 1024 * 1024;
  for (let off = 0; off < deflated.length; off += MAX_IDAT_CHUNK) {
    chunks.push(makePngChunk("IDAT", deflated.subarray(off, Math.min(deflated.length, off + MAX_IDAT_CHUNK))));
  }
  chunks.push(makePngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure Node PNG header inspector (fast O(1) width/height check without full inflate).
 */
function readPngDimensions(pngBuf) {
  if (!pngBuf || pngBuf.length < 24) return null;
  for (let i = 0; i < 8; i++) {
    if (pngBuf[i] !== PNG_SIGNATURE[i]) return null;
  }
  const chunkType = pngBuf.toString("ascii", 12, 16);
  if (chunkType !== "IHDR") return null;
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  const bitDepth = pngBuf[24];
  const colorType = pngBuf[25];
  return { width, height, bitDepth, colorType };
}

/**
 * Pure Node 8-bit PNG decoder (supports RGBA colorType=6 & RGB colorType=2 and all 5 PNG filters).
 * Enables slicing >16,384px tall PNGs for PP-OCRv6 and Paster without touching Chromium Canvas.
 */
function decodePngRgba(pngBuf) {
  const meta = readPngDimensions(pngBuf);
  if (!meta) throw new Error("Invalid PNG buffer");
  const { width, height, bitDepth, colorType } = meta;
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const interlace = pngBuf[28];
  if (interlace !== 0) {
    throw new Error("Interlaced PNG is not supported by fast slicer");
  }

  const idatParts = [];
  let pos = 8;
  while (pos + 8 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.toString("ascii", pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBuf.length) break;
    if (type === "IDAT") {
      idatParts.push(pngBuf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : 3;
  const srcRowBytes = width * bpp;
  const stride = srcRowBytes + 1;
  if (inflated.length < stride * height) {
    throw new Error("Truncated PNG IDAT stream");
  }

  const reconCurr = new Uint8Array(srcRowBytes);
  const reconPrev = new Uint8Array(srcRowBytes);
  const outRgba = Buffer.allocUnsafe(width * height * 4);

  for (let y = 0; y < height; y++) {
    const inOff = y * stride;
    const filter = inflated[inOff];
    const lineOff = inOff + 1;

    for (let i = 0; i < srcRowBytes; i++) {
      const raw = inflated[lineOff + i];
      const left = i >= bpp ? reconCurr[i - bpp] : 0;
      const up = y > 0 ? reconPrev[i] : 0;
      const upLeft = (y > 0 && i >= bpp) ? reconPrev[i - bpp] : 0;
      let val = raw;
      if (filter === 1) val = (raw + left) & 0xff;
      else if (filter === 2) val = (raw + up) & 0xff;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      reconCurr[i] = val;
    }

    const dstRowOff = y * width * 4;
    if (bpp === 4) {
      Buffer.from(reconCurr.buffer, reconCurr.byteOffset, srcRowBytes).copy(outRgba, dstRowOff);
    } else {
      for (let x = 0, si = 0, di = dstRowOff; x < width; x++, si += 3, di += 4) {
        outRgba[di] = reconCurr[si];
        outRgba[di + 1] = reconCurr[si + 1];
        outRgba[di + 2] = reconCurr[si + 2];
        outRgba[di + 3] = 255;
      }
    }
    reconPrev.set(reconCurr);
  }

  return { width, height, rgba: outRgba };
}

/**
 * Converts 32bpp BGRA (Win32 GDI BitBlt) or RGBA buffer into a clean standalone opaque RGBA Buffer.
 */
function normalizeFrameToRgba(srcBuf, width, height, { pixelFormat = "rgba", byteOffset = 0 } = {}) {
  const pixelBytes = width * height * 4;
  if (!srcBuf || srcBuf.length < byteOffset + pixelBytes) {
    throw new Error(`Frame buffer too small: length=${srcBuf ? srcBuf.length : 0}, need=${byteOffset + pixelBytes}`);
  }
  const out = Buffer.allocUnsafe(pixelBytes);
  if (pixelFormat === "bgra") {
    for (let si = byteOffset, di = 0; di < pixelBytes; si += 4, di += 4) {
      out[di] = srcBuf[si + 2];
      out[di + 1] = srcBuf[si + 1];
      out[di + 2] = srcBuf[si];
      out[di + 3] = 255;
    }
  } else {
    srcBuf.copy(out, 0, byteOffset, byteOffset + pixelBytes);
    for (let di = 3; di < pixelBytes; di += 4) {
      out[di] = 255;
    }
  }
  return out;
}

/**
 * Lightweight box-sampled thumbnail generator for Snipper floating live preview strip.
 */
function generateThumbnailRgba(rgbaBuf, srcW, srcH, { maxWidth = 132, maxHeight = 360 } = {}) {
  if (!(srcW > 0 && srcH > 0)) {
    return { width: 1, height: 1, rgba: Buffer.from([0, 0, 0, 0]) };
  }
  const scale = Math.min(1, maxWidth / srcW, maxHeight / srcH);
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const out = Buffer.allocUnsafe(dstW * dstH * 4);

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor((dy * srcH) / dstH);
    const sy1 = Math.max(sy0 + 1, Math.min(srcH, Math.floor(((dy + 1) * srcH) / dstH)));
    const sampleYStep = Math.max(1, Math.floor((sy1 - sy0) / 3));

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor((dx * srcW) / dstW);
      const sx1 = Math.max(sx0 + 1, Math.min(srcW, Math.floor(((dx + 1) * srcW) / dstW)));
      const sampleXStep = Math.max(1, Math.floor((sx1 - sx0) / 3));

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += sampleYStep) {
        const rowOff = sy * srcW * 4;
        for (let sx = sx0; sx < sx1; sx += sampleXStep) {
          const p = rowOff + sx * 4;
          rSum += rgbaBuf[p];
          gSum += rgbaBuf[p + 1];
          bSum += rgbaBuf[p + 2];
          count++;
        }
      }
      const di = (dy * dstW + dx) * 4;
      out[di] = Math.round(rSum / count);
      out[di + 1] = Math.round(gSum / count);
      out[di + 2] = Math.round(bSum / count);
      out[di + 3] = 255;
    }
  }
  return { width: dstW, height: dstH, rgba: out };
}

function encodeThumbnailDataUrl(rgbaBuf, srcW, srcH, opts = {}) {
  const thumb = generateThumbnailRgba(rgbaBuf, srcW, srcH, opts);
  const compressionLevel = typeof opts.compressionLevel === "number" ? opts.compressionLevel : 1;
  const pngBuffer = encodePngRgba(thumb.rgba, thumb.width, thumb.height, { compressionLevel });
  return {
    width: thumb.width,
    height: thumb.height,
    pngBuffer,
    dataUrl: `data:image/png;base64,${pngBuffer.toString("base64")}`
  };
}

/**
 * Zero-copy vertical row crop on an RGBA buffer + lossless PNG encode.
 */
function cropRgbaRows(rgbaBuf, width, fullHeight, cropTop = 0, cropBottom = fullHeight, { encodePng = true, compressionLevel = 3 } = {}) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(fullHeight));
  if (!(w > 0 && h > 0)) {
    throw new Error(`Invalid source dimensions for cropRgbaRows: ${width}x${fullHeight}`);
  }
  const minH = Math.min(h, 24);
  let y0 = Math.max(0, Math.min(h - minH, Math.round(Number(cropTop) || 0)));
  let y1 = Math.max(y0 + minH, Math.min(h, Math.round(cropBottom === undefined || cropBottom === null ? h : Number(cropBottom))));
  const outH = y1 - y0;
  const rowBytes = w * 4;
  const subRgba = rgbaBuf.subarray(y0 * rowBytes, y1 * rowBytes);
  const pngBuffer = encodePng ? encodePngRgba(subRgba, w, outH, { compressionLevel }) : null;
  return {
    width: w,
    height: outH,
    cropTop: y0,
    cropBottom: y1,
    isTrimmed: y0 > 0 || y1 < h,
    rgba: subRgba,
    pngBuffer
  };
}

/**
 * Slices tall RGBA buffers vertically with configurable overlap (for PP-OCRv6 high-recall long-image OCR).
 */
function sliceRgbaVertical(rgbaBuf, width, height, { sliceHeight = 1800, overlap = 160, compressionLevel = 2 } = {}) {
  const step = Math.max(256, sliceHeight - overlap);
  const slices = [];
  const rowBytes = width * 4;
  let y0 = 0;
  let idx = 0;
  while (y0 < height) {
    let y1 = Math.min(height, y0 + sliceHeight);
    if (height - y1 > 0 && height - y1 < Math.max(180, overlap)) {
      y1 = height;
    }
    const sh = y1 - y0;
    const subRgba = rgbaBuf.subarray(y0 * rowBytes, y1 * rowBytes);
    const pngBuffer = encodePngRgba(subRgba, width, sh, { compressionLevel });
    slices.push({
      index: idx++,
      offsetY: y0,
      endY: y1,
      width,
      height: sh,
      overlapTop: y0 > 0 ? overlap : 0,
      pngBuffer,
      dataUrl: `data:image/png;base64,${pngBuffer.toString("base64")}`
    });
    if (y1 >= height) break;
    y0 += step;
  }
  return slices;
}

function slicePngBufferForOcr(pngBuf, { thresholdHeight = 2400, sliceHeight = 1800, overlap = 160 } = {}) {
  const dim = readPngDimensions(pngBuf);
  if (!dim || dim.height <= thresholdHeight) {
    return {
      sliced: false,
      width: dim ? dim.width : 0,
      height: dim ? dim.height : 0,
      slices: []
    };
  }
  const decoded = decodePngRgba(pngBuf);
  const slices = sliceRgbaVertical(decoded.rgba, decoded.width, decoded.height, { sliceHeight, overlap });
  return {
    sliced: true,
    width: decoded.width,
    height: decoded.height,
    slices
  };
}

function getTrimBounds(width, trimLeft = 8, trimRight = 24) {
  if (width > trimLeft + trimRight + 24) {
    return { xStart: trimLeft, xEnd: width - trimRight };
  }
  const l = Math.min(4, Math.floor(width * 0.06));
  const r = Math.min(8, Math.floor(width * 0.1));
  return { xStart: l, xEnd: Math.max(l + 4, width - r) };
}

/**
 * Fast subsampled RGB Mean Absolute Difference between two raw frames (supports 'rgba' or 'bgra').
 */
function computeFrameMad(
  frameA,
  frameB,
  width,
  height,
  { pixelFormat = "rgba", byteOffsetA = 0, byteOffsetB = 0, trimLeft = 8, trimRight = 24, stepX = 3, stepY = 2, yStart = 0, yEnd = height } = {}
) {
  const { xStart, xEnd } = getTrimBounds(width, trimLeft, trimRight);
  const rOff = pixelFormat === "bgra" ? 2 : 0;
  const bOff = pixelFormat === "bgra" ? 0 : 2;
  const y0 = Math.max(0, yStart | 0);
  const y1 = Math.min(height, yEnd | 0);
  let diffSum = 0;
  let samples = 0;

  for (let y = y0; y < y1; y += stepY) {
    const rowOffA = byteOffsetA + y * width * 4;
    const rowOffB = byteOffsetB + y * width * 4;
    for (let x = xStart; x < xEnd; x += stepX) {
      const pA = rowOffA + x * 4;
      const pB = rowOffB + x * 4;
      diffSum +=
        Math.abs(frameA[pA + rOff] - frameB[pB + rOff]) +
        Math.abs(frameA[pA + 1] - frameB[pB + 1]) +
        Math.abs(frameA[pA + bOff] - frameB[pB + bOff]);
      samples += 3;
    }
  }
  return samples > 0 ? diffSum / samples : 0;
}

function areFramesSettled(frameA, frameB, width, height, opts = {}) {
  const threshold = typeof opts.settleMadThreshold === "number" ? opts.settleMadThreshold : 1.2;
  const mad = computeFrameMad(frameA, frameB, width, height, opts);
  return { settled: mad <= threshold, mad };
}

/**
 * Polls captureFrameFn at ~25-35ms intervals (up to ~220ms) until two consecutive frames settle,
 * filtering out browser smooth-scroll / inertial motion-blurred intermediate frames.
 */
async function waitForSettledFrame(
  captureFrameFn,
  {
    width,
    height,
    pixelFormat = "bgra",
    byteOffset = 0,
    pollIntervalMs = 30,
    maxWaitMs = 215,
    settleMadThreshold = 1.2,
    trimLeft = 8,
    trimRight = 24,
    sleepFn = (ms) => new Promise((r) => setTimeout(r, ms))
  } = {}
) {
  const t0 = Date.now();
  let prevFrame = await captureFrameFn();
  if (!prevFrame) return { frame: null, settled: false, mad: Infinity, polls: 1, elapsedMs: Date.now() - t0 };

  let polls = 1;
  let lastMad = Infinity;
  while (Date.now() - t0 < maxWaitMs) {
    await sleepFn(pollIntervalMs);
    const nextFrame = await captureFrameFn();
    polls++;
    if (!nextFrame) break;
    const check = areFramesSettled(prevFrame, nextFrame, width, height, {
      pixelFormat,
      byteOffsetA: byteOffset,
      byteOffsetB: byteOffset,
      settleMadThreshold,
      trimLeft,
      trimRight
    });
    lastMad = check.mad;
    prevFrame = nextFrame;
    if (check.settled) {
      return { frame: nextFrame, settled: true, mad: lastMad, polls, elapsedMs: Date.now() - t0 };
    }
  }
  return { frame: prevFrame, settled: false, mad: lastMad, polls, elapsedMs: Date.now() - t0 };
}

class FrameSettleGate {
  constructor({ width, height, pixelFormat = "rgba", settleMadThreshold = 1.2, trimLeft = 8, trimRight = 24 } = {}) {
    this.width = width;
    this.height = height;
    this.pixelFormat = pixelFormat;
    this.settleMadThreshold = settleMadThreshold;
    this.trimLeft = trimLeft;
    this.trimRight = trimRight;
    this.prevFrame = null;
  }

  reset() {
    this.prevFrame = null;
  }

  push(frameBuf, byteOffset = 0) {
    const copy = Buffer.from(frameBuf.subarray(byteOffset, byteOffset + this.width * this.height * 4));
    if (!this.prevFrame) {
      this.prevFrame = copy;
      return { settled: false, mad: Infinity };
    }
    const res = areFramesSettled(this.prevFrame, copy, this.width, this.height, {
      pixelFormat: this.pixelFormat,
      settleMadThreshold: this.settleMadThreshold,
      trimLeft: this.trimLeft,
      trimRight: this.trimRight
    });
    this.prevFrame = copy;
    return res;
  }
}

function rowRgbMadRgba(bufA, rowA, bufB, rowB, width, xStart, xEnd, stepX = 1) {
  const offA = rowA * width * 4;
  const offB = rowB * width * 4;
  let sum = 0;
  let count = 0;
  for (let x = xStart; x < xEnd; x += stepX) {
    const pA = offA + x * 4;
    const pB = offB + x * 4;
    sum +=
      Math.abs(bufA[pA] - bufB[pB]) +
      Math.abs(bufA[pA + 1] - bufB[pB + 1]) +
      Math.abs(bufA[pA + 2] - bufB[pB + 2]);
    count += 3;
  }
  return count > 0 ? sum / count : 0;
}

function measureRowUniformityAndMeanRgba(buf, row, width, xStart, xEnd) {
  const off = row * width * 4;
  let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
  let rSum = 0, gSum = 0, bSum = 0, n = 0;
  const step = Math.max(1, Math.floor((xEnd - xStart) / 96));
  for (let x = xStart; x < xEnd; x += step) {
    const p = off + x * 4;
    const r = buf[p];
    const g = buf[p + 1];
    const b = buf[p + 2];
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
    rSum += r;
    gSum += g;
    bSum += b;
    n++;
  }
  const spread = Math.max(rMax - rMin, gMax - gMin, bMax - bMin);
  return {
    spread,
    r: n > 0 ? rSum / n : 0,
    g: n > 0 ? gSum / n : 0,
    b: n > 0 ? bSum / n : 0
  };
}

function estimateDominantBackgroundRgb(buf, width, y0, y1, xStart, xEnd) {
  const counts = new Int32Array(4096);
  const sumR = new Float64Array(4096);
  const sumG = new Float64Array(4096);
  const sumB = new Float64Array(4096);
  const stepY = Math.max(1, Math.floor((y1 - y0) / 48));
  const stepX = Math.max(1, Math.floor((xEnd - xStart) / 48));
  let bestBucket = 0;
  let bestCount = -1;

  for (let y = y0; y < y1; y += stepY) {
    const rowOff = y * width * 4;
    for (let x = xStart; x < xEnd; x += stepX) {
      const p = rowOff + x * 4;
      const r = buf[p];
      const g = buf[p + 1];
      const b = buf[p + 2];
      const idx = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const c = ++counts[idx];
      sumR[idx] += r;
      sumG[idx] += g;
      sumB[idx] += b;
      if (c > bestCount) {
        bestCount = c;
        bestBucket = idx;
      }
    }
  }
  if (bestCount <= 0) return { r: 255, g: 255, b: 255 };
  return {
    r: sumR[bestBucket] / bestCount,
    g: sumG[bestBucket] / bestCount,
    b: sumB[bestBucket] / bestCount
  };
}

const STRIP_COUNT = 8;

function computeStripBounds(xStart, xEnd, stripCount = STRIP_COUNT) {
  const innerW = Math.max(stripCount, xEnd - xStart);
  const bounds = new Array(stripCount);
  for (let s = 0; s < stripCount; s++) {
    const sx0 = xStart + Math.floor((s * innerW) / stripCount);
    const sx1 = Math.max(sx0 + 1, xStart + Math.floor(((s + 1) * innerW) / stripCount));
    bounds[s] = { x0: sx0, x1: sx1 };
  }
  return bounds;
}

function extractBodyRowFeatures(rgbaBuf, width, bodyTop, bodyH, xStart, xEnd) {
  const BUCKETS = STRIP_COUNT;
  const buckets = new Float32Array(bodyH * BUCKETS);
  const stripHGrad = new Float32Array(bodyH * BUCKETS);
  const stripVGrad = new Float32Array(bodyH * BUCKETS);
  const stripIsAnchor = new Uint8Array(bodyH * BUCKETS);
  const hGrad = new Float32Array(bodyH);
  const vGrad = new Float32Array(bodyH);
  const activity = new Float32Array(bodyH);
  const isAnchor = new Uint8Array(bodyH);

  const innerW = Math.max(BUCKETS, xEnd - xStart);
  const stepX = innerW > 640 ? 2 : 1;
  const stripBounds = computeStripBounds(xStart, xEnd, BUCKETS);
  let anchorCount = 0;

  for (let r = 0; r < bodyH; r++) {
    const y = bodyTop + r;
    const rowOff = y * width * 4;
    const prevRowOff = y > 0 ? (y - 1) * width * 4 : rowOff;

    let hSum = 0;
    let hCount = 0;
    let vSum = 0;
    let vCount = 0;

    for (let b = 0; b < BUCKETS; b++) {
      const bx0 = stripBounds[b].x0;
      const bx1 = stripBounds[b].x1;
      let bLumaSum = 0;
      let bN = 0;
      let bHSum = 0;
      let bHCount = 0;
      let bVSum = 0;
      let bVCount = 0;

      for (let x = bx0; x < bx1; x += stepX) {
        const p = rowOff + x * 4;
        const R = rgbaBuf[p];
        const G = rgbaBuf[p + 1];
        const B = rgbaBuf[p + 2];
        bLumaSum += (R * 77 + G * 150 + B * 29) >> 8;
        bN++;

        if (x >= xStart + 2) {
          const pLeft = p - 8;
          const hd =
            Math.abs(R - rgbaBuf[pLeft]) +
            Math.abs(G - rgbaBuf[pLeft + 1]) +
            Math.abs(B - rgbaBuf[pLeft + 2]);
          bHSum += hd;
          bHCount += 3;
        }

        if (r > 0) {
          const pUp = prevRowOff + x * 4;
          const vd =
            Math.abs(R - rgbaBuf[pUp]) +
            Math.abs(G - rgbaBuf[pUp + 1]) +
            Math.abs(B - rgbaBuf[pUp + 2]);
          bVSum += vd;
          bVCount += 3;
        }
      }
      const idx = r * BUCKETS + b;
      buckets[idx] = bN > 0 ? bLumaSum / bN : 0;
      const bHg = bHCount > 0 ? bHSum / bHCount : 0;
      const bVg = bVCount > 0 ? bVSum / bVCount : 0;
      stripHGrad[idx] = bHg;
      stripVGrad[idx] = bVg;
      if (bHg + bVg * 1.25 >= 2.1) {
        stripIsAnchor[idx] = 1;
      }
      hSum += bHSum;
      hCount += bHCount;
      vSum += bVSum;
      vCount += bVCount;
    }

    const hg = hCount > 0 ? hSum / hCount : 0;
    const vg = vCount > 0 ? vSum / vCount : 0;
    const act = hg + vg * 1.25;
    hGrad[r] = hg;
    vGrad[r] = vg;
    activity[r] = act;
    if (act >= 2.1) {
      isAnchor[r] = 1;
      anchorCount++;
    }
  }

  return {
    buckets,
    stripHGrad,
    stripVGrad,
    stripIsAnchor,
    hGrad,
    vGrad,
    activity,
    isAnchor,
    anchorCount
  };
}

/**
 * Pure Node Long Screenshot Stitcher with:
 * 1. Sticky Header / Footer auto-peeling & monotonic static row mask
 * 2. Left/Right edge & scrollbar column exclusion
 * 3. Frame-settle gate helpers
 * 4. Multi-block coarse-to-fine row feature + 2D RGB MAD verification, reachedEnd & fastScrollWarning
 * 5. Minimum-energy blank-line hard-cut seam selection (ZERO alpha feathering / ghosting)
 */
class ScrollStitcher {
  constructor({
    width,
    frameHeight,
    pixelFormat = "rgba",
    maxHeight = MAX_STITCH_HEIGHT,
    trimLeft = 8,
    trimRight = 24,
    stickyMadThreshold = 2.5,
    unchangedMadThreshold = 1.15,
    endRepeatThreshold = 2,
    maxScrollRatio = 0.85,
    rejectMadThreshold = 15.5
  } = {}) {
    if (!(width > 0 && frameHeight > 0)) {
      throw new Error(`Invalid ScrollStitcher dimensions: ${width}x${frameHeight}`);
    }
    this.width = Math.floor(width);
    this.frameHeight = Math.floor(frameHeight);
    this.pixelFormat = pixelFormat === "bgra" ? "bgra" : "rgba";
    this.maxHeight = Math.max(this.frameHeight, Math.min(MAX_STITCH_HEIGHT, Math.floor(maxHeight)));
    this.trimLeft = trimLeft;
    this.trimRight = trimRight;
    this.stickyMadThreshold = stickyMadThreshold;
    this.unchangedMadThreshold = unchangedMadThreshold;
    this.endRepeatThreshold = Math.max(1, endRepeatThreshold | 0);
    this.maxScrollRatio = Math.max(0.35, Math.min(0.92, maxScrollRatio));
    this.rejectMadThreshold = rejectMadThreshold;

    const { xStart, xEnd } = getTrimBounds(this.width, this.trimLeft, this.trimRight);
    this.xStart = xStart;
    this.xEnd = xEnd;
    this.stripCount = STRIP_COUNT;
    this.stripBounds = computeStripBounds(this.xStart, this.xEnd, this.stripCount);
    this.rowBytes = this.width * 4;

    const initialCapRows = Math.min(this.maxHeight, Math.max(this.frameHeight * 4, 2048));
    this.capacityRows = initialCapRows;
    this.canvasBuf = Buffer.allocUnsafe(this.capacityRows * this.rowBytes);

    this.writeY = 0;
    this.frameCount = 0;
    this.acceptedScrollSteps = 0;
    this.firstFrame = null;
    this.lastAcceptedFrame = null;
    this.lastAcceptedFeat = null;

    this.staticTopMask = new Uint8Array(this.frameHeight).fill(1);
    this.staticBottomMask = new Uint8Array(this.frameHeight).fill(1);
    this.staticStripTopMask = Array.from({ length: STRIP_COUNT }, () => new Uint8Array(this.frameHeight).fill(1));
    this.staticStripBottomMask = Array.from({ length: STRIP_COUNT }, () => new Uint8Array(this.frameHeight).fill(1));
    this.stickyTop = 0;
    this.stickyBottom = 0;
    this.stripStickyTop = new Int32Array(STRIP_COUNT);
    this.stripStickyBottom = new Int32Array(STRIP_COUNT);
    this.stripFullStatic = new Uint8Array(STRIP_COUNT);
    this.appliedStickyTop = 0;
    this.appliedStickyBottom = 0;
    this.stickyInitialized = false;

    this.unchangedCount = 0;
    this.reachedEnd = false;
    this.reachedMaxHeight = false;
    this.fastScrollWarning = false;
    this.reverseScrollWarning = false;
    this.lostOverlap = false;
    this.reanchorState = null; // { frame, feat, offsetBeforeFrontier, bodyTop, bodyBottom }
    this.lockedDirection = null; // null -> locks to "down" or "up" on first accepted scroll step
    this.totalScrolledDy = 0;
    this.lastDy = 0;
    this.lastConfidence = 1;
    this.finalizedResult = null;
  }

  _ensureRowCapacity(neededRows) {
    const clampedNeeded = Math.min(this.maxHeight + this.frameHeight, neededRows);
    if (clampedNeeded <= this.capacityRows) return;
    let nextCap = this.capacityRows;
    while (nextCap < clampedNeeded) {
      nextCap = Math.min(this.maxHeight + this.frameHeight, nextCap * 2);
      if (nextCap >= this.maxHeight + this.frameHeight) break;
    }
    const nextBuf = Buffer.allocUnsafe(nextCap * this.rowBytes);
    this.canvasBuf.copy(nextBuf, 0, 0, this.writeY * this.rowBytes);
    this.canvasBuf = nextBuf;
    this.capacityRows = nextCap;
  }

  getPreviewHeight() {
    if (this.frameCount === 0) return 0;
    if (this.acceptedScrollSteps === 0) return this.frameHeight;
    if (this.lockedDirection === "up") {
      return Math.min(this.maxHeight, this.writeY + this.appliedStickyTop);
    }
    return Math.min(this.maxHeight, this.writeY + this.appliedStickyBottom);
  }

  _getMaxNonFullStaticStripTop(stripStickyTop = this.stripStickyTop, stripFullStatic = this.stripFullStatic) {
    let maxTop = this.stickyTop;
    for (let s = 0; s < this.stripCount; s++) {
      if (stripFullStatic && stripFullStatic[s]) continue;
      if (stripStickyTop && stripStickyTop[s] > maxTop) maxTop = stripStickyTop[s];
    }
    return maxTop;
  }

  _getMaxNonFullStaticStripBottom(stripStickyBottom = this.stripStickyBottom, stripFullStatic = this.stripFullStatic) {
    let maxBot = this.stickyBottom;
    for (let s = 0; s < this.stripCount; s++) {
      if (stripFullStatic && stripFullStatic[s]) continue;
      if (stripStickyBottom && stripStickyBottom[s] > maxBot) maxBot = stripStickyBottom[s];
    }
    return maxBot;
  }

  _detectStickyCandidate(currFrame) {
    const H = this.frameHeight;
    const W = this.width;
    const maxSticky = Math.floor(H * 0.36);

    const nextTopMask = new Uint8Array(this.staticTopMask);
    const nextBottomMask = new Uint8Array(this.staticBottomMask);

    let rawTop = 0;
    for (let y = 0; y < maxSticky; y++) {
      if (nextTopMask[y]) {
        const mad0 = rowRgbMadRgba(this.firstFrame, y, currFrame, y, W, this.xStart, this.xEnd, 2);
        const madPrev = rowRgbMadRgba(this.lastAcceptedFrame, y, currFrame, y, W, this.xStart, this.xEnd, 2);
        if (mad0 < this.stickyMadThreshold && madPrev < this.stickyMadThreshold) {
          continue;
        }
        nextTopMask[y] = 0;
      }
    }
    while (rawTop < maxSticky && nextTopMask[rawTop] === 1) {
      rawTop++;
    }

    let rawBottom = 0;
    for (let k = 0; k < maxSticky; k++) {
      const y = H - 1 - k;
      if (nextBottomMask[y]) {
        const mad0 = rowRgbMadRgba(this.firstFrame, y, currFrame, y, W, this.xStart, this.xEnd, 2);
        const madPrev = rowRgbMadRgba(this.lastAcceptedFrame, y, currFrame, y, W, this.xStart, this.xEnd, 2);
        if (mad0 < this.stickyMadThreshold && madPrev < this.stickyMadThreshold) {
          continue;
        }
        nextBottomMask[y] = 0;
      }
    }
    while (rawBottom < maxSticky && nextBottomMask[H - 1 - rawBottom] === 1) {
      rawBottom++;
    }

    // Distinguish true fixed toolbars/headers/footers from scrolling uniform page background margins!
    const midY0 = Math.min(H - 1, rawTop);
    const midY1 = Math.max(midY0 + 1, H - rawBottom);
    const bodyBg = estimateDominantBackgroundRgb(currFrame, W, midY0, midY1, this.xStart, this.xEnd);

    let refinedTop = rawTop;
    while (refinedTop > 0) {
      const u = measureRowUniformityAndMeanRgba(this.firstFrame, refinedTop - 1, W, this.xStart, this.xEnd);
      const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
      if (u.spread <= 2.4 && bgDist <= 2.6) {
        refinedTop--;
      } else {
        break;
      }
    }

    let refinedBottom = rawBottom;
    while (refinedBottom > 0) {
      const y = H - refinedBottom;
      const u = measureRowUniformityAndMeanRgba(currFrame, y, W, this.xStart, this.xEnd);
      const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
      if (u.spread <= 2.4 && bgDist <= 2.6) {
        refinedBottom--;
      } else {
        break;
      }
    }

    // Once Frame 1 has locked stickyTop/stickyBottom, never expand sticky bounds into already-stitched body rows
    if (this.stickyInitialized) {
      refinedTop = Math.min(this.stickyTop, refinedTop);
      refinedBottom = Math.min(this.stickyBottom, refinedBottom);
    }

    if (H - refinedTop - refinedBottom < Math.max(32, Math.floor(H * 0.25))) {
      refinedTop = 0;
      refinedBottom = 0;
    }

    // 2D Strip-Aware Static Overlay Mask (S = 8 vertical strips across [xStart, xEnd]):
    // Catches partial-width floating search capsules / corner FABs without full-width peeling!
    const maxStripSticky = Math.floor(H * 0.28);
    const stripMadThresh = 2.8;
    const maxFloatGap = Math.min(40, Math.floor(H * 0.12));
    const nextStripTopMask = new Array(this.stripCount);
    const nextStripBottomMask = new Array(this.stripCount);
    const stripStickyTop = new Int32Array(this.stripCount);
    const stripStickyBottom = new Int32Array(this.stripCount);
    const stripFullStatic = new Uint8Array(this.stripCount);

    for (let s = 0; s < this.stripCount; s++) {
      const { x0: sx0, x1: sx1 } = this.stripBounds[s];
      const sStepX = sx1 - sx0 > 96 ? 2 : 1;
      const tMask = new Uint8Array(this.staticStripTopMask[s]);
      const bMask = new Uint8Array(this.staticStripBottomMask[s]);

      for (let y = 0; y < maxStripSticky; y++) {
        if (tMask[y]) {
          const m0 = rowRgbMadRgba(this.firstFrame, y, currFrame, y, W, sx0, sx1, sStepX);
          const mP = rowRgbMadRgba(this.lastAcceptedFrame, y, currFrame, y, W, sx0, sx1, sStepX);
          if (!(m0 < stripMadThresh && mP < stripMadThresh)) {
            tMask[y] = 0;
          }
        }
      }
      for (let k = 0; k < maxStripSticky; k++) {
        const y = H - 1 - k;
        if (bMask[y]) {
          const m0 = rowRgbMadRgba(this.firstFrame, y, currFrame, y, W, sx0, sx1, sStepX);
          const mP = rowRgbMadRgba(this.lastAcceptedFrame, y, currFrame, y, W, sx0, sx1, sStepX);
          if (!(m0 < stripMadThresh && mP < stripMadThresh)) {
            bMask[y] = 0;
          }
        }
      }

      // Identify full-height static sidebars (static through the middle band too) so they don't inflate cut guards
      let midStaticHits = 0;
      let midProbes = 0;
      const midSpan = H - 2 * maxStripSticky;
      if (midSpan >= 16) {
        for (let p = 0; p < 8; p++) {
          const py = maxStripSticky + Math.floor(((p + 0.5) * midSpan) / 8);
          if (py < 0 || py >= H) continue;
          midProbes++;
          const m0 = rowRgbMadRgba(this.firstFrame, py, currFrame, py, W, sx0, sx1, sStepX);
          const mP = rowRgbMadRgba(this.lastAcceptedFrame, py, currFrame, py, W, sx0, sx1, sStepX);
          if (m0 < stripMadThresh && mP < stripMadThresh) midStaticHits++;
        }
      }
      if (midProbes >= 6 && midStaticHits >= midProbes - 1) {
        stripFullStatic[s] = 1;
      }

      // Contiguous top run anchored at y=0
      let rawSTop = 0;
      while (rawSTop < maxStripSticky && tMask[rawSTop] === 1) rawSTop++;
      let refSTop = rawSTop;
      while (refSTop > 0) {
        const u = measureRowUniformityAndMeanRgba(this.firstFrame, refSTop - 1, W, sx0, sx1);
        const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
        if (u.spread <= 2.4 && bgDist <= 2.6) refSTop--;
        else break;
      }
      let sTop = refSTop;

      // Also detect detached floating top capsule (e.g. position:fixed; top:12px with cards scrolling behind gap)
      let scanY = rawSTop;
      while (scanY < maxStripSticky) {
        while (scanY < maxStripSticky && tMask[scanY] === 0) scanY++;
        if (scanY >= maxStripSticky || scanY - rawSTop > maxFloatGap) break;
        const runStart = scanY;
        while (scanY < maxStripSticky && tMask[scanY] === 1) scanY++;
        let runEnd = scanY;
        while (runEnd > runStart) {
          const u = measureRowUniformityAndMeanRgba(currFrame, runEnd - 1, W, sx0, sx1);
          const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
          if (u.spread <= 2.4 && bgDist <= 2.6) runEnd--;
          else break;
        }
        if (runEnd - runStart >= 10) {
          let nonBgRows = 0;
          for (let ry = runStart; ry < runEnd; ry++) {
            const u = measureRowUniformityAndMeanRgba(currFrame, ry, W, sx0, sx1);
            const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
            if (u.spread > 2.4 || bgDist > 2.6) nonBgRows++;
          }
          if (nonBgRows >= 4 && runEnd > sTop) {
            sTop = runEnd;
          }
        }
      }

      // Contiguous bottom run anchored at y=H-1 + detached floating bottom element
      let rawSBot = 0;
      while (rawSBot < maxStripSticky && bMask[H - 1 - rawSBot] === 1) rawSBot++;
      let refSBot = rawSBot;
      while (refSBot > 0) {
        const ry = H - refSBot;
        const u = measureRowUniformityAndMeanRgba(currFrame, ry, W, sx0, sx1);
        const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
        if (u.spread <= 2.4 && bgDist <= 2.6) refSBot--;
        else break;
      }
      let sBot = refSBot;

      let scanK = rawSBot;
      while (scanK < maxStripSticky) {
        while (scanK < maxStripSticky && bMask[H - 1 - scanK] === 0) scanK++;
        if (scanK >= maxStripSticky || scanK - rawSBot > maxFloatGap) break;
        const runStart = scanK;
        while (scanK < maxStripSticky && bMask[H - 1 - scanK] === 1) scanK++;
        let runEnd = scanK;
        while (runEnd > runStart) {
          const ry = H - runEnd;
          const u = measureRowUniformityAndMeanRgba(currFrame, ry, W, sx0, sx1);
          const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
          if (u.spread <= 2.4 && bgDist <= 2.6) runEnd--;
          else break;
        }
        if (runEnd - runStart >= 10) {
          let nonBgRows = 0;
          for (let rk = runStart; rk < runEnd; rk++) {
            const u = measureRowUniformityAndMeanRgba(currFrame, H - 1 - rk, W, sx0, sx1);
            const bgDist = (Math.abs(u.r - bodyBg.r) + Math.abs(u.g - bodyBg.g) + Math.abs(u.b - bodyBg.b)) / 3;
            if (u.spread > 2.4 || bgDist > 2.6) nonBgRows++;
          }
          if (nonBgRows >= 4 && runEnd > sBot) {
            sBot = runEnd;
          }
        }
      }

      if (refinedTop === 0 && sTop < 8) sTop = 0;
      if (refinedBottom === 0 && sBot < 8) sBot = 0;

      if (this.stickyInitialized) {
        sTop = Math.min(this.stripStickyTop[s], sTop);
        sBot = Math.min(this.stripStickyBottom[s], sBot);
      }

      sTop = Math.max(refinedTop, sTop);
      sBot = Math.max(refinedBottom, sBot);
      if (H - sTop - sBot < Math.max(32, Math.floor(H * 0.25))) {
        sTop = refinedTop;
        sBot = refinedBottom;
      }

      nextStripTopMask[s] = tMask;
      nextStripBottomMask[s] = bMask;
      stripStickyTop[s] = sTop;
      stripStickyBottom[s] = sBot;
    }

    return {
      stickyTop: refinedTop,
      stickyBottom: refinedBottom,
      nextTopMask,
      nextBottomMask,
      stripStickyTop,
      stripStickyBottom,
      stripFullStatic,
      nextStripTopMask,
      nextStripBottomMask
    };
  }

  _findDisplacement(
    prevFrame,
    currFrame,
    bodyTop,
    bodyBottom,
    prevFeatOpt = null,
    currFeatOpt = null,
    {
      prevBodyTop = bodyTop,
      currBodyTop = bodyTop,
      stripStickyTop = this.stripStickyTop,
      stripStickyBottom = this.stripStickyBottom
    } = {}
  ) {
    const bodyH = bodyBottom - bodyTop;
    if (bodyH < 24) return null;

    const prevFeat =
      prevFeatOpt || extractBodyRowFeatures(prevFrame, this.width, prevBodyTop, bodyH, this.xStart, this.xEnd);
    const currFeat =
      currFeatOpt || extractBodyRowFeatures(currFrame, this.width, currBodyTop, bodyH, this.xStart, this.xEnd);

    const H = this.frameHeight;
    const stickyBottom = Math.max(0, H - bodyBottom);
    const S = this.stripCount;

    // Per-strip valid row range inside [0, bodyH), masking partial-width floating capsules/FABs
    const sTop = new Int32Array(S);
    const sBot = new Int32Array(S);
    for (let s = 0; s < S; s++) {
      const stTop = stripStickyTop ? stripStickyTop[s] : bodyTop;
      const stBot = stripStickyBottom ? stripStickyBottom[s] : stickyBottom;
      let t = Math.max(0, stTop - bodyTop);
      let b = Math.min(bodyH, bodyH - Math.max(0, stBot - stickyBottom));
      if (b - t < Math.max(16, Math.floor(bodyH * 0.25))) {
        t = 0;
        b = bodyH;
      }
      sTop[s] = t;
      sBot[s] = b;
    }

    let globalContentStrips = 0;
    for (let s = 0; s < S; s++) {
      let pa = 0;
      let ca = 0;
      for (let r = sTop[s]; r < sBot[s]; r++) {
        const idx = r * S + s;
        if (prevFeat.stripIsAnchor[idx]) pa++;
        if (currFeat.stripIsAnchor[idx]) ca++;
      }
      if (pa >= 2 || ca >= 2) globalContentStrips++;
    }

    const maxDy = Math.max(1, Math.floor(bodyH * this.maxScrollRatio));
    const minOvH = Math.max(14, Math.floor(bodyH * 0.13));
    const hasRichAnchors = prevFeat.anchorCount >= 10 || currFeat.anchorCount >= 10;
    const minRequiredAnchors = hasRichAnchors
      ? 4
      : Math.min(2, Math.min(prevFeat.anchorCount, currFeat.anchorCount));
    const minStripAnchors = hasRichAnchors ? 2 : 1;
    const coarseRowStep = bodyH > 640 ? 2 : 1;

    // Stage 1: Coarse search with 8-strip trimmed consensus (immune to 1-2 mutated columns + partial floating bars)
    const coarseList = [];
    const stripCoarseScores = new Float64Array(S);
    const stripCoarseAnchored = new Uint8Array(S);
    const stripCoarseUnion = new Int32Array(S);
    const stripCoarseBg = new Float64Array(S);
    const stripCoarseActive = new Uint8Array(S);

    for (let dy = 1; dy <= maxDy; dy++) {
      const ovH = bodyH - dy;
      if (ovH < minOvH) break;
      const minStripOv = Math.max(8, Math.floor(Math.min(ovH, minOvH) * 0.5));

      let anchoredCount = 0;
      let activeCount = 0;

      for (let s = 0; s < S; s++) {
        stripCoarseActive[s] = 0;
        stripCoarseAnchored[s] = 0;
        const iStart = sTop[s];
        const iEnd = Math.min(ovH, sBot[s] - dy);
        if (iEnd - iStart < minStripOv) continue;

        let ancDiffSum = 0;
        let bgDiffSum = 0;
        let ancUnion = 0;
        let ancBoth = 0;
        let sampled = 0;

        for (let i = iStart; i < iEnd; i += coarseRowStep) {
          const pIdx = (dy + i) * S + s;
          const cIdx = i * S + s;
          const pAnc = prevFeat.stripIsAnchor[pIdx];
          const cAnc = currFeat.stripIsAnchor[cIdx];
          const bDiff = Math.abs(prevFeat.buckets[pIdx] - currFeat.buckets[cIdx]);
          sampled++;

          if (pAnc || cAnc) {
            ancUnion++;
            if (pAnc && cAnc) ancBoth++;
            const gDiff =
              Math.abs(prevFeat.stripHGrad[pIdx] - currFeat.stripHGrad[cIdx]) * 1.45 +
              Math.abs(prevFeat.stripVGrad[pIdx] - currFeat.stripVGrad[cIdx]) * 1.05;
            ancDiffSum += bDiff + gDiff;
          } else {
            bgDiffSum += bDiff * 0.35;
          }
        }
        if (sampled === 0) continue;

        const bgScore = bgDiffSum / sampled;
        stripCoarseBg[s] = bgScore;
        stripCoarseUnion[s] = ancUnion;

        if (ancUnion >= minStripAnchors) {
          const ancScore = ancDiffSum / ancUnion;
          const mismatchPenalty = (1 - ancBoth / ancUnion) * 16.0;
          stripCoarseScores[s] = ancScore + bgScore + mismatchPenalty;
          stripCoarseAnchored[s] = 1;
          stripCoarseActive[s] = 1;
          anchoredCount++;
          activeCount++;
        } else if (bgScore > 2.5) {
          // Solid-color mismatch strip (e.g. uniform white -> dark jump)
          stripCoarseScores[s] = bgScore + 12.0;
          stripCoarseActive[s] = 1;
          activeCount++;
        }
      }

      if (minRequiredAnchors > 0) {
        if (anchoredCount === 0) continue;
        if (hasRichAnchors && globalContentStrips >= 5 && anchoredCount < 4) continue;
      }
      if (activeCount === 0) continue;

      const activeScores = [];
      for (let s = 0; s < S; s++) {
        if (stripCoarseActive[s]) {
          activeScores.push({
            score: stripCoarseScores[s],
            anchored: stripCoarseAnchored[s],
            union: stripCoarseUnion[s]
          });
        }
      }
      activeScores.sort((a, b) => a.score - b.score);

      const inlierK =
        activeScores.length >= 5
          ? Math.max(4, Math.floor(activeScores.length * 0.625))
          : Math.max(1, Math.ceil(activeScores.length * 0.625));
      let sumScore = 0;
      let inlierAncUnion = 0;
      for (let k = 0; k < inlierK; k++) {
        sumScore += activeScores[k].score;
        inlierAncUnion += activeScores[k].union;
      }
      if (minRequiredAnchors > 0 && inlierAncUnion < Math.min(minRequiredAnchors, 4)) continue;

      const trimmedMean = sumScore / inlierK;
      const maxOutlier = activeScores[activeScores.length - 1].score;
      const coarseScore = trimmedMean + Math.min(maxOutlier, 30.0) * 0.08;
      coarseList.push({ dy, coarseScore });
    }

    if (coarseList.length === 0) {
      return { valid: false, reason: "no-anchor-overlap", prevFeat, currFeat };
    }

    coarseList.sort((a, b) => a.coarseScore - b.coarseScore);

    const fineDySet = new Set();
    const topK = Math.min(14, coarseList.length);
    for (let k = 0; k < topK; k++) {
      const cDy = coarseList[k].dy;
      for (let d = cDy - 1; d <= cDy + 1; d++) {
        if (d >= 1 && d <= maxDy && bodyH - d >= minOvH) {
          fineDySet.add(d);
        }
      }
    }

    // Stage 2: Fine 8-strip RGB MAD trimmed-consensus evaluator (lowest 5-of-8 active strips)
    const evaluateFineAtDy = (dy) => {
      const ovH = bodyH - dy;
      const bgRowStride = ovH > 180 ? 2 : 1;
      const anchorRowStride = ovH > 600 ? 2 : 1;
      const minStripOv = Math.max(8, Math.floor(Math.min(ovH, minOvH) * 0.5));
      const stripEntries = [];

      for (let s = 0; s < S; s++) {
        const iStart = sTop[s];
        const iEnd = Math.min(ovH, sBot[s] - dy);
        if (iEnd - iStart < minStripOv) continue;

        const { x0: sx0, x1: sx1 } = this.stripBounds[s];
        const stripW = sx1 - sx0;
        const sStepX = stripW > 180 ? 3 : stripW > 72 ? 2 : 1;

        let sAnchorMadSum = 0;
        let sAnchorRows = 0;
        let sAnchorBoth = 0;
        let sAllMadSum = 0;
        let sAllRows = 0;

        for (let i = iStart; i < iEnd; i++) {
          const pr = dy + i;
          const cr = i;
          const pAnc = prevFeat.stripIsAnchor[pr * S + s];
          const cAnc = currFeat.stripIsAnchor[cr * S + s];
          const isAnc = pAnc || cAnc;
          const relI = i - iStart;

          if (isAnc) {
            if (anchorRowStride > 1 && (relI % anchorRowStride !== 0)) continue;
            if (pAnc && cAnc) sAnchorBoth++;
          } else if (relI % bgRowStride !== 0) {
            continue;
          }

          const rMad = rowRgbMadRgba(
            prevFrame,
            prevBodyTop + pr,
            currFrame,
            currBodyTop + cr,
            this.width,
            sx0,
            sx1,
            sStepX
          );
          sAllMadSum += rMad;
          sAllRows++;
          if (isAnc) {
            sAnchorMadSum += rMad;
            sAnchorRows++;
          }
        }

        if (sAllRows === 0) continue;
        const sOverallMad = sAllMadSum / sAllRows;
        const sAnchorMad = sAnchorRows > 0 ? sAnchorMadSum / sAnchorRows : sOverallMad;
        const sOverlapPenalty =
          dy > 0 && sAnchorRows > 0 ? Math.max(0, 0.45 - sAnchorBoth / sAnchorRows) * 20 : 0;
        const sVerifyScore =
          (sAnchorRows > 0 ? sAnchorMad * 0.74 + sOverallMad * 0.26 : sOverallMad) + sOverlapPenalty;

        stripEntries.push({
          s,
          sVerifyScore,
          sAnchorMad,
          sOverallMad,
          sAnchorRows,
          sAnchorBoth
        });
      }

      if (stripEntries.length === 0) return null;

      const anchored = stripEntries.filter((st) => st.sAnchorRows >= minStripAnchors);
      const solidMismatch = stripEntries.filter(
        (st) => st.sAnchorRows < minStripAnchors && st.sOverallMad > 4.0
      );
      const active = anchored.length > 0 ? anchored.concat(solidMismatch) : stripEntries;

      if (dy > 0 && minRequiredAnchors > 0) {
        if (anchored.length === 0) return null;
        if (hasRichAnchors && globalContentStrips >= 5 && anchored.length < 4) return null;
      }

      active.sort((a, b) => a.sVerifyScore - b.sVerifyScore);
      const inlierK =
        active.length >= 5
          ? Math.max(4, Math.floor(active.length * 0.625))
          : Math.max(1, Math.ceil(active.length * 0.625));

      let sumVerify = 0;
      let sumAncMad = 0;
      let sumAllMad = 0;
      let inlierAncRows = 0;
      let inlierAncBoth = 0;
      let inlierAnchoredStrips = 0;

      for (let k = 0; k < inlierK; k++) {
        const st = active[k];
        sumVerify += st.sVerifyScore;
        sumAncMad += st.sAnchorMad;
        sumAllMad += st.sOverallMad;
        inlierAncRows += st.sAnchorRows;
        inlierAncBoth += st.sAnchorBoth;
        if (st.sAnchorRows >= minStripAnchors) inlierAnchoredStrips++;
      }

      if (dy > 0 && minRequiredAnchors > 0) {
        if (inlierAncRows < minRequiredAnchors) return null;
        if (hasRichAnchors && globalContentStrips >= 5 && inlierAnchoredStrips < 4) return null;
      }

      const trimmedVerify = sumVerify / inlierK;
      const maxOutlierScore = active[active.length - 1].sVerifyScore;
      const tieBreaker = Math.min(maxOutlierScore, 25.0) * 0.08;
      const verifyScore = trimmedVerify + tieBreaker;

      return {
        dy,
        ovH,
        verifyScore,
        anchorMad: sumAncMad / inlierK,
        overallMad: sumAllMad / inlierK,
        anchorRows: inlierAncRows,
        anchorBoth: inlierAncBoth,
        inlierCount: inlierK,
        activeStripCount: active.length
      };
    };

    let best = null;
    for (const dy of fineDySet) {
      const cand = evaluateFineAtDy(dy);
      if (cand && (!best || cand.verifyScore < best.verifyScore)) {
        best = cand;
      }
    }

    if (!best) {
      return { valid: false, reason: "no-fine-match", prevFeat, currFeat };
    }

    // Measure dy = 0 using the EXACT same 8-strip trimmed consensus (handles stationary hover / video autoplay cleanly!)
    const zeroEval = evaluateFineAtDy(0);
    const zeroVerifyScore = zeroEval ? zeroEval.verifyScore : 999;

    // Only classify as stationary in-place animation when dy=0 genuinely matches on the consensus strips
    // AND beats (or rivals) best.dy; never misclassify completely disjoint frames (high zeroVerifyScore) as in-place!
    if (
      zeroVerifyScore <= Math.min(this.rejectMadThreshold, 13.5) &&
      (zeroVerifyScore <= best.verifyScore + 2.2 || best.verifyScore > zeroVerifyScore * 0.62)
    ) {
      return {
        valid: false,
        inPlaceChange: true,
        reason: "stationary-in-place-animation",
        zeroVerifyScore,
        ...best,
        prevFeat,
        currFeat
      };
    }

    const lowAnchorOverlap =
      best.anchorRows > 0 && best.anchorBoth / best.anchorRows < 0.28 && best.anchorMad > 7.5;
    const rejected =
      (prevFeat.anchorCount === 0 && currFeat.anchorCount === 0) ||
      best.verifyScore > this.rejectMadThreshold ||
      best.anchorMad > this.rejectMadThreshold * 1.22 ||
      lowAnchorOverlap;

    return {
      valid: !rejected,
      zeroVerifyScore,
      ...best,
      prevFeat,
      currFeat
    };
  }

  _selectMinimumEnergyCutRow(
    prevFrame,
    currFrame,
    bodyTop,
    dy,
    ovH,
    prevFeat,
    currFeat,
    {
      prevBodyTop = bodyTop,
      currBodyTop = bodyTop,
      stripStickyTop = this.stripStickyTop,
      stripStickyBottom = this.stripStickyBottom,
      stripFullStatic = this.stripFullStatic,
      stickyBottom = this.stickyBottom
    } = {}
  ) {
    const H = this.frameHeight;
    const S = this.stripCount;
    const margin = ovH >= 12 ? Math.min(4, ovH >> 3) : 0;

    // Keep stitch cut strictly below partial-width floating top capsules and above floating bottom widgets when ovH permits!
    const maxNonFullTop = this._getMaxNonFullStaticStripTop(stripStickyTop, stripFullStatic);
    const maxNonFullBot = this._getMaxNonFullStaticStripBottom(stripStickyBottom, stripFullStatic);
    const topGuard = Math.max(0, maxNonFullTop - bodyTop);
    const botGuard = Math.max(0, maxNonFullBot - stickyBottom);

    let kStart = Math.max(margin, topGuard);
    let kEnd = Math.min(ovH - margin, ovH - botGuard);
    if (kEnd <= kStart) {
      if (ovH - margin > Math.max(margin, topGuard)) {
        kStart = Math.max(margin, topGuard);
        kEnd = ovH - margin;
      } else {
        kStart = margin;
        kEnd = Math.max(kStart + 1, ovH - margin);
      }
    }

    const mid = (kStart + kEnd) * 0.5;
    let bestK = Math.floor(mid);
    let bestEnergy = Infinity;

    for (let k = kStart; k < kEnd; k++) {
      const pr = dy + k;
      const cr = k;
      const pyAbs = bodyTop + pr;
      const cyAbs = bodyTop + cr;

      let seamMadSum = 0;
      let gradSum = 0;
      let activeStrips = 0;

      for (let s = 0; s < S; s++) {
        const stTop = stripStickyTop ? stripStickyTop[s] : bodyTop;
        const stBot = stripStickyBottom ? stripStickyBottom[s] : stickyBottom;
        if (pyAbs < stTop || cyAbs < stTop || pyAbs >= H - stBot || cyAbs >= H - stBot) {
          continue;
        }
        const { x0: sx0, x1: sx1 } = this.stripBounds[s];
        const sMad = rowRgbMadRgba(prevFrame, prevBodyTop + pr, currFrame, currBodyTop + cr, this.width, sx0, sx1, 2);
        const pIdx = pr * S + s;
        const cIdx = cr * S + s;
        const gE =
          (prevFeat.stripHGrad[pIdx] + currFeat.stripHGrad[cIdx]) +
          (prevFeat.stripVGrad[pIdx] + currFeat.stripVGrad[cIdx]) * 1.65;
        seamMadSum += sMad;
        gradSum += gE;
        activeStrips++;
      }

      let seamMad;
      let gradEnergy;
      if (activeStrips > 0) {
        seamMad = seamMadSum / activeStrips;
        gradEnergy = gradSum / activeStrips;
      } else {
        seamMad = rowRgbMadRgba(
          prevFrame,
          prevBodyTop + pr,
          currFrame,
          currBodyTop + cr,
          this.width,
          this.xStart,
          this.xEnd,
          2
        );
        gradEnergy =
          (prevFeat.hGrad[pr] + currFeat.hGrad[cr]) +
          (prevFeat.vGrad[pr] + currFeat.vGrad[cr]) * 1.65;
      }

      const centerBias = Math.abs(k - mid) * 0.0018;
      const energy = gradEnergy + seamMad * 8.5 + centerBias;

      if (energy < bestEnergy) {
        bestEnergy = energy;
        bestK = k;
      }
    }

    return { kBest: bestK, cutEnergy: bestEnergy };
  }

  _tryMatchAgainstCanvasTail(curr, currFeat, bodyTop, bodyBottom, stickyCand, direction, wantReverse = false) {
    const bodyH = bodyBottom - bodyTop;
    if (this.acceptedScrollSteps <= 0 || this.writeY < bodyH) return null;

    const optsBase = {
      stripStickyTop: stickyCand.stripStickyTop,
      stripStickyBottom: stickyCand.stripStickyBottom
    };

    if (direction === "down") {
      if (stickyCand.stickyBottom !== this.appliedStickyBottom) return null;
      const tailBodyTop = this.writeY - bodyH;
      if (!wantReverse) {
        return this._findDisplacement(this.canvasBuf, curr, bodyTop, bodyBottom, null, currFeat, {
          ...optsBase,
          prevBodyTop: tailBodyTop,
          currBodyTop: bodyTop
        });
      }
      return this._findDisplacement(curr, this.canvasBuf, bodyTop, bodyBottom, currFeat, null, {
        ...optsBase,
        prevBodyTop: bodyTop,
        currBodyTop: tailBodyTop
      });
    }

    if (direction === "up") {
      if (stickyCand.stickyTop !== this.appliedStickyTop) return null;
      if (!wantReverse) {
        return this._findDisplacement(curr, this.canvasBuf, bodyTop, bodyBottom, currFeat, null, {
          ...optsBase,
          prevBodyTop: bodyTop,
          currBodyTop: 0
        });
      }
      return this._findDisplacement(this.canvasBuf, curr, bodyTop, bodyBottom, null, currFeat, {
        ...optsBase,
        prevBodyTop: 0,
        currBodyTop: bodyTop
      });
    }

    return null;
  }

  _commitStickyCandidate(stickyCand) {
    if (!stickyCand) return;
    this.staticTopMask = stickyCand.nextTopMask;
    this.staticBottomMask = stickyCand.nextBottomMask;
    this.stickyTop = stickyCand.stickyTop;
    this.stickyBottom = stickyCand.stickyBottom;
    this.staticStripTopMask = stickyCand.nextStripTopMask;
    this.staticStripBottomMask = stickyCand.nextStripBottomMask;
    this.stripStickyTop = stickyCand.stripStickyTop;
    this.stripStickyBottom = stickyCand.stripStickyBottom;
    this.stripFullStatic = stickyCand.stripFullStatic;
    this.stickyInitialized = true;
  }

  _stitchReanchorCrossing(curr, netNewDy, verifyScore, bodyTop, bodyBottom, stickyCand) {
    const H = this.frameHeight;
    const bodyH = bodyBottom - bodyTop;
    const clampedNewDy = Math.max(1, Math.min(bodyH, Math.round(netNewDy)));
    const ovH = Math.max(0, bodyH - clampedNewDy);

    this.unchangedCount = 0;
    this.reachedEnd = false;
    this.fastScrollWarning = false;
    this.reverseScrollWarning = false;
    this.lostOverlap = false;
    this.reanchorState = null;

    let stitchCutY = this.writeY;
    let kBest = ovH;

    if (this.lockedDirection === "down") {
      if (this.acceptedScrollSteps === 0) {
        this.writeY = H - this.stickyBottom;
        this.appliedStickyBottom = this.stickyBottom;
      }
      // Clean any bottom floating widget from the tail if overlap permits without stamping a top floating capsule
      const maxNonFullTop = this._getMaxNonFullStaticStripTop(this.stripStickyTop, this.stripFullStatic);
      const maxNonFullBot = this._getMaxNonFullStaticStripBottom(this.stripStickyBottom, this.stripFullStatic);
      const topGuard = Math.max(0, maxNonFullTop - bodyTop);
      const botGuard = Math.max(0, maxNonFullBot - this.stickyBottom);
      const maxCleanBack = Math.min(ovH, botGuard);
      let backRows = 0;
      if (maxCleanBack > 0 && bodyBottom - clampedNewDy - maxCleanBack >= bodyTop + topGuard) {
        backRows = maxCleanBack;
      }

      stitchCutY = Math.max(0, this.writeY - backRows);
      const currStartRow = bodyBottom - clampedNewDy - backRows;
      kBest = currStartRow - bodyTop;
      let rowsToCopy = bodyBottom - currStartRow;
      const maxBodyWriteY = Math.max(bodyTop + 1, this.maxHeight - this.appliedStickyBottom);

      if (stitchCutY + rowsToCopy >= maxBodyWriteY) {
        rowsToCopy = Math.max(0, maxBodyWriteY - stitchCutY);
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
      }

      if (rowsToCopy > 0) {
        this._ensureRowCapacity(stitchCutY + rowsToCopy + this.appliedStickyBottom);
        curr.copy(
          this.canvasBuf,
          stitchCutY * this.rowBytes,
          currStartRow * this.rowBytes,
          (currStartRow + rowsToCopy) * this.rowBytes
        );
        this.writeY = stitchCutY + rowsToCopy;
      }
    } else {
      // lockedDirection === "up": prepend ONLY the newly uncovered top rows [bodyTop .. bodyTop + clampedNewDy)
      if (this.acceptedScrollSteps === 0) {
        this.appliedStickyTop = this.stickyTop;
        if (this.stickyTop > 0) {
          this.canvasBuf.copy(this.canvasBuf, 0, this.stickyTop * this.rowBytes, H * this.rowBytes);
          this.writeY = H - this.stickyTop;
        }
      }

      let newTopRows = clampedNewDy;
      const keptExistingRows = this.writeY;
      const maxBodyRows = Math.max(1, this.maxHeight - this.appliedStickyTop);

      if (newTopRows + keptExistingRows >= maxBodyRows) {
        const excess = newTopRows + keptExistingRows - maxBodyRows;
        const currStartTrim = Math.min(newTopRows, excess);
        newTopRows -= currStartTrim;
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
        if (newTopRows > 0) {
          this._ensureRowCapacity(newTopRows + keptExistingRows + this.appliedStickyTop);
          this.canvasBuf.copy(
            this.canvasBuf,
            newTopRows * this.rowBytes,
            0,
            keptExistingRows * this.rowBytes
          );
          const srcRow0 = bodyTop + currStartTrim;
          curr.copy(
            this.canvasBuf,
            0,
            srcRow0 * this.rowBytes,
            (srcRow0 + newTopRows) * this.rowBytes
          );
          this.writeY = newTopRows + keptExistingRows;
        }
      } else if (newTopRows > 0) {
        this._ensureRowCapacity(newTopRows + keptExistingRows + this.appliedStickyTop);
        this.canvasBuf.copy(
          this.canvasBuf,
          newTopRows * this.rowBytes,
          0,
          keptExistingRows * this.rowBytes
        );
        curr.copy(
          this.canvasBuf,
          0,
          bodyTop * this.rowBytes,
          (bodyTop + newTopRows) * this.rowBytes
        );
        this.writeY = newTopRows + keptExistingRows;
      }
      stitchCutY = newTopRows;
      kBest = 0;
    }

    this.lastAcceptedFrame = curr;
    this.lastAcceptedFeat = null;
    this.frameCount++;
    this.acceptedScrollSteps++;
    this.totalScrolledDy += clampedNewDy;
    this.lastDy = this.lockedDirection === "up" ? -clampedNewDy : clampedNewDy;
    this.lastConfidence = Math.max(0, Math.min(1, 1 - (verifyScore || 0) / 28));

    return {
      accepted: true,
      reconnected: true,
      frameIndex: this.frameCount - 1,
      dy: clampedNewDy,
      signedDy: this.lastDy,
      lockedDirection: this.lockedDirection,
      cutOffsetInOverlap: kBest,
      cutRowAbsoluteY: stitchCutY,
      cutEnergy: 0,
      stickyTop: this.stickyTop,
      stickyBottom: this.stickyBottom,
      reachedEnd: this.reachedEnd,
      reachedMaxHeight: this.reachedMaxHeight,
      fastScrollWarning: false,
      reverseScrollWarning: false,
      lostOverlap: false,
      reanchorReady: false,
      reanchorOffsetPx: 0,
      confidence: this.lastConfidence,
      mad: verifyScore || 0,
      totalHeight: this.getPreviewHeight()
    };
  }

  /**
   * Manual 1-click continuation fallback when a virtualized DOM destroys upper nodes
   * and scrolling back cannot re-match the previous frontier.
   */
  forceReanchorHere(rawFrameBuf, { pixelFormat = this.pixelFormat, byteOffset = 0, divider = true } = {}) {
    if (this.finalizedResult) {
      throw new Error("ScrollStitcher has already been finalized");
    }
    if (this.frameCount === 0) {
      return this.pushFrame(rawFrameBuf, { pixelFormat, byteOffset });
    }
    if (this.reachedMaxHeight) {
      this.reachedEnd = true;
      return {
        accepted: false,
        forcedReanchor: false,
        dy: 0,
        lockedDirection: this.lockedDirection || "down",
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: true,
        reachedMaxHeight: true,
        fastScrollWarning: false,
        reverseScrollWarning: false,
        lostOverlap: false,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: 1,
        mad: 0,
        totalHeight: this.getPreviewHeight()
      };
    }

    const curr = normalizeFrameToRgba(rawFrameBuf, this.width, this.frameHeight, { pixelFormat, byteOffset });
    const H = this.frameHeight;
    const dir = this.lockedDirection || "down";
    this.lockedDirection = dir;

    const bodyTop = this.stickyTop;
    const bodyBottom = H - this.stickyBottom;
    const maxNonFullTop = this._getMaxNonFullStaticStripTop();
    const maxNonFullBot = this._getMaxNonFullStaticStripBottom();
    const divRows = divider ? 2 : 0;

    let rowsCopied = 0;
    let stitchCutY = this.writeY;

    const fillDividerAt = (rowY, count) => {
      for (let d = 0; d < count; d++) {
        const off = (rowY + d) * this.rowBytes;
        const v = d === 0 ? 216 : 240;
        for (let x = 0; x < this.width; x++) {
          const p = off + x * 4;
          this.canvasBuf[p] = v;
          this.canvasBuf[p + 1] = v + 2;
          this.canvasBuf[p + 2] = v + 6;
          this.canvasBuf[p + 3] = 255;
        }
      }
    };

    if (dir === "down") {
      if (this.acceptedScrollSteps === 0) {
        this.writeY = H - this.stickyBottom;
        this.appliedStickyBottom = this.stickyBottom;
      }
      const srcStart = maxNonFullTop > bodyTop && bodyBottom - maxNonFullTop >= 48 ? maxNonFullTop : bodyTop;
      const wantRows = Math.max(0, bodyBottom - srcStart);
      const maxBodyWriteY = Math.max(bodyTop + 1, this.maxHeight - this.appliedStickyBottom);
      const avail = Math.max(0, maxBodyWriteY - this.writeY);
      const actualDiv = avail > divRows + 16 ? divRows : 0;
      rowsCopied = Math.min(wantRows, Math.max(0, avail - actualDiv));
      if (this.writeY + actualDiv + rowsCopied >= maxBodyWriteY) {
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
      }
      if (actualDiv + rowsCopied > 0) {
        this._ensureRowCapacity(this.writeY + actualDiv + rowsCopied + this.appliedStickyBottom);
        stitchCutY = this.writeY;
        if (actualDiv > 0) {
          fillDividerAt(this.writeY, actualDiv);
        }
        if (rowsCopied > 0) {
          curr.copy(
            this.canvasBuf,
            (this.writeY + actualDiv) * this.rowBytes,
            srcStart * this.rowBytes,
            (srcStart + rowsCopied) * this.rowBytes
          );
        }
        this.writeY += actualDiv + rowsCopied;
      }
    } else {
      if (this.acceptedScrollSteps === 0) {
        this.appliedStickyTop = this.stickyTop;
        if (this.stickyTop > 0) {
          this.canvasBuf.copy(this.canvasBuf, 0, this.stickyTop * this.rowBytes, H * this.rowBytes);
          this.writeY = H - this.stickyTop;
        }
      }
      const srcEnd = maxNonFullBot > this.stickyBottom && H - maxNonFullBot - bodyTop >= 48 ? H - maxNonFullBot : bodyBottom;
      const wantRows = Math.max(0, srcEnd - bodyTop);
      const maxBodyRows = Math.max(1, this.maxHeight - this.appliedStickyTop);
      const avail = Math.max(0, maxBodyRows - this.writeY);
      const actualDiv = avail > divRows + 16 ? divRows : 0;
      rowsCopied = Math.min(wantRows, Math.max(0, avail - actualDiv));
      if (this.writeY + actualDiv + rowsCopied >= maxBodyRows) {
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
      }
      const totalAdd = actualDiv + rowsCopied;
      if (totalAdd > 0) {
        this._ensureRowCapacity(this.writeY + totalAdd + this.appliedStickyTop);
        this.canvasBuf.copy(this.canvasBuf, totalAdd * this.rowBytes, 0, this.writeY * this.rowBytes);
        if (rowsCopied > 0) {
          const srcRow0 = srcEnd - rowsCopied;
          curr.copy(this.canvasBuf, 0, srcRow0 * this.rowBytes, srcEnd * this.rowBytes);
        }
        if (actualDiv > 0) {
          fillDividerAt(rowsCopied, actualDiv);
        }
        this.writeY += totalAdd;
        stitchCutY = rowsCopied;
      }
    }

    this.lastAcceptedFrame = curr;
    this.lastAcceptedFeat = null;
    this.lostOverlap = false;
    this.reanchorState = null;
    this.fastScrollWarning = false;
    this.reverseScrollWarning = false;
    this.unchangedCount = 0;
    this.reachedEnd = this.reachedMaxHeight;
    this.frameCount++;
    this.acceptedScrollSteps++;
    this.totalScrolledDy += rowsCopied;
    this.lastDy = dir === "up" ? -rowsCopied : rowsCopied;
    this.lastConfidence = 1;

    return {
      accepted: true,
      forcedReanchor: true,
      frameIndex: this.frameCount - 1,
      dy: rowsCopied,
      signedDy: this.lastDy,
      lockedDirection: dir,
      cutOffsetInOverlap: 0,
      cutRowAbsoluteY: stitchCutY,
      cutEnergy: 0,
      stickyTop: this.stickyTop,
      stickyBottom: this.stickyBottom,
      reachedEnd: this.reachedEnd,
      reachedMaxHeight: this.reachedMaxHeight,
      fastScrollWarning: false,
      reverseScrollWarning: false,
      lostOverlap: false,
      reanchorReady: false,
      reanchorOffsetPx: 0,
      confidence: 1,
      mad: 0,
      totalHeight: this.getPreviewHeight()
    };
  }

  /**
   * Pushes one raw frame buffer (BGRA or RGBA) into the stitcher.
   * Enforces single-direction scrolling (one-way ratchet) with two-way self-healing re-anchor:
   * - Locks direction ("down" or "up") on first accepted scroll step.
   * - On lost overlap (fastScrollWarning), allows scrolling back into or slightly above the frontier
   *   to automatically re-anchor with live refreshed DOM pixels and seamlessly resume stitching.
   */
  pushFrame(
    rawFrameBuf,
    { pixelFormat = this.pixelFormat, byteOffset = 0, hwWheelDirection = null, minStepDy = 1 } = {}
  ) {
    if (this.finalizedResult) {
      throw new Error("ScrollStitcher has already been finalized");
    }
    const curr = normalizeFrameToRgba(rawFrameBuf, this.width, this.frameHeight, { pixelFormat, byteOffset });
    const H = this.frameHeight;

    // Frame 0: Anchor initial frame
    if (this.frameCount === 0) {
      this._ensureRowCapacity(H);
      curr.copy(this.canvasBuf, 0, 0, H * this.rowBytes);
      this.writeY = H;
      this.firstFrame = curr;
      this.lastAcceptedFrame = curr;
      this.lastAcceptedFeat = null;
      this.frameCount = 1;
      return {
        accepted: true,
        frameIndex: 0,
        dy: 0,
        lockedDirection: this.lockedDirection,
        stickyTop: 0,
        stickyBottom: 0,
        reachedEnd: false,
        reachedMaxHeight: false,
        fastScrollWarning: false,
        reverseScrollWarning: false,
        lostOverlap: false,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: 1,
        mad: 0,
        totalHeight: this.getPreviewHeight()
      };
    }

    if (this.reachedMaxHeight) {
      this.reachedEnd = true;
      return {
        accepted: false,
        dy: 0,
        lockedDirection: this.lockedDirection,
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: true,
        reachedMaxHeight: true,
        fastScrollWarning: false,
        reverseScrollWarning: false,
        lostOverlap: false,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: 1,
        mad: 0,
        totalHeight: this.getPreviewHeight()
      };
    }

    // 1. Zero-displacement check against frontier frame
    const checkY0 = this.stickyTop;
    const checkY1 = Math.max(checkY0 + 16, H - this.stickyBottom);
    const directMad = computeFrameMad(this.lastAcceptedFrame, curr, this.width, H, {
      pixelFormat: "rgba",
      trimLeft: this.trimLeft,
      trimRight: this.trimRight,
      stepX: 2,
      stepY: 2,
      yStart: checkY0,
      yEnd: checkY1
    });

    if (directMad < this.unchangedMadThreshold) {
      if (this.lostOverlap && this.lockedDirection) {
        // User scrolled back right onto Y_frontier! Refresh anchor with live pixels & signal reanchorReady!
        const bTop = this.stickyTop;
        const bBot = H - this.stickyBottom;
        this.reanchorState = {
          frame: curr,
          feat: null,
          offsetBeforeFrontier: 0,
          bodyTop: bTop,
          bodyBottom: bBot
        };
        this.fastScrollWarning = false;
        this.reverseScrollWarning = false;
        this.lastDy = 0;
        return {
          accepted: false,
          dy: 0,
          lockedDirection: this.lockedDirection,
          stickyTop: this.stickyTop,
          stickyBottom: this.stickyBottom,
          reachedEnd: false,
          reachedMaxHeight: this.reachedMaxHeight,
          fastScrollWarning: false,
          reverseScrollWarning: false,
          lostOverlap: true,
          reanchorReady: true,
          reanchorOffsetPx: 0,
          confidence: 1,
          mad: directMad,
          reason: "reanchor-ready",
          totalHeight: this.getPreviewHeight()
        };
      }

      const isOppositeWheel =
        this.lockedDirection &&
        hwWheelDirection &&
        hwWheelDirection !== this.lockedDirection;
      if (isOppositeWheel) {
        this.reverseScrollWarning = true;
      } else {
        this.unchangedCount++;
        if (this.unchangedCount >= this.endRepeatThreshold) {
          this.reachedEnd = true;
        }
      }
      this.lastDy = 0;
      return {
        accepted: false,
        dy: 0,
        lockedDirection: this.lockedDirection,
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: this.reachedEnd,
        reachedMaxHeight: this.reachedMaxHeight,
        fastScrollWarning: false,
        reverseScrollWarning: Boolean(isOppositeWheel || this.reverseScrollWarning),
        lostOverlap: this.lostOverlap,
        reanchorReady: Boolean(this.lostOverlap && this.reanchorState),
        reanchorOffsetPx: this.reanchorState ? this.reanchorState.offsetBeforeFrontier : 0,
        confidence: 1,
        mad: directMad,
        totalHeight: this.getPreviewHeight()
      };
    }

    // 2. Sticky Header / Footer + 2D Strip-Aware Floating Capsule candidate peel
    const stickyCand = this._detectStickyCandidate(curr);
    const bodyTop = stickyCand.stickyTop;
    const bodyBottom = H - stickyCand.stickyBottom;
    const bodyH = bodyBottom - bodyTop;
    if (bodyH < 24) {
      return {
        accepted: false,
        dy: 0,
        lockedDirection: this.lockedDirection,
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: false,
        reachedMaxHeight: this.reachedMaxHeight,
        fastScrollWarning: true,
        reverseScrollWarning: false,
        lostOverlap: true,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: 0,
        mad: 999,
        reason: "invalid-body",
        totalHeight: this.getPreviewHeight()
      };
    }

    const lastFeat =
      this.lastAcceptedFeat &&
      this.lastAcceptedFeat.bodyTop === bodyTop &&
      this.lastAcceptedFeat.bodyBottom === bodyBottom
        ? this.lastAcceptedFeat.feat
        : extractBodyRowFeatures(this.lastAcceptedFrame, this.width, bodyTop, bodyH, this.xStart, this.xEnd);
    this.lastAcceptedFeat = { feat: lastFeat, bodyTop, bodyBottom };
    const currFeat = extractBodyRowFeatures(curr, this.width, bodyTop, bodyH, this.xStart, this.xEnd);
    const matchOpts = {
      stripStickyTop: stickyCand.stripStickyTop,
      stripStickyBottom: stickyCand.stripStickyBottom
    };

    // matchDown: user scrolled page DOWN (content moved UP on screen)
    // matchUp:   user scrolled page UP   (content moved DOWN on screen)
    let activeDir = this.lockedDirection;
    let forwardMatch = null;
    let reverseMatch = null;
    let matchedViaCanvasTail = false;

    if (!activeDir) {
      const matchDown = this._findDisplacement(this.lastAcceptedFrame, curr, bodyTop, bodyBottom, lastFeat, currFeat, matchOpts);
      const matchUp = this._findDisplacement(curr, this.lastAcceptedFrame, bodyTop, bodyBottom, currFeat, lastFeat, matchOpts);
      const downOk = Boolean(matchDown && matchDown.valid);
      const upOk = Boolean(matchUp && matchUp.valid);

      if (downOk && !upOk) {
        activeDir = "down";
        forwardMatch = matchDown;
      } else if (upOk && !downOk) {
        activeDir = "up";
        forwardMatch = matchUp;
      } else if (downOk && upOk) {
        if (hwWheelDirection === "up" && matchUp.verifyScore <= matchDown.verifyScore + 3.5) {
          activeDir = "up";
          forwardMatch = matchUp;
        } else if (hwWheelDirection === "down" && matchDown.verifyScore <= matchUp.verifyScore + 3.5) {
          activeDir = "down";
          forwardMatch = matchDown;
        } else if (matchUp.verifyScore + 1.5 < matchDown.verifyScore) {
          activeDir = "up";
          forwardMatch = matchUp;
        } else {
          activeDir = "down";
          forwardMatch = matchDown;
        }
      }
    } else if (activeDir === "down") {
      // Case A: ALWAYS evaluate forwardMatch first (even if hwWheelDirection === "up" while returning into overlap!)
      forwardMatch = this._findDisplacement(this.lastAcceptedFrame, curr, bodyTop, bodyBottom, lastFeat, currFeat, matchOpts);
      if (!forwardMatch || !forwardMatch.valid) {
        const tailFwd = this._tryMatchAgainstCanvasTail(curr, currFeat, bodyTop, bodyBottom, stickyCand, "down", false);
        if (tailFwd && tailFwd.valid) {
          forwardMatch = tailFwd;
          matchedViaCanvasTail = true;
        }
      }
      if (!forwardMatch || !forwardMatch.valid) {
        reverseMatch = this._findDisplacement(curr, this.lastAcceptedFrame, bodyTop, bodyBottom, currFeat, lastFeat, matchOpts);
        if (!reverseMatch || !reverseMatch.valid) {
          const tailRev = this._tryMatchAgainstCanvasTail(curr, currFeat, bodyTop, bodyBottom, stickyCand, "down", true);
          if (tailRev && tailRev.valid) {
            reverseMatch = tailRev;
          }
        }
      }
    } else {
      forwardMatch = this._findDisplacement(curr, this.lastAcceptedFrame, bodyTop, bodyBottom, currFeat, lastFeat, matchOpts);
      if (!forwardMatch || !forwardMatch.valid) {
        const tailFwd = this._tryMatchAgainstCanvasTail(curr, currFeat, bodyTop, bodyBottom, stickyCand, "up", false);
        if (tailFwd && tailFwd.valid) {
          forwardMatch = tailFwd;
          matchedViaCanvasTail = true;
        }
      }
      if (!forwardMatch || !forwardMatch.valid) {
        reverseMatch = this._findDisplacement(this.lastAcceptedFrame, curr, bodyTop, bodyBottom, lastFeat, currFeat, matchOpts);
        if (!reverseMatch || !reverseMatch.valid) {
          const tailRev = this._tryMatchAgainstCanvasTail(curr, currFeat, bodyTop, bodyBottom, stickyCand, "up", true);
          if (tailRev && tailRev.valid) {
            reverseMatch = tailRev;
          }
        }
      }
    }

    // 3. If direct forwardMatch against frontier failed, handle Re-Anchor tracking, Reverse, In-Place, or Lost-Overlap!
    if (!forwardMatch || !forwardMatch.valid) {
      // 3a. Active Re-Anchor tracking (user previously re-anchored at/above frontier and is now scrolling back across!)
      if (this.lockedDirection && this.reanchorState && this.reanchorState.frame) {
        const aTop = this.reanchorState.bodyTop;
        const aBot = this.reanchorState.bodyBottom;
        const aBodyH = aBot - aTop;
        const anchorFrame = this.reanchorState.frame;
        const anchorFeat =
          this.reanchorState.feat ||
          extractBodyRowFeatures(anchorFrame, this.width, aTop, aBodyH, this.xStart, this.xEnd);
        this.reanchorState.feat = anchorFeat;
        const currForAnchorFeat =
          aTop === bodyTop && aBot === bodyBottom
            ? currFeat
            : extractBodyRowFeatures(curr, this.width, aTop, aBodyH, this.xStart, this.xEnd);
        const aOpts = {
          stripStickyTop: this.stripStickyTop,
          stripStickyBottom: this.stripStickyBottom
        };

        const aFwd =
          this.lockedDirection === "down"
            ? this._findDisplacement(anchorFrame, curr, aTop, aBot, anchorFeat, currForAnchorFeat, aOpts)
            : this._findDisplacement(curr, anchorFrame, aTop, aBot, currForAnchorFeat, anchorFeat, aOpts);

        if (aFwd && aFwd.valid) {
          const R = this.reanchorState.offsetBeforeFrontier;
          if (aFwd.dy > R) {
            // Crossed past Y_frontier! Seamlessly stitch ONLY the netNewDy newly uncovered pixels!
            const netNewDy = aFwd.dy - R;
            return this._stitchReanchorCrossing(curr, netNewDy, aFwd.verifyScore, aTop, aBot, stickyCand);
          }
          // Still approaching Y_frontier -> slide live anchor smoothly forward with fresh DOM pixels
          const remaining = R - aFwd.dy;
          this.reanchorState = {
            frame: curr,
            feat: currForAnchorFeat,
            offsetBeforeFrontier: remaining,
            bodyTop: aTop,
            bodyBottom: aBot
          };
          this.fastScrollWarning = false;
          this.reverseScrollWarning = !this.lostOverlap && remaining > 0;
          this.lastDy = 0;
          return {
            accepted: false,
            dy: 0,
            lockedDirection: this.lockedDirection,
            stickyTop: this.stickyTop,
            stickyBottom: this.stickyBottom,
            reachedEnd: false,
            reachedMaxHeight: this.reachedMaxHeight,
            fastScrollWarning: false,
            reverseScrollWarning: this.reverseScrollWarning,
            lostOverlap: this.lostOverlap,
            reanchorReady: this.lostOverlap,
            reanchorOffsetPx: remaining,
            confidence: Math.max(0, Math.min(1, 1 - aFwd.verifyScore / 28)),
            mad: aFwd.verifyScore,
            reason: this.lostOverlap ? "reanchor-tracking" : "reverse-catchup",
            totalHeight: this.getPreviewHeight()
          };
        }

        // Check if user paused / hovered at reanchor position
        if (aFwd && aFwd.inPlaceChange && typeof aFwd.zeroVerifyScore === "number" && aFwd.zeroVerifyScore <= Math.min(10.0, this.rejectMadThreshold * 0.72)) {
          this.reanchorState.frame = curr;
          this.reanchorState.feat = currForAnchorFeat;
          this.fastScrollWarning = false;
          this.lastDy = 0;
          return {
            accepted: false,
            inPlaceChange: true,
            dy: 0,
            lockedDirection: this.lockedDirection,
            stickyTop: this.stickyTop,
            stickyBottom: this.stickyBottom,
            reachedEnd: false,
            reachedMaxHeight: this.reachedMaxHeight,
            fastScrollWarning: false,
            reverseScrollWarning: !this.lostOverlap && this.reverseScrollWarning,
            lostOverlap: this.lostOverlap,
            reanchorReady: this.lostOverlap,
            reanchorOffsetPx: this.reanchorState.offsetBeforeFrontier,
            confidence: 1,
            mad: aFwd.zeroVerifyScore,
            reason: this.lostOverlap ? "reanchor-ready" : "stationary-in-place-animation",
            totalHeight: this.getPreviewHeight()
          };
        }

        // Check if user scrolled even further backwards beyond the frontier (breadcrumb chain!)
        if (!reverseMatch || !reverseMatch.valid) {
          const aRev =
            this.lockedDirection === "down"
              ? this._findDisplacement(curr, anchorFrame, aTop, aBot, currForAnchorFeat, anchorFeat, aOpts)
              : this._findDisplacement(anchorFrame, curr, aTop, aBot, anchorFeat, currForAnchorFeat, aOpts);
          if (aRev && aRev.valid) {
            const maxTrack = Math.max(this.frameHeight * 2, this.totalScrolledDy + this.frameHeight);
            const nextOffset = Math.min(maxTrack, this.reanchorState.offsetBeforeFrontier + aRev.dy);
            this.reanchorState = {
              frame: curr,
              feat: currForAnchorFeat,
              offsetBeforeFrontier: nextOffset,
              bodyTop: aTop,
              bodyBottom: aBot
            };
            this.fastScrollWarning = false;
            this.reverseScrollWarning = !this.lostOverlap;
            this.lastDy = 0;
            return {
              accepted: false,
              dy: -aRev.dy,
              lockedDirection: this.lockedDirection,
              stickyTop: this.stickyTop,
              stickyBottom: this.stickyBottom,
              reachedEnd: false,
              reachedMaxHeight: this.reachedMaxHeight,
              fastScrollWarning: false,
              reverseScrollWarning: this.reverseScrollWarning,
              lostOverlap: this.lostOverlap,
              reanchorReady: this.lostOverlap,
              reanchorOffsetPx: nextOffset,
              confidence: Math.max(0, Math.min(1, 1 - aRev.verifyScore / 28)),
              mad: aRev.verifyScore,
              reason: this.lostOverlap ? "reanchor-ready" : "reverse-scroll-blocked",
              totalHeight: this.getPreviewHeight()
            };
          }
        }
      }

      // 3b. Case B: Matched directly ABOVE frontier (reverseMatch.valid) -> store refreshed reanchorState!
      if (this.lockedDirection && reverseMatch && reverseMatch.valid) {
        this.reanchorState = {
          frame: curr,
          feat: currFeat,
          offsetBeforeFrontier: reverseMatch.dy,
          bodyTop,
          bodyBottom
        };
        if (this.lostOverlap) {
          // Self-healing recovery: show reassuring reanchorReady hint instead of scary reverse-scroll error!
          this.fastScrollWarning = false;
          this.reverseScrollWarning = false;
          this.lastDy = 0;
          return {
            accepted: false,
            dy: -reverseMatch.dy,
            lockedDirection: this.lockedDirection,
            stickyTop: this.stickyTop,
            stickyBottom: this.stickyBottom,
            reachedEnd: false,
            reachedMaxHeight: this.reachedMaxHeight,
            fastScrollWarning: false,
            reverseScrollWarning: false,
            lostOverlap: true,
            reanchorReady: true,
            reanchorOffsetPx: reverseMatch.dy,
            confidence: Math.max(0, Math.min(1, 1 - reverseMatch.verifyScore / 28)),
            mad: reverseMatch.verifyScore,
            reason: "reanchor-ready",
            totalHeight: this.getPreviewHeight()
          };
        }
        this.reverseScrollWarning = true;
        this.fastScrollWarning = false;
        this.lastDy = 0;
        return {
          accepted: false,
          dy: -reverseMatch.dy,
          lockedDirection: this.lockedDirection,
          stickyTop: this.stickyTop,
          stickyBottom: this.stickyBottom,
          reachedEnd: false,
          reachedMaxHeight: this.reachedMaxHeight,
          fastScrollWarning: false,
          reverseScrollWarning: true,
          lostOverlap: false,
          reanchorReady: false,
          reanchorOffsetPx: reverseMatch.dy,
          confidence: 0,
          mad: reverseMatch.verifyScore,
          reason: "reverse-scroll-blocked",
          totalHeight: this.getPreviewHeight()
        };
      }

      // 3c. Stationary in-place animation at Y_frontier (blinking cursor, hover glow, video autoplay)
      const isInPlace =
        (forwardMatch && forwardMatch.inPlaceChange) ||
        (reverseMatch && reverseMatch.inPlaceChange);
      const zeroScore =
        forwardMatch && typeof forwardMatch.zeroVerifyScore === "number"
          ? forwardMatch.zeroVerifyScore
          : reverseMatch && typeof reverseMatch.zeroVerifyScore === "number"
          ? reverseMatch.zeroVerifyScore
          : directMad;

      if (isInPlace && zeroScore <= Math.min(10.5, this.rejectMadThreshold * 0.72)) {
        if (this.lostOverlap && this.lockedDirection) {
          // User returned right to Y_frontier even though 1-2 columns mutated since lastAcceptedFrame!
          this.reanchorState = {
            frame: curr,
            feat: currFeat,
            offsetBeforeFrontier: 0,
            bodyTop,
            bodyBottom
          };
          this.fastScrollWarning = false;
          this.reverseScrollWarning = false;
          this.lastDy = 0;
          return {
            accepted: false,
            inPlaceChange: true,
            dy: 0,
            lockedDirection: this.lockedDirection,
            stickyTop: this.stickyTop,
            stickyBottom: this.stickyBottom,
            reachedEnd: false,
            reachedMaxHeight: this.reachedMaxHeight,
            fastScrollWarning: false,
            reverseScrollWarning: false,
            lostOverlap: true,
            reanchorReady: true,
            reanchorOffsetPx: 0,
            confidence: 1,
            mad: zeroScore,
            reason: "reanchor-ready",
            totalHeight: this.getPreviewHeight()
          };
        }
        this.lastDy = 0;
        return {
          accepted: false,
          inPlaceChange: true,
          dy: 0,
          lockedDirection: this.lockedDirection,
          stickyTop: this.stickyTop,
          stickyBottom: this.stickyBottom,
          reachedEnd: false,
          reachedMaxHeight: this.reachedMaxHeight,
          fastScrollWarning: false,
          reverseScrollWarning: this.reverseScrollWarning,
          lostOverlap: this.lostOverlap,
          reanchorReady: false,
          reanchorOffsetPx: 0,
          confidence: 1,
          mad: zeroScore,
          reason: "stationary-in-place-animation",
          totalHeight: this.getPreviewHeight()
        };
      }

      const oppositeHw = Boolean(this.lockedDirection && hwWheelDirection && hwWheelDirection !== this.lockedDirection);
      // Do NOT blame user for reverse scrolling when they are rolling back to recover from lostOverlap!
      if (oppositeHw && !this.lostOverlap) {
        this.reverseScrollWarning = true;
        this.fastScrollWarning = false;
        this.lastDy = 0;
        return {
          accepted: false,
          dy: 0,
          lockedDirection: this.lockedDirection,
          stickyTop: this.stickyTop,
          stickyBottom: this.stickyBottom,
          reachedEnd: false,
          reachedMaxHeight: this.reachedMaxHeight,
          fastScrollWarning: false,
          reverseScrollWarning: true,
          lostOverlap: false,
          reanchorReady: false,
          reanchorOffsetPx: 0,
          confidence: 0,
          mad: directMad,
          reason: "reverse-scroll-blocked",
          totalHeight: this.getPreviewHeight()
        };
      }

      if (isInPlace && !this.lostOverlap) {
        this.lastDy = 0;
        return {
          accepted: false,
          inPlaceChange: true,
          dy: 0,
          lockedDirection: this.lockedDirection,
          stickyTop: this.stickyTop,
          stickyBottom: this.stickyBottom,
          reachedEnd: false,
          reachedMaxHeight: this.reachedMaxHeight,
          fastScrollWarning: false,
          reverseScrollWarning: this.reverseScrollWarning,
          lostOverlap: false,
          reanchorReady: false,
          reanchorOffsetPx: 0,
          confidence: 1,
          mad: directMad,
          reason: "stationary-in-place-animation",
          totalHeight: this.getPreviewHeight()
        };
      }

      // Overlap lost (fast scroll jump or mutated virtualized jump)
      this.lostOverlap = true;
      this.reanchorState = null;
      this.fastScrollWarning = true;
      this.reverseScrollWarning = false;
      this.lastDy = 0;
      this.lastConfidence = 0;
      return {
        accepted: false,
        dy: 0,
        lockedDirection: this.lockedDirection,
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: false,
        reachedMaxHeight: this.reachedMaxHeight,
        fastScrollWarning: true,
        reverseScrollWarning: false,
        lostOverlap: true,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: 0,
        mad: forwardMatch && typeof forwardMatch.verifyScore === "number" ? forwardMatch.verifyScore : 999,
        reason: forwardMatch ? forwardMatch.reason || "low-confidence" : "no-match",
        totalHeight: this.getPreviewHeight()
      };
    }

    // Wait for either larger overlap step during fast continuous motion OR settled resting frame
    // (When recovering from lostOverlap, accept immediately so reconnect is instant!)
    const effectiveMinStepDy = this.lostOverlap ? 1 : minStepDy;
    if (effectiveMinStepDy > 1 && forwardMatch.dy < effectiveMinStepDy) {
      this.fastScrollWarning = false;
      this.reverseScrollWarning = false;
      return {
        accepted: false,
        pendingSmallStep: true,
        dy: forwardMatch.dy,
        lockedDirection: this.lockedDirection || activeDir,
        stickyTop: this.stickyTop,
        stickyBottom: this.stickyBottom,
        reachedEnd: false,
        reachedMaxHeight: this.reachedMaxHeight,
        fastScrollWarning: false,
        reverseScrollWarning: false,
        lostOverlap: false,
        reanchorReady: false,
        reanchorOffsetPx: 0,
        confidence: Math.max(0, Math.min(1, 1 - forwardMatch.verifyScore / 28)),
        mad: forwardMatch.verifyScore,
        totalHeight: this.getPreviewHeight()
      };
    }

    // 4. Lock direction & commit full-width + 2D strip sticky masks
    const wasLost = this.lostOverlap;
    if (!this.lockedDirection) {
      this.lockedDirection = activeDir;
    }
    this.unchangedCount = 0;
    this.reachedEnd = false;
    this.fastScrollWarning = false;
    this.reverseScrollWarning = false;
    this.lostOverlap = false;
    this.reanchorState = null;
    this._commitStickyCandidate(stickyCand);

    const { dy, ovH, prevFeat, currFeat: matchedCurrFeat } = forwardMatch;
    const cutOpts = {
      stripStickyTop: this.stripStickyTop,
      stripStickyBottom: this.stripStickyBottom,
      stripFullStatic: this.stripFullStatic,
      stickyBottom: this.stickyBottom
    };
    let stitchCutY = 0;
    let kBest = 0;
    let cutEnergy = 0;

    if (this.lockedDirection === "down") {
      if (this.acceptedScrollSteps === 0) {
        // Peel Frame 0's stickyBottom off the active body end (tail stickyBottom will be attached from final frame)
        this.writeY = H - this.stickyBottom;
        this.appliedStickyBottom = this.stickyBottom;
      } else if (this.stickyBottom < this.appliedStickyBottom) {
        const restoreRows = this.appliedStickyBottom - this.stickyBottom;
        this._ensureRowCapacity(this.writeY + restoreRows);
        const srcY0 = H - this.appliedStickyBottom;
        this.lastAcceptedFrame.copy(
          this.canvasBuf,
          this.writeY * this.rowBytes,
          srcY0 * this.rowBytes,
          (srcY0 + restoreRows) * this.rowBytes
        );
        this.writeY += restoreRows;
        this.appliedStickyBottom = this.stickyBottom;
      }

      const cutPrevBuf = matchedViaCanvasTail ? this.canvasBuf : this.lastAcceptedFrame;
      const cutPrevBodyTop = matchedViaCanvasTail ? Math.max(0, this.writeY - bodyH) : bodyTop;
      const cut = this._selectMinimumEnergyCutRow(
        cutPrevBuf,
        curr,
        bodyTop,
        dy,
        ovH,
        prevFeat,
        matchedCurrFeat,
        { ...cutOpts, prevBodyTop: cutPrevBodyTop, currBodyTop: bodyTop }
      );
      kBest = cut.kBest;
      cutEnergy = cut.cutEnergy;

      stitchCutY = this.writeY - ovH + kBest;
      const currStartRow = bodyTop + kBest;
      let rowsToCopy = bodyBottom - currStartRow;
      const maxBodyWriteY = Math.max(bodyTop + 1, this.maxHeight - this.appliedStickyBottom);

      if (stitchCutY + rowsToCopy >= maxBodyWriteY) {
        rowsToCopy = Math.max(0, maxBodyWriteY - stitchCutY);
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
      }

      if (rowsToCopy > 0) {
        this._ensureRowCapacity(stitchCutY + rowsToCopy + this.appliedStickyBottom);
        curr.copy(
          this.canvasBuf,
          stitchCutY * this.rowBytes,
          currStartRow * this.rowBytes,
          (currStartRow + rowsToCopy) * this.rowBytes
        );
        this.writeY = stitchCutY + rowsToCopy;
      }
    } else {
      // lockedDirection === "up": prepend new top rows above existing canvas while preserving Frame 0's bottom
      if (this.acceptedScrollSteps === 0) {
        this.appliedStickyTop = this.stickyTop;
        if (this.stickyTop > 0) {
          this.canvasBuf.copy(this.canvasBuf, 0, this.stickyTop * this.rowBytes, H * this.rowBytes);
          this.writeY = H - this.stickyTop;
        }
      } else if (this.stickyTop < this.appliedStickyTop) {
        const restoreRows = this.appliedStickyTop - this.stickyTop;
        this._ensureRowCapacity(this.writeY + restoreRows);
        this.canvasBuf.copy(this.canvasBuf, restoreRows * this.rowBytes, 0, this.writeY * this.rowBytes);
        this.lastAcceptedFrame.copy(
          this.canvasBuf,
          0,
          this.stickyTop * this.rowBytes,
          this.appliedStickyTop * this.rowBytes
        );
        this.writeY += restoreRows;
        this.appliedStickyTop = this.stickyTop;
      }

      // In upward match, prevFrame=curr (higher in doc) and currFrame=lastAcceptedFrame/canvasTail (lower in doc)
      const cutCurrBuf = matchedViaCanvasTail ? this.canvasBuf : this.lastAcceptedFrame;
      const cutCurrBodyTop = matchedViaCanvasTail ? 0 : bodyTop;
      const cut = this._selectMinimumEnergyCutRow(
        curr,
        cutCurrBuf,
        bodyTop,
        dy,
        ovH,
        prevFeat,
        matchedCurrFeat,
        { ...cutOpts, prevBodyTop: bodyTop, currBodyTop: cutCurrBodyTop }
      );
      kBest = cut.kBest;
      cutEnergy = cut.cutEnergy;

      let newTopRows = dy + kBest; // curr rows [bodyTop .. bodyTop + dy + kBest)
      const keptExistingRows = Math.max(0, this.writeY - kBest);
      const maxBodyRows = Math.max(1, this.maxHeight - this.appliedStickyTop);

      if (newTopRows + keptExistingRows >= maxBodyRows) {
        const excess = newTopRows + keptExistingRows - maxBodyRows;
        const currStartTrim = Math.min(newTopRows, excess);
        newTopRows -= currStartTrim;
        this.reachedMaxHeight = true;
        this.reachedEnd = true;
        if (newTopRows > 0) {
          this._ensureRowCapacity(newTopRows + keptExistingRows + this.appliedStickyTop);
          this.canvasBuf.copy(
            this.canvasBuf,
            newTopRows * this.rowBytes,
            kBest * this.rowBytes,
            (kBest + keptExistingRows) * this.rowBytes
          );
          const srcRow0 = bodyTop + currStartTrim;
          curr.copy(
            this.canvasBuf,
            0,
            srcRow0 * this.rowBytes,
            (srcRow0 + newTopRows) * this.rowBytes
          );
          this.writeY = newTopRows + keptExistingRows;
        }
      } else if (newTopRows > 0) {
        this._ensureRowCapacity(newTopRows + keptExistingRows + this.appliedStickyTop);
        this.canvasBuf.copy(
          this.canvasBuf,
          newTopRows * this.rowBytes,
          kBest * this.rowBytes,
          (kBest + keptExistingRows) * this.rowBytes
        );
        curr.copy(
          this.canvasBuf,
          0,
          bodyTop * this.rowBytes,
          (bodyTop + newTopRows) * this.rowBytes
        );
        this.writeY = newTopRows + keptExistingRows;
      }
      stitchCutY = newTopRows;
    }

    this.lastAcceptedFrame = curr;
    this.lastAcceptedFeat = { feat: currFeat, bodyTop, bodyBottom };
    this.frameCount++;
    this.acceptedScrollSteps++;
    this.totalScrolledDy += dy;
    this.lastDy = this.lockedDirection === "up" ? -dy : dy;
    this.lastConfidence = Math.max(0, Math.min(1, 1 - forwardMatch.verifyScore / 28));

    return {
      accepted: true,
      reconnected: wasLost,
      frameIndex: this.frameCount - 1,
      dy,
      signedDy: this.lastDy,
      lockedDirection: this.lockedDirection,
      cutOffsetInOverlap: kBest,
      cutRowAbsoluteY: stitchCutY,
      cutEnergy,
      stickyTop: this.stickyTop,
      stickyBottom: this.stickyBottom,
      reachedEnd: this.reachedEnd,
      reachedMaxHeight: this.reachedMaxHeight,
      fastScrollWarning: false,
      reverseScrollWarning: false,
      lostOverlap: false,
      reanchorReady: false,
      reanchorOffsetPx: 0,
      confidence: this.lastConfidence,
      mad: forwardMatch.verifyScore,
      totalHeight: this.getPreviewHeight()
    };
  }

  /**
   * Generates a live vertical preview thumbnail (including pending sticky header/footer from latest accepted frame)
   * without mutating ongoing stitch state.
   */
  getPreviewThumbnail({ maxWidth = 132, maxHeight = 360, compressionLevel = 1 } = {}) {
    if (this.frameCount === 0) return null;
    if (this.finalizedResult) {
      return encodeThumbnailDataUrl(this.finalizedResult.rgba, this.width, this.finalizedResult.height, {
        maxWidth,
        maxHeight,
        compressionLevel
      });
    }
    if (this.lockedDirection === "up" && this.acceptedScrollSteps > 0) {
      const headRows = this.appliedStickyTop;
      const totalH = Math.min(this.maxHeight, this.writeY + headRows);
      if (headRows > 0 && this.lastAcceptedFrame) {
        const tmp = Buffer.allocUnsafe(totalH * this.rowBytes);
        this.lastAcceptedFrame.copy(tmp, 0, 0, headRows * this.rowBytes);
        this.canvasBuf.copy(tmp, headRows * this.rowBytes, 0, (totalH - headRows) * this.rowBytes);
        return encodeThumbnailDataUrl(tmp, this.width, totalH, { maxWidth, maxHeight, compressionLevel });
      }
      return encodeThumbnailDataUrl(this.canvasBuf.subarray(0, totalH * this.rowBytes), this.width, totalH, {
        maxWidth,
        maxHeight,
        compressionLevel
      });
    }
    const tailRows = this.acceptedScrollSteps > 0 ? this.appliedStickyBottom : 0;
    const totalH = Math.min(this.maxHeight, this.writeY + tailRows);
    if (tailRows > 0 && this.lastAcceptedFrame) {
      this._ensureRowCapacity(this.writeY + tailRows);
      const srcY0 = this.frameHeight - tailRows;
      this.lastAcceptedFrame.copy(
        this.canvasBuf,
        this.writeY * this.rowBytes,
        srcY0 * this.rowBytes,
        this.frameHeight * this.rowBytes
      );
    }
    return encodeThumbnailDataUrl(this.canvasBuf.subarray(0, totalH * this.rowBytes), this.width, totalH, {
      maxWidth,
      maxHeight,
      compressionLevel
    });
  }

  /**
   * Finalizes the long screenshot by attaching pending sticky header/footer from the final accepted frame
   * and optionally encoding the full-height PNG buffer.
   */
  finalize({ encodePng = true, compressionLevel = 3 } = {}) {
    if (this.finalizedResult) {
      if (encodePng && !this.finalizedResult.pngBuffer) {
        this.finalizedResult.pngBuffer = encodePngRgba(
          this.finalizedResult.rgba,
          this.finalizedResult.width,
          this.finalizedResult.height,
          { compressionLevel }
        );
      }
      return this.finalizedResult;
    }

    if (this.frameCount === 0) {
      throw new Error("Cannot finalize empty ScrollStitcher with 0 frames");
    }

    let finalH = this.writeY;
    let finalStickyTop = this.stickyTop;
    let finalStickyBottom = this.stickyBottom;

    if (this.lockedDirection === "up" && this.acceptedScrollSteps > 0) {
      const headRows = this.appliedStickyTop;
      finalStickyTop = headRows;
      if (headRows > 0 && this.lastAcceptedFrame) {
        const allowedHead = Math.max(0, Math.min(headRows, this.maxHeight - this.writeY));
        if (allowedHead > 0) {
          this._ensureRowCapacity(this.writeY + allowedHead);
          this.canvasBuf.copy(this.canvasBuf, allowedHead * this.rowBytes, 0, this.writeY * this.rowBytes);
          this.lastAcceptedFrame.copy(this.canvasBuf, 0, 0, allowedHead * this.rowBytes);
          finalH += allowedHead;
        }
      }
    } else {
      const tailRows = this.acceptedScrollSteps > 0 ? this.appliedStickyBottom : 0;
      finalStickyBottom = tailRows;
      if (tailRows > 0 && this.lastAcceptedFrame) {
        const allowedTail = Math.max(0, Math.min(tailRows, this.maxHeight - this.writeY));
        if (allowedTail > 0) {
          this._ensureRowCapacity(this.writeY + allowedTail);
          const srcY0 = this.frameHeight - tailRows;
          this.lastAcceptedFrame.copy(
            this.canvasBuf,
            this.writeY * this.rowBytes,
            srcY0 * this.rowBytes,
            (srcY0 + allowedTail) * this.rowBytes
          );
          finalH += allowedTail;
        }
      }
    }

    const rgba = this.canvasBuf.subarray(0, finalH * this.rowBytes);
    const pngBuffer = encodePng ? encodePngRgba(rgba, this.width, finalH, { compressionLevel }) : null;

    this.finalizedResult = {
      width: this.width,
      height: finalH,
      rgba,
      pngBuffer,
      lockedDirection: this.lockedDirection || "down",
      stickyTop: finalStickyTop,
      stickyBottom: finalStickyBottom,
      frameCount: this.frameCount,
      acceptedSteps: this.acceptedScrollSteps,
      totalScrolledDy: this.totalScrolledDy
    };
    return this.finalizedResult;
  }
}

module.exports = {
  MAX_STITCH_HEIGHT,
  ScrollStitcher,
  FrameSettleGate,
  encodePngRgba,
  decodePngRgba,
  readPngDimensions,
  normalizeFrameToRgba,
  generateThumbnailRgba,
  encodeThumbnailDataUrl,
  cropRgbaRows,
  sliceRgbaVertical,
  slicePngBufferForOcr,
  computeFrameMad,
  areFramesSettled,
  waitForSettledFrame
};
