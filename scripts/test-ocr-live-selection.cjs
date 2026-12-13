"use strict";

const assert = require("assert");
const DiffMatchPatch = require("diff-match-patch");
const {
  smartCleanNewlines,
  buildSpatialOcrModel,
  buildParagraphsFromSpatialModel,
  hitTestOcrPoint,
  resolveDragFocusEndpoint,
  computeOcrSelectionRange,
  expandSmartWordAt,
  computeSegmentOverlayStyle,
  computeSegmentsFromStreamOffsets,
  attachOcrLiveSelection
} = require("../src/ocr-live-selection");

const t0 = Date.now();

function makeBox(x, y, w, h) {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h]
  ];
}

// 1. Two-Column Layout Isolation & Lead-In First-Character Accuracy (Screenshot 1 exact reproduction!)
{
  const lines = [
    // Left sidebar column (x = 20..175)
    { box: makeBox(20, 42, 150, 20), text: "我的声音电影解说版1" },
    // Right main paragraph (x = 240..760) — interleaved in Y with left sidebar!
    { box: makeBox(240, 40, 520, 20), text: "为了把楚门永远困在这个叫“桃源岛”的巨大摄影棚里，导演组可谓费尽心机。小时" },
    { box: makeBox(20, 70, 130, 18), text: "zh Qwen 1.7B 0:18" },
    { box: makeBox(240, 68, 520, 20), text: "候，导演故意制造了一场海难，让楚门的“父亲”当场溺亡，从此在楚门心里种下了" },
    { box: makeBox(20, 98, 145, 18), text: "1天前 · took 1m 12s" },
    { box: makeBox(240, 96, 410, 20), text: "严重的恐水症。只要他不敢出海，就永远走不出这座岛。" }
  ];

  const model = buildSpatialOcrModel(lines, 820, 200);
  assert.strictEqual(model.blocks.length, 2, `Expected 2 distinct column blocks, got ${model.blocks.length}`);

  // Clicking 8px to the LEFT of "为" (x = 232, y = 50) MUST hit "为" (charBoundary = 0), never miss or drift!
  const hitStart = hitTestOcrPoint(model, 232, 50);
  assert.ok(hitStart, "8px left lead-in margin must hit Line 1 of right column");
  assert.strictEqual(model.lines[hitStart.lineIdx].text.slice(0, 2), "为了");
  assert.strictEqual(hitStart.charBoundary, 0, `Expected charBoundary 0 ("为"), got ${hitStart.charBoundary}`);

  const anchor = {
    lineIdx: hitStart.lineIdx,
    blockId: hitStart.blockId,
    charBoundary: hitStart.charBoundary,
    imgX: 232,
    imgY: 50
  };

  // Dragging down to "严重的恐水症。" on Line 3 (around 6th char of 24 chars -> x = 240 + 410*(6/24) = 342.5, y = 106)
  const focus = resolveDragFocusEndpoint(model, 343, 106, anchor, null);
  const sel = computeOcrSelectionRange(model, anchor, focus);

  assert.strictEqual(sel.lineCount, 3, `Expected 3 lines, got ${sel.lineCount}: ${sel.text}`);
  assert.ok(sel.text.startsWith("为了把楚门永远困在"), `Selection drifted at start: ${sel.text}`);
  assert.ok(sel.text.includes("\n候，导演故意制造了一场海难"), "Missing middle line or newline");
  assert.ok(sel.text.endsWith("严重的恐水症") || sel.text.endsWith("严重的恐水症。"), `Unexpected end: ${sel.text}`);
  assert.ok(!sel.text.includes("Qwen"), `Cross-column pollution from left sidebar! Got: ${sel.text}`);
  assert.ok(!sel.text.includes("1天前"), `Cross-column pollution from left sidebar! Got: ${sel.text}`);
  console.log("[PASS] 1. Two-column spatial clustering, lead-in hit margin & zero sidebar pollution");
}

// 2. Anti-Flicker Hysteresis Deadbands (Inter-Line Gap & Subpixel Character Tremor — Screenshot 2 Paster fix!)
{
  const lines = [
    { box: makeBox(30, 30, 500, 24), text: "原先遗留的蓝色外阴影改为中性自然阴影，与银钛质感更搭。" },
    { box: makeBox(30, 66, 500, 24), text: "截图核验； npm test 17/17 套件全通过；常驻版已同步至 Hcut" },
    { box: makeBox(30, 102, 500, 24), text: "与标签 v1.2.5 已推送 GitHub，云端会自动打包内置新图标的" }
  ];
  const model = buildSpatialOcrModel(lines, 560, 160);
  const hit0 = hitTestOcrPoint(model, 180, 78);
  assert.strictEqual(hit0.lineIdx, 1);

  const anchor = { lineIdx: 1, blockId: hit0.blockId, charBoundary: hit0.charBoundary, imgX: 180, imgY: 78 };
  // Move into Line 2 (idx=2)
  let focus = resolveDragFocusEndpoint(model, 260, 108, anchor, null);
  assert.strictEqual(focus.lineIdx, 2);

  // Now jitter mouse right around the inter-line gap midpoint between Line 1 (maxY=90) and Line 2 (minY=102) -> y = 94..98
  let switches = 0;
  for (const jitterY of [98, 96.5, 95.2, 96.8, 95.0, 97.2, 95.5]) {
    const next = resolveDragFocusEndpoint(model, 260.4, jitterY, anchor, focus);
    if (next.lineIdx !== focus.lineIdx || next.charBoundary !== focus.charBoundary) switches++;
    focus = next;
  }
  assert.strictEqual(switches, 0, `Expected 0 flicker switches in deadband, got ${switches}`);
  console.log("[PASS] 2. Zero-flicker inter-line & subpixel character hysteresis deadband");
}

// 3. Mixed Narrow-ASCII + CJK Proportional Alignment & Smart Double-Click Word Expansion
{
  const lines = [
    { box: makeBox(20, 20, 440, 24), text: "ill111...   测试中文精准对齐 npm_test_v1.2.5 完成" }
  ];
  const model = buildSpatialOcrModel(lines, 500, 70);
  const ln = model.lines[0];
  // Because "ill111...   " has 12 narrow/space chars (~0.33 weight = 4 CJK equivalents), "测" must start well left of 12/31 * 440!
  const idxCe = ln.chars.indexOf("测");
  const naiveOffset = (idxCe / ln.chars.length) * 440;
  const propOffset = ln.charOffsets[idxCe];
  assert.ok(propOffset < naiveOffset - 35, `Proportional advance failed: prop=${propOffset}, naive=${naiveOffset}`);

  // Double-click on 't' in "npm_test_v1.2.5" selects the whole ASCII identifier token
  const idxT = ln.chars.indexOf("t");
  const wordAscii = expandSmartWordAt(model, 0, idxT, false);
  assert.strictEqual(ln.chars.slice(wordAscii.charStart, wordAscii.charEnd).join(""), "npm_test_v1.2.5");

  // Double-click on '精' selects the CJK phrase segment "测试中文精准对齐"
  const idxJing = ln.chars.indexOf("精");
  const wordCjk = expandSmartWordAt(model, 0, idxJing, false);
  assert.strictEqual(ln.chars.slice(wordCjk.charStart, wordCjk.charEnd).join(""), "测试中文精准对齐");
  console.log("[PASS] 3. Proportional narrow-ASCII/CJK advance & smart double-click word expansion");
}

// 4. Rotated OCR Line Projection & Stream Offset Bidirectional Highlight Mapping
{
  // 15-degree rotated line of length 200, height 20 at origin (50, 60)
  const rad = (15 * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const x0 = 50, y0 = 60, w = 200, h = 20;
  const rotBox = [
    [x0, y0],
    [x0 + w * cos, y0 + w * sin],
    [x0 + w * cos - h * sin, y0 + w * sin + h * cos],
    [x0 - h * sin, y0 + h * cos]
  ];
  const model = buildSpatialOcrModel([{ box: rotBox, text: "旋转文字精准命中测试" }], 400, 200);
  // Point halfway along the rotated baseline (u = 100, v = 10)
  const px = x0 + 100 * cos - 10 * sin;
  const py = y0 + 100 * sin + 10 * cos;
  const hit = hitTestOcrPoint(model, px, py);
  assert.ok(hit, "Failed to hit rotated OCR line");
  assert.strictEqual(hit.charBoundary, 5, `Expected midpoint charBoundary 5 on 10-char rotated CJK line, got ${hit.charBoundary}`);

  const segs = computeSegmentsFromStreamOffsets(model, 2, 6);
  assert.strictEqual(segs.length, 1);
  assert.strictEqual(segs[0].text, "文字精准");
  console.log("[PASS] 4. Rotated OCR baseline projection & bidirectional stream offset mapping");
}

// 5. Inline Code Pills / Bridged Icon Gaps (Screenshot 2) & smartCleanNewlines
{
  const lines = [
    // Full-width Line 1 bridges all inline gaps on Lines 2 & 3!
    { box: makeBox(20, 20, 640, 24), text: "原先遗留的蓝色外阴影改为中性自然阴影，与银钛质感更搭。" },
    // Line 2 split by PP-OCRv6 around [npm test] pill and [folder SVG icon] (44px icon gap = 1.83x..2.2x hPx!)
    { box: makeBox(20, 58, 95, 22), text: "截图核验；" },
    { box: makeBox(135, 59, 86, 20), text: "npm test" },
    { box: makeBox(242, 58, 280, 22), text: "17/17 套件全通过；常驻版已同步至" },
    { box: makeBox(574, 58, 62, 22), text: "Hcut" },
    // Line 3 split around [v1.2.5] pill
    { box: makeBox(20, 96, 66, 22), text: "与标签" },
    { box: makeBox(108, 97, 68, 20), text: "v1.2.5" },
    { box: makeBox(198, 96, 380, 22), text: "已推送 GitHub，云端会自动打包内置新图标的" }
  ];
  const model = buildSpatialOcrModel(lines, 700, 150);
  assert.strictEqual(model.blocks.length, 1, `Inline pills/icons bridged by Line 1 must stay in 1 block, got ${model.blocks.length}`);

  // Dragging from "17/17" (x=245, y=68) to end of "GitHub" on Line 3 (x=325, y=106)
  const hitStart = hitTestOcrPoint(model, 245, 68);
  const anchor = { lineIdx: hitStart.lineIdx, blockId: hitStart.blockId, charBoundary: 0, imgX: 245, imgY: 68 };
  const focus = resolveDragFocusEndpoint(model, 325, 106, anchor, null);
  const sel = computeOcrSelectionRange(model, anchor, focus);
  assert.strictEqual(sel.lineCount, 2);
  assert.ok(sel.text.startsWith("17/17 套件全通过；常驻版已同步至 Hcut\n与标签 v1.2.5 已推送 GitHub"), `Got: ${sel.text}`);

  // smartCleanNewlines joins CJK wraps seamlessly while keeping single spaces around Latin tokens
  assert.strictEqual(smartCleanNewlines("为了把楚门。小时\n候，导演"), "为了把楚门。小时候，导演");
  assert.strictEqual(smartCleanNewlines("已同步至 Hcut\n与标签 v1.2.5"), "已同步至 Hcut 与标签 v1.2.5");
  assert.strictEqual(smartCleanNewlines("甲\n乙\n丙"), "甲乙丙");
  console.log("[PASS] 5. Inline code pills, bridged icon gaps & smartCleanNewlines");
}

// 6. Spanning Full-Width Title + Narrow 24px/36px Column Gutters + Reverse Drag (P1-1 regression)
{
  const linesWithBanner = [
    { box: makeBox(20, 6, 740, 20), text: "通栏标题：影视解说全集" },
    { box: makeBox(20, 42, 150, 20), text: "我的声音电影解说版1" },
    { box: makeBox(240, 40, 520, 20), text: "为了把楚门永远困在这个叫“桃源岛”的巨大摄影棚里，导演组可谓费尽心机。小时" },
    { box: makeBox(20, 70, 130, 18), text: "zh Qwen 1.7B 0:18" },
    { box: makeBox(240, 68, 520, 20), text: "候，导演故意制造了一场海难，让楚门的“父亲”当场溺亡，从此在楚门心里种下了" },
    { box: makeBox(20, 98, 145, 18), text: "1天前 · took 1m 12s" },
    { box: makeBox(240, 96, 410, 20), text: "严重的恐水症。只要他不敢出海，就永远走不出这座岛。" }
  ];
  const mBanner = buildSpatialOcrModel(linesWithBanner, 820, 200);
  assert.strictEqual(mBanner.blocks.length, 3, `Expected 3 blocks (Banner + Left + Right), got ${mBanner.blocks.length}`);

  const hitTop = hitTestOcrPoint(mBanner, 232, 50);
  const anchorTop = { lineIdx: hitTop.lineIdx, blockId: hitTop.blockId, charBoundary: hitTop.charBoundary, imgX: 232, imgY: 50 };
  const focusBot = resolveDragFocusEndpoint(mBanner, 343, 106, anchorTop, null);
  const selForward = computeOcrSelectionRange(mBanner, anchorTop, focusBot);
  assert.ok(selForward.text.startsWith("为了把楚门"));
  assert.ok(!selForward.text.includes("Qwen") && !selForward.text.includes("1天前") && !selForward.text.includes("通栏标题"));

  // Reverse drag (bottom-right up to top-right) must yield the exact same clean right-column text!
  const anchorBot = { lineIdx: focusBot.lineIdx, blockId: focusBot.blockId, charBoundary: focusBot.charBoundary, imgX: 343, imgY: 106 };
  const focusTop = resolveDragFocusEndpoint(mBanner, 232, 50, anchorBot, null);
  const selReverse = computeOcrSelectionRange(mBanner, anchorBot, focusTop);
  assert.strictEqual(selReverse.text, selForward.text, "Reverse drag mismatch");

  // Narrow 24px and 36px column gutters with 20px line height
  for (const gutterPx of [24, 36]) {
    const rX = 180 + gutterPx;
    const narrowCols = [
      { box: makeBox(20, 20, 160, 20), text: "L1_左侧栏第一行" },
      { box: makeBox(rX, 20, 260, 20), text: "R1_右侧正文第一行内容" },
      { box: makeBox(20, 50, 160, 20), text: "L2_左侧栏第二行" },
      { box: makeBox(rX, 50, 260, 20), text: "R2_右侧正文第二行内容" },
      { box: makeBox(20, 80, 160, 20), text: "L3_左侧栏第三行" },
      { box: makeBox(rX, 80, 260, 20), text: "R3_右侧正文第三行内容" }
    ];
    const mNarrow = buildSpatialOcrModel(narrowCols, 600, 130);
    assert.strictEqual(mNarrow.blocks.length, 2, `Expected 2 blocks for ${gutterPx}px gutter, got ${mNarrow.blocks.length}`);
    const hR1 = hitTestOcrPoint(mNarrow, rX + 2, 30);
    const aR1 = { lineIdx: hR1.lineIdx, blockId: hR1.blockId, charBoundary: 0, imgX: rX + 2, imgY: 30 };
    const fR3 = resolveDragFocusEndpoint(mNarrow, rX + 250, 90, aR1, null);
    const selR = computeOcrSelectionRange(mNarrow, aR1, fR3);
    assert.strictEqual(selR.text, "R1_右侧正文第一行内容\nR2_右侧正文第二行内容\nR3_右侧正文第三行内容");
  }
  console.log("[PASS] 6. Spanning header isolation, narrow 24px/36px column gutters & reverse drag");
}

// 7. Downscaled 15%/25% Lead-In Hit, Same-Row Short Fragment Switch, Skewed Quad & UTF-16 Surrogates (P1-3, P2-7, P2-11, Nit 3)
{
  const modelDown = buildSpatialOcrModel([{ box: makeBox(200, 40, 400, 20), text: "为了测试缩小比例" }], 1000, 200);
  for (const displayScale of [1.0, 0.5, 0.25, 0.15]) {
    const pxPerCssPx = 1 / displayScale;
    const fiveCssPxLeft = 200 - 5 * pxPerCssPx;
    const hit = hitTestOcrPoint(modelDown, fiveCssPxLeft, 50, { pxPerCssPx });
    assert.ok(hit, `Failed 5 CSS px left lead-in hit at ${displayScale * 100}% scale`);
    assert.strictEqual(hit.charBoundary, 0);
  }

  // P2-7: Same-row short fragment (x=10..110, x=120..134, h=20) must switch cleanly with real prevFocus!
  const shortFragModel = buildSpatialOcrModel(
    [
      { box: makeBox(10, 20, 100, 20), text: "第一段较长文字" },
      { box: makeBox(120, 20, 14, 20), text: "末" }
    ],
    240,
    80
  );
  const anchorFrag = { lineIdx: 0, blockId: 0, charBoundary: 2, imgX: 50, imgY: 30 };
  const fPrev = resolveDragFocusEndpoint(shortFragModel, 105, 30, anchorFrag, null);
  assert.strictEqual(fPrev.lineIdx, 0);
  const fInsideShort = resolveDragFocusEndpoint(shortFragModel, 128, 30, anchorFrag, fPrev);
  assert.strictEqual(fInsideShort.lineIdx, 1, "Failed to enter same-row short fragment box");
  const fPastShort = resolveDragFocusEndpoint(shortFragModel, 200, 30, anchorFrag, fPrev);
  assert.strictEqual(fPastShort.lineIdx, 1, "Failed to cross past same-row short fragment box");

  // P2-11: Skewed non-orthogonal parallelogram [[20,20], [220,20], [228,40], [28,40]]
  const skewModel = buildSpatialOcrModel(
    [{ box: [[20, 20], [220, 20], [228, 40], [28, 40]], text: "斜切平行四边形命中测试" }],
    300,
    100
  );
  const hitSkew = hitTestOcrPoint(skewModel, 124, 30);
  assert.ok(hitSkew, "Failed to hit center (124, 30) of skewed quadrilateral");
  const skewStyle = computeSegmentOverlayStyle(skewModel, { lineIdx: 0, xStartPx: 0, xEndPx: 200 });
  assert.ok(skewStyle.cssTransform.includes("skewX("), `Expected skewX in transform: ${skewStyle.cssTransform}`);

  // Nit 3: UTF-16 surrogate pair boundary safety on "A😀B" ("A"=0..1, "😀"=1..3, "B"=3..4)
  const emojiModel = buildSpatialOcrModel([{ box: makeBox(10, 10, 120, 24), text: "A😀B" }], 200, 60);
  assert.strictEqual(computeSegmentsFromStreamOffsets(emojiModel, 1, 3)[0].text, "😀");
  assert.strictEqual(computeSegmentsFromStreamOffsets(emojiModel, 0, 2)[0].text, "A");
  assert.strictEqual(computeSegmentsFromStreamOffsets(emojiModel, 2, 4)[0].text, "B");
  console.log("[PASS] 7. Downscaled 15%/25% lead-in, same-row short fragment, skewed quad & UTF-16 surrogates");
}

// 8. Multi-Column Paragraph Mode Order Consistency & diff-match-patch Highlight Sync (P2-10)
{
  const dmp = new DiffMatchPatch();
  const cols = [
    { box: makeBox(20, 20, 120, 20), text: "LEFT1" },
    { box: makeBox(240, 20, 180, 20), text: "RIGHT1" },
    { box: makeBox(20, 48, 120, 20), text: "LEFT2" },
    { box: makeBox(240, 48, 180, 20), text: "RIGHT2" },
    { box: makeBox(20, 76, 120, 20), text: "LEFT3" },
    { box: makeBox(240, 76, 180, 20), text: "RIGHT3" }
  ];
  const m = buildSpatialOcrModel(cols, 500, 140);
  const paras = buildParagraphsFromSpatialModel(m);
  const editorText = paras.join("\n");
  for (const token of ["LEFT2", "LEFT3", "RIGHT2"]) {
    const selStart = editorText.indexOf(token);
    assert.ok(selStart >= 0, `Missing ${token} in ${editorText}`);
    const selEnd = selStart + token.length;
    const diffs = dmp.diff_main(editorText, m.rawStream);
    const rawStart = dmp.diff_xIndex(diffs, selStart);
    const rawEnd = dmp.diff_xIndex(diffs, selEnd);
    const segs = computeSegmentsFromStreamOffsets(m, rawStart, rawEnd);
    assert.strictEqual(segs.length, 1, `Expected 1 highlighted segment for ${token}, got ${segs.length}`);
    assert.strictEqual(segs[0].text, token);
  }
  console.log("[PASS] 8. Multi-column paragraph order & diff-match-patch bidirectional highlight sync");
}

// 9. Controller Pointer Lifecycle, Multi-Pointer Guard, cancelDrag & 2px Single-Char Drag (P1-2, P2-8)
{
  const listeners = {};
  const winListeners = {};
  const makeFakeEl = () => ({
    className: "",
    style: {},
    innerHTML: "",
    children: [],
    classList: {
      _set: new Set(),
      add(...cls) { cls.forEach((c) => this._set.add(c)); },
      remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
      toggle(c, f) { if (f) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(n) { this.children.push(n); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    setPointerCapture() {},
    releasePointerCapture() {}
  });
  global.document = {
    createElement: () => makeFakeEl(),
    createDocumentFragment: () => makeFakeEl()
  };
  global.window = {
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); }
  };
  global.requestAnimationFrame = (fn) => { fn(); return 1; };
  global.cancelAnimationFrame = () => {};

  const layer = makeFakeEl();
  let committed = [];
  // Simulate 25% display scale (1 CSS px = 4 natural px)
  const ctrl = attachOcrLiveSelection({
    layerEl: layer,
    clientToImagePoint: (cx, cy) => ({ x: cx * 4, y: cy * 4, pxPerCssPx: 4 }),
    onSelectionCommit: (info) => committed.push(info.text)
  });
  // 10 chars across 80 natural px (8 natural px = 2.0 CSS px per char!)
  ctrl.setModel(buildSpatialOcrModel([{ box: makeBox(0, 0, 80, 24), text: "零一二三四五六七八九" }], 200, 80));

  const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...ev }));

  // (a) Direct pointerdown -> pointerup across 1 char (2.0 CSS px) with NO intermediate pointermove MUST select "零"!
  emit("pointerdown", { button: 0, pointerId: 1, clientX: 0, clientY: 3 });
  assert.strictEqual(ctrl.isDragging(), true);
  // Foreign pointerId=2 pointerup MUST be ignored!
  emit("pointerup", { button: 0, pointerId: 2, clientX: 10, clientY: 3 });
  assert.strictEqual(ctrl.isDragging(), true);
  assert.strictEqual(committed.length, 0);
  // Active pointerId=1 releases 2.0 CSS px right (1 char = 8 natural px)
  emit("pointerup", { button: 0, pointerId: 1, clientX: 2.0, clientY: 3 });
  assert.strictEqual(ctrl.isDragging(), false);
  assert.strictEqual(committed[committed.length - 1], "零");

  // (b) lostpointercapture & window.blur during active drag MUST cancel drag cleanly!
  emit("pointerdown", { button: 0, pointerId: 5, clientX: 0, clientY: 3 });
  assert.strictEqual(ctrl.isDragging(), true);
  emit("lostpointercapture", { pointerId: 5 });
  assert.strictEqual(ctrl.isDragging(), false);

  emit("pointerdown", { button: 0, pointerId: 6, clientX: 0, clientY: 3 });
  assert.strictEqual(ctrl.isDragging(), true);
  (winListeners.blur || []).forEach((fn) => fn());
  assert.strictEqual(ctrl.isDragging(), false);

  delete global.document;
  delete global.window;
  delete global.requestAnimationFrame;
  delete global.cancelAnimationFrame;
  console.log("[PASS] 9. Pointer capture lifecycle, foreign pointerId guard, blur/lostcapture & 2px single-char drag");
}

console.log(`ALL 9 OCR-LIVE-SELECTION TEST SUITES PASSED in ${Date.now() - t0}ms!`);
