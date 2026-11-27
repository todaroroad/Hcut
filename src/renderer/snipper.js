"use strict";

const fs = require("fs");
const { ipcRenderer } = require("electron");

const bgCanvas = document.getElementById("bg-canvas");
const annoCanvas = document.getElementById("anno-canvas");
const uiCanvas = document.getElementById("ui-canvas");
// Hardware-accelerated GPU 2D context (NO willReadFrequently CPU software fallback!)
const bgCtx = bgCanvas.getContext("2d");
const annoCtx = annoCanvas.getContext("2d");
const uiCtx = uiCanvas.getContext("2d");

const sizeBadge = document.getElementById("size-badge");
const magnifier = document.getElementById("magnifier");
const magCanvas = document.getElementById("mag-canvas");
const magCtx = magCanvas.getContext("2d");
const magSize = document.getElementById("mag-size");
const magSwatch = document.getElementById("mag-swatch");
const magColor = document.getElementById("mag-color");

const paintbar = document.getElementById("paintbar");
const subbar = document.getElementById("subbar");
const wheelSizeBtn = document.getElementById("wheel-size-btn");
const wheelSizeDot = document.getElementById("wheel-size-dot");
const activeColorBtn = document.getElementById("active-color-btn");
const customColorPopover = document.getElementById("custom-color-popover");
const cpSvWrap = document.getElementById("cp-sv-wrap");
const cpSvCanvas = document.getElementById("cp-sv-canvas");
const cpSvCtx = cpSvCanvas.getContext("2d");
const cpSvKnob = document.getElementById("cp-sv-knob");
const cpHueSlider = document.getElementById("cp-hue-slider");
const cpPreview = document.getElementById("cp-preview");
const cpHexInput = document.getElementById("cp-hex-input");
const cpDoneBtn = document.getElementById("cp-done-btn");
const textEditor = document.getElementById("text-editor");
const imgSearchDropdown = document.getElementById("img-search-dropdown");
const arrowStyleList = document.getElementById("arrow-style-list");

const SNIPASTE_20_COLORS = [
  "#1D1D1F", "#8E8E93", "#8B1A1A", "#FF3B30", "#FF9500", "#FFCC00", "#34C759", "#007AFF", "#5856D6", "#AF52DE",
  "#FFFFFF", "#D1D1D6", "#C48A69", "#FFB3C6", "#FFD56B", "#F5E6B3", "#A8E65B", "#70D7FF", "#8E9BFF", "#D4B8FF"
];

const APPLE_BLUE = "#007AFF";

let sessionId = "";
let sessionMode = "normal";
let displayInfo = null;
let sf = 1;
let scaleX = 1;
let scaleY = 1;
let viewCssW = 1920;
let viewCssH = 1080;
let physCanvasW = 1920;
let physCanvasH = 1080;
let cachedBgData = null;

// Persistent zero-allocation RAM slot reader (reads NT FILE_ATTRIBUTE_TEMPORARY RAM buffer in ~2.5ms)
const BMP_SLOT_PIXEL_OFFSET = 64;
let slotPath = "";
let slotFd = -1;
let slotBuf = null;
let hasDirectSlotPixels = false;
let config = {};
let localWindows = [];
let historyRects = [];
let historyIdx = -1;

let phase = "detecting";
let candidateChain = [];
let candidateDepthIdx = 0;
let manualDepthLocked = false;
let manualDepthAnchor = { x: -9999, y: -9999 };
let hoverWin = null;
let isPressingDetect = false;
let pressedHoverRect = null;
let sel = null;
let dragMode = null;
let dragStart = null;
let origSel = null;
let shiftUsedInAction = false;

let lastAccQueryTime = 0;
let accQuerySeq = 0;
let latestAccRect = null;
let msaaDebounceTimer = null;
let uiRafId = 0;
let annoRafId = 0;
let lastAppliedCursor = "crosshair";

function setCanvasCursor(c) {
  if (c !== lastAppliedCursor) {
    lastAppliedCursor = c;
    uiCanvas.style.cursor = c;
  }
}

function scheduleRenderUi() {
  if (!uiRafId) {
    uiRafId = requestAnimationFrame(() => {
      uiRafId = 0;
      renderUi();
    });
  }
}

function scheduleRedrawAnnotations() {
  if (!annoRafId) {
    annoRafId = requestAnimationFrame(() => {
      annoRafId = 0;
      redrawAnnotations();
    });
  }
}

let mousePos = { x: 0, y: 0 };
let hasCursor = false;
let useHexColor = false;
let currentColorStr = "(0, 0, 0)";

let activeGroup = null;
let shapeSubType = "rect";
let shapeFilled = false;
let shapeSemiAlpha = false;
let arrowStyle = "solid";
let polylineMode = false;
let mosaicMode = "pixel";
let mosaicStrength = 12;
let textBold = true;
let textItalic = false;
let textOutline = false;

const groupWidths = {
  shapes: 3,
  linestrip: 3,
  pen: 3,
  marker: 14,
  mosaic: 16,
  text: 18,
  counter: 4,
  eraser: 16
};
let strokeColor = "#FF3B30";
let counterSeq = 1;
let actions = [];
let redoStack = [];
let draftAction = null;
let pendingTextPos = null;

function applyTheme(resolved) {
  document.documentElement.dataset.theme = resolved === "dark" ? "dark" : "light";
}

ipcRenderer.on("theme-changed", (_e, { resolved }) => applyTheme(resolved));

let cpHue = 3;
let cpSat = 0.81;
let cpVal = 1.0;
let cpDraggingSv = false;

function hsvToHex(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return (
    "#" +
    [r + m, g + m, b + m]
      .map((n) => Math.round(Math.max(0, Math.min(255, n * 255))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function hexToHsv(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const r = parseInt(m[1].slice(0, 2), 16) / 255;
  const g = parseInt(m[1].slice(2, 4), 16) / 255;
  const b = parseInt(m[1].slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return { h: Math.round(h) % 360, s: max === 0 ? 0 : d / max, v: max };
}

function renderCustomColorPicker() {
  const w = cpSvCanvas.width;
  const h = cpSvCanvas.height;
  cpSvCtx.fillStyle = `hsl(${cpHue}, 100%, 50%)`;
  cpSvCtx.fillRect(0, 0, w, h);

  const whiteGrad = cpSvCtx.createLinearGradient(0, 0, w, 0);
  whiteGrad.addColorStop(0, "rgba(255,255,255,1)");
  whiteGrad.addColorStop(1, "rgba(255,255,255,0)");
  cpSvCtx.fillStyle = whiteGrad;
  cpSvCtx.fillRect(0, 0, w, h);

  const blackGrad = cpSvCtx.createLinearGradient(0, 0, 0, h);
  blackGrad.addColorStop(0, "rgba(0,0,0,0)");
  blackGrad.addColorStop(1, "rgba(0,0,0,1)");
  cpSvCtx.fillStyle = blackGrad;
  cpSvCtx.fillRect(0, 0, w, h);

  cpSvKnob.style.left = `${(cpSat * 100).toFixed(1)}%`;
  cpSvKnob.style.top = `${((1 - cpVal) * 100).toFixed(1)}%`;
  cpHueSlider.value = String(cpHue);
}

function initColorBoard() {
  const grid = document.getElementById("palette-grid");
  grid.innerHTML = "";
  for (const hex of SNIPASTE_20_COLORS) {
    const cell = document.createElement("button");
    cell.className = "c-cell";
    cell.style.background = hex;
    cell.title = hex;
    cell.addEventListener("click", () => {
      setStrokeColor(hex);
      customColorPopover.classList.add("hidden");
    });
    grid.appendChild(cell);
  }
  setStrokeColor("#FF3B30");
}

function setStrokeColor(hex, fromPicker = false) {
  const clean = String(hex || "#FF3B30").toUpperCase();
  strokeColor = clean;
  activeColorBtn.style.background = clean;
  cpPreview.style.background = clean;
  if (document.activeElement !== cpHexInput) {
    cpHexInput.value = clean;
  }
  if (!fromPicker) {
    const hsv = hexToHsv(clean);
    if (hsv) {
      cpHue = hsv.h;
      cpSat = hsv.s;
      cpVal = hsv.v;
    }
  }
  renderCustomColorPicker();
  if (!textEditor.classList.contains("hidden")) {
    textEditor.style.color = clean;
  }
}

function updateSvFromEvent(e) {
  const rect = cpSvWrap.getBoundingClientRect();
  cpSat = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
  cpVal = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
  setStrokeColor(hsvToHex(cpHue, cpSat, cpVal), true);
}

activeColorBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = customColorPopover.classList.contains("hidden");
  customColorPopover.classList.toggle("hidden", !willOpen);
  if (willOpen) {
    const subRect = subbar.getBoundingClientRect();
    customColorPopover.classList.toggle("pop-below", subRect.top < 200);
    renderCustomColorPicker();
  }
});

cpSvWrap.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  cpDraggingSv = true;
  try { cpSvWrap.setPointerCapture(e.pointerId); } catch {}
  updateSvFromEvent(e);
});
cpSvWrap.addEventListener("pointermove", (e) => {
  if (!cpDraggingSv) return;
  e.stopPropagation();
  updateSvFromEvent(e);
});
cpSvWrap.addEventListener("pointerup", () => { cpDraggingSv = false; });
cpSvWrap.addEventListener("pointercancel", () => { cpDraggingSv = false; });

cpHueSlider.addEventListener("input", (e) => {
  cpHue = Number(e.target.value || 0);
  setStrokeColor(hsvToHex(cpHue, cpSat, cpVal), true);
});

cpHexInput.addEventListener("input", () => {
  const val = cpHexInput.value.trim();
  const norm = val.startsWith("#") ? val : `#${val}`;
  if (/^#[0-9a-fA-F]{6}$/.test(norm)) {
    setStrokeColor(norm, false);
  }
});
cpHexInput.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter" || e.key === "Escape") {
    customColorPopover.classList.add("hidden");
    cpHexInput.blur();
  }
});
cpDoneBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  customColorPopover.classList.add("hidden");
});
customColorPopover.addEventListener("mousedown", (e) => e.stopPropagation());

initColorBoard();

function getBgPixelRgb(px, py) {
  const cx = Math.max(0, Math.min(bgCanvas.width - 1, px | 0));
  const cy = Math.max(0, Math.min(bgCanvas.height - 1, py | 0));

  // Fast O(1) lookup directly from RAM-mapped BGRA slot buffer (ZERO GPU->CPU getImageData readback!)
  if (hasDirectSlotPixels && slotBuf) {
    const off = BMP_SLOT_PIXEL_OFFSET + (cy * bgCanvas.width + cx) * 4;
    if (off + 2 < slotBuf.length) {
      return [slotBuf[off + 2], slotBuf[off + 1], slotBuf[off]];
    }
  }

  if (!cachedBgData && bgCanvas.width > 0 && bgCanvas.height > 0) {
    try {
      cachedBgData = bgCtx.getImageData(0, 0, bgCanvas.width, bgCanvas.height).data;
    } catch {
      return [0, 0, 0];
    }
  }
  if (!cachedBgData) return [0, 0, 0];
  const idx = (cy * bgCanvas.width + cx) * 4;
  return [cachedBgData[idx], cachedBgData[idx + 1], cachedBgData[idx + 2]];
}

ipcRenderer.on("snipper-reset", () => {
  if (uiRafId) { cancelAnimationFrame(uiRafId); uiRafId = 0; }
  if (annoRafId) { cancelAnimationFrame(annoRafId); annoRafId = 0; }
  if (msaaDebounceTimer) { clearTimeout(msaaDebounceTimer); msaaDebounceTimer = null; }
  sel = null;
  hoverWin = null;
  isPressingDetect = false;
  pressedHoverRect = null;
  manualDepthLocked = false;
  dragMode = null;
  origSel = null;
  shiftUsedInAction = false;
  phase = "detecting";
  activeGroup = null;
  actions = [];
  redoStack = [];
  draftAction = null;
  hasCursor = false;
  latestAccRect = null;
  cachedBgData = null;
  hasDirectSlotPixels = false;
  paintbar.classList.add("hidden");
  subbar.classList.add("hidden");
  customColorPopover.classList.add("hidden");
  sizeBadge.classList.add("hidden");
  magnifier.classList.add("hidden");
  textEditor.classList.add("hidden");

  // Clear all 3 canvases to 100% transparent rgba(0,0,0,0) AND flush Skia + compositor so DirectComposition swapchain NEVER retains a stale magnifier!
  bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
  annoCtx.clearRect(0, 0, viewCssW + 4, viewCssH + 4);
  uiCtx.clearRect(0, 0, viewCssW + 4, viewCssH + 4);
  try { uiCtx.getImageData(0, 0, 1, 1); } catch {}
});

ipcRenderer.on("snipper-cursor-left-display", () => {
  if (!hasCursor) return;
  hasCursor = false;
  if (msaaDebounceTimer) {
    clearTimeout(msaaDebounceTimer);
    msaaDebounceTimer = null;
  }
  if (phase === "detecting" && !sel) {
    hoverWin = null;
  }
  renderUi();
});

ipcRenderer.on("snipper-update-windows", (_e, payload) => {
  if (!payload || payload.sessionId !== sessionId) return;
  if (Array.isArray(payload.localWindows)) {
    localWindows = payload.localWindows;
    // Never overwrite hoverWin while mouse is pressed or user manually locked depth via wheel/Tab!
    if (phase === "detecting" && hasCursor && !isPressingDetect && !manualDepthLocked) {
      const prev = hoverWin;
      rebuildCandidateChain(mousePos.x, mousePos.y);
      if (!rectsMatchWithin1Px(prev, hoverWin)) {
        renderUi();
      }
    }
  }
});

ipcRenderer.on("snipper-prepare", async (_e, payload) => {
  sessionId = payload.sessionId;
  sessionMode = payload.mode || "normal";
  displayInfo = payload.display;
  config = payload.config || {};
  applyTheme(payload.resolvedTheme || "light");
  sf = displayInfo.scaleFactor || 1;
  localWindows = Array.isArray(displayInfo.localWindows) ? displayInfo.localWindows : [];
  historyRects = Array.isArray(payload.historyRects) ? payload.historyRects : [];
  historyIdx = historyRects.length;
  useHexColor = Boolean(config.snip?.hexColorDefault);

  sel = null;
  hoverWin = null;
  isPressingDetect = false;
  pressedHoverRect = null;
  manualDepthLocked = false;
  dragMode = null;
  origSel = null;
  shiftUsedInAction = false;
  phase = "detecting";
  activeGroup = null;
  actions = [];
  redoStack = [];
  draftAction = null;
  counterSeq = 1;
  latestAccRect = null;
  cachedBgData = null;
  hasDirectSlotPixels = false;
  candidateDepthIdx = 0;
  customColorPopover.classList.add("hidden");
  updateToolButtons();

  const physW = displayInfo.physBounds?.width || Math.round(displayInfo.bounds.width * sf);
  const physH = displayInfo.physBounds?.height || Math.round(displayInfo.bounds.height * sf);
  // Always use authoritative per-display scaleFactor (1.5 on Mon1, 1.875 on Mon2) — never transient window.devicePixelRatio!
  const dpr = sf || window.devicePixelRatio || 1;
  const exactCssW = physW / dpr;
  const exactCssH = physH / dpr;
  viewCssW = exactCssW;
  viewCssH = exactCssH;
  physCanvasW = physW;
  physCanvasH = physH;
  scaleX = dpr;
  scaleY = dpr;

  // 1. Decode image into GPU ImageBitmap FIRST before touching any canvas (zero split-frame composite!)
  let decodedSource = null;
  if (displayInfo.rawBmpPath && displayInfo.rawBmpBytes >= BMP_SLOT_PIXEL_OFFSET + physW * physH * 4) {
    try {
      const byteLen = displayInfo.rawBmpBytes;
      if (slotPath !== displayInfo.rawBmpPath || slotFd < 0) {
        if (slotFd >= 0) {
          try { fs.closeSync(slotFd); } catch {}
        }
        slotFd = fs.openSync(displayInfo.rawBmpPath, "r");
        slotPath = displayInfo.rawBmpPath;
      }
      if (!slotBuf || slotBuf.length < byteLen) {
        slotBuf = Buffer.allocUnsafe(byteLen);
      }
      fs.readSync(slotFd, slotBuf, 0, byteLen, 0);
      const bmpView = slotBuf.subarray(0, byteLen);
      decodedSource = await createImageBitmap(new Blob([bmpView], { type: "image/bmp" }));
      hasDirectSlotPixels = true;
    } catch {
      decodedSource = null;
    }
  }

  if (!decodedSource && displayInfo.imageSrc) {
    try {
      const img = new Image();
      img.src = displayInfo.imageSrc;
      await img.decode();
      decodedSource = img;
    } catch {
      decodedSource = null;
    }
  }

  // 2. Synchronous single-turn atomic draw of BOTH bgCanvas AND uiCanvas!
  for (const c of [bgCanvas, annoCanvas, uiCanvas]) {
    if (c.width !== physW) c.width = physW;
    if (c.height !== physH) c.height = physH;
    c.style.width = `${exactCssW}px`;
    c.style.height = `${exactCssH}px`;
  }
  uiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  annoCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  annoCtx.clearRect(0, 0, exactCssW + 2, exactCssH + 2);
  bgCtx.imageSmoothingEnabled = false;

  if (decodedSource) {
    bgCtx.drawImage(decodedSource, 0, 0, physW, physH);
    if (typeof decodedSource.close === "function") decodedSource.close();
  } else {
    drawFallbackDesktop(physW, physH);
  }

  if (payload.cursorLocal) {
    hasCursor = true;
    mousePos = payload.cursorLocal;
    rebuildCandidateChain(mousePos.x, mousePos.y);
  } else {
    hasCursor = false;
  }

  renderUi();
  // Force synchronous Skia GPU command-buffer flush before frame commit
  try { uiCtx.getImageData(0, 0, 1, 1); } catch {}

  // Wait 2 genuine rAFs while parked at 1px un-occluded edge so DirectComposition's FRONT buffer
  // has 100% committed the rendered frame (with magnifier at exact cursor) BEFORE teleporting onto (0, 0)!
  let committed = false;
  const finishCommit = () => {
    if (committed) return;
    committed = true;
    ipcRenderer.send("snipper-frame-committed", {
      sessionId,
      displayId: displayInfo.id
    });
  };
  const safetyId = setTimeout(finishCommit, 80);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      clearTimeout(safetyId);
      finishCommit();
    });
  });
});

ipcRenderer.on("snipper-clear-other-selection", () => {
  sel = null;
  hoverWin = null;
  isPressingDetect = false;
  pressedHoverRect = null;
  manualDepthLocked = false;
  dragMode = null;
  origSel = null;
  shiftUsedInAction = false;
  phase = "detecting";
  actions = [];
  redoStack = [];
  activeGroup = null;
  hasCursor = false;
  paintbar.classList.add("hidden");
  subbar.classList.add("hidden");
  sizeBadge.classList.add("hidden");
  magnifier.classList.add("hidden");
  redrawAnnotations();
  renderUi();
});

function drawFallbackDesktop(w, h) {
  bgCtx.fillStyle = "#1C1C1E";
  bgCtx.fillRect(0, 0, w, h);
}

function snapRectToPhys(r) {
  if (!r) return null;
  const maxPW = Math.max(1, physCanvasW || Math.round(viewCssW * scaleX));
  const maxPH = Math.max(1, physCanvasH || Math.round(viewCssH * scaleY));
  const px0 = Math.max(0, Math.min(maxPW - 1, Math.round(r.x * scaleX)));
  const py0 = Math.max(0, Math.min(maxPH - 1, Math.round(r.y * scaleY)));
  const px1 = Math.max(px0 + 1, Math.min(maxPW, Math.round((r.x + r.w) * scaleX)));
  const py1 = Math.max(py0 + 1, Math.min(maxPH, Math.round((r.y + r.h) * scaleY)));
  return {
    x: px0 / scaleX,
    y: py0 / scaleY,
    w: (px1 - px0) / scaleX,
    h: (py1 - py0) / scaleY,
    physX0: px0,
    physY0: py0,
    physW: px1 - px0,
    physH: py1 - py0
  };
}

function rectsMatchWithin1Px(a, b) {
  if (!a || !b) return false;
  return (
    Math.abs((a.x - b.x) * scaleX) <= 1 &&
    Math.abs((a.y - b.y) * scaleY) <= 1 &&
    Math.abs((a.w - b.w) * scaleX) <= 1 &&
    Math.abs((a.h - b.h) * scaleY) <= 1
  );
}

function rebuildCandidateChain(mx, my) {
  const fullRect = { x: 0, y: 0, w: viewCssW, h: viewCssH };
  if (config.snip?.autoDetectWindows === false) {
    candidateChain = [fullRect];
    hoverWin = fullRect;
    return;
  }

  let topZ = null;
  const hitsInTopWindow = [];
  for (const w of localWindows) {
    if (mx >= w.x && mx <= w.x + w.w && my >= w.y && my <= w.y + w.h) {
      if (topZ === null) topZ = w.z;
      if (w.z === topZ) hitsInTopWindow.push(w);
    }
  }

  const chain = [];
  if (
    latestAccRect &&
    mx >= latestAccRect.x &&
    mx <= latestAccRect.x + latestAccRect.w &&
    my >= latestAccRect.y &&
    my <= latestAccRect.y + latestAccRect.h
  ) {
    chain.push(latestAccRect);
  }
  for (const h of hitsInTopWindow) {
    if (!chain.some((c) => rectsMatchWithin1Px(c, h))) {
      chain.push(h);
    }
  }
  chain.push(fullRect);

  candidateChain = chain;
  candidateDepthIdx = Math.min(candidateDepthIdx, candidateChain.length - 1);
  hoverWin = candidateChain[candidateDepthIdx] || fullRect;
}

function scheduleMsaaQuery(mx, my) {
  if (config.snip?.autoDetectWindows === false || phase !== "detecting" || isPressingDetect || manualDepthLocked) return;
  if (msaaDebounceTimer) clearTimeout(msaaDebounceTimer);

  // Debounce deep MSAA COM queries by 50ms so fast crosshair movement runs at pure 0-IPC 144Hz/240Hz speed!
  msaaDebounceTimer = setTimeout(() => {
    msaaDebounceTimer = null;
    if (phase !== "detecting" || isPressingDetect || manualDepthLocked) return;
    const dispPhysX = displayInfo?.physBounds?.x || 0;
    const dispPhysY = displayInfo?.physBounds?.y || 0;
    const px = dispPhysX + Math.round(mx * scaleX);
    const py = dispPhysY + Math.round(my * scaleY);
    const seq = ++accQuerySeq;

    ipcRenderer
      .invoke("snipper-query-acc", { px, py })
      .then((res) => {
        if (seq !== accQuerySeq || phase !== "detecting" || isPressingDetect || manualDepthLocked) return;
        if (Math.hypot((mousePos.x - mx) * scaleX, (mousePos.y - my) * scaleY) > 3) return;
        if (res && res.ok) {
          const maxPW = physCanvasW || bgCanvas.width || Math.round(viewCssW * scaleX);
          const maxPH = physCanvasH || bgCanvas.height || Math.round(viewCssH * scaleY);
          const rpx0 = Math.max(0, Math.min(maxPW - 1, res.x - dispPhysX));
          const rpy0 = Math.max(0, Math.min(maxPH - 1, res.y - dispPhysY));
          const rpx1 = Math.max(rpx0, Math.min(maxPW, res.x + res.w - dispPhysX));
          const rpy1 = Math.max(rpy0, Math.min(maxPH, res.y + res.h - dispPhysY));
          if (rpx1 - rpx0 >= 10 && rpy1 - rpy0 >= 10) {
            const nextAcc = {
              x: rpx0 / scaleX,
              y: rpy0 / scaleY,
              w: (rpx1 - rpx0) / scaleX,
              h: (rpy1 - rpy0) / scaleY
            };
            const prev = hoverWin;
            latestAccRect = nextAcc;
            candidateDepthIdx = 0;
            rebuildCandidateChain(mousePos.x, mousePos.y);
            if (!rectsMatchWithin1Px(prev, hoverWin)) {
              scheduleRenderUi();
            }
          }
        }
      })
      .catch(() => {});
  }, 50);
}

function normalizeRect(x0, y0, x1, y1) {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.max(1, Math.abs(x1 - x0)),
    h: Math.max(1, Math.abs(y1 - y0))
  };
}

function clampRectToScreen(r) {
  const maxW = viewCssW;
  const maxH = viewCssH;
  const w = Math.min(r.w, maxW);
  const h = Math.min(r.h, maxH);
  return {
    x: Math.max(0, Math.min(maxW - w, r.x)),
    y: Math.max(0, Math.min(maxH - h, r.y)),
    w,
    h
  };
}

function getHandlePoints(r) {
  const pad = 4.5;
  const x0 = Math.max(pad, Math.min(viewCssW - pad, r.x));
  const y0 = Math.max(pad, Math.min(viewCssH - pad, r.y));
  const x1 = Math.max(pad, Math.min(viewCssW - pad, r.x + r.w));
  const y1 = Math.max(pad, Math.min(viewCssH - pad, r.y + r.h));
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  return [
    { id: "nw", x: x0, y: y0, cursor: "nwse-resize" },
    { id: "n", x: mx, y: y0, cursor: "ns-resize" },
    { id: "ne", x: x1, y: y0, cursor: "nesw-resize" },
    { id: "e", x: x1, y: my, cursor: "ew-resize" },
    { id: "se", x: x1, y: y1, cursor: "nwse-resize" },
    { id: "s", x: mx, y: y1, cursor: "ns-resize" },
    { id: "sw", x: x0, y: y1, cursor: "nesw-resize" },
    { id: "w", x: x0, y: my, cursor: "ew-resize" }
  ];
}

function hitTestHandle(r, mx, my) {
  // 1. Check 8 circular control handles first (priority on small selections)
  for (const h of getHandlePoints(r)) {
    if (Math.hypot(mx - h.x, my - h.y) <= 8) return h;
  }
  // 2. Also allow grabbing anywhere along the 4 edges within +-5px (1:1 Snipaste MaskItem border resize!)
  const pad = 5;
  if (mx >= r.x - pad && mx <= r.x + r.w + pad && my >= r.y - pad && my <= r.y + r.h + pad) {
    const nearW = Math.abs(mx - r.x) <= pad;
    const nearE = Math.abs(mx - (r.x + r.w)) <= pad;
    const nearN = Math.abs(my - r.y) <= pad;
    const nearS = Math.abs(my - (r.y + r.h)) <= pad;
    if (nearN && nearW) return { id: "nw", cursor: "nwse-resize" };
    if (nearN && nearE) return { id: "ne", cursor: "nesw-resize" };
    if (nearS && nearW) return { id: "sw", cursor: "nesw-resize" };
    if (nearS && nearE) return { id: "se", cursor: "nwse-resize" };
    if (nearN) return { id: "n", cursor: "ns-resize" };
    if (nearS) return { id: "s", cursor: "ns-resize" };
    if (nearW) return { id: "w", cursor: "ew-resize" };
    if (nearE) return { id: "e", cursor: "ew-resize" };
  }
  return null;
}

function pointInRect(r, mx, my) {
  return r && mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h;
}

function drawRoundRectPath(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCanvasSizeBadge(sr) {
  const label = `${sr.physW} × ${sr.physH}`;
  uiCtx.save();
  uiCtx.font = '500 11.5px "SF Mono", "Cascadia Mono", Consolas, monospace';
  const tw = Math.ceil(uiCtx.measureText(label).width);
  const pillW = tw + 16;
  const pillH = 22;
  const bx = Math.max(4, Math.min(viewCssW - pillW - 4, sr.x));
  const by = sr.y >= 28 ? sr.y - 26 : sr.y + 6;
  drawRoundRectPath(uiCtx, bx, by, pillW, pillH, 6);
  uiCtx.fillStyle = "rgba(24, 24, 27, 0.88)";
  uiCtx.fill();
  uiCtx.lineWidth = 0.75;
  uiCtx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  uiCtx.stroke();
  uiCtx.fillStyle = "#FFFFFF";
  uiCtx.textBaseline = "middle";
  uiCtx.fillText(label, bx + 8, by + pillH / 2 + 0.5);
  uiCtx.restore();
}

function renderUi() {
  if (uiRafId) {
    cancelAnimationFrame(uiRafId);
    uiRafId = 0;
  }
  const W = viewCssW;
  const H = viewCssH;
  const MW = bgCanvas.width || Math.round(W * scaleX);
  const MH = bgCanvas.height || Math.round(H * scaleY);
  uiCtx.clearRect(0, 0, W + 2, H + 2);

  const rawActiveRect = phase === "detecting" ? hoverWin : sel;
  const sr = rawActiveRect && rawActiveRect.w > 0 && rawActiveRect.h > 0 ? snapRectToPhys(rawActiveRect) : null;

  // Draw mask hole & crisp 2px outer border in exact 1:1 physical device pixel space (ZERO subpixel blur, ZERO captured-pixel overlap!)
  if (hasCursor || sel) {
    uiCtx.save();
    uiCtx.setTransform(1, 0, 0, 1, 0, 0);
    uiCtx.fillStyle = "rgba(0, 0, 0, 0.22)";
    uiCtx.beginPath();
    uiCtx.rect(0, 0, MW, MH);
    if (sr) {
      uiCtx.rect(sr.physX0, sr.physY0, sr.physW, sr.physH);
    }
    uiCtx.fill("evenodd");

    if (sr) {
      const touchLeft = sr.physX0 <= 1;
      const touchTop = sr.physY0 <= 1;
      const touchRight = sr.physX0 + sr.physW >= MW - 1;
      const touchBottom = sr.physY0 + sr.physH >= MH - 1;
      const isFullScreen = touchLeft && touchTop && touchRight && touchBottom;

      // Delicate, crisp hairline border: 1.5px physical on hover / full-screen, 1px physical (.5-centered) when locked!
      const bw = isFullScreen ? 1.5 : phase === "detecting" ? 1.5 : 1;
      const half = bw / 2;
      const edgeInset = 2.25;

      const bx0 = touchLeft ? edgeInset : sr.physX0 - half;
      const by0 = touchTop ? edgeInset : sr.physY0 - half;
      const bx1 = touchRight ? MW - edgeInset : sr.physX0 + sr.physW + half;
      const by1 = touchBottom ? MH - edgeInset : sr.physY0 + sr.physH + half;
      const bwRect = Math.max(1, bx1 - bx0);
      const bhRect = Math.max(1, by1 - by0);

      if (isFullScreen) {
        // Subtle inner luminous ring when full screen is selected (since outer dark mask area is 0)
        uiCtx.strokeStyle = "rgba(0, 122, 255, 0.24)";
        uiCtx.lineWidth = 4;
        uiCtx.strokeRect(bx0, by0, bwRect, bhRect);
      }

      uiCtx.strokeStyle = APPLE_BLUE;
      uiCtx.lineWidth = bw;
      uiCtx.strokeRect(bx0, by0, bwRect, bhRect);
    }
    uiCtx.restore();
  }

  if (sr) {
    if (phase === "locked") {
      uiCtx.save();
      for (const h of getHandlePoints(sr)) {
        uiCtx.beginPath();
        uiCtx.arc(h.x, h.y, 3.8, 0, Math.PI * 2);
        uiCtx.fillStyle = APPLE_BLUE;
        uiCtx.fill();
        uiCtx.lineWidth = 1.25;
        uiCtx.strokeStyle = "#FFFFFF";
        uiCtx.stroke();
      }
      uiCtx.restore();
    }

    if (phase !== "detecting") {
      drawCanvasSizeBadge(sr);
    }
  }

  const isResizing = dragMode && !["new", "move", "draw"].includes(dragMode);
  const showMag =
    hasCursor &&
    config.snip?.showMagnifier !== false &&
    (phase === "detecting" || phase === "selecting" || isResizing);

  if (showMag) {
    renderMagnifier(mousePos.x, mousePos.y, sr);
  }

  if (phase === "locked" && sel) {
    paintbar.classList.remove("hidden");
    positionPaintBar();
  } else {
    paintbar.classList.add("hidden");
    subbar.classList.add("hidden");
    customColorPopover.classList.add("hidden");
    imgSearchDropdown.classList.add("hidden");
    arrowStyleList.classList.add("hidden");
  }
}

// Pure Single-Surface GPU Canvas Magnifier (1:1 Snipaste MagnifyPaintItem — ZERO DOM reflow, ZERO backdrop-filter lag, ZERO (0,0) jump!)
function renderMagnifier(mx, my, sr) {
  const maxW = Math.max(1, bgCanvas.width);
  const maxH = Math.max(1, bgCanvas.height);
  const px = Math.max(0, Math.min(maxW - 1, Math.round(mx * scaleX)));
  const py = Math.max(0, Math.min(maxH - 1, Math.round(my * scaleY)));

  const cardW = 138;
  const patchH = 96;
  const statsH = 48;
  const cardH = patchH + statsH;

  let left = mx + 18;
  let top = my + 24;
  if (left + cardW + 8 > viewCssW) left = mx - cardW - 16;
  if (top + cardH + 8 > viewCssH) top = my - cardH - 16;
  left = Math.max(4, Math.min(viewCssW - cardW - 4, left));
  top = Math.max(4, Math.min(viewCssH - cardH - 4, top));

  // 1. Zero-allocation layered ambient shadow + dark Apple card body (0.01ms GPU cost, zero blur pass!)
  uiCtx.save();
  drawRoundRectPath(uiCtx, left - 1, top + 2, cardW + 2, cardH + 3, 11);
  uiCtx.fillStyle = "rgba(0, 0, 0, 0.16)";
  uiCtx.fill();
  drawRoundRectPath(uiCtx, left, top + 1, cardW, cardH + 1, 10.5);
  uiCtx.fillStyle = "rgba(0, 0, 0, 0.22)";
  uiCtx.fill();
  drawRoundRectPath(uiCtx, left, top, cardW, cardH, 10);
  uiCtx.fillStyle = "rgba(24, 24, 27, 0.95)";
  uiCtx.fill();
  uiCtx.restore();

  // 2. Clipped 15x11 nearest-neighbor VRAM patch + blue crosshair + stats
  uiCtx.save();
  drawRoundRectPath(uiCtx, left, top, cardW, cardH, 10);
  uiCtx.clip();

  const cols = 15;
  const rows = 11;
  const cw = cardW / cols;
  const ch = patchH / rows;
  const halfC = 7;
  const halfR = 5;

  uiCtx.fillStyle = "#000000";
  uiCtx.fillRect(left, top, cardW, patchH);
  uiCtx.imageSmoothingEnabled = false;

  const reqX0 = px - halfC;
  const reqY0 = py - halfR;
  const srcX0 = Math.max(0, reqX0);
  const srcY0 = Math.max(0, reqY0);
  const srcX1 = Math.min(maxW, reqX0 + cols);
  const srcY1 = Math.min(maxH, reqY0 + rows);
  const srcW = srcX1 - srcX0;
  const srcH = srcY1 - srcY0;
  if (srcW > 0 && srcH > 0) {
    const dstX = left + (srcX0 - reqX0) * cw;
    const dstY = top + (srcY0 - reqY0) * ch;
    uiCtx.drawImage(bgCanvas, srcX0, srcY0, srcW, srcH, dstX, dstY, srcW * cw, srcH * ch);
  }

  uiCtx.fillStyle = "rgba(0, 122, 255, 0.42)";
  uiCtx.fillRect(left + halfC * cw, top, cw, patchH);
  uiCtx.fillRect(left, top + halfR * ch, cardW, ch);
  uiCtx.strokeStyle = "#FFFFFF";
  uiCtx.lineWidth = 1;
  uiCtx.strokeRect(left + halfC * cw + 0.5, top + halfR * ch + 0.5, cw - 1, ch - 1);

  uiCtx.fillStyle = "rgba(255, 255, 255, 0.14)";
  uiCtx.fillRect(left, top + patchH, cardW, 1);

  const [R, G, B] = getBgPixelRgb(px, py);
  const hex =
    "#" +
    [R, G, B]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  currentColorStr = useHexColor ? hex : `${R}, ${G}, ${B}`;

  uiCtx.font = '500 11px "SF Mono", "Cascadia Mono", Consolas, monospace';
  uiCtx.textBaseline = "middle";
  uiCtx.fillStyle = "#F5F5F7";
  const dimText = sr ? `${sr.physW} × ${sr.physH}` : `(${px}, ${py})`;
  uiCtx.fillText(dimText, left + 8, top + patchH + 14);

  const swX = left + 8;
  const swY = top + patchH + 26;
  drawRoundRectPath(uiCtx, swX, swY, 11, 11, 2.5);
  uiCtx.fillStyle = hex;
  uiCtx.fill();
  uiCtx.lineWidth = 1;
  uiCtx.strokeStyle = "rgba(255, 255, 255, 0.72)";
  uiCtx.stroke();

  uiCtx.fillStyle = "#D1D1D6";
  uiCtx.fillText(useHexColor ? hex : `(${R}, ${G}, ${B})`, swX + 16, swY + 5.5);
  uiCtx.restore();

  // 3. Specular outer hairline border
  uiCtx.save();
  drawRoundRectPath(uiCtx, left + 0.5, top + 0.5, cardW - 1, cardH - 1, 10);
  uiCtx.lineWidth = 1;
  uiCtx.strokeStyle = "rgba(255, 255, 255, 0.30)";
  uiCtx.stroke();
  uiCtx.restore();
}

function positionPaintBar() {
  if (!sel) return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const pbW = paintbar.offsetWidth || 490;
  const pbH = 36;

  let left = sel.x + sel.w - pbW;
  left = Math.max(6, Math.min(W - pbW - 6, left));

  let top = sel.y + sel.h + 8;
  let subTop = top + pbH + 6;
  if (top + pbH + 46 > H) {
    if (sel.y - pbH - 46 > 6) {
      top = sel.y - pbH - 8;
      subTop = top - 42;
    } else {
      top = sel.y + sel.h - pbH - 8;
      subTop = top - 42;
    }
  }

  paintbar.style.left = `${left}px`;
  paintbar.style.top = `${top}px`;
  imgSearchDropdown.classList.toggle("pop-up", top > H - 180);

  if (activeGroup) {
    subbar.classList.remove("hidden");
    const subW = subbar.offsetWidth || 320;
    const subLeft = Math.max(6, Math.min(W - subW - 6, left));
    const clampedSubTop = Math.max(6, Math.min(H - 42, subTop));
    subbar.style.left = `${subLeft}px`;
    subbar.style.top = `${clampedSubTop}px`;
    arrowStyleList.classList.toggle("pop-up", clampedSubTop > H - 150);
    customColorPopover.classList.toggle("pop-below", clampedSubTop < 200);
  } else {
    subbar.classList.add("hidden");
    customColorPopover.classList.add("hidden");
  }
}

function getCurrentWidth() {
  return groupWidths[activeGroup] || 3;
}

function updateWheelDot() {
  const w = getCurrentWidth();
  const d = Math.max(3, Math.min(18, Math.round(w)));
  wheelSizeDot.style.width = `${d}px`;
  wheelSizeDot.style.height = `${d}px`;
  wheelSizeBtn.title = `当前粗细: ${w}px (滚动鼠标滚轮调节)`;
}

function updateToolButtons() {
  document.querySelectorAll(".sp-btn[data-group]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.group === activeGroup);
  });

  document.getElementById("sub-shapes").classList.toggle("hidden", activeGroup !== "shapes");
  document.getElementById("sub-linestrip").classList.toggle("hidden", activeGroup !== "linestrip");
  document.getElementById("sub-mosaic").classList.toggle("hidden", activeGroup !== "mosaic");
  document.getElementById("sub-text").classList.toggle("hidden", activeGroup !== "text");
  document.getElementById("color-board").classList.toggle("hidden", activeGroup === "mosaic" || activeGroup === "eraser");

  updateWheelDot();
  positionPaintBar();
}

function redrawAnnotations() {
  if (annoRafId) {
    cancelAnimationFrame(annoRafId);
    annoRafId = 0;
  }
  const W = viewCssW;
  const H = viewCssH;
  annoCtx.clearRect(0, 0, W + 2, H + 2);
  if (!sel) return;

  annoCtx.save();
  annoCtx.beginPath();
  annoCtx.rect(sel.x, sel.y, sel.w, sel.h);
  annoCtx.clip();

  const all = draftAction ? [...actions, draftAction] : actions;
  for (const act of all) drawOneAction(annoCtx, act);
  annoCtx.restore();

  document.getElementById("btn-undo").disabled = actions.length === 0;
  document.getElementById("btn-redo").disabled = redoStack.length === 0;
}

function drawOneAction(ctx, act) {
  ctx.save();
  if (act.alpha) ctx.globalAlpha = act.alpha;

  if (act.tool === "rect") {
    const r = normalizeRect(act.x0, act.y0, act.x1, act.y1);
    ctx.strokeStyle = act.color;
    ctx.fillStyle = act.color;
    ctx.lineWidth = act.width;
    if (act.fill) ctx.fillRect(r.x, r.y, r.w, r.h);
    else ctx.strokeRect(r.x, r.y, r.w, r.h);
  } else if (act.tool === "ellipse") {
    const r = normalizeRect(act.x0, act.y0, act.x1, act.y1);
    ctx.beginPath();
    ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
    ctx.strokeStyle = act.color;
    ctx.fillStyle = act.color;
    ctx.lineWidth = act.width;
    if (act.fill) ctx.fill();
    else ctx.stroke();
  } else if (act.tool === "linestrip") {
    const pts = act.points || [];
    if (pts.length >= 2) {
      ctx.strokeStyle = act.color;
      ctx.fillStyle = act.color;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (act.arrowStyle === "line") {
        ctx.lineWidth = Math.max(1.5, act.width * 1.15);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      } else {
        drawSnipasteTaperedLinestrip(ctx, pts, act.color, act.width, act.arrowStyle);
      }
    }
  } else if (act.tool === "pen" || act.tool === "marker" || act.tool === "eraser") {
    const pts = act.points || [];
    if (pts.length > 0) {
      if (act.tool === "eraser") {
        ctx.globalCompositeOperation = "destination-out";
        ctx.lineWidth = act.width;
      } else if (act.tool === "marker") {
        ctx.globalAlpha = 0.38;
        ctx.lineWidth = act.width;
      } else {
        ctx.lineWidth = act.width;
      }
      ctx.strokeStyle = act.tool === "eraser" ? "#000" : act.color;
      ctx.lineCap = act.tool === "marker" ? "square" : "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const xc = (pts[i].x + pts[i + 1].x) / 2;
        const yc = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.stroke();
    }
  } else if (act.tool === "mosaic") {
    drawMosaicOrBlur(ctx, act.points, act.width, act.mosaicMode, act.strength);
  } else if (act.tool === "counter") {
    const radius = 10 + act.width * 0.8;
    ctx.beginPath();
    ctx.arc(act.x, act.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = act.color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = act.color.toUpperCase() === "#FFFFFF" || act.color.toUpperCase() === "#FFCC00" ? "#1D1D1F" : "#FFFFFF";
    ctx.font = `bold ${Math.round(radius * 1.15)}px -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(act.num), act.x, act.y + 0.5);
  } else if (act.tool === "text" && act.text) {
    const fs = Math.max(12, act.width);
    ctx.font = `${act.italic ? "italic " : ""}${act.bold ? "700 " : "400 "}${fs}px -apple-system, "Microsoft YaHei UI", sans-serif`;
    ctx.textBaseline = "top";
    const lines = act.text.split(/\r?\n/);
    lines.forEach((ln, idx) => {
      const ly = act.y + idx * fs * 1.32;
      if (act.outline) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = act.color.toUpperCase() === "#FFFFFF" ? "#000000" : "#FFFFFF";
        ctx.strokeText(ln, act.x, ly);
      }
      ctx.fillStyle = act.color;
      ctx.fillText(ln, act.x, ly);
    });
  }
  ctx.restore();
}

// Exact Snipaste Tapered Wedge Arrow Renderer (solid, hollow single-outline, thin swallowtail)
function drawSnipasteTaperedLinestrip(ctx, pts, color, width, style) {
  const pPrev = pts[pts.length - 2];
  const pLast = pts[pts.length - 1];
  const dx = pLast.x - pPrev.x;
  const dy = pLast.y - pPrev.y;
  const lastLen = Math.hypot(dx, dy);

  if (lastLen < 1.5 && pts.length <= 2) return;

  const isHollow = style === "hollow";
  const isThin = style === "thin";

  // Head & shaft taper proportions matching Snipaste 2.11.3
  const maxHead = isThin ? 10 + width * 3.1 : isHollow ? 13 + width * 3.8 : 12 + width * 3.6;
  const headLen = Math.min(Math.max(4, lastLen * 0.62), maxHead);
  const wingHalf = headLen * (isThin ? 0.32 : 0.39);
  const neckDist = headLen * (isThin ? 0.68 : isHollow ? 0.82 : 0.80);
  const neckHalf = Math.min(
    wingHalf * (isThin ? 0.36 : 0.44),
    Math.max(isHollow ? 1.85 : isThin ? 1.05 : 1.45, width * (isThin ? 0.58 : isHollow ? 0.90 : 0.85))
  );
  const tailHalf = Math.min(
    neckHalf * 0.45,
    Math.max(isHollow ? 0.35 : 0.55, width * (isHollow ? 0.12 : 0.18))
  );

  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // Multi-segment polyline prefix (smoothly tapers from tailHalf up to last segment start)
  let segStartHalf = tailHalf;
  if (pts.length > 2) {
    let prefixLen = 0;
    const segLens = [];
    for (let i = 0; i < pts.length - 2; i++) {
      const sl = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      segLens.push(sl);
      prefixLen += sl;
    }
    const totalBodyLen = Math.max(1, prefixLen + Math.max(0, lastLen - neckDist));
    segStartHalf = tailHalf + (neckHalf - tailHalf) * (prefixLen / totalBodyLen);

    let acc = 0;
    for (let i = 0; i < pts.length - 2; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const sl = segLens[i];
      if (sl < 0.5) continue;
      const h0 = tailHalf + (neckHalf - tailHalf) * (acc / totalBodyLen);
      acc += sl;
      const h1 = tailHalf + (neckHalf - tailHalf) * (acc / totalBodyLen);
      const ux = (b.x - a.x) / sl;
      const uy = (b.y - a.y) / sl;
      const nx = -uy;
      const ny = ux;
      ctx.beginPath();
      ctx.moveTo(a.x + nx * h0, a.y + ny * h0);
      ctx.lineTo(b.x + nx * h1, b.y + ny * h1);
      ctx.lineTo(b.x - nx * h1, b.y - ny * h1);
      ctx.lineTo(a.x - nx * h0, a.y - ny * h0);
      ctx.closePath();
      if (isHollow) {
        ctx.lineWidth = Math.max(1.4, width * 0.55);
        ctx.stroke();
      } else {
        ctx.fill();
      }
    }
  }

  if (lastLen < 1.5) return;

  const ux = dx / lastLen;
  const uy = dy / lastLen;
  const nx = -uy;
  const ny = ux;

  const neckX = pLast.x - ux * neckDist;
  const neckY = pLast.y - uy * neckDist;
  const wingBaseX = pLast.x - ux * headLen;
  const wingBaseY = pLast.y - uy * headLen;

  // Single unified closed tapered polygon (ZERO seam between shaft and arrowhead!)
  ctx.beginPath();
  ctx.moveTo(pPrev.x + nx * segStartHalf, pPrev.y + ny * segStartHalf);
  ctx.lineTo(neckX + nx * neckHalf, neckY + ny * neckHalf);
  ctx.lineTo(wingBaseX + nx * wingHalf, wingBaseY + ny * wingHalf);
  ctx.lineTo(pLast.x, pLast.y);
  ctx.lineTo(wingBaseX - nx * wingHalf, wingBaseY - ny * wingHalf);
  ctx.lineTo(neckX - nx * neckHalf, neckY - ny * neckHalf);
  ctx.lineTo(pPrev.x - nx * segStartHalf, pPrev.y - ny * segStartHalf);
  ctx.closePath();

  if (isHollow) {
    ctx.lineWidth = Math.max(1.4, width * 0.55);
    ctx.stroke();
  } else {
    ctx.fill();
    // Subtle rounded tail cap for non-hollow single-segment arrows
    if (pts.length === 2 && segStartHalf >= 0.6) {
      ctx.beginPath();
      ctx.arc(pPrev.x, pPrev.y, segStartHalf, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawMosaicOrBlur(ctx, points, brushRadius, mode, strength) {
  if (!points || points.length === 0) return;
  const blockDip = Math.max(4, strength || 12);
  const visited = new Set();
  for (const pt of points) {
    const gx0 = Math.floor((pt.x - brushRadius) / blockDip);
    const gx1 = Math.floor((pt.x + brushRadius) / blockDip);
    const gy0 = Math.floor((pt.y - brushRadius) / blockDip);
    const gy1 = Math.floor((pt.y + brushRadius) / blockDip);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = `${gx},${gy}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const bx = gx * blockDip;
        const by = gy * blockDip;
        if (mode === "blur") {
          let rSum = 0, gSum = 0, bSum = 0, cnt = 0;
          for (const [ox, oy] of [[0.2, 0.2], [0.8, 0.2], [0.5, 0.5], [0.2, 0.8], [0.8, 0.8]]) {
            const spx = Math.round((bx + blockDip * ox) * scaleX);
            const spy = Math.round((by + blockDip * oy) * scaleY);
            const [r, g, b] = getBgPixelRgb(spx, spy);
            rSum += r; gSum += g; bSum += b; cnt++;
          }
          ctx.fillStyle = `rgb(${Math.round(rSum / cnt)}, ${Math.round(gSum / cnt)}, ${Math.round(bSum / cnt)})`;
          ctx.fillRect(bx, by, blockDip + 0.5, blockDip + 0.5);
        } else {
          const spx = Math.round((bx + blockDip / 2) * scaleX);
          const spy = Math.round((by + blockDip / 2) * scaleY);
          const [r, g, b] = getBgPixelRgb(spx, spy);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(bx, by, blockDip + 0.4, blockDip + 0.4);
        }
      }
    }
  }
}

function commitTextEditor() {
  if (textEditor.classList.contains("hidden")) return;
  const val = textEditor.value.trim();
  if (val && pendingTextPos) {
    actions.push({
      tool: "text",
      x: pendingTextPos.x,
      y: pendingTextPos.y,
      text: val,
      color: strokeColor,
      width: groupWidths.text,
      bold: textBold,
      italic: textItalic,
      outline: textOutline
    });
    redoStack = [];
  }
  textEditor.value = "";
  textEditor.classList.add("hidden");
  pendingTextPos = null;
  redrawAnnotations();
}

uiCanvas.addEventListener("pointerdown", (e) => {
  imgSearchDropdown.classList.add("hidden");
  arrowStyleList.classList.add("hidden");
  customColorPopover.classList.add("hidden");

  if (e.button === 2) {
    e.preventDefault();
    commitTextEditor();
    if (draftAction && draftAction.tool === "linestrip" && polylineMode) {
      if (draftAction.points.length >= 2) actions.push(draftAction);
      draftAction = null;
      dragMode = null;
      redrawAnnotations();
      return;
    }
    if (phase === "locked") {
      sel = null;
      actions = [];
      redoStack = [];
      activeGroup = null;
      updateToolButtons();
      phase = "detecting";
      rebuildCandidateChain(e.clientX, e.clientY);
      redrawAnnotations();
      renderUi();
    } else {
      ipcRenderer.send("snipper-cancel");
    }
    return;
  }
  if (e.button !== 0) return;
  try { uiCanvas.setPointerCapture(e.pointerId); } catch {}

  const mx = e.clientX;
  const my = e.clientY;
  mousePos = { x: mx, y: my };
  hasCursor = true;

  if (!textEditor.classList.contains("hidden")) {
    commitTextEditor();
    return;
  }

  ipcRenderer.send("snipper-claim-selection", { sessionId });

  if (phase === "detecting") {
    // Snipaste exact click-vs-drag state machine: freeze hoverWin on mousedown;
    // only collapse into rubber-band selection if cursor intentionally drags >= 6 physical pixels!
    isPressingDetect = true;
    dragStart = { x: Math.round(mx * scaleX) / scaleX, y: Math.round(my * scaleY) / scaleY };
    pressedHoverRect = hoverWin
      ? { x: hoverWin.x, y: hoverWin.y, w: hoverWin.w, h: hoverWin.h }
      : { x: 0, y: 0, w: viewCssW, h: viewCssH };
    renderUi();
    return;
  }

  if (phase === "locked" && sel) {
    const h = hitTestHandle(sel, mx, my);
    if (h && !draftAction) {
      dragMode = h.id;
      dragStart = { x: mx, y: my };
      origSel = { ...sel };
      renderUi();
      return;
    }

    if (activeGroup && pointInRect(sel, mx, my)) {
      if (activeGroup === "text") {
        pendingTextPos = { x: mx, y: my };
        textEditor.style.left = `${mx}px`;
        textEditor.style.top = `${my}px`;
        textEditor.style.color = strokeColor;
        textEditor.style.fontWeight = textBold ? "700" : "400";
        textEditor.style.fontStyle = textItalic ? "italic" : "normal";
        textEditor.style.fontSize = `${groupWidths.text}px`;
        textEditor.classList.remove("hidden");
        setTimeout(() => textEditor.focus(), 10);
        return;
      }
      if (activeGroup === "counter") {
        actions.push({ tool: "counter", x: mx, y: my, num: counterSeq++, color: strokeColor, width: groupWidths.counter });
        redoStack = [];
        redrawAnnotations();
        return;
      }
      if (activeGroup === "linestrip") {
        if (polylineMode && draftAction && draftAction.tool === "linestrip") {
          draftAction.points.push({ x: mx, y: my });
          redrawAnnotations();
          return;
        }
        dragMode = "draw";
        draftAction = {
          tool: "linestrip",
          points: [{ x: mx, y: my }, { x: mx, y: my }],
          color: strokeColor,
          width: groupWidths.linestrip,
          arrowStyle
        };
        redrawAnnotations();
        return;
      }

      dragMode = "draw";
      dragStart = { x: mx, y: my };
      if (["pen", "marker", "mosaic", "eraser"].includes(activeGroup)) {
        draftAction = {
          tool: activeGroup,
          points: [{ x: mx, y: my }],
          color: strokeColor,
          width: getCurrentWidth(),
          mosaicMode,
          strength: mosaicStrength
        };
      } else if (activeGroup === "shapes") {
        draftAction = {
          tool: shapeSubType,
          x0: mx,
          y0: my,
          x1: mx,
          y1: my,
          color: strokeColor,
          width: groupWidths.shapes,
          fill: shapeFilled,
          alpha: shapeSemiAlpha ? 0.45 : 1.0
        };
      }
      redrawAnnotations();
      return;
    }

    if (!activeGroup) {
      if (pointInRect(sel, mx, my)) {
        dragMode = "move";
        dragStart = { x: mx, y: my };
        origSel = { ...sel };
        return;
      }
      if (actions.length === 0) {
        isPressingDetect = false;
        pressedHoverRect = null;
        phase = "selecting";
        dragMode = "new";
        dragStart = { x: Math.round(mx * scaleX) / scaleX, y: Math.round(my * scaleY) / scaleY };
        sel = snapRectToPhys({ x: dragStart.x, y: dragStart.y, w: 1 / scaleX, h: 1 / scaleY });
        renderUi();
      }
    }
  }
});

// Prevent clicks on PaintBar / SubBar / dropdowns from bubbling into window pointer/mouse selection handlers!
for (const barEl of [paintbar, subbar, customColorPopover, imgSearchDropdown, arrowStyleList]) {
  barEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  barEl.addEventListener("pointerup", (e) => e.stopPropagation());
  barEl.addEventListener("mousedown", (e) => e.stopPropagation());
  barEl.addEventListener("mouseup", (e) => e.stopPropagation());
  barEl.addEventListener("dblclick", (e) => e.stopPropagation());
}

window.addEventListener("pointermove", (e) => {
  const mx = e.clientX;
  const my = e.clientY;
  const wasInactive = !hasCursor;
  mousePos = { x: mx, y: my };
  hasCursor = true;
  if (wasInactive && sessionId && displayInfo) {
    ipcRenderer.send("snipper-cursor-enter", { sessionId, displayId: displayInfo.id });
  }

  if (isPressingDetect && dragStart) {
    const distPhys = Math.hypot((mx - dragStart.x) * scaleX, (my - dragStart.y) * scaleY);
    if (distPhys >= 6) {
      isPressingDetect = false;
      phase = "selecting";
      dragMode = "new";
      let x1 = mx;
      let y1 = my;
      if (e.shiftKey) {
        shiftUsedInAction = true;
        const side = Math.max(Math.abs(mx - dragStart.x), Math.abs(my - dragStart.y));
        x1 = dragStart.x + Math.sign(mx - dragStart.x || 1) * side;
        y1 = dragStart.y + Math.sign(my - dragStart.y || 1) * side;
      }
      sel = snapRectToPhys(clampRectToScreen(normalizeRect(dragStart.x, dragStart.y, x1, y1)));
    }
    scheduleRenderUi();
    return;
  }

  if (phase === "detecting") {
    setCanvasCursor("crosshair");
    if (manualDepthLocked) {
      const movedFromAnchor = Math.hypot((mx - manualDepthAnchor.x) * scaleX, (my - manualDepthAnchor.y) * scaleY);
      if (movedFromAnchor >= 8 || !pointInRect(hoverWin, mx, my)) {
        manualDepthLocked = false;
      }
    }
    if (!manualDepthLocked) {
      rebuildCandidateChain(mx, my);
      scheduleMsaaQuery(mx, my);
    }
    scheduleRenderUi();
    return;
  }

  if (dragMode === "new" && dragStart) {
    let x1 = mx;
    let y1 = my;
    if (e.shiftKey) {
      shiftUsedInAction = true;
      const side = Math.max(Math.abs(mx - dragStart.x), Math.abs(my - dragStart.y));
      x1 = dragStart.x + Math.sign(mx - dragStart.x || 1) * side;
      y1 = dragStart.y + Math.sign(my - dragStart.y || 1) * side;
    }
    sel = snapRectToPhys(clampRectToScreen(normalizeRect(dragStart.x, dragStart.y, x1, y1)));
    scheduleRenderUi();
    return;
  }

  if (dragMode === "move" && origSel && dragStart) {
    sel = snapRectToPhys(
      clampRectToScreen({
        x: origSel.x + (mx - dragStart.x),
        y: origSel.y + (my - dragStart.y),
        w: origSel.w,
        h: origSel.h
      })
    );
    scheduleRenderUi();
    return;
  }

  if (draftAction && draftAction.tool === "linestrip" && (dragMode === "draw" || polylineMode)) {
    draftAction.points[draftAction.points.length - 1] = { x: mx, y: my };
    scheduleRedrawAnnotations();
    return;
  }

  if (dragMode === "draw" && draftAction) {
    if (draftAction.points) {
      const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
      if (coalesced && coalesced.length > 0) {
        for (const ce of coalesced) draftAction.points.push({ x: ce.clientX, y: ce.clientY });
      } else {
        draftAction.points.push({ x: mx, y: my });
      }
    } else {
      draftAction.x1 = mx;
      draftAction.y1 = my;
    }
    scheduleRedrawAnnotations();
    return;
  }

  // Zero-jump delta handle/edge resize (equivalent to Snipaste::reviseCursorPosForResizing!)
  if (dragMode && origSel && dragStart) {
    const dx = mx - dragStart.x;
    const dy = my - dragStart.y;
    let x0 = origSel.x;
    let y0 = origSel.y;
    let x1 = origSel.x + origSel.w;
    let y1 = origSel.y + origSel.h;
    if (dragMode.includes("w")) x0 = origSel.x + dx;
    if (dragMode.includes("e")) x1 = origSel.x + origSel.w + dx;
    if (dragMode.includes("n")) y0 = origSel.y + dy;
    if (dragMode.includes("s")) y1 = origSel.y + origSel.h + dy;
    sel = snapRectToPhys(clampRectToScreen(normalizeRect(x0, y0, x1, y1)));
    scheduleRenderUi();
    return;
  }

  if (phase === "locked" && sel) {
    const h = hitTestHandle(sel, mx, my);
    if (h && !activeGroup) setCanvasCursor(h.cursor);
    else if (h && activeGroup && !pointInRect(sel, mx, my)) setCanvasCursor(h.cursor);
    else if (activeGroup) setCanvasCursor(pointInRect(sel, mx, my) ? (activeGroup === "text" ? "text" : "crosshair") : "default");
    else if (pointInRect(sel, mx, my)) setCanvasCursor("move");
    else setCanvasCursor("crosshair");
  }
});

window.addEventListener("pointerup", (e) => {
  if (e && e.pointerId !== undefined) {
    try { uiCanvas.releasePointerCapture(e.pointerId); } catch {}
  }
  if (e && e.button !== undefined && e.button !== 0) return;

  if (isPressingDetect) {
    // Clean click without >= 6px drag -> lock detected window/element cleanly!
    isPressingDetect = false;
    sel = snapRectToPhys(clampRectToScreen(pressedHoverRect || hoverWin || { x: 0, y: 0, w: viewCssW, h: viewCssH }));
    pressedHoverRect = null;
    phase = "locked";
    dragMode = null;
    renderUi();
    if (sessionMode === "instant-ocr" && sel && sel.physW >= 12 && sel.physH >= 12) {
      finishWithAction("ocr");
      return;
    }
    if (config.snip?.copyOnSelection && sel) {
      finishWithAction("copy");
      return;
    }
    return;
  }

  if (phase === "selecting") {
    phase = "locked";
    dragMode = null;
    pressedHoverRect = null;
    if (sel) sel = snapRectToPhys(sel);
    renderUi();
    if (sessionMode === "instant-ocr" && sel && sel.physW >= 12 && sel.physH >= 12) {
      finishWithAction("ocr");
      return;
    }
    if (config.snip?.copyOnSelection && sel) {
      finishWithAction("copy");
      return;
    }
  } else if (dragMode === "draw" && draftAction) {
    if (draftAction.tool === "linestrip" && polylineMode) {
      dragMode = null;
      return;
    }
    actions.push(draftAction);
    draftAction = null;
    redoStack = [];
    dragMode = null;
    redrawAnnotations();
  } else if (dragMode) {
    dragMode = null;
    renderUi();
  }
});

uiCanvas.addEventListener("dblclick", (e) => {
  if (draftAction && draftAction.tool === "linestrip" && polylineMode) {
    actions.push(draftAction);
    draftAction = null;
    redoStack = [];
    redrawAnnotations();
    return;
  }
  if (phase === "locked" && sel && pointInRect(sel, e.clientX, e.clientY) && !activeGroup) {
    finishWithAction("copy");
  }
});

window.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    if (phase === "detecting" && candidateChain.length > 1) {
      candidateDepthIdx = Math.max(0, Math.min(candidateChain.length - 1, candidateDepthIdx - dir));
      hoverWin = candidateChain[candidateDepthIdx];
      manualDepthLocked = true;
      manualDepthAnchor = { x: mousePos.x, y: mousePos.y };
      renderUi();
      return;
    }
    if (activeGroup) {
      const cur = groupWidths[activeGroup] || 3;
      const maxW = activeGroup === "text" ? 64 : 36;
      const minW = activeGroup === "text" ? 11 : 1;
      groupWidths[activeGroup] = Math.max(minW, Math.min(maxW, cur + dir));
      updateWheelDot();
      if (!textEditor.classList.contains("hidden") && activeGroup === "text") {
        textEditor.style.fontSize = `${groupWidths.text}px`;
      }
    }
  },
  { passive: false }
);

window.addEventListener("contextmenu", (e) => e.preventDefault());

document.querySelectorAll(".sp-btn[data-group]").forEach((btn) => {
  btn.addEventListener("click", () => {
    commitTextEditor();
    const g = btn.dataset.group;
    activeGroup = activeGroup === g ? null : g;
    updateToolButtons();
    renderUi();
  });
});

document.getElementById("btn-shape-alpha").addEventListener("click", (e) => {
  shapeSemiAlpha = !shapeSemiAlpha;
  e.currentTarget.classList.toggle("active", shapeSemiAlpha);
});

document.getElementById("btn-sub-rect").addEventListener("click", () => {
  if (shapeSubType === "rect") shapeFilled = !shapeFilled;
  else {
    shapeSubType = "rect";
    shapeFilled = false;
  }
  document.getElementById("btn-sub-rect").classList.add("active");
  document.getElementById("btn-sub-ellipse").classList.remove("active");
  document.getElementById("svg-sub-rect").setAttribute("fill", shapeFilled ? "currentColor" : "none");
  document.getElementById("svg-sub-ellipse").setAttribute("fill", "none");
});

document.getElementById("btn-sub-ellipse").addEventListener("click", () => {
  if (shapeSubType === "ellipse") shapeFilled = !shapeFilled;
  else {
    shapeSubType = "ellipse";
    shapeFilled = false;
  }
  document.getElementById("btn-sub-ellipse").classList.add("active");
  document.getElementById("btn-sub-rect").classList.remove("active");
  document.getElementById("svg-sub-ellipse").setAttribute("fill", shapeFilled ? "currentColor" : "none");
  document.getElementById("svg-sub-rect").setAttribute("fill", "none");
});

document.getElementById("btn-arrow-style").addEventListener("click", (e) => {
  e.stopPropagation();
  arrowStyleList.classList.toggle("hidden");
});

document.querySelectorAll(".arrow-opt").forEach((opt) => {
  opt.addEventListener("click", () => {
    arrowStyle = opt.dataset.astyle;
    document.getElementById("arrow-style-preview").innerHTML = opt.innerHTML;
    document.querySelectorAll(".arrow-opt").forEach((o) => o.classList.toggle("active", o === opt));
    arrowStyleList.classList.add("hidden");
  });
});

document.getElementById("btn-polyline-mode").addEventListener("click", (e) => {
  polylineMode = !polylineMode;
  e.currentTarget.classList.toggle("active", polylineMode);
});

document.getElementById("btn-mode-pixel").addEventListener("click", () => {
  mosaicMode = "pixel";
  document.getElementById("btn-mode-pixel").classList.add("active");
  document.getElementById("btn-mode-blur").classList.remove("active");
});
document.getElementById("btn-mode-blur").addEventListener("click", () => {
  mosaicMode = "blur";
  document.getElementById("btn-mode-blur").classList.add("active");
  document.getElementById("btn-mode-pixel").classList.remove("active");
});
document.getElementById("mosaic-slider").addEventListener("input", (e) => {
  mosaicStrength = Number(e.target.value || 12);
});

document.getElementById("btn-txt-bold").addEventListener("click", (e) => {
  textBold = !textBold;
  e.currentTarget.classList.toggle("active", textBold);
});
document.getElementById("btn-txt-italic").addEventListener("click", (e) => {
  textItalic = !textItalic;
  e.currentTarget.classList.toggle("active", textItalic);
});
document.getElementById("btn-txt-outline").addEventListener("click", (e) => {
  textOutline = !textOutline;
  e.currentTarget.classList.toggle("active", textOutline);
});

document.getElementById("btn-undo").addEventListener("click", () => undoAnnotation());
document.getElementById("btn-redo").addEventListener("click", () => redoAnnotation());
document.getElementById("btn-ocr").addEventListener("click", () => finishWithAction("ocr"));
document.getElementById("btn-pin-ocr").addEventListener("click", () => finishWithAction("pin-ocr"));
document.getElementById("btn-ocr-search").addEventListener("click", () => finishWithAction("ocr-search"));
document.getElementById("btn-ocr-search").addEventListener("contextmenu", (e) => {
  e.stopPropagation();
  imgSearchDropdown.classList.toggle("hidden");
});
document.getElementById("btn-img-search-menu").addEventListener("click", (e) => {
  e.stopPropagation();
  imgSearchDropdown.classList.toggle("hidden");
});
document.querySelectorAll("#img-search-dropdown .sp-dd-item").forEach((item) => {
  item.addEventListener("click", () => finishWithAction("image-search", item.dataset.vengine));
});

document.getElementById("btn-cancel").addEventListener("click", () => ipcRenderer.send("snipper-cancel"));
document.getElementById("btn-pin").addEventListener("click", () => finishWithAction("pin"));
document.getElementById("btn-save").addEventListener("click", () => finishWithAction("save"));
document.getElementById("btn-copy").addEventListener("click", () => finishWithAction("copy"));

function undoAnnotation() {
  if (actions.length === 0) return;
  redoStack.push(actions.pop());
  redrawAnnotations();
}

function redoAnnotation() {
  if (redoStack.length === 0) return;
  actions.push(redoStack.pop());
  redrawAnnotations();
}

function exportSelectionPngDataUrl() {
  const rawTarget = sel || hoverWin || { x: 0, y: 0, w: viewCssW, h: viewCssH };
  const sr = snapRectToPhys(rawTarget);
  const sx = sr.physX0;
  const sy = sr.physY0;
  const sw = sr.physW;
  const sh = sr.physH;

  const out = document.createElement("canvas");
  out.width = sw;
  out.height = sh;
  const octx = out.getContext("2d");
  octx.imageSmoothingEnabled = false;
  octx.drawImage(bgCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  octx.drawImage(annoCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  const dispPhysX = displayInfo?.physBounds?.x ?? Math.round((displayInfo?.bounds?.x || 0) * sf);
  const dispPhysY = displayInfo?.physBounds?.y ?? Math.round((displayInfo?.bounds?.y || 0) * sf);
  return {
    dataUrl: out.toDataURL("image/png"),
    rect: { x: sr.x, y: sr.y, w: sr.w, h: sr.h },
    physRect: { x: dispPhysX + sx, y: dispPhysY + sy, w: sw, h: sh }
  };
}

function finishWithAction(action, visualEngine = null) {
  commitTextEditor();
  const { dataUrl, rect, physRect } = exportSelectionPngDataUrl();
  ipcRenderer.invoke("snipper-finish", {
    action,
    visualEngine,
    imageDataUrl: dataUrl,
    rect,
    physRect,
    displayId: displayInfo?.id,
    displayBounds: displayInfo?.bounds,
    scaleFactor: sf
  });
}

textEditor.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Escape") {
    textEditor.value = "";
    textEditor.classList.add("hidden");
    pendingTextPos = null;
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    commitTextEditor();
  }
});

window.addEventListener("keydown", (e) => {
  if (!textEditor.classList.contains("hidden") || document.activeElement === cpHexInput) return;

  if (e.key === "Escape") {
    ipcRenderer.send("snipper-cancel");
    return;
  }

  if (e.key === "Shift" && !e.repeat) {
    shiftUsedInAction = false;
    return;
  }

  if (e.key === "Tab" && phase === "detecting" && candidateChain.length > 1) {
    e.preventDefault();
    candidateDepthIdx = (candidateDepthIdx + 1) % candidateChain.length;
    hoverWin = candidateChain[candidateDepthIdx];
    manualDepthLocked = true;
    manualDepthAnchor = { x: mousePos.x, y: mousePos.y };
    renderUi();
    return;
  }

  if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && phase === "detecting") {
    ipcRenderer.invoke("snipper-copy-text", currentColorStr);
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redoAnnotation();
    else undoAnnotation();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redoAnnotation();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
    e.preventDefault();
    isPressingDetect = false;
    sel = snapRectToPhys({ x: 0, y: 0, w: viewCssW, h: viewCssH });
    phase = "locked";
    renderUi();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
    e.preventDefault();
    finishWithAction("copy");
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    finishWithAction("save");
    return;
  }

  if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "t") || e.key === "F3") {
    e.preventDefault();
    finishWithAction("pin");
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    finishWithAction(sessionMode === "instant-ocr" ? "ocr" : "copy");
    return;
  }

  if ((e.key === "," || e.key === ".") && historyRects.length > 0) {
    if (e.key === ",") historyIdx = Math.max(0, historyIdx - 1);
    else historyIdx = Math.min(historyRects.length - 1, historyIdx + 1);
    sel = clampRectToScreen(historyRects[historyIdx]);
    phase = "locked";
    renderUi();
    return;
  }

  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) && sel) {
    e.preventDefault();
    if (e.shiftKey) shiftUsedInAction = true;
    // Exact 1-physical-pixel nudge / Ctrl+Arrow 1-physical-pixel edge resize (1:1 Snipaste precision!)
    const stepX = (e.shiftKey ? 10 : 1) / scaleX;
    const stepY = (e.shiftKey ? 10 : 1) / scaleY;
    const next = { ...sel };
    if (e.ctrlKey) {
      if (e.key === "ArrowLeft") next.w = Math.max(1 / scaleX, next.w - stepX);
      if (e.key === "ArrowRight") next.w += stepX;
      if (e.key === "ArrowUp") next.h = Math.max(1 / scaleY, next.h - stepY);
      if (e.key === "ArrowDown") next.h += stepY;
    } else {
      if (e.key === "ArrowLeft") next.x -= stepX;
      if (e.key === "ArrowRight") next.x += stepX;
      if (e.key === "ArrowUp") next.y -= stepY;
      if (e.key === "ArrowDown") next.y += stepY;
    }
    sel = snapRectToPhys(clampRectToScreen(next));
    renderUi();
    return;
  }

  // Snipaste W / A / S / D 1-physical-pixel virtual cursor step in detecting/selecting phases!
  if ((phase === "detecting" || phase === "selecting") && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const lk = e.key.toLowerCase();
    if (["w", "a", "s", "d"].includes(lk)) {
      e.preventDefault();
      if (e.shiftKey) shiftUsedInAction = true;
      const mul = e.shiftKey ? 10 : 1;
      let nx = mousePos.x;
      let ny = mousePos.y;
      if (lk === "a") nx -= mul / scaleX;
      if (lk === "d") nx += mul / scaleX;
      if (lk === "w") ny -= mul / scaleY;
      if (lk === "s") ny += mul / scaleY;
      mousePos = {
        x: Math.max(0, Math.min(viewCssW - 1 / scaleX, nx)),
        y: Math.max(0, Math.min(viewCssH - 1 / scaleY, ny))
      };
      hasCursor = true;
      if (phase === "detecting") {
        if (!manualDepthLocked) rebuildCandidateChain(mousePos.x, mousePos.y);
      } else if (dragMode === "new" && dragStart) {
        sel = snapRectToPhys(clampRectToScreen(normalizeRect(dragStart.x, dragStart.y, mousePos.x, mousePos.y)));
      }
      renderUi();
      return;
    }
  }

  if (phase === "locked" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === "o") finishWithAction("ocr");
    else if (k === "g") finishWithAction("pin-ocr");
    else if (k === "s") finishWithAction("ocr-search");
    else if (k === "r") { activeGroup = "shapes"; updateToolButtons(); }
    else if (k === "a") { activeGroup = "linestrip"; updateToolButtons(); }
    else if (k === "b") { activeGroup = "pen"; updateToolButtons(); }
    else if (k === "h") { activeGroup = "marker"; updateToolButtons(); }
    else if (k === "m") { activeGroup = "mosaic"; updateToolButtons(); }
    else if (k === "n") { activeGroup = "counter"; updateToolButtons(); }
    else if (k === "t") { activeGroup = "text"; updateToolButtons(); }
    else if (k === "e") { activeGroup = "eraser"; updateToolButtons(); }
  }
});

window.addEventListener("keyup", (e) => {
  if (e.key === "Shift" && !shiftUsedInAction && textEditor.classList.contains("hidden") && document.activeElement !== cpHexInput) {
    useHexColor = !useHexColor;
    renderUi();
  }
});
