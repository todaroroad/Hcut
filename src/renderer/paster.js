"use strict";

const { ipcRenderer } = require("electron");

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
const selBar = document.getElementById("sel-bar");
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
let scrollOffsetY = 0;
let maxScrollY = 0;
let scrollTrackTimer = null;

let ocrEnabled = false;
let ocrLines = [];
let ocrFullText = "";
let natW = 1;
let natH = 1;
let autoSelectSearch = true;
let hudTimer = null;
let spaceHeld = false;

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

function syncContentLayout() {
  const dpr = window.devicePixelRatio || pinData?.scaleFactor || 1;
  const physPad = pinData?.physPad || Math.round(12 * dpr);
  const exactCssPad = physPad / dpr;

  // When pinned directly from Snipper at 100% unrotated scale, lock #pin-frame to exact physical pixel dimensions
  // so #pin-img maps 1:1 (0.000px shift, 0.000px stretch) onto the original captured pixels on 1.5x / 1.875x monitors!
  if (pinData?.exactOrigin && pinData?.physRect && Math.abs(scale - 1) < 1e-4 && rotation === 0) {
    pinFrame.style.left = `${exactCssPad}px`;
    pinFrame.style.top = `${exactCssPad}px`;
    pinFrame.style.width = `${pinData.physRect.w / dpr}px`;
    pinFrame.style.height = `${pinData.physRect.h / dpr}px`;
    pinFrame.style.right = "auto";
    pinFrame.style.bottom = "auto";
  } else {
    pinFrame.style.left = `${exactCssPad}px`;
    pinFrame.style.top = `${exactCssPad}px`;
    pinFrame.style.right = `${exactCssPad}px`;
    pinFrame.style.bottom = `${exactCssPad}px`;
    pinFrame.style.width = "auto";
    pinFrame.style.height = "auto";
  }

  const rotSwap = rotation % 180 !== 0;
  const frameRect = pinFrame.getBoundingClientRect();
  const frameW = frameRect.width || pinFrame.clientWidth || Math.max(36, (rotSwap ? baseH : baseW) * scale);
  const frameH = frameRect.height || pinFrame.clientHeight || Math.max(24, (rotSwap ? baseW : baseH) * scale);
  const unrotW = Math.max(1, rotSwap ? frameH : frameW);
  const unrotH = Math.max(1, rotSwap ? frameW : frameH);

  contentWrap.style.width = `${unrotW}px`;
  contentWrap.style.height = `${unrotH}px`;
  contentWrap.style.transform = `translate(-50%, -50%) rotate(${rotation}deg) scale(${flipX}, ${flipY})`;

  const longActive = Boolean(
    pinData?.kind === "image" &&
    isLongScrollPin &&
    !isThumbnail &&
    rotation % 180 === 0
  );
  pinFrame.classList.toggle("long-scroll-pin", longActive);

  if (longActive) {
    const aspectH = natW > 1 && natH > 1 ? (natH / natW) * unrotW : fullDocH * scale;
    const contentH = Math.max(unrotH, aspectH);
    maxScrollY = Math.max(0, contentH - unrotH);
    scrollOffsetY = Math.max(0, Math.min(maxScrollY, scrollOffsetY));
    pinScrollInner.style.height = `${contentH}px`;
    pinScrollInner.style.transform = `translate3d(0, ${-scrollOffsetY}px, 0)`;

    if (maxScrollY > 2) {
      pinScrollTrack.classList.remove("hidden");
      const trackH = Math.max(24, frameH - 12);
      const thumbH = Math.max(22, Math.round((unrotH / contentH) * trackH));
      const thumbY = Math.round((scrollOffsetY / maxScrollY) * Math.max(0, trackH - thumbH));
      pinScrollThumb.style.height = `${thumbH}px`;
      pinScrollThumb.style.transform = `translate3d(0, ${thumbY}px, 0)`;
    } else {
      pinScrollTrack.classList.add("hidden");
    }
  } else {
    maxScrollY = 0;
    scrollOffsetY = 0;
    pinScrollInner.style.height = "100%";
    pinScrollInner.style.transform = "none";
    pinScrollTrack.classList.add("hidden");
  }

  pinFrame.classList.toggle("compact", frameW < 230 || frameH < 64);
  if (ocrEnabled) requestAnimationFrame(fitOcrBoxesFontSize);
}

new ResizeObserver(() => syncContentLayout()).observe(document.documentElement);

ipcRenderer.on("paster-init", (_e, payload) => {
  pinData = payload;
  config = payload.config || {};
  applyTheme(payload.resolvedTheme || "light");
  baseW = payload.width || 280;
  baseH = payload.height || 180;
  fullDocH = payload.fullImageHeight || baseH;
  isLongScrollPin = Boolean(payload.isScrollableLongPin) || (payload.kind === "image" && fullDocH > baseH + 4);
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
      if (!isLongScrollPin && natW > 0 && natH > 0) {
        const expectedRenderH = (natH / natW) * baseW;
        if (expectedRenderH > baseH * 1.18) {
          fullDocH = expectedRenderH;
          isLongScrollPin = true;
        }
      }
      syncContentLayout();
      requestAnimationFrame(() => ipcRenderer.send("paster-ready"));
      if (payload.autoOcr) toggleLiveOcr(true);
      else if (isLongScrollPin) showHud("滚轮上下浏览 · Shift+滚轮缩放", 1700);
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
  if (!spaceHeld && (e.target.classList.contains("ocr-box") || e.target.id === "pin-text-card" || e.target.id === "color-label")) {
    return;
  }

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
    selBar.classList.add("hidden");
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
    const dir = e.deltaY < 0 ? 1 : -1;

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

    const factor = dir > 0 ? 1.1 : 1 / 1.1;
    applyZoom(Math.min(8.0, Math.max(0.15, scale * factor)), true);
  },
  { passive: false }
);

function applyZoom(nextScale, anchorCenter = false) {
  scale = nextScale;
  const rotSwap = rotation % 180 !== 0;
  const restoreExactPhysSize = Boolean(
    pinData?.exactOrigin && pinData?.physRect && Math.abs(scale - 1) < 1e-4 && rotation === 0
  );
  const curW = Math.max(24, Math.round((rotSwap ? baseH : baseW) * scale));
  const curH = Math.max(24, Math.round((rotSwap ? baseW : baseH) * scale));
  ipcRenderer.send("pin-resize", { width: curW, height: curH, anchorCenter, restoreExactPhysSize });
  showHud(`${Math.round(scale * 100)}%`);
  requestAnimationFrame(syncContentLayout);
}

function updateTransform() {
  syncContentLayout();
  applyZoom(scale, true);
}

async function toggleLiveOcr(forceOn = null) {
  if (pinData?.kind !== "image") return;
  const want = forceOn !== null ? forceOn : !ocrEnabled;
  if (!want) {
    ocrEnabled = false;
    ocrLayer.classList.add("hidden");
    btnLiveOcr.classList.remove("active");
    selBar.classList.add("hidden");
    window.getSelection()?.removeAllRanges();
    showHud("已关闭贴图划词");
    return;
  }

  ocrEnabled = true;
  btnLiveOcr.classList.add("active");
  if (ocrLines.length > 0) {
    ocrLayer.classList.remove("hidden");
    fitOcrBoxesFontSize();
    showHud(`划词模式 (${ocrLines.length} 行)`);
    return;
  }

  showHud("PP-OCRv6 识别中...", 0);
  try {
    const res = await ipcRenderer.invoke("pin-run-ocr", {
      imageDataUrl: pinData.imageDataUrl || null,
      imageFilePath: pinData.imageFilePath || null
    });
    ocrLines = Array.isArray(res.lines) ? res.lines : [];
    ocrFullText = res.fullText || "";
    renderOcrBoxes();
    ocrLayer.classList.remove("hidden");
    showHud(`识别完成 · ${ocrLines.length} 行 (${Math.round(res.elapsedMs || 0)}ms)`);
  } catch (err) {
    ocrEnabled = false;
    btnLiveOcr.classList.remove("active");
    showHud(`识别失败: ${err.message}`, 2200);
  }
}

function renderOcrBoxes() {
  ocrLayer.innerHTML = "";
  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;left:-9999px;top:-9999px;font-size:16px;white-space:nowrap;visibility:hidden;";
  document.body.appendChild(probe);

  for (const item of ocrLines) {
    const b = item.box;
    if (!b || b.length < 4 || !item.text) continue;
    const x0 = b[0][0], y0 = b[0][1];
    const x1 = b[1][0], y1 = b[1][1];
    const x3 = b[3][0], y3 = b[3][1];
    const wPx = Math.hypot(x1 - x0, y1 - y0);
    const hPx = Math.hypot(x3 - x0, y3 - y0);
    const angleDeg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;

    probe.textContent = item.text;
    const base16W = Math.max(8, probe.getBoundingClientRect().width);

    const p = document.createElement("p");
    p.className = "ocr-box";
    p.textContent = item.text;
    p.dataset.base16w = String(base16W);
    p.style.left = `${(x0 / natW) * 100}%`;
    p.style.top = `${(y0 / natH) * 100}%`;
    p.style.width = `${(wPx / natW) * 100}%`;
    p.style.height = `${(hPx / natH) * 100}%`;
    p.style.transform = `rotate(${angleDeg.toFixed(2)}deg)`;
    ocrLayer.appendChild(p);
  }

  probe.remove();
  requestAnimationFrame(fitOcrBoxesFontSize);
}

function fitOcrBoxesFontSize() {
  ocrLayer.querySelectorAll(".ocr-box").forEach((p) => {
    const targetW = p.offsetWidth;
    const base16W = Number(p.dataset.base16w || 16);
    if (targetW > 2 && base16W > 0) {
      const fs = Math.max(8, (16 * targetW) / base16W);
      p.style.fontSize = `${fs.toFixed(1)}px`;
      p.style.lineHeight = `${Math.max(10, p.offsetHeight)}px`;
    }
  });
}

function getSelectedPinText() {
  return (window.getSelection()?.toString() || "").trim();
}

document.addEventListener("mouseup", (e) => {
  if (e.target.closest("#sel-bar") || e.target.closest("#hover-bar")) return;
  setTimeout(() => {
    const text = getSelectedPinText();
    if (!text) {
      selBar.classList.add("hidden");
      return;
    }
    const frameRect = pinFrame.getBoundingClientRect();
    const left = Math.max(6, Math.min(frameRect.width - 190, e.clientX - frameRect.left - 45));
    const top = Math.max(6, Math.min(frameRect.height - 36, e.clientY - frameRect.top + 10));
    selBar.style.left = `${left}px`;
    selBar.style.top = `${top}px`;
    selBar.classList.remove("hidden");

    if (autoSelectSearch) {
      ipcRenderer.send("trigger-search", { query: text, newTab: false });
    }
  }, 20);
});

document.getElementById("sb-search").addEventListener("click", () => {
  const t = getSelectedPinText();
  if (t) ipcRenderer.send("trigger-search", { query: t, forceType: "search", newTab: false });
});
document.getElementById("sb-translate").addEventListener("click", () => {
  const t = getSelectedPinText();
  if (t) ipcRenderer.send("trigger-search", { query: t, forceType: "translate", newTab: false });
});
document.getElementById("sb-copy").addEventListener("click", async () => {
  const t = getSelectedPinText();
  if (t) {
    await ipcRenderer.invoke("pin-copy-text", t);
    showHud("已复制选中文字");
    selBar.classList.add("hidden");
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
document.getElementById("btn-close-pin").addEventListener("click", () => ipcRenderer.send("pin-close"));

pinFrame.addEventListener("dblclick", (e) => {
  if (e.target.closest("#hover-bar") || e.target.closest("#sel-bar") || e.target.classList.contains("ocr-box")) return;
  if (e.shiftKey || config.pin?.doubleClickClose === false) toggleThumbnail();
  else ipcRenderer.send("pin-close");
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
    ocrEnabled
  });
});

ipcRenderer.on("pin-menu-cmd", async (_e, cmd) => {
  if (cmd === "live-ocr") toggleLiveOcr();
  else if (cmd === "open-studio") openPinInStudio();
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
    ipcRenderer.send("pin-close");
  }
});

window.addEventListener("keydown", async (e) => {
  if (e.code === "Space") spaceHeld = true;
  if (e.key === "Escape" || e.key === "Delete") {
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
  if (e.code === "Space") spaceHeld = false;
});
