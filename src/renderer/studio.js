"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { fileURLToPath, pathToFileURL } = require("url");
const { ipcRenderer } = require("electron");
const { formatAiTranslateQuery } = require("../config");
const { readPngDimensions, slicePngBufferForOcr } = require("../scroll-stitcher");
const ort = require("onnxruntime-node");
const localOCR = require("esearch-ocr");
const DiffMatchPatch = require("diff-match-patch");

const dmp = new DiffMatchPatch();

const ocrStatusEl = document.getElementById("ocr-status");
const ocrStatusText = document.getElementById("ocr-status-text");
const engineSelect = document.getElementById("engine-select");
const manualSearchInput = document.getElementById("manual-search-input");
const chkAutoSearch = document.getElementById("chk-auto-search");
const btnPinImg = document.getElementById("btn-pin-img");
const btnReocr = document.getElementById("btn-reocr");
const btnImgYandex = document.getElementById("btn-img-yandex");
const visualEngineSelect = document.getElementById("visual-engine-select");
const imgMeta = document.getElementById("img-meta");
const imgEmpty = document.getElementById("img-empty");
const imgStage = document.getElementById("img-stage");
const ocrImg = document.getElementById("ocr-img");
const imgDragChip = document.getElementById("img-drag-chip");
const studioOcrLayer = document.getElementById("studio-ocr-layer");
const rightPane = document.getElementById("right-pane");
const ocrEditor = document.getElementById("ocr-editor");
const charCount = document.getElementById("char-count");
const editB = document.getElementById("edit_b");
const tabStrip = document.getElementById("tab-strip");
const browserSlot = document.getElementById("browser-slot");
const browserPlaceholder = document.getElementById("browser-placeholder");
const bpQuickEngines = document.getElementById("bp-quick-engines");
const leftPane = document.getElementById("left-pane");
const splitResizer = document.getElementById("split-resizer");
const iconSun = document.getElementById("icon-sun");
const iconMoon = document.getElementById("icon-moon");
const chunkPanel = document.getElementById("chunk-panel");
const chunkSummary = document.getElementById("chunk-summary");
const chunkList = document.getElementById("chunk-list");
const btnChunkPrev = document.getElementById("btn-chunk-prev");
const btnChunkNext = document.getElementById("btn-chunk-next");
const btnChunkClose = document.getElementById("btn-chunk-close");
const chkAutoChunk = document.getElementById("chk-auto-chunk");

const autoChunkToggleEl = document.getElementById("auto-chunk-toggle");
const ocrModeGroupEl = document.getElementById("ocr-mode-group");
const ebNobrBtn = document.getElementById("eb-nobr");
const imgViewport = document.getElementById("img-viewport");
const imgFooter = document.getElementById("img-footer");
const imagePanel = document.getElementById("image-panel");
const editorPanel = document.getElementById("editor-panel");
const btnChunkCopyFull = document.getElementById("btn-chunk-copy-full");
const searchAllLabel = document.getElementById("search-all-label");
const copyAllLabel = document.getElementById("copy-all-label");
const studioToastEl = document.getElementById("studio-toast");

const TRANSLATE_CHUNK_LIMIT = 4200;
const TRANSLATE_ENGINE_IDS = new Set(["google_ai_tr", "google_tr", "deepl", "baidu_tr", "bing_dict"]);

let ocrRunner = null;
let ocrInitPromise = null;
let config = {};
let currentTaskKind = "idle"; // "idle" | "image-ocr" | "text-translate" | "text-search"
let activeTaskSeq = 0;
let currentImageDataUrl = "";
let currentImageFilePath = "";
let currentLines = [];
let currentParagraphs = [];
let paragraphMode = true;
let autoSelectSearch = true;
let autoChunkEnabled = true;
let selectedEngineId = "auto";
let activeSelectionText = "";
let hasActiveTab = false;
let lastAutoSearchedText = "";
let fullChunkSourceText = "";
let translateChunks = [];
let activeChunkIdx = -1;
let studioToastTimer = null;
let selectionTimerId = null;
let selectionEvalSeq = 0;

function showStudioToast(msg, durationMs = 2600) {
  if (!studioToastEl || !msg) return;
  studioToastEl.textContent = String(msg);
  studioToastEl.classList.remove("hidden");
  clearTimeout(studioToastTimer);
  studioToastTimer = setTimeout(() => {
    studioToastEl.classList.add("hidden");
  }, durationMs);
}

ipcRenderer.on("studio-toast", (_e, msg) => showStudioToast(msg, 3400));

function setResolvedTheme(resolved) {
  const mode = resolved === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = mode;
  iconSun.classList.toggle("hidden", mode === "light");
  iconMoon.classList.toggle("hidden", mode === "dark");
}

ipcRenderer.on("theme-changed", (_e, { resolved }) => setResolvedTheme(resolved));

/* =========================================================================
 * 1. Pre-Warm Offline PP-OCRv6 Engine
 * ========================================================================= */
async function ensureOcrInitialized() {
  if (ocrRunner) return ocrRunner;
  if (ocrInitPromise) return ocrInitPromise;

  ocrInitPromise = (async () => {
    const t0 = performance.now();
    const info = await ipcRenderer.invoke("studio-get-init-info");
    config = info.config || {};
    setResolvedTheme(info.resolvedTheme || "light");
    applyConfigToUi();

    const ppocrDir = info.ppocrDir;
    const detPath = path.join(ppocrDir, "ppocr6_small_det.onnx");
    const recPath = path.join(ppocrDir, "ppocr6_small_rec.onnx");
    const dicPath = path.join(ppocrDir, "dic.txt");

    const cpuThreads = Math.min(4, Math.max(2, Math.floor((os.cpus()?.length || 4) / 2)));
    const runner = await localOCR.init({
      det: { input: detPath, ratio: 0.75 },
      rec: {
        input: recPath,
        decodeDic: fs.readFileSync(dicPath, "utf8"),
        optimize: { space: false }
      },
      ort,
      ortOption: {
        executionProviders: [{ name: "cpu" }],
        intraOpNumThreads: cpuThreads,
        interOpNumThreads: 1,
        graphOptimizationLevel: "all"
      }
    });

    const warmCanvas = document.createElement("canvas");
    warmCanvas.width = 96;
    warmCanvas.height = 32;
    const wctx = warmCanvas.getContext("2d");
    wctx.fillStyle = "#ffffff";
    wctx.fillRect(0, 0, 96, 32);
    wctx.fillStyle = "#000000";
    wctx.font = "16px sans-serif";
    wctx.fillText("OK", 10, 22);
    try {
      await runner.ocr(warmCanvas.toDataURL("image/png"));
    } catch {}

    ocrRunner = runner;
    const initMs = Math.round(performance.now() - t0);
    ocrStatusEl.className = "status-pill status-ok";
    ocrStatusText.textContent = `OCR 程序已就绪`;
    ocrStatusEl.title = `离线 OCR 引擎初始化耗时 ${initMs}ms`;
    ipcRenderer.send("studio-ocr-ready", { ready: true, initMs });
    return runner;
  })();

  ocrInitPromise.catch((err) => {
    ocrStatusText.textContent = `OCR 初始化失败`;
    ocrStatusEl.title = err.message;
    ipcRenderer.send("studio-ocr-ready", { ready: false, error: err.message });
  });

  return ocrInitPromise;
}

function extractPngBufferForOcr(imageDataUrl, imageFilePath = null) {
  try {
    if (imageFilePath && fs.existsSync(imageFilePath)) {
      return fs.readFileSync(imageFilePath);
    }
    if (typeof imageDataUrl === "string") {
      const m = /^data:image\/png;base64,(.+)$/i.exec(imageDataUrl);
      if (m) return Buffer.from(m[1], "base64");
      if (/^file:\/\//i.test(imageDataUrl)) {
        const cleanUrl = imageDataUrl.split("?")[0];
        const fp = fileURLToPath(cleanUrl);
        if (fs.existsSync(fp)) return fs.readFileSync(fp);
      }
    }
  } catch {}
  return null;
}

function measureGlobalOcrBox(box) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pt of box) {
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    w: Math.max(1, maxX - minX),
    h: Math.max(4, maxY - minY)
  };
}

function buildParagraphsFromMergedLines(sortedLines) {
  if (sortedLines.length === 0) return [];
  const rows = [];
  for (const item of sortedLines) {
    const m = item._metrics || measureGlobalOcrBox(item.box);
    const lastRow = rows[rows.length - 1];
    if (
      lastRow &&
      Math.abs(m.cy - lastRow.cy) <= Math.min(m.h, lastRow.avgH) * 0.52 &&
      m.minX >= lastRow.maxX - Math.min(m.h, lastRow.avgH) * 0.8
    ) {
      lastRow.items.push({ item, m });
      lastRow.maxX = Math.max(lastRow.maxX, m.maxX);
      lastRow.cy = (lastRow.cy * (lastRow.items.length - 1) + m.cy) / lastRow.items.length;
    } else {
      rows.push({
        cy: m.cy,
        minY: m.minY,
        maxY: m.maxY,
        minX: m.minX,
        maxX: m.maxX,
        avgH: m.h,
        items: [{ item, m }]
      });
    }
  }

  return rows
    .map((r) => {
      r.items.sort((a, b) => a.m.minX - b.m.minX);
      return r.items.map((x) => x.item.text).filter(Boolean).join(" ").trim();
    })
    .filter(Boolean);
}

async function runOcrOnDataUrl(imageDataUrl, { imageFilePath = null, onProgress = null } = {}) {
  const runner = await ensureOcrInitialized();
  const t0 = performance.now();

  const pngBuf = extractPngBufferForOcr(imageDataUrl, imageFilePath);
  const dim = pngBuf ? readPngDimensions(pngBuf) : null;

  // Automatic Overlapped Slice PP-OCRv6 Pipeline for Long Screenshots (> 2400px tall)
  if (pngBuf && dim && dim.height > 2400) {
    const sliced = slicePngBufferForOcr(pngBuf, {
      thresholdHeight: 2400,
      sliceHeight: 1800,
      overlap: 160
    });

    if (sliced.sliced && sliced.slices.length > 1) {
      const merged = [];
      const totalSlices = sliced.slices.length;

      for (const s of sliced.slices) {
        if (typeof onProgress === "function") {
          onProgress({ current: s.index + 1, total: totalSlices });
        }
        const sRes = await runner.ocr(s.dataUrl);
        const sLines = Array.isArray(sRes.columns)
          ? sRes.columns.flatMap((col) => (Array.isArray(col.src) ? col.src : []))
          : Array.isArray(sRes.src)
          ? sRes.src
          : [];

        for (const l of sLines) {
          if (!l || !l.text || !Array.isArray(l.box) || l.box.length < 4) continue;
          const localM = measureGlobalOcrBox(l.box);

          // Discard truncated half-glyph fragments touching an interior cut edge within 2.5px
          // (the 160px overlap ensures the neighboring slice sees this exact line ~80px away from the edge!)
          if (s.index > 0 && localM.minY <= 2.5) continue;
          if (s.index < totalSlices - 1 && localM.maxY >= s.height - 2.5) continue;

          const topClearance = s.index > 0 ? localM.minY : 9999;
          const botClearance = s.index < totalSlices - 1 ? Math.max(0, s.height - localM.maxY) : 9999;
          const edgeClearance = Math.min(topClearance, botClearance);

          const globalBox = l.box.map((pt) => [pt[0], pt[1] + s.offsetY]);
          const globalM = measureGlobalOcrBox(globalBox);
          const candidate = {
            box: globalBox,
            text: String(l.text).trim(),
            mean: typeof l.mean === "number" ? l.mean : 0.9,
            _metrics: globalM,
            _clearance: edgeClearance
          };
          if (!candidate.text) continue;

          // Deduplicate against overlapping detections near [s.offsetY, s.offsetY + s.overlapTop]
          let duplicateIdx = -1;
          for (let k = merged.length - 1; k >= 0; k--) {
            const prev = merged[k];
            if (globalM.minY - prev._metrics.maxY > 220) break;
            const cyDiff = Math.abs(globalM.cy - prev._metrics.cy);
            const minH = Math.min(globalM.h, prev._metrics.h);
            if (cyDiff > Math.max(10, minH * 0.68)) continue;

            const interX = Math.min(globalM.maxX, prev._metrics.maxX) - Math.max(globalM.minX, prev._metrics.minX);
            const minW = Math.max(1, Math.min(globalM.w, prev._metrics.w));
            if (interX / minW >= 0.34) {
              duplicateIdx = k;
              break;
            }
          }

          if (duplicateIdx >= 0) {
            const prev = merged[duplicateIdx];
            const candBetter =
              candidate._clearance > prev._clearance + 8 ||
              (Math.abs(candidate._clearance - prev._clearance) <= 8 && candidate.text.length > prev.text.length);
            if (candBetter) {
              merged[duplicateIdx] = candidate;
            }
          } else {
            merged.push(candidate);
          }
        }
      }

      merged.sort((a, b) => {
        const minH = Math.min(a._metrics.h, b._metrics.h);
        if (Math.abs(a._metrics.cy - b._metrics.cy) > minH * 0.52) {
          return a._metrics.cy - b._metrics.cy;
        }
        return a._metrics.minX - b._metrics.minX;
      });

      const paragraphs = buildParagraphsFromMergedLines(merged);
      const cleanLines = merged.map((l) => ({ box: l.box, text: l.text, mean: l.mean }));
      const fullText = (paragraphs.length > 0 ? paragraphs : cleanLines.map((l) => l.text)).join("\n");
      return {
        elapsedMs: Math.round(performance.now() - t0),
        lines: cleanLines,
        paragraphs,
        fullText,
        sliceCount: totalSlices
      };
    }
  }

  let effectiveInput = imageDataUrl;
  if (!effectiveInput && pngBuf) {
    effectiveInput = `data:image/png;base64,${pngBuf.toString("base64")}`;
  }

  const res = await runner.ocr(effectiveInput);
  const elapsedMs = Math.round(performance.now() - t0);

  const lines = Array.isArray(res.columns)
    ? res.columns.flatMap((col) => (Array.isArray(col.src) ? col.src : []))
    : Array.isArray(res.src)
    ? res.src
    : [];

  const paragraphs = Array.isArray(res.parragraphs)
    ? res.parragraphs.map((p) => p.text).filter(Boolean)
    : lines.map((l) => l.text).filter(Boolean);

  const fullText = (paragraphs.length > 0 ? paragraphs : lines.map((l) => l.text)).join("\n");
  return {
    elapsedMs,
    lines: lines.map((l) => ({ box: l.box, text: l.text, mean: l.mean })),
    paragraphs,
    fullText,
    sliceCount: 1
  };
}

ipcRenderer.on("run-headless-ocr", async (_e, { reqId, imageDataUrl, imageFilePath }) => {
  try {
    const result = await runOcrOnDataUrl(imageDataUrl, { imageFilePath: imageFilePath || null });
    ipcRenderer.send("headless-ocr-done", { reqId, ok: true, result });
  } catch (err) {
    ipcRenderer.send("headless-ocr-done", { reqId, ok: false, error: err.message });
  }
});

/* =========================================================================
 * 2. Studio Task Handling & Rotated Overlay + Bidirectional Highlight Sync
 * ========================================================================= */
function clearOcrModeHighlight() {
  const pBtn = document.getElementById("btn-mode-para");
  const lBtn = document.getElementById("btn-mode-line");
  pBtn?.classList.remove("active");
  pBtn?.setAttribute("aria-selected", "false");
  lBtn?.classList.remove("active");
  lBtn?.setAttribute("aria-selected", "false");
}

function resetImageOcrContext() {
  currentImageDataUrl = "";
  currentImageFilePath = "";
  currentLines = [];
  currentParagraphs = [];
  ocrImg.onload = null;
  ocrImg.onerror = null;
  ocrImg.removeAttribute("src");
  studioOcrLayer.innerHTML = "";
  imgStage.classList.add("hidden");
  if (imgFooter) imgFooter.classList.add("hidden");
  imgEmpty.classList.remove("hidden");
  btnPinImg.disabled = true;
  btnReocr.disabled = true;
  btnImgYandex.disabled = true;
  imgMeta.textContent = "按 Alt+O 框选识屏，或 Ctrl+V 粘贴图像";
  clearOcrModeHighlight();
  hideFloatingEditBar({ clearSelection: true });
}

function applyConfigToUi(opts = {}) {
  const changed = Array.isArray(opts.changedKeys) ? new Set(opts.changedKeys) : null;
  // Surgical patch mode: e.g. changing screenshot quality from Snipper must NEVER clobber temporary Studio toggles!
  if (changed && changed.size > 0 && !changed.has("search.autoSelectSearch") && !changed.has("search.autoChunkTranslate") && !changed.has("search.engines")) {
    return;
  }

  if (!changed || changed.has("search.autoSelectSearch")) {
    autoSelectSearch = config.search?.autoSelectSearch !== false;
    chkAutoSearch.checked = autoSelectSearch;
  }
  if (!changed || changed.has("search.autoChunkTranslate")) {
    const nextChunkPref = config.search?.autoChunkTranslate !== false;
    applyAutoChunkEnabled(nextChunkPref, { persist: false });
  }

  if (!changed || changed.has("search.engines")) {
    const engines = config.search?.engines || [];
    engineSelect.innerHTML = `<option value="auto">智能分流</option>`;
    bpQuickEngines.innerHTML = "";
    for (const eng of engines) {
      const opt = document.createElement("option");
      opt.value = eng.id;
      opt.textContent = eng.name;
      engineSelect.appendChild(opt);

      const chip = document.createElement("button");
      chip.className = "bp-chip";
      chip.textContent = eng.name;
      chip.addEventListener("click", () => {
        const q =
          !editB.classList.contains("hidden") && activeSelectionText
            ? activeSelectionText
            : ocrEditor.value.trim() || manualSearchInput.value.trim();
        if (q) dispatchSearchOrTranslate(q, { engineId: eng.id, newTab: true });
      });
      bpQuickEngines.appendChild(chip);
    }
    if (selectedEngineId) engineSelect.value = selectedEngineId;
  }
  syncEditorToolbarContext();
}

ipcRenderer.on("config-updated", (_e, nextCfg, meta) => {
  config = nextCfg || {};
  applyConfigToUi({ changedKeys: meta?.changedKeys });
});

ipcRenderer.on("studio-load-task", async (_e, payload) => {
  if (payload.resolvedTheme) setResolvedTheme(payload.resolvedTheme);
  if (payload.config) {
    config = payload.config;
    applyConfigToUi();
  }

  if (payload.mode === "clipboard-translate") {
    activeTaskSeq++;
    currentTaskKind = "text-translate";
    resetImageOcrContext();
    const targetEngine = payload.preferredEngineId || config.search?.defaultTranslateEngine || "google_ai_tr";
    handleTranslateTextPipeline(payload.text || "", {
      engineId: targetEngine,
      focusTextMode: true,
      resetImageContext: true
    });
    return;
  }

  if (payload.mode === "text-search") {
    activeTaskSeq++;
    currentTaskKind = "text-search";
    resetImageOcrContext();
    clearTranslateChunks(false);
    leftPane.classList.remove("translate-text-mode");
    ocrEditor.value = payload.text || "";
    updateCharCount();
    manualSearchInput.value = payload.text || "";
    return;
  }

  if (payload.visualSearchEngine && visualEngineSelect) {
    visualEngineSelect.value = payload.visualSearchEngine;
  }

  if (payload.imageDataUrl || payload.imageFilePath) {
    const displaySrc =
      payload.imageDataUrl ||
      (payload.imageFilePath ? `${pathToFileURL(payload.imageFilePath).href}?t=${Date.now()}` : "");
    await loadImageAndRecognize(displaySrc, {
      imageFilePath: payload.imageFilePath || null,
      autoSearchAll: Boolean(payload.autoSearchAll),
      translateAllWithChunks: payload.mode === "image-ocr-translate",
      initialQuery: payload.initialQuery || "",
      preferredEngineId: payload.preferredEngineId || null
    });
  }
});

function splitTextIntoTranslateChunks(rawText, maxChars = TRANSLATE_CHUNK_LIMIT) {
  const normalized = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const chunks = [];
  let pos = 0;
  const total = normalized.length;

  while (pos < total) {
    while (pos < total && /\s/.test(normalized[pos])) pos++;
    if (pos >= total) break;
    if (total - pos <= maxChars) {
      const tail = normalized.slice(pos).trim();
      if (tail) chunks.push(tail);
      break;
    }

    const endLimit = pos + maxChars;
    let cut = -1;

    // 1. Prefer paragraph boundary (\n\n) in the last 40% of window
    const minPara = pos + Math.floor(maxChars * 0.6);
    const paraIdx = normalized.lastIndexOf("\n\n", endLimit);
    if (paraIdx >= minPara) {
      cut = paraIdx + 2;
    }

    // 2. Else prefer single line break (\n)
    if (cut < 0) {
      const nlIdx = normalized.lastIndexOf("\n", endLimit);
      if (nlIdx >= minPara) cut = nlIdx + 1;
    }

    // 3. Else prefer sentence punctuation
    if (cut < 0) {
      const minSent = pos + Math.floor(maxChars * 0.65);
      for (let i = endLimit - 1; i >= minSent; i--) {
        if (/[。！？.!?；;]/.test(normalized[i])) {
          cut = i + 1;
          break;
        }
      }
    }

    // 4. Else prefer whitespace so English words aren't split mid-word
    if (cut < 0) {
      const minSpace = pos + Math.floor(maxChars * 0.78);
      for (let i = endLimit - 1; i >= minSpace; i--) {
        if (normalized[i] === " " || normalized[i] === "\t") {
          cut = i + 1;
          break;
        }
      }
    }

    // 5. Fallback clean cut (never split UTF-16 surrogate pair)
    if (cut < 0) {
      cut = endLimit;
      const code = normalized.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff && cut > pos + 1) cut--;
    }

    const piece = normalized.slice(pos, cut).trim();
    if (piece) chunks.push(piece);
    pos = cut;
  }

  return chunks;
}

function syncEditorEditsToActiveChunk() {
  if (translateChunks.length <= 1 || activeChunkIdx < 0 || activeChunkIdx >= translateChunks.length) return;
  translateChunks[activeChunkIdx] = ocrEditor.value;
  fullChunkSourceText = translateChunks.join("\n\n");
  if (chunkSummary) {
    chunkSummary.textContent = `${activeChunkIdx + 1}/${translateChunks.length} 块 · ${fullChunkSourceText.length.toLocaleString()} 字`;
  }
  if (chunkList) {
    const card = chunkList.querySelector(`.chunk-item[data-chunk-idx="${activeChunkIdx}"]`);
    if (card) {
      const metaEl = card.querySelector(".chunk-item-meta");
      const prevEl = card.querySelector(".chunk-item-preview");
      const updated = translateChunks[activeChunkIdx];
      if (metaEl) metaEl.textContent = `${updated.length.toLocaleString()} 字`;
      if (prevEl) prevEl.textContent = updated.replace(/\s+/g, " ").slice(0, 140);
    }
  }
}

function clearTranslateChunks(restoreFullText = false) {
  if (translateChunks.length > 1 && activeChunkIdx >= 0) {
    syncEditorEditsToActiveChunk();
  }
  const mergedText = fullChunkSourceText;
  fullChunkSourceText = "";
  translateChunks = [];
  activeChunkIdx = -1;
  if (chunkPanel) chunkPanel.classList.add("hidden");
  if (chunkList) chunkList.innerHTML = "";
  if (restoreFullText && mergedText) {
    ocrEditor.value = mergedText;
    updateCharCount();
  } else {
    syncEditorToolbarContext();
  }
}

function syncChunkActiveVisuals() {
  if (!chunkList) return;
  const total = translateChunks.length;
  if (chunkSummary) {
    chunkSummary.textContent = `${activeChunkIdx + 1}/${total} 块 · ${fullChunkSourceText.length.toLocaleString()} 字`;
  }
  if (btnChunkPrev) btnChunkPrev.disabled = activeChunkIdx <= 0;
  if (btnChunkNext) btnChunkNext.disabled = activeChunkIdx >= total - 1;

  const cards = chunkList.querySelectorAll(".chunk-item");
  cards.forEach((card, idx) => {
    const active = idx === activeChunkIdx;
    card.classList.toggle("active", active);
    card.setAttribute("aria-selected", active ? "true" : "false");
    if (active) {
      card.scrollIntoView({ block: "nearest" });
    }
  });
}

function selectTranslateChunk(idx, dispatchTranslate = true) {
  if (idx < 0 || idx >= translateChunks.length) return;
  if (activeChunkIdx >= 0 && activeChunkIdx !== idx && activeChunkIdx < translateChunks.length) {
    syncEditorEditsToActiveChunk();
  }
  activeChunkIdx = idx;
  const chunkText = translateChunks[idx];
  ocrEditor.value = chunkText;
  updateCharCount();
  manualSearchInput.value = chunkText.replace(/\s*\n+\s*/g, " ");
  syncChunkActiveVisuals();

  if (dispatchTranslate && chunkText) {
    triggerSearch(chunkText, {
      engineId: selectedEngineId && selectedEngineId !== "auto" ? selectedEngineId : (config.search?.defaultTranslateEngine || "google_ai_tr"),
      newTab: false
    });
  }
}

function renderTranslateChunkCards() {
  if (!chunkList) return;
  chunkList.innerHTML = "";
  translateChunks.forEach((piece, idx) => {
    const card = document.createElement("div");
    card.className = "chunk-item";
    card.dataset.chunkIdx = String(idx);
    card.setAttribute("role", "option");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-selected", "false");
    card.setAttribute("draggable", "true");
    card.title = "点击直接翻译该段；按住可直接拖到右侧搜索/翻译框中";

    const head = document.createElement("div");
    head.className = "chunk-item-head";

    const leftMeta = document.createElement("div");
    leftMeta.className = "chunk-item-left";

    const grip = document.createElement("span");
    grip.className = "chunk-grip";
    grip.setAttribute("aria-hidden", "true");
    grip.innerHTML = `<svg viewBox="0 0 12 16" width="10" height="12" fill="currentColor"><circle cx="3.5" cy="4" r="1.15"/><circle cx="8.5" cy="4" r="1.15"/><circle cx="3.5" cy="8" r="1.15"/><circle cx="8.5" cy="8" r="1.15"/><circle cx="3.5" cy="12" r="1.15"/><circle cx="8.5" cy="12" r="1.15"/></svg>`;

    const pill = document.createElement("span");
    pill.className = "chunk-idx-pill";
    pill.textContent = `第 ${idx + 1} 块`;

    leftMeta.append(grip, pill);

    const rightMeta = document.createElement("div");
    rightMeta.className = "chunk-item-right";

    const meta = document.createElement("span");
    meta.className = "chunk-item-meta";
    meta.textContent = `${piece.length.toLocaleString()} 字`;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "chunk-copy-btn";
    copyBtn.setAttribute("draggable", "false");
    copyBtn.title = `复制第 ${idx + 1} 块全文`;
    const copyIconSvg = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="8.5" height="9" rx="1.5"/><path d="M3.5 11H3a1.5 1.5 0 01-1.5-1.5V3A1.5 1.5 0 013 1.5h6.5A1.5 1.5 0 0111 3v.5"/></svg>`;
    copyBtn.innerHTML = `${copyIconSvg}<span>复制</span>`;
    copyBtn.addEventListener("mousedown", (ev) => ev.stopPropagation());
    copyBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const latestPiece = translateChunks[idx] ?? piece;
      await ipcRenderer.invoke("clipboard-write-text", latestPiece);
      copyBtn.classList.add("copied");
      const span = copyBtn.querySelector("span");
      if (span) span.textContent = "已复制";
      setTimeout(() => {
        copyBtn.classList.remove("copied");
        if (span) span.textContent = "复制";
      }, 1100);
    });

    rightMeta.append(meta, copyBtn);
    head.append(leftMeta, rightMeta);

    const preview = document.createElement("div");
    preview.className = "chunk-item-preview";
    preview.textContent = piece.replace(/\s+/g, " ").slice(0, 140);

    card.append(head, preview);

    card.addEventListener("click", () => selectTranslateChunk(idx, true));
    card.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        selectTranslateChunk(idx, true);
      }
    });
    card.addEventListener("dragstart", (ev) => {
      card.classList.add("dragging");
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "copy";
        const latestPiece = translateChunks[idx] ?? piece;
        const activeEng =
          engineSelect && engineSelect.value && engineSelect.value !== "auto"
            ? engineSelect.value
            : config.search?.defaultTranslateEngine || "google_ai_tr";
        const plainPayload = activeEng === "google_ai_tr" ? formatAiTranslateQuery(config, latestPiece) : latestPiece;
        ev.dataTransfer.setData("text/plain", plainPayload);
        ev.dataTransfer.setData("application/x-hcut-chunk", latestPiece);
      }
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
    });

    chunkList.appendChild(card);
  });
}

function handleTranslateTextPipeline(rawText, { engineId = null, focusTextMode = false, dispatchFirst = true, resetImageContext = false } = {}) {
  const targetEngine = engineId || config.search?.defaultTranslateEngine || "google_ai_tr";
  selectedEngineId = targetEngine;
  if (engineSelect) engineSelect.value = targetEngine;
  lastAutoSearchedText = "";
  hideFloatingEditBar({ clearSelection: true });

  if (resetImageContext) {
    resetImageOcrContext();
  }
  if (focusTextMode) {
    // F2 pure text translate MUST unconditionally enter text-only layout (never leaked into by stale OCR images)
    leftPane.classList.add("translate-text-mode");
  }

  const normalized = String(rawText || "").replace(/\r\n/g, "\n").trim();
  const chunks = autoChunkEnabled ? splitTextIntoTranslateChunks(normalized, TRANSLATE_CHUNK_LIMIT) : (normalized ? [normalized] : []);
  if (chunks.length <= 1) {
    clearTranslateChunks(false);
    const single = chunks[0] || "";
    ocrEditor.value = single;
    updateCharCount();
    manualSearchInput.value = single.replace(/\s*\n+\s*/g, " ");
    if (dispatchFirst && single) {
      triggerSearch(single, { engineId: targetEngine, newTab: false });
    } else if (!single) {
      manualSearchInput.focus();
    }
    return;
  }

  fullChunkSourceText = normalized;
  translateChunks = chunks;
  activeChunkIdx = -1;
  renderTranslateChunkCards();
  chunkPanel.classList.remove("hidden");
  syncEditorToolbarContext();
  selectTranslateChunk(0, dispatchFirst);
}

function applyAutoChunkEnabled(enabled, { persist = false } = {}) {
  autoChunkEnabled = Boolean(enabled);
  if (chkAutoChunk) chkAutoChunk.checked = autoChunkEnabled;
  if (persist) {
    ipcRenderer.send("studio-save-auto-chunk", autoChunkEnabled);
  }
  if (!autoChunkEnabled) {
    if (translateChunks.length > 1) {
      syncEditorEditsToActiveChunk();
      const mergedFull = fullChunkSourceText;
      clearTranslateChunks(true);
      if (mergedFull) {
        manualSearchInput.value = mergedFull.replace(/\s*\n+\s*/g, " ");
      }
    }
  } else if (translateChunks.length <= 1) {
    const cur = ocrEditor.value.trim();
    if (cur.length > TRANSLATE_CHUNK_LIMIT) {
      const targetEng =
        selectedEngineId && TRANSLATE_ENGINE_IDS.has(selectedEngineId)
          ? selectedEngineId
          : config.search?.defaultTranslateEngine || "google_ai_tr";
      handleTranslateTextPipeline(cur, {
        engineId: targetEng,
        focusTextMode: false,
        dispatchFirst: false
      });
    }
  }
  syncEditorToolbarContext();
}

if (chkAutoChunk) {
  chkAutoChunk.addEventListener("change", () => {
    applyAutoChunkEnabled(chkAutoChunk.checked, { persist: true });
  });
}

if (btnChunkPrev) {
  btnChunkPrev.addEventListener("click", () => {
    if (activeChunkIdx > 0) selectTranslateChunk(activeChunkIdx - 1, true);
  });
}
if (btnChunkNext) {
  btnChunkNext.addEventListener("click", () => {
    if (activeChunkIdx >= 0 && activeChunkIdx < translateChunks.length - 1) {
      selectTranslateChunk(activeChunkIdx + 1, true);
    }
  });
}
if (btnChunkCopyFull) {
  btnChunkCopyFull.addEventListener("click", async () => {
    syncEditorEditsToActiveChunk();
    const fullDoc = fullChunkSourceText || ocrEditor.value;
    await ipcRenderer.invoke("clipboard-write-text", fullDoc);
    btnChunkCopyFull.textContent = "已复制";
    setTimeout(() => (btnChunkCopyFull.textContent = "复制全文"), 1100);
  });
}
if (btnChunkClose) {
  btnChunkClose.addEventListener("click", () => {
    // Only merge the current document without permanently mutating global autoChunkTranslate preference!
    syncEditorEditsToActiveChunk();
    const mergedFull = fullChunkSourceText;
    clearTranslateChunks(true);
    if (mergedFull) manualSearchInput.value = mergedFull.replace(/\s*\n+\s*/g, " ");
  });
}

async function loadImageAndRecognize(imageDataUrl, opts = {}) {
  const mySeq = ++activeTaskSeq;
  currentTaskKind = "image-ocr";
  leftPane.classList.remove("translate-text-mode");
  clearTranslateChunks(false);
  currentImageDataUrl = imageDataUrl || "";
  currentImageFilePath = opts.imageFilePath || "";
  lastAutoSearchedText = "";
  ipcRenderer.send("studio-prepare-drag-file", {
    imageDataUrl: currentImageDataUrl,
    imageFilePath: currentImageFilePath || null
  });
  imgEmpty.classList.add("hidden");
  imgStage.classList.remove("hidden");
  if (imgFooter) imgFooter.classList.remove("hidden");
  hideFloatingEditBar({ clearSelection: true });
  btnPinImg.disabled = false;
  btnReocr.disabled = false;
  btnImgYandex.disabled = false;
  imgMeta.textContent = "正在离线识别...";

  await new Promise((resolve) => {
    ocrImg.onload = resolve;
    ocrImg.onerror = resolve;
    ocrImg.src = imageDataUrl;
  });
  if (mySeq !== activeTaskSeq) return;

  try {
    const res = await runOcrOnDataUrl(imageDataUrl, {
      imageFilePath: currentImageFilePath || null,
      onProgress: ({ current, total }) => {
        if (mySeq === activeTaskSeq) {
          imgMeta.textContent = `长图分段识别中 (${current}/${total})...`;
        }
      }
    });
    if (mySeq !== activeTaskSeq) return;
    currentLines = res.lines;
    currentParagraphs = res.paragraphs;

    renderStudioOcrOverlay();
    let txt = paragraphMode ? currentParagraphs.join("\n") : currentLines.map((l) => l.text).join("\n");
    const autoCleaned = Boolean(config.ocr?.autoRemoveNewlines);
    if (autoCleaned) {
      txt = smartCleanNewlines(txt);
    }
    const pBtn = document.getElementById("btn-mode-para");
    const lBtn = document.getElementById("btn-mode-line");
    pBtn?.classList.toggle("active", !autoCleaned && paragraphMode);
    pBtn?.setAttribute("aria-selected", !autoCleaned && paragraphMode ? "true" : "false");
    lBtn?.classList.toggle("active", !autoCleaned && !paragraphMode);
    lBtn?.setAttribute("aria-selected", !autoCleaned && !paragraphMode ? "true" : "false");
    ocrEditor.value = txt;
    updateCharCount();

    const sliceNote = res.sliceCount && res.sliceCount > 1 ? ` · ${res.sliceCount} 段长图拼接` : "";
    imgMeta.textContent = `${currentLines.length} 个文本块${sliceNote} · ${res.elapsedMs} ms`;

    if (config.ocr?.autoCopyOcrText && txt) {
      ipcRenderer.invoke("clipboard-write-text", txt);
    }

    if (opts.translateAllWithChunks && txt.trim()) {
      handleTranslateTextPipeline(txt, {
        engineId: opts.preferredEngineId || config.search?.defaultTranslateEngine || "google_ai_tr",
        focusTextMode: false
      });
    } else if (opts.initialQuery) {
      manualSearchInput.value = opts.initialQuery;
    } else if (opts.autoSearchAll && txt.trim()) {
      const q = smartCleanNewlines(txt).slice(0, 180);
      triggerSearch(q, { engineId: opts.preferredEngineId || null, newTab: false });
    }
  } catch (err) {
    if (mySeq === activeTaskSeq) {
      imgMeta.textContent = `识别失败: ${err.message}`;
    }
  }
}

function renderStudioOcrOverlay() {
  studioOcrLayer.innerHTML = "";
  const natW = ocrImg.naturalWidth || 1;
  const natH = ocrImg.naturalHeight || 1;

  const probe = document.createElement("span");
  probe.style.cssText = "position:fixed;left:-9999px;top:-9999px;font-size:16px;white-space:nowrap;visibility:hidden;";
  document.body.appendChild(probe);

  currentLines.forEach((item, idx) => {
    const b = item.box;
    if (!b || b.length < 4 || !item.text) return;
    const x0 = b[0][0], y0 = b[0][1];
    const x1 = b[1][0], y1 = b[1][1];
    const x3 = b[3][0], y3 = b[3][1];
    const wPx = Math.hypot(x1 - x0, y1 - y0);
    const hPx = Math.hypot(x3 - x0, y3 - y0);
    const angleDeg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;

    probe.textContent = item.text;
    const base16W = Math.max(8, probe.getBoundingClientRect().width);

    const p = document.createElement("p");
    p.className = "studio-ocr-box";
    p.dataset.idx = String(idx);
    p.dataset.base16w = String(base16W);
    p.textContent = item.text;
    p.style.left = `${(x0 / natW) * 100}%`;
    p.style.top = `${(y0 / natH) * 100}%`;
    p.style.width = `${(wPx / natW) * 100}%`;
    p.style.height = `${(hPx / natH) * 100}%`;
    p.style.transform = `rotate(${angleDeg.toFixed(2)}deg)`;
    studioOcrLayer.appendChild(p);
  });

  probe.remove();
  requestAnimationFrame(fitStudioOverlayFonts);
}

function fitStudioOverlayFonts() {
  studioOcrLayer.querySelectorAll(".studio-ocr-box").forEach((p) => {
    const w = p.offsetWidth;
    const base = Number(p.dataset.base16w || 16);
    if (w > 2 && base > 0) {
      p.style.fontSize = `${Math.max(8, (16 * w) / base).toFixed(1)}px`;
      p.style.lineHeight = `${Math.max(10, p.offsetHeight)}px`;
    }
  });
}

window.addEventListener("resize", () => {
  requestAnimationFrame(fitStudioOverlayFonts);
  reportBrowserSlotBounds({ sync: true });
});

new ResizeObserver(() => requestAnimationFrame(fitStudioOverlayFonts)).observe(imgStage);

function syncTextareaSelectionToImageHighlight(selStart, selEnd) {
  if (!CSS || !CSS.highlights) return;
  CSS.highlights.delete("ocr-sync");
  if (selEnd <= selStart || currentLines.length === 0) return;

  const editorText = ocrEditor.value;
  const boxes = Array.from(studioOcrLayer.querySelectorAll(".studio-ocr-box"));
  if (boxes.length === 0) return;

  let rawStream = "";
  const nodeSpans = [];
  for (const box of boxes) {
    const t = box.textContent || "";
    const textNode = box.firstChild;
    if (textNode) {
      nodeSpans.push({ node: textNode, start: rawStream.length, end: rawStream.length + t.length });
    }
    rawStream += t;
  }

  const diffs = dmp.diff_main(editorText, rawStream);
  const rawStart = dmp.diff_xIndex(diffs, selStart);
  const rawEnd = dmp.diff_xIndex(diffs, selEnd);
  if (rawEnd <= rawStart) return;

  const ranges = [];
  for (const sp of nodeSpans) {
    const s = Math.max(sp.start, rawStart);
    const e = Math.min(sp.end, rawEnd);
    if (e > s) {
      const r = new Range();
      r.setStart(sp.node, s - sp.start);
      r.setEnd(sp.node, e - sp.start);
      ranges.push(r);
    }
  }
  if (ranges.length > 0) {
    CSS.highlights.set("ocr-sync", new Highlight(...ranges));
  }
}

/* =========================================================================
 * 3. Select-to-Search (#edit_b Liquid Glass Popover)
 * ========================================================================= */
const CJK_OR_FULLWIDTH_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

// Single-pass newline boundary cleaner: handles consecutive single-char lines ("甲\n乙\n丙" -> "甲乙丙", "a\nb\nc" -> "a b c")
function smartCleanNewlines(str) {
  const normalized = String(str || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  return normalized.replace(/[ \t]*\n+[ \t]*/g, (_match, offset, full) => {
    const prevCh = offset > 0 ? full[offset - 1] : "";
    const afterIdx = offset + _match.length;
    const nextCh = afterIdx < full.length ? full[afterIdx] : "";
    if (!prevCh || !nextCh) return "";
    return CJK_OR_FULLWIDTH_RE.test(prevCh) && CJK_OR_FULLWIDTH_RE.test(nextCh) ? "" : " ";
  });
}

function resolveEffectiveEngineForDispatch(engineId = null, forceType = null) {
  const engines = config.search?.engines || [];
  let chosen = engineId || (engineSelect && engineSelect.value !== "auto" ? engineSelect.value : null);
  if (chosen && forceType) {
    const engObj = engines.find((e) => e.id === chosen);
    if (engObj && engObj.type && engObj.type !== forceType) {
      chosen = null;
    }
  }
  if (!chosen && forceType === "translate") {
    chosen = config.search?.defaultTranslateEngine || "google_ai_tr";
  }
  return chosen;
}

function triggerSearch(query, { engineId = null, forceType = null, newTab = false } = {}) {
  const clean = String(query || "").trim();
  if (!clean) return;
  manualSearchInput.value = clean;
  const chosenEngine = resolveEffectiveEngineForDispatch(engineId, forceType);
  ipcRenderer.send("browser-open-search", {
    query: clean,
    engineId: chosenEngine,
    forceType,
    newTab
  });
}

function dispatchSearchOrTranslate(query, { engineId = null, forceType = null, newTab = false } = {}) {
  const clean = String(query || "").trim();
  if (!clean) return;
  const chosenEngine = resolveEffectiveEngineForDispatch(engineId, forceType);
  const isTranslateTarget = Boolean(forceType === "translate" || (chosenEngine && TRANSLATE_ENGINE_IDS.has(chosenEngine)));
  if (isTranslateTarget && autoChunkEnabled && !newTab && clean.length > TRANSLATE_CHUNK_LIMIT) {
    handleTranslateTextPipeline(clean, {
      engineId: chosenEngine || config.search?.defaultTranslateEngine || "google_ai_tr",
      focusTextMode: false,
      dispatchFirst: true
    });
    return;
  }
  triggerSearch(clean, { engineId: chosenEngine, forceType, newTab });
}

function syncEditorToolbarContext() {
  const txtLen = (ocrEditor?.value || "").length;
  const inTextTranslateMode = leftPane?.classList.contains("translate-text-mode");
  const isChunked = translateChunks.length > 1;
  // Show "长文分块" switch ONLY when chunks exist, text meets the 4,200-char limit, or long (>2,000) text is in a translate context
  const showChunkToggle = Boolean(
    isChunked ||
      txtLen >= TRANSLATE_CHUNK_LIMIT ||
      (txtLen > 2000 && (inTextTranslateMode || TRANSLATE_ENGINE_IDS.has(engineSelect?.value)))
  );
  if (autoChunkToggleEl) {
    autoChunkToggleEl.classList.toggle("hidden", !showChunkToggle);
  }
  if (ocrModeGroupEl) {
    ocrModeGroupEl.classList.toggle("hidden", Boolean(inTextTranslateMode || currentLines.length === 0));
  }
  if (searchAllLabel) {
    searchAllLabel.textContent = isChunked ? "搜本块" : "搜全文";
  }
  if (copyAllLabel && copyAllLabel.textContent !== "已复制") {
    copyAllLabel.textContent = isChunked ? "复制本块" : "复制全文";
  }
}

function hideFloatingEditBar({ clearSelection = true } = {}) {
  selectionEvalSeq++;
  if (selectionTimerId) {
    clearTimeout(selectionTimerId);
    selectionTimerId = null;
  }
  editB.classList.add("hidden");
  leftPane.classList.remove("has-selection-popover");
  if (clearSelection) {
    activeSelectionText = "";
    lastAutoSearchedText = "";
    if (CSS && CSS.highlights) CSS.highlights.delete("ocr-sync");
  }
}

function rectsOverlap(a, b, tol = 0.5) {
  return !(a.bottom <= b.top + tol || a.top >= b.bottom - tol || a.right <= b.left + tol || a.left >= b.right - tol);
}

// Accurate offscreen mirror measurement for <textarea> selection bounds (supports mouse up/down drag, scroll, double-click, keyboard Shift+Arrows & Ctrl+A)
let textareaMirrorEl = null;
function measureTextareaSelectionRect(textarea, selStart, selEnd) {
  if (!textarea || selEnd <= selStart) return null;
  const edRect = textarea.getBoundingClientRect();
  if (edRect.width <= 0 || edRect.height <= 0) return null;

  if (!textareaMirrorEl) {
    textareaMirrorEl = document.createElement("div");
    textareaMirrorEl.setAttribute("aria-hidden", "true");
    textareaMirrorEl.style.cssText =
      "position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;overflow:hidden;";
    document.body.appendChild(textareaMirrorEl);
  }

  const cs = getComputedStyle(textarea);
  const mirror = textareaMirrorEl;
  mirror.style.width = `${textarea.clientWidth}px`;
  mirror.style.fontFamily = cs.fontFamily;
  mirror.style.fontSize = cs.fontSize;
  mirror.style.fontWeight = cs.fontWeight;
  mirror.style.lineHeight = cs.lineHeight;
  mirror.style.letterSpacing = cs.letterSpacing;
  mirror.style.paddingTop = cs.paddingTop;
  mirror.style.paddingRight = cs.paddingRight;
  mirror.style.paddingBottom = cs.paddingBottom;
  mirror.style.paddingLeft = cs.paddingLeft;
  mirror.style.whiteSpace = cs.whiteSpace;
  mirror.style.overflowWrap = cs.overflowWrap;
  mirror.style.wordBreak = cs.wordBreak;
  mirror.style.tabSize = cs.tabSize;

  const val = textarea.value;
  const beforeText = val.slice(0, selStart);
  const selectedText = val.slice(selStart, selEnd);
  const afterText = val.slice(selEnd) || "\u200b";

  mirror.textContent = "";
  const spanSel = document.createElement("span");
  spanSel.textContent = selectedText;
  mirror.append(document.createTextNode(beforeText), spanSel, document.createTextNode(afterText));

  const mRect = mirror.getBoundingClientRect();
  const sRects = Array.from(spanSel.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
  if (sRects.length === 0) return null;

  const rawLeft = Math.min(...sRects.map((r) => r.left)) - mRect.left - textarea.scrollLeft + edRect.left;
  const rawRight = Math.max(...sRects.map((r) => r.right)) - mRect.left - textarea.scrollLeft + edRect.left;
  const rawTop = Math.min(...sRects.map((r) => r.top)) - mRect.top - textarea.scrollTop + edRect.top;
  const rawBottom = Math.max(...sRects.map((r) => r.bottom)) - mRect.top - textarea.scrollTop + edRect.top;

  // Intersect with visible textarea viewport
  const visTop = Math.max(edRect.top, rawTop);
  const visBottom = Math.min(edRect.bottom, rawBottom);
  const visLeft = Math.max(edRect.left, rawLeft);
  const visRight = Math.min(edRect.right, rawRight);
  if (visBottom <= visTop) return null;

  return { left: visLeft, top: visTop, right: visRight, bottom: visBottom };
}

function showFloatingEditBar(clientX, clientY, text, { anchorRect = null, source = "image" } = {}) {
  activeSelectionText = String(text || "").trim();
  if (!activeSelectionText) {
    hideFloatingEditBar({ clearSelection: true });
    return;
  }

  // Only show "去换行搜" in popover when the selected text actually spans multiple lines
  if (ebNobrBtn) {
    ebNobrBtn.classList.toggle("hidden", !/[\r\n]/.test(activeSelectionText));
  }

  // Measure REAL unscaled layout dimensions from origin (disable animation during measurement so scale(0.96) never underestimates width!)
  editB.style.animation = "none";
  editB.style.visibility = "hidden";
  editB.style.left = "0px";
  editB.style.top = "0px";
  editB.classList.remove("hidden");
  const paneRect = leftPane.getBoundingClientRect();
  const PAD = 8;
  const GAP = 10;
  const barW = Math.min(Math.max(120, paneRect.width - PAD * 2), Math.ceil(editB.offsetWidth) || 240);
  const barH = Math.ceil(editB.offsetHeight) || 36;

  // Horizontal placement: center on selection rect (or cursor), strictly clamped inside leftPane!
  const desiredCenterX = anchorRect
    ? (anchorRect.left + anchorRect.right) * 0.5 - paneRect.left
    : clientX - paneRect.left;
  const maxLeft = Math.max(PAD, paneRect.width - barW - PAD);
  const left = Math.round(Math.max(PAD, Math.min(maxLeft, desiredCenterX - barW * 0.5)));

  // Vertical placement: strictly OUTSIDE visible selected text box; if selection fills viewport, dock onto dedicated non-content chrome!
  let top = PAD;
  if (source === "image" && anchorRect && imgViewport) {
    const vpRect = imgViewport.getBoundingClientRect();
    const visTop = Math.max(vpRect.top, anchorRect.top);
    const visBottom = Math.min(vpRect.bottom, anchorRect.bottom);
    const minTop = Math.max(PAD, vpRect.top - paneRect.top + 4);
    const maxTop = Math.max(minTop, vpRect.bottom - paneRect.top - barH - 4);
    const belowTop = visBottom - paneRect.top + GAP;
    const aboveTop = visTop - paneRect.top - barH - GAP;

    if (belowTop <= maxTop) {
      top = belowTop;
    } else if (aboveTop >= minTop) {
      top = aboveTop;
    } else if (imgFooter && !imgFooter.classList.contains("hidden")) {
      // Selection covers full image viewport -> dock cleanly over the non-content #img-footer strip (0px over image text & 0px over editor header!)
      const ftRect = imgFooter.getBoundingClientRect();
      top = Math.max(PAD, Math.min(paneRect.height - barH - PAD, ftRect.bottom - paneRect.top - barH + 2));
    } else {
      const panelBottom = (imagePanel ? imagePanel.getBoundingClientRect().bottom : vpRect.bottom) - paneRect.top;
      top = Math.max(PAD, Math.min(paneRect.height - barH - PAD, panelBottom - Math.round(barH * 0.5)));
    }
  } else if (source === "editor" && ocrEditor) {
    const edRect = ocrEditor.getBoundingClientRect();
    const minTop = Math.max(PAD, edRect.top - paneRect.top + 4);
    const maxTop = Math.max(minTop, edRect.bottom - paneRect.top - barH - 6);
    const visTop = anchorRect ? Math.max(edRect.top, anchorRect.top) : clientY - 10;
    const visBottom = anchorRect ? Math.min(edRect.bottom, anchorRect.bottom) : clientY + 12;
    const belowTop = visBottom - paneRect.top + 8;
    const aboveTop = visTop - paneRect.top - barH - 8;
    if (belowTop <= maxTop) {
      top = belowTop;
    } else if (aboveTop >= minTop) {
      top = aboveTop;
    } else {
      // Selection fills visible editor viewport: dock at bottom edge of left pane (never invade editor header buttons)
      top = maxTop;
    }
  } else {
    top = Math.max(PAD, Math.min(paneRect.height - barH - PAD, clientY - paneRect.top + 14));
  }

  editB.style.left = `${left}px`;
  editB.style.top = `${Math.round(top)}px`;
  editB.style.visibility = "";
  void editB.offsetWidth;
  editB.style.animation = "";
  leftPane.classList.add("has-selection-popover");

  if (autoSelectSearch && activeSelectionText !== lastAutoSearchedText) {
    lastAutoSearchedText = activeSelectionText;
    dispatchSearchOrTranslate(activeSelectionText, { newTab: false });
  }
}

function getDomSelectionUnionRect() {
  const selObj = window.getSelection();
  if (!selObj || selObj.rangeCount === 0) return null;
  const range = selObj.getRangeAt(0);
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
  if (rects.length > 0) {
    return {
      left: Math.min(...rects.map((r) => r.left)),
      top: Math.min(...rects.map((r) => r.top)),
      right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.max(...rects.map((r) => r.bottom))
    };
  }
  const br = range.getBoundingClientRect();
  return br && (br.width > 0 || br.height > 0) ? br : null;
}

function evaluateEditorSelection(fallbackX = 0, fallbackY = 0) {
  const s = ocrEditor.selectionStart;
  const end = ocrEditor.selectionEnd;
  const sub = ocrEditor.value.slice(s, end).trim();
  syncTextareaSelectionToImageHighlight(s, end);
  if (!sub) {
    hideFloatingEditBar({ clearSelection: true });
    return;
  }
  const anchorRect = measureTextareaSelectionRect(ocrEditor, s, end);
  const edRect = ocrEditor.getBoundingClientRect();
  const cx = anchorRect ? (anchorRect.left + anchorRect.right) * 0.5 : (fallbackX || edRect.left + edRect.width * 0.5);
  const cy = anchorRect ? anchorRect.bottom : (fallbackY || edRect.top + 30);
  showFloatingEditBar(cx, cy, sub, { anchorRect, source: "editor" });
}

document.addEventListener("mousedown", (e) => {
  if (editB.classList.contains("hidden")) return;
  if (e.target.closest("#edit_b") || e.target.closest("#studio-ocr-layer") || e.target === ocrEditor) return;
  hideFloatingEditBar({ clearSelection: true });
});

leftPane.addEventListener("mouseup", (e) => {
  if (
    e.target.closest("#edit_b") ||
    e.target.closest(".card-header") ||
    e.target.closest("#img-footer") ||
    e.target.closest("#chunk-panel")
  ) {
    return;
  }

  const evalSeq = ++selectionEvalSeq;
  if (selectionTimerId) clearTimeout(selectionTimerId);
  selectionTimerId = setTimeout(() => {
    selectionTimerId = null;
    if (evalSeq !== selectionEvalSeq) return;

    if (document.activeElement === ocrEditor) {
      evaluateEditorSelection(e.clientX, e.clientY);
      return;
    }

    const domSel = (window.getSelection()?.toString() || "").trim();
    if (domSel) {
      const idx = ocrEditor.value.indexOf(domSel);
      if (idx >= 0) syncTextareaSelectionToImageHighlight(idx, idx + domSel.length);
      const anchorRect = getDomSelectionUnionRect();
      showFloatingEditBar(e.clientX, e.clientY, domSel, { anchorRect, source: "image" });
    } else {
      hideFloatingEditBar({ clearSelection: true });
    }
  }, 20);
});

ocrEditor.addEventListener("keyup", (e) => {
  if (e.key === "Escape") return;
  const isSelKey = e.shiftKey || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a");
  if (!isSelKey) return;
  const evalSeq = ++selectionEvalSeq;
  if (selectionTimerId) clearTimeout(selectionTimerId);
  selectionTimerId = setTimeout(() => {
    selectionTimerId = null;
    if (evalSeq !== selectionEvalSeq || document.activeElement !== ocrEditor) return;
    evaluateEditorSelection();
  }, 25);
});

imgViewport?.addEventListener("scroll", () => hideFloatingEditBar({ clearSelection: false }), { passive: true });
ocrEditor?.addEventListener("scroll", () => hideFloatingEditBar({ clearSelection: false }), { passive: true });
window.addEventListener("resize", () => hideFloatingEditBar({ clearSelection: false }));
window.addEventListener("blur", () => {
  imgStage.classList.remove("alt-drag-mode");
  hideFloatingEditBar({ clearSelection: true });
});
let lastLeftPaneWidth = 0;
new ResizeObserver(() => {
  const w = Math.round(leftPane.getBoundingClientRect().width);
  if (lastLeftPaneWidth && Math.abs(w - lastLeftPaneWidth) > 2) {
    hideFloatingEditBar({ clearSelection: false });
  }
  lastLeftPaneWidth = w;
}).observe(leftPane);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideFloatingEditBar({ clearSelection: true });
});

document.getElementById("eb-search").addEventListener("click", () => {
  if (activeSelectionText) dispatchSearchOrTranslate(activeSelectionText, { forceType: "search", newTab: false });
});
document.getElementById("eb-translate").addEventListener("click", () => {
  if (activeSelectionText) dispatchSearchOrTranslate(activeSelectionText, { forceType: "translate", newTab: false });
});
document.getElementById("eb-newtab").addEventListener("click", () => {
  if (activeSelectionText) dispatchSearchOrTranslate(activeSelectionText, { newTab: true });
});
document.getElementById("eb-nobr").addEventListener("click", () => {
  if (!activeSelectionText) return;
  const cleaned = smartCleanNewlines(activeSelectionText);
  activeSelectionText = cleaned;
  dispatchSearchOrTranslate(cleaned, { newTab: false });
});
document.getElementById("eb-copy").addEventListener("click", async () => {
  if (activeSelectionText) {
    await ipcRenderer.invoke("clipboard-write-text", activeSelectionText);
    hideFloatingEditBar({ clearSelection: true });
  }
});

/* =========================================================================
 * 4. Topbar, Editor Controls, Paste & Resizer
 * ========================================================================= */
function updateCharCount() {
  charCount.textContent = `${ocrEditor.value.replace(/\s+/g, "").length} 字`;
  syncEditorToolbarContext();
}
ocrEditor.addEventListener("input", () => {
  clearOcrModeHighlight();
  hideFloatingEditBar({ clearSelection: true });
  syncEditorEditsToActiveChunk();
  updateCharCount();
});

document.getElementById("btn-new-snip").addEventListener("click", () => ipcRenderer.send("studio-trigger-snip", "instant-ocr"));
document.getElementById("btn-open-prefs").addEventListener("click", () => ipcRenderer.send("studio-open-prefs"));
document.getElementById("btn-toggle-theme").addEventListener("click", () => ipcRenderer.send("studio-toggle-theme"));

btnPinImg.addEventListener("click", () => {
  if (currentImageDataUrl || currentImageFilePath) {
    ipcRenderer.send("studio-pin-current-image", {
      imageDataUrl: currentImageDataUrl || null,
      imageFilePath: currentImageFilePath || null
    });
  }
});
btnReocr.addEventListener("click", () => {
  if (currentImageDataUrl) loadImageAndRecognize(currentImageDataUrl, { imageFilePath: currentImageFilePath || null });
});
btnImgYandex.addEventListener("click", () => {
  if (!currentImageDataUrl && !currentImageFilePath) return;
  const vEngine = visualEngineSelect ? visualEngineSelect.value : "google_lens";
  ipcRenderer.send("studio-visual-search", {
    imageDataUrl: currentImageDataUrl || null,
    imageFilePath: currentImageFilePath || null,
    visualEngine: vEngine
  });
});

// Native OS File Drag-and-Drop out of #ocr-img / #img-drag-chip directly into Right Pane (Google Lens / Yandex / Bing / Baidu) or external apps!
let isDraggingOwnStudioImage = false;
function startNativeImageDrag(e) {
  if (!currentImageDataUrl && !currentImageFilePath) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  isDraggingOwnStudioImage = true;
  ipcRenderer.send("studio-start-image-drag", {
    imageDataUrl: currentImageDataUrl || null,
    imageFilePath: currentImageFilePath || null
  });
  setTimeout(() => {
    isDraggingOwnStudioImage = false;
  }, 1800);
}
ocrImg.addEventListener("dragstart", startNativeImageDrag);
imgDragChip.addEventListener("dragstart", startNativeImageDrag);

// Hold Alt to drag image from anywhere (even directly over dense OCR text lines) + Studio productivity shortcuts
window.addEventListener("keydown", (e) => {
  if (e.key === "Alt") imgStage.classList.add("alt-drag-mode");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    manualSearchInput.focus();
    manualSearchInput.select();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w" && hasActiveTab) {
    e.preventDefault();
    const activeEl = tabStrip.querySelector(".b-tab.active");
    if (activeEl && activeEl.dataset.tabId) {
      ipcRenderer.send("browser-close-tab", activeEl.dataset.tabId);
    }
  }
});
window.addEventListener("keyup", (e) => {
  if (e.key === "Alt") imgStage.classList.remove("alt-drag-mode");
});

// Drop onto Right Pane when no tab is open yet (#browser-placeholder):
// - Image files -> visual search & upload
// - Dragged chunk text -> immediately translate / search in right pane!
rightPane.addEventListener("dragover", (e) => {
  const types = e.dataTransfer?.types || [];
  if (types.includes("Files") || types.includes("application/x-hcut-chunk") || types.includes("text/plain")) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    rightPane.classList.add("drop-ready");
  }
});
rightPane.addEventListener("dragleave", (e) => {
  if (!rightPane.contains(e.relatedTarget)) {
    rightPane.classList.remove("drop-ready");
  }
});
rightPane.addEventListener("drop", (e) => {
  rightPane.classList.remove("drop-ready");
  const file = e.dataTransfer?.files?.[0];
  if (file && file.type.startsWith("image/")) {
    e.preventDefault();
    const vEngine = visualEngineSelect ? visualEngineSelect.value : "google_lens";
    if (file.path) {
      ipcRenderer.send("studio-visual-search-file", { filePath: file.path, visualEngine: vEngine });
    } else if (currentImageDataUrl) {
      ipcRenderer.send("studio-visual-search", { imageDataUrl: currentImageDataUrl, visualEngine: vEngine });
    }
    return;
  }
  const droppedText = (e.dataTransfer?.getData("application/x-hcut-chunk") || e.dataTransfer?.getData("text/plain") || "").trim();
  if (droppedText) {
    e.preventDefault();
    triggerSearch(droppedText, { newTab: false });
  }
});

// Drag external image files from Explorer/Desktop INTO Left Pane to OCR!
leftPane.addEventListener("dragover", (e) => {
  if (!isDraggingOwnStudioImage && e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }
});
leftPane.addEventListener("drop", (e) => {
  if (isDraggingOwnStudioImage) return;
  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;
  e.preventDefault();
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result === "string") loadImageAndRecognize(reader.result);
  };
  reader.readAsDataURL(file);
});

chkAutoSearch.addEventListener("change", () => {
  autoSelectSearch = chkAutoSearch.checked;
});

engineSelect.addEventListener("change", () => {
  selectedEngineId = engineSelect.value;
  lastAutoSearchedText = "";
  syncEditorToolbarContext();
  const q =
    !editB.classList.contains("hidden") && activeSelectionText
      ? activeSelectionText
      : manualSearchInput.value.trim();
  if (q) dispatchSearchOrTranslate(q, { newTab: false });
});

manualSearchInput.addEventListener("input", () => {
  activeSelectionText = "";
});

function executeManualSearch(newTab = false) {
  const val = manualSearchInput.value.trim();
  if (!val) return;
  dispatchSearchOrTranslate(val, { newTab });
}
document.getElementById("btn-manual-go").addEventListener("click", () => executeManualSearch(false));
manualSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") executeManualSearch(e.ctrlKey);
});

document.getElementById("btn-mode-para").addEventListener("click", (e) => {
  paragraphMode = true;
  e.currentTarget.classList.add("active");
  e.currentTarget.setAttribute("aria-selected", "true");
  const other = document.getElementById("btn-mode-line");
  other.classList.remove("active");
  other.setAttribute("aria-selected", "false");
  if (translateChunks.length > 1) clearTranslateChunks(false);
  if (currentParagraphs.length > 0) {
    ocrEditor.value = currentParagraphs.join("\n");
    updateCharCount();
  }
});
document.getElementById("btn-mode-line").addEventListener("click", (e) => {
  paragraphMode = false;
  e.currentTarget.classList.add("active");
  e.currentTarget.setAttribute("aria-selected", "true");
  const other = document.getElementById("btn-mode-para");
  other.classList.remove("active");
  other.setAttribute("aria-selected", "false");
  if (translateChunks.length > 1) clearTranslateChunks(false);
  if (currentLines.length > 0) {
    ocrEditor.value = currentLines.map((l) => l.text).join("\n");
    updateCharCount();
  }
});
document.getElementById("btn-clean-breaks").addEventListener("click", () => {
  ocrEditor.value = smartCleanNewlines(ocrEditor.value);
  clearOcrModeHighlight();
  hideFloatingEditBar({ clearSelection: true });
  syncEditorEditsToActiveChunk();
  updateCharCount();
});
document.getElementById("btn-search-all").addEventListener("click", () => {
  const full = ocrEditor.value.trim();
  if (!full) return;
  const eng = engineSelect.value;
  if (TRANSLATE_ENGINE_IDS.has(eng)) {
    dispatchSearchOrTranslate(full, { engineId: eng, newTab: false });
    return;
  }
  const q = smartCleanNewlines(full).slice(0, 180);
  if (q) triggerSearch(q, { newTab: false });
});
document.getElementById("btn-copy-all").addEventListener("click", async () => {
  await ipcRenderer.invoke("clipboard-write-text", ocrEditor.value);
  if (copyAllLabel) {
    copyAllLabel.textContent = "已复制";
    setTimeout(() => {
      copyAllLabel.textContent = translateChunks.length > 1 ? "复制本块" : "复制全文";
    }, 1200);
  }
});

window.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (!file) continue;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") loadImageAndRecognize(reader.result);
      };
      reader.readAsDataURL(file);
      e.preventDefault();
      return;
    }
  }
});

// Split Pane Drag Resizer (Hover Prewarm + Single Atomic Detach + DOM 1:1 Drag Snapshot -> ZERO WebContentsView overlap/lag!)
const workspaceEl = document.getElementById("workspace");
const browserDragSnapshot = document.getElementById("browser-drag-snapshot");
let resizingSplit = false;
let activeSplitPointerId = null;
let activeSplitDragSeq = 0;
let dragSnapshotActive = false;
let nativeViewHiddenForDrag = false;
let splitFontRaf = 0;
let dragUnfreezeTimer = null;
let lastReportedBrowserKey = "";
let prewarmedDragSnapshot = null; // { dataUrl, width, height, ts }
let prewarmInFlight = false;

function readBrowserSlotBoundsPayload() {
  const r = browserSlot.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
    visible: hasActiveTab && r.width > 80 && r.height > 80
  };
}

function reportBrowserSlotBounds({ sync = false, force = false } = {}) {
  if ((dragSnapshotActive || nativeViewHiddenForDrag || resizingSplit) && !force) return;
  const payload = readBrowserSlotBoundsPayload();
  const key = `${payload.x},${payload.y},${payload.width},${payload.height},${payload.visible ? 1 : 0}`;
  if (!force && key === lastReportedBrowserKey) return;
  lastReportedBrowserKey = key;
  if (sync) {
    try {
      ipcRenderer.sendSync("browser-update-bounds-sync", payload);
      return;
    } catch {}
  }
  ipcRenderer.send("browser-update-bounds", payload);
}

function clearDragSnapshot() {
  if (dragUnfreezeTimer) {
    clearTimeout(dragUnfreezeTimer);
    dragUnfreezeTimer = null;
  }
  if (browserDragSnapshot) {
    browserDragSnapshot.classList.add("hidden");
    browserDragSnapshot.removeAttribute("src");
  }
}

function detachNativeViewForDrag(dragSeq) {
  if (nativeViewHiddenForDrag || !hasActiveTab) return;
  try {
    if (ipcRenderer.sendSync("browser-drag-hide", { dragSeq })) {
      nativeViewHiddenForDrag = true;
    }
  } catch {}
}

function finishSplitDrag() {
  if (!resizingSplit) return;
  const finishedSeq = activeSplitDragSeq;
  resizingSplit = false;
  const wasFrozen = dragSnapshotActive || nativeViewHiddenForDrag;
  dragSnapshotActive = false;
  nativeViewHiddenForDrag = false;
  prewarmedDragSnapshot = null;
  splitResizer.classList.remove("dragging");
  document.body.classList.remove("is-resizing-split");
  if (activeSplitPointerId !== null) {
    try { splitResizer.releasePointerCapture(activeSplitPointerId); } catch {}
    activeSplitPointerId = null;
  }
  fitStudioOverlayFonts();
  const finalBounds = readBrowserSlotBoundsPayload();
  lastReportedBrowserKey = `${finalBounds.x},${finalBounds.y},${finalBounds.width},${finalBounds.height},${finalBounds.visible ? 1 : 0}`;
  ipcRenderer.send("browser-drag-end", { dragSeq: finishedSeq, bounds: finalBounds });
  if (wasFrozen) {
    if (dragUnfreezeTimer) clearTimeout(dragUnfreezeTimer);
    dragUnfreezeTimer = setTimeout(() => {
      if (!resizingSplit) clearDragSnapshot();
    }, 55);
  } else {
    clearDragSnapshot();
  }
}

// Pre-warm a fresh decoded browser snapshot when cursor approaches the divider -> 0ms instant freeze on pointerdown!
splitResizer.addEventListener("pointerenter", () => {
  if (resizingSplit || !hasActiveTab || prewarmInFlight) return;
  if (prewarmedDragSnapshot && Date.now() - prewarmedDragSnapshot.ts < 800) return;
  prewarmInFlight = true;
  ipcRenderer.invoke("browser-drag-freeze", { prewarm: true }).then((res) => {
    if (res && res.ok && !resizingSplit) {
      prewarmedDragSnapshot = {
        dataUrl: res.dataUrl,
        width: res.width,
        height: res.height,
        ts: Date.now()
      };
    }
  }).catch(() => {}).finally(() => {
    prewarmInFlight = false;
  });
});

splitResizer.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  resizingSplit = true;
  dragSnapshotActive = false;
  nativeViewHiddenForDrag = false;
  activeSplitPointerId = e.pointerId;
  const mySeq = ++activeSplitDragSeq;
  clearDragSnapshot();
  hideFloatingEditBar({ clearSelection: true });
  splitResizer.classList.add("dragging");
  document.body.classList.add("is-resizing-split");
  try { splitResizer.setPointerCapture(e.pointerId); } catch {}

  if (hasActiveTab && browserDragSnapshot) {
    if (prewarmedDragSnapshot && Date.now() - prewarmedDragSnapshot.ts < 2500) {
      // 0ms instant atomic swap: paint pre-warmed snapshot & immediately detach native WebContentsView!
      const snap = prewarmedDragSnapshot;
      browserDragSnapshot.style.width = `${snap.width}px`;
      browserDragSnapshot.style.height = `${snap.height}px`;
      browserDragSnapshot.src = snap.dataUrl;
      browserDragSnapshot.classList.remove("hidden");
      dragSnapshotActive = true;
      detachNativeViewForDrag(mySeq);
    } else {
      // Fallback when clicked without prior hover: capture fresh frame; if user moves sooner, pointermove detaches immediately!
      ipcRenderer.invoke("browser-drag-freeze", { dragSeq: mySeq }).then(async (res) => {
        if (!res || !res.ok || !resizingSplit || mySeq !== activeSplitDragSeq) return;
        browserDragSnapshot.style.width = `${res.width}px`;
        browserDragSnapshot.style.height = `${res.height}px`;
        browserDragSnapshot.src = res.dataUrl;
        try { await browserDragSnapshot.decode(); } catch {}
        if (!resizingSplit || mySeq !== activeSplitDragSeq) {
          clearDragSnapshot();
          return;
        }
        browserDragSnapshot.classList.remove("hidden");
        dragSnapshotActive = true;
        detachNativeViewForDrag(mySeq);
      }).catch(() => {});
    }
  }
});

function handleSplitPointerMove(e) {
  if (!resizingSplit) return;
  // Guarantee native WebContentsView NEVER steals pointer events or overhangs leftPane even on fast un-hovered drags!
  if (hasActiveTab && !nativeViewHiddenForDrag) {
    detachNativeViewForDrag(activeSplitDragSeq);
  }
  const wsRect = workspaceEl ? workspaceEl.getBoundingClientRect() : { left: 12, width: window.innerWidth - 24 };
  const innerLeft = wsRect.left + 12;
  const innerWidth = Math.max(712, wsRect.width - 24);
  const resizerW = splitResizer.offsetWidth || 12;
  const minLeft = 360;
  const maxLeft = Math.max(minLeft, Math.min(Math.round(innerWidth * 0.70), innerWidth - resizerW - 340));
  const rawLeft = e.clientX - innerLeft - resizerW * 0.5;
  const clampedPx = Math.round(Math.max(minLeft, Math.min(maxLeft, rawLeft)));
  const prevWidth = Math.round(leftPane.getBoundingClientRect().width);
  if (clampedPx === prevWidth) return;

  leftPane.style.width = `${((clampedPx / innerWidth) * 100).toFixed(3)}%`;

  if (!splitFontRaf) {
    splitFontRaf = requestAnimationFrame(() => {
      splitFontRaf = 0;
      fitStudioOverlayFonts();
    });
  }
}

window.addEventListener("pointermove", handleSplitPointerMove);
window.addEventListener("pointerup", () => finishSplitDrag());
window.addEventListener("pointercancel", () => finishSplitDrag());
window.addEventListener("blur", () => finishSplitDrag());

/* =========================================================================
 * 5. Right-Pane Safari-Style Multi-Tab Strip & WebContentsView Sync
 * ========================================================================= */
new ResizeObserver(() => reportBrowserSlotBounds()).observe(browserSlot);

ipcRenderer.on("studio-ensure-browser-open", (_e, { query }) => {
  if (query) manualSearchInput.value = String(query).replace(/\s*\n+\s*/g, " ");
  hasActiveTab = true;
  browserPlaceholder.classList.add("hidden");
  reportBrowserSlotBounds();
});

ipcRenderer.on("browser-tabs-updated", (_e, { activeTabId, tabs }) => {
  const nextTabs = Array.isArray(tabs) ? tabs : [];
  hasActiveTab = nextTabs.length > 0 && Boolean(activeTabId);
  browserPlaceholder.classList.toggle("hidden", hasActiveTab);

  // In-place node reuse (zero hover flicker & scroll jitter when updating tab titles/states)
  const existingMap = new Map();
  for (const child of Array.from(tabStrip.children)) {
    if (child.dataset && child.dataset.tabId) existingMap.set(child.dataset.tabId, child);
  }
  const seenIds = new Set();

  for (const t of nextTabs) {
    seenIds.add(t.id);
    let el = existingMap.get(t.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "b-tab";
      el.dataset.tabId = t.id;
      el.setAttribute("role", "tab");

      const titleSpan = document.createElement("span");
      titleSpan.className = "b-tab-title";

      const closeSpan = document.createElement("span");
      closeSpan.className = "b-tab-close";
      closeSpan.setAttribute("aria-label", "关闭标签页");
      closeSpan.innerHTML = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6"/></svg>`;
      closeSpan.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ipcRenderer.send("browser-close-tab", t.id);
      });

      el.addEventListener("click", () => ipcRenderer.send("browser-switch-tab", t.id));
      el.append(titleSpan, closeSpan);
      tabStrip.appendChild(el);
    }
    const isActive = t.id === activeTabId;
    el.classList.toggle("active", isActive);
    el.setAttribute("aria-selected", isActive ? "true" : "false");
    const titleSpan = el.querySelector(".b-tab-title");
    const nextTitle = t.title || t.engineName;
    if (titleSpan && titleSpan.textContent !== nextTitle) {
      titleSpan.textContent = nextTitle;
    }
  }

  for (const [id, el] of existingMap.entries()) {
    if (!seenIds.has(id)) el.remove();
  }

  reportBrowserSlotBounds();
});

document.querySelectorAll("[data-nav]").forEach((btn) => {
  btn.addEventListener("click", () => ipcRenderer.send("browser-nav", btn.dataset.nav));
});

syncEditorToolbarContext();
ensureOcrInitialized();
