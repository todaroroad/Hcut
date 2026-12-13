"use strict";

/**
 * Precision Spatial OCR Live-Text Selection Engine for Hcut (shared by Studio & Paster).
 *
 * Replaces flaky browser DOM `user-select: text` across disjoint absolute `<p>` boxes with:
 * 1. Proportional per-character spatial advance mapping (eliminates 2-6 char horizontal offset drift).
 * 2. Column-aware 2D reading-block clustering (dragging down one column never pollutes adjacent sidebars).
 * 3. Single-surface pointer capture + line/character hysteresis deadbands (zero "一闪一闪" flicker & zero cursor thrash).
 * 4. Explicit GPU-composited `.ocr-sel-quad` highlight rendering (never vanishes when WebContentsView/Studio takes focus).
 */

const CJK_CHAR_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const FULLWIDTH_CHAR_RE = /[\u3000-\u303f\uff00-\uffef]/;
const NARROW_ASCII_RE = /[iIl1|!.,:;'`()\[\]{}\/\\-]/;
const WIDE_ASCII_RE = /[MW@%&QOGD]/;
const WORD_ASCII_RE = /[A-Za-z0-9_./:-]/;
const PUNCT_OR_SPACE_RE = /[\s\u3000-\u303f\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65.,!?;:'"()\[\]{}<>\/\\|+-]/;
const CJK_OR_FULLWIDTH_JOIN_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af\u3000-\u303f\uff00-\uffef]/;

/**
 * Single-pass OCR newline cleaner: joins hard-wrapped CJK lines without spaces ("小时\n候" -> "小时候",
 * "甲\n乙\n丙" -> "甲乙丙") while separating Latin/number tokens with a single space ("Hcut\nv1.2.6" -> "Hcut v1.2.6").
 */
function smartCleanNewlines(str) {
  const normalized = String(str || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  return normalized.replace(/[ \t]*\n+[ \t]*/g, (_match, offset, full) => {
    const prevCh = offset > 0 ? full[offset - 1] : "";
    const afterIdx = offset + _match.length;
    const nextCh = afterIdx < full.length ? full[afterIdx] : "";
    if (!prevCh || !nextCh) return "";
    return CJK_OR_FULLWIDTH_JOIN_RE.test(prevCh) && CJK_OR_FULLWIDTH_JOIN_RE.test(nextCh) ? "" : " ";
  });
}

let sharedMeasureCtx = null;

function defaultCharWeight(ch) {
  if (!ch) return 0.5;
  if (ch === " " || ch === "\t") return 0.34;
  if (CJK_CHAR_RE.test(ch) || FULLWIDTH_CHAR_RE.test(ch)) return 1.0;
  if (NARROW_ASCII_RE.test(ch)) return 0.32;
  if (WIDE_ASCII_RE.test(ch)) return 0.78;
  const code = ch.codePointAt(0) || 0;
  if (code >= 65 && code <= 90) return 0.66; // A-Z
  if (code > 0xffff) return 1.0; // Emoji / astral symbols
  return 0.55; // a-z, 0-9, common symbols
}

function getCanvasCharMeasureFn() {
  if (typeof document === "undefined") return null;
  try {
    if (!sharedMeasureCtx) {
      const c = document.createElement("canvas");
      sharedMeasureCtx = c.getContext("2d");
      if (sharedMeasureCtx) {
        sharedMeasureCtx.font = '400 20px "Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif';
      }
    }
    if (!sharedMeasureCtx) return null;
    const cache = new Map();
    return (ch) => {
      let w = cache.get(ch);
      if (w === undefined) {
        w = Math.max(2, sharedMeasureCtx.measureText(ch).width);
        cache.set(ch, w);
      }
      return w;
    };
  } catch {
    return null;
  }
}

/**
 * Builds a column-aware spatial OCR model from PP-OCRv6 lines `[{ box, text, mean }]`.
 */
function buildSpatialOcrModel(rawLines, natW, natH, customMeasureFn = null) {
  const safeW = Math.max(1, Number(natW) || 1);
  const safeH = Math.max(1, Number(natH) || 1);
  const measureFn = customMeasureFn || getCanvasCharMeasureFn() || defaultCharWeight;

  const parsed = [];
  (Array.isArray(rawLines) ? rawLines : []).forEach((item, rawIdx) => {
    const b = item?.box;
    const text = typeof item?.text === "string" ? item.text : "";
    if (!Array.isArray(b) || b.length < 4 || !text.trim()) return;

    const x0 = Number(b[0][0]) || 0;
    const y0 = Number(b[0][1]) || 0;
    const x1 = Number(b[1][0]) || 0;
    const y1 = Number(b[1][1]) || 0;
    const x2 = Number(b[2][0]) || 0;
    const y2 = Number(b[2][1]) || 0;
    const x3 = Number(b[3][0]) || 0;
    const y3 = Number(b[3][1]) || 0;

    const eUx = ((x1 - x0) + (x2 - x3)) * 0.5;
    const eUy = ((y1 - y0) + (y2 - y3)) * 0.5;
    const eVx = ((x3 - x0) + (x2 - x1)) * 0.5;
    const eVy = ((y3 - y0) + (y2 - y1)) * 0.5;
    const wPx = Math.max(2, Math.hypot(eUx, eUy));
    const hPx = Math.max(4, Math.hypot(eVx, eVy));
    const ux = eUx / wPx;
    const uy = eUy / wPx;
    let vx = eVx / hPx;
    let vy = eVy / hPx;
    let det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-4) {
      vx = -uy;
      vy = ux;
      det = 1;
    }
    const absDet = Math.abs(det);
    const perpH = Math.max(2, hPx * absDet);
    const shear = ux * vx + uy * vy;
    const skewDeg = (Math.atan2(shear, absDet) * 180) / Math.PI;
    const angleDeg = (Math.atan2(uy, ux) * 180) / Math.PI;

    const minX = Math.min(x0, x1, x2, x3);
    const maxX = Math.max(x0, x1, x2, x3);
    const minY = Math.min(y0, y1, y2, y3);
    const maxY = Math.max(y0, y1, y2, y3);

    const chars = Array.from(text);
    const weights = new Float64Array(chars.length);
    let totalWeight = 0;
    for (let i = 0; i < chars.length; i++) {
      const cw = Math.max(0.15, Number(measureFn(chars[i])) || defaultCharWeight(chars[i]));
      weights[i] = cw;
      totalWeight += cw;
    }

    const charOffsets = new Float64Array(chars.length + 1);
    charOffsets[0] = 0;
    if (totalWeight > 0) {
      let acc = 0;
      for (let i = 0; i < chars.length; i++) {
        acc += weights[i];
        charOffsets[i + 1] = (acc / totalWeight) * wPx;
      }
      charOffsets[chars.length] = wPx;
    }

    parsed.push({
      rawIdx,
      text,
      chars,
      charOffsets,
      x0,
      y0,
      wPx,
      hPx,
      ux,
      uy,
      vx,
      vy,
      det,
      absDet,
      perpH,
      skewDeg,
      angleDeg,
      minX,
      maxX,
      minY,
      maxY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      isSpanningBanner: false,
      maxLeadLeftPx: Infinity,
      maxLeadRightPx: Infinity,
      blockId: -1,
      orderIdx: -1
    });
  });

  if (parsed.length === 0) {
    return { natW: safeW, natH: safeH, lines: [], blocks: [], rawStream: "", lineStreamSpans: [] };
  }

  // Sort top-to-bottom, merging near-identical baselines left-to-right
  parsed.sort((a, b) => {
    const minH = Math.min(a.hPx, b.hPx);
    if (Math.abs(a.cy - b.cy) > minH * 0.48) return a.cy - b.cy;
    return a.minX - b.minX;
  });

  // Compute safe neighbor-bounded horizontal lead-in margins for items sharing a baseline,
  // AND detect persistent vertical column gutters across ALL vertically overlapping box pairs
  // (handles real-world staggered 2-column UIs where left sidebar font size != right paragraph font size!).
  const candSplits = [];
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      const a = parsed[i];
      const b = parsed[j];
      const minH = Math.min(a.hPx, b.hPx);
      const maxH = Math.max(a.hPx, b.hPx);
      if (b.minY - a.maxY > maxH * 1.5) break;

      const vOverlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      if (vOverlap < -minH * 0.25) continue;

      const leftIt = a.minX <= b.minX ? a : b;
      const rightIt = leftIt === a ? b : a;
      const gapW = rightIt.minX - leftIt.maxX;
      if (gapW <= 0) continue;

      if (Math.abs(a.cy - b.cy) <= minH * 0.55) {
        leftIt.maxLeadRightPx = Math.min(leftIt.maxLeadRightPx, gapW * 0.45);
        rightIt.maxLeadLeftPx = Math.min(rightIt.maxLeadLeftPx, gapW * 0.45);
      }

      if (gapW >= minH * 0.72) {
        // Only record adjacent horizontal splits (skip if a 3rd box sits horizontally between leftIt and rightIt on this band!)
        const bandMinY = Math.max(leftIt.minY, rightIt.minY) - minH * 0.2;
        const bandMaxY = Math.min(leftIt.maxY, rightIt.maxY) + minH * 0.2;
        let hasIntermediateBox = false;
        for (let m = 0; m < parsed.length; m++) {
          if (m === i || m === j) continue;
          const mid = parsed[m];
          if (mid.maxY < bandMinY || mid.minY > bandMaxY) continue;
          if (mid.maxX > leftIt.maxX + 2 && mid.minX < rightIt.minX - 2) {
            hasIntermediateBox = true;
            break;
          }
        }
        if (!hasIntermediateBox) {
          candSplits.push({
            leftId: leftIt.rawIdx,
            rightId: rightIt.rawIdx,
            left: leftIt.maxX,
            right: rightIt.minX,
            minY: Math.min(leftIt.minY, rightIt.minY),
            maxY: Math.max(leftIt.maxY, rightIt.maxY),
            refH: minH
          });
        }
      }
    }
  }

  candSplits.sort((a, b) => a.minY - b.minY);

  // Cluster vertically recurring horizontal gaps across >= 2 distinct lines on each side into confirmed column gutters
  const gutterClusters = [];
  for (const sp of candSplits) {
    let joined = false;
    for (const cl of gutterClusters) {
      if (sp.minY - cl.maxY > Math.max(sp.refH, cl.avgH) * 4.5) continue;
      const interL = Math.max(cl.left, sp.left);
      const interR = Math.min(cl.right, sp.right);
      const minH = Math.min(cl.avgH, sp.refH);
      if (interR - interL >= minH * 0.55) {
        cl.left = interL;
        cl.right = interR;
        cl.minY = Math.min(cl.minY, sp.minY);
        cl.maxY = Math.max(cl.maxY, sp.maxY);
        const count = cl.leftIds.size + cl.rightIds.size;
        cl.avgH = (cl.avgH * count + sp.refH) / (count + 1);
        cl.leftIds.add(sp.leftId);
        cl.rightIds.add(sp.rightId);
        joined = true;
        break;
      }
    }
    if (!joined) {
      gutterClusters.push({
        left: sp.left,
        right: sp.right,
        minY: sp.minY,
        maxY: sp.maxY,
        avgH: sp.refH,
        leftIds: new Set([sp.leftId]),
        rightIds: new Set([sp.rightId])
      });
    }
  }

  const confirmedGutters = gutterClusters
    .filter((cl) => {
      if (cl.leftIds.size < 2 || cl.rightIds.size < 2) return false;
      // Ensure NO interior line inside [cl.minY, cl.maxY] bridges straight across this vertical gutter
      // (a spanning title ABOVE cl.minY or footer BELOW cl.maxY is outside the interior band and stays allowed!)
      const interiorTop = cl.minY + cl.avgH * 0.35;
      const interiorBot = cl.maxY - cl.avgH * 0.35;
      for (const ln of parsed) {
        if (ln.cy > interiorTop && ln.cy < interiorBot) {
          if (ln.minX < cl.left - ln.hPx * 0.25 && ln.maxX > cl.right + ln.hPx * 0.25) {
            return false;
          }
        }
      }
      return true;
    })
    .map((cl) => ({
      left: cl.left,
      right: cl.right,
      center: (cl.left + cl.right) * 0.5,
      minY: cl.minY,
      maxY: cl.maxY,
      avgH: cl.avgH
    }));

  // Isolate full-width spanning titles/headers that bridge across a confirmed multi-row column gutter
  for (const ln of parsed) {
    for (const g of confirmedGutters) {
      const nearVertically = ln.maxY >= g.minY - g.avgH * 4.5 && ln.minY <= g.maxY + g.avgH * 4.5;
      if (nearVertically && ln.minX <= g.left - ln.hPx * 0.45 && ln.maxX >= g.right + ln.hPx * 0.45) {
        ln.isSpanningBanner = true;
        break;
      }
    }
  }

  const crossesConfirmedGutter = (leftEdgeX, rightEdgeX, minY, maxY, refH) => {
    for (const g of confirmedGutters) {
      if (maxY < g.minY - refH * 1.6 || minY > g.maxY + refH * 1.6) continue;
      if (leftEdgeX <= g.center + refH * 0.35 && rightEdgeX >= g.center - refH * 0.35) {
        return true;
      }
    }
    return false;
  };

  // Helper: checks if any nearby non-banner paragraph line bridges a horizontal gap [gapLeft, gapRight]
  // (distinguishes inline code pills / inline icons like `[npm test]` or `[folder] Hcut` from true multi-column gutters!)
  const isHorizontalGapBridged = (gapLeft, gapRight, cy, refH) => {
    if (crossesConfirmedGutter(gapLeft, gapRight, cy - refH * 0.5, cy + refH * 0.5, refH)) {
      return false;
    }
    for (const other of parsed) {
      if (other.isSpanningBanner) continue;
      if (Math.abs(other.cy - cy) <= refH * 4.5 && Math.abs(other.cy - cy) > refH * 0.45) {
        if (other.minX <= gapLeft - refH * 0.2 && other.maxX >= gapRight + refH * 0.2) {
          return true;
        }
      }
    }
    return false;
  };

  // 2D Column-Aware Reading-Block Clustering
  const blocks = [];
  for (const line of parsed) {
    let bestBlock = null;
    let bestScore = Infinity;

    for (const blk of blocks) {
      // Never merge a full-width spanning banner with narrow multi-column content!
      if (Boolean(line.isSpanningBanner) !== Boolean(blk.isSpanningBanner)) continue;

      const last = blk.lines[blk.lines.length - 1];
      const refH = Math.max(line.hPx, last.hPx, blk.avgH);
      const sameRow = Math.abs(line.cy - last.cy) <= Math.min(line.hPx, last.hPx) * 0.52;

      if (sameRow) {
        const gapX = line.minX - last.maxX;
        if (crossesConfirmedGutter(last.maxX, line.minX, line.minY, line.maxY, refH)) {
          continue;
        }
        const withinBlkSpan = line.minX <= blk.maxX + refH * 0.8 && line.maxX >= blk.minX - refH * 0.8;
        const bridgedInline =
          gapX > refH * 1.85 &&
          gapX <= refH * 5.2 &&
          (withinBlkSpan || isHorizontalGapBridged(last.maxX, line.minX, line.cy, refH));
        if (gapX >= -refH * 0.65 && (gapX <= refH * 1.85 || bridgedInline)) {
          const score = Math.max(0, gapX) * 0.5 + Math.abs(line.cy - last.cy) * 2;
          if (score < bestScore) {
            bestScore = score;
            bestBlock = blk;
          }
        }
        continue;
      }

      const vGap = line.minY - blk.maxY;
      if (vGap < -refH * 0.65 || vGap > refH * 2.35) continue;

      // Never merge vertically across opposite sides of a confirmed column gutter
      const blkCx = (blk.minX + blk.maxX) * 0.5;
      const minCx = Math.min(blkCx, line.cx);
      const maxCx = Math.max(blkCx, line.cx);
      if (!line.isSpanningBanner && crossesConfirmedGutter(minCx, maxCx, Math.min(blk.minY, line.minY), Math.max(blk.maxY, line.maxY), refH)) {
        continue;
      }

      const overlapX = Math.min(line.maxX, blk.maxX) - Math.max(line.minX, blk.minX);
      const lineSpanW = Math.max(1, line.maxX - line.minX);
      const blkSpanW = Math.max(1, blk.maxX - blk.minX);
      const overlapRatio = overlapX / Math.min(lineSpanW, blkSpanW);
      const leftEdgeDelta = Math.abs(line.minX - blk.anchorLeftX);

      // Must belong to the same column horizontally (overlap >= 25% OR aligned left edge with non-negative proximity)
      const sameColumn =
        overlapRatio >= 0.25 ||
        (leftEdgeDelta <= refH * 2.0 && line.minX <= blk.maxX + refH * 0.8 && line.maxX >= blk.minX - refH * 0.8);
      if (!sameColumn) continue;

      const score = Math.max(0, vGap) * 1.4 + leftEdgeDelta * 0.6 - overlapRatio * refH;
      if (score < bestScore) {
        bestScore = score;
        bestBlock = blk;
      }
    }

    if (bestBlock) {
      bestBlock.lines.push(line);
      bestBlock.minX = Math.min(bestBlock.minX, line.minX);
      bestBlock.maxX = Math.max(bestBlock.maxX, line.maxX);
      bestBlock.minY = Math.min(bestBlock.minY, line.minY);
      bestBlock.maxY = Math.max(bestBlock.maxY, line.maxY);
      bestBlock.avgH = (bestBlock.avgH * (bestBlock.lines.length - 1) + line.hPx) / bestBlock.lines.length;
    } else {
      blocks.push({
        id: blocks.length,
        isSpanningBanner: Boolean(line.isSpanningBanner),
        anchorLeftX: line.minX,
        minX: line.minX,
        maxX: line.maxX,
        minY: line.minY,
        maxY: line.maxY,
        avgH: line.hPx,
        lines: [line]
      });
    }
  }

  // Sort blocks in natural reading order (top-to-bottom bands, left-to-right columns, spanning banners strictly ordered by Y)
  blocks.sort((a, b) => {
    if (a.isSpanningBanner || b.isSpanningBanner) {
      return a.minY - b.minY;
    }
    const vOverlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    const minBlockH = Math.max(1, Math.min(a.maxY - a.minY, b.maxY - b.minY));
    if (vOverlap / minBlockH > 0.35 && Math.abs(a.minX - b.minX) > Math.min(a.avgH, b.avgH) * 1.0) {
      return a.minX - b.minX;
    }
    if (Math.abs(a.minY - b.minY) > Math.min(a.avgH, b.avgH) * 0.6) {
      return a.minY - b.minY;
    }
    return a.minX - b.minX;
  });

  const orderedLines = [];
  let rawStream = "";
  const lineStreamSpans = [];

  blocks.forEach((blk, newBlkId) => {
    blk.id = newBlkId;
    blk.lines.sort((a, b) => {
      const minH = Math.min(a.hPx, b.hPx);
      if (Math.abs(a.cy - b.cy) > minH * 0.48) return a.cy - b.cy;
      return a.minX - b.minX;
    });
    for (const ln of blk.lines) {
      ln.blockId = newBlkId;
      ln.orderIdx = orderedLines.length;
      orderedLines.push(ln);
      const start = rawStream.length;
      rawStream += ln.text;
      lineStreamSpans.push({ orderIdx: ln.orderIdx, start, end: rawStream.length });
    }
  });

  return {
    natW: safeW,
    natH: safeH,
    lines: orderedLines,
    blocks,
    rawStream,
    lineStreamSpans
  };
}

/**
 * Builds order-consistent paragraphs directly from `spatialModel.blocks` so Studio's "段落" mode
 * matches the column-isolated reading order of `spatialModel.rawStream` 1:1 (fixing multi-column editor highlight sync!).
 */
function buildParagraphsFromSpatialModel(model) {
  if (!model || !Array.isArray(model.blocks) || model.blocks.length === 0) return [];
  const paragraphs = [];

  for (const blk of model.blocks) {
    if (!blk.lines || blk.lines.length === 0) continue;
    const rows = [];
    for (const ln of blk.lines) {
      const prevRow = rows[rows.length - 1];
      if (prevRow && Math.abs(ln.cy - prevRow.cy) <= Math.min(ln.hPx, prevRow.avgH) * 0.5) {
        prevRow.text += ` ${ln.text}`;
        prevRow.maxX = Math.max(prevRow.maxX, ln.maxX);
        prevRow.maxY = Math.max(prevRow.maxY, ln.maxY);
        prevRow.count++;
        prevRow.cy = (prevRow.cy * (prevRow.count - 1) + ln.cy) / prevRow.count;
      } else {
        rows.push({
          text: ln.text,
          minX: ln.minX,
          maxX: ln.maxX,
          minY: ln.minY,
          maxY: ln.maxY,
          cy: ln.cy,
          avgH: ln.hPx,
          count: 1
        });
      }
    }

    const blkWidth = Math.max(1, blk.maxX - blk.minX);
    let curPara = "";
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!curPara) {
        curPara = row.text;
        continue;
      }
      const prev = rows[i - 1];
      const vGap = row.minY - prev.maxY;
      const refH = Math.max(row.avgH, prev.avgH);
      const prevShortSentenceEnd =
        /[。！？.!?：:]$/.test(prev.text.trim()) && prev.maxX - prev.minX < blkWidth * 0.82;
      const nextIndented = row.minX - blk.minX >= refH * 1.45;
      if (blk.isSpanningBanner || vGap > refH * 0.92 || prevShortSentenceEnd || nextIndented) {
        paragraphs.push(curPara.trim());
        curPara = row.text;
      } else {
        const lastCh = curPara[curPara.length - 1] || "";
        const nextCh = row.text[0] || "";
        const joiner = CJK_OR_FULLWIDTH_JOIN_RE.test(lastCh) && CJK_OR_FULLWIDTH_JOIN_RE.test(nextCh) ? "" : " ";
        curPara += joiner + row.text;
      }
    }
    if (curPara.trim()) {
      paragraphs.push(curPara.trim());
    }
  }
  return paragraphs;
}

function projectPointToLine(line, imgX, imgY) {
  const rx = imgX - line.x0;
  const ry = imgY - line.y0;
  const invDet = 1 / (line.det || 1);
  return {
    u: (rx * line.vy - ry * line.vx) * invDet,
    v: (ry * line.ux - rx * line.uy) * invDet
  };
}

function mapLocalUToCharBoundary(line, u, prevCharIdx = null) {
  const offs = line.charOffsets;
  const n = line.chars.length;
  if (n === 0 || u <= 0) return 0;
  if (u >= line.wPx) return n;

  // Hysteresis check around previous boundary so subpixel hand tremor never flickers characters
  if (typeof prevCharIdx === "number" && prevCharIdx >= 0 && prevCharIdx <= n) {
    const leftLim = prevCharIdx > 0 ? (offs[prevCharIdx - 1] + offs[prevCharIdx]) * 0.5 : -Infinity;
    const rightLim = prevCharIdx < n ? (offs[prevCharIdx] + offs[prevCharIdx + 1]) * 0.5 : Infinity;
    const avgCharW = line.wPx / Math.max(1, n);
    const deadband = Math.min(2.4, avgCharW * 0.22);
    if (u >= leftLim - deadband && u <= rightLim + deadband) {
      return prevCharIdx;
    }
  }

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cMid = (offs[mid] + offs[mid + 1]) * 0.5;
    if (u < cMid) {
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return Math.max(0, Math.min(n, lo));
}

function mapLocalUToCharIndex(line, u) {
  const offs = line.charOffsets;
  const n = line.chars.length;
  if (n === 0) return -1;
  if (u <= 0) return 0;
  if (u >= line.wPx) return n - 1;
  for (let i = 0; i < n; i++) {
    if (u <= offs[i + 1]) return i;
  }
  return n - 1;
}

/**
 * Hit-tests whether `(imgX, imgY)` is over (or within lead-in margin of) an OCR text line.
 * Includes optional hover hysteresis so resting near a line edge never flickers the cursor.
 */
function hitTestOcrPoint(model, imgX, imgY, { hoverHysteresisPx = 0, pxPerCssPx = 1 } = {}) {
  if (!model || !Array.isArray(model.lines) || model.lines.length === 0) return null;

  const scale = Math.max(0.1, Number(pxPerCssPx) || 1);
  const hystImg = hoverHysteresisPx * scale;
  let best = null;
  let bestDist = Infinity;

  for (const line of model.lines) {
    const { u, v } = projectPointToLine(line, imgX, imgY);
    const absDet = line.absDet || 1;
    const rawLeadX = Math.max(10, line.hPx * 0.55, 8.5 * scale) + hystImg;
    const leadLeft = Math.min(rawLeadX, (line.maxLeadLeftPx ?? Infinity) + hystImg * 0.5);
    const leadRight = Math.min(rawLeadX, (line.maxLeadRightPx ?? Infinity) + hystImg * 0.5);
    const padY = (Math.max(3.5, line.hPx * 0.24, 3.2 * scale) + hystImg) / absDet;
    if (u < -leadLeft || u > line.wPx + leadRight || v < -padY || v > line.hPx + padY) {
      continue;
    }
    const clampedU = Math.max(0, Math.min(line.wPx, u));
    const clampedV = Math.max(0, Math.min(line.hPx, v));
    const outsideDist = Math.hypot(u - clampedU, (v - clampedV) * absDet);
    const centerDist = Math.abs(v - line.hPx * 0.5) * absDet * 0.25;
    const score = outsideDist * 4 + centerDist;
    if (score < bestDist) {
      bestDist = score;
      best = {
        lineIdx: line.orderIdx,
        blockId: line.blockId,
        u,
        v,
        charBoundary: mapLocalUToCharBoundary(line, u, null),
        charIndex: mapLocalUToCharIndex(line, u)
      };
    }
  }
  return best;
}

/**
 * Resolves the current drag focus endpoint `(lineIdx, charBoundary)` with:
 * - Column isolation (blocks outside the horizontal drag envelope are ignored unless directly pointed at).
 * - Line-gap & character-boundary hysteresis deadbands (eliminates 100% of selection flicker).
 */
function resolveDragFocusEndpoint(model, imgX, imgY, anchor, prevFocus = null, { pxPerCssPx = 1 } = {}) {
  if (!model || !anchor || model.lines.length === 0) return null;

  const scale = Math.max(0.1, Number(pxPerCssPx) || 1);

  // Subpixel & HiDPI micro-tremor suppression during drag (~1.1 CSS px)
  if (
    prevFocus &&
    typeof prevFocus.rawImgX === "number" &&
    Math.hypot(imgX - prevFocus.rawImgX, imgY - prevFocus.rawImgY) < Math.max(1.1, 1.05 * scale)
  ) {
    return prevFocus;
  }

  const dragMinX = Math.min(anchor.imgX, imgX);
  const dragMaxX = Math.max(anchor.imgX, imgX);

  const scoreLine = (line) => {
    const { u, v } = projectPointToLine(line, imgX, imgY);
    const absDet = line.absDet || 1;
    const du = u < 0 ? -u : u > line.wPx ? u - line.wPx : 0;
    const dv = (v < 0 ? -v : v > line.hPx ? v - line.hPx : 0) * absDet;
    // Vertical alignment dominates reading-flow selection; mild horizontal tie-breaker
    return { u, v, du, dv, dist: dv * 2.4 + du * 0.45 };
  };

  let bestLine = null;
  let bestMetrics = null;

  for (const line of model.lines) {
    const sameBlock = line.blockId === anchor.blockId;
    if (!sameBlock) {
      // Only consider a line in another block if the drag X-span genuinely enters that column's horizontal span
      const hMargin = line.hPx * 0.55;
      const entersHorizontally = line.maxX >= dragMinX - hMargin && line.minX <= dragMaxX + hMargin;
      if (!entersHorizontally) continue;
    }
    const m = scoreLine(line);
    // Slight preference for anchor's own block when dragging through inter-line gaps
    const adjustedDist = sameBlock ? m.dist : m.dist + line.hPx * 0.45;
    m.adjustedDist = adjustedDist;
    if (!bestMetrics || adjustedDist < bestMetrics.adjustedDist) {
      bestLine = line;
      bestMetrics = m;
    }
  }

  if (!bestLine) {
    bestLine = model.lines[anchor.lineIdx];
    bestMetrics = scoreLine(bestLine);
    bestMetrics.adjustedDist = bestMetrics.dist;
  }

  // Line-switching hysteresis deadband prevents oscillating in inter-line / inter-fragment gaps
  // while NEVER blocking a pointer that has entered another box or crossed a same-row short fragment!
  if (prevFocus && prevFocus.lineIdx !== bestLine.orderIdx && prevFocus.lineIdx >= 0 && prevFocus.lineIdx < model.lines.length) {
    const prevLine = model.lines[prevFocus.lineIdx];
    const prevSameBlock = prevLine.blockId === anchor.blockId;
    const prevEnters =
      prevSameBlock ||
      (prevLine.maxX >= dragMinX - prevLine.hPx * 0.55 && prevLine.minX <= dragMaxX + prevLine.hPx * 0.55);
    if (prevEnters) {
      const pm = scoreLine(prevLine);
      const sameRowPair =
        Math.abs(prevLine.cy - bestLine.cy) <= Math.min(prevLine.hPx, bestLine.hPx) * 0.52;
      const deepMarginV = Math.min(bestLine.hPx * 0.28, 2.8 * scale) / (bestLine.absDet || 1);
      const clearlyInsideBest = sameRowPair
        ? bestMetrics.du === 0 && bestMetrics.dv <= 1.5 * scale
        : bestMetrics.du === 0 && bestMetrics.v >= deepMarginV && bestMetrics.v <= bestLine.hPx - deepMarginV;
      const outsidePrevBox = pm.du > 0 || pm.dv > 1.5 * scale;
      if (!(clearlyInsideBest && outsidePrevBox)) {
        const prevAdj = prevSameBlock ? pm.dist : pm.dist + prevLine.hPx * 0.45;
        // Same-row fragments differ by du*0.45 (slope 0.9); cross-row lines differ by dv*2.4 (slope 4.8) with >=2.6 CSS px deadband!
        const deadbandScore = sameRowPair
          ? 0.9 * Math.max(2.0, 1.8 * scale)
          : 4.8 * Math.max(2.6, 2.6 * scale, bestLine.hPx * 0.13);
        if (prevAdj - bestMetrics.adjustedDist < deadbandScore) {
          bestLine = prevLine;
          bestMetrics = pm;
        }
      }
    }
  }

  const prevCharForSameLine = prevFocus && prevFocus.lineIdx === bestLine.orderIdx ? prevFocus.charBoundary : null;
  const charBoundary = mapLocalUToCharBoundary(bestLine, bestMetrics.u, prevCharForSameLine);

  return {
    lineIdx: bestLine.orderIdx,
    blockId: bestLine.blockId,
    charBoundary,
    rawImgX: imgX,
    rawImgY: imgY
  };
}

/**
 * Computes exact selected character ranges + text from `(anchor, focus)` while excluding
 * unrelated side-column blocks that do not intersect the horizontal drag envelope.
 */
function computeOcrSelectionRange(model, anchor, focus) {
  if (!model || !anchor || !focus || model.lines.length === 0) {
    return { text: "", segments: [], lineCount: 0 };
  }

  let start = anchor;
  let end = focus;
  if (start.lineIdx > end.lineIdx || (start.lineIdx === end.lineIdx && start.charBoundary > end.charBoundary)) {
    start = focus;
    end = anchor;
  }

  const dragMinX = Math.min(anchor.imgX ?? 0, focus.rawImgX ?? anchor.imgX ?? 0);
  const dragMaxX = Math.max(anchor.imgX ?? model.natW, focus.rawImgX ?? anchor.imgX ?? model.natW);

  const segments = [];
  const textLines = [];

  for (let idx = start.lineIdx; idx <= end.lineIdx; idx++) {
    const line = model.lines[idx];
    if (!line) continue;

    // Exclude intermediate blocks from unrelated columns!
    if (line.blockId !== anchor.blockId && line.blockId !== focus.blockId) {
      const hMargin = line.hPx * 0.55;
      const overlapsDragX = line.maxX >= dragMinX - hMargin && line.minX <= dragMaxX + hMargin;
      if (!overlapsDragX) continue;
    }

    const n = line.chars.length;
    const cStart = idx === start.lineIdx ? Math.max(0, Math.min(n, start.charBoundary)) : 0;
    const cEnd = idx === end.lineIdx ? Math.max(0, Math.min(n, end.charBoundary)) : n;
    if (cEnd <= cStart) continue;

    const sliceText = line.chars.slice(cStart, cEnd).join("");
    if (!sliceText) continue;

    const xStartPx = line.charOffsets[cStart];
    const xEndPx = line.charOffsets[cEnd];
    segments.push({
      lineIdx: idx,
      blockId: line.blockId,
      charStart: cStart,
      charEnd: cEnd,
      xStartPx,
      xEndPx,
      text: sliceText
    });

    // Merge same-row fragments within the same block with a space; separate rows with '\n'
    if (segments.length > 1) {
      const prevSeg = segments[segments.length - 2];
      const prevLine = model.lines[prevSeg.lineIdx];
      const sameRow =
        prevLine &&
        prevLine.blockId === line.blockId &&
        Math.abs(prevLine.cy - line.cy) <= Math.min(prevLine.hPx, line.hPx) * 0.48;
      if (sameRow) {
        textLines[textLines.length - 1] += ` ${sliceText}`;
      } else {
        textLines.push(sliceText);
      }
    } else {
      textLines.push(sliceText);
    }
  }

  return {
    text: textLines.join("\n").trim(),
    segments,
    lineCount: textLines.length
  };
}

/**
 * Expands a double-click at `(lineIdx, charIndex)` to a smart word / phrase segment.
 */
function expandSmartWordAt(model, lineIdx, charIndex, fullLine = false) {
  const line = model?.lines?.[lineIdx];
  if (!line || line.chars.length === 0) return null;
  const chars = line.chars;
  const n = chars.length;
  if (fullLine) {
    return { charStart: 0, charEnd: n };
  }
  const idx = Math.max(0, Math.min(n - 1, charIndex));
  const ch = chars[idx];
  if (PUNCT_OR_SPACE_RE.test(ch)) {
    return { charStart: idx, charEnd: idx + 1 };
  }
  const isAsciiWord = WORD_ASCII_RE.test(ch);
  let s = idx;
  let e = idx + 1;
  if (isAsciiWord) {
    while (s > 0 && WORD_ASCII_RE.test(chars[s - 1])) s--;
    while (e < n && WORD_ASCII_RE.test(chars[e])) e++;
  } else {
    // CJK phrase run bounded by punctuation or whitespace (up to reasonable clause length)
    while (s > 0 && !PUNCT_OR_SPACE_RE.test(chars[s - 1]) && !WORD_ASCII_RE.test(chars[s - 1])) s--;
    while (e < n && !PUNCT_OR_SPACE_RE.test(chars[e]) && !WORD_ASCII_RE.test(chars[e])) e++;
  }
  return { charStart: s, charEnd: e };
}

function formatLineCssTransform(angleDeg, skewDeg = 0) {
  if (Math.abs(skewDeg) > 0.25) {
    return `rotate(${angleDeg.toFixed(2)}deg) skewX(${skewDeg.toFixed(2)}deg)`;
  }
  return `rotate(${angleDeg.toFixed(2)}deg)`;
}

/**
 * Converts a selection segment `{ lineIdx, xStartPx, xEndPx }` into percentage style values
 * relative to `(natW, natH)` for a rotated / skewed `.ocr-sel-quad` overlay element.
 */
function computeSegmentOverlayStyle(model, seg) {
  const line = model.lines[seg.lineIdx];
  const segX0 = line.x0 + line.ux * seg.xStartPx;
  const segY0 = line.y0 + line.uy * seg.xStartPx;
  const segW = Math.max(1.5, seg.xEndPx - seg.xStartPx);
  const effH = line.perpH || line.hPx;
  const skewDeg = line.skewDeg || 0;
  return {
    leftPct: (segX0 / model.natW) * 100,
    topPct: (segY0 / model.natH) * 100,
    widthPct: (segW / model.natW) * 100,
    heightPct: (effH / model.natH) * 100,
    angleDeg: line.angleDeg,
    skewDeg,
    cssTransform: formatLineCssTransform(line.angleDeg, skewDeg)
  };
}

function snapUtf16BoundaryOutwardsOrInwards(str, idx, isEnd) {
  const clamped = Math.max(0, Math.min(str.length, idx));
  if (clamped <= 0 || clamped >= str.length) return clamped;
  const lo = str.charCodeAt(clamped);
  const hi = str.charCodeAt(clamped - 1);
  // If index splits a UTF-16 surrogate pair [0xD800..0xDBFF, 0xDC00..0xDFFF], exclude half-selected astral char!
  if (lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff) {
    return isEnd ? clamped - 1 : clamped + 1;
  }
  return clamped;
}

/**
 * Maps raw stream character offsets `[rawStart, rawEnd]` (from Studio `#ocr-editor` diff-match-patch)
 * into spatial character segments so editor selection highlights exact characters on the image!
 */
function computeSegmentsFromStreamOffsets(model, rawStart, rawEnd) {
  if (!model || rawEnd <= rawStart || !Array.isArray(model.lineStreamSpans)) return [];
  const out = [];
  for (const sp of model.lineStreamSpans) {
    const s = Math.max(sp.start, rawStart);
    const e = Math.min(sp.end, rawEnd);
    if (e <= s) continue;
    const line = model.lines[sp.orderIdx];
    if (!line) continue;
    const localS = snapUtf16BoundaryOutwardsOrInwards(line.text, s - sp.start, false);
    const localE = snapUtf16BoundaryOutwardsOrInwards(line.text, e - sp.start, true);
    if (localE <= localS) continue;
    // Convert UTF-16 slice indices inside `line.text` to `line.chars` code-point indices
    const subBefore = line.text.slice(0, localS);
    const subMid = line.text.slice(localS, localE);
    const cStart = Array.from(subBefore).length;
    const cEnd = Math.min(line.chars.length, cStart + Array.from(subMid).length);
    if (cEnd <= cStart) continue;
    out.push({
      lineIdx: sp.orderIdx,
      blockId: line.blockId,
      charStart: cStart,
      charEnd: cEnd,
      xStartPx: line.charOffsets[cStart],
      xEndPx: line.charOffsets[cEnd],
      text: subMid
    });
  }
  return out;
}

/**
 * Attaches an interactive, zero-flicker Apple Live-Text OCR selection controller to a DOM overlay element.
 */
function attachOcrLiveSelection({
  layerEl,
  clientToImagePoint,
  canStartSelection = null,
  onHoverStateChange = null,
  onDragStateChange = null,
  onSelectionCommit = null,
  onSelectionClear = null
}) {
  let model = null;
  let enabled = true;
  let hoveringText = false;
  let draggingText = false;
  let activePointerId = null;
  let anchor = null;
  let focus = null;
  let downClient = { x: 0, y: 0 };
  let movedEnough = false;
  let currentSelection = { text: "", segments: [], lineCount: 0 };
  let lastRenderKey = "";
  let moveRafId = 0;
  let pendingClient = null;
  let lastClickTs = 0;
  let lastClickCount = 0;
  let lastClickPos = { x: -999, y: -999 };

  // Dedicated sub-layers: subtle dashed line guides + active blue selection quads + yellow editor-sync quads
  const guidesLayer = document.createElement("div");
  guidesLayer.className = "ocr-live-guides";
  guidesLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;";

  const syncLayer = document.createElement("div");
  syncLayer.className = "ocr-live-sync";
  syncLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;";

  const quadsLayer = document.createElement("div");
  quadsLayer.className = "ocr-live-quads";
  quadsLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;";

  layerEl.innerHTML = "";
  layerEl.append(guidesLayer, syncLayer, quadsLayer);

  function renderGuides() {
    guidesLayer.innerHTML = "";
    if (!model) return;
    const frag = document.createDocumentFragment();
    for (const ln of model.lines) {
      const g = document.createElement("div");
      g.className = "ocr-line-guide";
      g.style.left = `${(ln.x0 / model.natW) * 100}%`;
      g.style.top = `${(ln.y0 / model.natH) * 100}%`;
      g.style.width = `${(ln.wPx / model.natW) * 100}%`;
      g.style.height = `${((ln.perpH || ln.hPx) / model.natH) * 100}%`;
      g.style.transform = formatLineCssTransform(ln.angleDeg, ln.skewDeg || 0);
      frag.appendChild(g);
    }
    guidesLayer.appendChild(frag);
  }

  function renderQuadsInto(targetLayer, segments, className) {
    targetLayer.innerHTML = "";
    if (!model || !segments || segments.length === 0) return;
    const frag = document.createDocumentFragment();
    for (const seg of segments) {
      const st = computeSegmentOverlayStyle(model, seg);
      const q = document.createElement("div");
      q.className = className;
      q.style.left = `${st.leftPct.toFixed(4)}%`;
      q.style.top = `${st.topPct.toFixed(4)}%`;
      q.style.width = `${st.widthPct.toFixed(4)}%`;
      q.style.height = `${st.heightPct.toFixed(4)}%`;
      q.style.transform = st.cssTransform;
      frag.appendChild(q);
    }
    targetLayer.appendChild(frag);
  }

  function applySelectionResult(selResult) {
    const key = selResult.segments.map((s) => `${s.lineIdx}:${s.charStart}-${s.charEnd}`).join("|");
    currentSelection = selResult;
    if (key === lastRenderKey) return;
    lastRenderKey = key;
    renderQuadsInto(quadsLayer, selResult.segments, "ocr-sel-quad");
  }

  function clearSelection({ silent = false } = {}) {
    anchor = null;
    focus = null;
    currentSelection = { text: "", segments: [], lineCount: 0 };
    lastRenderKey = "";
    quadsLayer.innerHTML = "";
    syncLayer.innerHTML = "";
    if (!silent && typeof onSelectionClear === "function") {
      onSelectionClear();
    }
  }

  function getSelectionClientUnionRect() {
    const nodes = Array.from(quadsLayer.querySelectorAll(".ocr-sel-quad"));
    if (nodes.length === 0) return null;
    const rects = nodes.map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0.5 && r.height > 0.5);
    if (rects.length === 0) return null;
    return {
      left: Math.min(...rects.map((r) => r.left)),
      top: Math.min(...rects.map((r) => r.top)),
      right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.max(...rects.map((r) => r.bottom))
    };
  }

  function setHoveringText(nextHover) {
    if (nextHover !== hoveringText) {
      hoveringText = nextHover;
      layerEl.classList.toggle("ocr-hover-text", hoveringText);
      if (typeof onHoverStateChange === "function") {
        onHoverStateChange(hoveringText);
      }
    }
  }

  function cancelDrag({ clear = true, silent = false } = {}) {
    if (moveRafId) {
      cancelAnimationFrame(moveRafId);
      moveRafId = 0;
    }
    pendingClient = null;
    const wasDragging = draggingText;
    draggingText = false;
    movedEnough = false;
    lastClickCount = 0;
    lastClickTs = 0;
    layerEl.classList.remove("ocr-dragging-text");
    if (activePointerId !== null) {
      const pid = activePointerId;
      activePointerId = null;
      try {
        layerEl.releasePointerCapture(pid);
      } catch {}
    }
    if (wasDragging && typeof onDragStateChange === "function") {
      onDragStateChange(false);
    }
    if (clear) {
      clearSelection({ silent });
    }
  }

  function updateHoverCursor(clientX, clientY) {
    if (!enabled || !model || model.lines.length === 0) {
      setHoveringText(false);
      return;
    }
    const pt = clientToImagePoint(clientX, clientY);
    if (!pt) return;
    const hit = hitTestOcrPoint(model, pt.x, pt.y, {
      hoverHysteresisPx: hoveringText ? 3.5 : 0,
      pxPerCssPx: pt.pxPerCssPx || 1
    });
    setHoveringText(Boolean(hit));
  }

  function evaluateDragPoint(clientX, clientY) {
    if (!model || !anchor) return false;
    const distCss = Math.hypot(clientX - downClient.x, clientY - downClient.y);
    const pt = clientToImagePoint(clientX, clientY);
    if (!pt) return false;
    const scaleOpt = { pxPerCssPx: pt.pxPerCssPx || 1 };
    if (!movedEnough) {
      if (distCss >= 2.2) {
        movedEnough = true;
      } else if (distCss >= 0.9) {
        const probe = resolveDragFocusEndpoint(model, pt.x, pt.y, anchor, focus, scaleOpt);
        if (probe && (probe.lineIdx !== anchor.lineIdx || probe.charBoundary !== anchor.charBoundary)) {
          movedEnough = true;
        }
      }
      if (movedEnough) {
        // A real drag is never click #1 of a double-click
        lastClickCount = 0;
        lastClickTs = 0;
      }
    }
    if (!movedEnough) return false;
    focus = resolveDragFocusEndpoint(model, pt.x, pt.y, anchor, focus, scaleOpt);
    if (focus) {
      applySelectionResult(computeOcrSelectionRange(model, anchor, focus));
    }
    return true;
  }

  layerEl.addEventListener("pointermove", (e) => {
    if (!enabled || !model) return;
    if (!draggingText) {
      if (canStartSelection && !canStartSelection(e)) {
        setHoveringText(false);
        return;
      }
      updateHoverCursor(e.clientX, e.clientY);
      return;
    }
    if (activePointerId !== null && e.pointerId !== activePointerId) return;

    e.stopPropagation();
    pendingClient = { x: e.clientX, y: e.clientY };

    if (!moveRafId) {
      moveRafId = requestAnimationFrame(() => {
        moveRafId = 0;
        if (!draggingText || !pendingClient || !model || !anchor) return;
        evaluateDragPoint(pendingClient.x, pendingClient.y);
      });
    }
  });

  layerEl.addEventListener("pointerdown", (e) => {
    if (!enabled || !model || model.lines.length === 0 || e.button !== 0) return;
    if (canStartSelection && !canStartSelection(e)) {
      setHoveringText(false);
      return;
    }

    if (draggingText) {
      cancelDrag({ clear: false, silent: true });
    }

    const pt = clientToImagePoint(e.clientX, e.clientY);
    const hit = pt
      ? hitTestOcrPoint(model, pt.x, pt.y, {
          hoverHysteresisPx: hoveringText ? 2 : 0,
          pxPerCssPx: pt.pxPerCssPx || 1
        })
      : null;
    if (!hit) {
      setHoveringText(false);
      // Clicked empty background away from text lines -> clear existing OCR selection and let parent drag/pan work!
      if (currentSelection.text) {
        clearSelection({ silent: false });
      }
      return;
    }
    setHoveringText(true);

    // Clicked ON (or within lead-in margin of) an OCR text line -> claim pointer & start Live-Text selection!
    e.preventDefault();
    e.stopPropagation();

    const now = performance.now();
    if (now - lastClickTs < 420 && Math.hypot(e.clientX - lastClickPos.x, e.clientY - lastClickPos.y) < 10) {
      lastClickCount = Math.min(3, lastClickCount + 1);
    } else {
      lastClickCount = 1;
    }
    lastClickTs = now;
    lastClickPos = { x: e.clientX, y: e.clientY };

    if (lastClickCount >= 2) {
      const wordSpan = expandSmartWordAt(model, hit.lineIdx, hit.charIndex, lastClickCount >= 3);
      if (wordSpan) {
        const line = model.lines[hit.lineIdx];
        const a = { lineIdx: hit.lineIdx, blockId: line.blockId, charBoundary: wordSpan.charStart, imgX: pt.x, imgY: pt.y };
        const f = { lineIdx: hit.lineIdx, blockId: line.blockId, charBoundary: wordSpan.charEnd, rawImgX: pt.x, rawImgY: pt.y };
        syncLayer.innerHTML = "";
        applySelectionResult(computeOcrSelectionRange(model, a, f));
        if (currentSelection.text && typeof onSelectionCommit === "function") {
          onSelectionCommit({
            text: currentSelection.text,
            lineCount: currentSelection.lineCount,
            unionRect: getSelectionClientUnionRect(),
            clientX: e.clientX,
            clientY: e.clientY,
            clickCount: lastClickCount
          });
        }
      }
      return;
    }

    syncLayer.innerHTML = "";
    draggingText = true;
    movedEnough = false;
    activePointerId = e.pointerId;
    downClient = { x: e.clientX, y: e.clientY };
    anchor = {
      lineIdx: hit.lineIdx,
      blockId: hit.blockId,
      charBoundary: hit.charBoundary,
      imgX: pt.x,
      imgY: pt.y
    };
    focus = {
      lineIdx: hit.lineIdx,
      blockId: hit.blockId,
      charBoundary: hit.charBoundary,
      rawImgX: pt.x,
      rawImgY: pt.y
    };
    applySelectionResult({ text: "", segments: [], lineCount: 0 });
    layerEl.classList.add("ocr-dragging-text");
    try { layerEl.setPointerCapture(e.pointerId); } catch {}
    if (typeof onDragStateChange === "function") onDragStateChange(true);
  });

  function finishPointerSelection(e, canceled = false) {
    if (!draggingText) return;
    if (e && typeof e.pointerId === "number" && activePointerId !== null && e.pointerId !== activePointerId) {
      return;
    }
    if (moveRafId) {
      cancelAnimationFrame(moveRafId);
      moveRafId = 0;
    }
    pendingClient = null;
    if (!canceled && e && typeof e.clientX === "number" && model && anchor) {
      evaluateDragPoint(e.clientX, e.clientY);
    }
    draggingText = false;
    layerEl.classList.remove("ocr-dragging-text");
    if (activePointerId !== null) {
      const pid = activePointerId;
      activePointerId = null;
      try { layerEl.releasePointerCapture(pid); } catch {}
    }
    if (typeof onDragStateChange === "function") onDragStateChange(false);

    if (canceled || !movedEnough || !currentSelection.text) {
      movedEnough = false;
      clearSelection({ silent: false });
      return;
    }

    if (typeof onSelectionCommit === "function") {
      onSelectionCommit({
        text: currentSelection.text,
        lineCount: currentSelection.lineCount,
        unionRect: getSelectionClientUnionRect(),
        clientX: e ? e.clientX : downClient.x,
        clientY: e ? e.clientY : downClient.y,
        clickCount: 1
      });
    }
  }

  layerEl.addEventListener("pointerup", (e) => {
    if (draggingText) {
      if (activePointerId !== null && e.pointerId !== activePointerId) return;
      e.stopPropagation();
      finishPointerSelection(e, false);
    }
  });
  layerEl.addEventListener("pointercancel", (e) => {
    if (!draggingText) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    finishPointerSelection(e, true);
  });
  layerEl.addEventListener("lostpointercapture", (e) => {
    if (!draggingText) return;
    if (activePointerId !== null && e.pointerId !== activePointerId) return;
    cancelDrag({ clear: true, silent: false });
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("blur", () => {
      if (draggingText) {
        cancelDrag({ clear: true, silent: false });
      }
    });
  }
  layerEl.addEventListener("pointerleave", () => {
    if (!draggingText) {
      setHoveringText(false);
    }
  });

  return {
    setModel(nextModel) {
      cancelDrag({ clear: true, silent: true });
      model = nextModel;
      renderGuides();
    },
    getModel() {
      return model;
    },
    setEnabled(flag) {
      enabled = Boolean(flag);
      if (!enabled) {
        setHoveringText(false);
        cancelDrag({ clear: true, silent: true });
      }
    },
    cancelDrag,
    isHoveringText() {
      return hoveringText;
    },
    isDragging() {
      return draggingText;
    },
    getSelectedText() {
      return currentSelection.text || "";
    },
    getSelectionInfo() {
      return {
        ...currentSelection,
        unionRect: getSelectionClientUnionRect()
      };
    },
    getSelectionClientUnionRect,
    clearSelection,
    highlightStreamOffsets(rawStart, rawEnd) {
      if (!model || rawEnd <= rawStart) {
        syncLayer.innerHTML = "";
        return;
      }
      const segs = computeSegmentsFromStreamOffsets(model, rawStart, rawEnd);
      renderQuadsInto(syncLayer, segs, "ocr-sync-quad");
    },
    selectRangeProgrammatically(startLineIdx, startChar, endLineIdx, endChar) {
      if (!model || model.lines.length === 0) return null;
      const sLine = model.lines[Math.max(0, Math.min(model.lines.length - 1, startLineIdx))];
      const eLine = model.lines[Math.max(0, Math.min(model.lines.length - 1, endLineIdx))];
      const a = {
        lineIdx: sLine.orderIdx,
        blockId: sLine.blockId,
        charBoundary: Math.max(0, Math.min(sLine.chars.length, startChar)),
        imgX: sLine.cx,
        imgY: sLine.cy
      };
      const f = {
        lineIdx: eLine.orderIdx,
        blockId: eLine.blockId,
        charBoundary: Math.max(0, Math.min(eLine.chars.length, endChar)),
        rawImgX: eLine.cx,
        rawImgY: eLine.cy
      };
      syncLayer.innerHTML = "";
      const res = computeOcrSelectionRange(model, a, f);
      applySelectionResult(res);
      return { ...res, unionRect: getSelectionClientUnionRect() };
    }
  };
}

module.exports = {
  defaultCharWeight,
  smartCleanNewlines,
  buildSpatialOcrModel,
  buildParagraphsFromSpatialModel,
  projectPointToLine,
  mapLocalUToCharBoundary,
  hitTestOcrPoint,
  resolveDragFocusEndpoint,
  computeOcrSelectionRange,
  expandSmartWordAt,
  computeSegmentOverlayStyle,
  computeSegmentsFromStreamOffsets,
  attachOcrLiveSelection
};
