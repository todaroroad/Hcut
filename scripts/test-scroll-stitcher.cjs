"use strict";

const assert = require("assert");
const {
  ScrollStitcher,
  encodePngRgba,
  decodePngRgba,
  readPngDimensions,
  encodeThumbnailDataUrl,
  cropRgbaRows,
  slicePngBufferForOcr,
  areFramesSettled,
  waitForSettledFrame
} = require("../src/scroll-stitcher");

function fillRectRgba(buf, width, height, x0, y0, w, h, r, g, b) {
  const sx = Math.max(0, x0 | 0);
  const sy = Math.max(0, y0 | 0);
  const ex = Math.min(width, (x0 + w) | 0);
  const ey = Math.min(height, (y0 + h) | 0);
  for (let y = sy; y < ey; y++) {
    const rowOff = y * width * 4;
    for (let x = sx; x < ex; x++) {
      const p = rowOff + x * 4;
      buf[p] = r;
      buf[p + 1] = g;
      buf[p + 2] = b;
      buf[p + 3] = 255;
    }
  }
}

// Deterministic pseudo-glyph block drawer (simulates crisp bitmap text & syntax tokens with inter-line blank gaps)
function drawPseudoTextLine(buf, width, height, xStart, yTop, lineHeight, seed, palette) {
  let x = xStart;
  let s = (seed * 2654435761) >>> 0;
  const wordCount = 3 + (s % 6);
  for (let w = 0; w < wordCount; w++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const charCount = 2 + (s % 7);
    const color = palette[(s >>> 8) % palette.length];
    for (let c = 0; c < charCount; c++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const cw = 5 + (s % 3);
      if (x + cw + 12 >= width - 28) return;
      // Draw deterministic 2D glyph strokes so vertical & horizontal gradients resemble real font stems
      for (let gy = 0; gy < lineHeight; gy++) {
        for (let gx = 0; gx < cw; gx++) {
          const bit = ((s >>> ((gy + gx * 3) % 24)) ^ (gy * 7 + gx * 13)) & 3;
          if (bit !== 0) {
            fillRectRgba(buf, width, height, x + gx, yTop + gy, 1, 1, color[0], color[1], color[2]);
          }
        }
      }
      x += cw + 2;
    }
    x += 7 + (s % 6);
  }
}

function compareBodyRegionIgnoringScrollbar(bufA, yA, bufB, yB, width, rows, rightExclude = 24) {
  const checkW = width - rightExclude;
  let maxDiff = 0;
  for (let r = 0; r < rows; r++) {
    const offA = (yA + r) * width * 4;
    const offB = (yB + r) * width * 4;
    for (let x = 0; x < checkW; x++) {
      const pA = offA + x * 4;
      const pB = offB + x * 4;
      const d = Math.max(
        Math.abs(bufA[pA] - bufB[pB]),
        Math.abs(bufA[pA + 1] - bufB[pB + 1]),
        Math.abs(bufA[pA + 2] - bufB[pB + 2])
      );
      if (d > maxDiff) maxDiff = d;
    }
  }
  return maxDiff;
}

/**
 * Scenario 1: Fixed 64px Sticky Header + Fixed 48px Sticky Footer + Right 18px Counter-Moving Scrollbar
 */
function testStickyHeaderFooterAndScrollbar() {
  const W = 360;
  const VIEW_H = 380;
  const STICKY_TOP = 64;
  const STICKY_BOT = 48;
  const BODY_VIEW_H = VIEW_H - STICKY_TOP - STICKY_BOT; // 268px
  const TOTAL_DOC_BODY_H = 920;

  // Build full ground-truth scrollable body (920px tall)
  const docBody = Buffer.alloc(W * TOTAL_DOC_BODY_H * 4, 255);
  fillRectRgba(docBody, W, TOTAL_DOC_BODY_H, 0, 0, W, TOTAL_DOC_BODY_H, 250, 251, 253);

  const textPalette = [
    [29, 29, 31],
    [0, 122, 255],
    [81, 81, 84]
  ];
  for (let lineIdx = 0, y = 16; y + 14 < TOTAL_DOC_BODY_H - 12; y += 26, lineIdx++) {
    if (lineIdx % 5 === 2) {
      // Card / banner block inside document
      fillRectRgba(docBody, W, TOTAL_DOC_BODY_H, 18, y - 4, W - 52, 20, 232, 240, 254);
    }
    drawPseudoTextLine(docBody, W, TOTAL_DOC_BODY_H, 24, y, 13, 100 + lineIdx * 17, textPalette);
  }

  // Build fixed 64px header & fixed 48px footer
  const headerBuf = Buffer.alloc(W * STICKY_TOP * 4, 255);
  fillRectRgba(headerBuf, W, STICKY_TOP, 0, 0, W, STICKY_TOP, 238, 240, 245);
  fillRectRgba(headerBuf, W, STICKY_TOP, 0, STICKY_TOP - 2, W, 2, 198, 202, 212);
  drawPseudoTextLine(headerBuf, W, STICKY_TOP, 20, 22, 14, 9991, [[20, 20, 24], [0, 102, 214]]);

  const footerBuf = Buffer.alloc(W * STICKY_BOT * 4, 255);
  fillRectRgba(footerBuf, W, STICKY_BOT, 0, 0, W, STICKY_BOT, 236, 238, 243);
  fillRectRgba(footerBuf, W, STICKY_BOT, 0, 0, W, 2, 196, 200, 210);
  drawPseudoTextLine(footerBuf, W, STICKY_BOT, 24, 16, 13, 8883, [[60, 62, 68], [52, 199, 89]]);

  function renderViewportAt(scrollY) {
    const frame = Buffer.allocUnsafe(W * VIEW_H * 4);
    // 1. Copy fixed 64px top bar
    headerBuf.copy(frame, 0, 0, STICKY_TOP * W * 4);
    // 2. Copy scrolling body window [scrollY .. scrollY + BODY_VIEW_H)
    docBody.copy(
      frame,
      STICKY_TOP * W * 4,
      scrollY * W * 4,
      (scrollY + BODY_VIEW_H) * W * 4
    );
    // 3. Copy fixed 48px bottom bar
    footerBuf.copy(frame, (VIEW_H - STICKY_BOT) * W * 4, 0, STICKY_BOT * W * 4);

    // 4. Draw 18px right scrollbar moving DOWNWARD relative to viewport (opposite to upward content motion!)
    const sbX = W - 18;
    fillRectRgba(frame, W, VIEW_H, sbX, STICKY_TOP, 18, BODY_VIEW_H, 232, 233, 237);
    const maxScroll = TOTAL_DOC_BODY_H - BODY_VIEW_H;
    const thumbH = 54;
    const thumbY = STICKY_TOP + Math.round((scrollY / maxScroll) * (BODY_VIEW_H - thumbH));
    fillRectRgba(frame, W, VIEW_H, sbX + 3, thumbY, 12, thumbH, 130, 134, 142);
    return frame;
  }

  const scrollOffsets = [0, 112, 228, 340, 456, 564, TOTAL_DOC_BODY_H - BODY_VIEW_H]; // 652
  const stitcher = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });

  for (let i = 0; i < scrollOffsets.length; i++) {
    const res = stitcher.pushFrame(renderViewportAt(scrollOffsets[i]));
    assert.strictEqual(res.accepted, true, `Frame ${i} should be accepted`);
    assert.strictEqual(res.fastScrollWarning, false, `Frame ${i} should not warn`);
    if (i > 0) {
      const expectedDy = scrollOffsets[i] - scrollOffsets[i - 1];
      assert.strictEqual(res.dy, expectedDy, `Frame ${i} dy expected ${expectedDy}, got ${res.dy}`);
      assert.strictEqual(res.stickyTop, STICKY_TOP, `Frame ${i} stickyTop expected ${STICKY_TOP}, got ${res.stickyTop}`);
      assert.strictEqual(res.stickyBottom, STICKY_BOT, `Frame ${i} stickyBottom expected ${STICKY_BOT}, got ${res.stickyBottom}`);
    }
  }

  const thumb = stitcher.getPreviewThumbnail({ maxWidth: 120, maxHeight: 300 });
  assert.ok(thumb && thumb.dataUrl.startsWith("data:image/png;base64,"), "Preview thumbnail dataURL should be valid");

  const final = stitcher.finalize({ encodePng: true });
  const expectedTotalH = STICKY_TOP + TOTAL_DOC_BODY_H + STICKY_BOT; // 64 + 920 + 48 = 1032
  assert.strictEqual(final.height, expectedTotalH, `Stitched height expected ${expectedTotalH}, got ${final.height}`);
  assert.strictEqual(final.stickyTop, STICKY_TOP);
  assert.strictEqual(final.stickyBottom, STICKY_BOT);

  // Verify stickyTop appears ONCE at top, body matches ground-truth pixel-for-pixel, stickyBottom appears ONCE at bottom!
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(final.rgba, 0, headerBuf, 0, W, STICKY_TOP, 24), 0, "Header pixels must match Frame 0");
  assert.strictEqual(
    compareBodyRegionIgnoringScrollbar(final.rgba, STICKY_TOP, docBody, 0, W, TOTAL_DOC_BODY_H, 24),
    0,
    "Stitched body pixels must match full document ground truth with zero duplicate header/footer"
  );
  assert.strictEqual(
    compareBodyRegionIgnoringScrollbar(final.rgba, STICKY_TOP + TOTAL_DOC_BODY_H, footerBuf, 0, W, STICKY_BOT, 24),
    0,
    "Footer pixels must match final frame"
  );

  return { height: final.height, stickyTop: final.stickyTop, stickyBottom: final.stickyBottom, steps: final.acceptedSteps };
}

/**
 * Scenario 2: Dark Code Editor (High-contrast syntax lines + BGRA input format) -> exact dy, zero character slicing
 */
function testDarkCodeEditorBgra() {
  const W = 420;
  const VIEW_H = 340;
  const TOTAL_H = 1020;

  const fullRgba = Buffer.alloc(W * TOTAL_H * 4, 255);
  // VS Code dark editor background (#1E1E1E) + left gutter (#252526)
  fillRectRgba(fullRgba, W, TOTAL_H, 0, 0, W, TOTAL_H, 30, 30, 30);
  fillRectRgba(fullRgba, W, TOTAL_H, 0, 0, 44, TOTAL_H, 37, 37, 38);

  const codePalette = [
    [86, 156, 214],  // keyword blue
    [78, 201, 176],  // type teal
    [206, 145, 120], // string salmon
    [220, 220, 170], // function yellow
    [212, 212, 212]  // identifier light gray
  ];

  const LINE_STEP = 22;
  const GLYPH_H = 13;
  for (let line = 0, y = 12; y + GLYPH_H < TOTAL_H - 10; y += LINE_STEP, line++) {
    // Line number in gutter
    drawPseudoTextLine(fullRgba, W, TOTAL_H, 12, y + 1, 10, 5000 + line, [[133, 133, 133]]);
    // Indented syntax tokens (leave clean 9px blank dark gap between lines!)
    const indent = 56 + ((line * 3 + (line >> 1)) % 5) * 16;
    if (line % 9 !== 4) {
      drawPseudoTextLine(fullRgba, W, TOTAL_H, indent, y, GLYPH_H, 700 + line * 31, codePalette);
    }
  }

  function sliceAsBgra(scrollY) {
    const bgra = Buffer.allocUnsafe(W * VIEW_H * 4);
    const srcStart = scrollY * W * 4;
    for (let i = 0; i < W * VIEW_H * 4; i += 4) {
      bgra[i] = fullRgba[srcStart + i + 2];     // B
      bgra[i + 1] = fullRgba[srcStart + i + 1]; // G
      bgra[i + 2] = fullRgba[srcStart + i];     // R
      bgra[i + 3] = 0;                          // Win32 GDI alpha=0 simulation
    }
    return bgra;
  }

  const offsets = [0, 137, 281, 419, 553, TOTAL_H - VIEW_H]; // 680 (non-multiples of LINE_STEP!)
  const stitcher = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "bgra" });

  for (let i = 0; i < offsets.length; i++) {
    const r = stitcher.pushFrame(sliceAsBgra(offsets[i]));
    assert.strictEqual(r.accepted, true, `Dark code frame ${i} must be accepted`);
    if (i > 0) {
      const expectedDy = offsets[i] - offsets[i - 1];
      assert.strictEqual(r.dy, expectedDy, `Dark code frame ${i} dy expected ${expectedDy}, got ${r.dy}`);
      assert.ok(r.cutEnergy < 1.0, `Cut should land on blank dark inter-line gap (got energy=${r.cutEnergy})`);
    }
  }

  const final = stitcher.finalize({ encodePng: false });
  assert.strictEqual(final.height, TOTAL_H);
  assert.strictEqual(
    compareBodyRegionIgnoringScrollbar(final.rgba, 0, fullRgba, 0, W, TOTAL_H, 24),
    0,
    "Dark code editor stitched pixels must be 100% lossless with zero character clipping"
  );
  return { height: final.height, steps: final.acceptedSteps };
}

/**
 * Scenario 3: Sparse Pure-White Document with Large Blank Whitespace -> no blank false-match, hard cut strictly in blank gap
 */
function testSparseWhiteDocumentHardCut() {
  const W = 380;
  const VIEW_H = 360;
  const TOTAL_H = 960;

  const doc = Buffer.alloc(W * TOTAL_H * 4, 255); // 100% pure #FFFFFF paper

  // Sparse paragraphs separated by 110px ~ 150px of pure white space!
  const paraTops = [70, 230, 410, 585, 760];
  const ink = [[25, 25, 28], [45, 45, 50]];
  const occupiedRows = new Set();

  paraTops.forEach((py, pIdx) => {
    for (let ln = 0; ln < 3; ln++) {
      const ly = py + ln * 22;
      drawPseudoTextLine(doc, W, TOTAL_H, 32, ly, 13, 3300 + pIdx * 41 + ln * 7, ink);
      for (let r = ly; r < ly + 13; r++) occupiedRows.add(r);
    }
  });

  const offsets = [0, 140, 290, 445, TOTAL_H - VIEW_H]; // 600
  const stitcher = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });

  for (let i = 0; i < offsets.length; i++) {
    const y0 = offsets[i];
    const frame = doc.subarray(y0 * W * 4, (y0 + VIEW_H) * W * 4);
    const res = stitcher.pushFrame(frame);
    assert.strictEqual(res.accepted, true, `White doc frame ${i} should be accepted`);
    assert.strictEqual(res.stickyTop, 0, "Pure white top margin must NOT be misclassified as sticky header");
    assert.strictEqual(res.stickyBottom, 0, "Pure white bottom margin must NOT be misclassified as sticky footer");
    if (i > 0) {
      const expectedDy = offsets[i] - offsets[i - 1];
      assert.strictEqual(res.dy, expectedDy, `White doc frame ${i} dy expected ${expectedDy}, got ${res.dy}`);
      assert.ok(
        !occupiedRows.has(res.cutRowAbsoluteY),
        `Seam cut row y=${res.cutRowAbsoluteY} MUST land in blank whitespace, never inside a text glyph line!`
      );
      assert.strictEqual(res.cutEnergy < 0.5, true, `Blank line cut energy should be ~0, got ${res.cutEnergy}`);
    }
  }

  const final = stitcher.finalize({ encodePng: false });
  assert.strictEqual(final.height, TOTAL_H);
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(final.rgba, 0, doc, 0, W, TOTAL_H, 0), 0);
  return { height: final.height, steps: final.acceptedSteps };
}

/**
 * Scenario 4: Reached Bottom Repeated Frames + Frame-Settle Gate -> triggers reachedEnd: true & zero dirty strip appended
 */
async function testReachedEndAndSettleGate() {
  const W = 300;
  const VIEW_H = 260;
  const TOTAL_H = 420;

  const doc = Buffer.alloc(W * TOTAL_H * 4, 255);
  fillRectRgba(doc, W, TOTAL_H, 0, 0, W, TOTAL_H, 246, 247, 249);
  for (let i = 0, y = 14; y + 12 < TOTAL_H - 8; y += 22, i++) {
    drawPseudoTextLine(doc, W, TOTAL_H, 20, y, 12, 900 + i * 19, [[32, 34, 38], [0, 110, 230]]);
  }

  // Also test waitForSettledFrame filtering 2 moving intermediate frames before settling on frame #3
  const settleSeq = [
    doc.subarray(20 * W * 4, (20 + VIEW_H) * W * 4),
    doc.subarray(55 * W * 4, (55 + VIEW_H) * W * 4),
    doc.subarray(80 * W * 4, (80 + VIEW_H) * W * 4),
    doc.subarray(80 * W * 4, (80 + VIEW_H) * W * 4)
  ];
  let pollIdx = 0;
  const settledRes = await waitForSettledFrame(
    async () => settleSeq[Math.min(settleSeq.length - 1, pollIdx++)],
    { width: W, height: VIEW_H, pixelFormat: "rgba", pollIntervalMs: 5, maxWaitMs: 120, sleepFn: () => Promise.resolve() }
  );
  assert.strictEqual(settledRes.settled, true, "waitForSettledFrame must detect settled consecutive frames");
  assert.strictEqual(settledRes.polls, 4);
  assert.strictEqual(areFramesSettled(settleSeq[2], settleSeq[3], W, VIEW_H, { pixelFormat: "rgba" }).settled, true);

  const stitcher = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba", endRepeatThreshold: 2 });
  stitcher.pushFrame(doc.subarray(0, VIEW_H * W * 4));
  const step1 = stitcher.pushFrame(doc.subarray(80 * W * 4, (80 + VIEW_H) * W * 4));
  assert.strictEqual(step1.accepted, true);
  assert.strictEqual(step1.dy, 80);

  const bottomY = TOTAL_H - VIEW_H; // 160
  const step2 = stitcher.pushFrame(doc.subarray(bottomY * W * 4, (bottomY + VIEW_H) * W * 4));
  assert.strictEqual(step2.accepted, true);
  assert.strictEqual(step2.dy, 80);
  const heightAtBottom = stitcher.getPreviewHeight();
  assert.strictEqual(heightAtBottom, TOTAL_H);

  // Feed 3 consecutive identical bottom frames -> must NOT append any pixels and must trigger reachedEnd: true!
  const dup1 = stitcher.pushFrame(doc.subarray(bottomY * W * 4, (bottomY + VIEW_H) * W * 4));
  assert.strictEqual(dup1.accepted, false);
  assert.strictEqual(dup1.dy, 0);
  assert.strictEqual(stitcher.getPreviewHeight(), TOTAL_H);

  const dup2 = stitcher.pushFrame(doc.subarray(bottomY * W * 4, (bottomY + VIEW_H) * W * 4));
  assert.strictEqual(dup2.accepted, false);
  assert.strictEqual(dup2.reachedEnd, true, "2nd repeated bottom frame must trigger reachedEnd: true");
  assert.strictEqual(stitcher.getPreviewHeight(), TOTAL_H);

  const dup3 = stitcher.pushFrame(doc.subarray(bottomY * W * 4, (bottomY + VIEW_H) * W * 4));
  assert.strictEqual(dup3.accepted, false);
  assert.strictEqual(dup3.reachedEnd, true);

  const final = stitcher.finalize({ encodePng: false });
  assert.strictEqual(final.height, TOTAL_H, "Repeated bottom frames must never append dirty strips");
  return { height: final.height, reachedEnd: dup2.reachedEnd };
}

/**
 * Scenario 5: Fast-Scroll Frame Jump Warning + >16,384px (18,000px tall) Pure Node PNG Encoding & OCR Slicing Verification
 */
function testFastScrollWarningAnd18000PxPng() {
  const W = 280;
  const VIEW_H = 300;

  const frameA = Buffer.alloc(W * VIEW_H * 4, 255);
  fillRectRgba(frameA, W, VIEW_H, 0, 0, W, VIEW_H, 252, 252, 254);
  for (let i = 0, y = 14; y < VIEW_H - 16; y += 20, i++) {
    drawPseudoTextLine(frameA, W, VIEW_H, 18, y, 12, 1111 + i * 29, [[20, 20, 24], [210, 50, 45]]);
  }

  // Completely disjoint frame (simulating >100% viewport fast jump with zero valid overlap)
  const frameDisjoint = Buffer.alloc(W * VIEW_H * 4, 255);
  fillRectRgba(frameDisjoint, W, VIEW_H, 0, 0, W, VIEW_H, 28, 36, 48);
  for (let i = 0, y = 10; y < VIEW_H - 16; y += 25, i++) {
    fillRectRgba(frameDisjoint, W, VIEW_H, 22 + (i % 4) * 35, y, 140, 14, 90 + i * 12, 190, 120);
  }

  const stitcher = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });
  stitcher.pushFrame(frameA);
  const jumpRes = stitcher.pushFrame(frameDisjoint);
  assert.strictEqual(jumpRes.accepted, false, "Disjoint fast-scroll jump must NOT be hard-stitched");
  assert.strictEqual(jumpRes.fastScrollWarning, true, "Disjoint jump must set fastScrollWarning: true");
  assert.strictEqual(stitcher.getPreviewHeight(), VIEW_H, "Height must stay unchanged on rejected jump");

  // Ultra-tall 18,000px (> 16,384px Chromium texture cap) Pure Node PNG Encode + Header/IHDR + Round-Trip + OCR Slicer check!
  const TALL_W = 256;
  const TALL_H = 18000;
  const tallRgba = Buffer.allocUnsafe(TALL_W * TALL_H * 4);
  for (let y = 0; y < TALL_H; y++) {
    const rowOff = y * TALL_W * 4;
    const rBand = (y * 3) & 0xff;
    const gBand = (y >>> 6) & 0xff;
    const bBand = ((TALL_H - y) * 5) & 0xff;
    for (let x = 0; x < TALL_W; x++) {
      const p = rowOff + x * 4;
      tallRgba[p] = (rBand + x) & 0xff;
      tallRgba[p + 1] = gBand;
      tallRgba[p + 2] = bBand;
      tallRgba[p + 3] = 255;
    }
  }

  const pngBuf = encodePngRgba(tallRgba, TALL_W, TALL_H, { compressionLevel: 2 });
  assert.ok(Buffer.isBuffer(pngBuf) && pngBuf.length > 1024, "18000px PNG buffer must be non-empty");

  // Verify 8-byte PNG signature
  const expectedSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.strictEqual(pngBuf.subarray(0, 8).equals(expectedSig), true, "PNG 8-byte signature must match");

  // Verify IHDR chunk tag & exact Big-Endian width (256) and height (18000) bytes
  assert.strictEqual(pngBuf.toString("ascii", 12, 16), "IHDR", "First chunk must be IHDR");
  assert.strictEqual(pngBuf.readUInt32BE(16), TALL_W, `IHDR width must be ${TALL_W}`);
  assert.strictEqual(pngBuf.readUInt32BE(20), TALL_H, `IHDR height must be ${TALL_H}`);
  assert.strictEqual(pngBuf[24], 8, "IHDR bitDepth must be 8");
  assert.strictEqual(pngBuf[25], 6, "IHDR colorType must be 6 (RGBA)");

  const dim = readPngDimensions(pngBuf);
  assert.deepStrictEqual(dim, { width: TALL_W, height: TALL_H, bitDepth: 8, colorType: 6 });

  // Verify pure-Node decode round-trip at top, middle (y=9000), and bottom (y=17999)
  const decoded = decodePngRgba(pngBuf);
  assert.strictEqual(decoded.width, TALL_W);
  assert.strictEqual(decoded.height, TALL_H);
  for (const probeY of [0, 4096, 9000, 16384, 17999]) {
    const off = (probeY * TALL_W + 123) * 4;
    assert.strictEqual(decoded.rgba[off], tallRgba[off]);
    assert.strictEqual(decoded.rgba[off + 1], tallRgba[off + 1]);
    assert.strictEqual(decoded.rgba[off + 2], tallRgba[off + 2]);
    assert.strictEqual(decoded.rgba[off + 3], 255);
  }

  // Verify OCR overlapped slicer handles 18,000px PNG cleanly
  const sliced = slicePngBufferForOcr(pngBuf, { thresholdHeight: 2400, sliceHeight: 1800, overlap: 160 });
  assert.strictEqual(sliced.sliced, true);
  assert.ok(sliced.slices.length >= 10, `Expected >= 10 overlapped OCR slices for 18000px, got ${sliced.slices.length}`);
  assert.strictEqual(sliced.slices[0].offsetY, 0);
  assert.strictEqual(sliced.slices[sliced.slices.length - 1].endY, TALL_H);

  return { fastScrollWarning: jumpRes.fastScrollWarning, pngWidth: TALL_W, pngHeight: TALL_H, pngBytes: pngBuf.length, ocrSlices: sliced.slices.length };
}

/**
 * Scenario 6: Strict Single-Direction Downward Ratchet + Reverse-Scroll Rejection + Post-Scroll Crop
 */
function testOneWayDownwardRatchetAndTrimCrop() {
  const W = 320;
  const VIEW_H = 300;
  const DOC_H = 860;
  const doc = Buffer.alloc(W * DOC_H * 4, 255);
  fillRectRgba(doc, W, DOC_H, 0, 0, W, DOC_H, 248, 249, 252);
  for (let idx = 0, y = 14; y + 14 < DOC_H - 10; y += 24, idx++) {
    drawPseudoTextLine(doc, W, DOC_H, 20, y, 12, 3300 + idx * 31, [[22, 24, 29], [0, 122, 255]]);
  }
  const viewAt = (sy) => {
    const out = Buffer.allocUnsafe(W * VIEW_H * 4);
    doc.copy(out, 0, sy * W * 4, (sy + VIEW_H) * W * 4);
    return out;
  };

  const st = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });
  st.pushFrame(viewAt(0));
  const s1 = st.pushFrame(viewAt(120), { hwWheelDirection: "down" });
  assert.strictEqual(s1.accepted, true);
  assert.strictEqual(s1.lockedDirection, "down");

  const s2 = st.pushFrame(viewAt(250), { hwWheelDirection: "down" });
  assert.strictEqual(s2.accepted, true);
  const heightAtFrontier = st.getPreviewHeight();
  assert.strictEqual(heightAtFrontier, 550);

  // User accidentally scrolls BACKWARD (upward) to y=160 -> MUST reject & keep frontier at 250!
  const rev1 = st.pushFrame(viewAt(160), { hwWheelDirection: "up" });
  assert.strictEqual(rev1.accepted, false);
  assert.strictEqual(rev1.reverseScrollWarning, true);
  assert.strictEqual(st.getPreviewHeight(), heightAtFrontier);

  // User scrolls back down partially (y=210, still above frontier 250) -> still rejected until passing frontier!
  const catchup = st.pushFrame(viewAt(210), { hwWheelDirection: "down" });
  assert.strictEqual(catchup.accepted, false);
  assert.strictEqual(st.getPreviewHeight(), heightAtFrontier);

  // User scrolls past frontier (y=380) -> seamlessly resumes stitching without duplicate rows!
  const s3 = st.pushFrame(viewAt(380), { hwWheelDirection: "down" });
  assert.strictEqual(s3.accepted, true);
  assert.strictEqual(s3.reverseScrollWarning, false);

  const fin = st.finalize({ encodePng: false });
  assert.strictEqual(fin.height, 680);
  const diffFull = compareBodyRegionIgnoringScrollbar(fin.rgba, 0, doc, 0, W, 680, 0);
  assert.strictEqual(diffFull, 0, "Stitched downward ratchet image must match ground-truth doc pixel-for-pixel");

  // Post-scroll user trims top 95px and bottom 135px -> keeps [95, 545) => height 450px
  const trimmed = cropRgbaRows(fin.rgba, fin.width, fin.height, 95, 545, { encodePng: true });
  assert.strictEqual(trimmed.width, W);
  assert.strictEqual(trimmed.height, 450);
  assert.strictEqual(trimmed.isTrimmed, true);
  const trimDims = readPngDimensions(trimmed.pngBuffer);
  assert.strictEqual(trimDims.height, 450);
  const diffTrim = compareBodyRegionIgnoringScrollbar(trimmed.rgba, 0, doc, 95, W, 450, 0);
  assert.strictEqual(diffTrim, 0, "Trimmed cropRgbaRows slice must match ground-truth rows [95..545) pixel-for-pixel");

  return { fullHeight: fin.height, trimmedHeight: trimmed.height, lockedDirection: fin.lockedDirection };
}

/**
 * Scenario 7: Strict Single-Direction Upward Lock (Scrolling Bottom -> Top) + Reverse Downward Block
 */
function testOneWayUpwardLockAndStickyPeel() {
  const W = 320;
  const VIEW_H = 320;
  const STICKY_TOP = 44;
  const STICKY_BOT = 36;
  const BODY_H = VIEW_H - STICKY_TOP - STICKY_BOT; // 240
  const DOC_BODY_H = 640;

  const docBody = Buffer.alloc(W * DOC_BODY_H * 4, 255);
  fillRectRgba(docBody, W, DOC_BODY_H, 0, 0, W, DOC_BODY_H, 252, 252, 250);
  for (let idx = 0, y = 14; y + 14 < DOC_BODY_H - 10; y += 24, idx++) {
    drawPseudoTextLine(docBody, W, DOC_BODY_H, 20, y, 12, 7700 + idx * 29, [[30, 32, 36], [210, 80, 20]]);
  }
  const hdr = Buffer.alloc(W * STICKY_TOP * 4, 255);
  fillRectRgba(hdr, W, STICKY_TOP, 0, 0, W, STICKY_TOP, 232, 235, 242);
  drawPseudoTextLine(hdr, W, STICKY_TOP, 16, 15, 12, 5151, [[15, 15, 20]]);

  const ftr = Buffer.alloc(W * STICKY_BOT * 4, 255);
  fillRectRgba(ftr, W, STICKY_BOT, 0, 0, W, STICKY_BOT, 230, 233, 240);
  drawPseudoTextLine(ftr, W, STICKY_BOT, 16, 11, 12, 6161, [[40, 45, 50]]);

  const renderAt = (sy) => {
    const f = Buffer.allocUnsafe(W * VIEW_H * 4);
    hdr.copy(f, 0);
    docBody.copy(f, STICKY_TOP * W * 4, sy * W * 4, (sy + BODY_H) * W * 4);
    ftr.copy(f, (VIEW_H - STICKY_BOT) * W * 4);
    return f;
  };

  const st = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });
  st.pushFrame(renderAt(400)); // Start at bottom (400..640)
  const u1 = st.pushFrame(renderAt(270), { hwWheelDirection: "up" });
  assert.strictEqual(u1.accepted, true);
  assert.strictEqual(u1.lockedDirection, "up");

  // Accidental downward scroll to 340 -> must block!
  const revDown = st.pushFrame(renderAt(340), { hwWheelDirection: "down" });
  assert.strictEqual(revDown.accepted, false);
  assert.strictEqual(revDown.reverseScrollWarning, true);

  // Resume scrolling up: 135 -> 0
  assert.strictEqual(st.pushFrame(renderAt(135), { hwWheelDirection: "up" }).accepted, true);
  assert.strictEqual(st.pushFrame(renderAt(0), { hwWheelDirection: "up" }).accepted, true);

  const fin = st.finalize({ encodePng: false });
  assert.strictEqual(fin.height, STICKY_TOP + DOC_BODY_H + STICKY_BOT);
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(fin.rgba, 0, hdr, 0, W, STICKY_TOP, 0), 0);
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(fin.rgba, STICKY_TOP, docBody, 0, W, DOC_BODY_H, 0), 0);
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(fin.rgba, STICKY_TOP + DOC_BODY_H, ftr, 0, W, STICKY_BOT, 0), 0);
  return { height: fin.height, lockedDirection: fin.lockedDirection };
}

/**
 * Helper: Builds a deterministic 5-column staggered masonry waterfall document (Xiaohongshu / Pinterest style)
 * with textured image cards & titles, plus a renderer supporting a centered 40%-width floating top search capsule
 * and per-column live DOM mutations (cursor hover dark overlay / video autoplay / lazy grey-skeleton-to-photo pop-in).
 */
function createWaterfallFixture({ W = 800, VIEW_H = 440, DOC_H = 1280 } = {}) {
  const doc = Buffer.alloc(W * DOC_H * 4, 255);
  fillRectRgba(doc, W, DOC_H, 0, 0, W, DOC_H, 248, 249, 251);

  const COLS = 5;
  const padX = 20;
  const gapX = 12;
  const colW = Math.floor((W - padX * 2 - gapX * (COLS - 1)) / COLS);
  const colRects = [];
  const cardColors = [
    [224, 96, 85],
    [66, 133, 244],
    [52, 168, 83],
    [244, 180, 0],
    [156, 86, 214],
    [24, 162, 184],
    [232, 118, 52]
  ];

  const colCards = Array.from({ length: COLS }, () => []);
  for (let c = 0; c < COLS; c++) {
    const cx = padX + c * (colW + gapX);
    colRects.push({ x0: cx, x1: cx + colW, w: colW });
    let y = 16 + ((c * 37) % 58);
    let idx = 0;
    while (y + 110 < DOC_H - 12) {
      const cardH = 112 + (((c * 29 + idx * 43) % 5) * 18);
      if (y + cardH >= DOC_H - 8) break;
      const baseCol = cardColors[(c * 3 + idx * 2) % cardColors.length];
      // Card body
      fillRectRgba(doc, W, DOC_H, cx, y, colW, cardH, 255, 255, 255);
      // Textured photo cover (unique 2D deterministic pattern per card!)
      const imgH = cardH - 34;
      fillRectRgba(doc, W, DOC_H, cx + 2, y + 2, colW - 4, imgH, baseCol[0], baseCol[1], baseCol[2]);
      let s = ((c + 1) * 73856093 ^ (idx + 1) * 19349663) >>> 0;
      for (let b = 0; b < 14; b++) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const bx = cx + 6 + (s % Math.max(8, colW - 36));
        const by = y + 6 + ((s >>> 8) % Math.max(8, imgH - 22));
        const bw = 14 + ((s >>> 16) % 24);
        const bh = 10 + ((s >>> 20) % 18);
        const cr = (baseCol[0] + 45 + (s & 63)) % 255;
        const cg = (baseCol[1] + 35 + ((s >>> 6) & 63)) % 255;
        const cb = (baseCol[2] + 55 + ((s >>> 12) & 63)) % 255;
        fillRectRgba(doc, W, DOC_H, bx, by, Math.min(bw, cx + colW - 4 - bx), Math.min(bh, y + imgH - by), cr, cg, cb);
      }
      // Card title lines
      drawPseudoTextLine(doc, W, DOC_H, cx + 6, y + imgH + 8, 10, 4100 + c * 100 + idx * 13, [[30, 32, 36], [90, 94, 102]]);
      colCards[c].push({ x: cx, y, w: colW, h: cardH, imgH });
      y += cardH + 14;
      idx++;
    }
  }

  // Distinct signature color for centered 40%-width floating search capsule (y=10..56, x=240..560)
  const capX = Math.floor(W * 0.30);
  const capW = Math.floor(W * 0.40);
  const capY = 10;
  const capH = 46;
  const CAPSULE_SIG = [235, 241, 250];

  function renderFrame(scrollY, { drawFloatingCapsule = true, hoverCols = [], skeletonCols = [], brightCols = [] } = {}) {
    const f = Buffer.allocUnsafe(W * VIEW_H * 4);
    doc.copy(f, 0, scrollY * W * 4, (scrollY + VIEW_H) * W * 4);

    // Simulate cursor hover dark dimming overlay + video autoplay glow on hoverCols
    for (const c of hoverCols) {
      const { x0, x1 } = colRects[c];
      for (let y = 0; y < VIEW_H; y++) {
        const rowOff = y * W * 4;
        for (let x = x0; x < x1; x++) {
          const p = rowOff + x * 4;
          f[p] = Math.max(0, f[p] - 92);
          f[p + 1] = Math.max(0, f[p + 1] - 92);
          f[p + 2] = Math.max(0, f[p + 2] - 88);
        }
      }
    }

    // Simulate unloaded grey skeleton placeholder on skeletonCols
    for (const c of skeletonCols) {
      const { x0, w } = colRects[c];
      fillRectRgba(f, W, VIEW_H, x0, 0, w, VIEW_H, 232, 233, 236);
    }

    // Simulate bright newly loaded vibrant video/photo takeover on brightCols
    for (const c of brightCols) {
      const { x0, w } = colRects[c];
      fillRectRgba(f, W, VIEW_H, x0, 0, w, VIEW_H, 252, 212, 40);
      drawPseudoTextLine(f, W, VIEW_H, x0 + 8, 90, 14, 9999 + c, [[200, 20, 60]]);
    }

    // Centered floating top search capsule (leaves cards visible on left, right, AND top 10px gap!)
    if (drawFloatingCapsule) {
      fillRectRgba(f, W, VIEW_H, capX, capY, capW, capH, CAPSULE_SIG[0], CAPSULE_SIG[1], CAPSULE_SIG[2]);
      fillRectRgba(f, W, VIEW_H, capX, capY, capW, 2, 180, 192, 212);
      fillRectRgba(f, W, VIEW_H, capX, capY + capH - 2, capW, 2, 180, 192, 212);
      drawPseudoTextLine(f, W, VIEW_H, capX + 18, capY + 16, 13, 818181, [[40, 44, 54], [255, 40, 80]]);
    }
    return f;
  }

  return { W, VIEW_H, DOC_H, doc, colRects, capX, capW, capY, capH, CAPSULE_SIG, renderFrame };
}

/**
 * Scenario 8: 5-Column Waterfall Masonry + 40% Centered Floating Search Capsule + 2 Mutating Columns
 */
function testWaterfallFloatingCapsuleAndMutatingColumns() {
  const fx = createWaterfallFixture({ W: 800, VIEW_H: 440, DOC_H: 1280 });
  const stitcher = new ScrollStitcher({ width: fx.W, frameHeight: fx.VIEW_H, pixelFormat: "rgba" });

  // Frame 0: col 3 starts as grey skeleton, col 1 normal
  const offsets = [0, 142, 285, 431, 588, 720, 840];
  const frameMutations = [
    { hoverCols: [], skeletonCols: [3] },         // Frame 0: col 3 unloaded grey skeleton
    { hoverCols: [1], skeletonCols: [] },         // Frame 1: col 1 hovered darkened + col 3 popped in bright photo (2 cols mutated!)
    { hoverCols: [1], skeletonCols: [4] },        // Frame 2: col 1 still hovered + col 4 skeleton (1 col mutated)
    { hoverCols: [2], skeletonCols: [4] },        // Frame 3: cursor moved col 1 -> col 2 (2 cols mutated!)
    { hoverCols: [2], skeletonCols: [] },         // Frame 4: col 4 popped in bright photo (1 col mutated)
    { hoverCols: [], skeletonCols: [3] },         // Frame 5: col 2 unhovered + col 3 lazy skeleton (2 cols mutated!)
    { hoverCols: [1], skeletonCols: [] }          // Frame 6: col 1 hovered + col 3 popped in (2 cols mutated!)
  ];

  for (let i = 0; i < offsets.length; i++) {
    const f = fx.renderFrame(offsets[i], { drawFloatingCapsule: true, ...frameMutations[i] });
    const res = stitcher.pushFrame(f, { hwWheelDirection: "down" });
    assert.strictEqual(res.accepted, true, `Waterfall frame ${i} must be accepted despite 2 mutating columns + floating capsule`);
    assert.strictEqual(res.fastScrollWarning, false, `Waterfall frame ${i} must not warn`);
    if (i > 0) {
      const expectedDy = offsets[i] - offsets[i - 1];
      assert.strictEqual(res.dy, expectedDy, `Waterfall frame ${i} dy expected ${expectedDy}, got ${res.dy} (0px drift required)`);
      assert.strictEqual(res.stickyTop, 0, "Centered 40% floating capsule must NOT trigger full-width stickyTop");
    }
  }

  // Verify 2D strip mask detected the centered floating capsule (>= 50px in center strips, 0 in outer strips)
  const maxStripTop = Math.max(...stitcher.stripStickyTop);
  assert.ok(maxStripTop >= fx.capY + fx.capH - 2, `Expected center stripStickyTop >= ${fx.capY + fx.capH - 2}, got ${maxStripTop}`);
  assert.strictEqual(stitcher.stripStickyTop[0], 0, "Outer left scrolling strip must keep stripStickyTop=0");

  const final = stitcher.finalize({ encodePng: false });
  assert.strictEqual(final.height, fx.DOC_H, `Expected exact waterfall height ${fx.DOC_H}, got ${final.height}`);

  // Verify centered floating search capsule was NEVER stamped mid-image below y=64!
  let capsuleStampRowsBelowTop = 0;
  for (let y = fx.capY + fx.capH + 8; y < final.height; y++) {
    let matchesBorder = 0;
    let samples = 0;
    for (let x = fx.capX + 10; x < fx.capX + fx.capW - 10; x += 6) {
      const p = (y * fx.W + x) * 4;
      samples++;
      if (
        Math.abs(final.rgba[p] - 180) <= 2 &&
        Math.abs(final.rgba[p + 1] - 192) <= 2 &&
        Math.abs(final.rgba[p + 2] - 212) <= 2
      ) {
        matchesBorder++;
      }
    }
    if (samples > 0 && matchesBorder / samples > 0.85) {
      capsuleStampRowsBelowTop++;
    }
  }
  assert.strictEqual(capsuleStampRowsBelowTop, 0, `Floating search capsule must NEVER be stamped mid-image (found ${capsuleStampRowsBelowTop} border rows)`);

  return { height: final.height, maxStripTop, steps: final.acceptedSteps };
}

/**
 * Scenario 9: Lost-Overlap Self-Healing ("滚回去续上") — Case B (above frontier + mutating columns) & Case A (into overlap)
 */
function testLostOverlapScrollBackToReconnect() {
  const fx = createWaterfallFixture({ W: 800, VIEW_H: 440, DOC_H: 1400 });
  const stitcher = new ScrollStitcher({ width: fx.W, frameHeight: fx.VIEW_H, pixelFormat: "rgba" });

  // Normal stitching to Y_frontier = 260
  assert.strictEqual(stitcher.pushFrame(fx.renderFrame(0)).accepted, true);
  const s1 = stitcher.pushFrame(fx.renderFrame(130), { hwWheelDirection: "down" });
  assert.strictEqual(s1.accepted, true);
  assert.strictEqual(s1.dy, 130);
  const s2 = stitcher.pushFrame(fx.renderFrame(260), { hwWheelDirection: "down" });
  assert.strictEqual(s2.accepted, true);
  assert.strictEqual(s2.dy, 130);
  const heightAtFrontier = stitcher.getPreviewHeight(); // 700
  assert.strictEqual(heightAtFrontier, 260 + fx.VIEW_H);

  // Fast jump > 92% VIEW_H (260 -> 720, dy=460 > VIEW_H) -> triggers fastScrollWarning + lostOverlap!
  const jump = stitcher.pushFrame(fx.renderFrame(720), { hwWheelDirection: "down" });
  assert.strictEqual(jump.accepted, false);
  assert.strictEqual(jump.fastScrollWarning, true);
  assert.strictEqual(jump.lostOverlap, true);
  assert.strictEqual(jump.reanchorReady, false);
  assert.strictEqual(stitcher.getPreviewHeight(), heightAtFrontier);

  // Case B: User scrolls back UP ABOVE frontier (Y = 150, 110px before frontier=260),
  // EVEN THOUGH columns 0 & 4 mutated while user was away!
  const backAbove = stitcher.pushFrame(
    fx.renderFrame(150, { hoverCols: [0], skeletonCols: [4] }),
    { hwWheelDirection: "up" }
  );
  assert.strictEqual(backAbove.accepted, false);
  assert.strictEqual(backAbove.reanchorReady, true, "Scrolling back above frontier must activate reanchorReady");
  assert.strictEqual(backAbove.reanchorOffsetPx, 110, `Expected reanchorOffsetPx=110, got ${backAbove.reanchorOffsetPx}`);
  assert.strictEqual(backAbove.fastScrollWarning, false, "Reanchor found must clear fastScrollWarning");
  assert.strictEqual(backAbove.reverseScrollWarning, false, "Recovering from lostOverlap must NOT show scary reverseScrollWarning");
  assert.strictEqual(stitcher.getPreviewHeight(), heightAtFrontier);

  // User scrolls back DOWN to Y = 210 (still 50px before frontier) -> slides live anchor smoothly, ZERO duplicate rows!
  const approach = stitcher.pushFrame(
    fx.renderFrame(210, { hoverCols: [0], skeletonCols: [4] }),
    { hwWheelDirection: "down" }
  );
  assert.strictEqual(approach.accepted, false);
  assert.strictEqual(approach.reanchorReady, true);
  assert.strictEqual(approach.reanchorOffsetPx, 50, `Expected remaining offset 50, got ${approach.reanchorOffsetPx}`);
  assert.strictEqual(stitcher.getPreviewHeight(), heightAtFrontier);

  // Now mutate a 3rd column (col 2 -> bright) so stale lastAcceptedFrame (Y=260) differs in 3 full columns,
  // while live reanchorState (Y=210) already incorporates cols 0 & 4 -> crossing frontier to Y=360 MUST reconnect cleanly!
  const crossed = stitcher.pushFrame(
    fx.renderFrame(360, { hoverCols: [0], skeletonCols: [4], brightCols: [2] }),
    { hwWheelDirection: "down" }
  );
  assert.strictEqual(crossed.accepted, true, "Scrolling past frontier from reanchorState MUST reconnect seamlessly");
  assert.strictEqual(crossed.reconnected, true);
  assert.strictEqual(crossed.dy, 100, `Expected exact netNewDy=100 (360-260), got ${crossed.dy}`);
  assert.strictEqual(crossed.fastScrollWarning, false);
  assert.strictEqual(crossed.reverseScrollWarning, false);
  assert.strictEqual(crossed.lostOverlap, false);
  assert.strictEqual(crossed.reanchorReady, false);
  assert.strictEqual(stitcher.getPreviewHeight(), 360 + fx.VIEW_H, "ZERO duplicate rows & ZERO gap on reconnect");

  // Case A: Another fast jump (360 -> 860), then user rolls UP directly INTO overlap zone [360, 360+0.85*440] at Y=470!
  const jump2 = stitcher.pushFrame(fx.renderFrame(860), { hwWheelDirection: "down" });
  assert.strictEqual(jump2.accepted, false);
  assert.strictEqual(jump2.fastScrollWarning, true);
  assert.strictEqual(jump2.lostOverlap, true);

  const backIntoOverlap = stitcher.pushFrame(
    fx.renderFrame(470, { hoverCols: [0], skeletonCols: [4] }),
    { hwWheelDirection: "up" }
  );
  assert.strictEqual(backIntoOverlap.accepted, true, "Case A: rolling up into forward overlap zone MUST accept immediately");
  assert.strictEqual(backIntoOverlap.dy, 110, `Case A expected dy=110, got ${backIntoOverlap.dy}`);
  assert.strictEqual(backIntoOverlap.lostOverlap, false);
  assert.strictEqual(backIntoOverlap.fastScrollWarning, false);
  assert.strictEqual(backIntoOverlap.reverseScrollWarning, false);

  // Continue normal scrolling after reconnect
  const nextStep = stitcher.pushFrame(fx.renderFrame(600, { hoverCols: [0], skeletonCols: [4] }), { hwWheelDirection: "down" });
  assert.strictEqual(nextStep.accepted, true);
  assert.strictEqual(nextStep.dy, 130);

  const fin = stitcher.finalize({ encodePng: false });
  assert.strictEqual(fin.height, 600 + fx.VIEW_H, `Expected exact height ${600 + fx.VIEW_H}, got ${fin.height}`);

  // Verify clean unmutated column 1 & column 3 match ground truth pixel-for-pixel across the entire reconnected height (below capsule)!
  for (const cleanCol of [1, 3]) {
    const { x0, x1 } = fx.colRects[cleanCol];
    let maxDiff = 0;
    for (let y = fx.capY + fx.capH + 10; y < fin.height; y++) {
      const off = y * fx.W * 4;
      for (let x = x0; x < x1; x++) {
        const p = off + x * 4;
        const d = Math.max(
          Math.abs(fin.rgba[p] - fx.doc[p]),
          Math.abs(fin.rgba[p + 1] - fx.doc[p + 1]),
          Math.abs(fin.rgba[p + 2] - fx.doc[p + 2])
        );
        if (d > maxDiff) maxDiff = d;
      }
    }
    assert.strictEqual(maxDiff, 0, `Clean column ${cleanCol} must have 0px drift/gap/duplicate across reconnect (maxDiff=${maxDiff})`);
  }

  return { height: fin.height, steps: fin.acceptedSteps };
}

/**
 * Scenario 10: Manual 1-Click forceReanchorHere Fallback for Destructive Virtual-DOM Recycling
 */
function testManualForceReanchorHereFallback() {
  const W = 360;
  const VIEW_H = 300;
  const DOC_H = 720;

  const docA = Buffer.alloc(W * DOC_H * 4, 255);
  fillRectRgba(docA, W, DOC_H, 0, 0, W, DOC_H, 248, 250, 252);
  for (let i = 0, y = 14; y < DOC_H - 16; y += 22, i++) {
    drawPseudoTextLine(docA, W, DOC_H, 18, y, 12, 1200 + i * 23, [[25, 28, 34], [0, 110, 235]]);
  }

  // Completely different recycled virtual-DOM document section B
  const docB = Buffer.alloc(W * DOC_H * 4, 255);
  fillRectRgba(docB, W, DOC_H, 0, 0, W, DOC_H, 32, 36, 44);
  for (let i = 0, y = 14; y < DOC_H - 16; y += 24, i++) {
    drawPseudoTextLine(docB, W, DOC_H, 22, y, 12, 8800 + i * 37, [[230, 234, 240], [82, 208, 130]]);
  }

  const slice = (buf, sy) => buf.subarray(sy * W * 4, (sy + VIEW_H) * W * 4);
  const st = new ScrollStitcher({ width: W, frameHeight: VIEW_H, pixelFormat: "rgba" });

  assert.strictEqual(st.pushFrame(slice(docA, 0)).accepted, true);
  assert.strictEqual(st.pushFrame(slice(docA, 120), { hwWheelDirection: "down" }).accepted, true);
  assert.strictEqual(st.getPreviewHeight(), 420);

  // Disjoint recycled view triggers lostOverlap / fastScrollWarning
  const lost = st.pushFrame(slice(docB, 0), { hwWheelDirection: "down" });
  assert.strictEqual(lost.accepted, false);
  assert.strictEqual(lost.fastScrollWarning, true);
  assert.strictEqual(lost.lostOverlap, true);

  // User clicks "在此处续接" -> forceReanchorHere cleanly resets frontier & appends 2px divider + docB[0..VIEW_H)
  const forced = st.forceReanchorHere(slice(docB, 0));
  assert.strictEqual(forced.accepted, true);
  assert.strictEqual(forced.forcedReanchor, true);
  assert.strictEqual(forced.lostOverlap, false);
  assert.strictEqual(forced.fastScrollWarning, false);
  assert.strictEqual(st.getPreviewHeight(), 420 + 2 + VIEW_H);

  // Subsequent normal scroll in docB resumes seamlessly!
  const afterForce = st.pushFrame(slice(docB, 110), { hwWheelDirection: "down" });
  assert.strictEqual(afterForce.accepted, true);
  assert.strictEqual(afterForce.dy, 110);

  const fin = st.finalize({ encodePng: false });
  assert.strictEqual(fin.height, 420 + 2 + VIEW_H + 110);
  // Verify section A top [0..420) and section B [422..422+410) match ground truth pixel-for-pixel
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(fin.rgba, 0, docA, 0, W, 420, 0), 0);
  assert.strictEqual(compareBodyRegionIgnoringScrollbar(fin.rgba, 422, docB, 0, W, VIEW_H + 110, 0), 0);

  return { height: fin.height, steps: fin.acceptedSteps };
}

(async () => {
  const t0 = Date.now();
  const r1 = testStickyHeaderFooterAndScrollbar();
  console.log("[PASS] 1. Sticky 64px Header + 48px Footer + 18px Reverse Scrollbar ->", JSON.stringify(r1));

  const r2 = testDarkCodeEditorBgra();
  console.log("[PASS] 2. Dark Code Editor High-Contrast Syntax (BGRA) ->", JSON.stringify(r2));

  const r3 = testSparseWhiteDocumentHardCut();
  console.log("[PASS] 3. Sparse Pure-White Document Blank-Gap Hard Cut ->", JSON.stringify(r3));

  const r4 = await testReachedEndAndSettleGate();
  console.log("[PASS] 4. Bottom Repeated Frames (reachedEnd) & Frame-Settle Gate ->", JSON.stringify(r4));

  const r5 = testFastScrollWarningAnd18000PxPng();
  console.log("[PASS] 5. Fast-Scroll Warning & 18,000px Pure-Node PNG + OCR Slicer ->", JSON.stringify(r5));

  const r6 = testOneWayDownwardRatchetAndTrimCrop();
  console.log("[PASS] 6. One-Way Downward Ratchet + Reverse Block + Trim Crop ->", JSON.stringify(r6));

  const r7 = testOneWayUpwardLockAndStickyPeel();
  console.log("[PASS] 7. One-Way Upward Lock + Sticky Peel + Reverse Block ->", JSON.stringify(r7));

  const r8 = testWaterfallFloatingCapsuleAndMutatingColumns();
  console.log("[PASS] 8. 5-Column Waterfall + 40% Floating Search Capsule + 2 Mutating Columns ->", JSON.stringify(r8));

  const r9 = testLostOverlapScrollBackToReconnect();
  console.log("[PASS] 9. Lost-Overlap Self-Healing Reconnect (Case A & Case B + Mutating Columns) ->", JSON.stringify(r9));

  const r10 = testManualForceReanchorHereFallback();
  console.log("[PASS] 10. Manual forceReanchorHere Continuation Fallback ->", JSON.stringify(r10));

  console.log(`ALL 10 SCROLL-STITCHER TEST SUITES PASSED in ${Date.now() - t0}ms!`);
})().catch((err) => {
  console.error("[FAIL] test-scroll-stitcher.cjs:", err);
  process.exit(1);
});
