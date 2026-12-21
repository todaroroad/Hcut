"use strict";

const fs = require("fs");
const { ipcRenderer } = require("electron");
const {
  CounterSequenceState,
  sanitizeCounterLabel,
  parsePositiveCounterInt
} = require("../counter-logic");

const bgCanvas = document.getElementById("bg-canvas");
const annoCanvas = document.getElementById("anno-canvas");
const uiCanvas = document.getElementById("ui-canvas");
const magHudCanvas = document.getElementById("mag-hud-canvas");
// Hardware-accelerated GPU 2D context (NO willReadFrequently CPU software fallback!)
const bgCtx = bgCanvas.getContext("2d");
const annoCtx = annoCanvas.getContext("2d");
const uiCtx = uiCanvas.getContext("2d");
const magHudCtx = magHudCanvas.getContext("2d");

// Dedicated 15x11 RAM->GPU micro-patch buffer for 0.002ms Magnifier updates (avoids binding 20MB bgCanvas texture every frame!)
const MAG_CARD_W = 138;
const MAG_PATCH_H = 96;
const MAG_STATS_H = 48;
const MAG_CARD_H = MAG_PATCH_H + MAG_STATS_H;
const MAG_HUD_PAD = 4;
const MAG_HUD_CSS_W = MAG_CARD_W + MAG_HUD_PAD * 2;
const MAG_HUD_CSS_H = MAG_CARD_H + MAG_HUD_PAD * 2;
const magPatchCanvas = document.createElement("canvas");
magPatchCanvas.width = 15;
magPatchCanvas.height = 11;
const magPatchCtx = magPatchCanvas.getContext("2d");
const magPatchImgData = magPatchCtx.createImageData(15, 11);

const sizeBadge = document.getElementById("size-badge");
const magnifier = document.getElementById("magnifier");
const magCanvas = document.getElementById("mag-canvas");
const magCtx = magCanvas.getContext("2d");
const magSize = document.getElementById("mag-size");
const magSwatch = document.getElementById("mag-swatch");
const magColor = document.getElementById("mag-color");

const paintbar = document.getElementById("paintbar");
const subbar = document.getElementById("subbar");
const snipToast = document.getElementById("snip-toast");
const btnPresetThin = document.getElementById("btn-preset-thin");
const btnPresetThick = document.getElementById("btn-preset-thick");
const lblPresetThin = document.getElementById("lbl-preset-thin");
const lblPresetThick = document.getElementById("lbl-preset-thick");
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
const counterInlineEditor = document.getElementById("counter-inline-editor");
const counterGhostPreview = document.getElementById("counter-ghost-preview");
const btnCounterDec = document.getElementById("btn-counter-dec");
const btnCounterInc = document.getElementById("btn-counter-inc");
const inputCounterNext = document.getElementById("input-counter-next");
const btnCounterReset = document.getElementById("btn-counter-reset");
const btnCounterLock = document.getElementById("btn-counter-lock");
const svgCounterLockShackle = document.getElementById("svg-counter-lock-shackle");
const btnCounterPerColor = document.getElementById("btn-counter-per-color");
const imgSearchDropdown = document.getElementById("img-search-dropdown");
const arrowStyleList = document.getElementById("arrow-style-list");

const scrollPanel = document.getElementById("scroll-panel");
const scrollStatusPill = document.getElementById("scroll-status-pill");
const scrollStatusText = document.getElementById("scroll-status-text");
const scrollMetrics = document.getElementById("scroll-metrics");
const scrollDirHint = document.getElementById("scroll-dir-hint");
const scrollThumbWrap = document.getElementById("scroll-thumb-wrap");
const scrollThumbImg = document.getElementById("scroll-thumb-img");
const scrollTallHint = document.getElementById("scroll-tall-hint");
const scrollRecActions = document.getElementById("scroll-rec-actions");
const btnScrollReanchor = document.getElementById("btn-scroll-reanchor");

const scrollTrimModal = document.getElementById("scroll-trim-modal");
const trimDimBadge = document.getElementById("trim-dim-badge");
const btnTrimJumpTop = document.getElementById("btn-trim-jump-top");
const btnTrimJumpBot = document.getElementById("btn-trim-jump-bot");
const btnTrimReset = document.getElementById("btn-trim-reset");
const trimMainScroll = document.getElementById("trim-main-scroll");
const trimCanvasStage = document.getElementById("trim-canvas-stage");
const trimMainImg = document.getElementById("trim-main-img");
const trimShadeTop = document.getElementById("trim-shade-top");
const trimShadeBot = document.getElementById("trim-shade-bot");
const trimActiveFrame = document.getElementById("trim-active-frame");
const trimHandleTop = document.getElementById("trim-handle-top");
const trimHandleBot = document.getElementById("trim-handle-bot");
const trimLblTop = document.getElementById("trim-lbl-top");
const trimLblBot = document.getElementById("trim-lbl-bot");
const trimRailTrack = document.getElementById("trim-rail-track");
const trimRailBox = document.getElementById("trim-rail-box");
const trimRailImg = document.getElementById("trim-rail-img");
const railShadeTop = document.getElementById("rail-shade-top");
const railShadeBot = document.getElementById("rail-shade-bot");
const railActiveFrame = document.getElementById("rail-active-frame");
const railViewportBox = document.getElementById("rail-viewport-box");
const railHandleTop = document.getElementById("rail-handle-top");
const railHandleBot = document.getElementById("rail-handle-bot");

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
let lastPointerMoveTs = 0;
let detectChainDirty = false;
let uiRafId = 0;
let annoRafId = 0;
let lastAppliedCursor = "crosshair";
let currentLayerDepth = 1;
let toastTimer = null;
let idleMemoryTimer = null;
let scrollBusy = false;
let scrollUiState = null;
let scrollPanelHovering = false;
let lastSentScrollPanelRectKey = "";
let lastScrollPanelPhysRect = null;
let snipQuality = "high";
const SNIP_QUALITY_LABELS = {
  low: "低 · 300 DPI 轻巧 JPG",
  medium: "中 · 300 DPI 高清 JPG",
  high: "高 · 原画质无损 PNG"
};

function normalizeSnipQuality(val) {
  const s = String(val || "").toLowerCase();
  return s === "low" || s === "medium" || s === "high" ? s : "high";
}

function updateScrollSaveButtonLabel() {
  const lblEl = document.getElementById("btn-scroll-save-lbl");
  if (!lblEl) return;
  const keptH = trimState.fullPhysH > 0 ? Math.max(0, trimState.cropBottomPhys - trimState.cropTopPhys) : 0;
  const useJpg = (snipQuality === "low" || snipQuality === "medium") && !(keptH > 16000);
  lblEl.textContent = useJpg ? "保存 JPG (Ctrl+S)" : "保存 PNG (Ctrl+S)";
}

function syncSnipQualityUi(val) {
  snipQuality = normalizeSnipQuality(val);
  document.querySelectorAll(".sp-q-btn[data-quality]").forEach((btn) => {
    const active = btn.dataset.quality === snipQuality;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
    btn.tabIndex = active ? 0 : -1;
  });
  updateScrollSaveButtonLabel();
}

let trimFrameRaf = 0;
const trimState = {
  fullPhysW: 0,
  fullPhysH: 0,
  cropTopPhys: 0,
  cropBottomPhys: 0,
  mainCssW: 0,
  mainCssH: 0,
  railCssW: 0,
  railCssH: 0,
  scrollClientH: 0,
  scrollMaxTop: 0,
  dragging: null,
  dragPointerId: null,
  dragCaptureEl: null,
  dragStartClientY: 0,
  dragMoved: false,
  dragGrabOffsetCss: 0,
  pendingClientY: null,
  lastClientY: 0,
  lastAutoScrollTs: 0,
  dirtyScroll: false,
  programmaticScrollTop: null,
  dragStageTopAtScroll0: 0,
  dragScrollRect: null,
  dragRailRect: null,
  lastRenderedCropTop: -1,
  lastRenderedCropBot: -1,
  lastRenderedMainH: -1,
  lastRenderedRailH: -1,
  lastRailVpTop: -1,
  lastRailVpH: -1,
  lastTopLbl: "",
  lastBotLbl: "",
  lastDimText: "",
  lastResetDisabled: null,
  lastTallHidden: null,
  perfVisualUpdateCount: 0
};

function endTrimDrag({ commitPending = false, finalClientY = null } = {}) {
  if (trimFrameRaf) {
    cancelAnimationFrame(trimFrameRaf);
    trimFrameRaf = 0;
  }
  if (commitPending && trimState.dragging && trimState.fullPhysH > 0) {
    const commitY = typeof finalClientY === "number" ? finalClientY : trimState.pendingClientY;
    trimState.pendingClientY = null;
    if (
      commitY !== null &&
      (trimState.dragging === "rail-pan" ||
        trimState.dragMoved ||
        Math.abs(commitY - trimState.dragStartClientY) >= 1)
    ) {
      const scrollTopNow = trimMainScroll ? trimMainScroll.scrollTop : 0;
      const res = computeTrimCropAtY(trimState.dragging, commitY, scrollTopNow);
      trimState.cropTopPhys = res.nextTop;
      trimState.cropBottomPhys = res.nextBot;
      if (res.nextScrollTop !== null && trimMainScroll && res.nextScrollTop !== scrollTopNow) {
        trimState.programmaticScrollTop = res.nextScrollTop;
        trimMainScroll.scrollTop = res.nextScrollTop;
        updateRailViewportIndicator(res.nextScrollTop);
      }
      updateTrimModalVisuals({ syncRailViewport: false });
    }
  }
  if (trimState.dragCaptureEl && trimState.dragPointerId !== null) {
    try {
      trimState.dragCaptureEl.releasePointerCapture(trimState.dragPointerId);
    } catch {}
  }
  trimState.dragging = null;
  trimState.dragPointerId = null;
  trimState.dragCaptureEl = null;
  trimState.dragStartClientY = 0;
  trimState.dragMoved = false;
  trimState.dragGrabOffsetCss = 0;
  trimState.pendingClientY = null;
  trimState.lastAutoScrollTs = 0;
  trimState.dirtyScroll = false;
  trimState.dragScrollRect = null;
  trimState.dragRailRect = null;
  trimHandleTop?.classList.remove("dragging");
  trimHandleBot?.classList.remove("dragging");
  railHandleTop?.classList.remove("dragging");
  railHandleBot?.classList.remove("dragging");
}

function resetScrollUiAndTrimState() {
  endTrimDrag({ commitPending: false });
  scrollBusy = false;
  scrollUiState = null;
  scrollPanelHovering = false;
  lastSentScrollPanelRectKey = "";
  lastScrollPanelPhysRect = null;
  trimState.fullPhysW = 0;
  trimState.fullPhysH = 0;
  trimState.cropTopPhys = 0;
  trimState.cropBottomPhys = 0;
  trimState.scrollClientH = 0;
  trimState.scrollMaxTop = 0;
  trimState.programmaticScrollTop = null;
  trimState.lastRenderedCropTop = -1;
  trimState.lastRenderedCropBot = -1;
  trimState.lastRenderedMainH = -1;
  trimState.lastRenderedRailH = -1;
  trimState.lastRailVpTop = -1;
  trimState.lastRailVpH = -1;
  trimState.lastTopLbl = "";
  trimState.lastBotLbl = "";
  trimState.lastDimText = "";
  trimState.lastResetDisabled = null;
  trimState.lastTallHidden = null;
  trimState.perfVisualUpdateCount = 0;
  if (scrollPanel) scrollPanel.classList.add("hidden");
  if (btnScrollReanchor) btnScrollReanchor.classList.add("hidden");
  if (scrollTrimModal) scrollTrimModal.classList.add("hidden");
  if (scrollThumbImg) scrollThumbImg.removeAttribute("src");
  if (trimMainImg) trimMainImg.removeAttribute("src");
  if (trimRailImg) trimRailImg.removeAttribute("src");
}

// Dirty-state memoization keys (eliminates 5-Megapixel full-screen uiCanvas redraws & PaintBar offsetWidth reflows!)
let lastRenderedUiMaskKey = "";
let lastMagSampleKey = "";
let lastMagTransformKey = "";
let lastPaintBarLayoutKey = "";
let cachedPaintbarW = 0;
let cachedSubbarW = 0;
let cachedSubbarGroup = null;
const perfStats = { uiMaskRedraws: 0, magHudRedraws: 0, msaaQueriesSent: 0 };

const BROWSER_SURFACE_CLASSES = new Set([
  "Chrome_WidgetWin_1",
  "Chrome_WidgetWin_0",
  "Chrome_RenderWidgetHostHWND",
  "Intermediate D3D Window",
  "MozillaWindowClass",
  "MozillaCompositorWindowClass",
  "CefBrowserWindow"
]);

// O(1) Offscreen Static Annotation Cache + Real GPU Gaussian Blur Caches + LIFO Nested Session Stack
const committedAnnoCanvas = document.createElement("canvas");
const committedAnnoCtx = committedAnnoCanvas.getContext("2d");
let committedDirty = true;
let blurCacheCanvas = null;
let blurCacheRadius = 0;
let blurMaskCanvas = null;
let rendererSessionStack = [];

function showSnipToast(msg, durationMs = 1350) {
  if (!snipToast || !msg) return;
  snipToast.textContent = msg;
  snipToast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastTimer = null;
    snipToast.classList.add("hidden");
  }, durationMs);
}

function clearRendererSessionStack() {
  for (const s of rendererSessionStack) {
    if (s && s.bgSnapshot) {
      s.bgSnapshot.width = 1;
      s.bgSnapshot.height = 1;
      s.bgSnapshot = null;
    }
  }
  rendererSessionStack = [];
}

function invalidateCommittedAnno() {
  committedDirty = true;
}

function invalidateBlurCache() {
  blurCacheCanvas = null;
  blurCacheRadius = 0;
}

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

// Calibrated 2-preset Fine / Bold ratios per tool (~1 : 2.5 visual balance)
const TOOL_WIDTH_PRESETS = {
  shapes:    { thin: 2,   thick: 5,   thinLabel: "细框", thickLabel: "粗框" },
  pen:       { thin: 2.5, thick: 6.5, thinLabel: "细笔", thickLabel: "粗笔" },
  linestrip: { thin: 2.5, thick: 5.5, thinLabel: "细",   thickLabel: "粗" },
  marker:    { thin: 10,  thick: 20,  thinLabel: "细笔", thickLabel: "粗笔" },
  mosaic:    { thin: 12,  thick: 26,  thinLabel: "细",   thickLabel: "粗", thinStrength: 8, thickStrength: 16 },
  text:      { thin: 16,  thick: 26,  thinLabel: "小字", thickLabel: "大字" },
  counter:   { thin: 3,   thick: 6.5, thinLabel: "小",   thickLabel: "大" },
  eraser:    { thin: 12,  thick: 28,  thinLabel: "细",   thickLabel: "粗" }
};

const groupPresetMode = {
  shapes: "thin",
  linestrip: "thin",
  pen: "thin",
  marker: "thin",
  mosaic: "thin",
  text: "thin",
  counter: "thin",
  eraser: "thin"
};

const groupWidths = {
  shapes: TOOL_WIDTH_PRESETS.shapes.thin,
  linestrip: TOOL_WIDTH_PRESETS.linestrip.thin,
  pen: TOOL_WIDTH_PRESETS.pen.thin,
  marker: TOOL_WIDTH_PRESETS.marker.thin,
  mosaic: TOOL_WIDTH_PRESETS.mosaic.thin,
  text: TOOL_WIDTH_PRESETS.text.thin,
  counter: TOOL_WIDTH_PRESETS.counter.thin,
  eraser: TOOL_WIDTH_PRESETS.eraser.thin
};
let strokeColor = "#FF3B30";
const counterState = new CounterSequenceState({ perColor: false, locked: false, color: strokeColor });
let counterAltHeld = false;
let editingCounterIdx = -1;
let lastCounterStampMeta = null;
let actions = [];
let undoStack = [];
let redoStack = [];
let draftAction = null;
let pendingTextPos = null;
let selectedActionIdx = -1;
let dragActionOrig = null;
let dragActionBounds0 = null;
let dragActionMoved = false;
let editingTextIdx = -1;

function getCounterTextColor(hex) {
  const clean = String(hex || "#FF3B30").toUpperCase();
  return clean === "#FFFFFF" || clean === "#FFCC00" || clean === "#F5E6B3" || clean === "#FFD56B" || clean === "#D1D1D6"
    ? "#1D1D1F"
    : "#FFFFFF";
}

function getCounterFontPx(radius, label) {
  const len = String(label ?? "1").length;
  const scale = len >= 3 ? 0.78 : len === 2 ? 0.94 : 1.15;
  return Math.max(9, Math.round(radius * scale));
}

function syncCounterSubbarUi() {
  if (inputCounterNext && document.activeElement !== inputCounterNext) {
    inputCounterNext.value = String(counterState.nextNum);
  }
  if (btnCounterLock) {
    btnCounterLock.classList.toggle("active", counterState.locked);
    btnCounterLock.setAttribute("aria-pressed", counterState.locked ? "true" : "false");
  }
  if (svgCounterLockShackle) {
    svgCounterLockShackle.setAttribute(
      "d",
      counterState.locked ? "M5.5 7.2V5.2a2.5 2.5 0 015 0v2" : "M5.5 7.2V5.1a2.5 2.5 0 014.8-.9"
    );
  }
  if (btnCounterPerColor) {
    btnCounterPerColor.classList.toggle("active", counterState.perColor);
    btnCounterPerColor.setAttribute("aria-pressed", counterState.perColor ? "true" : "false");
  }
  updateCounterGhostPreview();
}

function hideCounterGhostPreview() {
  if (counterGhostPreview && !counterGhostPreview.classList.contains("hidden")) {
    counterGhostPreview.classList.add("hidden");
  }
}

function updateCounterGhostPreview() {
  if (!counterGhostPreview) return;
  const showGhost =
    phase === "locked" &&
    activeGroup === "counter" &&
    sel &&
    hasCursor &&
    !dragMode &&
    editingCounterIdx < 0 &&
    textEditor.classList.contains("hidden") &&
    (!counterInlineEditor || counterInlineEditor.classList.contains("hidden")) &&
    customColorPopover.classList.contains("hidden") &&
    pointInRect(sel, mousePos.x, mousePos.y, 4);

  if (!showGhost) {
    hideCounterGhostPreview();
    return;
  }

  const radius = 10 + (groupWidths.counter || 3) * 0.8;
  const pt = clampPointToSelection(mousePos.x, mousePos.y, radius + 1.5);
  const label = counterState.getPreviewLabel({ altKey: counterAltHeld });
  const diameter = Math.round(radius * 2);
  const x = Math.round((pt.x - radius) * 10) / 10;
  const y = Math.round((pt.y - radius) * 10) / 10;

  counterGhostPreview.textContent = String(label);
  counterGhostPreview.style.width = `${diameter}px`;
  counterGhostPreview.style.height = `${diameter}px`;
  counterGhostPreview.style.background = strokeColor;
  counterGhostPreview.style.color = getCounterTextColor(strokeColor);
  counterGhostPreview.style.fontSize = `${getCounterFontPx(radius, label)}px`;
  counterGhostPreview.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  counterGhostPreview.classList.remove("hidden");
}

function openCounterInlineEditor(idx) {
  if (!counterInlineEditor || idx < 0 || idx >= actions.length) return;
  const act = actions[idx];
  if (!act || act.tool !== "counter") return;
  commitTextEditor();
  editingCounterIdx = idx;
  selectedActionIdx = -1;
  hideCounterGhostPreview();

  const radius = Math.max(13, 10 + (act.width || 3) * 0.8);
  const diameter = Math.round(radius * 2 + 4);
  counterInlineEditor.value = String(act.num ?? "1");
  counterInlineEditor.style.width = `${diameter}px`;
  counterInlineEditor.style.height = `${diameter}px`;
  counterInlineEditor.style.left = `${Math.round(act.x - diameter / 2)}px`;
  counterInlineEditor.style.top = `${Math.round(act.y - diameter / 2)}px`;
  counterInlineEditor.style.background = act.color || strokeColor;
  counterInlineEditor.style.color = getCounterTextColor(act.color || strokeColor);
  counterInlineEditor.style.fontSize = `${getCounterFontPx(radius, act.num)}px`;
  counterInlineEditor.classList.remove("hidden");
  renderUi();
  setTimeout(() => {
    if (!counterInlineEditor.classList.contains("hidden")) {
      counterInlineEditor.focus();
      counterInlineEditor.select();
    }
  }, 10);
}

function commitCounterInlineEditor({ cancel = false } = {}) {
  if (!counterInlineEditor || counterInlineEditor.classList.contains("hidden")) {
    editingCounterIdx = -1;
    return;
  }
  const idx = editingCounterIdx;
  const raw = counterInlineEditor.value;
  editingCounterIdx = -1;
  counterInlineEditor.value = "";
  counterInlineEditor.classList.add("hidden");

  if (!cancel && idx >= 0 && idx < actions.length && actions[idx]?.tool === "counter") {
    const cleaned = sanitizeCounterLabel(raw);
    if (cleaned !== null && String(cleaned) !== String(actions[idx].num)) {
      pushUndoSnapshot();
      actions[idx] = { ...actions[idx], num: cleaned };
      counterState.syncAfterActionsChanged(actions, strokeColor);
      invalidateCommittedAnno();
      syncCounterSubbarUi();
    }
  }
  redrawAnnotations();
  renderUi();
  updateCounterGhostPreview();
}

function cloneActionItem(a) {
  return a && a.points ? { ...a, points: a.points.map((p) => ({ ...p })) } : { ...a };
}

function cloneActionsList(list) {
  return (list || []).map(cloneActionItem);
}

function pushUndoSnapshot() {
  undoStack.push(cloneActionsList(actions));
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
}

function applyToolPreset(group, mode, persist = false) {
  const spec = TOOL_WIDTH_PRESETS[group];
  if (!spec) return;
  const normalized = mode === "thick" ? "thick" : "thin";
  groupPresetMode[group] = normalized;
  groupWidths[group] = spec[normalized];
  if (group === "mosaic") {
    mosaicStrength = normalized === "thick" ? spec.thickStrength : spec.thinStrength;
    const slider = document.getElementById("mosaic-slider");
    if (slider) slider.value = String(mosaicStrength);
  }
  if (group === "text" && !textEditor.classList.contains("hidden")) {
    textEditor.style.fontSize = `${groupWidths.text}px`;
  }
  if (group === "counter") {
    updateCounterGhostPreview();
  }
  updatePresetButtons();
  if (persist) {
    ipcRenderer.send("snipper-save-tool-presets", { [group]: normalized });
  }
}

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
  counterState.onColorChange(clean, actions);
  syncCounterSubbarUi();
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
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  document.body.classList.remove("snip-active", "snip-scrolling");
  resetScrollUiAndTrimState();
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
  undoStack = [];
  redoStack = [];
  draftAction = null;
  selectedActionIdx = -1;
  dragActionOrig = null;
  dragActionBounds0 = null;
  dragActionMoved = false;
  editingTextIdx = -1;
  editingCounterIdx = -1;
  lastCounterStampMeta = null;
  counterAltHeld = false;
  counterState.reset({ color: strokeColor });
  counterState.setLocked(false);
  clearRendererSessionStack();
  currentLayerDepth = 1;
  hasCursor = false;
  latestAccRect = null;
  cachedBgData = null;
  hasDirectSlotPixels = false;
  invalidateCommittedAnno();
  invalidateBlurCache();
  detectChainDirty = false;
  lastRenderedUiMaskKey = "";
  lastMagSampleKey = "";
  lastMagTransformKey = "";
  lastPaintBarLayoutKey = "";
  paintbar.classList.add("hidden");
  subbar.classList.add("hidden");
  customColorPopover.classList.add("hidden");
  sizeBadge.classList.add("hidden");
  magnifier.classList.add("hidden");
  magHudCanvas.classList.add("hidden");
  textEditor.classList.add("hidden");
  if (counterInlineEditor) {
    counterInlineEditor.value = "";
    counterInlineEditor.classList.add("hidden");
  }
  hideCounterGhostPreview();
  if (snipToast) snipToast.classList.add("hidden");

  // Clear all canvases to 100% transparent rgba(0,0,0,0) so DirectComposition swapchain NEVER retains a stale magnifier!
  bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
  annoCtx.clearRect(0, 0, viewCssW + 4, viewCssH + 4);
  uiCtx.clearRect(0, 0, viewCssW + 4, viewCssH + 4);
  magHudCtx.setTransform(1, 0, 0, 1, 0, 0);
  magHudCtx.clearRect(0, 0, magHudCanvas.width, magHudCanvas.height);
  try { uiCtx.getImageData(0, 0, 1, 1); } catch {}

  // Trim large idle RAM buffers after 15s of inactivity so background footprint stays minimal!
  if (idleMemoryTimer) clearTimeout(idleMemoryTimer);
  idleMemoryTimer = setTimeout(() => {
    idleMemoryTimer = null;
    if (document.body.classList.contains("snip-active")) return;
    slotBuf = null;
    cachedBgData = null;
    blurCacheCanvas = null;
    blurMaskCanvas = null;
    clearRendererSessionStack();
    committedAnnoCanvas.width = 1;
    committedAnnoCanvas.height = 1;
    committedDirty = true;
  }, 15000);
});

ipcRenderer.on("snipper-toast", (_e, { msg, durationMs }) => {
  showSnipToast(msg, durationMs || 1350);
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

function collectVisibleUiSnapRects() {
  const extras = [];
  const pushRect = (r, title, cls) => {
    if (!r || r.w < 10 || r.h < 10) return;
    extras.push({
      z: -2,
      depth: 0,
      x: Math.max(0, r.x),
      y: Math.max(0, r.y),
      w: Math.min(viewCssW, r.w),
      h: Math.min(viewCssH, r.h),
      title,
      cls
    });
  };
  for (const [el, label] of [
    [paintbar, "截屏工具栏"],
    [subbar, "画笔预设栏"],
    [customColorPopover, "自定义调色盘"]
  ]) {
    if (el && !el.classList.contains("hidden")) {
      const br = el.getBoundingClientRect();
      if (br.width >= 10 && br.height >= 10) {
        pushRect({ x: br.left, y: br.top, w: br.width, h: br.height }, label, "hcut-ui");
      }
    }
  }
  if (phase === "locked" && sel) {
    pushRect({ x: sel.x, y: sel.y, w: sel.w, h: sel.h }, "上一层选区", "hcut-parent-sel");
  }
  return extras;
}

function pushCurrentSessionToStack() {
  const bgSnapshot = document.createElement("canvas");
  bgSnapshot.width = Math.max(1, bgCanvas.width);
  bgSnapshot.height = Math.max(1, bgCanvas.height);
  const sctx = bgSnapshot.getContext("2d");
  sctx.imageSmoothingEnabled = false;
  if (bgCanvas.width > 0 && bgCanvas.height > 0) {
    sctx.drawImage(bgCanvas, 0, 0);
  }

  const textOpen = !textEditor.classList.contains("hidden");
  rendererSessionStack.push({
    sessionId,
    sessionMode,
    layerDepth: currentLayerDepth,
    displayInfo,
    localWindows: localWindows.slice(),
    historyRects: historyRects.slice(),
    historyIdx,
    phase,
    sel: sel ? { ...sel } : null,
    hoverWin: hoverWin ? { ...hoverWin } : null,
    candidateChain: candidateChain.slice(),
    candidateDepthIdx,
    manualDepthLocked,
    manualDepthAnchor: { ...manualDepthAnchor },
    actions: cloneActionsList(actions),
    undoStack: undoStack.map(cloneActionsList),
    redoStack: redoStack.map(cloneActionsList),
    selectedActionIdx,
    counterSnapshot: counterState.snapshot(),
    activeGroup,
    shapeSubType,
    shapeFilled,
    shapeSemiAlpha,
    arrowStyle,
    polylineMode,
    mosaicMode,
    mosaicStrength,
    textBold,
    textItalic,
    textOutline,
    strokeColor,
    groupWidths: { ...groupWidths },
    groupPresetMode: { ...groupPresetMode },
    useHexColor,
    textEditorState: textOpen
      ? {
          value: textEditor.value,
          left: textEditor.style.left,
          top: textEditor.style.top,
          pendingTextPos: pendingTextPos ? { ...pendingTextPos } : null
        }
      : null,
    bgSnapshot
  });
}

function syncSubbarVisualState() {
  document.getElementById("btn-shape-alpha").classList.toggle("active", shapeSemiAlpha);
  document.getElementById("btn-sub-rect").classList.toggle("active", shapeSubType === "rect");
  document.getElementById("btn-sub-ellipse").classList.toggle("active", shapeSubType === "ellipse");
  document.getElementById("svg-sub-rect").setAttribute("fill", shapeSubType === "rect" && shapeFilled ? "currentColor" : "none");
  document.getElementById("svg-sub-ellipse").setAttribute("fill", shapeSubType === "ellipse" && shapeFilled ? "currentColor" : "none");
  document.getElementById("btn-polyline-mode").classList.toggle("active", polylineMode);
  document.getElementById("btn-mode-pixel").classList.toggle("active", mosaicMode === "pixel");
  document.getElementById("btn-mode-blur").classList.toggle("active", mosaicMode === "blur");
  document.getElementById("mosaic-slider").value = String(mosaicStrength);
  document.getElementById("btn-txt-bold").classList.toggle("active", textBold);
  document.getElementById("btn-txt-italic").classList.toggle("active", textItalic);
  document.getElementById("btn-txt-outline").classList.toggle("active", textOutline);
  syncCounterSubbarUi();
  const matchingOpt = document.querySelector(`.arrow-opt[data-astyle="${arrowStyle}"]`);
  if (matchingOpt) {
    document.getElementById("arrow-style-preview").innerHTML = matchingOpt.innerHTML;
    document.querySelectorAll(".arrow-opt").forEach((o) => o.classList.toggle("active", o === matchingOpt));
  }
}

ipcRenderer.on("snipper-pop-session", (_e, payload) => {
  if (rendererSessionStack.length === 0) return;
  const saved = rendererSessionStack.pop();

  if (uiRafId) { cancelAnimationFrame(uiRafId); uiRafId = 0; }
  if (annoRafId) { cancelAnimationFrame(annoRafId); annoRafId = 0; }
  if (msaaDebounceTimer) { clearTimeout(msaaDebounceTimer); msaaDebounceTimer = null; }

  sessionId = saved.sessionId;
  sessionMode = saved.sessionMode;
  currentLayerDepth = payload?.layerDepth || saved.layerDepth || 1;
  displayInfo = saved.displayInfo || displayInfo;
  localWindows = saved.localWindows || [];
  historyRects = saved.historyRects || [];
  historyIdx = saved.historyIdx;
  phase = saved.phase;
  sel = saved.sel;
  hoverWin = saved.hoverWin;
  candidateChain = saved.candidateChain || [];
  candidateDepthIdx = saved.candidateDepthIdx || 0;
  manualDepthLocked = Boolean(saved.manualDepthLocked);
  manualDepthAnchor = saved.manualDepthAnchor || { x: -9999, y: -9999 };
  actions = saved.actions || [];
  undoStack = saved.undoStack || [];
  redoStack = saved.redoStack || [];
  selectedActionIdx = typeof saved.selectedActionIdx === "number" && saved.selectedActionIdx < actions.length ? saved.selectedActionIdx : -1;
  draftAction = null;
  dragMode = null;
  origSel = null;
  dragActionOrig = null;
  dragActionBounds0 = null;
  dragActionMoved = false;
  editingTextIdx = -1;
  editingCounterIdx = -1;
  lastCounterStampMeta = null;
  counterAltHeld = false;
  isPressingDetect = false;
  pressedHoverRect = null;
  if (saved.counterSnapshot) {
    counterState.restore(saved.counterSnapshot);
  } else {
    counterState.reset({ color: saved.strokeColor || strokeColor });
  }
  activeGroup = saved.activeGroup;
  shapeSubType = saved.shapeSubType;
  shapeFilled = saved.shapeFilled;
  shapeSemiAlpha = saved.shapeSemiAlpha;
  arrowStyle = saved.arrowStyle;
  polylineMode = saved.polylineMode;
  mosaicMode = saved.mosaicMode;
  mosaicStrength = saved.mosaicStrength;
  textBold = saved.textBold;
  textItalic = saved.textItalic;
  textOutline = saved.textOutline;
  Object.assign(groupWidths, saved.groupWidths || {});
  Object.assign(groupPresetMode, saved.groupPresetMode || {});
  useHexColor = saved.useHexColor;

  // Restore exact parent layer background pixels from GPU snapshot (never reading Layer 2's overwritten RAM BMP!)
  hasDirectSlotPixels = false;
  cachedBgData = null;
  invalidateBlurCache();
  invalidateCommittedAnno();

  if (saved.bgSnapshot) {
    bgCtx.save();
    bgCtx.setTransform(1, 0, 0, 1, 0, 0);
    bgCtx.imageSmoothingEnabled = false;
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.drawImage(saved.bgSnapshot, 0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.restore();
    saved.bgSnapshot.width = 1;
    saved.bgSnapshot.height = 1;
    saved.bgSnapshot = null;
  }

  setStrokeColor(saved.strokeColor || "#FF3B30");
  syncSubbarVisualState();

  if (saved.textEditorState) {
    textEditor.value = saved.textEditorState.value;
    textEditor.style.left = saved.textEditorState.left;
    textEditor.style.top = saved.textEditorState.top;
    textEditor.style.color = strokeColor;
    textEditor.style.fontWeight = textBold ? "700" : "400";
    textEditor.style.fontStyle = textItalic ? "italic" : "normal";
    textEditor.style.fontSize = `${groupWidths.text}px`;
    pendingTextPos = saved.textEditorState.pendingTextPos;
    textEditor.classList.remove("hidden");
  } else {
    textEditor.value = "";
    textEditor.classList.add("hidden");
    pendingTextPos = null;
  }

  customColorPopover.classList.add("hidden");
  imgSearchDropdown.classList.add("hidden");
  arrowStyleList.classList.add("hidden");
  document.body.classList.remove("snip-scrolling");
  resetScrollUiAndTrimState();

  detectChainDirty = false;
  lastRenderedUiMaskKey = "";
  lastMagSampleKey = "";
  lastMagTransformKey = "";
  lastPaintBarLayoutKey = "";
  cachedPaintbarW = 0;
  cachedSubbarW = 0;

  updateToolButtons();
  redrawAnnotations();
  renderUi(true);

  if (payload && payload.toastMsg) {
    showSnipToast(payload.toastMsg, 1400);
  }
});

ipcRenderer.on("config-updated", (_e, nextCfg) => {
  if (!nextCfg) return;
  config = nextCfg;
  syncSnipQualityUi(config.snip?.quality || "high");
});

ipcRenderer.on("snipper-prepare", async (_e, payload) => {
  if (idleMemoryTimer) { clearTimeout(idleMemoryTimer); idleMemoryTimer = null; }
  document.body.classList.remove("snip-scrolling");
  document.body.classList.add("snip-active");
  resetScrollUiAndTrimState();

  const isNestedPush = Boolean(payload.pushNested);
  const parentUiSnapRects = isNestedPush ? collectVisibleUiSnapRects() : [];

  // CRITICAL: When pushing a nested layer (Layer 2+), snapshot Layer N's GPU bgCanvas & complete live state
  // BEFORE decoding Layer N+1's newly captured WYSIWYG BMP!
  if (isNestedPush) {
    pushCurrentSessionToStack();
  } else {
    clearRendererSessionStack();
  }

  const nextDisplay = payload.display;
  const nextSf = nextDisplay.scaleFactor || 1;
  const physW = nextDisplay.physBounds?.width || Math.round(nextDisplay.bounds.width * nextSf);
  const physH = nextDisplay.physBounds?.height || Math.round(nextDisplay.bounds.height * nextSf);
  const dpr = nextSf || window.devicePixelRatio || 1;
  const exactCssW = physW / dpr;
  const exactCssH = physH / dpr;

  // 1. Decode WYSIWYG BMP into GPU ImageBitmap FIRST (while Layer N stays visibly intact on screen for zero flicker!)
  let decodedSource = null;
  let nextHasDirectSlot = false;
  if (nextDisplay.rawBmpPath && nextDisplay.rawBmpBytes >= BMP_SLOT_PIXEL_OFFSET + physW * physH * 4) {
    try {
      const byteLen = nextDisplay.rawBmpBytes;
      if (slotPath !== nextDisplay.rawBmpPath || slotFd < 0) {
        if (slotFd >= 0) {
          try { fs.closeSync(slotFd); } catch {}
        }
        slotFd = fs.openSync(nextDisplay.rawBmpPath, "r");
        slotPath = nextDisplay.rawBmpPath;
      }
      if (!slotBuf || slotBuf.length < byteLen) {
        slotBuf = Buffer.allocUnsafe(byteLen);
      }
      fs.readSync(slotFd, slotBuf, 0, byteLen, 0);
      const bmpView = slotBuf.subarray(0, byteLen);
      decodedSource = await createImageBitmap(new Blob([bmpView], { type: "image/bmp" }));
      nextHasDirectSlot = true;
    } catch {
      decodedSource = null;
    }
  }

  if (!decodedSource && nextDisplay.imageSrc) {
    try {
      const img = new Image();
      img.src = nextDisplay.imageSrc;
      await img.decode();
      decodedSource = img;
    } catch {
      decodedSource = null;
    }
  }

  // 2. Atomically switch active session state & paint bgCanvas + uiCanvas in ONE synchronous frame!
  sessionId = payload.sessionId;
  sessionMode = payload.mode || "normal";
  currentLayerDepth = payload.layerDepth || (rendererSessionStack.length + 1);
  displayInfo = nextDisplay;
  config = payload.config || {};
  applyTheme(payload.resolvedTheme || "light");
  sf = nextSf;
  const rawWins = Array.isArray(displayInfo.localWindows) ? displayInfo.localWindows : [];
  localWindows = isNestedPush ? [...parentUiSnapRects, ...rawWins] : rawWins;
  historyRects = Array.isArray(payload.historyRects) ? payload.historyRects : [];
  historyIdx = historyRects.length;
  useHexColor = Boolean(config.snip?.hexColorDefault);

  const savedPresets = config.snip?.toolPresets || {};
  for (const g of Object.keys(TOOL_WIDTH_PRESETS)) {
    applyToolPreset(g, savedPresets[g] === "thick" ? "thick" : "thin", false);
  }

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
  undoStack = [];
  redoStack = [];
  draftAction = null;
  selectedActionIdx = -1;
  dragActionOrig = null;
  dragActionBounds0 = null;
  dragActionMoved = false;
  editingTextIdx = -1;
  editingCounterIdx = -1;
  lastCounterStampMeta = null;
  counterAltHeld = false;
  counterState.setPerColor(Boolean(config.snip?.counterPerColor), []);
  counterState.setLocked(false);
  counterState.reset({ color: strokeColor });
  latestAccRect = null;
  cachedBgData = null;
  hasDirectSlotPixels = nextHasDirectSlot;
  invalidateCommittedAnno();
  invalidateBlurCache();
  candidateDepthIdx = 0;
  textEditor.value = "";
  textEditor.classList.add("hidden");
  pendingTextPos = null;
  if (counterInlineEditor) {
    counterInlineEditor.value = "";
    counterInlineEditor.classList.add("hidden");
  }
  hideCounterGhostPreview();
  syncCounterSubbarUi();
  customColorPopover.classList.add("hidden");
  if (snipToast) snipToast.classList.add("hidden");
  syncSnipQualityUi(config?.snip?.quality || "high");
  updateToolButtons();

  viewCssW = exactCssW;
  viewCssH = exactCssH;
  physCanvasW = physW;
  physCanvasH = physH;
  scaleX = dpr;
  scaleY = dpr;

  for (const c of [bgCanvas, annoCanvas, uiCanvas]) {
    if (c.width !== physW) c.width = physW;
    if (c.height !== physH) c.height = physH;
    c.style.width = `${exactCssW}px`;
    c.style.height = `${exactCssH}px`;
  }
  const magPhysW = Math.max(1, Math.ceil(MAG_HUD_CSS_W * dpr));
  const magPhysH = Math.max(1, Math.ceil(MAG_HUD_CSS_H * dpr));
  if (magHudCanvas.width !== magPhysW) magHudCanvas.width = magPhysW;
  if (magHudCanvas.height !== magPhysH) magHudCanvas.height = magPhysH;
  magHudCanvas.style.width = `${MAG_HUD_CSS_W}px`;
  magHudCanvas.style.height = `${MAG_HUD_CSS_H}px`;
  magHudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  magHudCtx.clearRect(0, 0, MAG_HUD_CSS_W + 2, MAG_HUD_CSS_H + 2);

  detectChainDirty = false;
  lastRenderedUiMaskKey = "";
  lastMagSampleKey = "";
  lastMagTransformKey = "";
  lastPaintBarLayoutKey = "";
  cachedPaintbarW = 0;
  cachedSubbarW = 0;
  perfStats.uiMaskRedraws = 0;
  perfStats.magHudRedraws = 0;
  perfStats.msaaQueriesSent = 0;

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
    magHudCanvas.classList.add("hidden");
  }

  renderUi(true);
  if (isNestedPush && payload.cursorLocal) {
    showSnipToast(`第 ${currentLayerDepth} 层截屏 · 退出后保留第 ${currentLayerDepth - 1} 层`, 1600);
  }

  let committed = false;
  const finishCommit = () => {
    if (committed) return;
    committed = true;
    ipcRenderer.send("snipper-frame-committed", {
      sessionId,
      displayId: displayInfo.id
    });
  };
  const safetyId = setTimeout(finishCommit, 24);
  requestAnimationFrame(() => {
    clearTimeout(safetyId);
    finishCommit();
  });
});

ipcRenderer.on("snipper-clear-other-selection", () => {
  document.body.classList.remove("snip-scrolling");
  resetScrollUiAndTrimState();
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
  undoStack = [];
  redoStack = [];
  selectedActionIdx = -1;
  dragActionOrig = null;
  dragActionBounds0 = null;
  dragActionMoved = false;
  editingTextIdx = -1;
  editingCounterIdx = -1;
  lastCounterStampMeta = null;
  counterAltHeld = false;
  counterState.reset({ color: strokeColor });
  activeGroup = null;
  hasCursor = false;
  if (counterInlineEditor) {
    counterInlineEditor.value = "";
    counterInlineEditor.classList.add("hidden");
  }
  hideCounterGhostPreview();
  syncCounterSubbarUi();
  invalidateCommittedAnno();
  paintbar.classList.add("hidden");
  subbar.classList.add("hidden");
  sizeBadge.classList.add("hidden");
  magnifier.classList.add("hidden");
  magHudCanvas.classList.add("hidden");
  redrawAnnotations();
  renderUi(true);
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

function isCursorOverBrowserSurface(mx, my) {
  let topZ = null;
  for (const w of localWindows) {
    if (mx >= w.x && mx <= w.x + w.w && my >= w.y && my <= w.y + w.h) {
      if (topZ === null) topZ = w.z;
      if (w.z !== topZ) break;
      if (BROWSER_SURFACE_CLASSES.has(w.cls)) return true;
    }
  }
  return false;
}

function scheduleMsaaQuery(mx, my) {
  if (config.snip?.autoDetectWindows === false || phase !== "detecting" || isPressingDetect || manualDepthLocked) return;
  // Zero-IPC fast exit when hovering over ego-browser / Chrome / Edge / Firefox web surfaces!
  if (isCursorOverBrowserSurface(mx, my)) {
    if (latestAccRect) latestAccRect = null;
    return;
  }

  lastPointerMoveTs = performance.now();
  if (msaaDebounceTimer) return;

  const checkIdleAndQuery = () => {
    msaaDebounceTimer = null;
    if (config.snip?.autoDetectWindows === false || phase !== "detecting" || isPressingDetect || manualDepthLocked || !hasCursor) return;
    const elapsed = performance.now() - lastPointerMoveTs;
    if (elapsed < 82) {
      msaaDebounceTimer = setTimeout(checkIdleAndQuery, Math.max(16, 85 - Math.floor(elapsed)));
      return;
    }
    const qx = mousePos.x;
    const qy = mousePos.y;
    if (isCursorOverBrowserSurface(qx, qy)) return;

    const dispPhysX = displayInfo?.physBounds?.x || 0;
    const dispPhysY = displayInfo?.physBounds?.y || 0;
    const px = dispPhysX + Math.round(qx * scaleX);
    const py = dispPhysY + Math.round(qy * scaleY);
    const seq = ++accQuerySeq;
    perfStats.msaaQueriesSent++;

    ipcRenderer
      .invoke("snipper-query-acc", { px, py })
      .then((res) => {
        if (seq !== accQuerySeq || phase !== "detecting" || isPressingDetect || manualDepthLocked) return;
        if (Math.hypot((mousePos.x - qx) * scaleX, (mousePos.y - qy) * scaleY) > 4) return;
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
  };

  msaaDebounceTimer = setTimeout(checkIdleAndQuery, 85);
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
    if (Math.hypot(mx - h.x, my - h.y) <= 8.5) return h;
  }
  // 2. Also allow grabbing anywhere along the 4 edges (wider 8px grab zone when touching screen boundary!)
  const padW = r.x <= 2 ? 8 : 5;
  const padE = r.x + r.w >= viewCssW - 2 ? 8 : 5;
  const padN = r.y <= 2 ? 8 : 5;
  const padS = r.y + r.h >= viewCssH - 2 ? 8 : 5;
  if (mx >= r.x - padW && mx <= r.x + r.w + padE && my >= r.y - padN && my <= r.y + r.h + padS) {
    const nearW = Math.abs(mx - r.x) <= padW;
    const nearE = Math.abs(mx - (r.x + r.w)) <= padE;
    const nearN = Math.abs(my - r.y) <= padN;
    const nearS = Math.abs(my - (r.y + r.h)) <= padS;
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

function pointInRect(r, mx, my, expand = 0) {
  return r && mx >= r.x - expand && mx <= r.x + r.w + expand && my >= r.y - expand && my <= r.y + r.h + expand;
}

// Strictly clamp any drawing coordinate inside the active screenshot selection (inset by stroke half-width so borders auto-complete cleanly!)
function clampPointToSelection(x, y, padX = 0, padY = padX) {
  if (!sel) return { x: Math.max(0, Math.min(viewCssW, x)), y: Math.max(0, Math.min(viewCssH, y)) };
  const px = Math.max(0, Math.min(sel.w / 2, padX));
  const py = Math.max(0, Math.min(sel.h / 2, padY));
  return {
    x: Math.max(sel.x + px, Math.min(sel.x + sel.w - px, x)),
    y: Math.max(sel.y + py, Math.min(sel.y + sel.h - py, y))
  };
}

function getActionClampPad(act) {
  if (!act) return 0;
  if (act.tool === "rect" || act.tool === "ellipse") return act.fill ? 0 : (act.width || 2) / 2;
  if (act.tool === "linestrip") return Math.max(1.5, (act.width || 2.5) * 0.55);
  if (act.tool === "pen") return (act.width || 2.5) / 2;
  return 0;
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function getActionBounds(act) {
  if (!act) return null;
  if (act.tool === "rect" || act.tool === "ellipse") {
    const r = normalizeRect(act.x0, act.y0, act.x1, act.y1);
    const pad = act.fill ? 0 : (act.width || 2) / 2;
    return { x0: r.x - pad, y0: r.y - pad, x1: r.x + r.w + pad, y1: r.y + r.h + pad };
  }
  if (act.points && act.points.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of act.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad =
      act.tool === "mosaic"
        ? act.width || 12
        : act.tool === "linestrip"
        ? Math.max(4, (act.width || 2.5) * 1.4)
        : (act.width || 2.5) / 2;
    return { x0: minX - pad, y0: minY - pad, x1: maxX + pad, y1: maxY + pad };
  }
  if (act.tool === "counter") {
    const radius = 10 + (act.width || 3) * 0.8 + 1.5;
    return { x0: act.x - radius, y0: act.y - radius, x1: act.x + radius, y1: act.y + radius };
  }
  if (act.tool === "text" && act.text) {
    const fs = Math.max(12, act.width || 16);
    const lines = act.text.split(/\r?\n/);
    annoCtx.save();
    annoCtx.font = `${act.italic ? "italic " : ""}${act.bold ? "700 " : "400 "}${fs}px -apple-system, "Microsoft YaHei UI", sans-serif`;
    let maxW = 16;
    for (const ln of lines) {
      const w = annoCtx.measureText(ln || " ").width;
      if (w > maxW) maxW = w;
    }
    annoCtx.restore();
    const pad = act.outline ? 2 : 1;
    return { x0: act.x - pad, y0: act.y - pad, x1: act.x + maxW + pad, y1: act.y + lines.length * fs * 1.32 + pad };
  }
  return null;
}

function getAllAnnotationsEnvelope() {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const act of actions) {
    if (!act || act.tool === "eraser") continue;
    const b = getActionBounds(act);
    if (!b) continue;
    if (b.x0 < x0) x0 = b.x0;
    if (b.y0 < y0) y0 = b.y0;
    if (b.x1 > x1) x1 = b.x1;
    if (b.y1 > y1) y1 = b.y1;
  }
  if (!Number.isFinite(x0)) return null;
  if (sel) {
    x0 = Math.max(sel.x, x0);
    y0 = Math.max(sel.y, y0);
    x1 = Math.min(sel.x + sel.w, x1);
    y1 = Math.min(sel.y + sel.h, y1);
  }
  return { x0, y0, x1, y1 };
}

function hitTestAction(act, mx, my) {
  if (!act || act.tool === "eraser") return false;
  if (act.tool === "rect") {
    const r = normalizeRect(act.x0, act.y0, act.x1, act.y1);
    const tol = Math.max(7, (act.width || 2) / 2 + 5);
    if (act.fill || (r.w <= 34 && r.h <= 34)) {
      return mx >= r.x - tol && mx <= r.x + r.w + tol && my >= r.y - tol && my <= r.y + r.h + tol;
    }
    const inOuter = mx >= r.x - tol && mx <= r.x + r.w + tol && my >= r.y - tol && my <= r.y + r.h + tol;
    if (!inOuter) return false;
    const nearLeft = Math.abs(mx - r.x) <= tol;
    const nearRight = Math.abs(mx - (r.x + r.w)) <= tol;
    const nearTop = Math.abs(my - r.y) <= tol;
    const nearBottom = Math.abs(my - (r.y + r.h)) <= tol;
    return nearLeft || nearRight || nearTop || nearBottom;
  }
  if (act.tool === "ellipse") {
    const r = normalizeRect(act.x0, act.y0, act.x1, act.y1);
    const rx = Math.max(2, r.w / 2);
    const ry = Math.max(2, r.h / 2);
    const cx = r.x + rx;
    const cy = r.y + ry;
    const tol = Math.max(7, (act.width || 2) / 2 + 5);
    const norm = Math.hypot((mx - cx) / rx, (my - cy) / ry);
    if (act.fill || (r.w <= 34 && r.h <= 34)) return norm <= 1 + tol / Math.min(rx, ry);
    return Math.abs(norm - 1) * Math.min(rx, ry) <= tol;
  }
  if (act.points && act.points.length > 0) {
    const tol =
      act.tool === "mosaic"
        ? Math.max(8, (act.width || 12) + 2)
        : act.tool === "linestrip"
        ? Math.max(8, (act.width || 2.5) * 1.8)
        : Math.max(7, (act.width || 2.5) / 2 + 5);
    if (act.points.length === 1) {
      return Math.hypot(mx - act.points[0].x, my - act.points[0].y) <= tol;
    }
    for (let i = 0; i < act.points.length - 1; i++) {
      if (pointToSegmentDist(mx, my, act.points[i].x, act.points[i].y, act.points[i + 1].x, act.points[i + 1].y) <= tol) {
        return true;
      }
    }
    return false;
  }
  if (act.tool === "counter") {
    const radius = 10 + (act.width || 3) * 0.8;
    return Math.hypot(mx - act.x, my - act.y) <= radius + 4;
  }
  if (act.tool === "text") {
    const b = getActionBounds(act);
    return b ? mx >= b.x0 - 5 && mx <= b.x1 + 5 && my >= b.y0 - 5 && my <= b.y1 + 5 : false;
  }
  return false;
}

function findTopmostActionAt(mx, my) {
  for (let i = actions.length - 1; i >= 0; i--) {
    if (hitTestAction(actions[i], mx, my)) return i;
  }
  return -1;
}

function hitTestCornerHandleOnly(r, mx, my) {
  for (const h of getHandlePoints(r)) {
    if (Math.hypot(mx - h.x, my - h.y) <= 8.5) return h;
  }
  return null;
}

function translateActionClamped(origAct, origBounds, dx, dy) {
  let cdx = dx;
  let cdy = dy;
  if (sel && origBounds) {
    const minDx = sel.x - origBounds.x0;
    const maxDx = sel.x + sel.w - origBounds.x1;
    const minDy = sel.y - origBounds.y0;
    const maxDy = sel.y + sel.h - origBounds.y1;
    cdx = minDx <= maxDx ? Math.max(minDx, Math.min(maxDx, dx)) : 0;
    cdy = minDy <= maxDy ? Math.max(minDy, Math.min(maxDy, dy)) : 0;
  }
  const next = cloneActionItem(origAct);
  if (next.tool === "rect" || next.tool === "ellipse") {
    next.x0 += cdx;
    next.y0 += cdy;
    next.x1 += cdx;
    next.y1 += cdy;
  } else if (next.points) {
    for (const p of next.points) {
      p.x += cdx;
      p.y += cdy;
    }
  } else if (typeof next.x === "number" && typeof next.y === "number") {
    next.x += cdx;
    next.y += cdy;
  }
  return { next, cdx, cdy };
}

function deleteSelectedAction() {
  if (selectedActionIdx < 0 || selectedActionIdx >= actions.length) return false;
  const removedWasCounter = actions[selectedActionIdx]?.tool === "counter";
  pushUndoSnapshot();
  actions.splice(selectedActionIdx, 1);
  selectedActionIdx = -1;
  if (removedWasCounter) {
    counterState.syncAfterActionsChanged(actions, strokeColor);
    syncCounterSubbarUi();
  }
  invalidateCommittedAnno();
  redrawAnnotations();
  renderUi();
  return true;
}

function drawSelectedActionIndicator() {
  if (phase !== "locked" || !sel || activeGroup || selectedActionIdx < 0 || selectedActionIdx >= actions.length) return;
  const b = getActionBounds(actions[selectedActionIdx]);
  if (!b) return;
  const pad = 4;
  const x = Math.max(sel.x, b.x0 - pad);
  const y = Math.max(sel.y, b.y0 - pad);
  const x1 = Math.min(sel.x + sel.w, b.x1 + pad);
  const y1 = Math.min(sel.y + sel.h, b.y1 + pad);
  const w = Math.max(4, x1 - x);
  const h = Math.max(4, y1 - y);
  uiCtx.save();
  uiCtx.strokeStyle = "#FFFFFF";
  uiCtx.lineWidth = 2.2;
  uiCtx.setLineDash([4, 3]);
  uiCtx.strokeRect(x, y, w, h);
  uiCtx.strokeStyle = APPLE_BLUE;
  uiCtx.lineWidth = 1.25;
  uiCtx.setLineDash([4, 3]);
  uiCtx.strokeRect(x, y, w, h);
  uiCtx.setLineDash([]);
  for (const [cx, cy] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h]
  ]) {
    uiCtx.beginPath();
    uiCtx.arc(cx, cy, 3, 0, Math.PI * 2);
    uiCtx.fillStyle = "#FFFFFF";
    uiCtx.fill();
    uiCtx.lineWidth = 1.25;
    uiCtx.strokeStyle = APPLE_BLUE;
    uiCtx.stroke();
  }
  uiCtx.restore();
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

function renderUi(forceMaskRedraw = false) {
  if (uiRafId) {
    cancelAnimationFrame(uiRafId);
    uiRafId = 0;
  }

  // Coalesced once-per-VSync window hit-test chain rebuild during detecting phase (instead of 1000x/sec in pointermove!)
  if (detectChainDirty && phase === "detecting" && !isPressingDetect) {
    detectChainDirty = false;
    if (manualDepthLocked) {
      const movedFromAnchor = Math.hypot((mousePos.x - manualDepthAnchor.x) * scaleX, (mousePos.y - manualDepthAnchor.y) * scaleY);
      if (movedFromAnchor >= 8 || !pointInRect(hoverWin, mousePos.x, mousePos.y)) {
        manualDepthLocked = false;
      }
    }
    if (!manualDepthLocked) {
      rebuildCandidateChain(mousePos.x, mousePos.y);
    }
  }

  const W = viewCssW;
  const H = viewCssH;
  const MW = bgCanvas.width || Math.round(W * scaleX);
  const MH = bgCanvas.height || Math.round(H * scaleY);

  const rawActiveRect = phase === "detecting" ? hoverWin : sel;
  const sr = rawActiveRect && rawActiveRect.w > 0 && rawActiveRect.h > 0 ? snapRectToPhys(rawActiveRect) : null;

  if (phase === "scrolling" || phase === "scroll-done") {
    const scrollMaskKey = `${phase}|${sr ? `${sr.physX0},${sr.physY0},${sr.physW},${sr.physH}` : "none"}`;
    if (forceMaskRedraw || scrollMaskKey !== lastRenderedUiMaskKey) {
      lastRenderedUiMaskKey = scrollMaskKey;
      uiCtx.clearRect(0, 0, W + 2, H + 2);
      if (sr && phase === "scrolling") {
        uiCtx.save();
        uiCtx.setTransform(1, 0, 0, 1, 0, 0);
        // Strictly exterior hollow recording border (0 pixels drawn inside [physX0, physX0+physW) x [physY0, physY0+physH)!)
        uiCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
        uiCtx.lineWidth = 1;
        uiCtx.strokeRect(sr.physX0 - 2.5, sr.physY0 - 2.5, sr.physW + 5, sr.physH + 5);
        uiCtx.strokeStyle = APPLE_BLUE;
        uiCtx.lineWidth = 2;
        uiCtx.strokeRect(sr.physX0 - 1, sr.physY0 - 1, sr.physW + 2, sr.physH + 2);
        uiCtx.restore();
      }
    }
    if (!magHudCanvas.classList.contains("hidden")) magHudCanvas.classList.add("hidden");
    if (!magnifier.classList.contains("hidden")) magnifier.classList.add("hidden");
    if (!paintbar.classList.contains("hidden")) paintbar.classList.add("hidden");
    if (!subbar.classList.contains("hidden")) subbar.classList.add("hidden");
    if (!sizeBadge.classList.contains("hidden")) sizeBadge.classList.add("hidden");
    customColorPopover.classList.add("hidden");
    imgSearchDropdown.classList.add("hidden");
    arrowStyleList.classList.add("hidden");
    if (scrollPanel && !scrollPanel.classList.contains("hidden")) {
      positionScrollPanel();
    }
    return;
  }

  let selActKey = "";
  if (phase === "locked" && !activeGroup && selectedActionIdx >= 0 && selectedActionIdx < actions.length) {
    const ab = getActionBounds(actions[selectedActionIdx]);
    if (ab) selActKey = `${Math.round(ab.x0 * 2)},${Math.round(ab.y0 * 2)},${Math.round(ab.x1 * 2)},${Math.round(ab.y1 * 2)}`;
  }
  const maskVisible = Boolean(hasCursor || sel);
  const uiMaskKey = `${phase}|${maskVisible ? 1 : 0}|${sr ? `${sr.physX0},${sr.physY0},${sr.physW},${sr.physH}` : "none"}|${selectedActionIdx}|${selActKey}`;

  // CRITICAL: Only touch the 5-Megapixel #ui-canvas when the selection / mask geometry ACTUALLY changed!
  // On 98%+ of mouse moves across a window (like ego-browser), #ui-canvas does ZERO clears, ZERO fills, ZERO DWM full-screen uploads!
  if (forceMaskRedraw || uiMaskKey !== lastRenderedUiMaskKey) {
    lastRenderedUiMaskKey = uiMaskKey;
    perfStats.uiMaskRedraws++;
    uiCtx.clearRect(0, 0, W + 2, H + 2);

    if (maskVisible) {
      uiCtx.save();
      uiCtx.setTransform(1, 0, 0, 1, 0, 0);
      uiCtx.fillStyle = "rgba(0, 0, 0, 0.22)";

      // 4 hardware-accelerated solid fillRects around sr (ZERO evenodd path tessellation, ZERO overdraw inside sr!)
      if (!sr) {
        uiCtx.fillRect(0, 0, MW, MH);
      } else {
        if (sr.physY0 > 0) uiCtx.fillRect(0, 0, MW, sr.physY0);
        const byEnd = sr.physY0 + sr.physH;
        if (byEnd < MH) uiCtx.fillRect(0, byEnd, MW, MH - byEnd);
        if (sr.physX0 > 0 && sr.physH > 0) uiCtx.fillRect(0, sr.physY0, sr.physX0, sr.physH);
        const bxEnd = sr.physX0 + sr.physW;
        if (bxEnd < MW && sr.physH > 0) uiCtx.fillRect(bxEnd, sr.physY0, MW - bxEnd, sr.physH);
      }

      if (sr) {
        const touchLeft = sr.physX0 <= 1;
        const touchTop = sr.physY0 <= 1;
        const touchRight = sr.physX0 + sr.physW >= MW - 1;
        const touchBottom = sr.physY0 + sr.physH >= MH - 1;
        const isFullScreen = touchLeft && touchTop && touchRight && touchBottom;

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
        drawSelectedActionIndicator();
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
  }

  const isResizing = dragMode && !["new", "move", "draw", "move-action"].includes(dragMode);
  const showMag =
    hasCursor &&
    config.snip?.showMagnifier !== false &&
    (phase === "detecting" || phase === "selecting" || isResizing);

  if (showMag) {
    renderMagnifier(mousePos.x, mousePos.y, sr);
    if (magHudCanvas.classList.contains("hidden")) {
      magHudCanvas.classList.remove("hidden");
    }
  } else if (!magHudCanvas.classList.contains("hidden")) {
    magHudCanvas.classList.add("hidden");
  }

  if (phase === "locked" && sel) {
    if (paintbar.classList.contains("hidden")) {
      paintbar.classList.remove("hidden");
      cachedPaintbarW = 0;
    }
    positionPaintBar();
  } else if (!paintbar.classList.contains("hidden") || !subbar.classList.contains("hidden")) {
    paintbar.classList.add("hidden");
    subbar.classList.add("hidden");
    customColorPopover.classList.add("hidden");
    imgSearchDropdown.classList.add("hidden");
    arrowStyleList.classList.add("hidden");
    lastPaintBarLayoutKey = "";
  }
}

// Dedicated 146x154 GPU Sprite Magnifier Layer (translate3d hardware offset + 15x11 RAM slot patch — 180x less DWM bandwidth!)
function renderMagnifier(mx, my, sr) {
  const maxW = Math.max(1, bgCanvas.width);
  const maxH = Math.max(1, bgCanvas.height);
  const px = Math.max(0, Math.min(maxW - 1, Math.round(mx * scaleX)));
  const py = Math.max(0, Math.min(maxH - 1, Math.round(my * scaleY)));

  const cardW = MAG_CARD_W;
  const patchH = MAG_PATCH_H;
  const cardH = MAG_CARD_H;

  let left = mx + 18;
  let top = my + 24;
  if (left + cardW + 8 > viewCssW) left = mx - cardW - 16;
  if (top + cardH + 8 > viewCssH) top = my - cardH - 16;
  left = Math.max(4, Math.min(viewCssW - cardW - 4, left));
  top = Math.max(4, Math.min(viewCssH - cardH - 4, top));

  const tx = Math.round((left - MAG_HUD_PAD) * scaleX) / scaleX;
  const ty = Math.round((top - MAG_HUD_PAD) * scaleY) / scaleY;
  const tKey = `${tx},${ty}`;
  if (tKey !== lastMagTransformKey) {
    lastMagTransformKey = tKey;
    magHudCanvas.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
  }

  const dimText = sr ? `${sr.physW} × ${sr.physH}` : `(${px}, ${py})`;
  const sampleKey = `${px},${py}|${dimText}|${useHexColor ? 1 : 0}`;
  if (sampleKey === lastMagSampleKey) return;
  lastMagSampleKey = sampleKey;
  perfStats.magHudRedraws++;

  const ox = MAG_HUD_PAD;
  const oy = MAG_HUD_PAD;
  magHudCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  magHudCtx.clearRect(0, 0, MAG_HUD_CSS_W + 2, MAG_HUD_CSS_H + 2);

  // 1. Layered ambient shadow + dark Apple card body
  magHudCtx.save();
  drawRoundRectPath(magHudCtx, ox - 1, oy + 2, cardW + 2, cardH + 3, 11);
  magHudCtx.fillStyle = "rgba(0, 0, 0, 0.16)";
  magHudCtx.fill();
  drawRoundRectPath(magHudCtx, ox, oy + 1, cardW, cardH + 1, 10.5);
  magHudCtx.fillStyle = "rgba(0, 0, 0, 0.22)";
  magHudCtx.fill();
  drawRoundRectPath(magHudCtx, ox, oy, cardW, cardH, 10);
  magHudCtx.fillStyle = "rgba(24, 24, 27, 0.95)";
  magHudCtx.fill();
  magHudCtx.restore();

  // 2. Clipped 15x11 nearest-neighbor patch + blue crosshair + stats
  magHudCtx.save();
  drawRoundRectPath(magHudCtx, ox, oy, cardW, cardH, 10);
  magHudCtx.clip();

  const cols = 15;
  const rows = 11;
  const cw = cardW / cols;
  const ch = patchH / rows;
  const halfC = 7;
  const halfR = 5;
  const reqX0 = px - halfC;
  const reqY0 = py - halfR;

  magHudCtx.imageSmoothingEnabled = false;
  if (hasDirectSlotPixels && slotBuf) {
    // Ultra-fast 165-pixel CPU RAM copy (0.002ms, ZERO 20MB bgCanvas GPU texture bind!)
    const dst = magPatchImgData.data;
    let di = 0;
    for (let ry = 0; ry < rows; ry++) {
      const sy = reqY0 + ry;
      const inY = sy >= 0 && sy < maxH;
      const rowBase = inY ? BMP_SLOT_PIXEL_OFFSET + sy * maxW * 4 : 0;
      for (let rx = 0; rx < cols; rx++) {
        const sx = reqX0 + rx;
        if (inY && sx >= 0 && sx < maxW) {
          const si = rowBase + sx * 4;
          dst[di] = slotBuf[si + 2];
          dst[di + 1] = slotBuf[si + 1];
          dst[di + 2] = slotBuf[si];
          dst[di + 3] = 255;
        } else {
          dst[di] = 0;
          dst[di + 1] = 0;
          dst[di + 2] = 0;
          dst[di + 3] = 255;
        }
        di += 4;
      }
    }
    magPatchCtx.putImageData(magPatchImgData, 0, 0);
    magHudCtx.drawImage(magPatchCanvas, 0, 0, cols, rows, ox, oy, cardW, patchH);
  } else {
    magHudCtx.fillStyle = "#000000";
    magHudCtx.fillRect(ox, oy, cardW, patchH);
    const srcX0 = Math.max(0, reqX0);
    const srcY0 = Math.max(0, reqY0);
    const srcX1 = Math.min(maxW, reqX0 + cols);
    const srcY1 = Math.min(maxH, reqY0 + rows);
    const srcW = srcX1 - srcX0;
    const srcH = srcY1 - srcY0;
    if (srcW > 0 && srcH > 0) {
      const dstX = ox + (srcX0 - reqX0) * cw;
      const dstY = oy + (srcY0 - reqY0) * ch;
      magHudCtx.drawImage(bgCanvas, srcX0, srcY0, srcW, srcH, dstX, dstY, srcW * cw, srcH * ch);
    }
  }

  magHudCtx.fillStyle = "rgba(0, 122, 255, 0.42)";
  magHudCtx.fillRect(ox + halfC * cw, oy, cw, patchH);
  magHudCtx.fillRect(ox, oy + halfR * ch, cardW, ch);
  magHudCtx.strokeStyle = "#FFFFFF";
  magHudCtx.lineWidth = 1;
  magHudCtx.strokeRect(ox + halfC * cw + 0.5, oy + halfR * ch + 0.5, cw - 1, ch - 1);

  magHudCtx.fillStyle = "rgba(255, 255, 255, 0.14)";
  magHudCtx.fillRect(ox, oy + patchH, cardW, 1);

  const [R, G, B] = getBgPixelRgb(px, py);
  const hex =
    "#" +
    [R, G, B]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  currentColorStr = useHexColor ? hex : `${R}, ${G}, ${B}`;

  magHudCtx.font = '500 11px "SF Mono", "Cascadia Mono", Consolas, monospace';
  magHudCtx.textBaseline = "middle";
  magHudCtx.fillStyle = "#F5F5F7";
  magHudCtx.fillText(dimText, ox + 8, oy + patchH + 14);

  const swX = ox + 8;
  const swY = oy + patchH + 26;
  drawRoundRectPath(magHudCtx, swX, swY, 11, 11, 2.5);
  magHudCtx.fillStyle = hex;
  magHudCtx.fill();
  magHudCtx.lineWidth = 1;
  magHudCtx.strokeStyle = "rgba(255, 255, 255, 0.72)";
  magHudCtx.stroke();

  magHudCtx.fillStyle = "#D1D1D6";
  magHudCtx.fillText(useHexColor ? hex : `(${R}, ${G}, ${B})`, swX + 16, swY + 5.5);
  magHudCtx.restore();

  // 3. Specular outer hairline border
  magHudCtx.save();
  drawRoundRectPath(magHudCtx, ox + 0.5, oy + 0.5, cardW - 1, cardH - 1, 10);
  magHudCtx.lineWidth = 1;
  magHudCtx.strokeStyle = "rgba(255, 255, 255, 0.30)";
  magHudCtx.stroke();
  magHudCtx.restore();
}

function positionPaintBar() {
  if (!sel) return;
  const layoutKey = `${Math.round(sel.x)},${Math.round(sel.y)},${Math.round(sel.w)},${Math.round(sel.h)}|${activeGroup || ""}|${viewCssW},${viewCssH}`;
  if (layoutKey === lastPaintBarLayoutKey) return;
  lastPaintBarLayoutKey = layoutKey;

  const W = viewCssW || window.innerWidth;
  const H = viewCssH || window.innerHeight;
  if (!cachedPaintbarW) {
    cachedPaintbarW = paintbar.offsetWidth || 490;
  }
  const pbW = cachedPaintbarW;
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
    const wasHidden = subbar.classList.contains("hidden");
    if (wasHidden) subbar.classList.remove("hidden");
    if (wasHidden || cachedSubbarGroup !== activeGroup || !cachedSubbarW) {
      cachedSubbarW = subbar.offsetWidth || 320;
      cachedSubbarGroup = activeGroup;
    }
    const subW = cachedSubbarW;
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
  return groupWidths[activeGroup] || 2.5;
}

function updatePresetButtons() {
  const spec = TOOL_WIDTH_PRESETS[activeGroup];
  if (!spec || !btnPresetThin || !btnPresetThick) return;
  const curW = getCurrentWidth();
  lblPresetThin.textContent = spec.thinLabel;
  lblPresetThick.textContent = spec.thickLabel;
  const isThin = Math.abs(curW - spec.thin) < 0.05;
  const isThick = Math.abs(curW - spec.thick) < 0.05;
  btnPresetThin.classList.toggle("active", isThin);
  btnPresetThick.classList.toggle("active", isThick);
  const keyHintThin = activeGroup === "counter" ? "滚轮可微调" : "快捷键 1，滚轮可微调";
  const keyHintThick = activeGroup === "counter" ? "滚轮可微调" : "快捷键 2，滚轮可微调";
  btnPresetThin.title = `${spec.thinLabel} (${spec.thin}px · ${keyHintThin})`;
  btnPresetThick.title = `${spec.thickLabel} (${spec.thick}px · ${keyHintThick})`;
}

function updateToolButtons() {
  document.querySelectorAll(".sp-btn[data-group]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.group === activeGroup);
  });

  document.getElementById("sub-shapes").classList.toggle("hidden", activeGroup !== "shapes");
  document.getElementById("sub-linestrip").classList.toggle("hidden", activeGroup !== "linestrip");
  document.getElementById("sub-mosaic").classList.toggle("hidden", activeGroup !== "mosaic");
  document.getElementById("sub-text").classList.toggle("hidden", activeGroup !== "text");
  document.getElementById("sub-counter").classList.toggle("hidden", activeGroup !== "counter");
  document.getElementById("color-board").classList.toggle("hidden", activeGroup === "mosaic" || activeGroup === "eraser");

  updatePresetButtons();
  syncCounterSubbarUi();
  lastPaintBarLayoutKey = "";
  cachedSubbarW = 0;
  positionPaintBar();
}

function ensureCommittedLayerSynced() {
  const targetW = annoCanvas.width;
  const targetH = annoCanvas.height;
  if (committedAnnoCanvas.width !== targetW || committedAnnoCanvas.height !== targetH) {
    committedAnnoCanvas.width = targetW;
    committedAnnoCanvas.height = targetH;
    committedDirty = true;
  }
  if (!committedDirty) return;
  committedDirty = false;
  committedAnnoCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  committedAnnoCtx.clearRect(0, 0, viewCssW + 2, viewCssH + 2);
  if (!sel || actions.length === 0) return;
  committedAnnoCtx.save();
  committedAnnoCtx.beginPath();
  committedAnnoCtx.rect(sel.x, sel.y, sel.w, sel.h);
  committedAnnoCtx.clip();
  for (const act of actions) drawOneAction(committedAnnoCtx, act);
  committedAnnoCtx.restore();
}

function redrawAnnotations() {
  if (annoRafId) {
    cancelAnimationFrame(annoRafId);
    annoRafId = 0;
  }
  const W = viewCssW;
  const H = viewCssH;
  annoCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  annoCtx.clearRect(0, 0, W + 2, H + 2);
  if (!sel) {
    document.getElementById("btn-undo").disabled = undoStack.length === 0;
    document.getElementById("btn-redo").disabled = redoStack.length === 0;
    return;
  }

  ensureCommittedLayerSynced();

  // O(1) GPU blit of all completed static annotations (0.05ms even with 100+ strokes & mosaics!)
  if (actions.length > 0) {
    annoCtx.save();
    annoCtx.setTransform(1, 0, 0, 1, 0, 0);
    annoCtx.drawImage(committedAnnoCanvas, 0, 0);
    annoCtx.restore();
  }

  // Draw ONLY the active in-progress stroke on top, clipped cleanly inside sel
  if (draftAction) {
    annoCtx.save();
    annoCtx.beginPath();
    annoCtx.rect(sel.x, sel.y, sel.w, sel.h);
    annoCtx.clip();
    drawOneAction(annoCtx, draftAction);
    annoCtx.restore();
  }

  document.getElementById("btn-undo").disabled = undoStack.length === 0;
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
    const radius = 10 + (act.width || 3) * 0.8;
    const labelStr = String(act.num ?? "1");
    ctx.beginPath();
    ctx.arc(act.x, act.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = act.color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = getCounterTextColor(act.color);
    ctx.font = `bold ${getCounterFontPx(radius, labelStr)}px -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(labelStr, act.x, act.y + 0.5);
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

function ensureGaussianBlurCache(radiusPx) {
  const r = Math.max(4, Math.min(24, Math.round(radiusPx)));
  if (blurCacheCanvas && blurCacheRadius === r && blurCacheCanvas.width > 0) {
    return blurCacheCanvas;
  }
  // Downscale 2x -> GPU blur -> upscale gives silky Apple frosted blur at ~2ms cost!
  const scale = 0.5;
  const bw = Math.max(1, Math.round(bgCanvas.width * scale));
  const bh = Math.max(1, Math.round(bgCanvas.height * scale));
  const c = document.createElement("canvas");
  c.width = bw;
  c.height = bh;
  const bctx = c.getContext("2d");
  bctx.filter = `blur(${(r * scale * scaleX).toFixed(1)}px)`;
  bctx.drawImage(bgCanvas, 0, 0, bw, bh);
  bctx.filter = "none";
  blurCacheCanvas = c;
  blurCacheRadius = r;
  return c;
}

function drawMosaicOrBlur(ctx, points, brushRadius, mode, strength) {
  if (!points || points.length === 0) return;
  if (mode === "blur") {
    const blurred = ensureGaussianBlurCache(Math.max(5, (strength || 12) * 0.75));
    if (!blurMaskCanvas || blurMaskCanvas.width !== annoCanvas.width || blurMaskCanvas.height !== annoCanvas.height) {
      blurMaskCanvas = document.createElement("canvas");
      blurMaskCanvas.width = annoCanvas.width;
      blurMaskCanvas.height = annoCanvas.height;
    }
    const mctx = blurMaskCanvas.getContext("2d");
    mctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    mctx.clearRect(0, 0, viewCssW + 2, viewCssH + 2);
    mctx.strokeStyle = "#000000";
    mctx.lineWidth = Math.max(8, brushRadius * 2);
    mctx.lineCap = "round";
    mctx.lineJoin = "round";
    mctx.beginPath();
    mctx.moveTo(points[0].x, points[0].y);
    if (points.length === 1) {
      mctx.lineTo(points[0].x + 0.01, points[0].y + 0.01);
    } else {
      for (let i = 1; i < points.length; i++) mctx.lineTo(points[i].x, points[i].y);
    }
    mctx.stroke();

    mctx.save();
    mctx.globalCompositeOperation = "source-in";
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.imageSmoothingEnabled = true;
    mctx.drawImage(blurred, 0, 0, blurMaskCanvas.width, blurMaskCanvas.height);
    mctx.restore();

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(blurMaskCanvas, 0, 0);
    ctx.restore();
    return;
  }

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
        const spx = Math.round((bx + blockDip / 2) * scaleX);
        const spy = Math.round((by + blockDip / 2) * scaleY);
        const [r, g, b] = getBgPixelRgb(spx, spy);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(bx, by, blockDip + 0.4, blockDip + 0.4);
      }
    }
  }
}

function commitTextEditor() {
  if (textEditor.classList.contains("hidden")) return;
  const val = textEditor.value.trim();
  if (editingTextIdx >= 0 && editingTextIdx < actions.length) {
    pushUndoSnapshot();
    if (val) {
      actions[editingTextIdx] = {
        ...actions[editingTextIdx],
        text: val,
        color: strokeColor,
        width: groupWidths.text,
        bold: textBold,
        italic: textItalic,
        outline: textOutline
      };
    } else {
      actions.splice(editingTextIdx, 1);
      selectedActionIdx = -1;
    }
    editingTextIdx = -1;
    invalidateCommittedAnno();
  } else if (val && pendingTextPos) {
    pushUndoSnapshot();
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
    invalidateCommittedAnno();
  }
  textEditor.value = "";
  textEditor.classList.add("hidden");
  pendingTextPos = null;
  editingTextIdx = -1;
  redrawAnnotations();
  renderUi();
}

function isSnipUiChromeTarget(target) {
  if (!target || typeof target.closest !== "function") return false;
  return Boolean(
    target.closest("#paintbar") ||
    target.closest("#subbar") ||
    target.closest("#scroll-panel") ||
    target.closest("#scroll-trim-modal") ||
    target.closest("#custom-color-popover") ||
    target.closest("#img-search-dropdown") ||
    target.closest("#arrow-style-list") ||
    target.closest("#text-editor") ||
    target.closest("#counter-inline-editor")
  );
}

// Listen on window (NOT just uiCanvas) so outermost 0px/1px screen edges on fractional DPI monitors ALWAYS start dragging!
window.addEventListener("pointerdown", (e) => {
  if (isSnipUiChromeTarget(e.target)) return;
  if (phase === "scrolling" || phase === "scroll-done") return;
  imgSearchDropdown.classList.add("hidden");
  arrowStyleList.classList.add("hidden");
  customColorPopover.classList.add("hidden");

  const mx = Math.max(0, Math.min(viewCssW, e.clientX));
  const my = Math.max(0, Math.min(viewCssH, e.clientY));

  if (e.button === 2) {
    e.preventDefault();
    commitTextEditor();
    if (draftAction && draftAction.tool === "linestrip" && polylineMode) {
      if (draftAction.points.length >= 2) {
        pushUndoSnapshot();
        actions.push(draftAction);
        invalidateCommittedAnno();
      }
      draftAction = null;
      dragMode = null;
      redrawAnnotations();
      return;
    }
    if (phase === "locked") {
      commitCounterInlineEditor({ cancel: true });
      lastCounterStampMeta = null;
      sel = null;
      actions = [];
      undoStack = [];
      redoStack = [];
      selectedActionIdx = -1;
      activeGroup = null;
      counterState.reset({ color: strokeColor });
      syncCounterSubbarUi();
      invalidateCommittedAnno();
      updateToolButtons();
      phase = "detecting";
      rebuildCandidateChain(mx, my);
      redrawAnnotations();
      renderUi();
    } else {
      ipcRenderer.send("snipper-cancel");
    }
    return;
  }
  if (e.button !== 0) return;
  try { uiCanvas.setPointerCapture(e.pointerId); } catch {}

  mousePos = { x: mx, y: my };
  hasCursor = true;

  if (!textEditor.classList.contains("hidden")) {
    commitTextEditor();
    return;
  }
  if (counterInlineEditor && !counterInlineEditor.classList.contains("hidden")) {
    commitCounterInlineEditor();
    return;
  }

  ipcRenderer.send("snipper-claim-selection", { sessionId });

  if (phase === "detecting") {
    if (detectChainDirty) {
      detectChainDirty = false;
      if (!manualDepthLocked) rebuildCandidateChain(mx, my);
    }
    // Snipaste exact click-vs-drag state machine: freeze hoverWin on mousedown;
    // collapse into rubber-band selection if cursor intentionally drags >= 5 physical pixels!
    isPressingDetect = true;
    dragStart = { x: Math.round(mx * scaleX) / scaleX, y: Math.round(my * scaleY) / scaleY };
    pressedHoverRect = hoverWin
      ? { x: hoverWin.x, y: hoverWin.y, w: hoverWin.w, h: hoverWin.h }
      : { x: 0, y: 0, w: viewCssW, h: viewCssH };
    renderUi();
    return;
  }

  if (phase === "locked" && sel) {
    const insideSel = pointInRect(sel, mx, my, activeGroup ? 4 : 0);
    const dotHandle = hitTestCornerHandleOnly(sel, mx, my);
    const edgeHandle = hitTestHandle(sel, mx, my);

    // 1. Selection resize handles:
    //    - 8 blue handle dots ALWAYS allow resizing/expanding outward.
    //    - When !activeGroup & annotations exist, clicking an annotation element INSIDE sel selects/moves that element
    //      instead of grabbing the selection border; clicking outside/on-dot still expands sel outward!
    if (!draftAction) {
      if (dotHandle && (!activeGroup || !pointInRect(sel, mx, my))) {
        selectedActionIdx = -1;
        dragMode = dotHandle.id;
        dragStart = { x: mx, y: my };
        origSel = { ...sel };
        renderUi();
        return;
      }
      if (!activeGroup && actions.length > 0 && pointInRect(sel, mx, my)) {
        const hitIdx = findTopmostActionAt(mx, my);
        if (hitIdx >= 0) {
          selectedActionIdx = hitIdx;
          dragMode = "move-action";
          dragStart = { x: mx, y: my };
          dragActionOrig = cloneActionItem(actions[hitIdx]);
          dragActionBounds0 = getActionBounds(dragActionOrig);
          dragActionMoved = false;
          setCanvasCursor("grabbing");
          renderUi();
          return;
        }
      }
      if (edgeHandle && (!activeGroup || !pointInRect(sel, mx, my))) {
        selectedActionIdx = -1;
        dragMode = edgeHandle.id;
        dragStart = { x: mx, y: my };
        origSel = { ...sel };
        renderUi();
        return;
      }
    }

    if (activeGroup && insideSel) {
      selectedActionIdx = -1;
      if (activeGroup === "text") {
        const pt = clampPointToSelection(mx, my, 6, 6);
        pendingTextPos = pt;
        editingTextIdx = -1;
        textEditor.style.left = `${pt.x}px`;
        textEditor.style.top = `${pt.y}px`;
        textEditor.style.color = strokeColor;
        textEditor.style.fontWeight = textBold ? "700" : "400";
        textEditor.style.fontStyle = textItalic ? "italic" : "normal";
        textEditor.style.fontSize = `${groupWidths.text}px`;
        textEditor.classList.remove("hidden");
        setTimeout(() => textEditor.focus(), 10);
        return;
      }
      if (activeGroup === "counter") {
        const existingHit = findTopmostActionAt(mx, my);
        const radius = 10 + groupWidths.counter * 0.8;
        const pt = clampPointToSelection(mx, my, radius + 1.5);
        const prevMeta = lastCounterStampMeta;
        const isRapidSecondClickOnSameSpot =
          prevMeta &&
          Date.now() - prevMeta.ts <= 420 &&
          Math.hypot(prevMeta.x - mx, prevMeta.y - my) <= 18;

        // Double-click over a pre-existing counter badge: undo the 1st-click accidental duplicate and open inline editor!
        if (isRapidSecondClickOnSameSpot && prevMeta.overExistingIdx >= 0 && prevMeta.overExistingIdx < actions.length - 1) {
          const targetIdx = prevMeta.overExistingIdx;
          lastCounterStampMeta = null;
          undoAnnotation();
          redoStack = [];
          openCounterInlineEditor(targetIdx);
          return;
        }
        // Double-click right on a badge just stamped on empty canvas: open inline editor for it without stamping a duplicate
        if (isRapidSecondClickOnSameSpot && actions.length > 0 && actions[actions.length - 1]?.tool === "counter") {
          const targetIdx = actions.length - 1;
          lastCounterStampMeta = null;
          openCounterInlineEditor(targetIdx);
          return;
        }

        const overExistingIdx = existingHit >= 0 && actions[existingHit]?.tool === "counter" ? existingHit : -1;
        pushUndoSnapshot();
        const stamped = counterState.stamp({ altKey: Boolean(e.altKey), color: strokeColor });
        actions.push({ tool: "counter", x: pt.x, y: pt.y, num: stamped.label, color: strokeColor, width: groupWidths.counter });
        lastCounterStampMeta = { ts: Date.now(), x: pt.x, y: pt.y, overExistingIdx };
        syncCounterSubbarUi();
        invalidateCommittedAnno();
        redrawAnnotations();
        return;
      }
      if (activeGroup === "linestrip") {
        const pad = Math.max(1.5, groupWidths.linestrip * 0.55);
        const pt = clampPointToSelection(mx, my, pad);
        if (polylineMode && draftAction && draftAction.tool === "linestrip") {
          draftAction.points.push(pt);
          redrawAnnotations();
          return;
        }
        dragMode = "draw";
        draftAction = {
          tool: "linestrip",
          points: [pt, { ...pt }],
          color: strokeColor,
          width: groupWidths.linestrip,
          arrowStyle
        };
        redrawAnnotations();
        return;
      }

      dragMode = "draw";
      if (["pen", "marker", "mosaic", "eraser"].includes(activeGroup)) {
        const w = getCurrentWidth();
        const pad = activeGroup === "pen" ? w / 2 : 0;
        const pt = clampPointToSelection(mx, my, pad);
        dragStart = pt;
        draftAction = {
          tool: activeGroup,
          points: [pt],
          color: strokeColor,
          width: w,
          mosaicMode,
          strength: mosaicStrength
        };
      } else if (activeGroup === "shapes") {
        const w = groupWidths.shapes;
        const pad = shapeFilled ? 0 : w / 2;
        const pt = clampPointToSelection(mx, my, pad);
        dragStart = pt;
        draftAction = {
          tool: shapeSubType,
          x0: pt.x,
          y0: pt.y,
          x1: pt.x,
          y1: pt.y,
          color: strokeColor,
          width: w,
          fill: shapeFilled,
          alpha: shapeSemiAlpha ? 0.45 : 1.0
        };
      }
      redrawAnnotations();
      return;
    }

    if (!activeGroup) {
      if (pointInRect(sel, mx, my)) {
        // Once any annotation is drawn, selection frame CANNOT be moved (prevents annotations escaping outside sel!);
        // clicking empty area simply clears any element selection.
        if (actions.length > 0) {
          if (selectedActionIdx >= 0) {
            selectedActionIdx = -1;
            renderUi();
          }
          return;
        }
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
      } else if (selectedActionIdx >= 0) {
        selectedActionIdx = -1;
        renderUi();
      }
    }
  }
});

// Prevent clicks on PaintBar / SubBar / ScrollPanel / dropdowns from bubbling into window selection handlers.
// CRITICAL: Do NOT stopPropagation on scrollTrimModal's pointerup/mouseup, otherwise dragging trim handles can never release!
for (const barEl of [paintbar, subbar, scrollPanel, customColorPopover, imgSearchDropdown, arrowStyleList]) {
  if (!barEl) continue;
  barEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  barEl.addEventListener("pointerup", (e) => e.stopPropagation());
  barEl.addEventListener("mousedown", (e) => e.stopPropagation());
  barEl.addEventListener("mouseup", (e) => e.stopPropagation());
  barEl.addEventListener("dblclick", (e) => e.stopPropagation());
}

function syncScrollPanelHoverHit(clientX, clientY) {
  if (phase !== "scrolling" || !scrollPanel || scrollPanel.classList.contains("hidden")) {
    if (scrollPanelHovering) {
      scrollPanelHovering = false;
      ipcRenderer.send("snipper-scroll-panel-hover", false);
    }
    return;
  }
  const r = scrollPanel.getBoundingClientRect();
  const pad = 8;
  const inside =
    clientX >= r.left - pad &&
    clientX <= r.right + pad &&
    clientY >= r.top - pad &&
    clientY <= r.bottom + pad;
  if (inside !== scrollPanelHovering) {
    scrollPanelHovering = inside;
    ipcRenderer.send("snipper-scroll-panel-hover", inside);
  }
}

window.addEventListener("mousemove", (e) => {
  if (phase === "scrolling") {
    syncScrollPanelHoverHit(e.clientX, e.clientY);
  }
});

window.addEventListener("pointermove", (e) => {
  if (phase === "scrolling") {
    syncScrollPanelHoverHit(e.clientX, e.clientY);
    return;
  }
  if (phase === "scroll-done") return;
  const mx = Math.max(0, Math.min(viewCssW, e.clientX));
  const my = Math.max(0, Math.min(viewCssH, e.clientY));
  const wasInactive = !hasCursor;
  mousePos = { x: mx, y: my };
  hasCursor = true;
  if (wasInactive && sessionId && displayInfo) {
    ipcRenderer.send("snipper-cursor-enter", { sessionId, displayId: displayInfo.id });
  }

  if (isPressingDetect && dragStart) {
    const distPhys = Math.hypot((mx - dragStart.x) * scaleX, (my - dragStart.y) * scaleY);
    if (distPhys >= 5) {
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
    detectChainDirty = true;
    if (!manualDepthLocked) {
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

  if (dragMode === "move-action" && dragActionOrig && dragStart && selectedActionIdx >= 0 && selectedActionIdx < actions.length) {
    const dx = mx - dragStart.x;
    const dy = my - dragStart.y;
    if (!dragActionMoved && Math.hypot(dx, dy) >= 1.5) {
      pushUndoSnapshot();
      dragActionMoved = true;
    }
    if (dragActionMoved) {
      const { next } = translateActionClamped(dragActionOrig, dragActionBounds0, dx, dy);
      actions[selectedActionIdx] = next;
      invalidateCommittedAnno();
      scheduleRedrawAnnotations();
      scheduleRenderUi();
    }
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
    invalidateCommittedAnno();
    scheduleRenderUi();
    return;
  }

  if (draftAction && draftAction.tool === "linestrip" && (dragMode === "draw" || polylineMode)) {
    const pad = getActionClampPad(draftAction);
    let target = clampPointToSelection(mx, my, pad);
    if (e.shiftKey && draftAction.points.length >= 2) {
      shiftUsedInAction = true;
      const prev = draftAction.points[draftAction.points.length - 2];
      const dx = target.x - prev.x;
      const dy = target.y - prev.y;
      const dist = Math.hypot(dx, dy);
      const snappedAng = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      target = clampPointToSelection(prev.x + Math.cos(snappedAng) * dist, prev.y + Math.sin(snappedAng) * dist, pad);
    }
    draftAction.points[draftAction.points.length - 1] = target;
    scheduleRedrawAnnotations();
    return;
  }

  if (dragMode === "draw" && draftAction) {
    const pad = getActionClampPad(draftAction);
    if (draftAction.points) {
      const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
      if (coalesced && coalesced.length > 0) {
        for (const ce of coalesced) {
          draftAction.points.push(clampPointToSelection(ce.clientX, ce.clientY, pad));
        }
      } else {
        draftAction.points.push(clampPointToSelection(mx, my, pad));
      }
    } else {
      // Strictly clamp rect/ellipse inside selection bounds inset by strokeWidth/2 so dragging past any border auto-completes that border cleanly!
      let target = clampPointToSelection(mx, my, pad);
      if (e.shiftKey && sel) {
        shiftUsedInAction = true;
        const dx = target.x - draftAction.x0;
        const dy = target.y - draftAction.y0;
        const sx = dx >= 0 ? 1 : -1;
        const sy = dy >= 0 ? 1 : -1;
        const maxDx = sx > 0 ? (sel.x + sel.w - pad) - draftAction.x0 : draftAction.x0 - (sel.x + pad);
        const maxDy = sy > 0 ? (sel.y + sel.h - pad) - draftAction.y0 : draftAction.y0 - (sel.y + pad);
        const side = Math.max(0, Math.min(Math.max(Math.abs(dx), Math.abs(dy)), maxDx, maxDy));
        target = { x: draftAction.x0 + sx * side, y: draftAction.y0 + sy * side };
      }
      draftAction.x1 = target.x;
      draftAction.y1 = target.y;
    }
    scheduleRedrawAnnotations();
    return;
  }

  // Zero-jump delta handle/edge resize (equivalent to Snipaste::reviseCursorPosForResizing!)
  // When annotations exist, handles can freely expand outward, while inward shrinking stops at the annotation envelope so nothing escapes!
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
    const env = actions.length > 0 ? getAllAnnotationsEnvelope() : null;
    if (env) {
      if (dragMode.includes("w")) x0 = Math.min(x0, env.x0);
      if (dragMode.includes("e")) x1 = Math.max(x1, env.x1);
      if (dragMode.includes("n")) y0 = Math.min(y0, env.y0);
      if (dragMode.includes("s")) y1 = Math.max(y1, env.y1);
    }
    sel = snapRectToPhys(clampRectToScreen(normalizeRect(x0, y0, x1, y1)));
    invalidateCommittedAnno();
    scheduleRenderUi();
    if (actions.length > 0) scheduleRedrawAnnotations();
    return;
  }

  if (phase === "locked" && sel) {
    const dotH = hitTestCornerHandleOnly(sel, mx, my);
    const edgeH = hitTestHandle(sel, mx, my);
    if (dotH && !activeGroup) setCanvasCursor(dotH.cursor);
    else if (!activeGroup && actions.length > 0 && pointInRect(sel, mx, my) && findTopmostActionAt(mx, my) >= 0) setCanvasCursor("grab");
    else if (edgeH && !activeGroup) setCanvasCursor(edgeH.cursor);
    else if (edgeH && activeGroup && !pointInRect(sel, mx, my)) setCanvasCursor(edgeH.cursor);
    else if (activeGroup) setCanvasCursor(pointInRect(sel, mx, my, 4) ? (activeGroup === "text" ? "text" : "crosshair") : "default");
    else if (pointInRect(sel, mx, my)) setCanvasCursor(actions.length > 0 ? "default" : "move");
    else setCanvasCursor(actions.length > 0 ? "default" : "crosshair");
    updateCounterGhostPreview();
  } else {
    hideCounterGhostPreview();
  }
});

window.addEventListener("pointerup", (e) => {
  if (phase === "scrolling" || phase === "scroll-done") return;
  if (e && e.pointerId !== undefined) {
    try { uiCanvas.releasePointerCapture(e.pointerId); } catch {}
  }
  if (e && e.button !== undefined && e.button !== 0) return;

  if (isPressingDetect) {
    // Clean click without >= 5px drag -> lock detected window/element cleanly!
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
  } else if (dragMode === "move-action") {
    dragMode = null;
    dragActionOrig = null;
    dragActionBounds0 = null;
    dragActionMoved = false;
    setCanvasCursor("grab");
    redrawAnnotations();
    renderUi();
  } else if (dragMode === "draw" && draftAction) {
    if (draftAction.tool === "linestrip" && polylineMode) {
      dragMode = null;
      return;
    }
    pushUndoSnapshot();
    actions.push(draftAction);
    draftAction = null;
    dragMode = null;
    invalidateCommittedAnno();
    redrawAnnotations();
  } else if (dragMode) {
    dragMode = null;
    renderUi();
  }
});

window.addEventListener("dblclick", (e) => {
  if (isSnipUiChromeTarget(e.target)) return;
  if (phase === "scrolling" || phase === "scroll-done") return;
  if (draftAction && draftAction.tool === "linestrip" && polylineMode) {
    pushUndoSnapshot();
    actions.push(draftAction);
    draftAction = null;
    invalidateCommittedAnno();
    redrawAnnotations();
    return;
  }
  if (phase === "locked" && sel && pointInRect(sel, e.clientX, e.clientY) && !activeGroup) {
    const hitIdx = findTopmostActionAt(e.clientX, e.clientY);
    if (hitIdx >= 0 && actions[hitIdx]?.tool === "counter") {
      openCounterInlineEditor(hitIdx);
      return;
    }
    if (hitIdx >= 0 && actions[hitIdx]?.tool === "text") {
      const act = actions[hitIdx];
      editingTextIdx = hitIdx;
      selectedActionIdx = -1;
      pendingTextPos = { x: act.x, y: act.y };
      textEditor.value = act.text || "";
      textEditor.style.left = `${act.x}px`;
      textEditor.style.top = `${act.y}px`;
      textEditor.style.color = act.color || strokeColor;
      textEditor.style.fontWeight = act.bold ? "700" : "400";
      textEditor.style.fontStyle = act.italic ? "italic" : "normal";
      textEditor.style.fontSize = `${act.width || groupWidths.text}px`;
      textEditor.classList.remove("hidden");
      setTimeout(() => textEditor.focus(), 10);
      renderUi();
      return;
    }
    finishWithAction("copy");
  }
});

window.addEventListener(
  "wheel",
  (e) => {
    if (e.target && typeof e.target.closest === "function" && e.target.closest("#scroll-thumb-wrap")) {
      return;
    }
    if (phase === "scrolling" || phase === "scroll-done") return;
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
      const cur = groupWidths[activeGroup] || 2.5;
      const step = activeGroup === "text" || activeGroup === "marker" || activeGroup === "mosaic" || activeGroup === "eraser" ? 1 : 0.5;
      const maxW = activeGroup === "text" ? 64 : 36;
      const minW = activeGroup === "text" ? 11 : 1;
      groupWidths[activeGroup] = Math.round(Math.max(minW, Math.min(maxW, cur + dir * step)) * 10) / 10;
      updatePresetButtons();
      if (!textEditor.classList.contains("hidden") && activeGroup === "text") {
        textEditor.style.fontSize = `${groupWidths.text}px`;
      }
      if (activeGroup === "counter") {
        updateCounterGhostPreview();
      }
    }
  },
  { passive: false }
);

window.addEventListener("contextmenu", (e) => e.preventDefault());

btnPresetThin.addEventListener("click", () => {
  if (!activeGroup) return;
  applyToolPreset(activeGroup, "thin", true);
  const spec = TOOL_WIDTH_PRESETS[activeGroup];
  if (spec) showSnipToast(`已切换：${spec.thinLabel} (${spec.thin}px)`, 800);
});
btnPresetThick.addEventListener("click", () => {
  if (!activeGroup) return;
  applyToolPreset(activeGroup, "thick", true);
  const spec = TOOL_WIDTH_PRESETS[activeGroup];
  if (spec) showSnipToast(`已切换：${spec.thickLabel} (${spec.thick}px)`, 800);
});

document.querySelectorAll(".sp-btn[data-group]").forEach((btn) => {
  btn.addEventListener("click", () => {
    commitTextEditor();
    commitCounterInlineEditor();
    const g = btn.dataset.group;
    activeGroup = activeGroup === g ? null : g;
    if (activeGroup) selectedActionIdx = -1;
    updateToolButtons();
    renderUi();
  });
});

btnCounterDec?.addEventListener("click", () => {
  counterState.step(-1);
  syncCounterSubbarUi();
});
btnCounterInc?.addEventListener("click", () => {
  counterState.step(1);
  syncCounterSubbarUi();
});
inputCounterNext?.addEventListener("focus", () => {
  inputCounterNext.select();
});
inputCounterNext?.addEventListener("input", () => {
  const digits = inputCounterNext.value.replace(/[^\d]/g, "").slice(0, 2);
  if (inputCounterNext.value !== digits) inputCounterNext.value = digits;
  const parsed = parsePositiveCounterInt(digits);
  if (parsed !== null) {
    counterState.setNextNum(parsed);
    updateCounterGhostPreview();
  }
});
inputCounterNext?.addEventListener("blur", () => {
  const parsed = parsePositiveCounterInt(inputCounterNext.value);
  if (parsed !== null) {
    counterState.setNextNum(parsed);
  }
  syncCounterSubbarUi();
});
inputCounterNext?.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter" || e.key === "Escape") {
    e.preventDefault();
    if (e.key === "Escape") {
      inputCounterNext.value = String(counterState.nextNum);
    }
    inputCounterNext.blur();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    counterState.step(1);
    inputCounterNext.value = String(counterState.nextNum);
    updateCounterGhostPreview();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    counterState.step(-1);
    inputCounterNext.value = String(counterState.nextNum);
    updateCounterGhostPreview();
  }
});
btnCounterReset?.addEventListener("click", () => {
  counterState.resetToOne();
  syncCounterSubbarUi();
  showSnipToast("序号已归 1（下一笔从 1 开始）", 900);
});
btnCounterLock?.addEventListener("click", () => {
  const nextLocked = counterState.setLocked(!counterState.locked);
  syncCounterSubbarUi();
  showSnipToast(nextLocked ? `已锁定序号 ${counterState.nextNum}` : "已恢复自动递增", 950);
});
btnCounterPerColor?.addEventListener("click", () => {
  const nextPerColor = !counterState.perColor;
  counterState.setPerColor(nextPerColor, actions);
  if (config && config.snip) config.snip.counterPerColor = nextPerColor;
  ipcRenderer.send("snipper-save-counter-prefs", { counterPerColor: nextPerColor });
  syncCounterSubbarUi();
  showSnipToast(nextPerColor ? "已开启：换颜色独立从 1 起跳" : "已关闭：所有颜色连续计数", 1100);
});

counterInlineEditor?.addEventListener("pointerdown", (e) => e.stopPropagation());
counterInlineEditor?.addEventListener("mousedown", (e) => e.stopPropagation());
counterInlineEditor?.addEventListener("dblclick", (e) => e.stopPropagation());
counterInlineEditor?.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") {
    e.preventDefault();
    commitCounterInlineEditor({ cancel: false });
  } else if (e.key === "Escape") {
    e.preventDefault();
    commitCounterInlineEditor({ cancel: true });
  }
});
counterInlineEditor?.addEventListener("blur", () => {
  if (editingCounterIdx >= 0) {
    commitCounterInlineEditor({ cancel: false });
  }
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
document.getElementById("btn-long-snip").addEventListener("click", () => startLongScreenshotMode());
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

document.querySelectorAll(".sp-q-btn[data-quality]").forEach((btn) => {
  btn.addEventListener("click", async (e) => {
    const nextQ = normalizeSnipQuality(btn.dataset.quality);
    syncSnipQualityUi(nextQ);
    if (config && config.snip) config.snip.quality = nextQ;
    if (e.detail > 0) btn.blur(); // Pointer click releases focus so Enter still finishes capture normally
    try {
      await ipcRenderer.invoke("snipper-set-quality", nextQ);
    } catch {}
    const keptH =
      phase === "scroll-done" && trimState.fullPhysH > 0
        ? Math.max(0, trimState.cropBottomPhys - trimState.cropTopPhys)
        : 0;
    if ((nextQ === "low" || nextQ === "medium") && keptH > 16000) {
      showSnipToast(`保存画质：${nextQ === "low" ? "低" : "中"}（超 16,000px 将自动无损 300 DPI PNG 保存）`, 1500);
    } else {
      showSnipToast(`保存画质：${SNIP_QUALITY_LABELS[nextQ] || nextQ}`, 1100);
    }
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const grp = btn.closest('[role="radiogroup"]');
    if (!grp) return;
    const radios = Array.from(grp.querySelectorAll('[role="radio"]'));
    const cur = radios.indexOf(btn);
    if (cur < 0 || radios.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    const nextIdx = e.key === "ArrowRight" ? (cur + 1) % radios.length : (cur - 1 + radios.length) % radios.length;
    radios[nextIdx].focus();
    radios[nextIdx].click();
  });
});

document.getElementById("btn-cancel").addEventListener("click", () => ipcRenderer.send("snipper-cancel"));
document.getElementById("btn-pin").addEventListener("click", () => finishWithAction("pin"));
document.getElementById("btn-save").addEventListener("click", () => finishWithAction("save"));
document.getElementById("btn-copy").addEventListener("click", () => finishWithAction("copy"));

function undoAnnotation() {
  if (undoStack.length === 0) return;
  redoStack.push(cloneActionsList(actions));
  actions = undoStack.pop();
  selectedActionIdx = -1;
  counterState.syncAfterActionsChanged(actions, strokeColor);
  syncCounterSubbarUi();
  invalidateCommittedAnno();
  redrawAnnotations();
  renderUi();
}

function redoAnnotation() {
  if (redoStack.length === 0) return;
  undoStack.push(cloneActionsList(actions));
  actions = redoStack.pop();
  selectedActionIdx = -1;
  counterState.syncAfterActionsChanged(actions, strokeColor);
  syncCounterSubbarUi();
  invalidateCommittedAnno();
  redrawAnnotations();
  renderUi();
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
  commitCounterInlineEditor();
  hideCounterGhostPreview();
  const { dataUrl, rect, physRect } = exportSelectionPngDataUrl();
  ipcRenderer.invoke("snipper-finish", {
    action,
    visualEngine,
    quality: snipQuality,
    imageDataUrl: dataUrl,
    rect,
    physRect,
    displayId: displayInfo?.id,
    displayBounds: displayInfo?.bounds,
    scaleFactor: sf
  });
}

/* =========================================================================
 * Long Screenshot (Manual One-Way Scroll + Post-Scroll Interactive Trim)
 * ========================================================================= */
function positionScrollPanel() {
  if (!sel || !scrollPanel || scrollPanel.classList.contains("hidden")) return;
  const W = viewCssW || window.innerWidth;
  const H = viewCssH || window.innerHeight;
  const GAP = 12;

  const rightSpace = W - (sel.x + sel.w);
  const leftSpace = sel.x;
  const bottomSpace = H - (sel.y + sel.h);

  const useVerticalSide = rightSpace >= 204 || leftSpace >= 204;
  scrollPanel.classList.toggle("compact-horiz", !useVerticalSide);

  const panelW = scrollPanel.offsetWidth || (useVerticalSide ? 192 : 356);
  const panelH = scrollPanel.offsetHeight || (useVerticalSide ? 250 : 76);

  let left = 8;
  let top = 8;
  if (rightSpace >= panelW + GAP) {
    left = Math.min(W - panelW - 6, Math.round(sel.x + sel.w + GAP));
    top = Math.max(8, Math.min(H - panelH - 8, Math.round(sel.y)));
  } else if (leftSpace >= panelW + GAP) {
    left = Math.max(6, Math.round(sel.x - panelW - GAP));
    top = Math.max(8, Math.min(H - panelH - 8, Math.round(sel.y)));
  } else if (bottomSpace >= panelH + GAP) {
    top = Math.min(H - panelH - 6, Math.round(sel.y + sel.h + GAP));
    left = Math.max(8, Math.min(W - panelW - 8, Math.round(sel.x + sel.w - panelW)));
  } else {
    top = Math.max(6, Math.round(sel.y - panelH - GAP));
    left = Math.max(8, Math.min(W - panelW - 8, Math.round(sel.x + sel.w - panelW)));
  }

  scrollPanel.style.left = `${left}px`;
  scrollPanel.style.top = `${top}px`;

  // Report live physical exclusion rect to native WH_MOUSE_LL governor so #scroll-thumb-wrap always scrolls natively
  const dispPhysX = displayInfo?.physBounds?.x ?? Math.round((displayInfo?.bounds?.x || 0) * sf);
  const dispPhysY = displayInfo?.physBounds?.y ?? Math.round((displayInfo?.bounds?.y || 0) * sf);
  const physPanel = {
    left: Math.round(dispPhysX + (left - 6) * sf),
    top: Math.round(dispPhysY + (top - 6) * sf),
    right: Math.round(dispPhysX + (left + panelW + 6) * sf),
    bottom: Math.round(dispPhysY + (top + panelH + 6) * sf)
  };
  lastScrollPanelPhysRect = physPanel;
  const panelKey = `${physPanel.left},${physPanel.top},${physPanel.right},${physPanel.bottom}`;
  if (panelKey !== lastSentScrollPanelRectKey) {
    lastSentScrollPanelRectKey = panelKey;
    ipcRenderer.send("snipper-scroll-panel-rect", physPanel);
  }
}

function getMinTrimKeepPhys() {
  const fullH = Math.max(1, trimState.fullPhysH);
  return Math.min(fullH, Math.max(24, Math.round(28 * (sf || 1))));
}

function updateRailViewportIndicator(scrollTopOverride = null, { force = false } = {}) {
  if (!trimMainScroll || !railViewportBox || trimState.mainCssH <= 0 || trimState.railCssH <= 0) return;
  const GUT = 44;
  const viewH =
    trimState.scrollClientH > 0
      ? trimState.scrollClientH
      : (trimState.scrollClientH = trimMainScroll.clientHeight);
  const scrollY = typeof scrollTopOverride === "number" ? scrollTopOverride : trimMainScroll.scrollTop;
  const visTopCss = Math.max(0, Math.min(trimState.mainCssH, scrollY - GUT));
  const visBotCss = Math.max(visTopCss + 4, Math.min(trimState.mainCssH, scrollY + viewH - GUT));
  const topRatio = visTopCss / trimState.mainCssH;
  const botRatio = visBotCss / trimState.mainCssH;
  const rTop = Math.round(topRatio * trimState.railCssH * 10) / 10;
  const rH = Math.round(Math.max(8, Math.min(trimState.railCssH - rTop, (botRatio - topRatio) * trimState.railCssH)) * 10) / 10;
  if (force || rTop !== trimState.lastRailVpTop) {
    trimState.lastRailVpTop = rTop;
    railViewportBox.style.transform = `translate3d(0, ${rTop}px, 0)`;
  }
  if (force || rH !== trimState.lastRailVpH) {
    trimState.lastRailVpH = rH;
    railViewportBox.style.height = `${rH}px`;
  }
}

function updateTrimModalVisuals({ syncRailViewport = false, force = false } = {}) {
  const fullW = Math.max(1, trimState.fullPhysW);
  const fullH = Math.max(1, trimState.fullPhysH);
  const minKeep = getMinTrimKeepPhys();

  trimState.cropTopPhys = Math.max(0, Math.min(fullH - minKeep, Math.round(trimState.cropTopPhys)));
  trimState.cropBottomPhys = Math.max(
    trimState.cropTopPhys + minKeep,
    Math.min(fullH, Math.round(trimState.cropBottomPhys))
  );

  const unchanged =
    !force &&
    trimState.cropTopPhys === trimState.lastRenderedCropTop &&
    trimState.cropBottomPhys === trimState.lastRenderedCropBot &&
    trimState.mainCssH === trimState.lastRenderedMainH &&
    trimState.railCssH === trimState.lastRenderedRailH;
  if (unchanged) {
    if (syncRailViewport) updateRailViewportIndicator();
    return;
  }
  trimState.lastRenderedCropTop = trimState.cropTopPhys;
  trimState.lastRenderedCropBot = trimState.cropBottomPhys;
  trimState.lastRenderedMainH = trimState.mainCssH;
  trimState.lastRenderedRailH = trimState.railCssH;
  trimState.perfVisualUpdateCount++;

  const keptPhysH = trimState.cropBottomPhys - trimState.cropTopPhys;
  const topRatio = trimState.cropTopPhys / fullH;
  const botRatio = trimState.cropBottomPhys / fullH;
  const spanRatio = Math.max(0.0001, botRatio - topRatio);

  const topMainCss = topRatio * trimState.mainCssH;
  const botMainCss = botRatio * trimState.mainCssH;

  // 100% pure GPU compositor transforms (ZERO top/height layout reflows!)
  if (trimShadeTop) {
    trimShadeTop.style.transform = `scaleY(${topRatio})`;
  }
  if (trimShadeBot) {
    trimShadeBot.style.transform = `scaleY(${Math.max(0, 1 - botRatio)})`;
  }
  if (trimActiveFrame) {
    trimActiveFrame.style.transform = `translate3d(0, ${topMainCss}px, 0) scaleY(${spanRatio})`;
  }
  if (trimHandleTop) {
    trimHandleTop.style.transform = `translate3d(0, ${topMainCss}px, 0)`;
    trimHandleTop.setAttribute("aria-valuenow", String(trimState.cropTopPhys));
  }
  if (trimHandleBot) {
    trimHandleBot.style.transform = `translate3d(0, ${botMainCss}px, 0)`;
    trimHandleBot.setAttribute("aria-valuenow", String(trimState.cropBottomPhys));
  }

  const nextTopLbl =
    trimState.cropTopPhys > 0
      ? `上边界 · 已裁去顶部 ${trimState.cropTopPhys.toLocaleString()} px`
      : "上边界 · 拖动可裁去顶部";
  if (trimLblTop && nextTopLbl !== trimState.lastTopLbl) {
    trimState.lastTopLbl = nextTopLbl;
    trimLblTop.textContent = nextTopLbl;
  }

  const cutBot = fullH - trimState.cropBottomPhys;
  const nextBotLbl =
    cutBot > 0
      ? `下边界 · 已裁去底部 ${cutBot.toLocaleString()} px`
      : "下边界 · 拖动可裁去底部";
  if (trimLblBot && nextBotLbl !== trimState.lastBotLbl) {
    trimState.lastBotLbl = nextBotLbl;
    trimLblBot.textContent = nextBotLbl;
  }

  const topRailCss = topRatio * trimState.railCssH;
  const botRailCss = botRatio * trimState.railCssH;
  if (railShadeTop) {
    railShadeTop.style.transform = `scaleY(${topRatio})`;
  }
  if (railShadeBot) {
    railShadeBot.style.transform = `scaleY(${Math.max(0, 1 - botRatio)})`;
  }
  if (railActiveFrame) {
    railActiveFrame.style.transform = `translate3d(0, ${topRailCss}px, 0) scaleY(${spanRatio})`;
  }
  if (railHandleTop) {
    railHandleTop.style.transform = `translate3d(0, ${topRailCss}px, 0)`;
  }
  if (railHandleBot) {
    railHandleBot.style.transform = `translate3d(0, ${botRailCss}px, 0)`;
  }

  const isTrimmed = trimState.cropTopPhys > 0 || trimState.cropBottomPhys < fullH;
  const nextDimText = isTrimmed
    ? `${fullW} × ${keptPhysH.toLocaleString()} px（原高 ${fullH.toLocaleString()} px）`
    : `${fullW} × ${fullH.toLocaleString()} px`;
  if (trimDimBadge && nextDimText !== trimState.lastDimText) {
    trimState.lastDimText = nextDimText;
    trimDimBadge.textContent = nextDimText;
  }
  const nextResetDisabled = !isTrimmed;
  if (btnTrimReset && nextResetDisabled !== trimState.lastResetDisabled) {
    trimState.lastResetDisabled = nextResetDisabled;
    btnTrimReset.disabled = nextResetDisabled;
  }
  const nextTallHidden = keptPhysH <= 12000;
  if (scrollTallHint && nextTallHidden !== trimState.lastTallHidden) {
    trimState.lastTallHidden = nextTallHidden;
    scrollTallHint.classList.toggle("hidden", nextTallHidden);
  }
  updateScrollSaveButtonLabel();

  if (syncRailViewport) {
    updateRailViewportIndicator(null, { force });
  }
}

function layoutScrollTrimGeometry() {
  if (!scrollTrimModal || scrollTrimModal.classList.contains("hidden")) return;
  const fullW = Math.max(1, trimState.fullPhysW);
  const fullH = Math.max(1, trimState.fullPhysH);
  const W = window.innerWidth || viewCssW || 1280;

  const naturalDipW = Math.max(80, Math.round(fullW / (sf || 1)));
  const maxReadableW = Math.max(260, Math.min(920, Math.floor(W * 0.68)));
  const mainCssW = Math.max(120, Math.min(naturalDipW, maxReadableW));
  const mainScale = mainCssW / fullW;
  const mainCssH = Math.max(40, Math.round(fullH * mainScale));

  trimState.mainCssW = mainCssW;
  trimState.mainCssH = mainCssH;
  if (trimCanvasStage) {
    trimCanvasStage.style.width = `${mainCssW}px`;
    trimCanvasStage.style.height = `${mainCssH}px`;
  }

  const trackRect = trimRailTrack ? trimRailTrack.getBoundingClientRect() : { width: 100, height: 420 };
  const availRailW = Math.max(44, (trackRect.width || 100) - 12);
  const availRailH = Math.max(140, (trackRect.height || 420) - 36);
  const railScale = Math.min(availRailW / fullW, availRailH / fullH);
  const railCssW = Math.max(24, Math.round(fullW * railScale));
  const railCssH = Math.max(44, Math.round(fullH * railScale));

  trimState.railCssW = railCssW;
  trimState.railCssH = railCssH;
  if (trimRailBox) {
    trimRailBox.style.width = `${railCssW}px`;
    trimRailBox.style.height = `${railCssH}px`;
  }

  if (trimMainScroll) {
    trimState.scrollClientH = trimMainScroll.clientHeight;
    trimState.scrollMaxTop = Math.max(0, trimMainScroll.scrollHeight - trimMainScroll.clientHeight);
  }

  updateTrimModalVisuals({ syncRailViewport: true, force: true });
}

function computeScrollTopForPhysY(physY, align = "center") {
  if (!trimMainScroll || trimState.fullPhysH <= 0 || trimState.mainCssH <= 0) return 0;
  const GUT = 44;
  const yCss = (physY / trimState.fullPhysH) * trimState.mainCssH + GUT;
  const vh =
    trimState.scrollClientH > 0
      ? trimState.scrollClientH
      : (trimState.scrollClientH = trimMainScroll.clientHeight);
  let target = 0;
  if (align === "top") {
    target = yCss - 52;
  } else if (align === "bottom") {
    target = yCss - vh + 64;
  } else {
    target = yCss - vh * 0.5;
  }
  return Math.max(0, Math.min(Math.max(0, trimState.scrollMaxTop), Math.round(target)));
}

function scrollMainPreviewToPhysY(physY, align = "center") {
  if (!trimMainScroll || trimState.fullPhysH <= 0 || trimState.mainCssH <= 0) return;
  const nextTop = computeScrollTopForPhysY(physY, align);
  trimState.programmaticScrollTop = nextTop;
  trimMainScroll.scrollTop = nextTop;
  updateRailViewportIndicator(nextTop);
}

function openScrollTrimModal(st) {
  if (!st || !scrollTrimModal) return;
  endTrimDrag({ commitPending: false });
  scrollUiState = st;
  if (scrollPanel) scrollPanel.classList.add("hidden");
  scrollTrimModal.classList.remove("hidden");

  const fullW = Math.max(1, Number(st.finalized?.width || st.width || 1));
  const fullH = Math.max(1, Number(st.finalized?.height || st.totalHeight || 1));
  trimState.fullPhysW = fullW;
  trimState.fullPhysH = fullH;
  trimState.cropTopPhys = 0;
  trimState.cropBottomPhys = fullH;
  trimState.scrollClientH = 0;
  trimState.scrollMaxTop = 0;
  trimState.programmaticScrollTop = null;
  trimState.lastRenderedCropTop = -1;
  trimState.lastRenderedCropBot = -1;
  trimState.lastRenderedMainH = -1;
  trimState.lastRenderedRailH = -1;
  trimState.lastRailVpTop = -1;
  trimState.lastRailVpH = -1;
  trimState.lastTopLbl = "";
  trimState.lastBotLbl = "";
  trimState.lastDimText = "";
  trimState.lastResetDisabled = null;
  trimState.lastTallHidden = null;
  trimState.perfVisualUpdateCount = 0;

  const fullImgSrc = st.finalized?.previewFileUrl || st.previewDataUrl || "";
  const thumbImgSrc = st.previewDataUrl || fullImgSrc;
  if (trimMainImg && fullImgSrc) trimMainImg.src = fullImgSrc;
  if (trimRailImg && thumbImgSrc) trimRailImg.src = thumbImgSrc;

  requestAnimationFrame(() => {
    layoutScrollTrimGeometry();
    const dir = st.finalized?.lockedDirection || st.lockedDirection || "down";
    if (trimMainScroll) {
      const initTop = dir === "up" ? 0 : trimState.scrollMaxTop;
      trimState.programmaticScrollTop = initTop;
      trimMainScroll.scrollTop = initTop;
      updateRailViewportIndicator(initTop, { force: true });
    }
  });
}

// Programmatic helper for --test-port E2E verification of trim handles & cropped delivery
window.__hcutSetScrollTrimRange = (topPhys, bottomPhys) => {
  if (trimState.fullPhysH <= 0) return { ok: false };
  if (typeof topPhys === "number") trimState.cropTopPhys = topPhys;
  if (typeof bottomPhys === "number") trimState.cropBottomPhys = bottomPhys;
  updateTrimModalVisuals({ syncRailViewport: true, force: true });
  return {
    ok: true,
    fullPhysW: trimState.fullPhysW,
    fullPhysH: trimState.fullPhysH,
    cropTopPhys: trimState.cropTopPhys,
    cropBottomPhys: trimState.cropBottomPhys,
    keptPhysH: trimState.cropBottomPhys - trimState.cropTopPhys
  };
};

function computeTrimCropAtY(mode, clientY, scrollTopVal) {
  const fullH = Math.max(1, trimState.fullPhysH);
  const minKeep = getMinTrimKeepPhys();
  const effectiveY = clientY - trimState.dragGrabOffsetCss;
  let nextTop = trimState.cropTopPhys;
  let nextBot = trimState.cropBottomPhys;
  let nextScrollTop = null;

  if ((mode === "main-top" || mode === "main-bot") && trimState.mainCssH > 0) {
    const stageTopNow = trimState.dragStageTopAtScroll0 - scrollTopVal;
    const relCss = Math.max(0, Math.min(trimState.mainCssH, effectiveY - stageTopNow));
    const physY = Math.round((relCss / trimState.mainCssH) * fullH);
    if (mode === "main-top") {
      nextTop = Math.max(0, Math.min(trimState.cropBottomPhys - minKeep, physY));
    } else {
      nextBot = Math.min(fullH, Math.max(trimState.cropTopPhys + minKeep, physY));
    }
  } else if (
    (mode === "rail-top" || mode === "rail-bot" || mode === "rail-pan") &&
    trimState.railCssH > 0 &&
    trimState.dragRailRect
  ) {
    const relCss = Math.max(0, Math.min(trimState.railCssH, effectiveY - trimState.dragRailRect.top));
    const physY = Math.round((relCss / trimState.railCssH) * fullH);
    if (mode === "rail-top") {
      nextTop = Math.max(0, Math.min(trimState.cropBottomPhys - minKeep, physY));
      nextScrollTop = computeScrollTopForPhysY(nextTop, "center");
    } else if (mode === "rail-bot") {
      nextBot = Math.min(fullH, Math.max(trimState.cropTopPhys + minKeep, physY));
      nextScrollTop = computeScrollTopForPhysY(nextBot, "center");
    } else {
      nextScrollTop = computeScrollTopForPhysY(physY, "center");
    }
  }

  return { nextTop, nextBot, nextScrollTop };
}

function scheduleTrimFrame() {
  if (trimFrameRaf) return;
  trimFrameRaf = requestAnimationFrame(runTrimFrame);
}

// Single unified Read-Then-Write rAF scheduler for pointer drag, edge auto-scroll, wheel scroll & minimap sync.
// Guarantees <= 1 visual update per VSync and ZERO read-after-write synchronous layout thrashing!
function runTrimFrame(nowTs) {
  trimFrameRaf = 0;
  const mode = trimState.dragging;
  const hadScrollDirty = trimState.dirtyScroll;
  trimState.dirtyScroll = false;

  // === PHASE 1: READ ONLY ===
  let scrollTopNow = trimMainScroll ? trimMainScroll.scrollTop : 0;
  let writeScrollTop = null;
  let needRailVpSync = hadScrollDirty;
  let continueAutoScroll = false;

  if (mode && trimState.fullPhysH > 0) {
    const activeY = trimState.pendingClientY !== null ? trimState.pendingClientY : trimState.lastClientY;
    trimState.pendingClientY = null;

    // Edge auto-scroll activates ONLY after genuine pointer movement (>= 3px),
    // checks effective cut-line Y (so holding the exterior pill near "看顶部" never drifts!),
    // normalizes speed by frame delta (consistent across 60Hz/144Hz/240Hz), and halts at crop limits.
    if (
      (mode === "main-top" || mode === "main-bot") &&
      trimState.dragMoved &&
      trimMainScroll &&
      trimState.dragScrollRect
    ) {
      const sr = trimState.dragScrollRect;
      const EDGE = 48;
      const effectiveY = activeY - trimState.dragGrabOffsetCss;
      let edgeNorm = 0;
      if (effectiveY < sr.top + EDGE) {
        edgeNorm = -Math.min(1.5, (sr.top + EDGE - effectiveY) / EDGE);
      } else if (effectiveY > sr.bottom - EDGE) {
        edgeNorm = Math.min(1.5, (effectiveY - (sr.bottom - EDGE)) / EDGE);
      }

      if (edgeNorm !== 0) {
        const minKeep = getMinTrimKeepPhys();
        const atLimit =
          (mode === "main-top" &&
            ((edgeNorm < 0 && trimState.cropTopPhys <= 0) ||
              (edgeNorm > 0 && trimState.cropTopPhys >= trimState.cropBottomPhys - minKeep))) ||
          (mode === "main-bot" &&
            ((edgeNorm < 0 && trimState.cropBottomPhys <= trimState.cropTopPhys + minKeep) ||
              (edgeNorm > 0 && trimState.cropBottomPhys >= trimState.fullPhysH)));
        const canScrollInDir =
          (edgeNorm < 0 && scrollTopNow > 0) ||
          (edgeNorm > 0 && scrollTopNow < trimState.scrollMaxTop);

        if (!atLimit && canScrollInDir) {
          const dtMs =
            trimState.lastAutoScrollTs > 0
              ? Math.min(50, Math.max(4, nowTs - trimState.lastAutoScrollTs))
              : 16.67;
          trimState.lastAutoScrollTs = nowTs;
          const rawDelta = edgeNorm * 1080 * (dtMs / 1000);
          const delta = edgeNorm < 0 ? Math.min(-1, Math.floor(rawDelta)) : Math.max(1, Math.ceil(rawDelta));
          const clampedNext = Math.max(0, Math.min(trimState.scrollMaxTop, scrollTopNow + delta));
          if (clampedNext !== scrollTopNow) {
            scrollTopNow = clampedNext;
            writeScrollTop = clampedNext;
            needRailVpSync = true;
            continueAutoScroll = true;
          }
        } else {
          trimState.lastAutoScrollTs = 0;
        }
      } else {
        trimState.lastAutoScrollTs = 0;
      }
    } else {
      trimState.lastAutoScrollTs = 0;
    }

    const res = computeTrimCropAtY(mode, activeY, scrollTopNow);
    trimState.cropTopPhys = res.nextTop;
    trimState.cropBottomPhys = res.nextBot;
    if (res.nextScrollTop !== null && res.nextScrollTop !== scrollTopNow) {
      scrollTopNow = res.nextScrollTop;
      writeScrollTop = res.nextScrollTop;
      needRailVpSync = true;
    }
  } else {
    trimState.lastAutoScrollTs = 0;
  }

  // === PHASE 2: WRITE ONLY ===
  if (writeScrollTop !== null && trimMainScroll) {
    trimState.programmaticScrollTop = writeScrollTop;
    trimMainScroll.scrollTop = writeScrollTop;
  }
  if (mode) {
    updateTrimModalVisuals({ syncRailViewport: false });
  }
  if (needRailVpSync) {
    updateRailViewportIndicator(scrollTopNow);
  }

  // === PHASE 3: Re-schedule ONLY while actively edge auto-scrolling ===
  if (continueAutoScroll && trimState.dragging) {
    scheduleTrimFrame();
  }
}

function resolveRailHandleSelection(preferredMode, e) {
  if (!trimRailBox || trimState.railCssH <= 0 || trimState.fullPhysH <= 0) {
    return { mode: preferredMode, el: preferredMode === "rail-top" ? railHandleTop : railHandleBot };
  }
  const r = trimRailBox.getBoundingClientRect();
  const fullH = Math.max(1, trimState.fullPhysH);
  const topY = r.top + (trimState.cropTopPhys / fullH) * trimState.railCssH;
  const botY = r.top + (trimState.cropBottomPhys / fullH) * trimState.railCssH;
  if (botY - topY < 16) {
    const midY = (topY + botY) * 0.5;
    const pickTop = e.clientY <= midY;
    return { mode: pickTop ? "rail-top" : "rail-bot", el: pickTop ? railHandleTop : railHandleBot };
  }
  return { mode: preferredMode, el: preferredMode === "rail-top" ? railHandleTop : railHandleBot };
}

function beginTrimDrag(mode, e, handleEl) {
  if (e.button !== undefined && e.button !== 0) return;
  // Ignore secondary concurrent pointers while an active drag is already in progress
  if (trimState.dragging) return;
  e.preventDefault();
  e.stopPropagation();

  trimState.dragging = mode;
  trimState.dragStartClientY = e.clientY;
  trimState.dragMoved = false;
  trimState.lastClientY = e.clientY;
  trimState.pendingClientY = null;
  trimState.lastAutoScrollTs = 0;
  trimState.dragPointerId = typeof e.pointerId === "number" ? e.pointerId : null;
  trimState.dragCaptureEl = handleEl || null;

  // Cache DOM rects & scroll bounds ONCE on pointerdown so 1000Hz pointermove does ZERO synchronous layout reflows!
  let stageRectTop = 0;
  if (trimCanvasStage && trimMainScroll) {
    stageRectTop = trimCanvasStage.getBoundingClientRect().top;
    const curScrollTop = trimMainScroll.scrollTop;
    trimState.dragStageTopAtScroll0 = stageRectTop + curScrollTop;
    trimState.dragScrollRect = trimMainScroll.getBoundingClientRect();
    trimState.scrollClientH = trimMainScroll.clientHeight;
    trimState.scrollMaxTop = Math.max(0, trimMainScroll.scrollHeight - trimMainScroll.clientHeight);
  }
  if (trimRailBox) {
    trimState.dragRailRect = trimRailBox.getBoundingClientRect();
  }

  // Zero-jump grab offset: clicking the offset exterior pill never jumps the cut hairline on pointerdown!
  const fullH = Math.max(1, trimState.fullPhysH);
  if (mode === "main-top" && trimState.mainCssH > 0) {
    const lineScreenY = stageRectTop + (trimState.cropTopPhys / fullH) * trimState.mainCssH;
    trimState.dragGrabOffsetCss = e.clientY - lineScreenY;
  } else if (mode === "main-bot" && trimState.mainCssH > 0) {
    const lineScreenY = stageRectTop + (trimState.cropBottomPhys / fullH) * trimState.mainCssH;
    trimState.dragGrabOffsetCss = e.clientY - lineScreenY;
  } else if (mode === "rail-top" && trimState.dragRailRect && trimState.railCssH > 0) {
    const lineScreenY = trimState.dragRailRect.top + (trimState.cropTopPhys / fullH) * trimState.railCssH;
    trimState.dragGrabOffsetCss = e.clientY - lineScreenY;
  } else if (mode === "rail-bot" && trimState.dragRailRect && trimState.railCssH > 0) {
    const lineScreenY = trimState.dragRailRect.top + (trimState.cropBottomPhys / fullH) * trimState.railCssH;
    trimState.dragGrabOffsetCss = e.clientY - lineScreenY;
  } else {
    trimState.dragGrabOffsetCss = 0;
  }

  if (handleEl) {
    handleEl.classList.add("dragging");
    if (trimState.dragPointerId !== null && typeof handleEl.setPointerCapture === "function") {
      try {
        handleEl.setPointerCapture(trimState.dragPointerId);
      } catch {}
    }
  }
  if (mode === "rail-pan") {
    trimState.pendingClientY = e.clientY;
    scheduleTrimFrame();
  }
}

for (const el of [trimHandleTop, trimHandleBot, railHandleTop, railHandleBot, trimRailBox]) {
  el?.addEventListener("lostpointercapture", (e) => {
    if (!trimState.dragging) return;
    if (e.currentTarget !== trimState.dragCaptureEl) return;
    if (trimState.dragPointerId !== null && typeof e.pointerId === "number" && e.pointerId !== trimState.dragPointerId) {
      return;
    }
    endTrimDrag({ commitPending: true });
  });
}
trimHandleTop?.addEventListener("pointerdown", (e) => beginTrimDrag("main-top", e, trimHandleTop));
trimHandleBot?.addEventListener("pointerdown", (e) => beginTrimDrag("main-bot", e, trimHandleBot));
railHandleTop?.addEventListener("pointerdown", (e) => {
  const picked = resolveRailHandleSelection("rail-top", e);
  beginTrimDrag(picked.mode, e, picked.el);
});
railHandleBot?.addEventListener("pointerdown", (e) => {
  const picked = resolveRailHandleSelection("rail-bot", e);
  beginTrimDrag(picked.mode, e, picked.el);
});
trimRailBox?.addEventListener("pointerdown", (e) => {
  if (e.target && typeof e.target.closest === "function" && e.target.closest(".stm-rail-handle")) return;
  beginTrimDrag("rail-pan", e, trimRailBox);
});

window.addEventListener(
  "pointermove",
  (e) => {
    if (!trimState.dragging) return;
    // Strict active pointer isolation FIRST so secondary pointers cannot disturb or terminate active drag!
    if (trimState.dragPointerId !== null && typeof e.pointerId === "number" && e.pointerId !== trimState.dragPointerId) {
      return;
    }
    // Failsafe: if primary mouse button was released outside our window/iframe, release drag immediately!
    if (typeof e.buttons === "number" && (e.buttons & 1) === 0) {
      endTrimDrag({ commitPending: true, finalClientY: e.clientY });
      return;
    }
    if (!trimState.dragMoved && Math.abs(e.clientY - trimState.dragStartClientY) >= 3) {
      trimState.dragMoved = true;
    }
    trimState.lastClientY = e.clientY;
    trimState.pendingClientY = e.clientY;
    scheduleTrimFrame();
  },
  true
);

window.addEventListener(
  "pointerup",
  (e) => {
    if (!trimState.dragging) return;
    if (trimState.dragPointerId !== null && typeof e.pointerId === "number" && e.pointerId !== trimState.dragPointerId) {
      return;
    }
    endTrimDrag({ commitPending: true, finalClientY: e.clientY });
  },
  true
);
window.addEventListener(
  "pointercancel",
  (e) => {
    if (!trimState.dragging) return;
    if (trimState.dragPointerId !== null && typeof e.pointerId === "number" && e.pointerId !== trimState.dragPointerId) {
      return;
    }
    endTrimDrag({ commitPending: true });
  },
  true
);
window.addEventListener(
  "mouseup",
  (e) => {
    if (!trimState.dragging) return;
    if (e.button !== undefined && e.button !== 0) return;
    endTrimDrag({ commitPending: true, finalClientY: e.clientY });
  },
  true
);
window.addEventListener("blur", () => { if (trimState.dragging) endTrimDrag({ commitPending: true }); });
document.addEventListener("visibilitychange", () => { if (trimState.dragging) endTrimDrag({ commitPending: true }); });

trimMainScroll?.addEventListener(
  "scroll",
  () => {
    if (
      trimState.programmaticScrollTop !== null &&
      Math.abs(trimMainScroll.scrollTop - trimState.programmaticScrollTop) <= 1
    ) {
      trimState.programmaticScrollTop = null;
      return;
    }
    trimState.programmaticScrollTop = null;
    trimState.dirtyScroll = true;
    scheduleTrimFrame();
  },
  { passive: true }
);
window.addEventListener("resize", () => {
  if (phase === "scroll-done") {
    if (trimState.dragging) endTrimDrag({ commitPending: true });
    layoutScrollTrimGeometry();
  }
});

btnTrimJumpTop?.addEventListener("click", () => scrollMainPreviewToPhysY(trimState.cropTopPhys, "top"));
btnTrimJumpBot?.addEventListener("click", () => scrollMainPreviewToPhysY(trimState.cropBottomPhys, "bottom"));
btnTrimReset?.addEventListener("click", () => {
  endTrimDrag({ commitPending: false });
  trimState.cropTopPhys = 0;
  trimState.cropBottomPhys = trimState.fullPhysH;
  updateTrimModalVisuals({ syncRailViewport: true, force: true });
});

function applyScrollUiState(st) {
  if (!st) return;
  scrollUiState = st;

  if (st.status === "ready" || phase === "scroll-done") {
    openScrollTrimModal(st);
    return;
  }

  if (!scrollPanel) return;
  const hPx = Number(st.totalHeight || 0);
  const frames = Number(st.frameCount || 1);
  scrollMetrics.textContent = `${hPx.toLocaleString()} px · ${frames} 帧`;

  let pillCls = "scp-status scp-manual";
  let pillTxt = "请单向滚动页面";
  const govClamping = Boolean(st.speedGovernor?.clamping);
  const isLost = Boolean(st.fastScrollWarning || st.lostOverlap);
  const isReanchorReady = Boolean(st.reanchorReady);
  const dirWord = st.lockedDirection === "up" ? "向上" : "向下";
  const backWord = st.lockedDirection === "up" ? "向下" : "向上";

  if (isReanchorReady) {
    pillCls = "scp-status scp-end";
    pillTxt = "已找回衔接位置";
  } else if (isLost) {
    pillCls = "scp-status scp-warn";
    pillTxt = "滚动过快，衔接中断";
  } else if (st.reverseScrollWarning) {
    pillCls = "scp-status scp-warn";
    pillTxt = `禁止回滚 · 请继续${dirWord}滚`;
  } else if (st.reachedEnd || st.status === "reached-end") {
    pillCls = "scp-status scp-end";
    pillTxt = st.reachedMaxHeight ? "已达 30,000px 上限" : "已到尽头，可点完成";
  } else if (govClamping) {
    pillCls = "scp-status scp-governor";
    pillTxt = "已按安全上限匀速采集";
  } else if (st.lockedDirection === "down") {
    pillCls = "scp-status scp-auto";
    pillTxt = "已锁定单向向下采集";
  } else if (st.lockedDirection === "up") {
    pillCls = "scp-status scp-auto";
    pillTxt = "已锁定单向向上采集";
  }
  scrollStatusPill.className = pillCls;
  scrollStatusText.textContent = pillTxt;

  if (btnScrollReanchor) {
    btnScrollReanchor.classList.toggle("hidden", !(isLost && !isReanchorReady));
  }

  if (scrollDirHint) {
    if (isReanchorReady) {
      scrollDirHint.textContent = `已找回衔接位置，继续${dirWord}滚动即可续录`;
    } else if (isLost) {
      scrollDirHint.textContent = `可${backWord}回滚找回衔接位，或点「在此处续接」`;
    } else if (st.reverseScrollWarning) {
      scrollDirHint.textContent = "已忽略反向滚动，多截内容可在完成后上下裁切";
    } else if (govClamping) {
      scrollDirHint.textContent = "已自动锁定安全滚速防断层 · 继续同向滚动即可";
    } else if (st.lockedDirection === "down") {
      scrollDirHint.textContent = "继续向下滚动采集 · 点完成进入上下长度裁切";
    } else if (st.lockedDirection === "up") {
      scrollDirHint.textContent = "继续向上滚动采集 · 点完成进入上下长度裁切";
    } else {
      scrollDirHint.textContent = "只朝同一方向滚动 · 多截内容完成后可上下裁切";
    }
  }

  if (st.previewDataUrl && scrollThumbImg) {
    scrollThumbImg.onload = () => {
      if (scrollThumbWrap) {
        scrollThumbWrap.scrollTop = st.lockedDirection === "up" ? 0 : scrollThumbWrap.scrollHeight;
      }
      positionScrollPanel();
    };
    scrollThumbImg.src = st.previewDataUrl;
  }

  positionScrollPanel();
}

async function startLongScreenshotMode() {
  if (scrollBusy || phase !== "locked" || !sel) return;
  commitTextEditor();

  // Ensure selection is large enough for reliable overlap stitching
  let targetSel = snapRectToPhys(sel);
  if (targetSel.physW < 80 || targetSel.physH < 90) {
    showSnipToast("长截图选区过小，请框选至少 80 × 90 像素的滚动区域", 1600);
    return;
  }

  // Guarantee floating control panel ALWAYS has room strictly OUTSIDE sel so it never occludes sel!
  const W = viewCssW || window.innerWidth;
  const H = viewCssH || window.innerHeight;
  const rSpace = W - (targetSel.x + targetSel.w);
  const lSpace = targetSel.x;
  const bSpace = H - (targetSel.y + targetSel.h);
  const tSpace = targetSel.y;
  if (rSpace < 206 && lSpace < 206 && bSpace < 92 && tSpace < 92) {
    const trimmedW = Math.max(120, W - targetSel.x - 208);
    targetSel = snapRectToPhys({ x: targetSel.x, y: targetSel.y, w: trimmedW, h: targetSel.h });
    showSnipToast("已为长截图控制栏预留侧边空间，避免遮挡录制区", 1500);
  }
  sel = targetSel;

  scrollBusy = true;
  scrollPanelHovering = false;
  activeGroup = null;
  selectedActionIdx = -1;
  phase = "scrolling";
  document.body.classList.add("snip-scrolling");

  // Clear frozen desktop snapshot & annotations so Snipper becomes a 100% live transparent hollow recording frame!
  bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
  annoCtx.clearRect(0, 0, viewCssW + 4, viewCssH + 4);
  if (scrollTrimModal) scrollTrimModal.classList.add("hidden");
  if (btnScrollReanchor) btnScrollReanchor.classList.add("hidden");
  scrollPanel.classList.remove("hidden");
  if (scrollRecActions) scrollRecActions.classList.remove("hidden");
  renderUi(true);
  positionScrollPanel();

  // Wait 2 rAFs + compositor present so cleared bgCanvas & dim mask are 100% committed to DWM before Frame 0!
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 24));

  const dispPhysX = displayInfo?.physBounds?.x ?? Math.round((displayInfo?.bounds?.x || 0) * sf);
  const dispPhysY = displayInfo?.physBounds?.y ?? Math.round((displayInfo?.bounds?.y || 0) * sf);
  const physRect = {
    x: dispPhysX + sel.physX0,
    y: dispPhysY + sel.physY0,
    w: sel.physW,
    h: sel.physH
  };

  try {
    const res = await ipcRenderer.invoke("snipper-scroll-start", {
      sessionId,
      displayId: displayInfo?.id,
      displayBounds: displayInfo?.bounds,
      scaleFactor: sf,
      rect: { x: sel.x, y: sel.y, w: sel.w, h: sel.h },
      physRect,
      panelPhysRect: lastScrollPanelPhysRect
    });
    if (!res || !res.ok) {
      showSnipToast(`无法启动长截图: ${res?.error || "未知错误"}`, 1800);
      await ipcRenderer.invoke("snipper-scroll-cancel");
      return;
    }
    if (res.state) applyScrollUiState(res.state);
  } finally {
    scrollBusy = false;
  }
}

async function forceReanchorLongScreenshot() {
  if (scrollBusy || phase !== "scrolling") return;
  scrollBusy = true;
  try {
    const res = await ipcRenderer.invoke("snipper-scroll-force-reanchor");
    if (res && res.ok && res.state) {
      applyScrollUiState(res.state);
      showSnipToast("已从当前位置续接，继续滚动即可", 1300);
    }
  } finally {
    scrollBusy = false;
  }
}

async function completeLongScreenshotRecording() {
  if (scrollBusy || phase !== "scrolling") return;
  scrollBusy = true;
  try {
    const res = await ipcRenderer.invoke("snipper-scroll-finalize");
    if (res && res.ok && res.state) {
      phase = "scroll-done";
      renderUi(true);
      openScrollTrimModal(res.state);
    }
  } finally {
    scrollBusy = false;
  }
}

async function deliverLongScreenshot(action) {
  if (scrollBusy || (phase !== "scrolling" && phase !== "scroll-done")) return;
  endTrimDrag({ commitPending: true });
  scrollBusy = true;
  try {
    const payload = { action, quality: snipQuality };
    if (trimState.fullPhysH > 0) {
      payload.cropTop = trimState.cropTopPhys;
      payload.cropBottom = trimState.cropBottomPhys;
    }
    await ipcRenderer.invoke("snipper-scroll-deliver", payload);
  } finally {
    scrollBusy = false;
  }
}

async function cancelLongScreenshot() {
  if (phase !== "scrolling" && phase !== "scroll-done") return;
  endTrimDrag({ commitPending: false });
  await ipcRenderer.invoke("snipper-scroll-cancel");
}

ipcRenderer.on("snipper-scroll-progress", (_e, { state }) => {
  if (phase !== "scrolling" && phase !== "scroll-done") return;
  applyScrollUiState(state);
});

ipcRenderer.on("snipper-scroll-finalized", (_e, { state }) => {
  if (phase !== "scrolling" && phase !== "scroll-done") return;
  phase = "scroll-done";
  renderUi(true);
  openScrollTrimModal(state);
});

scrollPanel?.addEventListener("mouseenter", () => {
  if (phase === "scrolling" && !scrollPanelHovering) {
    scrollPanelHovering = true;
    ipcRenderer.send("snipper-scroll-panel-hover", true);
  }
});
scrollPanel?.addEventListener("mouseleave", () => {
  if (phase === "scrolling" && scrollPanelHovering) {
    scrollPanelHovering = false;
    ipcRenderer.send("snipper-scroll-panel-hover", false);
  }
});

document.getElementById("btn-scroll-reanchor")?.addEventListener("click", () => forceReanchorLongScreenshot());
document.getElementById("btn-scroll-done")?.addEventListener("click", () => completeLongScreenshotRecording());
document.getElementById("btn-scroll-cancel")?.addEventListener("click", () => cancelLongScreenshot());
document.getElementById("btn-scroll-copy")?.addEventListener("click", () => deliverLongScreenshot("copy"));
document.getElementById("btn-scroll-save")?.addEventListener("click", () => deliverLongScreenshot("save"));
document.getElementById("btn-scroll-pin")?.addEventListener("click", () => deliverLongScreenshot("pin"));
document.getElementById("btn-scroll-ocr")?.addEventListener("click", () => deliverLongScreenshot("ocr"));
document.getElementById("btn-scroll-discard")?.addEventListener("click", () => cancelLongScreenshot());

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
  if (
    !textEditor.classList.contains("hidden") ||
    (counterInlineEditor && !counterInlineEditor.classList.contains("hidden")) ||
    document.activeElement === cpHexInput ||
    document.activeElement === inputCounterNext
  ) {
    return;
  }

  if (e.key === "Alt" && activeGroup === "counter" && !counterAltHeld) {
    counterAltHeld = true;
    updateCounterGhostPreview();
  }

  if (phase === "scrolling") {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelLongScreenshot();
    } else if (e.key === "Enter") {
      e.preventDefault();
      completeLongScreenshotRecording();
    }
    return;
  }

  if (phase === "scroll-done") {
    const activeIsInteractiveBtn = Boolean(document.activeElement && document.activeElement.closest(".stm-footer button"));
    if (e.key === "Escape") {
      e.preventDefault();
      cancelLongScreenshot();
    } else if ((e.key === "Enter" && !activeIsInteractiveBtn) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c")) {
      e.preventDefault();
      deliverLongScreenshot("copy");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      deliverLongScreenshot("save");
    } else if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "t") || e.key === "F3") {
      e.preventDefault();
      deliverLongScreenshot("pin");
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      deliverLongScreenshot("ocr");
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "r") {
      e.preventDefault();
      endTrimDrag({ commitPending: false });
      trimState.cropTopPhys = 0;
      trimState.cropBottomPhys = trimState.fullPhysH;
      updateTrimModalVisuals({ syncRailViewport: true, force: true });
    } else if (e.key === "Home" && trimMainScroll) {
      e.preventDefault();
      trimMainScroll.scrollTop = 0;
    } else if (e.key === "End" && trimMainScroll) {
      e.preventDefault();
      trimMainScroll.scrollTop = trimMainScroll.scrollHeight;
    }
    return;
  }

  if (e.key === "Escape") {
    ipcRenderer.send("snipper-cancel", { forceCloseAll: Boolean(e.shiftKey) });
    return;
  }

  if ((e.key === "Delete" || e.key === "Backspace") && phase === "locked" && !activeGroup && selectedActionIdx >= 0) {
    e.preventDefault();
    deleteSelectedAction();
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
    if (document.activeElement && document.activeElement.closest('#paintbar button, [role="radiogroup"]')) {
      return; // Let focused toolbar/radio button handle Enter natively instead of hijacking to copy
    }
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
    const stepX = (e.shiftKey ? 10 : 1) / scaleX;
    const stepY = (e.shiftKey ? 10 : 1) / scaleY;
    // If an annotation element is selected, nudge the selected element inside sel!
    if (!e.ctrlKey && !activeGroup && selectedActionIdx >= 0 && selectedActionIdx < actions.length) {
      const dx = e.key === "ArrowLeft" ? -stepX : e.key === "ArrowRight" ? stepX : 0;
      const dy = e.key === "ArrowUp" ? -stepY : e.key === "ArrowDown" ? stepY : 0;
      const orig = cloneActionItem(actions[selectedActionIdx]);
      const b0 = getActionBounds(orig);
      const { next, cdx, cdy } = translateActionClamped(orig, b0, dx, dy);
      if (Math.abs(cdx) > 1e-4 || Math.abs(cdy) > 1e-4) {
        pushUndoSnapshot();
        actions[selectedActionIdx] = next;
        invalidateCommittedAnno();
        redrawAnnotations();
        renderUi();
      }
      return;
    }
    // Block moving the selection frame once annotations exist; allow Ctrl+Arrow edge resize clamped to annotation envelope!
    if (!e.ctrlKey && actions.length > 0) return;
    const next = { ...sel };
    if (e.ctrlKey) {
      const env = actions.length > 0 ? getAllAnnotationsEnvelope() : null;
      if (e.key === "ArrowLeft") next.w = Math.max(1 / scaleX, next.w - stepX);
      if (e.key === "ArrowRight") next.w += stepX;
      if (e.key === "ArrowUp") next.h = Math.max(1 / scaleY, next.h - stepY);
      if (e.key === "ArrowDown") next.h += stepY;
      if (env) {
        next.w = Math.max(next.w, env.x1 - next.x);
        next.h = Math.max(next.h, env.y1 - next.y);
      }
    } else {
      if (e.key === "ArrowLeft") next.x -= stepX;
      if (e.key === "ArrowRight") next.x += stepX;
      if (e.key === "ArrowUp") next.y -= stepY;
      if (e.key === "ArrowDown") next.y += stepY;
    }
    sel = snapRectToPhys(clampRectToScreen(next));
    invalidateCommittedAnno();
    renderUi();
    if (actions.length > 0) redrawAnnotations();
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
    if (activeGroup === "counter" && /^[1-9]$/.test(k)) {
      e.preventDefault();
      counterState.setNextNum(Number(k));
      syncCounterSubbarUi();
      showSnipToast(`下一个序号：${k}`, 700);
    } else if (k === "1" && activeGroup && TOOL_WIDTH_PRESETS[activeGroup]) {
      applyToolPreset(activeGroup, "thin", true);
      const spec = TOOL_WIDTH_PRESETS[activeGroup];
      showSnipToast(`已切换：${spec.thinLabel} (${spec.thin}px)`, 800);
    } else if (k === "2" && activeGroup && TOOL_WIDTH_PRESETS[activeGroup]) {
      applyToolPreset(activeGroup, "thick", true);
      const spec = TOOL_WIDTH_PRESETS[activeGroup];
      showSnipToast(`已切换：${spec.thickLabel} (${spec.thick}px)`, 800);
    } else if (k === "l") startLongScreenshotMode();
    else if (k === "o") finishWithAction("ocr");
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
  if (e.key === "Alt" && counterAltHeld) {
    counterAltHeld = false;
    updateCounterGhostPreview();
  }
  if (
    e.key === "Shift" &&
    !shiftUsedInAction &&
    textEditor.classList.contains("hidden") &&
    (!counterInlineEditor || counterInlineEditor.classList.contains("hidden")) &&
    document.activeElement !== cpHexInput &&
    document.activeElement !== inputCounterNext
  ) {
    useHexColor = !useHexColor;
    renderUi();
  }
});

window.addEventListener("blur", () => {
  if (counterAltHeld) {
    counterAltHeld = false;
    updateCounterGhostPreview();
  }
});
