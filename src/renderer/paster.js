"use strict";

const { ipcRenderer } = require("electron");
const { buildSpatialOcrModel, attachOcrLiveSelection, smartCleanNewlines } = require("../ocr-live-selection");

const TRANSLATE_ENGINE_IDS = new Set(["google_ai_tr", "google_tr", "deepl", "baidu_tr", "bing_dict"]);

const pinFrame = document.getElementById("pin-frame");
const contentWrap = document.getElementById("content-wrap");
const pinScrollInner = document.getElementById("pin-scroll-inner");
const pinScrollTrack = document.getElementById("pin-scroll-track");
const pinScrollThumb = document.getElementById("pin-scroll-thumb");
const pinImg = document.getElementById("pin-img");
const pinTextCard = document.getElementById("pin-text-card");
const pinColorCard = document.getElementById("pin-color-card");
const ocrLayer = document.getElementById("ocr-layer");
const hudPill = document.getElementById("hud-pill");
const hoverBar = document.getElementById("hover-bar");
const selBar = document.getElementById("sel-bar");
const sbNobrBtn = document.getElementById("sb-nobr");
const btnLiveOcr = document.getElementById("btn-live-ocr");
const btnAutoSearch = document.getElementById("btn-auto-search");
const btnToStudio = document.getElementById("btn-to-studio");

let pinData = null;
let config = {};
let baseW = 280;
let baseH = 180;
let scale = 1.0;
let opacity = 1.0;
let rotation = 0;
let flipX = 1;
let flipY = 1;
let isThumbnail = false;
let savedPreThumbScale = 1.0;
let isLongScrollPin = false;
let fullDocH = 180;
let currentLongContentH = 0;
let scrollOffsetY = 0;
let maxScrollY = 0;
let scrollTrackTimer = null;

let ocrEnabled = false;
let ocrReqSeq = 0;
let ocrLines = [];
let ocrFullText = "";
let natW = 1;
let natH = 1;
let autoSelectSearch = true;
let activePinSelectionText = "";
let lastAutoSearchedPinText = "";
let pinAutoSearchTimer = null;
let hudTimer = null;
let spaceHeld = false;
let pendingZoomReq = null;
let zoomRafId = 0;
let pinZoomSyncToken = 0;

// Zero-distortion Win32 SWP_NOSIZE drag state with pointer capture + rAF coalescing
let dragging = false;
let dragMoved = false;
let activePointerId = null;
let dragDownClient = { x: 0, y: 0 };
let dragRafId = 0;

function applyTheme(resolved) {
  document.documentElement.dataset.theme = resolved === "dark" ? "dark" : "light";
}

ipcRenderer.on("theme-changed", (_e, { resolved }) => applyTheme(resolved));

function showHud(msg, duration = 1100) {
  hudPill.textContent = msg;
  hudPill.classList.remove("hidden");
  clearTimeout(hudTimer);
  if (duration > 0) {
    hudTimer = setTimeout(() => hudPill.classList.add("hidden"), duration);
  }
}

function setStyleIfChanged(el, prop, value) {
  if (el.style[prop] !== value) el.style[prop] = value;
}

function syncContentLayout() {
  const dpr = window.devicePixelRatio || pinData?.scaleFactor || 1;
  const originSf = pinData?.scaleFactor || dpr;
  const sameDpiAsOrigin = Math.abs(dpr - originSf) < 1e-3;
  const physPad = sameDpiAsOrigin && pinData?.physPad ? pinData.physPad : Math.round(12 * dpr);
  const exactCssPad = `${physPad / dpr}px`;

  // When pinned directly from Snipper at 100% unrotated scale on the SAME-DPI monitor, lock #pin-frame
  // to exact physical pixel dimensions once the live viewport matches (avoids 1-frame jump/crop when
  // returning to 100% before SetWindowPos arrives, while keeping 0.000px drift on 1.5x / 1.875x monitors).
  const canUseExactOrigin = Boolean(
    pinData?.exactOrigin && pinData?.physRect && sameDpiAsOrigin && Math.abs(scale - 1) < 1e-4 && rotation === 0
  );
  const expectedPhysW = pinData?.physRect ? pinData.physRect.w + physPad * 2 : 0;
  const expectedPhysH = pinData?.physRect ? pinData.physRect.h + physPad * 2 : 0;
  const exactTol = Math.max(3, Math.ceil(dpr * 1.5));
  const viewportMatchesExact = canUseExactOrigin &&
    Math.abs(window.innerWidth * dpr - expectedPhysW) <= exactTol &&
    Math.abs(window.innerHeight * dpr - expectedPhysH) <= exactTol;

  if (canUseExactOrigin && viewportMatchesExact) {
    setStyleIfChanged(pinFrame, "left", exactCssPad);
    setStyleIfChanged(pinFrame, "top", exactCssPad);
    setStyleIfChanged(pinFrame, "width", `${pinData.physRect.w / dpr}px`);
    setStyleIfChanged(pinFrame, "height", `${pinData.physRect.h / dpr}px`);
    setStyleIfChanged(pinFrame, "right", "auto");
    setStyleIfChanged(pinFrame, "bottom", "auto");
  } else {
    setStyleIfChanged(pinFrame, "left", exactCssPad);
    setStyleIfChanged(pinFrame, "top", exactCssPad);
    setStyleIfChanged(pinFrame, "right", exactCssPad);
    setStyleIfChanged(pinFrame, "bottom", exactCssPad);
    setStyleIfChanged(pinFrame, "width", "auto");
    setStyleIfChanged(pinFrame, "height", "auto");
  }

  // Size #content-wrap purely via CSS (100% / 100cqh×100cqw) so it ALWAYS resizes in the exact same
  // Chromium layout pass as #pin-frame — eliminates white-border expansion flash and zoom-out crop flash!
  const rotSwap = rotation % 180 !== 0;
  contentWrap.classList.toggle("rot-swap", rotSwap);
  const wrapTransform = rotSwap
    ? `translate(-50%, -50%) rotate(${rotation}deg) scale(${flipX}, ${flipY})`
    : rotation === 0 && flipX === 1 && flipY === 1
      ? "none"
      : `rotate(${rotation}deg) scale(${flipX}, ${flipY})`;
  setStyleIfChanged(contentWrap, "transform", wrapTransform);

  const longActive = Boolean(
    pinData?.kind === "image" &&
    isLongScrollPin &&
    !isThumbnail &&
    rotation % 180 === 0
  );
  pinFrame.classList.toggle("long-scroll-pin", longActive);

  const frameW = pinFrame.clientWidth || Math.max(36, (rotSwap ? baseH : baseW) * scale);
  const frameH = pinFrame.clientHeight || Math.max(24, (rotSwap ? baseW : baseH) * scale);
  const unrotW = Math.max(1, rotSwap ? frameH : frameW);
  const unrotH = Math.max(1, rotSwap ? frameW : frameH);

  if (longActive) {
    const aspectH = natW > 1 && natH > 1 ? (natH / natW) * unrotW : fullDocH * scale;
    const contentH = Math.max(unrotH, aspectH);
    currentLongContentH = contentH;
    maxScrollY = Math.max(0, contentH - unrotH);
    scrollOffsetY = Math.max(0, Math.min(maxScrollY, scrollOffsetY));
    setStyleIfChanged(pinScrollInner, "height", `${contentH}px`);
    setStyleIfChanged(pinScrollInner, "transform", `translate3d(0, ${-scrollOffsetY}px, 0)`);

    if (maxScrollY > 2) {
      pinScrollTrack.classList.remove("hidden");
      const trackH = Math.max(24, frameH - 12);
      const thumbH = Math.max(22, Math.round((unrotH / contentH) * trackH));
      const thumbY = Math.round((scrollOffsetY / maxScrollY) * Math.max(0, trackH - thumbH));
      setStyleIfChanged(pinScrollThumb, "height", `${thumbH}px`);
      setStyleIfChanged(pinScrollThumb, "transform", `translate3d(0, ${thumbY}px, 0)`);
    } else {
      pinScrollTrack.classList.add("hidden");
    }
  } else {
    currentLongContentH = 0;
    maxScrollY = 0;
    scrollOffsetY = 0;
    setStyleIfChanged(pinScrollInner, "height", "100%");
    setStyleIfChanged(pinScrollInner, "transform", "none");
    pinScrollTrack.classList.add("hidden");
  }

  // Align #ocr-layer 1:1 with the rendered image box; keep pure CSS 100% unless actually letterboxed
  // so OCR highlight quads never lag a frame behind #pin-img during rapid zoom.
  if (!longActive && ocrEnabled && pinData?.kind === "image" && natW > 1 && natH > 1) {
    const boxAspect = unrotW / Math.max(1, unrotH);
    const natAspect = natW / Math.max(1, natH);
    const isLetterboxed = Math.abs(boxAspect - natAspect) / Math.max(0.01, natAspect) > 0.015;
    if (isLetterboxed) {
      const sc = Math.min(unrotW / natW, unrotH / natH);
      const drawW = Math.max(1, natW * sc);
      const drawH = Math.max(1, natH * sc);
      setStyleIfChanged(ocrLayer, "left", `${(unrotW - drawW) * 0.5}px`);
      setStyleIfChanged(ocrLayer, "top", `${(unrotH - drawH) * 0.5}px`);
      setStyleIfChanged(ocrLayer, "width", `${drawW}px`);
      setStyleIfChanged(ocrLayer, "height", `${drawH}px`);
    } else {
      setStyleIfChanged(ocrLayer, "left", "0px");
      setStyleIfChanged(ocrLayer, "top", "0px");
      setStyleIfChanged(ocrLayer, "width", "100%");
      setStyleIfChanged(ocrLayer, "height", "100%");
    }
  } else {
    setStyleIfChanged(ocrLayer, "left", "0px");
    setStyleIfChanged(ocrLayer, "top", "0px");
    setStyleIfChanged(ocrLayer, "width", "100%");
    setStyleIfChanged(ocrLayer, "height", "100%");
  }

  pinFrame.classList.toggle("compact", frameW < 230 || frameH < 64);
}

new ResizeObserver(() => syncContentLayout()).observe(document.documentElement);

ipcRenderer.on("paster-init", (_e, payload) => {
  cancelPendingZoom();
  pinData = payload;
  config = payload.config || {};
  ocrReqSeq++;
  ocrEnabled = false;
  ocrLines = [];
  ocrFullText = "";
  pinOcrSelection.setEnabled(false);
  pinOcrSelection.setModel(null);
  hidePinSelectionBar({ clearSelection: true });
  applyTheme(payload.resolvedTheme || "light");
  baseW = payload.width || 280;
  baseH = payload.height || 180;
  fullDocH = payload.fullImageHeight || baseH;
  isLongScrollPin = Boolean(payload.isScrollableLongPin);
  scrollOffsetY = 0;
  autoSelectSearch = config.search?.autoSelectSearch !== false;
  btnAutoSearch.classList.toggle("active", autoSelectSearch);

  if (config.pin?.borderColor) {
    pinFrame.style.outlineColor = config.pin.borderColor;
  }
  if (config.pin?.defaultOpacity && config.pin.defaultOpacity < 100) {
    opacity = Math.max(0.15, config.pin.defaultOpacity / 100);
    ipcRenderer.send("pin-set-opacity", opacity);
  }

  if (payload.kind === "text") {
    pinTextCard.textContent = payload.textContent || "";
    pinTextCard.classList.remove("hidden");
    ocrFullText = payload.textContent || "";
    btnLiveOcr.classList.add("hidden");
    syncContentLayout();
    requestAnimationFrame(() => ipcRenderer.send("paster-ready"));
  } else if (payload.kind === "color") {
    document.getElementById("color-preview").style.background = payload.colorText;
    document.getElementById("color-label").textContent = payload.colorText;
    pinColorCard.classList.remove("hidden");
    ocrFullText = payload.colorText || "";
    btnLiveOcr.classList.add("hidden");
    btnAutoSearch.classList.add("hidden");
    btnToStudio.classList.add("hidden");
    syncContentLayout();
    requestAnimationFrame(() => ipcRenderer.send("paster-ready"));
  } else {
    pinImg.onload = () => {
      natW = pinImg.naturalWidth || payload.naturalWidth || baseW;
      natH = pinImg.naturalHeight || payload.naturalHeight || fullDocH || baseH;
      syncContentLayout();
      requestAnimationFrame(() => ipcRenderer.send("paster-ready"));
      if (payload.autoOcr) toggleLiveOcr(true);
      else if (isLongScrollPin) showHud("滚轮上下浏览 · Shift+滚轮缩放 · 右键可看全图", 2100);
    };
    pinImg.onerror = () => ipcRenderer.send("paster-ready");
    pinImg.src = payload.imageSrc || payload.imageDataUrl;
    pinImg.classList.remove("hidden");
    syncContentLayout();
  }
});

ipcRenderer.on("config-updated", (_e, nextCfg) => {
  config = nextCfg || {};
  if (config.pin?.borderColor) pinFrame.style.outlineColor = config.pin.borderColor;
});

function finishDrag(wasClickCandidate = false) {
  if (!dragging) return;
  if (dragRafId) {
    cancelAnimationFrame(dragRafId);
    dragRafId = 0;
  }
  const moved = dragMoved;
  dragging = false;
  dragMoved = false;
  pinFrame.classList.remove("dragging");
  if (activePointerId !== null) {
    try {
      pinFrame.releasePointerCapture(activePointerId);
    } catch {}
    activePointerId = null;
  }
  ipcRenderer.send("pin-drag-end");

  if (wasClickCandidate && !moved && pinData?.kind === "color" && pinData.colorText) {
    ipcRenderer.invoke("pin-copy-text", pinData.colorText).then(() => {
      showHud(`已复制色值 ${pinData.colorText}`);
    });
  }
}

pinFrame.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (e.target.closest("#hover-bar") || e.target.closest("#sel-bar")) return;
  if (e.altKey && pinData?.kind === "image" && (pinData?.imageDataUrl || pinData?.imageFilePath)) {
    // Alt+Drag drags the pinned screenshot out as a native PNG file into WeChat / Browser / Google Lens / Explorer!
    e.preventDefault();
    ipcRenderer.send("pin-start-drag-file", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    showHud("拖出为 PNG 文件");
    return;
  }
  if (!spaceHeld && (e.target.id === "pin-text-card" || e.target.id === "color-label")) {
    return;
  }

  hidePinSelectionBar({ clearSelection: false });
  dragging = true;
  dragMoved = false;
  activePointerId = e.pointerId;
  dragDownClient = { x: e.clientX, y: e.clientY };
  try {
    pinFrame.setPointerCapture(e.pointerId);
  } catch {}
  ipcRenderer.send("pin-drag-start");
});

pinFrame.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  if (!dragMoved) {
    if (Math.hypot(e.clientX - dragDownClient.x, e.clientY - dragDownClient.y) < 2) return;
    dragMoved = true;
    pinFrame.classList.add("dragging");
    hidePinSelectionBar({ clearSelection: false });
  }
  if (!dragRafId) {
    dragRafId = requestAnimationFrame(() => {
      dragRafId = 0;
      if (dragging) ipcRenderer.send("pin-drag-move");
    });
  }
});

pinFrame.addEventListener("pointerup", () => finishDrag(true));
pinFrame.addEventListener("pointercancel", () => finishDrag(false));
window.addEventListener("blur", () => finishDrag(false));

function scrollLongPinBy(deltaPx) {
  if (!isLongScrollPin || isThumbnail || rotation % 180 !== 0 || maxScrollY <= 0) return false;
  scrollOffsetY = Math.max(0, Math.min(maxScrollY, scrollOffsetY + deltaPx));
  hidePinSelectionBar({ clearSelection: false });
  syncContentLayout();
  pinScrollTrack.classList.add("scrolling");
  clearTimeout(scrollTrackTimer);
  scrollTrackTimer = setTimeout(() => pinScrollTrack.classList.remove("scrolling"), 700);
  return true;
}

window.addEventListener(
  "wheel",
  (e) => {
    if (pinData?.kind === "text" && !e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    // On Windows Chromium, Shift+vertical wheel reports deltaY===0 and deltaX!==0;
    // ignore pure horizontal swipes when Shift is not held so they never zoom out.
    const primaryDelta = e.deltaY !== 0 ? e.deltaY : (e.shiftKey ? e.deltaX : 0);
    if (primaryDelta === 0) return;
    const dir = primaryDelta < 0 ? 1 : -1;

    if (e.ctrlKey) {
      opacity = Math.min(1.0, Math.max(0.15, opacity + dir * 0.06));
      ipcRenderer.send("pin-set-opacity", opacity);
      showHud(`透明度 ${Math.round(opacity * 100)}%`);
      return;
    }

    // Tall long-screenshot pin: plain wheel scrolls smoothly; Shift+wheel or Alt+wheel zooms!
    if (
      pinData?.kind === "image" &&
      isLongScrollPin &&
      !isThumbnail &&
      rotation % 180 === 0 &&
      maxScrollY > 1 &&
      !e.shiftKey &&
      !e.altKey
    ) {
      const step = e.deltaMode === 1 ? e.deltaY * 38 : e.deltaMode === 2 ? e.deltaY * 260 : e.deltaY;
      scrollLongPinBy(step);
      return;
    }

    // For image pins, hand interactive wheel zoom to the native Win32 UpdateLayeredWindow proxy
    // so position, size, border, shadow, and scaled pixels commit in ONE atomic DWM kernel call (0-frame flicker!).
    if (pinData?.kind === "image") {
      hidePinSelectionBar({ clearSelection: false });
      const scrollRatio =
        isLongScrollPin && currentLongContentH > 0
          ? Math.max(0, Math.min(1, scrollOffsetY / currentLongContentH))
          : 0;
      ipcRenderer.send("pin-zoom-wheel", {
        dir,
        baseW,
        baseH,
        curScale: scale,
        rotation,
        flipX,
        flipY,
        opacity,
        dpr: window.devicePixelRatio || pinData?.scaleFactor || 1,
        borderColor: config.pin?.borderColor || "#007AFF",
        isDark: document.documentElement.dataset.theme === "dark",
        isLongScrollPin,
        scrollRatio
      });
      return;
    }

    const factor = dir > 0 ? 1.1 : 1 / 1.1;
    const rawNext = Math.min(8.0, Math.max(0.15, scale * factor));
    const snapped = Math.abs(rawNext - 1.0) < 1e-4 ? 1.0 : rawNext;
    scheduleZoom(snapped, true);
  },
  { passive: false }
);

ipcRenderer.on("pin-zoom-fallback", (_e, { dir }) => {
  if (!dir) return;
  const factor = dir > 0 ? 1.1 : 1 / 1.1;
  const rawNext = Math.min(8.0, Math.max(0.15, scale * factor));
  const snapped = Math.abs(rawNext - 1.0) < 1e-4 ? 1.0 : rawNext;
  scheduleZoom(snapped, true);
});

ipcRenderer.on("pin-zoom-sync", (_e, { seq, scale: nextScale, opacity: nextOp, finalX, finalY, finalW, finalH, action }) => {
  const myToken = ++pinZoomSyncToken;
  cancelPendingZoom();
  hidePinSelectionBar({ clearSelection: false });
  const prevScrollRatio =
    isLongScrollPin && currentLongContentH > 0
      ? Math.max(0, Math.min(1, scrollOffsetY / currentLongContentH))
      : 0;
  if (Number.isFinite(nextScale) && nextScale > 0) {
    scale = Math.abs(nextScale - 1.0) < 1e-4 ? 1.0 : nextScale;
  }
  if (Number.isFinite(nextOp) && nextOp > 0) {
    opacity = Math.min(1.0, Math.max(0.15, nextOp));
  }
  const applySyncedLayout = () => {
    syncContentLayout();
    if (isLongScrollPin && currentLongContentH > 0 && prevScrollRatio > 0) {
      scrollOffsetY = Math.max(0, Math.min(maxScrollY, prevScrollRatio * currentLongContentH));
      syncContentLayout();
    }
  };
  applySyncedLayout();
  showHud(`${Math.round(scale * 100)}%`, 650);

  const deadline = performance.now() + 180;
  const waitForViewportThenCommit = () => {
    if (myToken !== pinZoomSyncToken) return;
    const dpr = window.devicePixelRatio || pinData?.scaleFactor || 1;
    const tol = Math.max(4, Math.ceil(dpr * 2));
    const matched =
      Math.abs(window.innerWidth * dpr - finalW) <= tol &&
      Math.abs(window.innerHeight * dpr - finalH) <= tol;
    if (!matched && performance.now() < deadline) {
      requestAnimationFrame(waitForViewportThenCommit);
      return;
    }
    applySyncedLayout();
    // Wait 2 full VSync frames AFTER viewport matches finalW×finalH so Chromium Viz GPU swapchain has committed
    requestAnimationFrame(() => {
      if (myToken !== pinZoomSyncToken) return;
      applySyncedLayout();
      requestAnimationFrame(() => {
        if (myToken !== pinZoomSyncToken) return;
        ipcRenderer.send("pin-zoom-commit-ready", { seq, finalX, finalY, action });
      });
    });
  };
  requestAnimationFrame(waitForViewportThenCommit);
});

ipcRenderer.on("pin-proxy-action", (_e, action) => {
  if (action === "rclick") {
    ipcRenderer.send("pin-show-context-menu", {
      kind: pinData?.kind || "image",
      ocrEnabled,
      natW,
      natH
    });
  } else if (action === "dblclick") {
    if (config.pin?.doubleClickClose === false) toggleThumbnail();
    else {
      cancelPendingZoom();
      ipcRenderer.send("pin-close");
    }
  }
});

function cancelPendingZoom() {
  if (zoomRafId) {
    cancelAnimationFrame(zoomRafId);
    zoomRafId = 0;
  }
  pendingZoomReq = null;
}

function flushPendingZoom() {
  zoomRafId = 0;
  if (!pendingZoomReq) return;
  const req = pendingZoomReq;
  pendingZoomReq = null;
  applyZoomNow(req.nextScale, req.anchorCenter);
}

function scheduleZoom(nextScale, anchorCenter = true) {
  const snapped = Math.abs(nextScale - 1.0) < 1e-4 ? 1.0 : nextScale;
  if (snapped === scale && !pendingZoomReq) return;
  scale = snapped;
  pendingZoomReq = { nextScale: scale, anchorCenter };
  if (!zoomRafId) {
    // Coalesce high-frequency wheel/trackpad bursts to at most 1 HWND resize per VSync frame
    zoomRafId = requestAnimationFrame(flushPendingZoom);
  }
}

function applyZoomNow(nextScale, anchorCenter = false) {
  scale = Math.abs(nextScale - 1.0) < 1e-4 ? 1.0 : nextScale;
  hidePinSelectionBar({ clearSelection: false });
  // Synchronously release exactOrigin #pin-frame lock (and keep inset when returning to 100% until HWND matches)
  syncContentLayout();
  const dpr = window.devicePixelRatio || pinData?.scaleFactor || 1;
  const originSf = pinData?.scaleFactor || dpr;
  const sameDpiAsOrigin = Math.abs(dpr - originSf) < 1e-3;
  const rotSwap = rotation % 180 !== 0;
  const restoreExactPhysSize = Boolean(
    pinData?.exactOrigin && pinData?.physRect && sameDpiAsOrigin && Math.abs(scale - 1) < 1e-4 && rotation === 0
  );
  const curW = Math.max(24, Math.round((rotSwap ? baseH : baseW) * scale));
  const curH = Math.max(24, Math.round((rotSwap ? baseW : baseH) * scale));
  ipcRenderer.send("pin-resize", { width: curW, height: curH, anchorCenter, restoreExactPhysSize });
  const hudMsg = `${Math.round(scale * 100)}%`;
  if (hudPill.textContent !== hudMsg || hudPill.classList.contains("hidden")) {
    showHud(hudMsg);
  } else {
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => hudPill.classList.add("hidden"), 1100);
  }
}

function applyZoom(nextScale, anchorCenter = false) {
  cancelPendingZoom();
  applyZoomNow(nextScale, anchorCenter);
}

function updateTransform() {
  hidePinSelectionBar({ clearSelection: false });
  syncContentLayout();
  applyZoom(scale, true);
}

/**
 * Exact inverse coordinate mapping from window `(clientX, clientY)` -> natural image `(x, y)`
 * across arbitrary zoom, 0/90/180/270° rotation, horizontal/vertical mirror flip, and long-pin scroll!
 */
function pinClientToImagePoint(clientX, clientY) {
  const frameRect = pinFrame.getBoundingClientRect();
  if (!frameRect || frameRect.width <= 1 || frameRect.height <= 1) return null;
  const rotSwap = rotation % 180 !== 0;
  const unrotW = Math.max(1, rotSwap ? frameRect.height : frameRect.width);
  const unrotH = Math.max(1, rotSwap ? frameRect.width : frameRect.height);
  const cx = frameRect.left + frameRect.width * 0.5;
  const cy = frameRect.top + frameRect.height * 0.5;
  const dx = clientX - cx;
  const dy = clientY - cy;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // CSS `rotate(R) scale(flipX, flipY)` applies scale first, then rotate; invert rotate(-R) first, then un-flip!
  const sx = dx * cos + dy * sin;
  const sy = -dx * sin + dy * cos;
  const ux = flipX * sx;
  const uy = flipY * sy;
  const wrapX = ux + unrotW * 0.5;
  const wrapY = uy + unrotH * 0.5;

  const longActive = pinFrame.classList.contains("long-scroll-pin");
  let boxLeft = 0;
  let boxTop = 0;
  let boxW = unrotW;
  let boxH = unrotH;
  if (longActive) {
    // Reuse exact floating-point contentH from syncContentLayout (avoids integer offsetHeight rounding drift on 20,000px+ pins)
    boxH = Math.max(unrotH, currentLongContentH || pinScrollInner.offsetHeight || unrotH);
  } else if (natW > 1 && natH > 1) {
    const sc = Math.min(unrotW / natW, unrotH / natH);
    boxW = Math.max(1, natW * sc);
    boxH = Math.max(1, natH * sc);
    boxLeft = (unrotW - boxW) * 0.5;
    boxTop = (unrotH - boxH) * 0.5;
  }

  const safeNatW = Math.max(1, natW);
  const safeNatH = Math.max(1, natH);
  const localX = wrapX - boxLeft;
  const localY = wrapY + (longActive ? scrollOffsetY : 0) - boxTop;
  return {
    x: (localX / boxW) * safeNatW,
    y: (localY / boxH) * safeNatH,
    pxPerCssPx: Math.max(safeNatW / boxW, safeNatH / boxH)
  };
}

function rectsOverlap(a, b, tol = 0.5) {
  return !(a.bottom <= b.top + tol || a.top >= b.bottom - tol || a.right <= b.left + tol || a.left >= b.right - tol);
}

function rectIntersectionArea(a, b) {
  if (!a || !b) return 0;
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ix * iy;
}

function hidePinSelectionBar({ clearSelection = false } = {}) {
  if (pinAutoSearchTimer) {
    clearTimeout(pinAutoSearchTimer);
    pinAutoSearchTimer = null;
  }
  selBar.classList.add("hidden");
  pinFrame.classList.remove("sel-bar-blocks-hover");
  if (clearSelection) {
    activePinSelectionText = "";
    lastAutoSearchedPinText = "";
    pinOcrSelection.clearSelection({ silent: true });
    window.getSelection()?.removeAllRanges();
  }
}

function dispatchPinSearch(rawText, { forceType = null, forceCleanNewlines = false, preserveFocus = false } = {}) {
  const clean = String(rawText || "").trim();
  if (!clean) return;
  const defaultIsTranslate = TRANSLATE_ENGINE_IDS.has(config.search?.defaultSearchEngine);
  const isTranslate = forceType === "translate" || (!forceType && !forceCleanNewlines && defaultIsTranslate);
  const finalQuery = forceCleanNewlines || !isTranslate ? smartCleanNewlines(clean) : clean;
  if (!finalQuery) return;
  ipcRenderer.send("trigger-search", {
    query: finalQuery,
    forceType,
    newTab: false,
    preserveFocus
  });
}

function showPinSelectionBar(text, { unionRect = null, clientX = 0, clientY = 0, allowAutoSearch = true, clickCount = 1 } = {}) {
  if (pinAutoSearchTimer) {
    clearTimeout(pinAutoSearchTimer);
    pinAutoSearchTimer = null;
  }
  const clean = String(text || "").trim();
  if (!clean) {
    hidePinSelectionBar({ clearSelection: true });
    return;
  }
  clearTimeout(hudTimer);
  hudPill.classList.add("hidden");
  activePinSelectionText = clean;
  if (sbNobrBtn) {
    sbNobrBtn.classList.toggle("hidden", !/[\r\n]/.test(clean));
  }

  const frameRect = pinFrame.getBoundingClientRect();
  const winW = window.innerWidth || Math.ceil(frameRect.right + 12);
  const winH = window.innerHeight || Math.ceil(frameRect.bottom + 12);

  // Switch to compact icon-only action bar on small Pins so it never wraps or overflows window bounds
  selBar.classList.toggle("sb-compact", winW < 252 || winH < 116);
  selBar.style.visibility = "hidden";
  selBar.style.left = "0px";
  selBar.style.top = "0px";
  selBar.classList.remove("hidden");

  const barW = Math.min(winW - 4, Math.ceil(selBar.offsetWidth) || 116);
  const barH = Math.ceil(selBar.offsetHeight) || 29;

  // Check if top-right #hover-bar collides with the selected text itself (e.g. Line 1 top-right!)
  const hbRect = hoverBar ? hoverBar.getBoundingClientRect() : null;
  const selOverlapsHoverBar = Boolean(
    hbRect && hbRect.width > 2 && unionRect && rectsOverlap(hbRect, unionRect, -2)
  );

  // Micro-thumbnail fallback: if window itself cannot fit even the compact 27px toolbar without clipping,
  // suppress floating bar (native right-click context menu & Ctrl+C remain available)
  if (winW < 84 || winH < barH + 4) {
    selBar.classList.add("hidden");
    pinFrame.classList.toggle("sel-bar-blocks-hover", selOverlapsHoverBar);
    scheduleOrDispatchPinAutoSearch(clean, allowAutoSearch, clickCount);
    return;
  }

  const desiredCenterX = unionRect ? (unionRect.left + unionRect.right) * 0.5 : clientX;
  const clampWinX = (x) => Math.round(Math.max(2, Math.min(winW - barW - 2, x)));
  const clampWinY = (y) => Math.round(Math.max(1, Math.min(winH - barH - 1, y)));

  let frameCenterLeft = clampWinX(desiredCenterX - barW * 0.5);
  if (frameRect.width >= barW + 8) {
    frameCenterLeft = Math.round(
      Math.max(frameRect.left + 4, Math.min(frameRect.right - barW - 4, desiredCenterX - barW * 0.5))
    );
  }

  const GAP = 6;
  const targetBox = unionRect
    ? {
        left: Math.max(frameRect.left, unionRect.left),
        top: Math.max(frameRect.top, unionRect.top),
        right: Math.min(frameRect.right, unionRect.right),
        bottom: Math.min(frameRect.bottom, unionRect.bottom)
      }
    : { left: clientX - 8, top: clientY - 10, right: clientX + 8, bottom: clientY + 10 };

  const belowY = Math.round(targetBox.bottom + GAP);
  const aboveY = Math.round(targetBox.top - barH - GAP);
  const midY = clampWinY((targetBox.top + targetBox.bottom - barH) * 0.5);

  const candidates = [];
  // 1. Below inside #pin-frame
  if (belowY + barH <= frameRect.bottom - 3) candidates.push({ left: frameCenterLeft, top: belowY });
  // 2. Above inside #pin-frame
  if (aboveY >= frameRect.top + 3) candidates.push({ left: frameCenterLeft, top: aboveY });
  // 3. Below using 12px outer transparent window pad (0px overlap on compact 2-3 line Pins!)
  if (belowY + barH <= winH - 1) candidates.push({ left: clampWinX(desiredCenterX - barW * 0.5), top: belowY });
  // 4. Above using 12px outer transparent window pad
  if (aboveY >= 1) candidates.push({ left: clampWinX(desiredCenterX - barW * 0.5), top: aboveY });
  // 5. Right or Left of selection (when a narrow word is selected on a short Pin)
  const rightX = Math.round(targetBox.right + GAP);
  if (rightX + barW <= winW - 2) candidates.push({ left: rightX, top: midY });
  const leftX = Math.round(targetBox.left - barW - GAP);
  if (leftX >= 2) candidates.push({ left: leftX, top: midY });
  // 6. Extreme full-Pin selection fallback: dock into outer bottom or outer top window edge (minimizing overlap!)
  candidates.push({ left: clampWinX(desiredCenterX - barW * 0.5), top: winH - barH - 1 });
  candidates.push({ left: clampWinX(desiredCenterX - barW * 0.5), top: 1 });

  let chosen = candidates[0];
  let bestOverlap = Infinity;
  for (const cand of candidates) {
    const cRect = { left: cand.left, top: cand.top, right: cand.left + barW, bottom: cand.top + barH };
    const area = rectIntersectionArea(cRect, targetBox);
    if (area === 0) {
      chosen = cand;
      bestOverlap = 0;
      break;
    }
    if (area < bestOverlap) {
      bestOverlap = area;
      chosen = cand;
    }
  }

  selBar.style.left = `${chosen.left}px`;
  selBar.style.top = `${chosen.top}px`;
  selBar.style.visibility = "";

  const finalBarRect = {
    left: chosen.left,
    top: chosen.top,
    right: chosen.left + barW,
    bottom: chosen.top + barH
  };
  const barOverlapsHover = Boolean(hbRect && hbRect.width > 2 && rectsOverlap(hbRect, finalBarRect, -2));
  pinFrame.classList.toggle("sel-bar-blocks-hover", selOverlapsHoverBar || barOverlapsHover);

  scheduleOrDispatchPinAutoSearch(clean, allowAutoSearch, clickCount);
}

function scheduleOrDispatchPinAutoSearch(clean, allowAutoSearch, clickCount) {
  if (!allowAutoSearch || !autoSelectSearch || clean === lastAutoSearchedPinText) return;
  if (clickCount === 2) {
    pinAutoSearchTimer = setTimeout(() => {
      pinAutoSearchTimer = null;
      if (autoSelectSearch && getSelectedPinText() === clean && clean !== lastAutoSearchedPinText) {
        lastAutoSearchedPinText = clean;
        dispatchPinSearch(clean, { preserveFocus: true });
      }
    }, 210);
  } else {
    lastAutoSearchedPinText = clean;
    dispatchPinSearch(clean, { preserveFocus: true });
  }
}

const pinOcrSelection = attachOcrLiveSelection({
  layerEl: ocrLayer,
  clientToImagePoint: pinClientToImagePoint,
  canStartSelection(e) {
    return Boolean(ocrEnabled && !spaceHeld && !e.altKey);
  },
  onDragStateChange(isDragging) {
    pinFrame.classList.toggle("is-selecting-ocr", isDragging);
    if (isDragging) {
      activePinSelectionText = "";
      clearTimeout(hudTimer);
      hudPill.classList.add("hidden");
      hidePinSelectionBar({ clearSelection: false });
    }
  },
  onSelectionCommit({ text, unionRect, clientX, clientY, clickCount }) {
    showPinSelectionBar(text, { unionRect, clientX, clientY, allowAutoSearch: true, clickCount: clickCount || 1 });
  },
  onSelectionClear() {
    hidePinSelectionBar({ clearSelection: true });
  }
});
pinOcrSelection.setEnabled(false);

async function toggleLiveOcr(forceOn = null) {
  if (pinData?.kind !== "image") return;
  const want = forceOn !== null ? forceOn : !ocrEnabled;
  const mySeq = ++ocrReqSeq;
  if (!want) {
    ocrEnabled = false;
    pinOcrSelection.setEnabled(false);
    pinFrame.classList.remove("is-selecting-ocr");
    ocrLayer.classList.add("hidden");
    btnLiveOcr.classList.remove("active");
    hidePinSelectionBar({ clearSelection: true });
    showHud("已关闭贴图划词");
    return;
  }

  ocrEnabled = true;
  btnLiveOcr.classList.add("active");
  if (ocrLines.length > 0) {
    syncContentLayout();
    pinOcrSelection.setEnabled(true);
    ocrLayer.classList.remove("hidden");
    showHud(`划词模式 (${ocrLines.length} 行)`);
    return;
  }

  showHud("PP-OCRv6 识别中...", 0);
  try {
    const res = await ipcRenderer.invoke("pin-run-ocr", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    if (!ocrEnabled || mySeq !== ocrReqSeq) return;
    ocrLines = Array.isArray(res.lines) ? res.lines : [];
    ocrFullText = res.fullText || "";
    renderOcrBoxes();
    pinOcrSelection.setEnabled(true);
    ocrLayer.classList.remove("hidden");
    showHud(`识别完成 · ${ocrLines.length} 行 (${Math.round(res.elapsedMs || 0)}ms)`);
  } catch (err) {
    if (mySeq !== ocrReqSeq) return;
    ocrEnabled = false;
    pinOcrSelection.setEnabled(false);
    btnLiveOcr.classList.remove("active");
    showHud(`识别失败: ${err.message}`, 2200);
  }
}

function renderOcrBoxes() {
  syncContentLayout();
  const spatialModel = buildSpatialOcrModel(ocrLines, natW, natH);
  pinOcrSelection.setModel(spatialModel);
}

function getSelectedPinText() {
  if (pinData?.kind === "image") {
    return pinOcrSelection.getSelectedText();
  }
  return (window.getSelection()?.toString() || "").trim() || activePinSelectionText || "";
}

// Native DOM selection fallback ONLY for non-image text/color cards (#pin-text-card / #color-label)
document.addEventListener("mouseup", (e) => {
  if (pinData?.kind === "image") return;
  if (e.target.closest("#sel-bar") || e.target.closest("#hover-bar")) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const text = (sel?.toString() || "").trim();
    if (!text) {
      hidePinSelectionBar({ clearSelection: true });
      return;
    }
    let unionRect = null;
    if (sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r && r.width > 0.5 && r.height > 0.5) {
        unionRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }
    }
    showPinSelectionBar(text, { unionRect, clientX: e.clientX, clientY: e.clientY, allowAutoSearch: true });
  }, 20);
});

document.getElementById("sb-search").addEventListener("click", () => {
  const t = getSelectedPinText();
  if (t) dispatchPinSearch(t, { forceType: "search", preserveFocus: false });
});
document.getElementById("sb-translate").addEventListener("click", () => {
  const t = getSelectedPinText();
  if (t) dispatchPinSearch(t, { forceType: "translate", preserveFocus: false });
});
if (sbNobrBtn) {
  sbNobrBtn.addEventListener("click", () => {
    const t = getSelectedPinText();
    if (t) dispatchPinSearch(t, { forceCleanNewlines: true, preserveFocus: false });
  });
}
document.getElementById("sb-copy").addEventListener("click", async () => {
  const t = getSelectedPinText();
  if (t) {
    await ipcRenderer.invoke("pin-copy-text", t);
    showHud("已复制选中文字");
    hidePinSelectionBar({ clearSelection: true });
  }
});

function openPinInStudio() {
  ipcRenderer.send("pin-open-in-studio", {
    imageDataUrl: pinData?.imageDataUrl || null,
    imageFilePath: pinData?.imageFilePath || null,
    textContent: pinData?.textContent || pinData?.colorText || "",
    query: getSelectedPinText()
  });
}

btnLiveOcr.addEventListener("click", () => toggleLiveOcr());
btnAutoSearch.addEventListener("click", () => {
  autoSelectSearch = !autoSelectSearch;
  btnAutoSearch.classList.toggle("active", autoSelectSearch);
  showHud(autoSelectSearch ? "选中即搜：开" : "选中即搜：关");
});
btnToStudio.addEventListener("click", openPinInStudio);
document.getElementById("btn-close-pin").addEventListener("click", () => {
  cancelPendingZoom();
  ipcRenderer.send("pin-close");
});

pinFrame.addEventListener("dblclick", (e) => {
  if (
    e.target.closest("#hover-bar") ||
    e.target.closest("#sel-bar") ||
    e.target.closest("#pin-text-card") ||
    e.target.closest("#color-label")
  ) {
    return;
  }
  if (ocrEnabled && !spaceHeld && (pinOcrSelection.getSelectedText() || pinOcrSelection.isHoveringText())) {
    return;
  }
  if (e.shiftKey || config.pin?.doubleClickClose === false) toggleThumbnail();
  else {
    cancelPendingZoom();
    ipcRenderer.send("pin-close");
  }
});

function toggleThumbnail() {
  if (!isThumbnail) {
    savedPreThumbScale = scale;
    isThumbnail = true;
    applyZoom(Math.min(1, 96 / Math.max(baseW, baseH)), true);
  } else {
    isThumbnail = false;
    applyZoom(savedPreThumbScale, true);
  }
}

// Native OS context menu (never clipped even on tiny Pins!)
window.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  ipcRenderer.send("pin-show-context-menu", {
    kind: pinData?.kind || "image",
    ocrEnabled,
    natW,
    natH
  });
});

async function switchPinViewMode(mode) {
  if (pinData?.kind !== "image") return;
  cancelPendingZoom();
  hidePinSelectionBar({ clearSelection: false });
  const res = await ipcRenderer.invoke("pin-set-view-mode", { mode, natW, natH });
  if (!res || !res.ok) return;
  cancelPendingZoom();
  isLongScrollPin = Boolean(res.isScrollableLongPin);
  baseW = res.width || baseW;
  baseH = res.height || baseH;
  fullDocH = res.fullImageHeight || baseH;
  pinData.isScrollableLongPin = isLongScrollPin;
  pinData.exactOrigin = false;
  pinData.physPad = null;
  scale = 1.0;
  rotation = 0;
  flipX = 1;
  flipY = 1;
  isThumbnail = false;
  scrollOffsetY = 0;
  syncContentLayout();
  if (res.modeRequested === "scroll" && !isLongScrollPin) {
    showHud("当前屏幕已可完整显示", 1600);
  } else {
    showHud(isLongScrollPin ? "长图滚动 · Shift+滚轮缩放" : "已完整显示整图", 1700);
  }
}

ipcRenderer.on("pin-menu-cmd", async (_e, cmd) => {
  if (cmd === "live-ocr") toggleLiveOcr();
  else if (cmd === "open-studio") openPinInStudio();
  else if (cmd === "mode-fit") await switchPinViewMode("fit");
  else if (cmd === "mode-scroll") await switchPinViewMode("scroll");
  else if (cmd === "copy-img" && (pinData?.imageDataUrl || pinData?.imageFilePath)) {
    await ipcRenderer.invoke("pin-copy-image", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    showHud("已复制图像");
  } else if (cmd === "copy-all-text") {
    if (!ocrFullText && pinData?.kind === "image") await toggleLiveOcr(true);
    if (ocrFullText) {
      await ipcRenderer.invoke("pin-copy-text", ocrFullText);
      showHud("已复制全部文字");
    }
  } else if (cmd === "save-img" && (pinData?.imageDataUrl || pinData?.imageFilePath)) {
    const res = await ipcRenderer.invoke("pin-save-image", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    if (res && res.ok) showHud(res.quickSaved ? "已存入默认文件夹" : "已保存");
  } else if (cmd === "zoom-100") {
    rotation = 0;
    flipX = 1;
    flipY = 1;
    isThumbnail = false;
    applyZoom(1.0, true);
  } else if (cmd === "rotate-ccw") {
    rotation = (rotation + 270) % 360;
    updateTransform();
  } else if (cmd === "rotate-cw") {
    rotation = (rotation + 90) % 360;
    updateTransform();
  } else if (cmd === "flip-h") {
    flipX *= -1;
    updateTransform();
  } else if (cmd === "flip-v") {
    flipY *= -1;
    updateTransform();
  } else if (cmd === "thumbnail") {
    toggleThumbnail();
  } else if (cmd === "close") {
    cancelPendingZoom();
    ipcRenderer.send("pin-close");
  }
});

window.addEventListener("keydown", async (e) => {
  if (e.code === "Space") {
    spaceHeld = true;
    pinFrame.classList.add("space-pan");
  }
  if (e.key === "Escape") {
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    if (pinOcrSelection.isDragging() || getSelectedPinText() || !selBar.classList.contains("hidden")) {
      e.preventDefault();
      pinOcrSelection.cancelDrag({ clear: true, silent: true });
      hidePinSelectionBar({ clearSelection: true });
      return;
    }
    cancelPendingZoom();
    ipcRenderer.send("pin-close");
  } else if (e.key === "Delete") {
    cancelPendingZoom();
    ipcRenderer.send("pin-close");
  } else if (e.key.toLowerCase() === "o" && !e.ctrlKey) {
    toggleLiveOcr();
  } else if (e.key === "0") {
    rotation = 0;
    flipX = 1;
    flipY = 1;
    isThumbnail = false;
    applyZoom(1.0, true);
  } else if (["PageUp", "PageDown", "Home", "End"].includes(e.key) && isLongScrollPin && maxScrollY > 1) {
    e.preventDefault();
    const viewStep = Math.max(120, (pinFrame.clientHeight || baseH) * 0.82);
    if (e.key === "PageDown") scrollLongPinBy(viewStep);
    else if (e.key === "PageUp") scrollLongPinBy(-viewStep);
    else if (e.key === "Home") scrollLongPinBy(-maxScrollY - 10);
    else if (e.key === "End") scrollLongPinBy(maxScrollY + 10);
  } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    ipcRenderer.send("pin-nudge", { dx, dy });
  } else if (e.key === "1") {
    rotation = (rotation + 270) % 360;
    updateTransform();
  } else if (e.key === "2") {
    rotation = (rotation + 90) % 360;
    updateTransform();
  } else if (e.key === "3") {
    flipX *= -1;
    updateTransform();
  } else if (e.key === "4") {
    flipY *= -1;
    updateTransform();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
    e.preventDefault();
    const selTxt = getSelectedPinText();
    if (selTxt) {
      await ipcRenderer.invoke("pin-copy-text", selTxt);
      showHud("已复制选中文字");
    } else if (pinData?.imageDataUrl || pinData?.imageFilePath) {
      await ipcRenderer.invoke("pin-copy-image", {
        imageDataUrl: pinData.imageDataUrl || null,
        imageFilePath: pinData.imageFilePath || null
      });
      showHud("已复制图像");
    } else if (ocrFullText) {
      await ipcRenderer.invoke("pin-copy-text", ocrFullText);
      showHud("已复制文字");
    }
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && (pinData?.imageDataUrl || pinData?.imageFilePath)) {
    e.preventDefault();
    const res = await ipcRenderer.invoke("pin-save-image", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    if (res && res.ok) showHud(res.quickSaved ? "已存入默认文件夹" : "已保存");
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceHeld = false;
    pinFrame.classList.remove("space-pan");
  }
});

window.addEventListener("blur", () => {
  spaceHeld = false;
  pinFrame.classList.remove("space-pan");
});

document.addEventListener("copy", (e) => {
  const selTxt = getSelectedPinText();
  if (selTxt && e.clipboardData) {
    e.clipboardData.setData("text/plain", selTxt);
    e.preventDefault();
    showHud("已复制选中文字");
  }
});
