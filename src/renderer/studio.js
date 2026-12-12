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

const TRANSLATE_CHUNK_LIMIT = 4200;
const TRANSLATE_ENGINE_IDS = new Set(["google_ai_tr", "google_tr", "deepl", "baidu_tr", "bing_dict"]);

let ocrRunner = null;
let ocrInitPromise = null;
let config = {};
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
function applyConfigToUi() {
  autoSelectSearch = config.search?.autoSelectSearch !== false;
  chkAutoSearch.checked = autoSelectSearch;
  autoChunkEnabled = config.search?.autoChunkTranslate !== false;
  if (chkAutoChunk) chkAutoChunk.checked = autoChunkEnabled;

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
      const q = activeSelectionText || ocrEditor.value.trim() || manualSearchInput.value.trim();
      if (q) triggerSearch(q, { engineId: eng.id, newTab: true });
    });
    bpQuickEngines.appendChild(chip);
  }
  if (selectedEngineId) engineSelect.value = selectedEngineId;
}

ipcRenderer.on("config-updated", (_e, nextCfg) => {
  config = nextCfg || {};
  applyConfigToUi();
});

ipcRenderer.on("studio-load-task", async (_e, payload) => {
  if (payload.resolvedTheme) setResolvedTheme(payload.resolvedTheme);
  if (payload.config) {
    config = payload.config;
    applyConfigToUi();
  }

  if (payload.mode === "clipboard-translate") {
    const targetEngine = payload.preferredEngineId || config.search?.defaultTranslateEngine || "google_ai_tr";
    handleTranslateTextPipeline(payload.text || "", {
      engineId: targetEngine,
      focusTextMode: true
    });
    return;
  }

  if (payload.mode === "text-search") {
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

function clearTranslateChunks(restoreFullText = false) {
  if (restoreFullText && fullChunkSourceText) {
    ocrEditor.value = fullChunkSourceText;
    updateCharCount();
  }
  fullChunkSourceText = "";
  translateChunks = [];
  activeChunkIdx = -1;
  if (chunkPanel) chunkPanel.classList.add("hidden");
  if (chunkList) chunkList.innerHTML = "";
}

function syncChunkActiveVisuals() {
  if (!chunkList) return;
  const total = translateChunks.length;
  if (chunkSummary) {
    chunkSummary.textContent = `第 ${activeChunkIdx + 1} / ${total} 块 · 共 ${fullChunkSourceText.length.toLocaleString()} 字`;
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
      await ipcRenderer.invoke("clipboard-write-text", piece);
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
        const activeEng =
          engineSelect && engineSelect.value && engineSelect.value !== "auto"
            ? engineSelect.value
            : config.search?.defaultTranslateEngine || "google_ai_tr";
        const plainPayload = activeEng === "google_ai_tr" ? formatAiTranslateQuery(config, piece) : piece;
        ev.dataTransfer.setData("text/plain", plainPayload);
        ev.dataTransfer.setData("application/x-hcut-chunk", piece);
      }
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
    });

    chunkList.appendChild(card);
  });
}

function handleTranslateTextPipeline(rawText, { engineId = null, focusTextMode = false, dispatchFirst = true } = {}) {
  const targetEngine = engineId || config.search?.defaultTranslateEngine || "google_ai_tr";
  selectedEngineId = targetEngine;
  if (engineSelect) engineSelect.value = targetEngine;
  lastAutoSearchedText = "";

  if (focusTextMode) {
    leftPane.classList.toggle("translate-text-mode", !currentImageDataUrl);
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
  renderTranslateChunkCards();
  chunkPanel.classList.remove("hidden");
  selectTranslateChunk(0, dispatchFirst);
}

if (chkAutoChunk) {
  chkAutoChunk.addEventListener("change", () => {
    autoChunkEnabled = chkAutoChunk.checked;
    ipcRenderer.send("studio-save-auto-chunk", autoChunkEnabled);
    if (!autoChunkEnabled) {
      if (translateChunks.length > 1) {
        const mergedFull = fullChunkSourceText;
        clearTranslateChunks(true);
        if (mergedFull) {
          manualSearchInput.value = mergedFull.replace(/\s*\n+\s*/g, " ");
        }
      }
    } else {
      const cur = ocrEditor.value.trim();
      if (cur.length > TRANSLATE_CHUNK_LIMIT) {
        handleTranslateTextPipeline(cur, {
          engineId: selectedEngineId && selectedEngineId !== "auto" ? selectedEngineId : (config.search?.defaultTranslateEngine || "google_ai_tr"),
          focusTextMode: false,
          dispatchFirst: false
        });
      }
    }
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
if (btnChunkClose) {
  btnChunkClose.addEventListener("click", () => {
    autoChunkEnabled = false;
    if (chkAutoChunk) chkAutoChunk.checked = false;
    ipcRenderer.send("studio-save-auto-chunk", false);
    const mergedFull = fullChunkSourceText;
    clearTranslateChunks(true);
    if (mergedFull) manualSearchInput.value = mergedFull.replace(/\s*\n+\s*/g, " ");
  });
}

async function loadImageAndRecognize(imageDataUrl, opts = {}) {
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
  btnPinImg.disabled = false;
  btnReocr.disabled = false;
  btnImgYandex.disabled = false;
  imgMeta.textContent = "正在离线识别...";

  await new Promise((resolve) => {
    ocrImg.onload = resolve;
    ocrImg.onerror = resolve;
    ocrImg.src = imageDataUrl;
  });

  try {
    const res = await runOcrOnDataUrl(imageDataUrl, {
      imageFilePath: currentImageFilePath || null,
      onProgress: ({ current, total }) => {
        imgMeta.textContent = `长图分段识别中 (${current}/${total})...`;
      }
    });
    currentLines = res.lines;
    currentParagraphs = res.paragraphs;

    renderStudioOcrOverlay();
    let txt = paragraphMode ? currentParagraphs.join("\n") : currentLines.map((l) => l.text).join("\n");
    if (config.ocr?.autoRemoveNewlines) {
      txt = smartCleanNewlines(txt);
    }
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
    imgMeta.textContent = `识别失败: ${err.message}`;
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
  reportBrowserSlotBounds();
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
function smartCleanNewlines(str) {
  return String(str || "")
    .replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\r?\n\s*([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, "$1$2")
    .replace(/([^\n])\r?\n\s*([^\n])/g, "$1 $2")
    .trim();
}

function triggerSearch(query, { engineId = null, forceType = null, newTab = false } = {}) {
  const clean = String(query || "").trim();
  if (!clean) return;
  manualSearchInput.value = clean;
  const chosenEngine = engineId || (engineSelect.value !== "auto" ? engineSelect.value : null);
  ipcRenderer.send("browser-open-search", {
    query: clean,
    engineId: chosenEngine,
    forceType,
    newTab
  });
}

function showFloatingEditBar(clientX, clientY, text) {
  activeSelectionText = text.trim();
  if (!activeSelectionText) {
    editB.classList.add("hidden");
    return;
  }

  const paneRect = leftPane.getBoundingClientRect();
  const left = Math.max(8, Math.min(paneRect.width - 310, clientX - paneRect.left - 80));
  const top = Math.max(8, Math.min(paneRect.height - 44, clientY - paneRect.top + 12));
  editB.style.left = `${left}px`;
  editB.style.top = `${top}px`;
  editB.classList.remove("hidden");

  if (autoSelectSearch && activeSelectionText !== lastAutoSearchedText) {
    lastAutoSearchedText = activeSelectionText;
    triggerSearch(activeSelectionText, { newTab: false });
  }
}

leftPane.addEventListener("mouseup", (e) => {
  if (e.target.closest("#edit_b") || e.target.closest(".card-header") || e.target.closest("#img-drag-chip") || e.target.closest("#chunk-panel")) return;

  setTimeout(() => {
    if (document.activeElement === ocrEditor) {
      const s = ocrEditor.selectionStart;
      const end = ocrEditor.selectionEnd;
      const sub = ocrEditor.value.slice(s, end).trim();
      syncTextareaSelectionToImageHighlight(s, end);
      showFloatingEditBar(e.clientX, e.clientY, sub);
      return;
    }

    const domSel = (window.getSelection()?.toString() || "").trim();
    if (domSel) {
      const idx = ocrEditor.value.indexOf(domSel);
      if (idx >= 0) syncTextareaSelectionToImageHighlight(idx, idx + domSel.length);
      showFloatingEditBar(e.clientX, e.clientY, domSel);
    } else {
      editB.classList.add("hidden");
      if (CSS && CSS.highlights) CSS.highlights.delete("ocr-sync");
    }
  }, 20);
});

document.getElementById("eb-search").addEventListener("click", () => {
  if (activeSelectionText) triggerSearch(activeSelectionText, { forceType: "search", newTab: false });
});
document.getElementById("eb-translate").addEventListener("click", () => {
  if (activeSelectionText) triggerSearch(activeSelectionText, { forceType: "translate", newTab: false });
});
document.getElementById("eb-newtab").addEventListener("click", () => {
  if (activeSelectionText) triggerSearch(activeSelectionText, { newTab: true });
});
document.getElementById("eb-nobr").addEventListener("click", () => {
  if (!activeSelectionText) return;
  const cleaned = smartCleanNewlines(activeSelectionText);
  activeSelectionText = cleaned;
  triggerSearch(cleaned, { newTab: false });
});
document.getElementById("eb-copy").addEventListener("click", async () => {
  if (activeSelectionText) {
    await ipcRenderer.invoke("clipboard-write-text", activeSelectionText);
    editB.classList.add("hidden");
  }
});

/* =========================================================================
 * 4. Topbar, Editor Controls, Paste & Resizer
 * ========================================================================= */
function updateCharCount() {
  charCount.textContent = `${ocrEditor.value.replace(/\s+/g, "").length} 字`;
}
ocrEditor.addEventListener("input", updateCharCount);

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
window.addEventListener("blur", () => imgStage.classList.remove("alt-drag-mode"));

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
  const q = activeSelectionText || manualSearchInput.value.trim();
  if (q) triggerSearch(q, { newTab: false });
});

function executeManualSearch(newTab = false) {
  const val = manualSearchInput.value.trim();
  if (!val) return;
  if (autoChunkEnabled && TRANSLATE_ENGINE_IDS.has(engineSelect.value) && val.length > TRANSLATE_CHUNK_LIMIT) {
    handleTranslateTextPipeline(val, { engineId: engineSelect.value, focusTextMode: false });
    return;
  }
  triggerSearch(val, { newTab });
}
document.getElementById("btn-manual-go").addEventListener("click", () => executeManualSearch(false));
manualSearchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") executeManualSearch(e.ctrlKey);
});

document.getElementById("btn-mode-para").addEventListener("click", (e) => {
  paragraphMode = true;
  e.target.classList.add("active");
  e.target.setAttribute("aria-selected", "true");
  const other = document.getElementById("btn-mode-line");
  other.classList.remove("active");
  other.setAttribute("aria-selected", "false");
  if (currentParagraphs.length > 0) {
    ocrEditor.value = currentParagraphs.join("\n");
    updateCharCount();
  }
});
document.getElementById("btn-mode-line").addEventListener("click", (e) => {
  paragraphMode = false;
  e.target.classList.add("active");
  e.target.setAttribute("aria-selected", "true");
  const other = document.getElementById("btn-mode-para");
  other.classList.remove("active");
  other.setAttribute("aria-selected", "false");
  if (currentLines.length > 0) {
    ocrEditor.value = currentLines.map((l) => l.text).join("\n");
    updateCharCount();
  }
});
document.getElementById("btn-clean-breaks").addEventListener("click", () => {
  ocrEditor.value = smartCleanNewlines(ocrEditor.value);
  updateCharCount();
});
document.getElementById("btn-search-all").addEventListener("click", () => {
  const full = ocrEditor.value.trim();
  if (!full) return;
  const eng = engineSelect.value;
  if (TRANSLATE_ENGINE_IDS.has(eng)) {
    if (autoChunkEnabled && full.length > TRANSLATE_CHUNK_LIMIT) {
      handleTranslateTextPipeline(full, { engineId: eng, focusTextMode: false });
      return;
    }
    triggerSearch(full, { engineId: eng, newTab: false });
    return;
  }
  const q = smartCleanNewlines(full).slice(0, 180);
  if (q) triggerSearch(q, { newTab: false });
});
document.getElementById("btn-copy-all").addEventListener("click", async () => {
  await ipcRenderer.invoke("clipboard-write-text", ocrEditor.value);
  const lbl = document.getElementById("copy-all-label");
  lbl.textContent = "已复制";
  setTimeout(() => (lbl.textContent = "复制全文"), 1200);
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

// Split Pane Drag Resizer
let resizingSplit = false;
splitResizer.addEventListener("mousedown", () => {
  resizingSplit = true;
  splitResizer.classList.add("dragging");
});
window.addEventListener("mousemove", (e) => {
  if (!resizingSplit) return;
  const pct = Math.min(70, Math.max(28, (e.clientX / window.innerWidth) * 100));
  leftPane.style.width = `${pct.toFixed(1)}%`;
  requestAnimationFrame(() => {
    fitStudioOverlayFonts();
    reportBrowserSlotBounds();
  });
});
window.addEventListener("mouseup", () => {
  if (resizingSplit) {
    resizingSplit = false;
    splitResizer.classList.remove("dragging");
    reportBrowserSlotBounds();
  }
});

/* =========================================================================
 * 5. Right-Pane Safari-Style Multi-Tab Strip & WebContentsView Sync
 * ========================================================================= */
function reportBrowserSlotBounds() {
  const r = browserSlot.getBoundingClientRect();
  ipcRenderer.send("browser-update-bounds", {
    x: r.left,
    y: r.top,
    width: r.width,
    height: r.height,
    visible: hasActiveTab && r.width > 80 && r.height > 80
  });
}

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

ensureOcrInitialized();
