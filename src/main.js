"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const http = require("http");
const { execFileSync } = require("child_process");
const electron = require("electron");
const { app, BrowserWindow, WebContentsView, ipcMain, globalShortcut, Tray, Menu, dialog, shell, nativeTheme } = electron;

// Guard process.stdout / process.stderr against EPIPE when launched from a parent shell/hub whose pipe later closes
for (const stdStream of [process.stdout, process.stderr]) {
  if (stdStream && typeof stdStream.on === "function") {
    stdStream.on("error", (err) => {
      if (err && (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED" || err.code === "EOF")) {
        return;
      }
    });
  }
}

const {
  USERDATA_DIR,
  SNAP_DIR,
  SAVED_DIR,
  LOGO_DIR,
  PPOCR_DIR,
  DEFAULT_AI_TRANSLATE_PROMPT,
  ensureDirs,
  getEffectiveSaveDir,
  buildCaptureFilename,
  loadConfig,
  saveConfig,
  formatAiTranslateQuery,
  resolveSearchUrl
} = require("./config");

const {
  screenDaemon,
  captureAllDisplaysSnapshot,
  fetchAsyncChildWindowsForDisplays,
  readClipboardText,
  writeClipboardText,
  writeClipboardPngBuffer,
  writeClipboardDataUrlPng,
  readClipboardImageDataUrl,
  captureGlobalSelectedText
} = require("./capture");

const {
  ScrollStitcher,
  cropRgbaRows,
  computeFrameMad,
  readPngDimensions
} = require("./scroll-stitcher");

const { ScrollSpeedController } = require("./scroll-governor");
const {
  computeScrollViewportSize,
  computePinWindowLayout,
  clampPinPositionToWorkArea
} = require("./paster-layout");
const {
  normalizeQualityId,
  getQualityPreset,
  ensurePngDpi,
  encodeScreenshotForQuality,
  readPngDpi,
  readJpegDpi
} = require("./image-quality");

ensureDirs();
try {
  app.setName("Hcut");
  app.setPath("userData", USERDATA_DIR);
  app.setAppUserModelId("com.hcut.desktop");
  // Prevent Windows/Chromium from pausing BeginMainFrame & DirectComposition swapchain commits when Snipper is parked off-screen!
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
} catch {}

let config = loadConfig();
let tray = null;
let studioWin = null;
let prefsWin = null;
let isQuitting = false;

// Resident Singleton Snipper Pool + LIFO Nested Session Stack
const residentSnippers = new Map();
const MAX_SNIP_STACK_DEPTH = 4;
const snipperSessionStack = []; // [{ sessionId, mode, cursorDisplayId }]
let snipperActive = false;
let snipperStarting = false;
let snipperSuspendedForStudio = false;
let snipperHideTimer = null;
let delayedSnipTimer = null;
let restoreStudioOnCancel = false;
let studioSavedPos = null;
let activeSessionId = "";
let activeSessionMode = "normal";
let activeCursorDisplayId = null;
const pendingFrameCommits = new Map();
const snipHistory = [];

// Long Screenshot (Scrolling Capture) Session State
let scrollCaptureSession = null;
let lastScrollSessionSummary = null;
const registeredScrollTempKeys = new Set();

// Paster (Floating Pins) state
let nextPinId = 1;
const pinWindows = new Map();
let allPinsHidden = false;

// Studio OCR + Headless OCR RPC state
let ocrStatus = { ready: false, initMs: 0, error: null };
let nextHeadlessOcrReqId = 1;
const pendingHeadlessOcr = new Map();

// Multi-tab WebContentsView Search Browser inside Studio
let nextTabId = 1;
const searchTabs = new Map();
let activeSearchTabId = null;
let lastBrowserBounds = { x: 480, y: 92, width: 680, height: 640, visible: false };
let attachedSearchTabId = null;
let lastAppliedBrowserBounds = null;
let browserSplitDragging = false;
let lastEndedBrowserDragSeq = 0;

let hotkeyStatus = {};

const ICON_ICO = fs.existsSync(path.join(LOGO_DIR, "snipaste_plus.ico"))
  ? path.join(LOGO_DIR, "snipaste_plus.ico")
  : path.join(LOGO_DIR, "icon.ico");

const ICON_PNG = fs.existsSync(path.join(LOGO_DIR, "snipaste_plus_128.png"))
  ? path.join(LOGO_DIR, "snipaste_plus_128.png")
  : path.join(LOGO_DIR, "snipaste_plus_256.png");

const RUN_REG_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_REG_NAME = "Hcut";
const LEGACY_RUN_REG_NAME = "SnipastePlus";

const cliArgs = process.argv.slice(1);
function getArgValue(flag) {
  const idx = cliArgs.indexOf(flag);
  return idx >= 0 && cliArgs[idx + 1] ? cliArgs[idx + 1] : null;
}
const TEST_PORT = Number(getArgValue("--test-port") || 0);

if (!TEST_PORT) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    process.exit(0);
  }
  app.on("second-instance", (_event, argv) => {
    handleCliCommand(argv);
  });
}

function handleCliCommand(argv) {
  if (argv.includes("--quit")) {
    isQuitting = true;
    app.quit();
    return;
  }
  if (argv.includes("--hidden")) return;
  if (argv.includes("--snip")) startSnipSession("normal");
  else if (argv.includes("--translate")) triggerClipboardTranslate();
  else if (argv.includes("--ocr")) startSnipSession("instant-ocr");
  else if (argv.includes("--paste")) pasteToPinFromClipboard();
  else if (argv.includes("--search")) triggerGlobalSelectSearch();
  else if (argv.includes("--prefs")) openPreferencesWindow();
  else if (argv.includes("--studio")) showStudioWindow();
  else startSnipSession("normal");
}

/* =========================================================================
 * 0. Theme & Launch-at-Startup Helpers (Apple Light/Dark + Windows Run Key)
 * ========================================================================= */
function getResolvedTheme() {
  const pref = config.general?.theme || "light";
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

function getTitleBarOverlayStyle(resolvedTheme) {
  const isDark = resolvedTheme === "dark";
  return {
    color: "#00000000",
    symbolColor: isDark ? "#E5E5EA" : "#1D1D1F",
    height: 48
  };
}

function applyThemePreference(themePref) {
  const valid = ["light", "dark", "system"].includes(themePref) ? themePref : "light";
  config.general.theme = valid;
  try {
    nativeTheme.themeSource = valid;
  } catch {}
  const resolved = getResolvedTheme();
  const overlay = getTitleBarOverlayStyle(resolved);
  const bg = resolved === "dark" ? "#1C1C1E" : "#F5F5F7";

  for (const win of [studioWin, prefsWin]) {
    if (win && !win.isDestroyed()) {
      try {
        win.setBackgroundColor(bg);
        win.setTitleBarOverlay(overlay);
      } catch {}
      win.webContents.send("theme-changed", { pref: valid, resolved });
    }
  }
  for (const { win } of residentSnippers.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send("theme-changed", { pref: valid, resolved });
    }
  }
  for (const rec of pinWindows.values()) {
    if (rec.win && !rec.win.isDestroyed()) {
      rec.win.webContents.send("theme-changed", { pref: valid, resolved });
    }
  }
  refreshTrayMenu();
  return resolved;
}

function readLaunchAtLoginRegistry() {
  try {
    const out = execFileSync("reg.exe", ["query", RUN_REG_KEY, "/v", RUN_REG_NAME], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    if (out.includes(RUN_REG_NAME)) return true;
  } catch {}
  try {
    const legacyOut = execFileSync("reg.exe", ["query", RUN_REG_KEY, "/v", LEGACY_RUN_REG_NAME], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    if (legacyOut.includes(LEGACY_RUN_REG_NAME)) {
      // Seamlessly migrate legacy SnipastePlus startup entry to Hcut
      try {
        const regExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        execFileSync("reg.exe", ["delete", RUN_REG_KEY, "/v", LEGACY_RUN_REG_NAME, "/f"], { windowsHide: true, stdio: "ignore" });
        execFileSync("reg.exe", ["add", RUN_REG_KEY, "/v", RUN_REG_NAME, "/t", "REG_SZ", "/d", `"${regExe}" --hidden`, "/f"], { windowsHide: true, stdio: "ignore" });
      } catch {}
      return true;
    }
  } catch {}
  try {
    return Boolean(app.getLoginItemSettings().openAtLogin);
  } catch {
    return false;
  }
}

function applyLaunchAtLogin(enabled) {
  const want = Boolean(enabled);
  const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  // Disable Electron's default AUMID login item (com.hcut.desktop) so HKCU\Run keeps ONLY the single canonical "Hcut" key
  try {
    app.setLoginItemSettings({ openAtLogin: false });
  } catch {}
  try {
    execFileSync("reg.exe", ["delete", RUN_REG_KEY, "/v", "com.hcut.desktop", "/f"], {
      windowsHide: true,
      stdio: "ignore"
    });
  } catch {}

  try {
    execFileSync("reg.exe", ["delete", RUN_REG_KEY, "/v", LEGACY_RUN_REG_NAME, "/f"], {
      windowsHide: true,
      stdio: "ignore"
    });
  } catch {}

  try {
    if (want) {
      execFileSync("reg.exe", ["add", RUN_REG_KEY, "/v", RUN_REG_NAME, "/t", "REG_SZ", "/d", `"${exePath}" --hidden`, "/f"], {
        windowsHide: true,
        stdio: "ignore"
      });
    } else {
      execFileSync("reg.exe", ["delete", RUN_REG_KEY, "/v", RUN_REG_NAME, "/f"], {
        windowsHide: true,
        stdio: "ignore"
      });
    }
  } catch {}

  const actual = readLaunchAtLoginRegistry();
  config.general.launchAtLogin = actual;
  saveConfig(config);
  refreshTrayMenu();
  return actual;
}

/* =========================================================================
 * 1. Global Shortcuts (Conflict-Aware Snipaste Defaults + Fallbacks)
 * ========================================================================= */
const FALLBACK_CANDIDATES = {
  snip: ["Alt+A", "CommandOrControl+Shift+A"],
  clipTranslate: ["Alt+T", "CommandOrControl+Shift+T"],
  paste: ["Alt+X", "CommandOrControl+Shift+X"],
  togglePins: ["Alt+Shift+X"],
  ocrSnip: ["Alt+Shift+O"],
  selectSearch: ["Alt+Shift+S"]
};

const HOTKEY_HANDLERS = {
  snip: () => startSnipSession("normal"),
  clipTranslate: () => triggerClipboardTranslate(),
  paste: () => pasteToPinFromClipboard(),
  togglePins: () => toggleAllPinsVisibility(),
  ocrSnip: () => startSnipSession("instant-ocr"),
  selectSearch: () => triggerGlobalSelectSearch()
};

function registerAllHotkeys() {
  try {
    globalShortcut.unregisterAll();
  } catch {}

  hotkeyStatus = {};
  for (const [action, handler] of Object.entries(HOTKEY_HANDLERS)) {
    const requested = String(config.hotkeys?.[action] || "").trim();
    if (!requested) {
      hotkeyStatus[action] = { requested: "", active: "", ok: false, fallbackUsed: false };
      continue;
    }

    let registeredKey = "";
    let fallbackUsed = false;
    try {
      if (globalShortcut.register(requested, handler)) {
        registeredKey = requested;
      }
    } catch {}

    if (!registeredKey && FALLBACK_CANDIDATES[action]) {
      for (const cand of FALLBACK_CANDIDATES[action]) {
        try {
          if (globalShortcut.register(cand, handler)) {
            registeredKey = cand;
            fallbackUsed = true;
            break;
          }
        } catch {}
      }
    }

    hotkeyStatus[action] = {
      requested,
      active: registeredKey,
      ok: Boolean(registeredKey),
      fallbackUsed
    };
  }
  refreshTrayMenu();
  if (prefsWin && !prefsWin.isDestroyed()) {
    prefsWin.webContents.send("prefs-hotkey-status", hotkeyStatus);
  }
  return hotkeyStatus;
}

/* =========================================================================
 * 2. Pre-Warmed Apple-Style OCR & Select-to-Search Workbench (studio.html)
 * ========================================================================= */
function setStudioTabsBackgroundThrottling(throttled) {
  for (const tab of searchTabs.values()) {
    try {
      if (tab.view && tab.view.webContents && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.setBackgroundThrottling(Boolean(throttled));
      }
    } catch {}
  }
}

function createStudioWindow() {
  if (studioWin && !studioWin.isDestroyed()) return studioWin;

  const resolved = getResolvedTheme();
  studioWin = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "Hcut — 识屏与搜索工作台",
    icon: ICON_ICO,
    titleBarStyle: "hidden",
    titleBarOverlay: getTitleBarOverlayStyle(resolved),
    backgroundColor: resolved === "dark" ? "#1C1C1E" : "#F5F5F7",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false
    }
  });

  studioWin.loadFile(path.join(__dirname, "renderer", "studio.html"));

  studioWin.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      detachAllSearchViews();
      setStudioTabsBackgroundThrottling(true);
      studioWin.hide();
      if (snipperSuspendedForStudio && snipperActive) {
        snipperSuspendedForStudio = false;
        setTimeout(() => {
          resumeSuspendedSnippers(`已返回第 ${snipperSessionStack.length + 1} 层截屏`);
        }, 45);
      }
    }
  });

  studioWin.on("resize", () => {
    syncActiveSearchTabBounds();
  });

  studioWin.on("show", () => {
    setTimeout(() => syncActiveSearchTabBounds(), 40);
  });

  studioWin.on("restore", () => {
    setTimeout(() => syncActiveSearchTabBounds(), 40);
  });

  studioWin.webContents.once("did-finish-load", () => {
    if (studioWin && !studioWin.isDestroyed()) {
      screenDaemon.disableWindowTransitions(studioWin);
    }
  });

  return studioWin;
}

function showStudioWindow({ focus = true } = {}) {
  const win = createStudioWindow();
  setStudioTabsBackgroundThrottling(false);
  try { win.setOpacity(1); } catch {}
  if (focus) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } else {
    // Preserve foreground focus (e.g. Paster autoSelectSearch):
    // - If minimized, do NOT call win.restore() (Win32 SC_RESTORE steals foreground focus); load tab in background.
    // - If hidden in tray, showInactive() uses Win32 SW_SHOWNOACTIVATE behind the always-on-top Pin without stealing focus.
    if (!win.isMinimized() && !win.isVisible()) {
      win.showInactive();
    }
  }
  syncActiveSearchTabBounds();
  return win;
}

function runHeadlessOcr(input) {
  createStudioWindow();
  const payload =
    input && typeof input === "object"
      ? { imageDataUrl: input.imageDataUrl || null, imageFilePath: input.imageFilePath || null }
      : { imageDataUrl: input || null, imageFilePath: null };
  return new Promise((resolve, reject) => {
    const reqId = `ocr_${nextHeadlessOcrReqId++}`;
    const timer = setTimeout(() => {
      pendingHeadlessOcr.delete(reqId);
      reject(new Error("OCR inference timeout"));
    }, 45000);
    pendingHeadlessOcr.set(reqId, { resolve, reject, timer });

    const sendReq = () => {
      if (!studioWin || studioWin.isDestroyed()) {
        clearTimeout(timer);
        pendingHeadlessOcr.delete(reqId);
        reject(new Error("Studio window unavailable"));
        return;
      }
      studioWin.webContents.send("run-headless-ocr", { reqId, ...payload });
    };

    if (studioWin.webContents.isLoading()) {
      studioWin.webContents.once("did-finish-load", sendReq);
    } else {
      sendReq();
    }
  });
}

function sendStudioPayload(payload) {
  const win = showStudioWindow();
  const dispatch = () =>
    win.webContents.send("studio-load-task", {
      ...payload,
      config,
      resolvedTheme: getResolvedTheme()
    });
  if (win.webContents.isLoading()) {
    win.webContents.once("did-finish-load", dispatch);
  } else {
    dispatch();
  }
}

/* --- Multi-Tab WebContentsView Search Manager --- */
function serializeTabs() {
  return {
    activeTabId: activeSearchTabId,
    tabs: Array.from(searchTabs.values()).map((t) => ({
      id: t.id,
      title: t.title,
      url: t.url,
      engineName: t.engineName,
      loading: t.loading
    }))
  };
}

function broadcastTabsToStudio() {
  if (studioWin && !studioWin.isDestroyed()) {
    studioWin.webContents.send("browser-tabs-updated", serializeTabs());
  }
}

function detachAllSearchViews() {
  attachedSearchTabId = null;
  lastAppliedBrowserBounds = null;
  if (!studioWin || studioWin.isDestroyed()) return;
  for (const tab of searchTabs.values()) {
    try {
      studioWin.contentView.removeChildView(tab.view);
    } catch {}
  }
}

function closeStudioSearchTabById(tabId, { syncUi = true } = {}) {
  const tab = tabId ? searchTabs.get(tabId) : null;
  if (!tab) return false;
  try {
    if (studioWin && !studioWin.isDestroyed()) {
      studioWin.contentView.removeChildView(tab.view);
    }
  } catch {}
  try {
    tab.view.webContents.close();
  } catch {}
  searchTabs.delete(tabId);
  if (activeSearchTabId === tabId) {
    const remaining = Array.from(searchTabs.keys());
    activeSearchTabId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
  }
  if (attachedSearchTabId === tabId) {
    attachedSearchTabId = null;
    lastAppliedBrowserBounds = null;
  }
  if (syncUi) {
    syncActiveSearchTabBounds();
    broadcastTabsToStudio();
  }
  return true;
}

function setViewVisibleSafe(view, visible) {
  if (!view) return;
  try {
    if (typeof view.setVisible === "function") {
      view.setVisible(visible);
      return true;
    }
  } catch {}
  return false;
}

function syncActiveSearchTabBounds() {
  if (!studioWin || studioWin.isDestroyed()) return;
  if (!studioWin.isVisible() || !lastBrowserBounds.visible || !activeSearchTabId) {
    detachAllSearchViews();
    return;
  }
  const tab = searchTabs.get(activeSearchTabId);
  if (!tab) {
    detachAllSearchViews();
    return;
  }
  if (browserSplitDragging) {
    if (attachedSearchTabId !== null) {
      detachAllSearchViews();
    }
    return;
  }
  try {
    // Only detach/attach when switching tabs — NEVER detach/re-attach on bounds updates!
    if (attachedSearchTabId !== activeSearchTabId) {
      for (const [id, other] of searchTabs.entries()) {
        if (id !== activeSearchTabId) {
          try { studioWin.contentView.removeChildView(other.view); } catch {}
        }
      }
      try { studioWin.contentView.addChildView(tab.view); } catch {}
      attachedSearchTabId = activeSearchTabId;
      lastAppliedBrowserBounds = null;
    }

    const nextBounds = {
      x: Math.max(0, Math.round(lastBrowserBounds.x)),
      y: Math.max(0, Math.round(lastBrowserBounds.y)),
      width: Math.max(120, Math.round(lastBrowserBounds.width)),
      height: Math.max(120, Math.round(lastBrowserBounds.height))
    };

    const same =
      lastAppliedBrowserBounds &&
      lastAppliedBrowserBounds.x === nextBounds.x &&
      lastAppliedBrowserBounds.y === nextBounds.y &&
      lastAppliedBrowserBounds.width === nextBounds.width &&
      lastAppliedBrowserBounds.height === nextBounds.height;

    setViewVisibleSafe(tab.view, true);
    if (!same) {
      tab.view.setBounds(nextBounds);
      lastAppliedBrowserBounds = nextBounds;
    }
  } catch {}
}

const ENGINE_INJECT_SPECS = {
  google_tr: {
    baseUrl: "https://translate.google.com/?sl=auto&tl=zh-CN&op=translate",
    hostRegex: /^https:\/\/translate\.google\./i,
    maxUrlEncoded: 3200,
    selectors: ['textarea[aria-label]', 'textarea.er8xn', 'textarea'],
    submit: false,
    verifyEmptyFallback: false,
    inPlaceReuse: true
  },
  google_ai_tr: {
    baseUrl: "https://www.google.com/search?udm=50",
    hostRegex: /^https:\/\/www\.google\.[^/]+\/search\?.*udm=50/i,
    maxUrlEncoded: 7500,
    selectors: [
      'textarea[placeholder*="提问"]',
      'textarea[placeholder*="Ask"]',
      'textarea[aria-label*="提问"]',
      'textarea[aria-label*="问"]',
      'textarea[aria-label*="Ask"]',
      'textarea[name="q"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea'
    ],
    submit: true,
    verifyEmptyFallback: false,
    inPlaceReuse: false
  },
  deepl: {
    baseUrl: "https://www.deepl.com/zh/translator#auto/zh-hans/",
    hostRegex: /^https:\/\/www\.deepl\.com\/.*translator/i,
    maxUrlEncoded: 2200,
    selectors: [
      'd-textarea[data-testid="translator-source-input"] [contenteditable="true"]',
      '[data-testid="translator-source-input"] [contenteditable="true"]',
      '[data-testid="translator-source-input"] textarea',
      'div[contenteditable="true"][role="textbox"]'
    ],
    submit: false,
    verifyEmptyFallback: true,
    inPlaceReuse: true
  },
  baidu_tr: {
    baseUrl: "https://fanyi.baidu.com/mtpe-individual/transText?lang=auto2zh",
    hostRegex: /^https:\/\/fanyi\.baidu\.com\//i,
    maxUrlEncoded: 2600,
    selectors: ['[contenteditable="true"]', 'textarea'],
    submit: false,
    verifyEmptyFallback: true,
    inPlaceReuse: true
  },
  bing_dict: {
    baseUrl: "https://www.bing.com/translator?from=auto&to=zh-Hans",
    hostRegex: /^https:\/\/(www|cn)\.bing\.com\/translator/i,
    maxUrlEncoded: 2200,
    selectors: ['#tta_input_ta', 'textarea'],
    submit: false,
    verifyEmptyFallback: true,
    inPlaceReuse: true
  }
};

async function injectEnginePageText(wc, engineId, text, onlyIfEmpty = false) {
  if (!wc || wc.isDestroyed()) return false;
  const spec = ENGINE_INJECT_SPECS[engineId];
  if (!spec) return false;
  const valStr = String(text || "");
  try {
    const prep = await wc.executeJavaScript(`(() => {
      const selectors = ${JSON.stringify(spec.selectors)};
      const value = ${JSON.stringify(valStr)};
      const onlyIfEmpty = ${Boolean(onlyIfEmpty)};
      const probe = value.trim().slice(0, 14);

      function deepQueryAll(root, sel, out) {
        try {
          root.querySelectorAll(sel).forEach((el) => out.push(el));
        } catch {}
        try {
          root.querySelectorAll("*").forEach((el) => {
            if (el.shadowRoot) deepQueryAll(el.shadowRoot, sel, out);
          });
        } catch {}
      }

      function pickVisible(sel) {
        const list = [];
        deepQueryAll(document, sel, list);
        const vis = list.filter((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return r.width > 40 && r.height > 16 && cs.visibility !== "hidden" && cs.display !== "none" && !el.disabled;
        });
        return vis.length > 0 ? vis[0] : null;
      }

      let target = null;
      for (const s of selectors) {
        target = pickVisible(s);
        if (target) break;
      }
      if (!target) return { ok: false, reason: "not-found" };

      const isTextControl = target.tagName === "TEXTAREA" || target.tagName === "INPUT";
      const curText = (isTextControl ? target.value : target.innerText || target.textContent || "").trim();
      if (onlyIfEmpty && probe && curText.includes(probe)) {
        return { ok: true, alreadyFilled: true };
      }

      target.focus();
      if (isTextControl) {
        const proto = target.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(target, value);
        else target.value = value;
        try {
          target.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertFromPaste", data: value }));
        } catch {
          target.dispatchEvent(new Event("input", { bubbles: true }));
        }
        target.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, mode: "textarea" };
      }

      // Contenteditable (DeepL d-textarea / Baidu / rich box): clear then let Chromium insertText commit natively!
      try {
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand("selectAll", false, null);
        document.execCommand("delete", false, null);
      } catch {}
      return { ok: true, mode: "contenteditable" };
    })()`);

    if (!prep || !prep.ok) return false;
    if (prep.alreadyFilled) return true;

    if (prep.mode === "contenteditable") {
      await wc.insertText(valStr);
    }

    if (spec.submit) {
      await new Promise((r) => setTimeout(r, 180));
      const clicked = await wc.executeJavaScript(`(() => {
        const btnSelectors = [
          'button[aria-label*="发送"]',
          'button[aria-label*="Send"]',
          'button[aria-label*="提交"]',
          'button[aria-label*="Submit"]',
          'button[aria-label*="搜索"]',
          'button[aria-label*="Search"]',
          'button[type="submit"]:not([disabled])'
        ];
        for (const s of btnSelectors) {
          const list = Array.from(document.querySelectorAll(s));
          for (const b of list) {
            const r = b.getBoundingClientRect();
            const cs = window.getComputedStyle(b);
            if (r.width > 12 && r.height > 12 && cs.visibility !== "hidden" && cs.display !== "none" && !b.disabled) {
              b.click();
              return true;
            }
          }
        }
        return false;
      })()`).catch(() => false);
      if (!clicked && !wc.isDestroyed()) {
        wc.sendInputEvent({ type: "keyDown", keyCode: "Return" });
        wc.sendInputEvent({ type: "char", keyCode: "\r" });
        wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
      }
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleEngineTextInjection(tab, engineId, text, onlyIfEmpty = false) {
  const seq = (tab.gtInjectSeq || 0) + 1;
  tab.gtInjectSeq = seq;
  const wc = tab.view?.webContents;
  if (!wc || wc.isDestroyed()) return;

  const attempt = async (retriesLeft) => {
    if (tab.gtInjectSeq !== seq || wc.isDestroyed()) return;
    const ok = await injectEnginePageText(wc, engineId, text, onlyIfEmpty);
    if (!ok && retriesLeft > 0) {
      setTimeout(() => attempt(retriesLeft - 1), 520);
    }
  };

  wc.once("did-finish-load", () => {
    const initialDelay = onlyIfEmpty ? 850 : 320;
    setTimeout(() => attempt(5), initialDelay);
  });
}

function openSearchInStudio({ query, engineId = null, forceType = null, newTab = false, directUrl = null, titlePrefix = "", focusWindow = true }) {
  const resolved = directUrl
    ? { url: directUrl, engineName: titlePrefix || "网页", engineId: "direct", query: query || directUrl, effectiveQuery: query || directUrl }
    : resolveSearchUrl(config, query, engineId, forceType);
  if (!resolved) return null;

  const effectiveText = resolved.effectiveQuery || resolved.query || "";
  const spec = ENGINE_INJECT_SPECS[resolved.engineId] || null;
  const encodedQueryLen = encodeURIComponent(String(effectiveText)).length;
  const needsDirectInject = Boolean(spec && encodedQueryLen > spec.maxUrlEncoded);
  const targetNavUrl = needsDirectInject ? spec.baseUrl : resolved.url;

  if (!config.search.openInBuiltinTab && (!TEST_PORT || config.search.__testForceExternalMode)) {
    if (!focusWindow) {
      // Automatic mouseup select-to-search from a floating Pin must NEVER pop an external OS browser over the Pin
      // and steal foreground focus; external launch fires when user explicitly clicks 搜索 / 翻译 / 去换行 on #sel-bar!
      return { mode: "external-deferred-preserve-focus", ...resolved };
    }
    if (needsDirectInject && effectiveText) {
      writeClipboardText(effectiveText).catch(() => {});
      if (studioWin && !studioWin.isDestroyed()) {
        studioWin.webContents.send(
          "studio-toast",
          "文本超出外部浏览器链接长度，已自动复制到剪贴板，可直接粘贴或开启内置视窗"
        );
      }
      if (!TEST_PORT) shell.openExternal(targetNavUrl);
      return { mode: "external-clipboard-fallback", ...resolved };
    }
    if (!TEST_PORT) shell.openExternal(targetNavUrl);
    return { mode: "external", ...resolved };
  }

  showStudioWindow({ focus: focusWindow });

  let tab = !newTab && activeSearchTabId ? searchTabs.get(activeSearchTabId) : null;
  if (!tab) {
    const id = `tab_${nextTabId++}`;
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    tab = {
      id,
      view,
      title: `${resolved.engineName}: ${String(resolved.query).slice(0, 24)}`,
      url: targetNavUrl,
      engineName: resolved.engineName,
      loading: true,
      gtInjectSeq: 0
    };
    searchTabs.set(id, tab);

    view.webContents.on("page-title-updated", (_e, pageTitle) => {
      tab.title = pageTitle || tab.title;
      broadcastTabsToStudio();
    });
    view.webContents.on("did-start-loading", () => {
      tab.loading = true;
      broadcastTabsToStudio();
    });
    view.webContents.on("did-stop-loading", () => {
      tab.loading = false;
      tab.url = view.webContents.getURL() || tab.url;
      broadcastTabsToStudio();
    });
    view.webContents.on("will-navigate", (e, navUrl) => {
      if (/^file:/i.test(navUrl || "")) {
        e.preventDefault();
      }
    });
    view.webContents.on("input-event", (_e, input) => {
      if (input && (input.type === "mouseDown" || input.type === "gestureTapDown")) {
        if (studioWin && !studioWin.isDestroyed()) {
          studioWin.webContents.send("studio-webview-pointerdown");
        }
      }
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        openSearchInStudio({ directUrl: url, newTab: true, titlePrefix: "新标签" });
      }
      return { action: "deny" };
    });
  } else {
    tab.title = `${resolved.engineName}: ${String(resolved.query).slice(0, 24)}`;
    tab.engineName = resolved.engineName;
  }

  activeSearchTabId = tab.id;
  if (studioWin && !studioWin.isDestroyed()) {
    studioWin.webContents.send("studio-ensure-browser-open", { query: resolved.query, engineId: resolved.engineId });
  }
  syncActiveSearchTabBounds();

  const curUrl = tab.view?.webContents && !tab.view.webContents.isDestroyed() ? tab.view.webContents.getURL() || "" : "";
  const canInPlaceReuse = Boolean(spec && spec.inPlaceReuse && !newTab && spec.hostRegex.test(curUrl));
  if (canInPlaceReuse) {
    tab.gtInjectSeq = (tab.gtInjectSeq || 0) + 1;
    const seq = tab.gtInjectSeq;
    injectEnginePageText(tab.view.webContents, resolved.engineId, effectiveText, false).then((ok) => {
      if (!ok && tab.gtInjectSeq === seq && tab.view && !tab.view.webContents.isDestroyed()) {
        tab.url = targetNavUrl;
        tab.loading = true;
        if (needsDirectInject || spec.verifyEmptyFallback) {
          scheduleEngineTextInjection(tab, resolved.engineId, effectiveText, !needsDirectInject);
        }
        tab.view.webContents.loadURL(targetNavUrl).catch(() => {});
        broadcastTabsToStudio();
      }
    });
    broadcastTabsToStudio();
    return { mode: "builtin", tabId: tab.id, inPlaceInjected: true, ...resolved };
  }

  tab.url = targetNavUrl;
  tab.loading = true;
  if (spec && (needsDirectInject || spec.verifyEmptyFallback)) {
    scheduleEngineTextInjection(tab, resolved.engineId, effectiveText, !needsDirectInject);
  }
  tab.view.webContents.loadURL(targetNavUrl).catch(() => {});
  broadcastTabsToStudio();
  return { mode: "builtin", tabId: tab.id, directTextareaInject: needsDirectInject, ...resolved };
}

/* =========================================================================
 * 3. Zero-Flicker Resident Singleton Snipper Pool
 * ========================================================================= */
function ensureResidentSnipperForDisplay(disp) {
  const existing = residentSnippers.get(disp.id);
  if (existing && existing.win && !existing.win.isDestroyed()) {
    return existing;
  }

  // Permanent DirectComposition premultiplied transparent surface:
  // - ZERO black background flash
  // - ZERO setOpacity(0.005 -> 1) WS_EX_LAYERED toggle / DWM Independent-Flip rebuild flicker!
  const win = new BrowserWindow({
    x: disp.bounds.x,
    y: disp.bounds.y,
    width: disp.bounds.width,
    height: disp.bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    fullscreenable: false,
    show: false,
    title: "Snipper - Hcut",
    icon: ICON_ICO,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false,
      backgroundThrottling: false
    }
  });

  try {
    win.setAlwaysOnTop(true, "screen-saver", 1);
  } catch {}

  win.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      hideSnipperSession();
    }
  });

  const entry = { displayId: disp.id, win, loadedPromise: null, lastPhysBounds: disp.physBounds || null };

  entry.loadedPromise = new Promise((resolve) => {
    win.webContents.once("did-finish-load", async () => {
      // Strip Electron's WS_CAPTION/WS_THICKFRAME -> pure WS_POPUP | WS_EX_TOOLWINDOW + DWMWCP_DONOTROUND
      await screenDaemon.applyZeroAnimPopupStyle(win, true);
      let phys = entry.lastPhysBounds;
      if (!phys) {
        try {
          phys = electron.screen.dipToScreenRect(null, disp.bounds);
        } catch {
          const sf = disp.scaleFactor || 1;
          phys = { x: Math.round(disp.bounds.x * sf), y: Math.round(disp.bounds.y * sf), width: Math.round(disp.bounds.width * sf), height: Math.round(disp.bounds.height * sf) };
        }
        entry.lastPhysBounds = phys;
      }
      try {
        win.setIgnoreMouseEvents(true);
        // Size to EXACT Win32 physical monitor WxH ONCE at startup so snipshow uses SWP_NOSIZE (zero WM_SIZE jitter!)
        screenDaemon.atomicParkSnippers([{ win, physBounds: phys }]);
        win.showInactive();
        screenDaemon.atomicParkSnippers([{ win, physBounds: phys }]);
      } catch {}
      win.webContents.send("theme-changed", { pref: config.general?.theme || "light", resolved: getResolvedTheme() });
      resolve();
    });
  });

  win.loadFile(path.join(__dirname, "renderer", "snipper.html"));

  residentSnippers.set(disp.id, entry);
  return entry;
}

async function prewarmResidentSnipperPool() {
  let displays;
  try {
    const snap = await captureAllDisplaysSnapshot({ fast: true });
    displays = snap.displays;
  } catch {
    displays = electron.screen.getAllDisplays();
  }
  const validIds = new Set(displays.map((d) => d.id));

  for (const [id, entry] of Array.from(residentSnippers.entries())) {
    if (!validIds.has(id)) {
      if (entry.win && !entry.win.isDestroyed()) {
        try {
          entry.win.destroy();
        } catch {}
      }
      residentSnippers.delete(id);
    }
  }

  for (const disp of displays) {
    const entry = ensureResidentSnipperForDisplay(disp);
    if (disp.physBounds) {
      entry.lastPhysBounds = disp.physBounds;
      if (!snipperActive && !snipperStarting) {
        screenDaemon.atomicParkSnippers([{ win: entry.win, physBounds: disp.physBounds }]);
      }
    }
  }
}

function suspendSnippersForExternalUi() {
  const parkItems = [];
  for (const entry of residentSnippers.values()) {
    if (entry.win && !entry.win.isDestroyed()) {
      try { entry.win.setIgnoreMouseEvents(true); } catch {}
      if (entry.lastPhysBounds) {
        parkItems.push({ win: entry.win, physBounds: entry.lastPhysBounds });
      }
    }
  }
  if (parkItems.length > 0) {
    screenDaemon.atomicParkSnippers(parkItems);
  }
}

async function resumeSuspendedSnippers(toastMsg = "") {
  if (!snipperActive) return;
  const items = [];
  let focusWin = null;
  for (const [dispId, entry] of residentSnippers.entries()) {
    if (entry.win && !entry.win.isDestroyed() && entry.lastPhysBounds) {
      try { entry.win.setIgnoreMouseEvents(false); } catch {}
      items.push({ win: entry.win, physBounds: entry.lastPhysBounds });
      if (dispId === activeCursorDisplayId || !focusWin) focusWin = entry.win;
      if (toastMsg) {
        entry.win.webContents.send("snipper-toast", { msg: toastMsg, durationMs: 1300 });
      }
    }
  }
  if (items.length === 0) return;
  await screenDaemon.atomicShowSnippers(focusWin, items);
  const allWins = items.map((x) => x.win);
  try { app.focus({ steal: true }); } catch {}
  if (focusWin && !focusWin.isDestroyed()) {
    try {
      focusWin.setAlwaysOnTop(true, "screen-saver", 1);
      focusWin.focus();
      focusWin.moveTop();
    } catch {}
  }
  screenDaemon.reassertTopmostSnippers(allWins);
}

async function popNestedSnipSession({ toastMsg = "", resumeFromPark = false, keepParked = false } = {}) {
  if (snipperSessionStack.length === 0) return false;
  const prev = snipperSessionStack.pop();
  activeSessionId = prev.sessionId;
  activeSessionMode = prev.mode;
  activeCursorDisplayId = prev.cursorDisplayId;
  const restoredDepth = snipperSessionStack.length + 1;

  for (const { win } of residentSnippers.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send("snipper-pop-session", {
        expectedSessionId: prev.sessionId,
        layerDepth: restoredDepth,
        toastMsg
      });
    }
  }

  if (keepParked) {
    return true;
  }
  if (resumeFromPark) {
    await resumeSuspendedSnippers("");
  } else {
    const allWins = [];
    let focusWin = null;
    for (const [dispId, entry] of residentSnippers.entries()) {
      if (entry.win && !entry.win.isDestroyed()) {
        allWins.push(entry.win);
        if (dispId === activeCursorDisplayId || !focusWin) focusWin = entry.win;
      }
    }
    try { app.focus({ steal: true }); } catch {}
    if (focusWin && !focusWin.isDestroyed()) {
      try {
        focusWin.setAlwaysOnTop(true, "screen-saver", 1);
        focusWin.focus();
        focusWin.moveTop();
      } catch {}
    }
    screenDaemon.reassertTopmostSnippers(allWins);
  }
  return true;
}

function writeBgraToBmp64(filePath, w, h, bgraBuf) {
  const pixelBytes = w * h * 4;
  const totalBytes = 64 + pixelBytes;
  const hdr = Buffer.alloc(64);
  hdr.write("BM", 0, "ascii");
  hdr.writeUInt32LE(totalBytes, 2);
  hdr.writeUInt32LE(64, 10);
  hdr.writeUInt32LE(40, 14);
  hdr.writeInt32LE(w, 18);
  hdr.writeInt32LE(-h, 22);
  hdr.writeUInt16LE(1, 26);
  hdr.writeUInt16LE(32, 28);
  hdr.writeUInt32LE(0, 30);
  hdr.writeUInt32LE(pixelBytes, 34);
  hdr.writeInt32LE(3780, 38);
  hdr.writeInt32LE(3780, 42);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, "w");
  try {
    fs.writeSync(fd, hdr, 0, 64, 0);
    fs.writeSync(fd, bgraBuf, 0, pixelBytes, 64);
  } finally {
    fs.closeSync(fd);
  }
  return totalBytes;
}

async function captureAllResidentSnipperPages() {
  const map = new Map();
  const tasks = [];
  for (const [dispId, entry] of residentSnippers.entries()) {
    if (!entry || !entry.win || entry.win.isDestroyed()) continue;
    tasks.push(
      entry.win.webContents
        .capturePage()
        .then((img) => {
          if (img && !img.isEmpty()) map.set(dispId, img);
        })
        .catch(() => {})
    );
  }
  await Promise.all(tasks);
  return map;
}

function applyNestedSnipperPagesToDisplays(displays, pagesMap, layerDepth) {
  fs.mkdirSync(SNAP_DIR, { recursive: true });
  displays.forEach((disp, idx) => {
    const img = pagesMap.get(disp.id);
    if (!img || img.isEmpty()) return;
    const sf = disp.scaleFactor || 1;
    const physW = disp.physBounds?.width || Math.round(disp.bounds.width * sf);
    const physH = disp.physBounds?.height || Math.round(disp.bounds.height * sf);
    try {
      const sfs = typeof img.getScaleFactors === "function" ? img.getScaleFactors() : [];
      const capSf = sfs.length > 0 ? Math.max(...sfs) : sf;
      const bitmap = capSf !== 1 ? img.toBitmap({ scaleFactor: capSf }) : img.toBitmap();
      const totalPixels = Math.floor(bitmap.length / 4);
      const dipSz = img.getSize();

      const candWidths = [
        physW,
        Math.round(dipSz.width * capSf),
        Math.floor(dipSz.width * capSf),
        Math.ceil(dipSz.width * capSf),
        dipSz.width
      ].filter((w, i, arr) => w > 0 && arr.indexOf(w) === i);

      let bmW = 0;
      let bmH = 0;
      for (const cw of candWidths) {
        if (totalPixels % cw === 0) {
          const ch = totalPixels / cw;
          if (ch >= Math.min(physH, dipSz.height) - 2 && ch <= Math.max(physH, Math.ceil(dipSz.height * capSf)) + 4) {
            bmW = cw;
            bmH = ch;
            break;
          }
        }
      }

      if (bmW > 0 && bmH > 0) {
        const outW = Math.min(bmW, physW);
        const outH = Math.min(bmH, physH);
        const bmpPath = path.join(SNAP_DIR, `nested_mon_${idx}_L${layerDepth}.bmp`);
        let finalBuf = bitmap;
        if (outW !== bmW) {
          finalBuf = Buffer.allocUnsafe(outW * outH * 4);
          const srcStride = bmW * 4;
          const dstStride = outW * 4;
          for (let y = 0; y < outH; y++) {
            bitmap.copy(finalBuf, y * dstStride, y * srcStride, y * srcStride + dstStride);
          }
        }
        const totalBytes = writeBgraToBmp64(bmpPath, outW, outH, finalBuf);
        if (outW === physW && outH === physH) {
          disp.rawBmpPath = bmpPath;
          disp.rawBmpBytes = totalBytes;
          disp.imageSrc = null;
        } else {
          disp.rawBmpPath = null;
          disp.rawBmpBytes = 0;
          disp.imageSrc = `${pathToFileURL(bmpPath).href}?t=${Date.now()}`;
        }
        return;
      }

      // Ultimate fallback if bitmap stride couldn't be determined
      const pngPath = path.join(SNAP_DIR, `nested_mon_${idx}_L${layerDepth}.png`);
      fs.writeFileSync(pngPath, img.toPNG());
      disp.rawBmpPath = null;
      disp.rawBmpBytes = 0;
      disp.imageSrc = `${pathToFileURL(pngPath).href}?t=${Date.now()}`;
    } catch {}
  });
}

async function startSnipSession(mode = "normal") {
  if (snipperStarting) return { ok: false, busy: true };
  if (scrollCaptureSession) {
    const activeWin = scrollCaptureSession.snipperWin;
    if (activeWin && !activeWin.isDestroyed()) {
      try {
        activeWin.webContents.send("snipper-toast", {
          msg: "当前正在进行长截图，请先完成或按 Esc 取消",
          durationMs: 1600
        });
      } catch {}
    }
    return { ok: false, scrollSessionActive: true };
  }
  setStudioTabsBackgroundThrottling(true);
  if (delayedSnipTimer) {
    clearTimeout(delayedSnipTimer);
    delayedSnipTimer = null;
  }
  const wasSuspendedForStudio = snipperSuspendedForStudio;

  // F1 / Tray / Re-launch ALWAYS pushes a new WYSIWYG nested screenshot layer on top of any active layer!
  // Esc / Right-Click / Finish pops one layer at a time so prior screenshot layers remain intact.
  const isNestedPush = snipperActive;
  if (isNestedPush && snipperSessionStack.length + 1 >= MAX_SNIP_STACK_DEPTH) {
    for (const { win } of residentSnippers.values()) {
      if (win && !win.isDestroyed()) {
        win.webContents.send("snipper-toast", {
          msg: `已达最大嵌套层数 (${MAX_SNIP_STACK_DEPTH} 层)，按 Esc 逐层退出`,
          durationMs: 1400
        });
      }
    }
    return { ok: false, maxDepthReached: true, layerDepth: snipperSessionStack.length + 1 };
  }
  snipperSuspendedForStudio = false;

  if (!isNestedPush && snipperHideTimer) {
    clearTimeout(snipperHideTimer);
    snipperHideTimer = null;
    const quickPark = [];
    for (const entry of residentSnippers.values()) {
      if (entry.win && !entry.win.isDestroyed() && entry.lastPhysBounds) {
        quickPark.push({ win: entry.win, physBounds: entry.lastPhysBounds });
      }
    }
    if (quickPark.length > 0) screenDaemon.atomicParkSnippers(quickPark);
  }

  snipperStarting = true;
  const tStart = performance.now();
  try {
    // 1. Capture live screen BEFORE touching any window:
    //    - Layer 1 (or when suspended for Studio): RAM-mapped GDI BitBlt (SRCCOPY|CAPTUREBLT) captures desktop + Start Menu / Context Menu / Taskbar.
    //    - Layer 2+ (live nested push over visible Snipper): Chromium Viz capturePage() captures 100% WYSIWYG DirectComposition Layer N
    //      (bgCanvas + annotations + dark mask + blue border + PaintBar + SubBar + Magnifier) at exact 1:1 physical pixels!
    const nextLayerDepth = isNestedPush ? snipperSessionStack.length + 2 : 1;
    const nestedCapturePromise = isNestedPush && !wasSuspendedForStudio
      ? captureAllResidentSnipperPages()
      : Promise.resolve(null);
    const [snapshot, nestedPagesMap] = await Promise.all([
      captureAllDisplaysSnapshot({ fast: true }),
      nestedCapturePromise
    ]);
    if (nestedPagesMap && nestedPagesMap.size > 0) {
      applyNestedSnipperPagesToDisplays(snapshot.displays, nestedPagesMap, nextLayerDepth);
    }
    const captureMs = Math.round(performance.now() - tStart);

    if (isNestedPush) {
      snipperSessionStack.push({
        sessionId: activeSessionId,
        mode: activeSessionMode,
        cursorDisplayId: activeCursorDisplayId
      });
    }
    const layerDepth = snipperSessionStack.length + 1;
    const sessionId = `snip_${Date.now()}_L${layerDepth}`;
    activeSessionId = sessionId;
    activeSessionMode = mode;

    const entries = snapshot.displays.map((disp) => {
      const entry = ensureResidentSnipperForDisplay(disp);
      entry.lastPhysBounds = disp.physBounds;
      return { disp, entry };
    });

    await Promise.all(entries.map((x) => x.entry.loadedPromise));

    // Re-sample interactive GUI cursor right before prepare so cursor movement during capture or bogus (0,0) daemon GetCursorPos NEVER jumps!
    const freshDip = electron.screen.getCursorScreenPoint();
    let freshPhys = null;
    try {
      freshPhys = electron.screen.dipToScreenPoint(freshDip);
    } catch {}

    let effectivePhysCursor = null;
    if (snapshot.cursorPhys) {
      const cp = snapshot.cursorPhys;
      const isBogusZero = cp.x === 0 && cp.y === 0 && (Math.abs(freshDip.x) > 8 || Math.abs(freshDip.y) > 8);
      if (!isBogusZero) {
        if (freshPhys && Math.hypot(cp.x - freshPhys.x, cp.y - freshPhys.y) > 24) {
          effectivePhysCursor = freshPhys;
        } else {
          effectivePhysCursor = cp;
        }
      }
    }
    if (!effectivePhysCursor && freshPhys) {
      effectivePhysCursor = freshPhys;
    }

    let cursorEntry = null;
    let cursorLocalForActive = null;
    if (effectivePhysCursor) {
      const cp = effectivePhysCursor;
      for (const item of entries) {
        const pb = item.disp.physBounds;
        if (pb && cp.x >= pb.x && cp.x < pb.x + pb.width && cp.y >= pb.y && cp.y < pb.y + pb.height) {
          cursorEntry = item;
          const dsf = item.disp.scaleFactor || 1;
          cursorLocalForActive = {
            x: (cp.x - pb.x) / dsf,
            y: (cp.y - pb.y) / dsf
          };
          break;
        }
      }
    }
    if (!cursorEntry) {
      for (const item of entries) {
        const { disp } = item;
        if (
          freshDip.x >= disp.bounds.x &&
          freshDip.x < disp.bounds.x + disp.bounds.width &&
          freshDip.y >= disp.bounds.y &&
          freshDip.y < disp.bounds.y + disp.bounds.height
        ) {
          cursorEntry = item;
          cursorLocalForActive = {
            x: freshDip.x - disp.bounds.x,
            y: freshDip.y - disp.bounds.y
          };
          break;
        }
      }
    }
    if (!cursorEntry && entries.length > 0) {
      cursorEntry = entries[0];
      cursorLocalForActive = null;
    }
    activeCursorDisplayId = cursorEntry ? cursorEntry.disp.id : null;

    // 2. Render frame (Layer 1 while parked off-screen; Layer 2+ saves Layer N state onto rendererSessionStack atomically!)
    let timedOutCount = 0;
    const resolvedTheme = getResolvedTheme();
    const commitPromises = entries.map(({ disp, entry }) => {
      const { win } = entry;
      const cursorInside = cursorEntry && cursorEntry.disp.id === disp.id;
      const dispHistory = snipHistory
        .filter((h) => h.displayId === disp.id)
        .slice(-15)
        .map((h) => h.rect);

      return new Promise((resolve) => {
        const key = `${sessionId}:${disp.id}`;
        const safetyTimer = setTimeout(() => {
          timedOutCount++;
          pendingFrameCommits.delete(key);
          resolve();
        }, 160);
        pendingFrameCommits.set(key, () => {
          clearTimeout(safetyTimer);
          pendingFrameCommits.delete(key);
          resolve();
        });

        win.webContents.send("snipper-prepare", {
          sessionId,
          mode,
          pushNested: isNestedPush,
          layerDepth,
          display: disp,
          cursorLocal: cursorInside ? cursorLocalForActive : null,
          historyRects: dispHistory,
          config,
          resolvedTheme
        });
      });
    });

    await Promise.all(commitPromises);
    if (activeSessionId !== sessionId) return { ok: false, canceled: true };

    // 3. Ensure Snippers are on-screen, focused (via Electron's RegisterHotKey foreground token), and strictly above Taskbar/Start Menu!
    const allSnipperWins = entries.map(({ entry }) => entry.win).filter((w) => w && !w.isDestroyed());
    for (const { entry } of entries) {
      if (entry.win && !entry.win.isDestroyed()) {
        try { entry.win.setIgnoreMouseEvents(false); } catch {}
      }
    }
    if (!isNestedPush || wasSuspendedForStudio) {
      await screenDaemon.atomicShowSnippers(
        cursorEntry ? cursorEntry.entry.win : null,
        entries.map(({ disp, entry }) => ({ win: entry.win, physBounds: disp.physBounds }))
      );
    }

    try { app.focus({ steal: true }); } catch {}
    if (cursorEntry && cursorEntry.entry.win && !cursorEntry.entry.win.isDestroyed()) {
      try {
        cursorEntry.entry.win.setAlwaysOnTop(true, "screen-saver", 1);
        cursorEntry.entry.win.focus();
        cursorEntry.entry.win.moveTop();
      } catch {}
    }
    screenDaemon.reassertTopmostSnippers(allSnipperWins);
    setTimeout(() => {
      if (snipperActive && activeSessionId === sessionId) {
        screenDaemon.reassertTopmostSnippers(allSnipperWins);
      }
    }, 24);

    snipperActive = true;
    const totalShowMs = Math.round(performance.now() - tStart);

    // 4. Kick off async child-control enumeration in background ONLY for Layer 1 (Layer 2+ snaps cleanly to Layer N's UI/selection!)
    const asyncChildrenPromise = isNestedPush
      ? Promise.resolve(0)
      : fetchAsyncChildWindowsForDisplays(snapshot.displays)
          .then((childRes) => {
            if (!childRes || activeSessionId !== sessionId || !snipperActive) return 0;
            for (const { disp, entry } of entries) {
              const nextWins = childRes.byDisplayId.get(disp.id);
              if (nextWins && entry.win && !entry.win.isDestroyed()) {
                entry.win.webContents.send("snipper-update-windows", {
                  sessionId,
                  localWindows: nextWins
                });
              }
            }
            return childRes.elapsedMs || 0;
          })
          .catch(() => 0);

    return { ok: true, nested: isNestedPush, layerDepth, captureMs, nativeMs: snapshot.elapsedMs, totalShowMs, timedOutCount, asyncChildrenPromise };
  } finally {
    snipperStarting = false;
  }
}

function startDelayedSnipSession(delayMs = 3000, mode = "normal") {
  if (delayedSnipTimer) {
    clearTimeout(delayedSnipTimer);
    delayedSnipTimer = null;
  }
  const wait = Math.max(500, Math.min(15000, Number(delayMs) || 3000));
  delayedSnipTimer = setTimeout(() => {
    delayedSnipTimer = null;
    startSnipSession(mode);
  }, wait);
}

function hideSnipperSession() {
  if (scrollCaptureSession || registeredScrollTempKeys.size > 0) {
    abortScrollCaptureSyncCleanup();
  }
  snipperActive = false;
  snipperSuspendedForStudio = false;
  snipperSessionStack.length = 0;
  activeSessionId = "";
  activeCursorDisplayId = null;
  if (snipperHideTimer) {
    clearTimeout(snipperHideTimer);
    snipperHideTimer = null;
  }

  // Step 1 (0ms): Immediately enable mouse click-through & clear all canvases to 100% transparent rgba(0,0,0,0)
  // while still on-screen so DirectComposition's front & back swapchain buffers on EVERY monitor flush completely clean!
  for (const entry of residentSnippers.values()) {
    const { win } = entry;
    if (win && !win.isDestroyed()) {
      try {
        win.setIgnoreMouseEvents(true);
        win.webContents.send("snipper-reset");
      } catch {}
    }
  }

  // Step 2 (32ms — ~4 VSyncs later): Quietly park the already-100%-transparent HWNDs off-screen so zero stale magnifier ever remains in VRAM!
  snipperHideTimer = setTimeout(() => {
    snipperHideTimer = null;
    if (snipperActive || snipperStarting) return;
    const parkItems = [];
    for (const entry of residentSnippers.values()) {
      if (entry.win && !entry.win.isDestroyed() && entry.lastPhysBounds) {
        parkItems.push({ win: entry.win, physBounds: entry.lastPhysBounds });
      }
    }
    if (parkItems.length > 0) {
      screenDaemon.atomicParkSnippers(parkItems);
    }
  }, 32);
}

function recordSnipHistory(entry) {
  snipHistory.push({ ...entry, timestamp: Date.now() });
  if (snipHistory.length > 25) snipHistory.shift();
}

async function savePngBuffer(pngBuf, prefix = "Hcut", opts = {}) {
  if (!Buffer.isBuffer(pngBuf) || pngBuf.length === 0) return { ok: false, error: "empty-buffer" };
  const effQuality = normalizeQualityId(opts.quality || config.snip?.quality || "high");
  const encoded = encodeScreenshotForQuality(pngBuf, {
    quality: effQuality,
    height: opts.height || 0,
    nativeImage: electron.nativeImage
  });
  if (!encoded || !encoded.ok) {
    return { ok: false, error: encoded?.error || "encode-failed" };
  }

  const saveDir = getEffectiveSaveDir(config);
  const defaultPath = path.join(saveDir, buildCaptureFilename(prefix, encoded.ext));

  if (config.general?.quickSaveWithoutDialog) {
    fs.writeFileSync(defaultPath, encoded.buffer);
    return {
      ok: true,
      filePath: defaultPath,
      quickSaved: true,
      format: encoded.format,
      quality: encoded.quality,
      dpi: encoded.dpi,
      bytes: encoded.buffer.length
    };
  }

  const isUltraTall = (encoded.height || 0) > 16000;
  const filters = isUltraTall
    ? [{ name: "PNG 无损图像 (超高长图 · 300 DPI)", extensions: ["png"] }]
    : encoded.format === "jpg"
    ? [
        { name: "JPEG 图像 (300 DPI)", extensions: ["jpg", "jpeg"] },
        { name: "PNG 无损图像 (300 DPI)", extensions: ["png"] }
      ]
    : [
        { name: "PNG 无损图像 (原画质 · 300 DPI)", extensions: ["png"] },
        { name: "JPEG 图像 (300 DPI)", extensions: ["jpg", "jpeg"] }
      ];

  const res = await dialog.showSaveDialog({
    title: "保存截图 — Hcut",
    defaultPath,
    filters
  });
  if (!res.canceled && res.filePath) {
    let outPath = res.filePath;
    const extLower = path.extname(outPath).toLowerCase();
    let finalEnc = encoded;

    if (extLower === ".png" && encoded.format !== "png") {
      finalEnc = encodeScreenshotForQuality(pngBuf, {
        quality: effQuality,
        forceFormat: "png",
        height: opts.height || 0,
        nativeImage: electron.nativeImage
      });
    } else if ((extLower === ".jpg" || extLower === ".jpeg") && encoded.format !== "jpg") {
      finalEnc = encodeScreenshotForQuality(pngBuf, {
        quality: effQuality,
        forceFormat: "jpg",
        height: opts.height || 0,
        nativeImage: electron.nativeImage
      });
      if (!finalEnc.ok) {
        const reason =
          finalEnc.error === "jpeg-height-exceeded"
            ? `当前图像高度为 ${finalEnc.height} px，已超过 JPEG 16,000 px 编码上限。`
            : "当前环境无法完成 JPEG 编码。";
        const choice = await dialog.showMessageBox({
          type: "warning",
          title: "无法保存为 JPG — Hcut",
          message: `${reason}为避免文件扩展名与实际格式不符，是否改存为无损 300 DPI PNG？`,
          buttons: ["改存为 PNG (300 DPI)", "取消保存"],
          defaultId: 0,
          cancelId: 1
        });
        if (choice.response !== 0) {
          return { ok: false, canceled: true, error: finalEnc.error };
        }
        outPath = outPath.replace(/\.(jpe?g)$/i, ".png");
        finalEnc = encodeScreenshotForQuality(pngBuf, {
          quality: effQuality,
          forceFormat: "png",
          height: opts.height || 0,
          nativeImage: electron.nativeImage
        });
      }
    }

    if (!finalEnc || !finalEnc.ok) {
      return { ok: false, error: finalEnc?.error || "encode-failed" };
    }
    const finalExt = path.extname(outPath).toLowerCase();
    if ((finalExt === ".jpg" || finalExt === ".jpeg") && finalEnc.format !== "jpg") {
      return { ok: false, error: "format-extension-mismatch" };
    }
    if (finalExt === ".png" && finalEnc.format !== "png") {
      return { ok: false, error: "format-extension-mismatch" };
    }

    fs.writeFileSync(outPath, finalEnc.buffer);
    return {
      ok: true,
      filePath: outPath,
      quickSaved: false,
      format: finalEnc.format,
      quality: finalEnc.quality,
      dpi: finalEnc.dpi,
      bytes: finalEnc.buffer.length
    };
  }
  return { ok: false, canceled: true };
}

async function savePngDataUrl(dataUrl, prefix = "Hcut", opts = {}) {
  const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(dataUrl || "");
  if (!m) return { ok: false };
  return await savePngBuffer(Buffer.from(m[1], "base64"), prefix, opts);
}

/* =========================================================================
 * 3b. Long Screenshot (Scrolling Capture) Orchestrator & Safety Guards
 * ========================================================================= */
function isConfiguredGlobalHotkey(accel) {
  const target = String(accel || "").toLowerCase();
  return Object.values(hotkeyStatus).some((st) => st && String(st.active || "").toLowerCase() === target);
}

function registerScrollTempHotkeys() {
  unregisterScrollTempHotkeys();
  const bindings = [
    ["Return", () => { finalizeActiveScrollCapture().catch(() => {}); }],
    ["Escape", () => { cancelActiveScrollCapture().catch(() => {}); }]
  ];
  for (const [accel, fn] of bindings) {
    if (isConfiguredGlobalHotkey(accel)) continue;
    try {
      if (globalShortcut.register(accel, fn)) {
        registeredScrollTempKeys.add(accel);
      }
    } catch {}
  }
}

function unregisterScrollTempHotkeys() {
  if (registeredScrollTempKeys.size === 0) return;
  for (const accel of Array.from(registeredScrollTempKeys)) {
    try {
      globalShortcut.unregister(accel);
    } catch {}
  }
  registeredScrollTempKeys.clear();
}

async function clearAllScrollHoleRegions() {
  const tasks = [];
  for (const entry of residentSnippers.values()) {
    if (entry && entry.win && !entry.win.isDestroyed()) {
      tasks.push(screenDaemon.clearWindowRegion(entry.win).catch(() => {}));
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function stopWheelGovernorForSession(sess) {
  if (sess && sess.govPingTimer) {
    clearInterval(sess.govPingTimer);
    sess.govPingTimer = null;
  }
  if (sess) {
    sess.govWanted = false;
    sess.govRearming = false;
    sess.govActive = false;
    sess.govClamping = false;
  }
  if (!TEST_PORT) {
    return screenDaemon.stopWheelGovernor().catch(() => {});
  }
  return Promise.resolve();
}

async function armWheelGovernorForSession(sess, { isRearm = false } = {}) {
  if (
    !sess ||
    !sess.govWanted ||
    !sess.speedController ||
    sess.stopRequested ||
    sess.finalizeRequested ||
    scrollCaptureSession !== sess
  ) {
    return false;
  }
  const initRate = sess.speedController.currentRateDeltaPerSec;
  sess.lastPushedGovRate = initRate;
  const govRes = await screenDaemon
    .startWheelGovernor({
      targetX: sess.physRect.x + Math.floor(sess.physRect.w * 0.5),
      targetY: sess.physRect.y + Math.floor(sess.physRect.h * 0.5),
      ignorePid: process.pid,
      rateDeltaPerSec: initRate,
      panelRect: sess.panelPhysRect
    })
    .catch(() => null);

  if (scrollCaptureSession !== sess || sess.stopRequested || sess.finalizeRequested || !sess.govWanted) {
    if (govRes && govRes.ok && govRes.hookInstalled) {
      screenDaemon.stopWheelGovernor().catch(() => {});
    }
    return false;
  }

  if (govRes && govRes.ok && govRes.hookInstalled) {
    sess.govActive = true;
    // StartWheelGovernor resets native cumulative counters -> reset our local baseline in sync!
    sess.lastGovPassedAbs = 0;
    sess.lastGovPassedSigned = 0;
    if (!isRearm && typeof govRes.scrollLines === "number") {
      const refinedRate = sess.speedController.applySystemScrollLines(govRes.scrollLines);
      if (Math.abs(refinedRate - sess.lastPushedGovRate) / Math.max(1, sess.lastPushedGovRate) >= 0.05) {
        sess.lastPushedGovRate = refinedRate;
        screenDaemon.updateWheelGovernorRate(refinedRate);
      }
    }
    if (!sess.govPingTimer) {
      // Independent 500ms heartbeat keeps native 3500ms fail-open watchdog fed smoothly
      sess.govPingTimer = setInterval(() => {
        if (scrollCaptureSession === sess && sess.govActive && !sess.stopRequested && !sess.finalizeRequested) {
          screenDaemon.pingWheelGovernor();
        }
      }, 500);
    }
    return true;
  }
  return false;
}

function abortScrollCaptureSyncCleanup({ quitting = false } = {}) {
  unregisterScrollTempHotkeys();
  if (quitting || isQuitting || !screenDaemon.isRunning()) {
    if (scrollCaptureSession) {
      if (scrollCaptureSession.govPingTimer) {
        clearInterval(scrollCaptureSession.govPingTimer);
        scrollCaptureSession.govPingTimer = null;
      }
      scrollCaptureSession.stopRequested = true;
      scrollCaptureSession.holeActive = false;
      scrollCaptureSession.govWanted = false;
      scrollCaptureSession.govActive = false;
    }
    return;
  }
  if (scrollCaptureSession) {
    scrollCaptureSession.stopRequested = true;
    scrollCaptureSession.holeActive = false;
    stopWheelGovernorForSession(scrollCaptureSession);
  } else if (!TEST_PORT) {
    screenDaemon.stopWheelGovernor().catch(() => {});
  }
  for (const entry of residentSnippers.values()) {
    if (entry && entry.win && !entry.win.isDestroyed()) {
      screenDaemon.clearWindowRegion(entry.win).catch(() => {});
    }
  }
}

async function cleanupScrollNativeResources({ restoreSnipperInteractive = false } = {}) {
  unregisterScrollTempHotkeys();
  const sess = scrollCaptureSession;
  const targetWin = sess ? sess.snipperWin : null;
  if (sess) {
    sess.holeActive = false;
    sess.clickThroughActive = false;
  }
  await stopWheelGovernorForSession(sess);
  await clearAllScrollHoleRegions();
  if (restoreSnipperInteractive && targetWin && !targetWin.isDestroyed()) {
    try {
      targetWin.setIgnoreMouseEvents(false);
    } catch {}
  }
}

async function abortScrollCaptureInternal() {
  const sess = scrollCaptureSession;
  scrollCaptureSession = null;
  if (sess) {
    sess.stopRequested = true;
    await stopWheelGovernorForSession(sess);
    if (sess.loopPromise) {
      await Promise.race([sess.loopPromise.catch(() => {}), new Promise((r) => setTimeout(r, 320))]);
    }
  }
  await cleanupScrollNativeResources({ restoreSnipperInteractive: false });
}

function serializeScrollSessionState(sess, includePreview = false) {
  if (!sess) return null;
  const totalHeight = sess.finalized ? sess.finalized.height : sess.stitcher.getPreviewHeight();
  const ctrlState = sess.speedController ? sess.speedController.getState() : null;
  const out = {
    sessionId: sess.id,
    snipSessionId: sess.snipSessionId,
    displayId: sess.displayId,
    scaleFactor: sess.scaleFactor || 1,
    status: sess.status,
    mode: "manual",
    lockedDirection: sess.stitcher.lockedDirection || null,
    width: sess.physRect.w,
    frameHeight: sess.physRect.h,
    totalHeight,
    frameCount: sess.stitcher.frameCount,
    acceptedSteps: sess.stitcher.acceptedScrollSteps,
    stickyTop: sess.stitcher.stickyTop,
    stickyBottom: sess.stitcher.stickyBottom,
    reachedEnd: Boolean(sess.reachedEnd),
    reachedMaxHeight: Boolean(sess.stitcher.reachedMaxHeight),
    fastScrollWarning: Boolean(sess.fastScrollWarning),
    reverseScrollWarning: Boolean(sess.reverseScrollWarning),
    lostOverlap: Boolean(sess.stitcher.lostOverlap),
    reanchorReady: Boolean(sess.reanchorReady),
    reanchorOffsetPx: Number(sess.reanchorOffsetPx || 0),
    speedGovernor: {
      enabled: !TEST_PORT,
      active: Boolean(sess.govActive),
      clamping: Boolean(sess.govClamping),
      rateDeltaPerSec: ctrlState ? ctrlState.rateDeltaPerSec : 0,
      estimatedGainPxPerNotch: ctrlState ? ctrlState.estimatedGainPxPerNotch : 0,
      droppedCount: Number(sess.govDroppedCount || 0)
    },
    holeActive: Boolean(sess.holeActive),
    clickThroughActive: Boolean(sess.clickThroughActive),
    tempShortcutsRegistered: registeredScrollTempKeys.size > 0,
    tallSaveRecommended: totalHeight > 12000,
    finalized: sess.finalized
      ? {
          width: sess.finalized.width,
          height: sess.finalized.height,
          lockedDirection: sess.finalized.lockedDirection || sess.stitcher.lockedDirection || "down",
          filePath: sess.finalized.pngFilePath,
          previewFileUrl: sess.finalized.previewFileUrl,
          byteLength: sess.finalized.pngBuffer ? sess.finalized.pngBuffer.length : 0
        }
      : null
  };
  if (includePreview && sess.latestPreviewDataUrl) {
    out.previewDataUrl = sess.latestPreviewDataUrl;
  }
  return out;
}

function sendScrollProgressToRenderer(sess, includePreview = true) {
  if (!sess || !sess.snipperWin || sess.snipperWin.isDestroyed()) return;
  try {
    sess.snipperWin.webContents.send("snipper-scroll-progress", {
      state: serializeScrollSessionState(sess, includePreview)
    });
  } catch {}
}

async function captureRectFrameBgra(sess) {
  if (!sess || sess.stopRequested) return null;
  const slotPath = (sess.slotToggle++ & 1) === 0 ? sess.bmpSlotA : sess.bmpSlotB;
  const res = await screenDaemon.capturePhysicalRect(sess.physRect, slotPath);
  if (!res || !res.ok || !res.path) return null;

  if (typeof res.hwWheelSeq === "number") {
    if (sess.baselineHwWheelSeq === null) {
      sess.baselineHwWheelSeq = res.hwWheelSeq;
      sess.lastSeenHwWheelSeq = res.hwWheelSeq;
    } else if (res.hwWheelSeq > sess.lastSeenHwWheelSeq) {
      sess.lastSeenHwWheelSeq = res.hwWheelSeq;
      const d = Number(res.lastHwWheelDelta || 0);
      if (d !== 0) {
        // Win32 negative wheelDelta = user rolled wheel toward user (scrolling page DOWN); positive = scrolling page UP
        sess.lastHwWheelDir = d < 0 ? "down" : "up";
        sess.lastHwWheelAt = Date.now();
      }
    }
  }

  // Strictly separated governor pass-through / drop counters (never conflated with RawInput hwWheelSeq!)
  if (typeof res.govActive === "boolean") {
    sess.govActive = res.govActive;
    sess.govClamping = Boolean(res.govClamping);
    const passedAbs = Number(res.govPassedAbs || 0);
    const passedSigned = Number(res.govPassedSigned || 0);
    if (passedAbs >= sess.lastGovPassedAbs) {
      sess.pendingStepPassedAbs += passedAbs - sess.lastGovPassedAbs;
      sess.pendingStepPassedSigned += passedSigned - sess.lastGovPassedSigned;
    }
    sess.lastGovPassedAbs = passedAbs;
    sess.lastGovPassedSigned = passedSigned;
    sess.govDroppedCount = Number(res.govDroppedCount || 0);

    // Self-heal if native watchdog transiently unhooked mid-session (1s cooldown)
    if (
      sess.govWanted &&
      res.govActive === false &&
      !sess.stopRequested &&
      !sess.finalizeRequested &&
      !sess.govRearming
    ) {
      const now = Date.now();
      if (now - (sess.lastGovRearmAt || 0) >= 1000) {
        sess.lastGovRearmAt = now;
        sess.govRearming = true;
        armWheelGovernorForSession(sess, { isRearm: true })
          .catch(() => false)
          .finally(() => {
            sess.govRearming = false;
          });
      }
    }
  }

  const pixelBytes = sess.physRect.w * sess.physRect.h * 4;
  const headerOffset = typeof res.headerOffset === "number" ? res.headerOffset : 64;
  try {
    const buf = Buffer.allocUnsafe(pixelBytes);
    const fd = fs.openSync(res.path, "r");
    try {
      const bytesRead = fs.readSync(fd, buf, 0, pixelBytes, headerOffset);
      if (bytesRead < pixelBytes) return null;
    } finally {
      fs.closeSync(fd);
    }
    return buf;
  } catch {
    return null;
  }
}

/**
 * Pure User-Scrolled Single-Direction Capture Loop:
 * - Never auto-scrolls or moves user cursor.
 * - Samples at ~30 FPS (every ~32ms) so fast multi-notch wheel / trackpad / scrollbar drags never lose overlap.
 * - Uses two-speed commit threshold:
 *   1) While actively moving (motionMad > 1.35): commits overlap checkpoints whenever dy >= 24% of bodyH;
 *   2) As soon as scrolling pauses/settles (motionMad <= 1.35): flushes exact resting tail down to >= 2px.
 * - Strictly enforces one-way direction ratchet (rejecting & warning on reverse scroll).
 */
async function runScrollCaptureLoop(sess) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let prevProbeBgra = sess.lastAcceptedBgra;
  let lastThumbAt = 0;
  let pendingThumbRefresh = false;
  let lastIterTs = performance.now();
  let lastMotionAt = Date.now();

  try {
    while (!sess.stopRequested && !sess.finalizeRequested && scrollCaptureSession === sess) {
      await sleep(32);
      if (sess.stopRequested || sess.finalizeRequested) break;

      const iterStartTs = performance.now();
      const iterPeriodMs = iterStartTs - lastIterTs;
      lastIterTs = iterStartTs;
      if (sess.speedController && iterPeriodMs > 10 && iterPeriodMs < 600) {
        const nextR = sess.speedController.recordLoopDuration(iterPeriodMs);
        if (sess.govActive && Math.abs(nextR - sess.lastPushedGovRate) / Math.max(1, sess.lastPushedGovRate) >= 0.08) {
          sess.lastPushedGovRate = nextR;
          screenDaemon.updateWheelGovernorRate(nextR);
        }
      }

      const prevGovClamping = sess.govClamping;
      const probeBuf = await captureRectFrameBgra(sess);
      if (!probeBuf || sess.stopRequested || sess.finalizeRequested) continue;

      if (sess.govClamping !== prevGovClamping) {
        sendScrollProgressToRenderer(sess, false);
      }

      const activeWheelDir =
        sess.lastHwWheelDir && Date.now() - (sess.lastHwWheelAt || 0) <= 360
          ? sess.lastHwWheelDir
          : null;

      // Instant reverse-wheel feedback ONLY during normal recording (never while user rolls back to recover lostOverlap!)
      if (
        sess.stitcher.lockedDirection &&
        activeWheelDir &&
        activeWheelDir !== sess.stitcher.lockedDirection &&
        !sess.reverseScrollWarning &&
        !sess.fastScrollWarning &&
        !sess.stitcher.lostOverlap &&
        !sess.stitcher.reanchorState
      ) {
        sess.reverseScrollWarning = true;
        sess.fastScrollWarning = false;
        sendScrollProgressToRenderer(sess, false);
      }

      const motionMad = prevProbeBgra
        ? computeFrameMad(prevProbeBgra, probeBuf, sess.physRect.w, sess.physRect.h, { pixelFormat: "bgra" })
        : 0;
      prevProbeBgra = probeBuf;
      const isMoving = motionMad > 1.35;
      if (isMoving) lastMotionAt = Date.now();

      const inRecoveryState = Boolean(
        sess.stitcher.lostOverlap || sess.stitcher.reanchorState || sess.fastScrollWarning
      );

      const refBuf = sess.lastAcceptedBgra;
      const frontierMad = refBuf
        ? computeFrameMad(refBuf, probeBuf, sess.physRect.w, sess.physRect.h, { pixelFormat: "bgra" })
        : 999;

      if (!inRecoveryState && frontierMad < 1.22) {
        // Discard stale bottom-of-page / idle wheel ticks so they never skew a later gain segment
        if (!isMoving && Date.now() - lastMotionAt > 360 && sess.pendingStepPassedAbs > 0) {
          sess.pendingStepPassedAbs = 0;
          sess.pendingStepPassedSigned = 0;
          if (sess.speedController) sess.speedController.resetSegment();
        }
        if (!isMoving && pendingThumbRefresh) {
          const now = Date.now();
          const canvasPixels = sess.physRect.w * sess.stitcher.getPreviewHeight();
          if (canvasPixels <= 1_800_000 || now - lastThumbAt >= 160) {
            const thumb = sess.stitcher.getPreviewThumbnail({
              maxWidth: 140,
              maxHeight: 340,
              compressionLevel: 1
            });
            if (thumb) sess.latestPreviewDataUrl = thumb.dataUrl;
            pendingThumbRefresh = false;
            lastThumbAt = now;
            sendScrollProgressToRenderer(sess, true);
          }
        }
        continue;
      }

      if (inRecoveryState && !isMoving && sess.lastProcessedProbeBgra) {
        const sameProbeMad = computeFrameMad(sess.lastProcessedProbeBgra, probeBuf, sess.physRect.w, sess.physRect.h, {
          pixelFormat: "bgra"
        });
        if (sameProbeMad < 1.15) {
          continue;
        }
      }

      const bodyEst = Math.max(
        48,
        sess.physRect.h - sess.stitcher.stickyTop - sess.stitcher.stickyBottom
      );
      const minStepDy = isMoving && !inRecoveryState ? Math.max(16, Math.round(bodyEst * 0.24)) : 2;

      const prevReverse = sess.reverseScrollWarning;
      const prevFast = sess.fastScrollWarning;
      const prevReanchorReady = sess.reanchorReady;
      const prevLostOverlap = Boolean(sess.stitcher.lostOverlap);

      sess.lastProcessedProbeBgra = probeBuf;
      const pushRes = sess.stitcher.pushFrame(probeBuf, {
        pixelFormat: "bgra",
        hwWheelDirection: activeWheelDir,
        minStepDy
      });

      if (pushRes.pendingSmallStep) {
        continue;
      }

      // Pair accumulated passed wheel deltas with this finalized pushFrame observation
      const stepPassedAbs = sess.pendingStepPassedAbs;
      const stepPassedSigned = sess.pendingStepPassedSigned;
      sess.pendingStepPassedAbs = 0;
      sess.pendingStepPassedSigned = 0;
      if (sess.speedController) {
        const nextBodyH = Math.max(
          48,
          sess.physRect.h - (sess.stitcher.stickyTop || 0) - (sess.stitcher.stickyBottom || 0)
        );
        const obs = sess.speedController.onStitchObservation({
          accepted: Boolean(pushRes.accepted),
          dy: Number(pushRes.dy || 0),
          bodyHeight: nextBodyH,
          lockedDirection: sess.stitcher.lockedDirection,
          passedDeltaSigned: stepPassedSigned,
          passedDeltaAbs: stepPassedAbs,
          reachedEnd: Boolean(pushRes.reachedEnd),
          fastScrollWarning: Boolean(pushRes.fastScrollWarning),
          reverseScrollWarning: Boolean(pushRes.reverseScrollWarning),
          inPlaceChange: Boolean(pushRes.inPlaceChange)
        });
        if (sess.govActive && Math.abs(obs.rateDeltaPerSec - sess.lastPushedGovRate) / Math.max(1, sess.lastPushedGovRate) >= 0.05) {
          sess.lastPushedGovRate = obs.rateDeltaPerSec;
          screenDaemon.updateWheelGovernorRate(obs.rateDeltaPerSec);
        }
      }

      sess.reverseScrollWarning = Boolean(pushRes.reverseScrollWarning);
      sess.fastScrollWarning = Boolean(pushRes.fastScrollWarning);
      sess.reanchorReady = Boolean(pushRes.reanchorReady);
      sess.reanchorOffsetPx = Number(pushRes.reanchorOffsetPx || 0);

      if (pushRes.accepted) {
        sess.lastAcceptedBgra = probeBuf;
        sess.reachedEnd = Boolean(pushRes.reachedEnd);
        sess.status = sess.reachedEnd ? "reached-end" : "recording";

        const now = Date.now();
        const canvasPixels = sess.physRect.w * sess.stitcher.getPreviewHeight();
        const isLargeCanvas = canvasPixels > 1_800_000;
        const thumbIntervalMs = isLargeCanvas ? 240 : 95;
        if ((!isMoving && (!isLargeCanvas || now - lastThumbAt >= 160)) || now - lastThumbAt >= thumbIntervalMs) {
          const thumb = sess.stitcher.getPreviewThumbnail({
            maxWidth: 140,
            maxHeight: 340,
            compressionLevel: 1
          });
          if (thumb) sess.latestPreviewDataUrl = thumb.dataUrl;
          lastThumbAt = now;
          pendingThumbRefresh = false;
          sendScrollProgressToRenderer(sess, true);
        } else {
          pendingThumbRefresh = true;
          sendScrollProgressToRenderer(sess, false);
        }
      } else if (
        sess.reverseScrollWarning !== prevReverse ||
        sess.fastScrollWarning !== prevFast ||
        sess.reanchorReady !== prevReanchorReady ||
        Boolean(sess.stitcher.lostOverlap) !== prevLostOverlap ||
        pushRes.reachedEnd
      ) {
        if (pushRes.reachedEnd) {
          sess.reachedEnd = true;
          sess.status = "reached-end";
        }
        sendScrollProgressToRenderer(sess, false);
      }
    }
  } catch {
    if (scrollCaptureSession === sess && !sess.finalizeRequested) {
      await cleanupScrollNativeResources({ restoreSnipperInteractive: false });
    }
  }
}

async function startScrollCaptureSession(payload) {
  if (scrollCaptureSession) {
    await abortScrollCaptureInternal();
  }
  const physRect = payload?.physRect;
  if (!physRect || physRect.w < 40 || physRect.h < 40) {
    return { ok: false, error: "选区尺寸过小" };
  }

  const dispEntry =
    residentSnippers.get(payload.displayId) ||
    Array.from(residentSnippers.values()).find((e) => e.win && !e.win.isDestroyed());
  if (!dispEntry || !dispEntry.win || dispEntry.win.isDestroyed()) {
    return { ok: false, error: "截屏层窗口不可用" };
  }

  fs.mkdirSync(SNAP_DIR, { recursive: true });
  const sess = {
    id: `scroll_${Date.now()}`,
    snipSessionId: payload.sessionId || activeSessionId,
    displayId: payload.displayId,
    displayBounds: payload.displayBounds || null,
    scaleFactor: payload.scaleFactor || 1,
    rect: payload.rect,
    physRect: {
      x: Math.round(physRect.x),
      y: Math.round(physRect.y),
      w: Math.round(physRect.w),
      h: Math.round(physRect.h)
    },
    snipperWin: dispEntry.win,
    bmpSlotA: path.join(SNAP_DIR, "scroll_rect_a.bmp"),
    bmpSlotB: path.join(SNAP_DIR, "scroll_rect_b.bmp"),
    slotToggle: 0,
    stitcher: new ScrollStitcher({
      width: Math.round(physRect.w),
      frameHeight: Math.round(physRect.h),
      pixelFormat: "bgra"
    }),
    speedController: new ScrollSpeedController({
      frameHeight: Math.round(physRect.h),
      scaleFactor: payload.scaleFactor || 1
    }),
    govWanted: !TEST_PORT,
    govRearming: false,
    lastGovRearmAt: 0,
    govActive: false,
    govClamping: false,
    govDroppedCount: 0,
    lastGovPassedAbs: 0,
    lastGovPassedSigned: 0,
    pendingStepPassedAbs: 0,
    pendingStepPassedSigned: 0,
    lastPushedGovRate: 720,
    govPingTimer: null,
    panelPhysRect: payload.panelPhysRect || null,
    status: "recording",
    mode: "manual",
    baselineHwWheelSeq: null,
    lastSeenHwWheelSeq: null,
    lastHwWheelDir: null,
    lastHwWheelAt: 0,
    holeActive: true,
    clickThroughActive: true,
    stopRequested: false,
    finalizeRequested: false,
    fastScrollWarning: false,
    reverseScrollWarning: false,
    reanchorReady: false,
    reanchorOffsetPx: 0,
    reachedEnd: false,
    lastAcceptedBgra: null,
    lastProcessedProbeBgra: null,
    latestPreviewDataUrl: "",
    finalized: null,
    loopPromise: null
  };

  scrollCaptureSession = sess;

  // Park non-target display Snippers on multi-monitor setups so secondary monitors are immediately unfrozen & live during scrolling!
  const otherParkItems = [];
  for (const entry of residentSnippers.values()) {
    if (!entry || entry === dispEntry || !entry.win || entry.win.isDestroyed()) continue;
    try {
      entry.win.setIgnoreMouseEvents(true);
    } catch {}
    if (entry.lastPhysBounds) {
      otherParkItems.push({ win: entry.win, physBounds: entry.lastPhysBounds });
    } else {
      try {
        entry.win.hide();
      } catch {}
    }
  }
  if (otherParkItems.length > 0) {
    screenDaemon.atomicParkSnippers(otherParkItems);
  }

  try {
    // 1. Enable zero-flicker DirectComposition click-through & wheel-through (forwarded hover keeps #scroll-panel clickable!)
    await clearAllScrollHoleRegions();
    try {
      dispEntry.win.setIgnoreMouseEvents(true, { forward: true });
    } catch {}

    // 2. Flush DWM twice so transparent DirectComposition frame is guaranteed presented before capturing Frame 0
    await screenDaemon.dwmFlush();
    await new Promise((r) => setTimeout(r, 18));
    await screenDaemon.dwmFlush();
    const ws = await screenDaemon.queryHardwareWheelState();
    if (ws && ws.ok && typeof ws.hwWheelSeq === "number") {
      sess.baselineHwWheelSeq = ws.hwWheelSeq;
      sess.lastSeenHwWheelSeq = ws.hwWheelSeq;
    }

    const frame0 = await captureRectFrameBgra(sess);
    if (!frame0) {
      scrollCaptureSession = null;
      await cleanupScrollNativeResources({ restoreSnipperInteractive: true });
      return { ok: false, error: "首帧采集失败" };
    }

    sess.stitcher.pushFrame(frame0, { pixelFormat: "bgra" });
    sess.lastAcceptedBgra = frame0;
    sess.lastProcessedProbeBgra = frame0;
    const thumb0 = sess.stitcher.getPreviewThumbnail({ maxWidth: 140, maxHeight: 340, compressionLevel: 1 });
    if (thumb0) sess.latestPreviewDataUrl = thumb0.dataUrl;

    // 2.5 Start scoped WH_MOUSE_LL pure pass-through / drop-excess scroll governor ONLY after Frame 0 succeeds
    // (explicitly disabled under --test-port so automated E2E never touches the developer's OS mouse hook!)
    sess.govWanted = !TEST_PORT && Boolean(sess.speedController);
    if (sess.govWanted) {
      await armWheelGovernorForSession(sess, { isRearm: false });
    }

    // 3. Register temporary global Enter (Finish) & Escape (Cancel) shortcuts while user scrolls underlying app
    registerScrollTempHotkeys();

    // 4. Launch continuous ~30 FPS manual scroll stitching loop
    sess.loopPromise = runScrollCaptureLoop(sess);
    lastScrollSessionSummary = serializeScrollSessionState(sess, false);
    return { ok: true, state: serializeScrollSessionState(sess, true) };
  } catch (err) {
    scrollCaptureSession = null;
    await cleanupScrollNativeResources({ restoreSnipperInteractive: true });
    return { ok: false, error: err.message };
  }
}

async function forceReanchorActiveScrollCapture() {
  const sess = scrollCaptureSession;
  if (!sess || sess.finalized || sess.stopRequested || sess.finalizeRequested) {
    return { ok: false, error: "no-active-scroll-session" };
  }
  const freshBuf = await captureRectFrameBgra(sess);
  if (!freshBuf) {
    return { ok: false, error: "capture-failed" };
  }
  const res = sess.stitcher.forceReanchorHere(freshBuf, { pixelFormat: "bgra" });
  sess.lastAcceptedBgra = freshBuf;
  sess.lastProcessedProbeBgra = freshBuf;
  sess.fastScrollWarning = false;
  sess.reverseScrollWarning = false;
  sess.reanchorReady = false;
  sess.reanchorOffsetPx = 0;
  sess.reachedEnd = Boolean(res.reachedEnd);
  sess.status = sess.reachedEnd ? "reached-end" : "recording";
  sess.pendingStepPassedAbs = 0;
  sess.pendingStepPassedSigned = 0;
  if (sess.speedController) sess.speedController.resetSegment();

  const thumb = sess.stitcher.getPreviewThumbnail({ maxWidth: 140, maxHeight: 340, compressionLevel: 1 });
  if (thumb) sess.latestPreviewDataUrl = thumb.dataUrl;
  sendScrollProgressToRenderer(sess, true);
  return { ok: true, state: serializeScrollSessionState(sess, true) };
}

async function finalizeActiveScrollCapture() {
  const sess = scrollCaptureSession;
  if (!sess) return { ok: false, error: "no-active-scroll-session" };
  if (sess.finalized) {
    return { ok: true, state: serializeScrollSessionState(sess, true) };
  }
  if (sess.finalizingPromise) {
    return await sess.finalizingPromise;
  }

  sess.finalizingPromise = (async () => {
    sess.finalizeRequested = true;
    // Unhook wheel governor FIRST before tail-probe or cleanup (strict fail-open guarantee)
    await stopWheelGovernorForSession(sess);
    if (sess.loopPromise) {
      await Promise.race([sess.loopPromise.catch(() => {}), new Promise((r) => setTimeout(r, 420))]);
    }

    // Capture one final resting frame check in case user scrolled a few pixels right before pressing Enter
    try {
      if (!sess.stitcher.lostOverlap) {
        const tailProbe = await captureRectFrameBgra(sess);
        if (tailProbe && sess.lastAcceptedBgra) {
          const tailMad = computeFrameMad(sess.lastAcceptedBgra, tailProbe, sess.physRect.w, sess.physRect.h, {
            pixelFormat: "bgra"
          });
          if (tailMad >= 1.25) {
            sess.stitcher.pushFrame(tailProbe, { pixelFormat: "bgra", minStepDy: 1 });
          }
        }
      }
    } catch {}

    // Release temporary global shortcuts & restore interactive mouse events on Snipper for the Trim & Crop Preview editor!
    await cleanupScrollNativeResources({ restoreSnipperInteractive: true });

    const fin = sess.stitcher.finalize({ encodePng: true, compressionLevel: 3 });
    fs.mkdirSync(SNAP_DIR, { recursive: true });
    const ts = Date.now();
    const pngFilePath = path.join(SNAP_DIR, `hcut_long_${ts}.png`);
    fs.writeFileSync(pngFilePath, fin.pngBuffer);
    const previewFileUrl = `${pathToFileURL(pngFilePath).href}?t=${ts}`;

    const finalThumb = sess.stitcher.getPreviewThumbnail({ maxWidth: 160, maxHeight: 420 });
    if (finalThumb) sess.latestPreviewDataUrl = finalThumb.dataUrl;

    sess.finalized = {
      ...fin,
      pngFilePath,
      previewFileUrl
    };
    sess.status = "ready";
    const stateWithPreview = serializeScrollSessionState(sess, true);
    lastScrollSessionSummary = serializeScrollSessionState(sess, false);

    if (sess.snipperWin && !sess.snipperWin.isDestroyed()) {
      try {
        sess.snipperWin.setIgnoreMouseEvents(false);
        app.focus({ steal: true });
        sess.snipperWin.focus();
        sess.snipperWin.webContents.send("snipper-scroll-finalized", { state: stateWithPreview });
      } catch {}
    }

    return { ok: true, state: stateWithPreview };
  })();

  try {
    return await sess.finalizingPromise;
  } finally {
    sess.finalizingPromise = null;
  }
}

async function cancelActiveScrollCapture() {
  await abortScrollCaptureInternal();
  if (snipperSessionStack.length > 0) {
    const targetLayer = snipperSessionStack.length;
    await popNestedSnipSession({ toastMsg: `已取消长截图 · 已返回第 ${targetLayer} 层`, resumeFromPark: true });
    return { ok: true, poppedToLayer: targetLayer };
  }
  hideSnipperSession();
  if (restoreStudioOnCancel) {
    restoreStudioOnCancel = false;
    setTimeout(() => showStudioWindow(), 35);
  }
  return { ok: true };
}

async function deliverActiveScrollCapture(action = "copy", cropOpts = {}) {
  const sess = scrollCaptureSession;
  if (!sess) return { ok: false, error: "no-active-scroll-session" };
  if (!sess.finalized) {
    await finalizeActiveScrollCapture();
  }
  await cleanupScrollNativeResources({ restoreSnipperInteractive: false });

  const fin = sess.finalized;
  if (!fin || !fin.pngBuffer || !fin.rgba) {
    scrollCaptureSession = null;
    hideSnipperSession();
    return { ok: false, error: "finalize-failed" };
  }

  let outWidth = fin.width;
  let outHeight = fin.height;
  let outPngBuffer = fin.pngBuffer;
  let outFilePath = fin.pngFilePath;
  let appliedCropTop = 0;
  let appliedCropBottom = fin.height;

  const hasCropTop = cropOpts && typeof cropOpts.cropTop === "number" && Number.isFinite(cropOpts.cropTop);
  const hasCropBottom = cropOpts && typeof cropOpts.cropBottom === "number" && Number.isFinite(cropOpts.cropBottom);
  if (hasCropTop || hasCropBottom) {
    const reqTop = hasCropTop ? Math.round(cropOpts.cropTop) : 0;
    const reqBot = hasCropBottom ? Math.round(cropOpts.cropBottom) : fin.height;
    if (reqTop > 0 || reqBot < fin.height) {
      const cropped = cropRgbaRows(fin.rgba, fin.width, fin.height, reqTop, reqBot, {
        encodePng: true,
        compressionLevel: 3
      });
      outWidth = cropped.width;
      outHeight = cropped.height;
      outPngBuffer = cropped.pngBuffer;
      appliedCropTop = cropped.cropTop;
      appliedCropBottom = cropped.cropBottom;
      outFilePath = path.join(SNAP_DIR, `hcut_long_trim_${Date.now()}.png`);
      fs.writeFileSync(outFilePath, outPngBuffer);
    }
  }

  const sf = sess.scaleFactor || 1;
  const dipFullW = Math.max(24, Math.round(outWidth / sf));
  const dipFullH = Math.max(24, Math.round(outHeight / sf));
  const screenX = (sess.displayBounds?.x || 0) + Math.round(sess.rect.x);
  const screenY = (sess.displayBounds?.y || 0) + Math.round(sess.rect.y);
  const fileUrl = `${pathToFileURL(outFilePath).href}?t=${Date.now()}`;
  const inlineDataUrl =
    outHeight <= 8192 && outPngBuffer.length <= 6 * 1024 * 1024
      ? `data:image/png;base64,${outPngBuffer.toString("base64")}`
      : null;

  recordSnipHistory({
    displayId: sess.displayId,
    displayBounds: sess.displayBounds,
    scaleFactor: sf,
    rect: { x: sess.rect.x, y: sess.rect.y, w: dipFullW, h: dipFullH },
    physRect: null,
    screenX,
    screenY,
    dataUrl: inlineDataUrl || fileUrl,
    imageFilePath: outFilePath,
    isLongImage: true
  });

  const hasParentLayer = snipperSessionStack.length > 0;
  const parentLayer = snipperSessionStack.length;
  scrollCaptureSession = null;
  const effQuality = normalizeQualityId(cropOpts?.quality || config.snip?.quality || "high");
  const meta = {
    width: outWidth,
    height: outHeight,
    cropTop: appliedCropTop,
    cropBottom: appliedCropBottom,
    sourceFilePath: outFilePath,
    quality: effQuality,
    dpi: 300
  };

  if (action === "copy") {
    // Clipboard always keeps 100% lossless original pixels (so pasting & F2 OCR never degrade)
    const losslessPng = ensurePngDpi(outPngBuffer, 300) || outPngBuffer;
    const copied = await writeClipboardPngBuffer(losslessPng);
    if (hasParentLayer) {
      await popNestedSnipSession({
        toastMsg: copied
          ? `已复制长截图 (${outWidth}×${outHeight}) · 已返回第 ${parentLayer} 层`
          : `复制长截图失败 · 已返回第 ${parentLayer} 层`,
        resumeFromPark: true
      });
      return { ...meta, ok: copied, format: "png", bytes: losslessPng.length, poppedToLayer: parentLayer };
    }
    restoreStudioOnCancel = false;
    hideSnipperSession();
    return { ...meta, ok: copied, format: "png", bytes: losslessPng.length };
  }

  if (action === "save") {
    if (hasParentLayer) {
      if (!config.general?.quickSaveWithoutDialog) suspendSnippersForExternalUi();
      const saveRes = await savePngBuffer(outPngBuffer, "Hcut_Long", { quality: effQuality, height: outHeight });
      await popNestedSnipSession({
        toastMsg: saveRes?.ok ? `已保存长截图 · 已返回第 ${parentLayer} 层` : `已返回第 ${parentLayer} 层`,
        resumeFromPark: true
      });
      return { ...meta, ...saveRes, poppedToLayer: parentLayer };
    }
    restoreStudioOnCancel = false;
    hideSnipperSession();
    const saveRes = await savePngBuffer(outPngBuffer, "Hcut_Long", { quality: effQuality, height: outHeight });
    return { ...meta, ...saveRes };
  }

  if (action === "pin") {
    if (!hasParentLayer) {
      restoreStudioOnCancel = false;
      hideSnipperSession();
    }
    createPinWindow({
      kind: "image",
      imageDataUrl: inlineDataUrl,
      imageSrc: fileUrl,
      imageFilePath: outFilePath,
      x: screenX,
      y: screenY,
      width: dipFullW,
      height: dipFullH,
      fullImageWidth: dipFullW,
      fullImageHeight: dipFullH,
      naturalWidth: outWidth,
      naturalHeight: outHeight,
      scaleFactor: sf,
      isLongImage: true,
      isScrollableLongPin: true,
      exactOrigin: false,
      autoOcr: false
    });
    if (hasParentLayer) {
      await popNestedSnipSession({ toastMsg: `已贴出长截图 · 已返回第 ${parentLayer} 层`, resumeFromPark: true });
      return { ok: true, ...meta, poppedToLayer: parentLayer };
    }
    return { ok: true, ...meta };
  }

  if (action === "ocr") {
    if (hasParentLayer) {
      suspendSnippersForExternalUi();
      await popNestedSnipSession({ toastMsg: "", keepParked: true });
      snipperSuspendedForStudio = true;
    } else {
      restoreStudioOnCancel = false;
      hideSnipperSession();
    }
    sendStudioPayload({
      mode: "image-ocr",
      imageDataUrl: inlineDataUrl,
      imageFilePath: outFilePath
    });
    return { ok: true, ...meta };
  }

  restoreStudioOnCancel = false;
  hideSnipperSession();
  return { ok: true, ...meta };
}

/* =========================================================================
 * 4. Floating Pinned Windows ("Paster" — F3 / Shift+F3)
 * ========================================================================= */
const PIN_PAD = 12;

function getPinRecordByWebContents(wc) {
  for (const rec of pinWindows.values()) {
    if (rec.win && !rec.win.isDestroyed() && rec.win.webContents === wc) {
      return rec;
    }
  }
  return null;
}

function getPinRecordByHwnd(hwndStr) {
  const key = String(hwndStr || "");
  if (!key) return null;
  for (const rec of pinWindows.values()) {
    if (rec.hwndStr === key && rec.win && !rec.win.isDestroyed()) {
      return rec;
    }
  }
  return null;
}

function ensurePinProxyFilePath(rec) {
  if (!rec || rec.payload?.kind !== "image") return null;
  try {
    if (rec.payload.imageFilePath && fs.existsSync(rec.payload.imageFilePath)) {
      return rec.payload.imageFilePath;
    }
    if (rec.proxyTempFile && fs.existsSync(rec.proxyTempFile)) {
      return rec.proxyTempFile;
    }
    const dataUrl = rec.payload.imageDataUrl || "";
    const m = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/i.exec(dataUrl);
    if (!m) return null;
    const rawExt = m[1].toLowerCase();
    // GDI+ handles PNG/JPEG/BMP/GIF directly; skip unsupported formats (e.g. webp/avif) so fallback kicks in cleanly
    if (!["png", "jpeg", "jpg", "bmp", "gif", "tiff"].includes(rawExt)) return null;
    const ext = rawExt === "jpeg" ? "jpg" : rawExt;
    fs.mkdirSync(SNAP_DIR, { recursive: true });
    const outPath = path.join(SNAP_DIR, `pin_proxy_${rec.id}.${ext}`);
    fs.writeFileSync(outPath, Buffer.from(m[2], "base64"));
    rec.proxyTempFile = outPath;
    return outPath;
  } catch {
    return null;
  }
}

function cleanupPinProxyArtifacts(rec) {
  if (!rec) return;
  if (rec.proxyCommitTimer) {
    clearTimeout(rec.proxyCommitTimer);
    rec.proxyCommitTimer = null;
  }
  rec.proxyActive = false;
  if (rec.hwndStr) {
    screenDaemon.cancelPinProxyByHwnd(rec.hwndStr, { restoreOnScreen: false, disposeBmp: true });
  }
  if (rec.proxyTempFile) {
    try {
      if (fs.existsSync(rec.proxyTempFile)) fs.unlinkSync(rec.proxyTempFile);
    } catch {}
    rec.proxyTempFile = null;
  }
}

function setPinExactBounds(rec, x, y, totalW, totalH) {
  const win = rec.win;
  if (!win || win.isDestroyed()) return;
  const w = Math.max(40, Math.round(totalW));
  const h = Math.max(40, Math.round(totalH));
  rec.winW = w;
  rec.winH = h;
  rec.pinZoomCenterDip = null;
  try {
    // NEVER toggle win.setResizable(true/false) — that flips WS_THICKFRAME + SWP_FRAMECHANGED twice per resize
    // and causes DWM frame flicker on transparent WS_POPUP windows. Frameless Windows HWNDs accept setBounds directly.
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h });
  } catch {}
}

function createPinWindow(payload) {
  const id = `pin_${nextPinId++}`;
  const rawImgW = Math.max(12, Math.round(payload.width || 280));
  const rawImgH = Math.max(12, Math.round(payload.height || 180));

  let disp = null;
  try {
    const sampleW = Number.isFinite(payload.maxInitialW) && payload.maxInitialW > 0
      ? Math.min(rawImgW, payload.maxInitialW)
      : Math.min(rawImgW, 400);
    const samplePt = payload.centerOnAnchor
      ? { x: Math.round(payload.x ?? 200), y: Math.round(payload.y ?? 200) }
      : {
          x: Math.round((payload.x ?? 200) + sampleW / 2),
          y: Math.round((payload.y ?? 200) + Math.min(rawImgH, 400) / 2)
        };
    disp = electron.screen.getDisplayNearestPoint(samplePt);
  } catch {
    disp = electron.screen.getPrimaryDisplay();
  }
  const wa = disp?.workArea || { x: 0, y: 0, width: 1920, height: 1040 };
  const dispSf = disp?.scaleFactor || 1;
  const kind = payload.kind || "image";
  const layout = computePinWindowLayout({
    kind,
    rawW: rawImgW,
    rawH: rawImgH,
    workArea: wa,
    pinPad: PIN_PAD,
    isLongImage: Boolean(payload.isLongImage),
    isScrollableLongPin: Boolean(payload.isScrollableLongPin),
    exactOrigin: Boolean(payload.exactOrigin),
    maxInitialW: payload.maxInitialW
  });
  const imgW = layout.imgW;
  const imgH = layout.imgH;
  const isScrollableLongPin = layout.isScrollableLongPin;

  const totalW = imgW + PIN_PAD * 2;
  const totalH = imgH + PIN_PAD * 2;

  let x = payload.centerOnAnchor
    ? Math.round((payload.x ?? 200) - imgW / 2) - PIN_PAD
    : Math.round((payload.x ?? 200) - PIN_PAD);
  let y = payload.centerOnAnchor
    ? Math.round((payload.y ?? 200) - imgH / 2) - PIN_PAD
    : Math.round((payload.y ?? 200) - PIN_PAD);

  let exactPhysWinBounds = null;
  let physPad = null;
  if (layout.exactOrigin && payload.physRect && payload.physRect.w > 0 && payload.physRect.h > 0) {
    const sf = payload.scaleFactor || 1;
    physPad = Math.round(PIN_PAD * sf);
    exactPhysWinBounds = {
      x: Math.round(payload.physRect.x - physPad),
      y: Math.round(payload.physRect.y - physPad),
      w: Math.round(payload.physRect.w + physPad * 2),
      h: Math.round(payload.physRect.h + physPad * 2)
    };
  }

  // Clamp initial position safely inside nearest display workArea when not locked to exact physical snip coordinates
  if (!layout.exactOrigin) {
    const clampedPos = clampPinPositionToWorkArea({ x, y, imgW, imgH, workArea: wa, pinPad: PIN_PAD });
    x = clampedPos.x;
    y = clampedPos.y;
  }

  const win = new BrowserWindow({
    x,
    y,
    width: totalW,
    height: totalH,
    minWidth: 16,
    minHeight: 16,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    show: false,
    title: "Paster - Hcut",
    icon: ICON_ICO,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  try {
    win.setAlwaysOnTop(true, "floating", 1);
  } catch {}

  const record = {
    id,
    win,
    hwndStr: screenDaemon.getHwndString(win),
    winW: totalW,
    winH: totalH,
    exactPhysWinBounds,
    hasZoomedOrRotated: false,
    dragState: null,
    proxyActive: false,
    proxyPendingSeq: 0,
    proxyCommitTimer: null,
    proxyTempFile: null,
    proxyLastBounds: null,
    payload: {
      ...payload,
      id,
      width: imgW,
      height: imgH,
      fullImageWidth: isScrollableLongPin ? imgW : (payload.fullImageWidth || imgW),
      fullImageHeight: layout.fullImageHeight,
      naturalWidth: kind === "image" ? (payload.naturalWidth || Math.round(rawImgW * (payload.scaleFactor || dispSf))) : undefined,
      naturalHeight: kind === "image" ? (payload.naturalHeight || Math.round(rawImgH * (payload.scaleFactor || dispSf))) : undefined,
      isScrollableLongPin,
      exactOrigin: layout.exactOrigin,
      pad: PIN_PAD,
      physPad
    },
    hiddenByToggle: false
  };
  pinWindows.set(id, record);
  allPinsHidden = false;

  // Strip WS_CAPTION -> pure WS_POPUP | WS_EX_TOOLWINDOW BEFORE showing so Pin appears in 0.00ms with ZERO animation!
  const styleReady = screenDaemon.applyZeroAnimPopupStyle(win, false);

  win.loadFile(path.join(__dirname, "renderer", "paster.html"));
  win.webContents.once("did-finish-load", async () => {
    if (!win.isDestroyed()) {
      await styleReady;
      if (record.exactPhysWinBounds) {
        await screenDaemon.setWindowPhysicalBounds(win, record.exactPhysWinBounds);
      }
      win.webContents.send("paster-init", {
        ...record.payload,
        config,
        resolvedTheme: getResolvedTheme()
      });
    }
  });

  win.on("close", () => {
    cleanupPinProxyArtifacts(record);
  });

  win.on("closed", () => {
    cleanupPinProxyArtifacts(record);
    pinWindows.delete(id);
    refreshTrayMenu();
  });

  refreshTrayMenu();
  return record;
}

async function getImageDimensionsFromDataUrl(dataUrl, imageFilePath = null) {
  try {
    if (imageFilePath && fs.existsSync(imageFilePath)) {
      const dim = readPngDimensions(fs.readFileSync(imageFilePath));
      if (dim && dim.width > 0 && dim.height > 0) return { width: dim.width, height: dim.height };
    }
    const m = /^data:image\/png;base64,(.+)$/i.exec(dataUrl || "");
    if (m) {
      const dim = readPngDimensions(Buffer.from(m[1], "base64"));
      if (dim && dim.width > 0 && dim.height > 0) return { width: dim.width, height: dim.height };
    }
    const img = electron.nativeImage.createFromDataURL(dataUrl);
    const sz = img.getSize();
    if (sz && sz.width > 0 && sz.height > 0) return sz;
  } catch {}
  return { width: 360, height: 240 };
}

async function pasteToPinFromClipboard() {
  const cursor = electron.screen.getCursorScreenPoint();

  const clipImg = await readClipboardImageDataUrl();
  if (clipImg) {
    const sz = await getImageDimensionsFromDataUrl(clipImg);
    const disp = electron.screen.getDisplayNearestPoint(cursor);
    const sf = disp.scaleFactor || 1;
    const rawW = Math.max(12, Math.round(sz.width / sf));
    const rawH = Math.max(12, Math.round(sz.height / sf));
    createPinWindow({
      kind: "image",
      imageDataUrl: clipImg,
      x: cursor.x,
      y: cursor.y,
      centerOnAnchor: true,
      width: rawW,
      height: rawH,
      naturalWidth: sz.width,
      naturalHeight: sz.height,
      scaleFactor: sf,
      exactOrigin: false,
      autoOcr: false
    });
    return { ok: true, kind: "image" };
  }

  const clipText = (await readClipboardText()).trim();
  if (clipText) {
    const isColor = /^(#[0-9a-fA-F]{3,8}|rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)|hsl\([^)]+\))$/i.test(clipText);
    if (isColor) {
      createPinWindow({
        kind: "color",
        colorText: clipText,
        x: cursor.x - 115,
        y: cursor.y - 54,
        width: 230,
        height: 108
      });
      return { ok: true, kind: "color" };
    }
    const lines = clipText.split(/\r?\n/).slice(0, 18);
    const estW = Math.min(540, Math.max(250, Math.max(...lines.map((l) => l.length)) * 13 + 40));
    const estH = Math.min(440, Math.max(96, lines.length * 24 + 40));
    createPinWindow({
      kind: "text",
      textContent: clipText,
      x: Math.round(cursor.x - estW / 2),
      y: Math.round(cursor.y - estH / 2),
      width: estW,
      height: estH
    });
    return { ok: true, kind: "text" };
  }

  if (snipHistory.length > 0) {
    const last = snipHistory[snipHistory.length - 1];
    createPinWindow({
      kind: "image",
      imageDataUrl: last.dataUrl,
      imageFilePath: last.imageFilePath || null,
      x: last.screenX,
      y: last.screenY,
      width: last.rect.w,
      height: last.rect.h,
      physRect: last.physRect || null,
      scaleFactor: last.scaleFactor || 1,
      isLongImage: Boolean(last.isLongImage),
      isScrollableLongPin: Boolean(last.isLongImage),
      exactOrigin: Boolean(last.physRect)
    });
    return { ok: true, kind: "history-image" };
  }
  return { ok: false, reason: "empty-clipboard" };
}

function toggleAllPinsVisibility() {
  if (pinWindows.size === 0) return;
  allPinsHidden = !allPinsHidden;
  for (const rec of pinWindows.values()) {
    if (!rec.win || rec.win.isDestroyed()) continue;
    if (allPinsHidden) {
      if (rec.proxyActive && rec.hwndStr) {
        if (rec.proxyCommitTimer) {
          clearTimeout(rec.proxyCommitTimer);
          rec.proxyCommitTimer = null;
        }
        rec.proxyActive = false;
        screenDaemon.cancelPinProxyByHwnd(rec.hwndStr, { restoreOnScreen: true, disposeBmp: false });
      }
      rec.win.hide();
    } else {
      rec.win.showInactive();
    }
  }
  refreshTrayMenu();
}

function closeAllPins() {
  for (const rec of Array.from(pinWindows.values())) {
    if (rec.win && !rec.win.isDestroyed()) rec.win.close();
  }
  pinWindows.clear();
  refreshTrayMenu();
}

/* =========================================================================
 * 5. Global Select-to-Search (Alt+S)
 * ========================================================================= */
async function triggerGlobalSelectSearch(explicitText = null) {
  const selected = explicitText !== null ? String(explicitText).trim() : await captureGlobalSelectedText();
  sendStudioPayload({
    mode: "text-search",
    text: selected,
    autoSearch: Boolean(selected)
  });
  if (selected) {
    openSearchInStudio({ query: selected, newTab: false });
  }
  return { ok: true, text: selected };
}

/* =========================================================================
 * 5b. Global Clipboard AI Translate with Optional Auto-Chunking (F2)
 * ========================================================================= */
async function triggerClipboardTranslate(explicitText = null) {
  if (snipperActive) {
    if (snipperSessionStack.length > 0) {
      suspendSnippersForExternalUi();
      snipperSuspendedForStudio = true;
    } else {
      hideSnipperSession();
    }
  }

  const preferredEngineId = config.search?.defaultTranslateEngine || "google_ai_tr";
  const clipText = explicitText !== null ? String(explicitText).trim() : (await readClipboardText()).trim();
  if (clipText) {
    sendStudioPayload({
      mode: "clipboard-translate",
      text: clipText,
      preferredEngineId
    });
    return { ok: true, kind: "text", length: clipText.length, preferredEngineId };
  }

  const clipImg = await readClipboardImageDataUrl();
  if (clipImg) {
    sendStudioPayload({
      mode: "image-ocr-translate",
      imageDataUrl: clipImg,
      preferredEngineId
    });
    return { ok: true, kind: "image-ocr", preferredEngineId };
  }

  sendStudioPayload({
    mode: "clipboard-translate",
    text: "",
    preferredEngineId
  });
  return { ok: true, kind: "empty", preferredEngineId };
}

/* =========================================================================
 * 6. Apple System Settings Preferences Dialog & System Tray
 * ========================================================================= */
function openPreferencesWindow() {
  if (prefsWin && !prefsWin.isDestroyed()) {
    prefsWin.show();
    prefsWin.focus();
    return prefsWin;
  }
  const resolved = getResolvedTheme();
  prefsWin = new BrowserWindow({
    width: 780,
    height: 600,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: "偏好设置 — Hcut",
    icon: ICON_ICO,
    titleBarStyle: "hidden",
    titleBarOverlay: getTitleBarOverlayStyle(resolved),
    backgroundColor: resolved === "dark" ? "#1C1C1E" : "#F5F5F7",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  prefsWin.loadFile(path.join(__dirname, "renderer", "preferences.html"));
  prefsWin.on("closed", () => {
    prefsWin = null;
  });
  return prefsWin;
}

function hkLabel(action) {
  const st = hotkeyStatus[action];
  if (!st || !st.active) return "未绑定";
  return st.fallbackUsed ? `${st.active}` : st.active;
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const curTheme = config.general?.theme || "light";
  const menu = Menu.buildFromTemplate([
    {
      label: `截屏 (${hkLabel("snip")})`,
      click: () => startSnipSession("normal")
    },
    {
      label: "延时截屏",
      submenu: [
        { label: "3 秒后截屏（适合截取开始菜单 / 右键菜单）", click: () => startDelayedSnipSession(3000, "normal") },
        { label: "5 秒后截屏", click: () => startDelayedSnipSession(5000, "normal") }
      ]
    },
    {
      label: `剪贴板 AI 翻译 (${hkLabel("clipTranslate")})`,
      click: () => triggerClipboardTranslate()
    },
    {
      label: `贴图 (${hkLabel("paste")})`,
      click: () => pasteToPinFromClipboard()
    },
    {
      label: `${allPinsHidden ? "显示所有贴图" : "隐藏所有贴图"} (${hkLabel("togglePins")}) [${pinWindows.size}]`,
      enabled: pinWindows.size > 0,
      click: () => toggleAllPinsVisibility()
    },
    { type: "separator" },
    {
      label: `框选直接识屏 (${hkLabel("ocrSnip")})`,
      click: () => startSnipSession("instant-ocr")
    },
    {
      label: `全局选中搜索 (${hkLabel("selectSearch")})`,
      click: () => triggerGlobalSelectSearch()
    },
    {
      label: `打开识屏与搜索工作台${ocrStatus.ready ? " · OCR 程序已就绪" : ""}`,
      click: () => showStudioWindow()
    },
    { type: "separator" },
    {
      label: "开机自动启动",
      type: "checkbox",
      checked: Boolean(config.general?.launchAtLogin),
      click: (item) => {
        applyLaunchAtLogin(item.checked);
        if (prefsWin && !prefsWin.isDestroyed()) {
          prefsWin.webContents.send("prefs-external-update", config);
        }
      }
    },
    {
      label: "打开默认保存位置",
      click: () => shell.openPath(getEffectiveSaveDir(config))
    },
    {
      label: "外观主题",
      submenu: [
        {
          label: "浅色模式 (Apple Light)",
          type: "radio",
          checked: curTheme === "light",
          click: () => {
            saveConfig({ ...config, general: { ...config.general, theme: "light" } });
            applyThemePreference("light");
          }
        },
        {
          label: "深色模式 (Apple Dark)",
          type: "radio",
          checked: curTheme === "dark",
          click: () => {
            saveConfig({ ...config, general: { ...config.general, theme: "dark" } });
            applyThemePreference("dark");
          }
        },
        {
          label: "跟随系统外观",
          type: "radio",
          checked: curTheme === "system",
          click: () => {
            saveConfig({ ...config, general: { ...config.general, theme: "system" } });
            applyThemePreference("system");
          }
        }
      ]
    },
    { type: "separator" },
    {
      label: "重新抢占 F1 / F2 / F3 快捷键",
      click: () => registerAllHotkeys()
    },
    {
      label: "偏好设置...",
      click: () => openPreferencesWindow()
    },
    {
      label: "关闭所有贴图",
      enabled: pinWindows.size > 0,
      click: () => closeAllPins()
    },
    { type: "separator" },
    {
      label: "退出 Hcut",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  try {
    tray.setToolTip(`Hcut — 截屏 (${hkLabel("snip")}) · 翻译 (${hkLabel("clipTranslate")}) · 贴图 (${hkLabel("paste")}) · 识屏 (${hkLabel("ocrSnip")})`);
    tray.setContextMenu(menu);
  } catch {}
}

function setupTray() {
  try {
    if (tray && !tray.isDestroyed()) {
      refreshTrayMenu();
      return;
    }
    tray = new Tray(ICON_ICO);
    tray.on("click", () => startSnipSession("normal"));
    refreshTrayMenu();
  } catch {}
}

const MTOOLBOX_CONFIG_DIR = path.join(os.homedir(), ".config", "m-toolbox");
const MTOOLBOX_TRAY_PREFS = path.join(MTOOLBOX_CONFIG_DIR, "tray-prefs.json");
const MTOOLBOX_HUB_ALIVE = path.join(MTOOLBOX_CONFIG_DIR, "hub.alive");
let mToolboxTrayTimer = null;
let mToolboxWatcher = null;
let mToolboxPrefsMtimeMs = -1;
let mToolboxPrefsSize = -1;
let mToolboxPrefHide = false;

function isMToolboxHubAlive() {
  try {
    if (!fs.existsSync(MTOOLBOX_HUB_ALIVE)) return false;
    const pid = Number(fs.readFileSync(MTOOLBOX_HUB_ALIVE, "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function shouldShowHcutTray() {
  if (!isMToolboxHubAlive()) return true;
  try {
    if (!fs.existsSync(MTOOLBOX_TRAY_PREFS)) {
      mToolboxPrefsMtimeMs = -1;
      mToolboxPrefsSize = -1;
      mToolboxPrefHide = false;
      return true;
    }
    const st = fs.statSync(MTOOLBOX_TRAY_PREFS);
    if (st.mtimeMs !== mToolboxPrefsMtimeMs || st.size !== mToolboxPrefsSize) {
      const raw = fs.readFileSync(MTOOLBOX_TRAY_PREFS, "utf8");
      mToolboxPrefsMtimeMs = st.mtimeMs;
      mToolboxPrefsSize = st.size;
      const parsed = JSON.parse(raw);
      mToolboxPrefHide = Boolean(parsed && parsed.hcut === false);
    }
    return !mToolboxPrefHide;
  } catch {
    return !mToolboxPrefHide;
  }
}

function syncMToolboxTrayVisibility() {
  if (isQuitting) return;
  const wantVisible = shouldShowHcutTray();
  const hasTray = Boolean(tray && !tray.isDestroyed());
  if (wantVisible && !hasTray) {
    setupTray();
  } else if (!wantVisible && hasTray) {
    try {
      tray.destroy();
    } catch {}
    tray = null;
  }
}

/* =========================================================================
 * 7. IPC Wiring & Native File Drag / Auto Visual Search Upload
 * ========================================================================= */
const DRAG_SEARCH_PNG = path.join(SNAP_DIR, "hcut_drag_search.png");
let cachedDragSourceUrl = "";
let cachedDragThumb = null;

function ensureDragSearchPngSync(input) {
  try {
    const imageDataUrl = typeof input === "string" ? input : input?.imageDataUrl || "";
    const imageFilePath = typeof input === "object" && input ? input.imageFilePath || "" : "";
    const cacheKey = imageFilePath || imageDataUrl;

    if (cacheKey && cacheKey === cachedDragSourceUrl && fs.existsSync(DRAG_SEARCH_PNG) && cachedDragThumb) {
      return { filePath: DRAG_SEARCH_PNG, icon: cachedDragThumb };
    }

    let buf = null;
    if (imageFilePath && fs.existsSync(imageFilePath)) {
      buf = fs.readFileSync(imageFilePath);
    } else {
      const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(imageDataUrl || "");
      if (!m) return null;
      buf = Buffer.from(m[1], "base64");
    }

    fs.mkdirSync(SNAP_DIR, { recursive: true });
    fs.writeFileSync(DRAG_SEARCH_PNG, buf);

    let img = electron.nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) {
      const sz = img.getSize();
      const targetW = Math.min(148, Math.max(48, sz.width));
      img = img.resize({ width: targetW });
    } else {
      img = electron.nativeImage.createFromPath(ICON_PNG);
    }
    cachedDragSourceUrl = cacheKey;
    cachedDragThumb = img;
    return { filePath: DRAG_SEARCH_PNG, icon: img };
  } catch {
    return null;
  }
}

const VISUAL_SEARCH_ENGINES = {
  google_lens: { name: "Google Lens", url: "https://www.google.com/?olud" },
  yandex: { name: "Yandex 搜图", url: "https://yandex.com/images/" },
  bing_img: { name: "必应视觉搜索", url: "https://cn.bing.com/visualsearch" },
  baidu_img: { name: "百度识图", url: "https://graph.baidu.com/pcpage/index?tpl_from=pc" }
};

async function tryAutoInjectFileIntoWebContents(wc, filePath) {
  if (!wc || wc.isDestroyed() || !filePath || !fs.existsSync(filePath)) return false;
  let attached = false;
  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach("1.3");
      attached = true;
    }
    const doc = await wc.debugger.sendCommand("DOM.getDocument", { depth: -1, pierce: true });
    const q = await wc.debugger.sendCommand("DOM.querySelectorAll", {
      nodeId: doc.root.nodeId,
      selector: 'input[type="file"]'
    });
    const nodeIds = q && Array.isArray(q.nodeIds) ? q.nodeIds : [];
    if (nodeIds.length === 0) return false;
    const targetNodeId = nodeIds[nodeIds.length - 1];
    await wc.debugger.sendCommand("DOM.setFileInputFiles", {
      nodeId: targetNodeId,
      files: [filePath]
    });
    return true;
  } catch {
    return false;
  } finally {
    if (attached) {
      try { wc.debugger.detach(); } catch {}
    }
  }
}

function launchVisualSearchWithAutoUpload({ filePath, visualEngine = "google_lens" }) {
  const spec = VISUAL_SEARCH_ENGINES[visualEngine] || VISUAL_SEARCH_ENGINES.google_lens;
  const opened = openSearchInStudio({
    directUrl: spec.url,
    newTab: true,
    titlePrefix: spec.name
  });
  if (!opened || !opened.tabId || !filePath) return;
  const tab = searchTabs.get(opened.tabId);
  if (!tab || !tab.view) return;
  const wc = tab.view.webContents;

  const attemptUpload = async () => {
    const ok1 = await tryAutoInjectFileIntoWebContents(wc, filePath);
    if (!ok1) {
      setTimeout(() => {
        tryAutoInjectFileIntoWebContents(wc, filePath).catch(() => {});
      }, 950);
    }
  };

  wc.once("did-finish-load", () => {
    setTimeout(attemptUpload, 320);
  });
}

function setupIpcHandlers() {
  ipcMain.on("snipper-frame-committed", (_e, { sessionId, displayId }) => {
    const fn = pendingFrameCommits.get(`${sessionId}:${displayId}`);
    if (fn) fn();
  });

  ipcMain.on("snipper-cursor-enter", (event, { sessionId, displayId }) => {
    if (!snipperActive || activeSessionId !== sessionId) return;
    if (activeCursorDisplayId === displayId) return;
    activeCursorDisplayId = displayId;
    for (const { win } of residentSnippers.values()) {
      if (win && !win.isDestroyed() && win.webContents !== event.sender) {
        win.webContents.send("snipper-cursor-left-display");
      }
    }
  });

  ipcMain.handle("snipper-query-acc", async (_e, { px, py }) => await screenDaemon.queryAccessible(px, py));

  ipcMain.on("snipper-claim-selection", (event, { sessionId }) => {
    if (!snipperActive || activeSessionId !== sessionId) return;
    for (const { win } of residentSnippers.values()) {
      if (win && !win.isDestroyed() && win.webContents !== event.sender) {
        win.webContents.send("snipper-clear-other-selection");
      }
    }
  });

  ipcMain.on("snipper-save-tool-presets", (_e, toolPresets) => {
    if (!toolPresets || typeof toolPresets !== "object") return;
    config.snip = { ...(config.snip || {}), toolPresets: { ...(config.snip?.toolPresets || {}), ...toolPresets } };
    try {
      saveConfig(config);
    } catch {}
  });

  ipcMain.on("snipper-save-counter-prefs", (_e, counterPrefs) => {
    if (!counterPrefs || typeof counterPrefs !== "object") return;
    const nextPerColor = Boolean(counterPrefs.counterPerColor);
    config.snip = { ...(config.snip || {}), counterPerColor: nextPerColor };
    try {
      saveConfig(config);
    } catch {}
  });

  ipcMain.on("snipper-cancel", async (_e, opts) => {
    if (scrollCaptureSession) {
      await cancelActiveScrollCapture();
      return;
    }
    const forceCloseAll = Boolean(opts && opts.forceCloseAll);
    if (!forceCloseAll && snipperSessionStack.length > 0) {
      const targetLayer = snipperSessionStack.length;
      popNestedSnipSession({ toastMsg: `已返回第 ${targetLayer} 层截屏` });
      return;
    }
    hideSnipperSession();
    if (restoreStudioOnCancel) {
      restoreStudioOnCancel = false;
      setTimeout(() => showStudioWindow(), 35);
    }
  });

  ipcMain.handle("snipper-copy-text", async (_e, text) => {
    await writeClipboardText(text);
    if (snipperSessionStack.length > 0) {
      const targetLayer = snipperSessionStack.length;
      await popNestedSnipSession({ toastMsg: `已复制 ${text} · 已返回第 ${targetLayer} 层` });
      return { ok: true, poppedToLayer: targetLayer };
    }
    restoreStudioOnCancel = false;
    hideSnipperSession();
    return { ok: true };
  });

  ipcMain.handle("snipper-finish", async (_e, payload) => {
    const screenX = (payload.displayBounds?.x || 0) + Math.round(payload.rect.x);
    const screenY = (payload.displayBounds?.y || 0) + Math.round(payload.rect.y);

    recordSnipHistory({
      displayId: payload.displayId,
      displayBounds: payload.displayBounds,
      scaleFactor: payload.scaleFactor,
      rect: payload.rect,
      physRect: payload.physRect || null,
      screenX,
      screenY,
      dataUrl: payload.imageDataUrl
    });

    const hasParentLayer = snipperSessionStack.length > 0;
    const finishedLayer = snipperSessionStack.length + 1;
    const parentLayer = snipperSessionStack.length;
    const effQuality = normalizeQualityId(payload.quality || config.snip?.quality || "high");
    const rawMatch = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(payload.imageDataUrl || "");
    const rawPngBuf = rawMatch ? Buffer.from(rawMatch[1], "base64") : null;

    if (payload.action === "copy") {
      // Clipboard always preserves 100% lossless original pixels so pasting & F2 OCR never lose sharpness
      let copied = false;
      if (rawPngBuf) {
        const losslessPng = ensurePngDpi(rawPngBuf, 300) || rawPngBuf;
        copied = await writeClipboardPngBuffer(losslessPng);
      } else {
        copied = await writeClipboardDataUrlPng(payload.imageDataUrl);
      }
      if (hasParentLayer) {
        await popNestedSnipSession({
          toastMsg: copied
            ? `已复制第 ${finishedLayer} 层截图 · 已返回第 ${parentLayer} 层`
            : `复制第 ${finishedLayer} 层失败 · 已返回第 ${parentLayer} 层`
        });
        return { ok: copied, format: "png", quality: effQuality, poppedToLayer: parentLayer };
      }
      restoreStudioOnCancel = false;
      hideSnipperSession();
      return { ok: copied, format: "png", quality: effQuality };
    }

    if (payload.action === "save") {
      const saveOpts = { quality: effQuality, height: payload.physRect?.h || 0 };
      if (hasParentLayer) {
        if (config.general?.quickSaveWithoutDialog) {
          const saveRes = await savePngDataUrl(payload.imageDataUrl, "Hcut", saveOpts);
          await popNestedSnipSession({ toastMsg: `已保存第 ${finishedLayer} 层 · 已返回第 ${parentLayer} 层` });
          return { ...saveRes, poppedToLayer: parentLayer };
        }
        // Temporarily park Snipper while native OS Save-As dialog is visible, then restore Layer N immediately!
        suspendSnippersForExternalUi();
        const saveRes = await savePngDataUrl(payload.imageDataUrl, "Hcut", saveOpts);
        await popNestedSnipSession({
          toastMsg: saveRes?.ok ? `已保存第 ${finishedLayer} 层 · 已返回第 ${parentLayer} 层` : `已返回第 ${parentLayer} 层`,
          resumeFromPark: true
        });
        return { ...saveRes, poppedToLayer: parentLayer };
      }
      restoreStudioOnCancel = false;
      hideSnipperSession();
      return await savePngDataUrl(payload.imageDataUrl, "Hcut", saveOpts);
    }

    if (payload.action === "pin" || payload.action === "pin-ocr") {
      if (!hasParentLayer) {
        restoreStudioOnCancel = false;
        hideSnipperSession();
      }
      createPinWindow({
        kind: "image",
        imageDataUrl: payload.imageDataUrl,
        x: screenX,
        y: screenY,
        width: payload.rect.w,
        height: payload.rect.h,
        physRect: payload.physRect || null,
        scaleFactor: payload.scaleFactor || 1,
        exactOrigin: true,
        autoOcr: payload.action === "pin-ocr"
      });
      if (hasParentLayer) {
        await popNestedSnipSession({ toastMsg: `已贴图（退出当前层后可见）· 已返回第 ${parentLayer} 层` });
        return { ok: true, poppedToLayer: parentLayer };
      }
      return { ok: true };
    }

    if (payload.action === "ocr" || payload.action === "ocr-search") {
      if (hasParentLayer) {
        // Pop top layer into suspended parent layer while Studio takes focus; closing Studio brings Layer N right back!
        suspendSnippersForExternalUi();
        await popNestedSnipSession({ toastMsg: "", keepParked: true });
        snipperSuspendedForStudio = true;
      } else {
        restoreStudioOnCancel = false;
        hideSnipperSession();
      }
      sendStudioPayload({
        mode: payload.action === "ocr-search" ? "image-ocr-search" : "image-ocr",
        imageDataUrl: payload.imageDataUrl,
        autoSearchAll: payload.action === "ocr-search",
        preferredEngineId: payload.engineId || null
      });
      return { ok: true };
    }

    if (payload.action === "image-search") {
      if (hasParentLayer) {
        suspendSnippersForExternalUi();
        await popNestedSnipSession({ toastMsg: "", keepParked: true });
        snipperSuspendedForStudio = true;
      } else {
        restoreStudioOnCancel = false;
        hideSnipperSession();
      }
      await writeClipboardDataUrlPng(payload.imageDataUrl);
      const vEngine = payload.visualEngine || "google_lens";
      const prep = ensureDragSearchPngSync(payload.imageDataUrl);
      sendStudioPayload({
        mode: "image-ocr",
        imageDataUrl: payload.imageDataUrl,
        visualSearchEngine: vEngine
      });
      launchVisualSearchWithAutoUpload({
        filePath: prep ? prep.filePath : null,
        visualEngine: vEngine
      });
      return { ok: true };
    }

    restoreStudioOnCancel = false;
    hideSnipperSession();
    return { ok: true };
  });

  ipcMain.handle("snipper-set-quality", (_e, nextQuality) => {
    const q = normalizeQualityId(nextQuality);
    if (!config.snip) config.snip = {};
    config.snip.quality = q;
    config = saveConfig(config);
    const meta = { changedKeys: ["snip.quality"] };
    for (const entry of residentSnippers.values()) {
      if (entry && entry.win && !entry.win.isDestroyed()) {
        entry.win.webContents.send("config-updated", config, meta);
      }
    }
    if (prefsWin && !prefsWin.isDestroyed()) {
      prefsWin.webContents.send("prefs-external-update", config, meta);
    }
    if (studioWin && !studioWin.isDestroyed()) {
      studioWin.webContents.send("config-updated", config, meta);
    }
    return { ok: true, quality: q, preset: getQualityPreset(q) };
  });

  // Long Screenshot (Scrolling Capture) IPC
  ipcMain.handle("snipper-scroll-start", async (_e, payload) => await startScrollCaptureSession(payload));
  ipcMain.handle("snipper-scroll-force-reanchor", async () => await forceReanchorActiveScrollCapture());
  ipcMain.handle("snipper-scroll-finalize", async () => await finalizeActiveScrollCapture());
  ipcMain.handle("snipper-scroll-deliver", async (_e, payload) =>
    await deliverActiveScrollCapture(payload?.action || "copy", {
      cropTop: payload?.cropTop,
      cropBottom: payload?.cropBottom,
      quality: payload?.quality
    })
  );
  ipcMain.handle("snipper-scroll-cancel", async () => await cancelActiveScrollCapture());
  ipcMain.on("snipper-scroll-panel-hover", (_e, hovering) => {
    const sess = scrollCaptureSession;
    if (!sess || sess.finalized || !sess.snipperWin || sess.snipperWin.isDestroyed()) return;
    try {
      if (hovering) {
        sess.snipperWin.setIgnoreMouseEvents(false);
        sess.clickThroughActive = false;
      } else {
        sess.snipperWin.setIgnoreMouseEvents(true, { forward: true });
        sess.clickThroughActive = true;
      }
    } catch {}
  });
  ipcMain.on("snipper-scroll-panel-rect", (_e, physPanel) => {
    const sess = scrollCaptureSession;
    if (!sess || sess.finalized || !physPanel) return;
    sess.panelPhysRect = physPanel;
    if (!TEST_PORT && sess.govActive) {
      screenDaemon.updateWheelGovernorPanelRect(physPanel);
    }
  });

  // Pin (Paster) IPC — Zero-Distortion Win32 SWP_NOSIZE Dragging (NEVER calls Electron getBounds/setBounds!)
  ipcMain.on("pin-drag-start", (event) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec) return;
    rec.pinZoomCenterDip = null;
    const nativeActive = screenDaemon.beginPinDrag(rec.win);
    const cursor = electron.screen.getCursorScreenPoint();
    const [wx, wy] = rec.win.getPosition();
    rec.dragState = {
      nativeActive,
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      startWinX: wx,
      startWinY: wy
    };
  });

  ipcMain.on("pin-drag-move", (event) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.dragState) return;
    if (rec.dragState.nativeActive && screenDaemon.stepPinDrag(rec.win)) {
      return;
    }
    // Fallback if native_screen daemon is absent: re-apply constant authoritative (rec.winW, rec.winH)
    const cursor = electron.screen.getCursorScreenPoint();
    const nx = Math.round(rec.dragState.startWinX + (cursor.x - rec.dragState.startCursorX));
    const ny = Math.round(rec.dragState.startWinY + (cursor.y - rec.dragState.startCursorY));
    setPinExactBounds(rec, nx, ny, rec.winW, rec.winH);
  });

  ipcMain.on("pin-drag-end", (event) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec) return;
    if (rec.dragState?.nativeActive) {
      screenDaemon.endPinDrag(rec.win);
    }
    rec.dragState = null;
  });

  ipcMain.on("pin-nudge", (event, { dx, dy }) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.win || rec.win.isDestroyed()) return;
    rec.pinZoomCenterDip = null;
    screenDaemon.nudgeWindowPhysical(rec.win, Number(dx) || 0, Number(dy) || 0);
  });

  ipcMain.on("pin-start-drag-file", (event, payload) => {
    const prep = ensureDragSearchPngSync(payload);
    if (!prep || !prep.filePath || !prep.icon) return;
    try {
      event.sender.startDrag({ file: prep.filePath, icon: prep.icon });
    } catch {}
  });

  // Native Win32 UpdateLayeredWindow zero-flicker zoom proxy event routing
  screenDaemon.onEvent(async (line) => {
    if (line.startsWith("EVT|pinzoom_fallback|")) {
      const parts = line.split("|");
      const rec = getPinRecordByHwnd(parts[2]);
      const dir = Number(parts[3]) || 0;
      if (rec && rec.win && !rec.win.isDestroyed() && dir !== 0) {
        rec.proxyActive = false;
        rec.win.webContents.send("pin-zoom-fallback", { dir });
      }
      return;
    }
    if (!line.startsWith("EVT|pinzoom_settle|")) return;
    // EVT|pinzoom_settle|hwnd|seq|scale|opacity|finalX|finalY|finalW|finalH|action
    const parts = line.split("|");
    if (parts.length < 11) return;
    const rec = getPinRecordByHwnd(parts[2]);
    if (!rec || !rec.win || rec.win.isDestroyed()) return;
    const seq = Number(parts[3]) || 0;
    const nextScale = Number(parts[4]) || 1.0;
    const nextOpacity = Math.min(1, Math.max(0.15, Number(parts[5]) || 1.0));
    const finalX = Math.round(Number(parts[6]) || 0);
    const finalY = Math.round(Number(parts[7]) || 0);
    const finalW = Math.max(40, Math.round(Number(parts[8]) || 40));
    const finalH = Math.max(40, Math.round(Number(parts[9]) || 40));
    const action = parts[10] || "settle";

    rec.proxyPendingSeq = seq;
    rec.proxyLastBounds = { x: finalX, y: finalY, w: finalW, h: finalH };
    let sf = rec.payload?.scaleFactor || 1;
    try {
      const d = electron.screen.getDisplayNearestPoint({
        x: Math.round((finalX + finalW * 0.5) / sf),
        y: Math.round((finalY + finalH * 0.5) / sf)
      });
      if (d && d.scaleFactor) sf = d.scaleFactor;
    } catch {}
    rec.winW = Math.max(40, Math.round(finalW / sf));
    rec.winH = Math.max(40, Math.round(finalH / sf));
    const originSf = rec.payload?.scaleFactor || sf;
    const sameDpiAsOrigin = Math.abs(sf - originSf) < 1e-3;
    const useExactPhys = Boolean(rec.exactPhysWinBounds && sameDpiAsOrigin && Math.abs(nextScale - 1) < 1e-4);
    rec.hasZoomedOrRotated = !useExactPhys;
    try { rec.win.setOpacity(nextOpacity); } catch {}

    const prep = await screenDaemon.prepPinProxyResize(rec.win, seq, finalW, finalH);
    if (!prep || !prep.ok) return;
    if (!rec.win || rec.win.isDestroyed() || rec.proxyPendingSeq !== seq) return;

    if (rec.proxyCommitTimer) clearTimeout(rec.proxyCommitTimer);
    rec.proxyCommitTimer = setTimeout(() => {
      rec.proxyCommitTimer = null;
      if (rec.win && !rec.win.isDestroyed() && rec.proxyPendingSeq === seq && rec.proxyActive) {
        screenDaemon.commitPinProxy(rec.win, seq, finalX, finalY);
        rec.proxyActive = false;
      }
    }, 360);

    rec.win.webContents.send("pin-zoom-sync", {
      seq,
      scale: nextScale,
      opacity: nextOpacity,
      finalX,
      finalY,
      finalW,
      finalH,
      action
    });
  });

  screenDaemon.onDaemonExit(() => {
    for (const rec of pinWindows.values()) {
      if (rec.proxyActive && rec.win && !rec.win.isDestroyed()) {
        if (rec.proxyCommitTimer) {
          clearTimeout(rec.proxyCommitTimer);
          rec.proxyCommitTimer = null;
        }
        rec.proxyActive = false;
        const b = rec.proxyLastBounds;
        const sf = rec.payload?.scaleFactor || 1;
        if (b) {
          setPinExactBounds(rec, Math.round(b.x / sf), Math.round(b.y / sf), Math.round(b.w / sf), Math.round(b.h / sf));
        } else {
          const wa = electron.screen.getPrimaryDisplay().workArea;
          setPinExactBounds(rec, wa.x + 120, wa.y + 120, rec.winW, rec.winH);
        }
      }
    }
  });

  ipcMain.on("pin-zoom-wheel", (event, opts) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.win || rec.win.isDestroyed() || rec.payload?.kind !== "image") return;
    const dir = Number(opts?.dir) > 0 ? 1 : Number(opts?.dir) < 0 ? -1 : 0;
    if (!dir) return;
    const filePath = ensurePinProxyFilePath(rec);
    if (!filePath) {
      rec.win.webContents.send("pin-zoom-fallback", { dir });
      return;
    }
    let sf = Number(opts?.dpr) || rec.payload?.scaleFactor || 1;
    try {
      const dipB = rec.win.getBounds();
      sf = electron.screen.getDisplayMatching(dipB).scaleFactor || sf;
    } catch {}
    const originSf = rec.payload?.scaleFactor || sf;
    const sameDpiAsOrigin = Math.abs(sf - originSf) < 1e-3;
    const exactPhysW = rec.exactPhysWinBounds && sameDpiAsOrigin ? Math.round(rec.exactPhysWinBounds.w) : 0;
    const exactPhysH = rec.exactPhysWinBounds && sameDpiAsOrigin ? Math.round(rec.exactPhysWinBounds.h) : 0;

    rec.pinZoomCenterDip = null;
    rec.proxyActive = true;
    const ok = screenDaemon.wheelPinProxy(rec.win, {
      ...opts,
      dir,
      dpr: sf,
      exactPhysW,
      exactPhysH,
      filePath
    });
    if (!ok) {
      rec.proxyActive = false;
      rec.win.webContents.send("pin-zoom-fallback", { dir });
    }
  });

  ipcMain.on("pin-zoom-commit-ready", (event, { seq, finalX, finalY, action } = {}) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.win || rec.win.isDestroyed()) return;
    if (rec.proxyPendingSeq !== seq) return;
    if (rec.proxyCommitTimer) {
      clearTimeout(rec.proxyCommitTimer);
      rec.proxyCommitTimer = null;
    }
    screenDaemon.commitPinProxy(rec.win, seq, finalX, finalY);
    rec.proxyActive = false;
    if (action === "rclick" || action === "dblclick") {
      setTimeout(() => {
        if (rec.win && !rec.win.isDestroyed()) {
          rec.win.webContents.send("pin-proxy-action", action);
        }
      }, 24);
    }
  });

  ipcMain.on("pin-resize", (event, { width, height, anchorCenter = false, restoreExactPhysSize = false }) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.win || rec.win.isDestroyed()) return;
    if (rec.proxyActive && rec.hwndStr) {
      if (rec.proxyCommitTimer) {
        clearTimeout(rec.proxyCommitTimer);
        rec.proxyCommitTimer = null;
      }
      rec.proxyActive = false;
      screenDaemon.cancelPinProxyByHwnd(rec.hwndStr, { restoreOnScreen: true, disposeBmp: false });
    }

    let sf = rec.payload?.scaleFactor || 1;
    let dipBounds = null;
    try {
      dipBounds = rec.win.getBounds();
      sf = electron.screen.getDisplayMatching(dipBounds).scaleFactor || sf;
    } catch {}

    const originSf = rec.payload?.scaleFactor || sf;
    const sameDpiAsOrigin = Math.abs(sf - originSf) < 1e-3;
    const useExactPhys = Boolean(restoreExactPhysSize && rec.exactPhysWinBounds && sameDpiAsOrigin);
    const targetDipW = Math.max(48, Math.round(width + PIN_PAD * 2));
    const targetDipH = Math.max(48, Math.round(height + PIN_PAD * 2));
    const targetPhysW = useExactPhys
      ? Math.max(40, Math.round(rec.exactPhysWinBounds.w))
      : Math.max(40, Math.round(targetDipW * sf));
    const targetPhysH = useExactPhys
      ? Math.max(40, Math.round(rec.exactPhysWinBounds.h))
      : Math.max(40, Math.round(targetDipH * sf));

    rec.hasZoomedOrRotated = !useExactPhys;
    rec.winW = useExactPhys ? Math.max(40, Math.round(targetPhysW / sf)) : targetDipW;
    rec.winH = useExactPhys ? Math.max(40, Math.round(targetPhysH / sf)) : targetDipH;

    // Synchronous atomic Win32 SetWindowPos(SWP_NOZORDER | SWP_NOACTIVATE) with floating-point physical center anchor:
    // eliminates WS_THICKFRAME/SWP_FRAMECHANGED flicker, async getWindowPhysicalRect snap-back races, and 1.5x DPI drift.
    if (screenDaemon.resizePinAnchored(rec.win, targetPhysW, targetPhysH, Boolean(anchorCenter))) {
      rec.pinZoomCenterDip = null;
      return;
    }

    // Fallback only if native_screen daemon is unavailable (never toggles setResizable)
    const bx = dipBounds ? dipBounds.x : rec.win.getPosition()[0];
    const by = dipBounds ? dipBounds.y : rec.win.getPosition()[1];
    const bw = dipBounds ? dipBounds.width : rec.winW;
    const bh = dipBounds ? dipBounds.height : rec.winH;
    if (anchorCenter) {
      if (!rec.pinZoomCenterDip) {
        rec.pinZoomCenterDip = { cx: bx + bw / 2, cy: by + bh / 2 };
      }
      const nx = Math.round(rec.pinZoomCenterDip.cx - rec.winW / 2);
      const ny = Math.round(rec.pinZoomCenterDip.cy - rec.winH / 2);
      const keptCenter = rec.pinZoomCenterDip;
      setPinExactBounds(rec, nx, ny, rec.winW, rec.winH);
      rec.pinZoomCenterDip = keptCenter;
    } else {
      setPinExactBounds(rec, bx, by, rec.winW, rec.winH);
    }
  });

  ipcMain.handle("pin-set-view-mode", async (event, { mode, natW, natH } = {}) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec || !rec.win || rec.win.isDestroyed() || rec.payload?.kind !== "image") {
      return { ok: false };
    }
    if (rec.proxyActive && rec.hwndStr) {
      if (rec.proxyCommitTimer) {
        clearTimeout(rec.proxyCommitTimer);
        rec.proxyCommitTimer = null;
      }
      rec.proxyActive = false;
      await screenDaemon.cancelPinProxyByHwnd(rec.hwndStr, { restoreOnScreen: true, disposeBmp: false });
    }
    const bounds = rec.win.getBounds();
    let disp = null;
    try {
      disp = electron.screen.getDisplayMatching(bounds);
    } catch {
      disp = electron.screen.getPrimaryDisplay();
    }
    const wa = disp?.workArea || { x: 0, y: 0, width: 1920, height: 1040 };
    const sf = disp?.scaleFactor || 1;
    const srcNatW = Number(natW) > 1 ? Number(natW) : Number(rec.payload.naturalWidth);
    const srcNatH = Number(natH) > 1 ? Number(natH) : Number(rec.payload.naturalHeight);
    const rawW = srcNatW > 1 ? Math.max(12, Math.round(srcNatW / sf)) : rec.payload.width;
    const rawH = srcNatH > 1 ? Math.max(12, Math.round(srcNatH / sf)) : rec.payload.fullImageHeight || rec.payload.height;

    const wantScroll = mode === "scroll";
    const nextLayout = computePinWindowLayout({
      kind: "image",
      rawW,
      rawH,
      workArea: wa,
      pinPad: PIN_PAD,
      isLongImage: wantScroll,
      isScrollableLongPin: wantScroll,
      exactOrigin: false
    });

    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    const pos = clampPinPositionToWorkArea({
      x: Math.round(cx - nextLayout.imgW / 2 - PIN_PAD),
      y: Math.round(cy - nextLayout.imgH / 2 - PIN_PAD),
      imgW: nextLayout.imgW,
      imgH: nextLayout.imgH,
      workArea: wa,
      pinPad: PIN_PAD
    });

    rec.exactPhysWinBounds = null;
    rec.hasZoomedOrRotated = true;
    rec.payload.naturalWidth = srcNatW > 1 ? Math.round(srcNatW) : rec.payload.naturalWidth;
    rec.payload.naturalHeight = srcNatH > 1 ? Math.round(srcNatH) : rec.payload.naturalHeight;
    rec.payload.width = nextLayout.imgW;
    rec.payload.height = nextLayout.imgH;
    rec.payload.fullImageWidth = nextLayout.imgW;
    rec.payload.fullImageHeight = nextLayout.fullImageHeight;
    rec.payload.isScrollableLongPin = nextLayout.isScrollableLongPin;
    rec.payload.exactOrigin = false;
    rec.payload.physPad = null;

    setPinExactBounds(rec, pos.x, pos.y, nextLayout.imgW + PIN_PAD * 2, nextLayout.imgH + PIN_PAD * 2);
    return {
      ok: true,
      modeRequested: wantScroll ? "scroll" : "fit",
      isScrollableLongPin: nextLayout.isScrollableLongPin,
      width: nextLayout.imgW,
      height: nextLayout.imgH,
      fullImageHeight: nextLayout.fullImageHeight
    };
  });

  ipcMain.on("pin-show-context-menu", (event, { kind, ocrEnabled, natW, natH }) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (!rec) return;
    const sendCmd = (cmd) => {
      if (rec.win && !rec.win.isDestroyed()) rec.win.webContents.send("pin-menu-cmd", cmd);
    };
    const isImage = kind === "image";
    const template = [];
    if (isImage) {
      let disp = null;
      try {
        disp = electron.screen.getDisplayMatching(rec.win.getBounds());
      } catch {
        disp = electron.screen.getPrimaryDisplay();
      }
      const wa = disp?.workArea || { x: 0, y: 0, width: 1920, height: 1040 };
      const sf = disp?.scaleFactor || 1;
      const srcNatW = Number(natW) > 1 ? Number(natW) : Number(rec.payload.naturalWidth);
      const srcNatH = Number(natH) > 1 ? Number(natH) : Number(rec.payload.naturalHeight);
      const rawW = srcNatW > 1 ? Math.max(12, Math.round(srcNatW / sf)) : rec.payload.width;
      const rawH = srcNatH > 1 ? Math.max(12, Math.round(srcNatH / sf)) : rec.payload.fullImageHeight || rec.payload.height;
      const scrollCandidate = computeScrollViewportSize({ rawW, rawH, workArea: wa, pinPad: PIN_PAD });
      const viewModeItems = [];
      if (rec.payload.isScrollableLongPin) {
        viewModeItems.push({ label: "完整显示整图（适应屏幕）", click: () => sendCmd("mode-fit") });
      } else if (scrollCandidate.isScrollableLongPin) {
        viewModeItems.push({ label: "切换为长图滚动浏览", click: () => sendCmd("mode-scroll") });
      }

      template.push(
        { label: ocrEnabled ? "关闭原位识字划词 (O)" : "原位识字划词 (O)", click: () => sendCmd("live-ocr") },
        { label: "在工作台中打开", click: () => sendCmd("open-studio") },
        { type: "separator" },
        { label: "复制图像 (Ctrl+C)", click: () => sendCmd("copy-img") },
        { label: "复制全部识别文字", click: () => sendCmd("copy-all-text") },
        { label: "保存图像 (Ctrl+S)", click: () => sendCmd("save-img") },
        { type: "separator" },
        ...viewModeItems,
        { label: "还原 100% 大小", click: () => sendCmd("zoom-100") },
        { label: "逆时针旋转 90° (1)", click: () => sendCmd("rotate-ccw") },
        { label: "顺时针旋转 90° (2)", click: () => sendCmd("rotate-cw") },
        { label: "水平镜像翻转 (3)", click: () => sendCmd("flip-h") },
        { label: "垂直镜像翻转 (4)", click: () => sendCmd("flip-v") },
        { label: "缩略图模式切换", click: () => sendCmd("thumbnail") },
        { type: "separator" }
      );
    } else {
      template.push(
        { label: "复制内容 (Ctrl+C)", click: () => sendCmd("copy-all-text") },
        { label: "在工作台中搜索", click: () => sendCmd("open-studio") },
        { type: "separator" }
      );
    }
    template.push({ label: "销毁贴图 (Esc)", click: () => sendCmd("close") });

    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: rec.win });
  });

  ipcMain.on("pin-set-opacity", (event, opacity01) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      win.setOpacity(Math.min(1, Math.max(0.15, Number(opacity01) || 1)));
    }
  });

  ipcMain.on("paster-ready", async (event) => {
    const rec = getPinRecordByWebContents(event.sender);
    if (rec && rec.win && !rec.win.isDestroyed() && !rec.hiddenByToggle) {
      if (rec.exactPhysWinBounds && !rec.hasZoomedOrRotated) {
        await screenDaemon.setWindowPhysicalBounds(rec.win, rec.exactPhysWinBounds);
      }
      rec.win.show();
      if (rec.exactPhysWinBounds && !rec.hasZoomedOrRotated) {
        await screenDaemon.setWindowPhysicalBounds(rec.win, rec.exactPhysWinBounds);
      }
      if (rec.payload?.kind === "image") {
        setTimeout(() => {
          if (!rec.win || rec.win.isDestroyed()) return;
          const fp = ensurePinProxyFilePath(rec);
          if (fp) screenDaemon.preloadPinProxyImage(rec.win, fp);
        }, 30);
      }
    }
  });

  ipcMain.on("pin-close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.handle("pin-copy-image", async (_e, input) => {
    if (input && typeof input === "object" && input.imageFilePath && fs.existsSync(input.imageFilePath)) {
      return { ok: await writeClipboardPngBuffer(fs.readFileSync(input.imageFilePath)) };
    }
    const dataUrl = typeof input === "string" ? input : input?.imageDataUrl;
    return { ok: await writeClipboardDataUrlPng(dataUrl) };
  });
  ipcMain.handle("pin-copy-text", async (_e, text) => ({ ok: await writeClipboardText(text) }));
  ipcMain.handle("pin-save-image", async (_e, input) => {
    if (input && typeof input === "object" && input.imageFilePath && fs.existsSync(input.imageFilePath)) {
      return await savePngBuffer(fs.readFileSync(input.imageFilePath), "Pin");
    }
    const dataUrl = typeof input === "string" ? input : input?.imageDataUrl;
    return await savePngDataUrl(dataUrl, "Pin");
  });
  ipcMain.handle("pin-run-ocr", async (_e, input) => await runHeadlessOcr(input));

  ipcMain.on("pin-open-in-studio", (_e, { imageDataUrl, imageFilePath, textContent, query, forceType }) => {
    if (imageDataUrl || imageFilePath) {
      sendStudioPayload({
        mode: "image-ocr",
        imageDataUrl: imageDataUrl || null,
        imageFilePath: imageFilePath || null,
        initialQuery: query || ""
      });
    } else {
      sendStudioPayload({
        mode: "text-search",
        text: query || textContent || "",
        autoSearch: Boolean(query || textContent)
      });
    }
    const q = query || (!(imageDataUrl || imageFilePath) ? textContent : "");
    if (q) {
      openSearchInStudio({ query: q, forceType: forceType || null, newTab: false });
    }
  });

  ipcMain.on("trigger-search", (_e, { query, engineId, forceType, newTab, preserveFocus }) => {
    openSearchInStudio({
      query,
      engineId,
      forceType,
      newTab: Boolean(newTab),
      focusWindow: !preserveFocus
    });
  });

  // Studio & Headless OCR IPC
  ipcMain.handle("studio-get-init-info", () => ({
    ppocrDir: PPOCR_DIR,
    iconPath: ICON_PNG,
    config,
    hotkeyStatus,
    resolvedTheme: getResolvedTheme()
  }));

  ipcMain.on("studio-ocr-ready", (_e, status) => {
    ocrStatus = { ...ocrStatus, ...status };
    refreshTrayMenu();
  });

  ipcMain.on("headless-ocr-done", (_e, { reqId, ok, result, error }) => {
    const pending = pendingHeadlessOcr.get(reqId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingHeadlessOcr.delete(reqId);
    if (ok) pending.resolve(result);
    else pending.reject(new Error(error || "OCR failed"));
  });

  ipcMain.handle("clipboard-write-text", async (_e, text) => ({ ok: await writeClipboardText(text) }));
  ipcMain.handle("clipboard-write-image", async (_e, dataUrl) => ({ ok: await writeClipboardDataUrlPng(dataUrl) }));

  ipcMain.on("studio-prepare-drag-file", (_e, input) => {
    ensureDragSearchPngSync(input);
  });

  ipcMain.on("studio-start-image-drag", (event, payload) => {
    const prep = ensureDragSearchPngSync(payload);
    if (!prep || !prep.filePath || !prep.icon) return;
    try {
      event.sender.startDrag({
        file: prep.filePath,
        icon: prep.icon
      });
    } catch {}
  });

  ipcMain.on("studio-visual-search", async (_e, { imageDataUrl, imageFilePath, visualEngine }) => {
    if (imageFilePath && fs.existsSync(imageFilePath)) {
      await writeClipboardPngBuffer(fs.readFileSync(imageFilePath));
    } else if (imageDataUrl) {
      await writeClipboardDataUrlPng(imageDataUrl);
    }
    const prep = ensureDragSearchPngSync({ imageDataUrl, imageFilePath });
    launchVisualSearchWithAutoUpload({
      filePath: prep ? prep.filePath : null,
      visualEngine: visualEngine || "google_lens"
    });
  });

  ipcMain.on("studio-visual-search-file", (_e, { filePath, visualEngine }) => {
    if (!filePath || !fs.existsSync(filePath)) return;
    launchVisualSearchWithAutoUpload({
      filePath,
      visualEngine: visualEngine || "google_lens"
    });
  });

  ipcMain.on("studio-trigger-snip", async (_e, mode) => {
    if (studioWin && !studioWin.isDestroyed() && studioWin.isVisible()) {
      restoreStudioOnCancel = true;
      // Instant alpha=0 + DwmFlush (0ms vanish, zero position shift, works even when maximized!)
      try { studioWin.setOpacity(0); } catch {}
      await screenDaemon.dwmFlush();
      try { studioWin.hide(); } catch {}
      startSnipSession(mode || "instant-ocr");
    } else {
      restoreStudioOnCancel = false;
      startSnipSession(mode || "instant-ocr");
    }
  });

  ipcMain.on("studio-open-prefs", () => openPreferencesWindow());

  ipcMain.on("studio-toggle-theme", () => {
    const next = getResolvedTheme() === "dark" ? "light" : "dark";
    config = saveConfig({ ...config, general: { ...config.general, theme: next } });
    applyThemePreference(next);
  });

  ipcMain.on("studio-save-auto-chunk", (_e, enabled) => {
    config = saveConfig({
      ...config,
      search: { ...(config.search || {}), autoChunkTranslate: Boolean(enabled) }
    });
    if (prefsWin && !prefsWin.isDestroyed()) {
      prefsWin.webContents.send("prefs-external-update", config, { changedKeys: ["search.autoChunkTranslate"] });
    }
  });

  ipcMain.on("studio-pin-current-image", (_e, { imageDataUrl, imageFilePath }) => {
    if (!imageDataUrl && !imageFilePath) return;
    getImageDimensionsFromDataUrl(imageDataUrl, imageFilePath).then((sz) => {
      const disp = electron.screen.getPrimaryDisplay();
      const sf = disp.scaleFactor || 1;
      const rawW = Math.max(12, Math.round(sz.width / sf));
      const rawH = Math.max(12, Math.round(sz.height / sf));
      const fileSrc = imageFilePath && fs.existsSync(imageFilePath)
        ? `${pathToFileURL(imageFilePath).href}?t=${Date.now()}`
        : null;
      createPinWindow({
        kind: "image",
        imageDataUrl: imageDataUrl || null,
        imageSrc: fileSrc || imageDataUrl,
        imageFilePath: imageFilePath || null,
        naturalWidth: sz.width,
        naturalHeight: sz.height,
        scaleFactor: sf,
        x: disp.workArea.x + 120,
        y: disp.workArea.y + 120,
        width: rawW,
        height: rawH,
        maxInitialW: 560,
        exactOrigin: false,
        autoOcr: sz.height <= 2400
      });
    });
  });

  ipcMain.on("browser-update-bounds", (_e, bounds) => {
    lastBrowserBounds = { ...lastBrowserBounds, ...bounds };
    syncActiveSearchTabBounds();
  });

  ipcMain.on("browser-update-bounds-sync", (e, bounds) => {
    lastBrowserBounds = { ...lastBrowserBounds, ...bounds };
    syncActiveSearchTabBounds();
    e.returnValue = true;
  });

  ipcMain.handle("browser-drag-freeze", async (_e, { dragSeq = 0, prewarm = false } = {}) => {
    const seq = Number(dragSeq) || 0;
    if (!prewarm && seq <= lastEndedBrowserDragSeq) return { ok: false, stale: true };
    if (!studioWin || studioWin.isDestroyed() || !studioWin.isVisible() || !activeSearchTabId) {
      return { ok: false };
    }
    const tab = searchTabs.get(activeSearchTabId);
    if (!tab || !tab.view?.webContents || tab.view.webContents.isDestroyed()) {
      return { ok: false };
    }
    try {
      const b = tab.view.getBounds();
      const cap = await tab.view.webContents.capturePage();
      if (!prewarm && seq <= lastEndedBrowserDragSeq) return { ok: false, stale: true };
      const jpg = cap.toJPEG(88);
      if (!Buffer.isBuffer(jpg) || jpg.length === 0) return { ok: false };
      return {
        ok: true,
        dragSeq: seq,
        tabId: activeSearchTabId,
        width: Math.max(120, Math.round(b.width || lastBrowserBounds.width)),
        height: Math.max(120, Math.round(b.height || lastBrowserBounds.height)),
        dataUrl: `data:image/jpeg;base64,${jpg.toString("base64")}`
      };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.on("browser-drag-hide", (e, { dragSeq = 0 } = {}) => {
    const seq = Number(dragSeq) || 0;
    if (seq <= lastEndedBrowserDragSeq) {
      e.returnValue = false;
      return;
    }
    browserSplitDragging = true;
    // Detach ONCE at drag start so native WebContentsView NEVER paints over leftPane or steals mouseMove/mouseUp!
    detachAllSearchViews();
    e.returnValue = true;
  });

  ipcMain.on("browser-drag-end", (_e, { dragSeq = 0, bounds = null } = {}) => {
    const seq = Number(dragSeq) || 0;
    if (seq > lastEndedBrowserDragSeq) lastEndedBrowserDragSeq = seq;
    browserSplitDragging = false;
    if (bounds && typeof bounds === "object") {
      lastBrowserBounds = { ...lastBrowserBounds, ...bounds };
    }
    lastAppliedBrowserBounds = null;
    syncActiveSearchTabBounds();
  });

  ipcMain.on("browser-open-search", (_e, opts) => openSearchInStudio(opts || {}));

  ipcMain.on("browser-switch-tab", (_e, tabId) => {
    if (searchTabs.has(tabId)) {
      activeSearchTabId = tabId;
      syncActiveSearchTabBounds();
      broadcastTabsToStudio();
    }
  });

  ipcMain.on("browser-close-tab", (_e, tabId) => {
    closeStudioSearchTabById(tabId, { syncUi: true });
  });

  ipcMain.on("browser-nav", (_e, action) => {
    const tab = activeSearchTabId ? searchTabs.get(activeSearchTabId) : null;
    if (!tab) return;
    const wc = tab.view.webContents;
    if (action === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === "reload") wc.reload();
    else if (action === "external" && tab.url) shell.openExternal(tab.url);
  });

  // Preferences IPC (Startup + Default Save Dir + Theme + Hotkeys)
  ipcMain.handle("prefs-get-state", () => {
    config.general.launchAtLogin = readLaunchAtLoginRegistry();
    return {
      config,
      hotkeyStatus,
      ocrStatus,
      iconPath: ICON_PNG,
      defaultCapturesDir: SAVED_DIR,
      defaultAiTranslatePrompt: DEFAULT_AI_TRANSLATE_PROMPT,
      resolvedTheme: getResolvedTheme()
    };
  });

  ipcMain.handle("prefs-choose-save-dir", async () => {
    const res = await dialog.showOpenDialog(prefsWin || undefined, {
      title: "选择默认截图保存位置",
      defaultPath: getEffectiveSaveDir(config),
      properties: ["openDirectory", "createDirectory"]
    });
    if (!res.canceled && res.filePaths && res.filePaths[0]) {
      return { ok: true, dir: res.filePaths[0] };
    }
    return { ok: false };
  });

  ipcMain.handle("prefs-open-save-dir", async (_e, dirPath) => {
    const target = dirPath || getEffectiveSaveDir(config);
    try {
      fs.mkdirSync(target, { recursive: true });
      await shell.openPath(target);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("prefs-patch-config", (_e, patch) => {
    const changedKeys = [];
    const next = {
      ...config,
      general: { ...(config.general || {}) },
      snip: { ...(config.snip || {}) },
      search: { ...(config.search || {}) }
    };
    if (patch?.general && typeof patch.general.theme === "string") {
      next.general.theme = patch.general.theme;
      changedKeys.push("general.theme");
    }
    if (patch?.snip && typeof patch.snip.quality === "string") {
      next.snip.quality = normalizeQualityId(patch.snip.quality);
      changedKeys.push("snip.quality");
    }
    if (changedKeys.length === 0) return { ok: true, config, resolvedTheme: getResolvedTheme() };

    config = saveConfig(next);
    const resolvedTheme = changedKeys.includes("general.theme")
      ? applyThemePreference(config.general.theme)
      : getResolvedTheme();
    const meta = { changedKeys };
    if (studioWin && !studioWin.isDestroyed()) {
      studioWin.webContents.send("config-updated", config, meta);
    }
    for (const entry of residentSnippers.values()) {
      if (entry && entry.win && !entry.win.isDestroyed()) {
        entry.win.webContents.send("config-updated", config, meta);
      }
    }
    for (const rec of pinWindows.values()) {
      if (rec.win && !rec.win.isDestroyed()) {
        rec.win.webContents.send("config-updated", config, meta);
      }
    }
    return { ok: true, config, resolvedTheme };
  });

  ipcMain.handle("prefs-save-config", (_e, nextCfg) => {
    const prevLaunch = readLaunchAtLoginRegistry();
    const wantLaunch = Boolean(nextCfg?.general?.launchAtLogin);
    config = saveConfig(nextCfg);
    if (wantLaunch !== prevLaunch) {
      applyLaunchAtLogin(wantLaunch);
    }
    const resolvedTheme = applyThemePreference(config.general?.theme || "light");
    const hk = registerAllHotkeys();

    if (studioWin && !studioWin.isDestroyed()) {
      studioWin.webContents.send("config-updated", config);
    }
    for (const entry of residentSnippers.values()) {
      if (entry && entry.win && !entry.win.isDestroyed()) {
        entry.win.webContents.send("config-updated", config);
      }
    }
    for (const rec of pinWindows.values()) {
      if (rec.win && !rec.win.isDestroyed()) {
        rec.win.webContents.send("config-updated", config);
      }
    }
    return { ok: true, config, hotkeyStatus: hk, resolvedTheme };
  });

  ipcMain.handle("prefs-rebind-hotkeys", () => ({ ok: true, hotkeyStatus: registerAllHotkeys() }));
}

/* =========================================================================
 * 8. Optional Localhost Verification Server (--test-port <port>)
 * ========================================================================= */
function startTestControlServer(port) {
  const srv = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const parsed = body ? JSON.parse(body) : {};
        if (req.url === "/status") {
          res.end(
            JSON.stringify({
              ok: true,
              version: app.getVersion(),
              pid: process.pid,
              ocrStatus,
              hotkeyStatus,
              residentSnipperCount: residentSnippers.size,
              pinCount: pinWindows.size,
              scrollActive: Boolean(scrollCaptureSession),
              general: config.general,
              resolvedTheme: getResolvedTheme(),
              tabs: serializeTabs()
            })
          );
          return;
        }
        if (req.url === "/test-quality-export") {
          const outDir = parsed.outDir || SNAP_DIR;
          fs.mkdirSync(outDir, { recursive: true });
          const targetWin = Array.from(residentSnippers.values()).find((e) => e.win && !e.win.isDestroyed())?.win;
          let srcPngBuf = null;
          if (parsed.imageDataUrl) {
            const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(parsed.imageDataUrl);
            if (m) srcPngBuf = Buffer.from(m[1], "base64");
          } else if (targetWin) {
            const cap = await targetWin.webContents.capturePage();
            srcPngBuf = cap.toPNG();
          }
          if (!srcPngBuf) {
            res.end(JSON.stringify({ ok: false, error: "no-source-png" }));
            return;
          }
          const results = {};
          for (const q of ["low", "medium", "high"]) {
            const enc = encodeScreenshotForQuality(srcPngBuf, {
              quality: q,
              nativeImage: electron.nativeImage
            });
            if (!enc || !enc.ok) {
              res.end(JSON.stringify({ ok: false, error: enc?.error || "encode-failed", quality: q }));
              return;
            }
            const fpath = path.join(outDir, `quality_${q}.${enc.ext}`);
            fs.writeFileSync(fpath, enc.buffer);
            const dpiInfo = enc.format === "png" ? readPngDpi(enc.buffer) : readJpegDpi(enc.buffer);
            results[q] = {
              format: enc.format,
              ext: enc.ext,
              bytes: enc.buffer.length,
              dpi: dpiInfo,
              filePath: fpath
            };
          }
          res.end(JSON.stringify({ ok: true, currentConfigQuality: config.snip?.quality || "high", results }));
          return;
        }
        if (req.url === "/scroll-state") {
          let actionResult = null;
          if (parsed.cmd === "start") {
            let snipRes = null;
            if (!snipperActive) {
              snipRes = await startSnipSession("normal");
              await new Promise((r) => setTimeout(r, 80));
            }
            const firstEntry = Array.from(residentSnippers.values()).find((e) => e.win && !e.win.isDestroyed());
            if (firstEntry) {
              const rectArg = parsed.rect ? JSON.stringify(parsed.rect) : "null";
              const jsRes = await firstEntry.win.webContents.executeJavaScript(`(async () => {
                const r = ${rectArg};
                if (r) {
                  sel = snapRectToPhys(clampRectToScreen(r));
                  phase = "locked";
                  renderUi(true);
                } else if (!sel) {
                  sel = snapRectToPhys({ x: 120, y: 120, w: Math.min(520, viewCssW - 260), h: Math.min(420, viewCssH - 220) });
                  phase = "locked";
                  renderUi(true);
                }
                await startLongScreenshotMode();
                return { phase, scrollBusy, sel, toast: document.getElementById("snip-toast")?.textContent || "" };
              })()`);
              actionResult = { snipRes, jsRes };
            } else {
              actionResult = { snipRes, error: "no-resident-snipper" };
            }
          } else if (parsed.cmd === "finalize") {
            actionResult = await finalizeActiveScrollCapture();
          } else if (parsed.cmd === "inspect-trim-ui") {
            const targetWin =
              scrollCaptureSession?.snipperWin ||
              Array.from(residentSnippers.values()).find((e) => e.win && !e.win.isDestroyed())?.win;
            if (targetWin && !targetWin.isDestroyed()) {
              const topArg = typeof parsed.setCropTop === "number" ? parsed.setCropTop : "null";
              const botArg = typeof parsed.setCropBottom === "number" ? parsed.setCropBottom : "null";
              actionResult = await targetWin.webContents.executeJavaScript(`(async () => {
                if (${topArg} !== null || ${botArg} !== null) {
                  window.__hcutSetScrollTrimRange(
                    ${topArg} !== null ? ${topArg} : undefined,
                    ${botArg} !== null ? ${botArg} : undefined
                  );
                  await new Promise((r) => requestAnimationFrame(r));
                }
                const modal = document.getElementById("scroll-trim-modal");
                const topH = document.getElementById("trim-handle-top");
                const botH = document.getElementById("trim-handle-bot");
                const railBox = document.getElementById("trim-rail-box");
                const badge = document.getElementById("trim-dim-badge");
                const resetBtn = document.getElementById("btn-trim-reset");
                const lblTop = document.getElementById("trim-lbl-top");
                const lblBot = document.getElementById("trim-lbl-bot");
                const rOf = (el) => {
                  if (!el) return null;
                  const r = el.getBoundingClientRect();
                  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
                };
                return {
                  phase,
                  modalVisible: Boolean(modal && !modal.classList.contains("hidden")),
                  dimBadgeText: badge ? badge.textContent : "",
                  resetDisabled: resetBtn ? Boolean(resetBtn.disabled) : null,
                  lblTop: lblTop ? lblTop.textContent : "",
                  lblBot: lblBot ? lblBot.textContent : "",
                  topHandleRect: rOf(topH),
                  botHandleRect: rOf(botH),
                  railBoxRect: rOf(railBox),
                  activeFrameRect: rOf(document.getElementById("trim-active-frame"))
                };
              })()`);
              if (parsed.screenshotPath) {
                await new Promise((r) => setTimeout(r, 120));
                const img = await targetWin.webContents.capturePage();
                fs.writeFileSync(parsed.screenshotPath, img.toPNG());
              }
            }
          } else if (parsed.cmd === "test-trim-drag") {
            const targetWin =
              scrollCaptureSession?.snipperWin ||
              Array.from(residentSnippers.values()).find((e) => e.win && !e.win.isDestroyed())?.win;
            if (targetWin && !targetWin.isDestroyed()) {
              const wc = targetWin.webContents;
              const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
              const sendMouse = (type, x, y, extra = {}) => {
                wc.sendInputEvent({
                  type,
                  x: Math.round(x),
                  y: Math.round(y),
                  button: "left",
                  clickCount: type === "mouseDown" || type === "mouseUp" ? 1 : 0,
                  ...extra
                });
              };

              // 0. Check geometry + click "看顶部" to reproduce Astra P1 #1 scenario (pill center inside top 48px edge!)
              const prep = await wc.executeJavaScript(`(async () => {
                const modal = document.getElementById("scroll-trim-modal");
                const topH = document.getElementById("trim-handle-top");
                const botH = document.getElementById("trim-handle-bot");
                const topPill = topH?.querySelector(".stm-trim-pill");
                const topLine = topH?.querySelector(".stm-trim-line");
                const botPill = botH?.querySelector(".stm-trim-pill");
                const botLine = botH?.querySelector(".stm-trim-line");
                if (!modal || modal.classList.contains("hidden") || !topH || !botH) return { ok: false };
                // Move top cut line slightly down first so upward auto-scroll would actually drift if P1 #1 existed!
                const initTop = Math.min(Math.round(trimState.fullPhysH * 0.25), 240);
                window.__hcutSetScrollTrimRange(initTop, trimState.fullPhysH);
                document.getElementById("btn-trim-jump-top")?.click();
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                const pt = topPill.getBoundingClientRect();
                const lt = topLine.getBoundingClientRect();
                const pb = botPill.getBoundingClientRect();
                const lb = botLine.getBoundingClientRect();
                return {
                  ok: true,
                  initTop,
                  fullPhysW: trimState.fullPhysW,
                  fullPhysH: trimState.fullPhysH,
                  topPillClearOfLine: pt.bottom <= lt.top + 0.5,
                  botPillClearOfLine: pb.top >= lb.bottom - 0.5,
                  pillGapTopPx: Math.round((lt.top - pt.bottom) * 10) / 10,
                  pillGapBotPx: Math.round((pb.top - lb.bottom) * 10) / 10,
                  topClickX: pt.left + pt.width * 0.5,
                  topClickY: pt.top + pt.height * 0.5,
                  topHitTag: (() => {
                    const el = document.elementFromPoint(pt.left + pt.width * 0.5, pt.top + pt.height * 0.5);
                    return el ? (el.id || el.className || el.tagName) : "null";
                  })(),
                  hasFocus: document.hasFocus(),
                  modalBackdropFilter: getComputedStyle(modal).backdropFilter
                };
              })()`);

              if (!prep || !prep.ok) {
                actionResult = { ok: false, error: "trim-modal-not-visible" };
              } else {
                // 1. REAL Chromium sendInputEvent: press & hold TOP PILL still for 180ms (~10 frames) after "看顶部"
                try { targetWin.focus(); } catch {}
                await sleep(30);
                sendMouse("mouseMove", prep.topClickX, prep.topClickY);
                await sleep(20);
                sendMouse("mouseDown", prep.topClickX, prep.topClickY);
                await sleep(180);
                const holdCheck = await wc.executeJavaScript(`({
                  dragging: trimState.dragging,
                  cropTopPhys: trimState.cropTopPhys,
                  driftWhileHeld: trimState.cropTopPhys - ${prep.initTop},
                  hasFocus: document.hasFocus(),
                  topHitTag: ${JSON.stringify(prep.topHitTag)},
                  topClick: [${Math.round(prep.topClickX)}, ${Math.round(prep.topClickY)}]
                })`);

                // 2. REAL Chromium drag downward + release INSIDE #scroll-trim-modal
                const visualCountBeforeRealDrag = await wc.executeJavaScript(`trimState.perfVisualUpdateCount`);
                for (let step = 1; step <= 20; step++) {
                  sendMouse("mouseMove", prep.topClickX, prep.topClickY + step * 5, { modifiers: ["leftButtonDown"] });
                  await sleep(8);
                }
                const finalReleaseY = prep.topClickY + 115;
                sendMouse("mouseUp", prep.topClickX, finalReleaseY);
                await sleep(60);
                const afterTopRelease = await wc.executeJavaScript(`(async () => {
                  const snap0 = trimState.cropTopPhys;
                  const drag0 = trimState.dragging;
                  const cls0 = document.getElementById("trim-handle-top").classList.contains("dragging");
                  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
                  return {
                    cropTopPhys: snap0,
                    cropTopStable4Frames: trimState.cropTopPhys === snap0,
                    draggingAfterUp: drag0,
                    hasDraggingClassAfterUp: cls0,
                    visualUpdatesDuringDrag: trimState.perfVisualUpdateCount - ${visualCountBeforeRealDrag}
                  };
                })()`);

                // 3. Real stray mouseMove AFTER release must NOT move handle
                sendMouse("mouseMove", prep.topClickX, finalReleaseY + 120);
                await sleep(50);
                const cropAfterStray = await wc.executeJavaScript(`trimState.cropTopPhys`);

                // 4. Scroll to bottom ("看底部") + REAL Chromium drag upward on BOTTOM PILL + release
                const botPrep = await wc.executeJavaScript(`(async () => {
                  document.getElementById("btn-trim-jump-bot")?.click();
                  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                  const pb = document.querySelector("#trim-handle-bot .stm-trim-pill").getBoundingClientRect();
                  return {
                    botStartCrop: trimState.cropBottomPhys,
                    botClickX: pb.left + pb.width * 0.5,
                    botClickY: pb.top + pb.height * 0.5
                  };
                })()`);
                sendMouse("mouseMove", botPrep.botClickX, botPrep.botClickY);
                await sleep(20);
                sendMouse("mouseDown", botPrep.botClickX, botPrep.botClickY);
                await sleep(40);
                const botJumpAfterDown = await wc.executeJavaScript(`trimState.cropBottomPhys - ${botPrep.botStartCrop}`);
                for (let step = 1; step <= 14; step++) {
                  sendMouse("mouseMove", botPrep.botClickX, botPrep.botClickY - step * 6, { modifiers: ["leftButtonDown"] });
                  await sleep(8);
                }
                sendMouse("mouseUp", botPrep.botClickX, botPrep.botClickY - 90);
                await sleep(60);
                const afterBotRelease = await wc.executeJavaScript(`({
                  botCropAfterDrag: trimState.cropBottomPhys,
                  botDraggingAfterUp: trimState.dragging
                })`);

                // 5. REAL Chromium drag on Minimap #rail-handle-top across multiple moves + release
                const railPrep = await wc.executeJavaScript(`(() => {
                  const r = document.getElementById("rail-handle-top").getBoundingClientRect();
                  const box = document.getElementById("trim-rail-box").getBoundingClientRect();
                  return {
                    railStartCrop: trimState.cropTopPhys,
                    rx: r.left + r.width * 0.5,
                    ry: r.top + r.height - 3,
                    boxH: box.height
                  };
                })()`);
                sendMouse("mouseMove", railPrep.rx, railPrep.ry);
                await sleep(20);
                sendMouse("mouseDown", railPrep.rx, railPrep.ry);
                await sleep(20);
                const railStepPx = Math.max(8, Math.round(railPrep.boxH * 0.14));
                sendMouse("mouseMove", railPrep.rx, railPrep.ry - railStepPx, { modifiers: ["leftButtonDown"] });
                await sleep(30);
                sendMouse("mouseUp", railPrep.rx, railPrep.ry - railStepPx);
                await sleep(50);
                const afterRailDrag = await wc.executeJavaScript(`({
                  railCropAfterDrag: trimState.cropTopPhys,
                  railMoved: trimState.cropTopPhys !== ${railPrep.railStartCrop},
                  railDraggingAfterUp: trimState.dragging
                })`);

                // 6. Synthetic edge-case probes: (a) 120-move single-frame burst coalesces to <= 1 visual update,
                // (b) non-active pointerId pointerup CANNOT terminate active drag,
                // (c) pointerup finalClientY commits exact final Y,
                // (d) missed-pointerup buttons=0 failsafe releases cleanly.
                const synthChecks = await wc.executeJavaScript(`(async () => {
                  const topPill = document.querySelector("#trim-handle-top .stm-trim-pill");
                  document.getElementById("btn-trim-jump-top")?.click();
                  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                  const pr = topPill.getBoundingClientRect();
                  const y0 = pr.top + pr.height * 0.5;
                  topPill.dispatchEvent(new PointerEvent("pointerdown", {
                    bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 41, clientX: pr.left + 10, clientY: y0
                  }));
                  // Secondary pointerId=99 pointerup MUST NOT cancel active pointerId=41 drag!
                  window.dispatchEvent(new PointerEvent("pointerup", {
                    bubbles: true, cancelable: true, button: 0, buttons: 0, pointerId: 99, clientX: pr.left + 10, clientY: y0
                  }));
                  const survivedForeignPointerUp = trimState.dragging === "main-top";

                  // 120 rapid pointermove events in same frame -> must dispatch fast & coalesce to <= 1 visual update!
                  const vBefore = trimState.perfVisualUpdateCount;
                  const t0 = performance.now();
                  for (let i = 1; i <= 120; i++) {
                    window.dispatchEvent(new PointerEvent("pointermove", {
                      bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 41, clientX: pr.left + 10, clientY: y0 + i * 0.5
                    }));
                  }
                  const burstDispatchMs = Math.round((performance.now() - t0) * 100) / 100;
                  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                  const visualUpdatesFor120Moves = trimState.perfVisualUpdateCount - vBefore;
                  const cropBeforeFinalUp = trimState.cropTopPhys;

                  // Release at +15px beyond last move -> finalClientY on pointerup MUST be committed!
                  window.dispatchEvent(new PointerEvent("pointerup", {
                    bubbles: true, cancelable: true, button: 0, buttons: 0, pointerId: 41, clientX: pr.left + 10, clientY: y0 + 75
                  }));
                  const pointerUpCommittedFinalY = trimState.cropTopPhys > cropBeforeFinalUp;
                  const releasedCleanly = trimState.dragging === null;

                  // Missed-pointerup failsafe (active pointerId=42 receives buttons=0 move)
                  const pr2 = topPill.getBoundingClientRect();
                  const y1 = pr2.top + pr2.height * 0.5;
                  topPill.dispatchEvent(new PointerEvent("pointerdown", {
                    bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 42, clientX: pr2.left + 10, clientY: y1
                  }));
                  window.dispatchEvent(new PointerEvent("pointermove", {
                    bubbles: true, cancelable: true, button: 0, buttons: 0, pointerId: 42, clientX: pr2.left + 10, clientY: y1
                  }));
                  const failsafeReleased = trimState.dragging === null;

                  return {
                    survivedForeignPointerUp,
                    burstDispatchMs,
                    visualUpdatesFor120Moves,
                    pointerUpCommittedFinalY,
                    releasedCleanly,
                    failsafeReleased,
                    finalCropTop: trimState.cropTopPhys,
                    finalCropBot: trimState.cropBottomPhys
                  };
                })()`);

                // 7. Nested F1 guard during scroll-done (Astra P1 #3): startSnipSession must refuse & keep modal intact!
                const nestedGuard = await startSnipSession("normal");
                const modalStillVisibleAfterF1 = await wc.executeJavaScript(
                  `Boolean(phase === "scroll-done" && !document.getElementById("scroll-trim-modal")?.classList.contains("hidden"))`
                );

                const checks = {
                  pillsClearOfLines: prep.topPillClearOfLine && prep.botPillClearOfLine,
                  noDriftWhileHeld: holdCheck.dragging === "main-top" && holdCheck.driftWhileHeld === 0,
                  topRealDragMovedAndReleased:
                    afterTopRelease.cropTopPhys > prep.initTop &&
                    afterTopRelease.draggingAfterUp === null &&
                    !afterTopRelease.hasDraggingClassAfterUp &&
                    afterTopRelease.cropTopStable4Frames &&
                    cropAfterStray === afterTopRelease.cropTopPhys,
                  botRealDragZeroJumpAndReleased:
                    botJumpAfterDown === 0 &&
                    afterBotRelease.botCropAfterDrag < botPrep.botStartCrop &&
                    afterBotRelease.botDraggingAfterUp === null,
                  railRealDragMovedAndReleased:
                    afterRailDrag.railMoved && afterRailDrag.railDraggingAfterUp === null,
                  foreignPointerIsolated: synthChecks.survivedForeignPointerUp,
                  singleRafCoalesced: synthChecks.visualUpdatesFor120Moves <= 1,
                  finalUpCommitted: synthChecks.pointerUpCommittedFinalY && synthChecks.releasedCleanly,
                  missedUpFailsafeWorked: synthChecks.failsafeReleased,
                  nestedF1BlockedCleanly:
                    nestedGuard?.ok === false && nestedGuard?.scrollSessionActive === true && modalStillVisibleAfterF1,
                  noBackdropBlur: prep.modalBackdropFilter === "none"
                };
                const allPassed = Object.values(checks).every(Boolean);

                actionResult = {
                  ok: allPassed,
                  checks,
                  fullPhysW: prep.fullPhysW,
                  fullPhysH: prep.fullPhysH,
                  pillGapTopPx: prep.pillGapTopPx,
                  pillGapBotPx: prep.pillGapBotPx,
                  holdCheck,
                  afterTopRelease,
                  botJumpAfterDown,
                  afterBotRelease,
                  afterRailDrag,
                  synthChecks,
                  nestedGuard,
                  modalStillVisibleAfterF1,
                  modalBackdropFilter: prep.modalBackdropFilter
                };
              }
            }
          } else if (parsed.cmd === "deliver") {
            actionResult = await deliverActiveScrollCapture(parsed.action || "copy", {
              cropTop: parsed.cropTop,
              cropBottom: parsed.cropBottom
            });
          } else if (parsed.cmd === "cancel") {
            actionResult = await cancelActiveScrollCapture();
          }

          res.end(
            JSON.stringify({
              ok: true,
              version: app.getVersion(),
              active: Boolean(scrollCaptureSession),
              snipperActive,
              tempShortcutsRegistered: Array.from(registeredScrollTempKeys),
              state: scrollCaptureSession
                ? serializeScrollSessionState(scrollCaptureSession, Boolean(parsed.includePreview))
                : null,
              lastSession: lastScrollSessionSummary,
              actionResult
            })
          );
          return;
        }
        if (req.url === "/test-split-drag") {
          const sw = showStudioWindow();
          if (sw.webContents.isLoading() || !sw.webContents.getURL()) {
            await new Promise((r) => sw.webContents.once("did-finish-load", r));
          }
          const origBounds = sw.getBounds();
          let openedTabId = null;
          try {
            sw.setBounds({ x: origBounds.x, y: origBounds.y, width: 1280, height: 820 });
            // Open an offline data: URL search tab so we have a real live native WebContentsView without external network
            const sampleHtml = encodeURIComponent(
              "<!doctype html><html><body style='margin:0;background:#1f2937;color:#f8fafc;font:24px sans-serif;padding:24px;'>Live WebContentsView Test</body></html>"
            );
            const tab = openSearchInStudio({
              query: "split-drag-test",
              directUrl: `data:text/html;charset=utf-8,${sampleHtml}`,
              titlePrefix: "测试标签",
              newTab: true
            });
            openedTabId = tab?.tabId || tab?.id || null;
            await new Promise((r) => setTimeout(r, 450));

            const startInfo = await sw.webContents.executeJavaScript(`(() => {
              const r = document.getElementById('split-resizer').getBoundingClientRect();
              const s = document.getElementById('browser-slot').getBoundingClientRect();
              return { rx: Math.round(r.left + r.width / 2), ry: Math.round(r.top + r.height / 2), slotX: Math.round(s.left), slotW: Math.round(s.width) };
            })()`);

            sw.focus();
            await new Promise((r) => setTimeout(r, 40));
            // Hover resizer first (just like real mouse approach -> triggers 0ms prewarm snapshot!)
            sw.webContents.sendInputEvent({ type: "mouseMove", x: startInfo.rx, y: startInfo.ry });
            await new Promise((r) => setTimeout(r, 220));
            // Real Chromium input drag: right to x=780, left to x=410, right to x=680
            sw.webContents.sendInputEvent({ type: "mouseDown", x: startInfo.rx, y: startInfo.ry, button: "left", clickCount: 1 });
            await new Promise((r) => setTimeout(r, 40));

            const midStates = [];
            for (const targetX of [780, 410, 680]) {
              sw.webContents.sendInputEvent({ type: "mouseMove", x: targetX, y: startInfo.ry, button: "left" });
              await new Promise((r) => setTimeout(r, 40));
              const st = await sw.webContents.executeJavaScript(`(() => {
                const snap = document.getElementById('browser-drag-snapshot');
                const lp = document.getElementById('left-pane').getBoundingClientRect();
                const sl = document.getElementById('browser-slot').getBoundingClientRect();
                return {
                  leftW: Math.round(lp.width),
                  slotX: Math.round(sl.left),
                  slotW: Math.round(sl.width),
                  snapshotVisible: snap && !snap.classList.contains('hidden'),
                  resizingSplit: document.body.classList.contains('is-resizing-split')
                };
              })()`);
              midStates.push({ targetX, ...st, mainBrowserSplitDragging: browserSplitDragging, attachedTabDuringDrag: attachedSearchTabId });
            }

            sw.webContents.sendInputEvent({ type: "mouseUp", x: 680, y: startInfo.ry, button: "left", clickCount: 1 });
            await new Promise((r) => setTimeout(r, 150));

            const endState = await sw.webContents.executeJavaScript(`(() => {
              const snap = document.getElementById('browser-drag-snapshot');
              const lp = document.getElementById('left-pane').getBoundingClientRect();
              const sl = document.getElementById('browser-slot').getBoundingClientRect();
              return {
                leftW: Math.round(lp.width),
                slotX: Math.round(sl.left),
                slotY: Math.round(sl.top),
                slotW: Math.round(sl.width),
                slotH: Math.round(sl.height),
                snapshotHiddenAfterRelease: !snap || snap.classList.contains('hidden'),
                resizingClassCleared: !document.body.classList.contains('is-resizing-split')
              };
            })()`);

            const activeTab = activeSearchTabId ? searchTabs.get(activeSearchTabId) : null;
            const nativeViewBounds = activeTab ? activeTab.view.getBounds() : null;
            const nativeViewAttached = Boolean(activeTab && attachedSearchTabId === activeSearchTabId);
            res.end(
              JSON.stringify({
                ok: true,
                startInfo,
                midStates,
                endState,
                nativeViewBounds,
                nativeViewVisible: nativeViewAttached,
                mainBrowserSplitDraggingAfterRelease: browserSplitDragging,
                boundsDeltaX: nativeViewBounds ? Math.abs(nativeViewBounds.x - endState.slotX) : 999,
                boundsDeltaW: nativeViewBounds ? Math.abs(nativeViewBounds.width - endState.slotW) : 999
              })
            );
          } finally {
            if (openedTabId && searchTabs.has(openedTabId)) {
              closeStudioSearchTabById(openedTabId, { syncUi: true });
            }
            try { sw.setBounds(origBounds); sw.hide(); } catch {}
          }
          return;
        }
        if (req.url === "/test-studio-ui-layout") {
          const outDir = parsed.outDir;
          if (outDir) fs.mkdirSync(outDir, { recursive: true });
          const sw = showStudioWindow();
          if (sw.webContents.isLoading() || !sw.webContents.getURL()) {
            await new Promise((r) => sw.webContents.once("did-finish-load", r));
          }
          const origBounds = sw.getBounds();
          const origThemePref = config.general?.theme || "light";
          let pw = null;

          try {
            // Test real minimum window size (960x600) + narrowest 360px left pane, with auto-search paused so zero external network fires
            sw.setBounds({ x: origBounds.x, y: origBounds.y, width: 960, height: 600 });
            applyThemePreference("dark");
            const testCfg = { ...config, search: { ...(config.search || {}), autoSelectSearch: false } };
            if (parsed.imageDataUrl) {
              sw.webContents.send("studio-load-task", {
                mode: "image-ocr",
                imageDataUrl: parsed.imageDataUrl,
                config: testCfg,
                resolvedTheme: "dark"
              });
            }
            const ocrWaitStart = Date.now();
            let boxCount = 0;
            while (Date.now() - ocrWaitStart < 12000) {
              boxCount = await sw.webContents.executeJavaScript(
                `document.querySelectorAll('#studio-ocr-layer .ocr-line-guide').length`
              );
              if (boxCount >= 2) break;
              await new Promise((r) => setTimeout(r, 150));
            }
            if (boxCount < 2) {
              res.end(JSON.stringify({ ok: false, error: "insufficient-ocr-boxes", boxCount }));
              return;
            }
            await new Promise((r) => setTimeout(r, 200));

            // 1) Set 360px minimum left pane width, select all OCR lines via spatial Live-Text engine, show popover
            await sw.webContents.executeJavaScript(`(() => {
              const lp = document.getElementById('left-pane');
              lp.style.width = '360px';
              reportBrowserSlotBounds();
            })()`);
            await new Promise((r) => setTimeout(r, 120));

            await sw.webContents.executeJavaScript(`(() => {
              const model = studioOcrSelection.getModel();
              const sel = studioOcrSelection.selectRangeProgrammatically(0, 0, model.lines.length - 1, 9999);
              const unionRect = sel ? sel.unionRect : getDomSelectionUnionRect();
              const txt = sel ? sel.text : model.lines.map((l) => l.text).join('\\n');
              showFloatingEditBar(unionRect ? unionRect.right : 180, unionRect ? unionRect.bottom : 180, txt, { anchorRect: unionRect, source: 'image' });
            })()`);
            await new Promise((r) => setTimeout(r, 240));

            // Assert on SETTLED post-animation geometry!
            const settledMetrics = await sw.webContents.executeJavaScript(`(() => {
              const lp = document.getElementById('left-pane');
              const eb = document.getElementById('edit_b');
              const paneR = lp.getBoundingClientRect();
              const ebR = eb.getBoundingClientRect();
              const unionRect = getDomSelectionUnionRect();
              const edHdrR = document.querySelector('#editor-panel .card-header').getBoundingClientRect();
              const copyAllR = document.getElementById('btn-copy-all').getBoundingClientRect();
              const searchAllR = document.getElementById('btn-search-all').getBoundingClientRect();
              const cleanR = document.getElementById('btn-clean-breaks').getBoundingClientRect();
              const topGoR = document.getElementById('btn-manual-go').getBoundingClientRect();
              const topThemeR = document.getElementById('btn-toggle-theme').getBoundingClientRect();
              const dragChipR = document.getElementById('img-drag-chip').getBoundingClientRect();
              const imgVpR = document.getElementById('img-viewport').getBoundingClientRect();
              const overlapsSelection = unionRect
                ? !(ebR.bottom <= unionRect.top + 0.5 || ebR.top >= unionRect.bottom - 0.5 || ebR.right <= unionRect.left + 0.5 || ebR.left >= unionRect.right - 0.5)
                : true;
              return {
                windowSize: { w: window.innerWidth, h: window.innerHeight },
                boxCount: document.querySelectorAll('#studio-ocr-layer .ocr-line-guide').length,
                pane: { left: paneR.left, right: paneR.right, width: paneR.width },
                unionRect,
                editB: { left: ebR.left, top: ebR.top, right: ebR.right, bottom: ebR.bottom, width: ebR.width, height: ebR.height },
                overlapsSelection,
                popoverClippedRight: ebR.right > paneR.right - 2,
                popoverClippedLeft: ebR.left < paneR.left + 2,
                popoverSingleRow: ebR.height <= 42,
                copyAllClippedRight: copyAllR.right > edHdrR.right - 1,
                searchAllClippedRight: searchAllR.right > edHdrR.right - 1,
                cleanClippedRight: cleanR.right > edHdrR.right - 1,
                topbarSearchCollidesTheme: topGoR.right > topThemeR.left - 2,
                dragChipOverlapsViewport: !(dragChipR.top >= imgVpR.bottom - 1 || dragChipR.bottom <= imgVpR.top + 1),
                chunkHidden: document.getElementById('auto-chunk-toggle').classList.contains('hidden'),
                nobrHidden: document.getElementById('eb-nobr').classList.contains('hidden')
              };
            })()`);

            if (outDir) {
              const imgNarrowDark = await sw.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, "qa_studio_narrow_960x600.png"), imgNarrowDark.toPNG());
            }

            // 2) Test Image-OCR + Long-Text Chunk Panel at 960x600 / 360px left pane (verify editor stays visible & chunk bar doesn't overflow!)
            const chunkMetrics = await sw.webContents.executeJavaScript(`(() => {
              const longText = ('这是一段用于验证超长文本分块与最小窗口布局的测试样例。'.repeat(35) + '\\n\\n').repeat(12);
              handleTranslateTextPipeline(longText, { engineId: 'google_ai_tr', focusTextMode: false, dispatchFirst: false });
              const chunkBarR = document.querySelector('.chunk-bar').getBoundingClientRect();
              const chunkLeftR = document.querySelector('.chunk-bar-left').getBoundingClientRect();
              const chunkActR = document.querySelector('.chunk-bar-actions').getBoundingClientRect();
              const edR = document.getElementById('ocr-editor').getBoundingClientRect();
              const edPanelR = document.getElementById('editor-panel').getBoundingClientRect();
              // Edit chunk 0, switch to chunk 1, switch back to chunk 0 -> verify edit preserved!
              const editedPrefix = '[EDITED_BY_USER] ';
              ocrEditor.value = editedPrefix + ocrEditor.value;
              ocrEditor.dispatchEvent(new Event('input'));
              selectTranslateChunk(1, false);
              selectTranslateChunk(0, false);
              const editPreserved = ocrEditor.value.startsWith(editedPrefix);
              return {
                chunkCount: translateChunks.length,
                chunkBarOverflows: chunkActR.right > chunkBarR.right + 1,
                chunkLeftCollidesActions: chunkLeftR.right > chunkActR.left + 1 && Math.abs(chunkLeftR.top - chunkActR.top) < 10,
                editorVisibleHeight: Math.round(Math.min(edR.bottom, edPanelR.bottom) - edR.top),
                copyBtnLabel: document.getElementById('copy-all-label').textContent.trim(),
                editPreserved
              };
            })()`);

            if (outDir) {
              await new Promise((r) => setTimeout(r, 140));
              const imgChunkDark = await sw.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, "qa_studio_chunks_960x600.png"), imgChunkDark.toPNG());
            }

            // 3) Test F2 clipboard-translate AFTER OCR -> old image & OCR mode buttons MUST clear cleanly!
            const f2Metrics = await sw.webContents.executeJavaScript(`(() => {
              const shortText = 'Hello world from F2 clipboard translate';
              handleTranslateTextPipeline(shortText, { engineId: 'google_ai_tr', focusTextMode: true, dispatchFirst: false, resetImageContext: true });
              return {
                inTextMode: document.getElementById('left-pane').classList.contains('translate-text-mode'),
                ocrModeHidden: document.getElementById('ocr-mode-group').classList.contains('hidden'),
                chunkToggleHiddenOnShortF2: document.getElementById('auto-chunk-toggle').classList.contains('hidden'),
                lineCount: currentLines.length,
                editorValue: ocrEditor.value
              };
            })()`);

            // 4) Preferences light screenshot & quality segmented heights
            applyThemePreference("light");
            pw = openPreferencesWindow();
            await new Promise((r) => setTimeout(r, 450));
            const prefsMetrics = await pw.webContents.executeJavaScript(`(() => {
              const btns = Array.from(document.querySelectorAll('#quality-segmented .apple-seg-btn')).map((b) => {
                const r = b.getBoundingClientRect();
                return { text: b.textContent.trim(), width: Math.round(r.width), height: Math.round(r.height), role: b.getAttribute('role'), ariaChecked: b.getAttribute('aria-checked') };
              });
              return { qualityBtns: btns };
            })()`);
            if (outDir) {
              const imgPrefsLight = await pw.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, "qa_prefs_light_v2.png"), imgPrefsLight.toPNG());
            }

            res.end(JSON.stringify({ ok: true, settledMetrics, chunkMetrics, f2Metrics, prefsMetrics }));
          } finally {
            try { if (pw && !pw.isDestroyed()) pw.close(); } catch {}
            try {
              sw.setBounds(origBounds);
              sw.hide();
            } catch {}
            try { applyThemePreference(origThemePref); } catch {}
          }
          return;
        }
        if (req.url === "/test-ocr-live-selection-e2e") {
          const outDir = parsed.outDir;
          if (outDir) fs.mkdirSync(outDir, { recursive: true });
          const sw = showStudioWindow();
          if (sw.webContents.isLoading() || !sw.webContents.getURL()) {
            await new Promise((r) => sw.webContents.once("did-finish-load", r));
          }
          const origBounds = sw.getBounds();
          const origThemePref = config.general?.theme || "light";
          const origSearchCfg = JSON.parse(JSON.stringify(config.search || {}));
          const preExistingTabIds = new Set(searchTabs.keys());
          const prevActiveTabId = activeSearchTabId;
          let pinRec = null;

          try {
            const failures = [];
            const check = (cond, label) => {
              if (!cond) failures.push(label);
            };

            // Configure a local focus-stealing search page (simulates Google/DeepL focusing <input> on load!)
            const focusStealHtml = encodeURIComponent(
              `<!doctype html><html><body style="margin:0;background:#1c1c1e;color:#f5f5f7;font-family:sans-serif;padding:20px;">` +
              `<div style="font-size:13px;opacity:0.7;margin-bottom:8px;">Local Auto-Focus Search Target</div>` +
              `<input id="q" style="width:90%;padding:10px;border-radius:8px;border:1px solid #444;background:#2c2c2e;color:#fff;" value="focused" />` +
              `<div id="qtext" style="margin-top:12px;font-size:14px;"></div>` +
              `<script>document.getElementById('qtext').textContent=location.hash;const inp=document.getElementById('q');inp.focus();setTimeout(()=>inp.focus(),60);</script>` +
              `</body></html>`
            );
            config.search = {
              ...(config.search || {}),
              autoSelectSearch: true,
              openInBuiltinTab: true,
              defaultSearchEngine: "local_focus_test",
              defaultTranslateEngine: "local_tr_test",
              engines: [
                {
                  id: "local_focus_test",
                  name: "LocalFocusSearch",
                  type: "search",
                  url: `data:text/html;charset=utf-8,${focusStealHtml}#q=%s`
                },
                {
                  id: "deepl",
                  name: "DeepLTest",
                  type: "translate",
                  url: `data:text/html;charset=utf-8,${focusStealHtml}#tr=%s`
                },
                ...((origSearchCfg.engines || []).filter((e) => e.id !== "local_focus_test" && e.id !== "deepl"))
              ]
            };

            sw.setBounds({ x: origBounds.x, y: origBounds.y, width: 1180, height: 720 });
            applyThemePreference("dark");
            sw.focus();
            await sw.webContents.executeJavaScript(`(() => {
              window.__e2eHostBlurCount = 0;
              if (!window.__e2eHostBlurHooked) {
                window.__e2eHostBlurHooked = true;
                window.addEventListener('blur', () => { window.__e2eHostBlurCount = (window.__e2eHostBlurCount || 0) + 1; });
              }
            })()`);

            // --- PART A: Downscaled Studio 2-Column + Spanning Header OCR Drag (5 CSS px left of char 0) ---
            sw.webContents.send("studio-load-task", {
              mode: "image-ocr",
              imageDataUrl: parsed.twoColImageDataUrl,
              config,
              resolvedTheme: "dark"
            });

            const tWait0 = Date.now();
            let studioGuides = 0;
            while (Date.now() - tWait0 < 15000) {
              studioGuides = await sw.webContents.executeJavaScript(
                `document.querySelectorAll('#studio-ocr-layer .ocr-line-guide').length`
              );
              if (studioGuides >= 4) break;
              await new Promise((r) => setTimeout(r, 140));
            }
            if (studioGuides < 4) {
              res.end(JSON.stringify({ ok: false, error: "studio-ocr-insufficient-guides", studioGuides }));
              return;
            }
            await new Promise((r) => setTimeout(r, 200));

            await sw.webContents.executeJavaScript(`(() => {
              const lp = document.getElementById('left-pane');
              lp.style.width = '460px';
              reportBrowserSlotBounds({ sync: true });
            })()`);
            await new Promise((r) => setTimeout(r, 90));

            const studioDragPlan = await sw.webContents.executeJavaScript(`(() => {
              window.__e2eHostBlurCount = 0;
              const r = document.getElementById('studio-ocr-layer').getBoundingClientRect();
              const model = studioOcrSelection.getModel();
              // Find rightmost non-banner reading block (main paragraph column)
              const nonBannerBlocks = model.blocks.filter((b) => !b.isSpanningBanner);
              const rightBlk = [...(nonBannerBlocks.length ? nonBannerBlocks : model.blocks)].sort((a, b) => b.minX - a.minX)[0];
              const firstLn = rightBlk.lines[0];
              const lastLn = rightBlk.lines[rightBlk.lines.length - 1];
              const toClient = (ix, iy) => ({
                x: Math.round(r.left + (ix / model.natW) * r.width),
                y: Math.round(r.top + (iy / model.natH) * r.height)
              });
              const char0Client = toClient(firstLn.x0, firstLn.y0 + firstLn.hPx * 0.5);
              // Offset 5 CSS pixels LEFT of char 0 (tests P1-3 screen-pixel lead-in on downscaled image!)
              const startPt = { x: char0Client.x - 5, y: char0Client.y };
              const midPt = toClient(firstLn.x0 + firstLn.wPx * 0.45, (firstLn.cy + lastLn.cy) * 0.5);
              const endPt = toClient(lastLn.x0 + lastLn.wPx * 0.42, lastLn.y0 + lastLn.hPx * 0.55);
              return {
                displayScale: Number((r.width / model.natW).toFixed(3)),
                blockCount: model.blocks.length,
                rightLineCount: rightBlk.lines.length,
                firstLineText: firstLn.text,
                startPt,
                midPt,
                endPt
              };
            })()`);

            await new Promise((r) => setTimeout(r, 80));
            sw.webContents.sendInputEvent({ type: "mouseMove", x: studioDragPlan.startPt.x, y: studioDragPlan.startPt.y });
            sw.webContents.sendInputEvent({
              type: "mouseDown",
              button: "left",
              x: studioDragPlan.startPt.x,
              y: studioDragPlan.startPt.y,
              clickCount: 1
            });
            for (const pt of [studioDragPlan.midPt, studioDragPlan.endPt]) {
              sw.webContents.sendInputEvent({ type: "mouseMove", button: "left", x: pt.x, y: pt.y });
              await new Promise((r) => setTimeout(r, 35));
            }
            sw.webContents.sendInputEvent({
              type: "mouseUp",
              button: "left",
              x: studioDragPlan.endPt.x,
              y: studioDragPlan.endPt.y,
              clickCount: 1
            });

            await new Promise((r) => setTimeout(r, 260));
            const activeTab = activeSearchTabId ? searchTabs.get(activeSearchTabId) : null;
            // Explicitly focus the child WebContentsView (just as Google/DeepL autofocus steals focus from Studio's host DOM!)
            if (activeTab && activeTab.view && !activeTab.view.webContents.isDestroyed()) {
              activeTab.view.webContents.focus();
            }
            await new Promise((r) => setTimeout(r, 320));

            let viewInputFocused = false;
            let dispatchedHash = "";
            if (activeTab && activeTab.view && !activeTab.view.webContents.isDestroyed()) {
              try {
                const vState = await activeTab.view.webContents.executeJavaScript(
                  `({ activeTag: document.activeElement?.tagName || '', hash: decodeURIComponent(location.hash || '') })`
                );
                viewInputFocused = vState.activeTag === "INPUT";
                dispatchedHash = vState.hash;
              } catch {}
            }

            const studioAfterSelect = await sw.webContents.executeJavaScript(`(() => {
              const eb = document.getElementById('edit_b');
              const ebR = eb.getBoundingClientRect();
              const paneR = document.getElementById('left-pane').getBoundingClientRect();
              const unionRect = studioOcrSelection.getSelectionClientUnionRect();
              const overlaps = unionRect
                ? !(ebR.bottom <= unionRect.top + 0.5 || ebR.top >= unionRect.bottom - 0.5 || ebR.right <= unionRect.left + 0.5 || ebR.left >= unionRect.right - 0.5)
                : true;
              return {
                hostBlurCount: window.__e2eHostBlurCount || 0,
                selectedText: studioOcrSelection.getSelectedText(),
                quadCount: document.querySelectorAll('#studio-ocr-layer .ocr-sel-quad').length,
                editBVisibleAfter560ms: !eb.classList.contains('hidden') && ebR.width > 80 && ebR.height > 24,
                editBOverlapsSelection: overlaps,
                editBClippedRight: ebR.right > paneR.right - 2,
                manualSearchValue: document.getElementById('manual-search-input').value
              };
            })()`);

            if (outDir) {
              const snapStudio = await sw.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, "qa_v126_studio_2col_autosearch.png"), snapStudio.toPNG());
            }

            // Now simulate a REAL physical mouse click inside the right-hand WebContentsView -> #edit_b MUST dismiss!
            let editBHiddenAfterWebviewClick = false;
            if (activeTab && activeTab.view && !activeTab.view.webContents.isDestroyed()) {
              activeTab.view.webContents.sendInputEvent({ type: "mouseDown", button: "left", x: 40, y: 40, clickCount: 1 });
              activeTab.view.webContents.sendInputEvent({ type: "mouseUp", button: "left", x: 40, y: 40, clickCount: 1 });
              await new Promise((r) => setTimeout(r, 90));
              editBHiddenAfterWebviewClick = await sw.webContents.executeJavaScript(
                `document.getElementById('edit_b').classList.contains('hidden')`
              );
            }

            // Verify P2-10: In "段落" mode on the 2-column image, selecting left-column row 2 ("Qwen") highlights on image!
            const paraSyncCheck = await sw.webContents.executeJavaScript(`(() => {
              const ed = document.getElementById('ocr-editor');
              const idx = ed.value.indexOf('Qwen');
              if (idx < 0) return { foundInEditor: false, syncQuadCount: 0 };
              ed.focus();
              ed.setSelectionRange(idx, idx + 4);
              evaluateEditorSelection();
              return {
                foundInEditor: true,
                syncQuadCount: document.querySelectorAll('#studio-ocr-layer .ocr-sync-quad').length
              };
            })()`);

            // Verify P1-4: Long (>4,200 char) selection with translate engine MUST NOT overwrite unselected editor content!
            const longSelPreserveCheck = await sw.webContents.executeJavaScript(`(() => {
              const ed = document.getElementById('ocr-editor');
              const fullDoc = 'KEEP_HEAD_MARKER\\n' + '译'.repeat(4320) + '\\nKEEP_TAIL_MARKER';
              ed.value = fullDoc;
              updateCharCount();
              const selControl = document.getElementById('engine-select');
              selControl.value = 'deepl';
              selectedEngineId = 'deepl';
              const sIdx = fullDoc.indexOf('译');
              ed.focus();
              ed.setSelectionRange(sIdx, sIdx + 4300);
              evaluateEditorSelection();
              return {
                headPreserved: ed.value.startsWith('KEEP_HEAD_MARKER'),
                tailPreserved: ed.value.endsWith('KEEP_TAIL_MARKER'),
                lengthPreserved: ed.value.length === fullDoc.length,
                editBStillVisible: !document.getElementById('edit_b').classList.contains('hidden')
              };
            })()`);

            // --- PART B: Paster Floating Pin Anti-Flicker Jitter + Zero-Overlap #sel-bar + Focus Guard + Esc Clear ---
            pinRec = await createPinWindow({
              kind: "image",
              imageDataUrl: parsed.pinImageDataUrl,
              autoOcr: true
            });
            const pw = pinRec.win;
            const pWait0 = Date.now();
            let pinGuides = 0;
            while (Date.now() - pWait0 < 15000) {
              if (pw.isDestroyed()) break;
              pinGuides = await pw.webContents.executeJavaScript(
                `typeof ocrEnabled !== 'undefined' && ocrEnabled ? document.querySelectorAll('#ocr-layer .ocr-line-guide').length : 0`
              );
              if (pinGuides >= 3) break;
              await new Promise((r) => setTimeout(r, 140));
            }
            if (pinGuides < 3) {
              res.end(JSON.stringify({ ok: false, error: "pin-ocr-insufficient-guides", pinGuides }));
              return;
            }
            await new Promise((r) => setTimeout(r, 180));
            pw.focus();
            await new Promise((r) => setTimeout(r, 60));

            const pinPlan = await pw.webContents.executeJavaScript(`(() => {
              window.__pinQuadMutations = 0;
              const qLayer = document.querySelector('#ocr-layer .ocr-live-quads');
              new MutationObserver(() => { window.__pinQuadMutations++; }).observe(qLayer, { childList: true, subtree: true });
              // Map directly from #ocr-layer bounding rect (accounts for object-fit: contain letterboxing!)
              const layerR = document.getElementById('ocr-layer').getBoundingClientRect();
              const model = pinOcrSelection.getModel();
              const ln1 = model.lines[Math.min(1, model.lines.length - 2)];
              const ln2 = model.lines[model.lines.length - 1];
              const toClient = (ix, iy) => ({
                x: Math.round(layerR.left + (ix / model.natW) * layerR.width),
                y: Math.round(layerR.top + (iy / model.natH) * layerR.height)
              });
              const startPt = toClient(ln1.x0 + ln1.wPx * 0.28, ln1.cy);
              const targetPt = toClient(ln2.x0 + ln2.wPx * 0.55, ln2.cy);
              const gapMidY = Math.round(layerR.top + (((ln1.maxY + ln2.minY) * 0.5) / model.natH) * layerR.height);
              return { startPt, targetPt, gapMidY };
            })()`);

            pw.webContents.sendInputEvent({ type: "mouseMove", x: pinPlan.startPt.x, y: pinPlan.startPt.y });
            pw.webContents.sendInputEvent({
              type: "mouseDown",
              button: "left",
              x: pinPlan.startPt.x,
              y: pinPlan.startPt.y,
              clickCount: 1
            });
            pw.webContents.sendInputEvent({
              type: "mouseMove",
              button: "left",
              x: pinPlan.targetPt.x,
              y: pinPlan.targetPt.y
            });
            await new Promise((r) => setTimeout(r, 60));

            const duringDragState = await pw.webContents.executeJavaScript(`({
              isSelectingClass: document.getElementById('pin-frame').classList.contains('is-selecting-ocr'),
              hoverBarOpacity: getComputedStyle(document.getElementById('hover-bar')).opacity,
              mutationsBeforeJitter: window.__pinQuadMutations
            })`);

            // Oscillate 8 times right across the inter-line gap midpoint to verify 0 flicker mutations!
            for (const dy of [-2, 1, -1, 2, -2, 1, 0, 2]) {
              pw.webContents.sendInputEvent({
                type: "mouseMove",
                button: "left",
                x: pinPlan.targetPt.x,
                y: pinPlan.gapMidY + dy
              });
              await new Promise((r) => setTimeout(r, 28));
            }
            const mutationsAfterJitter = await pw.webContents.executeJavaScript(`window.__pinQuadMutations`);
            const jitterFlickerMutations = mutationsAfterJitter - duringDragState.mutationsBeforeJitter;

            pw.webContents.sendInputEvent({
              type: "mouseUp",
              button: "left",
              x: pinPlan.targetPt.x,
              y: pinPlan.gapMidY + 2,
              clickCount: 1
            });
            await new Promise((r) => setTimeout(r, 200));
            const pinFocusedWhenStudioVisible = pw.isFocused();

            const pinAfterCommit = await pw.webContents.executeJavaScript(`(() => {
              const sb = document.getElementById('sel-bar');
              const sbR = sb.getBoundingClientRect();
              const unionRect = pinOcrSelection.getSelectionClientUnionRect();
              const overlaps = unionRect
                ? !(sbR.bottom <= unionRect.top + 0.5 || sbR.top >= unionRect.bottom - 0.5 || sbR.right <= unionRect.left + 0.5 || sbR.left >= unionRect.right - 0.5)
                : true;
              return {
                selectedText: pinOcrSelection.getSelectedText(),
                quadCount: document.querySelectorAll('#ocr-layer .ocr-sel-quad').length,
                selBarVisible: !sb.classList.contains('hidden') && sbR.width > 80 && sbR.height > 20,
                selBarRect: { left: sbR.left, top: sbR.top, right: sbR.right, bottom: sbR.bottom },
                unionRect,
                selBarOverlapsSelection: overlaps,
                nobrVisible: !document.getElementById('sb-nobr').classList.contains('hidden')
              };
            })()`);

            if (outDir) {
              const snapPin = await pw.webContents.capturePage();
              fs.writeFileSync(path.join(outDir, "qa_v126_paster_selection.png"), snapPin.toPNG());
            }

            // Test P1-6 foreground focus preservation across Hidden, Minimized, and External-Browser modes!
            sw.hide();
            await new Promise((r) => setTimeout(r, 60));
            pw.focus();
            await new Promise((r) => setTimeout(r, 50));
            openSearchInStudio({ query: "hidden-focus-check", focusWindow: false });
            await new Promise((r) => setTimeout(r, 90));
            const pinFocusedWhenStudioHidden = pw.isFocused() && sw.isVisible();

            sw.minimize();
            await new Promise((r) => setTimeout(r, 90));
            pw.focus();
            await new Promise((r) => setTimeout(r, 50));
            openSearchInStudio({ query: "minimized-focus-check", focusWindow: false });
            await new Promise((r) => setTimeout(r, 90));
            const pinFocusedWhenStudioMinimized = pw.isFocused() && sw.isMinimized();
            sw.restore();

            config.search.openInBuiltinTab = false;
            config.search.__testForceExternalMode = true;
            pw.focus();
            await new Promise((r) => setTimeout(r, 40));
            const extRes = openSearchInStudio({ query: "external-focus-check", focusWindow: false });
            const pinFocusedInExternalMode = pw.isFocused() && extRes?.mode === "external-deferred-preserve-focus";
            config.search.openInBuiltinTab = true;
            delete config.search.__testForceExternalMode;

            // First Escape MUST clear selection & hide #sel-bar WITHOUT closing the Pin (and repeated Esc keydown must NOT close Pin)!
            pw.focus();
            await new Promise((r) => setTimeout(r, 40));
            pw.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
            pw.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
            await new Promise((r) => setTimeout(r, 90));
            const pinAliveAfterFirstEsc = !pw.isDestroyed();
            const pinClearedAfterFirstEsc = pinAliveAfterFirstEsc
              ? await pw.webContents.executeJavaScript(
                  `document.getElementById('sel-bar').classList.contains('hidden') && !pinOcrSelection.getSelectedText()`
                )
              : false;

            // Second Escape (with no selection active) MUST close the Pin!
            if (pinAliveAfterFirstEsc) {
              pw.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
              pw.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
              await new Promise((r) => setTimeout(r, 120));
            }
            const pinClosedAfterSecondEsc = pw.isDestroyed();

            const focusChecks = {
              pinFocusedWhenStudioVisible,
              pinFocusedWhenStudioHidden,
              pinFocusedWhenStudioMinimized,
              pinFocusedInExternalMode
            };

            check(studioDragPlan.blockCount >= 3, `expected >=3 blocks (title + 2 cols), got ${studioDragPlan.blockCount}`);
            check(studioDragPlan.displayScale <= 0.45, `expected downscaled <=0.45x image, got ${studioDragPlan.displayScale}`);
            check(viewInputFocused, "WebContentsView input not focused");
            check(studioAfterSelect.hostBlurCount >= 1, `Studio host window did not record blur (${studioAfterSelect.hostBlurCount})`);
            check(studioAfterSelect.editBVisibleAfter560ms, "#edit_b vanished after autoSelectSearch + host blur");
            check(!studioAfterSelect.editBOverlapsSelection, "#edit_b overlapped selected quads");
            check(!studioAfterSelect.editBClippedRight, "#edit_b clipped right edge");
            check(studioAfterSelect.selectedText.startsWith("为了"), `start char drifted: ${studioAfterSelect.selectedText}`);
            check(
              !studioAfterSelect.selectedText.includes("Qwen") &&
                !studioAfterSelect.selectedText.includes("1天前") &&
                !studioAfterSelect.selectedText.includes("通栏标题"),
              `cross-column or header pollution: ${studioAfterSelect.selectedText}`
            );
            check(editBHiddenAfterWebviewClick, "#edit_b did not hide on physical WebContentsView click");
            check(paraSyncCheck.foundInEditor && paraSyncCheck.syncQuadCount >= 1, "P2-10 paragraph editor-to-image highlight sync failed");
            check(
              longSelPreserveCheck.headPreserved &&
                longSelPreserveCheck.tailPreserved &&
                longSelPreserveCheck.lengthPreserved &&
                longSelPreserveCheck.editBStillVisible,
              "P1-4 long translate selection clobbered unselected editor content"
            );
            check(duringDragState.isSelectingClass && Number(duringDragState.hoverBarOpacity) === 0, "#hover-bar visible during Pin drag");
            check(jitterFlickerMutations === 0, `Pin inter-line jitter caused ${jitterFlickerMutations} DOM mutations`);
            check(pinAfterCommit.selBarVisible && !pinAfterCommit.selBarOverlapsSelection, "Pin #sel-bar missing or overlapping selection");
            check(
              pinFocusedWhenStudioVisible &&
                pinFocusedWhenStudioHidden &&
                pinFocusedWhenStudioMinimized &&
                pinFocusedInExternalMode,
              `Pin focus check failed: ${JSON.stringify(focusChecks)}`
            );
            check(pinAliveAfterFirstEsc && pinClearedAfterFirstEsc && pinClosedAfterSecondEsc, "Pin Escape two-stage lifecycle failed");

            res.end(
              JSON.stringify({
                ok: failures.length === 0,
                failures,
                studioDragPlan,
                viewInputFocused,
                dispatchedHash,
                studioAfterSelect,
                editBHiddenAfterWebviewClick,
                paraSyncCheck,
                longSelPreserveCheck,
                duringDragState,
                jitterFlickerMutations,
                pinAfterCommit,
                focusChecks,
                pinAliveAfterFirstEsc,
                pinClearedAfterFirstEsc,
                pinClosedAfterSecondEsc
              })
            );
          } finally {
            try {
              if (pinRec && pinRec.win && !pinRec.win.isDestroyed()) pinRec.win.close();
            } catch {}
            try {
              for (const id of Array.from(searchTabs.keys())) {
                if (!preExistingTabIds.has(id)) {
                  closeStudioSearchTabById(id, { syncUi: false });
                }
              }
              activeSearchTabId = prevActiveTabId && searchTabs.has(prevActiveTabId) ? prevActiveTabId : null;
              syncActiveSearchTabBounds();
              broadcastTabsToStudio();
            } catch {}
            config.search = origSearchCfg;
            try {
              sw.setBounds(origBounds);
              sw.hide();
            } catch {}
            try { applyThemePreference(origThemePref); } catch {}
          }
          return;
        }
        if (req.url === "/render-screenshots") {
          // Captures clean PNGs of Studio and Preferences windows for visual QA!
          const outDir = parsed.outDir;
          fs.mkdirSync(outDir, { recursive: true });
          const sw = showStudioWindow();
          if (parsed.imageDataUrl) {
            sw.webContents.send("studio-load-task", {
              mode: "image-ocr",
              imageDataUrl: parsed.imageDataUrl,
              config,
              resolvedTheme: getResolvedTheme()
            });
          }
          await new Promise((r) => setTimeout(r, 900));
          const imgStudioLight = await sw.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, "qa_studio_light.png"), imgStudioLight.toPNG());

          applyThemePreference("dark");
          await new Promise((r) => setTimeout(r, 300));
          const imgStudioDark = await sw.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, "qa_studio_dark.png"), imgStudioDark.toPNG());

          applyThemePreference("light");
          const pw = openPreferencesWindow();
          await new Promise((r) => setTimeout(r, 500));
          const imgPrefsLight = await pw.webContents.capturePage();
          fs.writeFileSync(path.join(outDir, "qa_prefs_light.png"), imgPrefsLight.toPNG());

          pw.close();
          sw.hide();
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.url === "/test-startup-and-save") {
          const origDir = config.general.defaultSaveDir;
          const origQuick = config.general.quickSaveWithoutDialog;
          const testSaveDir = parsed.testSaveDir;
          config.general.defaultSaveDir = testSaveDir;
          config.general.quickSaveWithoutDialog = true;
          const saveRes = await savePngDataUrl(parsed.imageDataUrl, "VerifyQuickSave");
          config.general.defaultSaveDir = origDir;
          config.general.quickSaveWithoutDialog = origQuick;
          saveConfig(config);

          const beforeReg = readLaunchAtLoginRegistry();
          const enabledReg = applyLaunchAtLogin(true);
          const restoredReg = applyLaunchAtLogin(beforeReg);
          res.end(JSON.stringify({ ok: true, saveRes, beforeReg, enabledReg, restoredReg }));
          return;
        }
        if (req.url === "/ocr-test") {
          const r = await runHeadlessOcr(parsed.imageDataUrl);
          res.end(JSON.stringify({ ok: true, result: r }));
          return;
        }
        if (req.url === "/test-snip-latency") {
          const runs = [];
          for (let i = 0; i < 3; i++) {
            const r = await startSnipSession("normal");
            const asyncMs = r.asyncChildrenPromise ? await r.asyncChildrenPromise : 0;
            const snipperRects = [];
            for (const [did, entry] of residentSnippers.entries()) {
              const canvasMetrics = await entry.win.webContents.executeJavaScript(
                `(() => { const c = document.getElementById('bg-canvas'); const r = c.getBoundingClientRect(); return { dpr: window.devicePixelRatio, scaleX, scaleY, cssLeft: r.left, cssTop: r.top, cssW: r.width, cssH: r.height, devW: r.width * window.devicePixelRatio, devH: r.height * window.devicePixelRatio, bufW: c.width, bufH: c.height }; })()`
              );
              snipperRects.push({
                displayId: did,
                phys: await screenDaemon.getWindowPhysicalRect(entry.win),
                canvasMetrics
              });
            }
            hideSnipperSession();
            await new Promise((w) => setTimeout(w, 60));
            runs.push({
              iter: i + 1,
              nativeMs: r.nativeMs,
              captureMs: r.captureMs,
              totalShowMs: r.totalShowMs,
              timedOutCount: r.timedOutCount,
              asyncChildrenMs: asyncMs,
              snipperRects
            });
          }
          res.end(JSON.stringify({ ok: true, runs }));
          return;
        }
        if (req.url === "/test-pin-and-capture") {
          const snap = await captureAllDisplaysSnapshot();
          const displaysSummary = snap.displays.map((d) => ({
            id: d.id,
            scaleFactor: d.scaleFactor,
            dipBounds: d.bounds,
            physBounds: d.physBounds,
            hasBmp: Boolean(d.imageSrc),
            winCount: (d.localWindows || []).length
          }));

          // Test Pin drag stability on EVERY monitor (especially mixed 100% + 125% DPI!)
          const pinReports = [];
          for (const d of snap.displays) {
            const rec = createPinWindow({
              kind: "image",
              imageDataUrl: parsed.imageDataUrl,
              x: d.bounds.x + 120,
              y: d.bounds.y + 120,
              width: 320,
              height: 160,
              exactOrigin: true,
              autoOcr: false
            });
            await new Promise((r) => setTimeout(r, 320));
            const dipBefore = rec.win.getBounds();
            const physBefore = await screenDaemon.getWindowPhysicalRect(rec.win);

            // Simulate 40 rapid physical SWP_NOSIZE drag steps across this monitor!
            for (let i = 1; i <= 40; i++) {
              await screenDaemon.moveWindowPhysical(rec.win, physBefore.x + i * 3, physBefore.y + i * 2);
            }
            await new Promise((r) => setTimeout(r, 120));
            const dipAfterDrag = rec.win.getBounds();
            const physAfterDrag = await screenDaemon.getWindowPhysicalRect(rec.win);

            // Also verify zoom (1.5x) & 90° rotation bounds swap
            setPinExactBounds(rec, dipAfterDrag.x, dipAfterDrag.y, Math.round(320 * 1.5 + PIN_PAD * 2), Math.round(160 * 1.5 + PIN_PAD * 2));
            await new Promise((r) => setTimeout(r, 100));
            const dipAfterZoom = rec.win.getBounds();

            setPinExactBounds(rec, dipAfterDrag.x, dipAfterDrag.y, Math.round(160 * 1.5 + PIN_PAD * 2), Math.round(320 * 1.5 + PIN_PAD * 2));
            await new Promise((r) => setTimeout(r, 100));
            const dipAfterRotate = rec.win.getBounds();

            rec.win.close();
            pinReports.push({
              displayId: d.id,
              scaleFactor: d.scaleFactor,
              dipBefore,
              dipAfterDrag,
              physBefore,
              physAfterDrag,
              physDeltaW: physAfterDrag.w - physBefore.w,
              physDeltaH: physAfterDrag.h - physBefore.h,
              dipDeltaW: dipAfterDrag.width - dipBefore.width,
              dipDeltaH: dipAfterDrag.height - dipBefore.height,
              dipAfterZoom,
              dipAfterRotate
            });
          }

          res.end(JSON.stringify({ ok: true, displaysSummary, pinReports }));
          return;
        }
        if (req.url === "/test-zero-drift-e2e") {
          const snap = await captureAllDisplaysSnapshot({ fast: true });
          const exactPinChecks = [];
          for (const d of snap.displays) {
            // Pick arbitrary physical crop including odd pixel dimensions (e.g. 401x201) to prove 0.00px drift on 1.5x & 1.875x!
            const targetPhys = {
              x: d.physBounds.x + 321,
              y: d.physBounds.y + 183,
              w: 401,
              h: 201
            };
            const rec = createPinWindow({
              kind: "image",
              imageDataUrl: parsed.imageDataUrl,
              x: d.bounds.x + Math.round(321 / d.scaleFactor),
              y: d.bounds.y + Math.round(183 / d.scaleFactor),
              width: 401 / d.scaleFactor,
              height: 201 / d.scaleFactor,
              physRect: targetPhys,
              scaleFactor: d.scaleFactor,
              exactOrigin: true,
              autoOcr: false
            });
            await new Promise((r) => setTimeout(r, 340));
            const winPhys = await screenDaemon.getWindowPhysicalRect(rec.win);
            const domMetrics = await rec.win.webContents.executeJavaScript(`(() => {
              const dpr = window.devicePixelRatio;
              const img = document.getElementById('pin-img').getBoundingClientRect();
              const frame = document.getElementById('pin-frame').getBoundingClientRect();
              return {
                dpr,
                imgLeftDev: img.left * dpr,
                imgTopDev: img.top * dpr,
                imgWidthDev: img.width * dpr,
                imgHeightDev: img.height * dpr,
                frameWidthDev: frame.width * dpr,
                frameHeightDev: frame.height * dpr
              };
            })()`);

            const actualImgPhys = {
              x: winPhys.clientX + domMetrics.imgLeftDev,
              y: winPhys.clientY + domMetrics.imgTopDev,
              w: domMetrics.imgWidthDev,
              h: domMetrics.imgHeightDev
            };

            // Also test Snipper interaction mechanics inside this display's resident Snipper!
            const snipEntry = residentSnippers.get(d.id);
            let snipperMechanics = null;
            if (snipEntry && snipEntry.win && !snipEntry.win.isDestroyed()) {
              snipperMechanics = await snipEntry.win.webContents.executeJavaScript(`(() => {
                scaleX = ${d.scaleFactor};
                scaleY = ${d.scaleFactor};
                physCanvasW = ${d.physBounds.width};
                physCanvasH = ${d.physBounds.height};
                viewCssW = physCanvasW / scaleX;
                viewCssH = physCanvasH / scaleY;
                // 1. Test 3px micro-tremor click on a 600x400 hoverWin -> must lock 600x400, NOT collapse to 3x3!
                phase = "detecting";
                isPressingDetect = false;
                manualDepthLocked = false;
                localWindows = [{ z: 0, depth: 0, x: 100, y: 80, w: 600, h: 400 }];
                rebuildCandidateChain(200, 150);
                uiCanvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 200, clientY: 150, bubbles: true }));
                window.dispatchEvent(new PointerEvent("pointermove", { clientX: 202, clientY: 151, bubbles: true }));
                window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 202, clientY: 151, bubbles: true }));
                const clickLockedW = Math.round(sel.w);
                const clickLockedH = Math.round(sel.h);

                // 2. Test off-center handle grab (+5px offset from 'w' handle at x=100) + 3 physical px move -> must move by +3px (0.00px jump)!
                const beforePhysX = sel.physX0;
                const moveCss = 3 / scaleX; // exact +3 physical pixels in sub-DIP PointerEvent space!
                uiCanvas.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 105, clientY: 280, bubbles: true }));
                window.dispatchEvent(new PointerEvent("pointermove", { clientX: 105 + moveCss, clientY: 280, bubbles: true }));
                const afterPhysX = sel.physX0;
                window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 105 + moveCss, clientY: 280, bubbles: true }));
                const jumpErrorPhysPx = Math.abs((afterPhysX - beforePhysX) - 3);

                return { clickLockedW, clickLockedH, jumpErrorPhysPx };
              })()`);
            }

            rec.win.close();
            exactPinChecks.push({
              displayId: d.id,
              scaleFactor: d.scaleFactor,
              targetPhys,
              winPhys,
              domMetrics,
              actualImgPhys,
              errPhysX: Number((actualImgPhys.x - targetPhys.x).toFixed(4)),
              errPhysY: Number((actualImgPhys.y - targetPhys.y).toFixed(4)),
              errPhysW: Number((actualImgPhys.w - targetPhys.w).toFixed(4)),
              errPhysH: Number((actualImgPhys.h - targetPhys.h).toFixed(4)),
              snipperMechanics
            });
          }
          res.end(JSON.stringify({ ok: true, exactPinChecks }));
          return;
        }
        if (req.url === "/test-v110-features") {
          const snipRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 90));
          const firstEntry = Array.from(residentSnippers.values())[0];
          const winHwnd = firstEntry ? screenDaemon.getHwndString(firstEntry.win) : null;
          let layer1Setup = null;
          if (firstEntry && firstEntry.win && !firstEntry.win.isDestroyed()) {
            layer1Setup = await firstEntry.win.webContents.executeJavaScript(`(() => {
              const hasTaskbarInWindows = localWindows.some((w) => w.cls === "Shell_TrayWnd" || w.cls === "SecondaryTrayWnd");
              const bodyHasSnipActive = document.body.classList.contains("snip-active");
              const extraBtnRemoved = !document.getElementById("btn-continue-snip");

              // 1. Edge drag from x=0
              phase = "detecting";
              isPressingDetect = false;
              manualDepthLocked = false;
              window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 0, clientY: 200, bubbles: true }));
              window.dispatchEvent(new PointerEvent("pointermove", { clientX: 240, clientY: 420, bubbles: true }));
              window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 240, clientY: 420, bubbles: true }));
              const edgeDragOk = phase === "locked" && sel && sel.physX0 === 0 && Math.round(sel.w) === 240 && Math.round(sel.h) === 220;

              // 2. Presets 细框/粗框 & 细笔/粗笔
              activeGroup = "shapes";
              updateToolButtons();
              const shapeThinLbl = lblPresetThin.textContent;
              const shapeThickLbl = lblPresetThick.textContent;
              btnPresetThin.click();
              const shapeThinW = groupWidths.shapes;
              btnPresetThick.click();
              const shapeThickW = groupWidths.shapes;

              activeGroup = "pen";
              updateToolButtons();
              const penThinLbl = lblPresetThin.textContent;
              const penThickLbl = lblPresetThick.textContent;
              btnPresetThin.click();
              const penThinW = groupWidths.pen;
              btnPresetThick.click();
              const penThickW = groupWidths.pen;

              // 3. Border-clamped complete rectangle drawn on Layer 1
              activeGroup = "shapes";
              updateToolButtons();
              btnPresetThick.click(); // 5px bold frame
              setStrokeColor("#FF0000");
              window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 40, clientY: 260, bubbles: true }));
              window.dispatchEvent(new PointerEvent("pointermove", { clientX: 280, clientY: 80, bubbles: true }));
              window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 280, clientY: 80, bubbles: true }));
              const rectAct = actions[actions.length - 1];
              const expectedTop = sel.y + rectAct.width / 2;
              const expectedRight = sel.x + sel.w - rectAct.width / 2;
              const borderClampOk =
                rectAct &&
                Math.abs(rectAct.y1 - expectedTop) < 0.05 &&
                Math.abs(rectAct.x1 - expectedRight) < 0.05;

              const samplePx = Math.round(80 * scaleX);
              const samplePy = Math.round((200 + 2.5) * scaleY);
              const l1BgAtRect = getBgPixelRgb(samplePx, samplePy);
              const l1AnnoAtRect = Array.from(annoCtx.getImageData(samplePx, samplePy, 1, 1).data);
              const l1BgAtDim = getBgPixelRgb(Math.round(500 * scaleX), Math.round(500 * scaleY));
              const layer1SessionId = sessionId;
              return {
                hasTaskbarInWindows,
                bodyHasSnipActive,
                extraBtnRemoved,
                edgeDragOk,
                presets: { shapeThinLbl, shapeThickLbl, shapeThinW, shapeThickW, penThinLbl, penThickLbl, penThinW, penThickW },
                borderClampOk,
                layer1SessionId,
                l1BgAtRect,
                l1AnnoAtRect,
                l1BgAtDim
              };
            })()`);
          }

          // 4. Re-invoke Hcut (F1 / Tray / App launch) WHILE Layer 1 is open -> MUST push WYSIWYG Layer 2!
          await new Promise((r) => setTimeout(r, 80));
          const nestedRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 80));
          let layer2Check = null;
          if (firstEntry && firstEntry.win && !firstEntry.win.isDestroyed()) {
            layer2Check = await firstEntry.win.webContents.executeJavaScript(`(() => {
              const stackLen = rendererSessionStack.length;
              const depth = currentLayerDepth;
              const hasParentSelSnap = localWindows.some((w) => w.cls === "hcut-parent-sel");
              const hasParentUiSnap = localWindows.some((w) => w.cls === "hcut-ui");
              // Check WYSIWYG capture:
              // - (80, 202.5): Layer 1's live drawn 5px red border (away from white 'n' handle at x=120!)
              // - (120, 200): Layer 1's white top-center resize handle
              // - (500, 500): Layer 1's dark mask overlay outside sel
              const samplePx = Math.round(80 * scaleX);
              const samplePy = Math.round((200 + 2.5) * scaleY);
              const l2Rgb = getBgPixelRgb(samplePx, samplePy);
              const l2HandleRgb = getBgPixelRgb(Math.round(120 * scaleX), Math.round(200 * scaleY));
              const l2AtDim = getBgPixelRgb(Math.round(500 * scaleX), Math.round(500 * scaleY));
              const l2CapturedLayer1RedRect = l2Rgb[0] > 180 && l2Rgb[1] < 60 && l2Rgb[2] < 60;
              const l2CapturedLayer1Handle = l2HandleRgb[0] > 220 && l2HandleRgb[1] > 220 && l2HandleRgb[2] > 220;
              return { stackLen, depth, phase, hasDirectSlotPixels, hasParentSelSnap, hasParentUiSnap, l2Rgb, l2HandleRgb, l2AtDim, l2CapturedLayer1RedRect, l2CapturedLayer1Handle };
            })()`);
          }

          // 5. Exit Layer 2 via Esc (pop) -> MUST stay snipperActive=true and restore Layer 1 intact!
          await popNestedSnipSession({ toastMsg: "已返回第 1 层截屏" });
          await new Promise((r) => setTimeout(r, 60));
          let afterPopCheck = null;
          if (firstEntry && firstEntry.win && !firstEntry.win.isDestroyed()) {
            afterPopCheck = await firstEntry.win.webContents.executeJavaScript(`(() => {
              return {
                restoredSessionId: sessionId,
                restoredDepth: currentLayerDepth,
                restoredStackLen: rendererSessionStack.length,
                restoredPhase: phase,
                restoredSelW: sel ? Math.round(sel.w) : 0,
                restoredActionsCount: actions.length,
                restoredActiveGroup: activeGroup,
                paintbarVisible: !paintbar.classList.contains("hidden"),
                subbarVisible: !subbar.classList.contains("hidden")
              };
            })()`);
          }

          const snipperStillActiveAfterPop = snipperActive;
          const mainStackLenAfterPop = snipperSessionStack.length;

          if (parsed.hide !== false) hideSnipperSession();
          res.end(
            JSON.stringify({
              ok: true,
              snipRes: { captureMs: snipRes.captureMs, nativeMs: snipRes.nativeMs, totalShowMs: snipRes.totalShowMs },
              nestedRes: { ok: nestedRes.ok, nested: nestedRes.nested, layerDepth: nestedRes.layerDepth, totalShowMs: nestedRes.totalShowMs },
              winHwnd,
              layer1Setup,
              layer2Check,
              afterPopCheck,
              snipperStillActiveAfterPop,
              mainStackLenAfterPop
            })
          );
          return;
        }
        if (req.url === "/test-v112-features") {
          // End-to-end verification for v1.1.2:
          // 1. Layer 1: draw rect -> cancel tool -> dragging empty space inside sel MUST NOT move sel;
          //    dragging right handle outward MUST expand sel; shrinking inward MUST stop at rect envelope;
          //    clicking rect selects it, dragging moves ONLY the rect inside sel, Delete removes it, Ctrl+Z restores it!
          // 2. Real OS Clipboard copy on BOTH Layer 2 (nested) and Layer 1 (after pop)!
          // 3. F2 clipboard translate on 10,500-char text -> Studio defaults to google_tr, auto-splits into 3 left chunks,
          //    OCR pill reads exact "OCR 程序已就绪", clicking chunk 2 switches cleanly!
          const snipRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 90));
          const firstEntry = Array.from(residentSnippers.values())[0];

          const annoInteractCheck = await firstEntry.win.webContents.executeJavaScript(`(() => {
            phase = "detecting";
            isPressingDetect = false;
            manualDepthLocked = false;
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 340, clientY: 320, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 340, clientY: 320, bubbles: true }));

            // Draw a red rectangle inside sel (140,140 -> 240,220)
            activeGroup = "shapes";
            updateToolButtons();
            setStrokeColor("#FF0000");
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 140, clientY: 140, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 240, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 240, clientY: 220, bubbles: true }));

            // Cancel drawing tool (pointer selection mode)
            activeGroup = null;
            updateToolButtons();

            const selXBefore = sel.x;
            const selYBefore = sel.y;
            // A. Try dragging EMPTY space inside sel (300, 280) -> sel MUST NOT move!
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 300, clientY: 280, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 260, clientY: 240, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 260, clientY: 240, bubbles: true }));
            const selBlockedFromMoving = Math.abs(sel.x - selXBefore) < 0.01 && Math.abs(sel.y - selYBefore) < 0.01;

            // B. Drag right 'e' blue handle dot outward from x=340 -> 420 -> sel MUST expand outward!
            const selWBeforeExpand = sel.w;
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 340, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 420, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 420, clientY: 210, bubbles: true }));
            const selWAfterExpand = Math.round(sel.w);
            const handleExpandOutwardOk = selWAfterExpand >= Math.round(selWBeforeExpand) + 75;

            // C. Try shrinking right handle past the rectangle's right edge (to x=180) -> MUST stop at rect right bound (~241)!
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: sel.x + sel.w, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 180, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 180, clientY: 210, bubbles: true }));
            const selRightAfterShrink = sel.x + sel.w;
            const rectBoundsNow = getActionBounds(actions[0]);
            const handleShrinkClampedOk = selRightAfterShrink >= rectBoundsNow.x1 - 1;

            // Expand right edge back out a bit so we have room to drag the rectangle
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: sel.x + sel.w, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 360, clientY: 210, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 360, clientY: 210, bubbles: true }));

            // D. Click top edge of red rect (190, 140) -> selects rect, drag +30px right, +20px down!
            const rectX0Before = actions[0].x0;
            const rectY0Before = actions[0].y0;
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 190, clientY: 140, bubbles: true }));
            const selectedAfterClick = selectedActionIdx;
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 220, clientY: 160, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 220, clientY: 160, bubbles: true }));
            const dxMoved = Math.round(actions[0].x0 - rectX0Before);
            const dyMoved = Math.round(actions[0].y0 - rectY0Before);
            const elementMovedOk = selectedAfterClick === 0 && dxMoved === 30 && dyMoved === 20;

            // E. Delete selected element via Delete key -> actions.length becomes 0; Ctrl+Z -> restores it!
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
            const countAfterDelete = actions.length;
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
            const countAfterUndo = actions.length;

            return {
              selBlockedFromMoving,
              selWAfterExpand,
              handleExpandOutwardOk,
              handleShrinkClampedOk,
              selectedAfterClick,
              dxMoved,
              dyMoved,
              elementMovedOk,
              countAfterDelete,
              countAfterUndo
            };
          })()`);

          // 2. Push Layer 2 -> select small box on Layer 2 -> Copy via real finishWithAction("copy") -> verify OS clipboard actually contains PNG!
          electron.clipboard.clear();
          await new Promise((r) => setTimeout(r, 70));
          const nestedRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 70));
          await firstEntry.win.webContents.executeJavaScript(`(() => {
            phase = "detecting";
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 120, clientY: 120, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 260, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 260, clientY: 220, bubbles: true }));
            finishWithAction("copy");
            return true;
          })()`);
          await new Promise((r) => setTimeout(r, 120));
          const clipImgL2 = electron.clipboard.readImage();
          const l2ClipboardSize = clipImgL2 && !clipImgL2.isEmpty() ? clipImgL2.getSize() : { width: 0, height: 0 };
          const l1StillActiveAfterL2Copy = snipperActive && snipperSessionStack.length === 0;

          // Now copy Layer 1 directly as well -> verify OS clipboard contains Layer 1's PNG!
          electron.clipboard.clear();
          await firstEntry.win.webContents.executeJavaScript(`(() => {
            finishWithAction("copy");
            return true;
          })()`);
          await new Promise((r) => setTimeout(r, 120));
          const clipImgL1 = electron.clipboard.readImage();
          const l1ClipboardSize = clipImgL1 && !clipImgL1.isEmpty() ? clipImgL1.getSize() : { width: 0, height: 0 };
          const snipperClosedAfterL1Copy = !snipperActive;

          // 3. Test F2 Clipboard Google Translate with 10,500-char text -> auto-chunked on the left!
          const samplePara = "这是一段用于测试超长剪贴板文本自动分块翻译的真实中文段落，确保谷歌翻译不会因为超过五千字限制而被截断。This is a long English sentence mixed in to verify sentence-aware chunk splitting in Hcut Studio.\n\n";
          let longText = "";
          while (longText.length < 10500) longText += `[第${Math.floor(longText.length / samplePara.length) + 1}段] ${samplePara}`;
          await writeClipboardText(longText);
          const f2Res = await triggerClipboardTranslate();
          await new Promise((r) => setTimeout(r, 320));

          const studioCheck = await studioWin.webContents.executeJavaScript(`(() => {
            const ocrText = document.getElementById("ocr-status-text")?.textContent?.trim() || "";
            const engineVal = document.getElementById("engine-select")?.value || "";
            const chunkPanelVisible = !document.getElementById("chunk-panel")?.classList.contains("hidden");
            const chunkItems = document.querySelectorAll("#chunk-list .chunk-item");
            const chunkCount = chunkItems.length;
            const summaryBefore = document.getElementById("chunk-summary")?.textContent || "";
            const inputLenChunk1 = (document.getElementById("manual-search-input")?.value || "").length;
            const editorLenChunk1 = (document.getElementById("ocr-editor")?.value || "").length;
            const chunk1Start = (document.getElementById("ocr-editor")?.value || "").slice(0, 20);

            // Click chunk 2 on the left
            if (chunkItems.length >= 2) chunkItems[1].click();
            const summaryAfter = document.getElementById("chunk-summary")?.textContent || "";
            const chunk2Start = (document.getElementById("ocr-editor")?.value || "").slice(0, 20);
            const activeAfterClick = chunkItems[1]?.classList.contains("active") || false;
            return {
              ocrText,
              engineVal,
              chunkPanelVisible,
              chunkCount,
              summaryBefore,
              inputLenChunk1,
              editorLenChunk1,
              summaryAfter,
              chunkSwitched: chunk1Start !== chunk2Start && activeAfterClick
            };
          })()`);

          res.end(
            JSON.stringify({
              ok: true,
              hotkeyF2Registered: Boolean(hotkeyStatus.clipTranslate?.ok),
              hotkeyF2Active: hotkeyStatus.clipTranslate?.active || "",
              snipRes: { totalShowMs: snipRes.totalShowMs },
              nestedRes: { nested: nestedRes.nested, layerDepth: nestedRes.layerDepth },
              annoInteractCheck,
              l2ClipboardSize,
              l1StillActiveAfterL2Copy,
              l1ClipboardSize,
              snipperClosedAfterL1Copy,
              f2Res,
              studioCheck
            })
          );
          return;
        }
        if (req.url === "/test-v113-features") {
          // Verify v1.1.3:
          // 1. Migrated engines (google_ai_tr, deepl zh-hans, baidu_tr transText, bing_dict translator, zhihu login-free)
          // 2. Google AI Translate prompt formatting (<text>\n\n翻译这一段) & F2 defaulting to google_ai_tr
          // 3. Auto-chunk toggle ON/OFF, chunk copy button writing exact chunk to OS clipboard, chunk draggable=true
          // 4. Real live DeepL WebContentsView load + DOM/hash injection verification!
          const engMap = {};
          for (const e of config.search?.engines || []) engMap[e.id] = e.url;
          const aiResolved = resolveSearchUrl(config, "Hello Hcut", "google_ai_tr");
          const deeplResolved = resolveSearchUrl(config, "A/B | test", "deepl");
          const zhihuResolved = resolveSearchUrl(config, "Electron", "zhihu");

          const samplePara = "这是一段用于测试自动分段开关、单块复制与拖拽的真实段落。This verifies Google AI Mode translation and chunk controls in Hcut.\n\n";
          let longText = "";
          while (longText.length < 10500) longText += `[第${Math.floor(longText.length / samplePara.length) + 1}段] ${samplePara}`;
          await writeClipboardText(longText);

          // Ensure autoChunkTranslate is enabled for initial F2 check
          config = saveConfig({ ...config, search: { ...(config.search || {}), autoChunkTranslate: true } });
          const f2Res = await triggerClipboardTranslate();
          await new Promise((r) => setTimeout(r, 350));

          const studioChunkCheck = await studioWin.webContents.executeJavaScript(`(async () => {
            const engineVal = document.getElementById("engine-select")?.value || "";
            const autoChunkCheckedInit = Boolean(document.getElementById("chk-auto-chunk")?.checked);
            const chunkPanelVisibleOn = !document.getElementById("chunk-panel")?.classList.contains("hidden");
            const cards = Array.from(document.querySelectorAll("#chunk-list .chunk-item"));
            const chunkCountOn = cards.length;
            const firstCardDraggable = cards[0]?.getAttribute("draggable") === "true";

            // Click copy button on Chunk #2!
            const copyBtn2 = cards[1]?.querySelector(".chunk-copy-btn");
            const hasCopyBtn = Boolean(copyBtn2);
            if (copyBtn2) copyBtn2.click();
            await new Promise((r) => setTimeout(r, 120));

            // Toggle auto-chunk OFF -> should merge into full 10.5k text & hide chunk panel!
            const chk = document.getElementById("chk-auto-chunk");
            chk.checked = false;
            chk.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise((r) => setTimeout(r, 120));
            const chunkPanelHiddenOff = document.getElementById("chunk-panel")?.classList.contains("hidden");
            const editorLenOff = (document.getElementById("ocr-editor")?.value || "").length;

            // Toggle auto-chunk back ON -> should re-split immediately!
            chk.checked = true;
            chk.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise((r) => setTimeout(r, 120));
            const chunkPanelVisibleBackOn = !document.getElementById("chunk-panel")?.classList.contains("hidden");
            const chunkCountBackOn = document.querySelectorAll("#chunk-list .chunk-item").length;

            return {
              engineVal,
              autoChunkCheckedInit,
              chunkPanelVisibleOn,
              chunkCountOn,
              firstCardDraggable,
              hasCopyBtn,
              chunkPanelHiddenOff,
              editorLenOff,
              chunkPanelVisibleBackOn,
              chunkCountBackOn,
              chunk2ExpectedPrefix: translateChunks[1]?.slice(0, 30) || ""
            };
          })()`);

          const clipboardAfterChunk2Copy = (await readClipboardText()).slice(0, 30);

          // Live DeepL test inside real Chromium WebContentsView!
          const deeplProbeText = "Hello world from Hcut DeepL test.";
          const deeplOpen = openSearchInStudio({ query: deeplProbeText, engineId: "deepl", newTab: true });
          let deeplEditorText = "";
          let deeplFinalUrl = "";
          if (deeplOpen && deeplOpen.tabId) {
            const dTab = searchTabs.get(deeplOpen.tabId);
            for (let i = 0; i < 16; i++) {
              await new Promise((r) => setTimeout(r, 500));
              if (!dTab?.view || dTab.view.webContents.isDestroyed()) break;
              deeplFinalUrl = dTab.view.webContents.getURL() || "";
              try {
                deeplEditorText = await dTab.view.webContents.executeJavaScript(`(() => {
                  const sels = [
                    'd-textarea[data-testid="translator-source-input"] [contenteditable="true"]',
                    '[data-testid="translator-source-input"] [contenteditable="true"]',
                    'div[contenteditable="true"][role="textbox"]'
                  ];
                  for (const s of sels) {
                    const el = document.querySelector(s);
                    if (el && (el.innerText || el.textContent || "").trim()) {
                      return (el.innerText || el.textContent || "").trim();
                    }
                  }
                  return "";
                })()`);
                if (deeplEditorText.includes("Hcut DeepL")) break;
              } catch {}
            }
          }

          res.end(
            JSON.stringify({
              ok: true,
              engMap,
              aiResolved,
              deeplResolved,
              zhihuResolved,
              f2Res,
              studioChunkCheck,
              clipboardAfterChunk2Copy,
              chunk2CopyMatched: Boolean(studioChunkCheck.chunk2ExpectedPrefix && clipboardAfterChunk2Copy === studioChunkCheck.chunk2ExpectedPrefix),
              deeplFinalUrl,
              deeplEditorText,
              deeplInjectedOk: deeplEditorText.includes("Hcut DeepL")
            })
          );
          return;
        }
        if (req.url === "/test-v114-features") {
          // Verify v1.1.4:
          // 1. Default long detailed translation prompt wraps short phrase ("解说ai") & prevents AI Mode from asking back
          // 2. Idempotency guard prevents double-wrapping
          // 3. Preferences UI (#cfg-aiTranslatePrompt + #btn-reset-ai-prompt + #btn-save) custom prompt & reset round-trip
          // 4. Short/medium query uses fast direct ?udm=50&q=... URL; super-long 3500-char Chinese query triggers directTextareaInject
          // 5. Real live Google AI Mode (`udm=50`) WebContentsView load for "解说ai"!
          const shortResolved = resolveSearchUrl(config, "解说ai", "google_ai_tr");
          const idempotentCheck = formatAiTranslateQuery(config, shortResolved.effectiveQuery) === shortResolved.effectiveQuery;

          // Open Preferences window & test custom prompt + reset button + save!
          openPreferencesWindow();
          await new Promise((r) => setTimeout(r, 450));
          const prefsRoundTrip = await prefsWin.webContents.executeJavaScript(`(async () => {
            const ta = document.getElementById("cfg-aiTranslatePrompt");
            const resetBtn = document.getElementById("btn-reset-ai-prompt");
            const saveBtn = document.getElementById("btn-save");
            if (!ta || !resetBtn || !saveBtn) return { ok: false, reason: "missing-dom" };
            const initialVal = ta.value;

            // Test custom {{text}} template save
            ta.value = "请完整直译以下段落（禁反问）：\\n<原文>\\n{{text}}\\n</原文>";
            saveBtn.click();
            await new Promise((r) => setTimeout(r, 180));

            return { ok: true, initialHasDelimiter: initialVal.includes("【待翻译原文】") };
          })()`);

          const customResolved = resolveSearchUrl(config, "解说ai", "google_ai_tr");

          // Now click Reset to Default & Save in Preferences
          await prefsWin.webContents.executeJavaScript(`(async () => {
            document.getElementById("btn-reset-ai-prompt").click();
            document.getElementById("btn-save").click();
            await new Promise((r) => setTimeout(r, 180));
          })()`);
          if (prefsWin && !prefsWin.isDestroyed()) prefsWin.close();

          const afterResetResolved = resolveSearchUrl(config, "解说ai", "google_ai_tr");

          // Test URL vs Direct Inject boundary
          const shortOpen = openSearchInStudio({ query: "解说ai", engineId: "google_ai_tr", newTab: true });
          let liveAiUrl = "";
          let liveAiBodySample = "";
          if (shortOpen && shortOpen.tabId) {
            const aiTab = searchTabs.get(shortOpen.tabId);
            for (let i = 0; i < 20; i++) {
              await new Promise((r) => setTimeout(r, 550));
              if (!aiTab?.view || aiTab.view.webContents.isDestroyed()) break;
              liveAiUrl = aiTab.view.webContents.getURL() || "";
              try {
                liveAiBodySample = await aiTab.view.webContents.executeJavaScript(`(document.body?.innerText || "").slice(0, 1800)`);
                if (liveAiBodySample && liveAiBodySample.includes("跳至上一个提示") && liveAiBodySample.split("跳至上一个提示")[1]?.trim().length > 8) {
                  break;
                }
              } catch {}
            }
          }

          const longChinese = "人工智能辅助视频解说正在改变自媒体内容创作的工作流，创作者可以在几分钟内完成脚本文案整理、时间轴对齐以及多语种字幕翻译。".repeat(25);
          const hugeOpen = openSearchInStudio({ query: longChinese, engineId: "google_ai_tr", newTab: true });
          let hugeLiveBody = "";
          let hugeDomDiag = null;
          if (hugeOpen && hugeOpen.tabId) {
            const hTab = searchTabs.get(hugeOpen.tabId);
            for (let i = 0; i < 18; i++) {
              await new Promise((r) => setTimeout(r, 550));
              if (!hTab?.view || hTab.view.webContents.isDestroyed()) break;
              try {
                hugeDomDiag = await hTab.view.webContents.executeJavaScript(`(() => {
                  const bodyTxt = (document.body?.innerText || "").slice(0, 1400);
                  const textareas = Array.from(document.querySelectorAll("textarea, [contenteditable='true']")).map((el) => ({
                    tag: el.tagName,
                    name: el.getAttribute("name"),
                    aria: el.getAttribute("aria-label"),
                    ph: el.getAttribute("placeholder"),
                    role: el.getAttribute("role"),
                    w: Math.round(el.getBoundingClientRect().width),
                    h: Math.round(el.getBoundingClientRect().height),
                    valLen: (el.value || el.innerText || "").length
                  }));
                  const btns = Array.from(document.querySelectorAll("button")).filter((b) => b.getBoundingClientRect().width > 10).slice(0, 15).map((b) => ({
                    aria: b.getAttribute("aria-label"),
                    type: b.getAttribute("type"),
                    txt: (b.innerText || "").trim().slice(0, 20),
                    disabled: b.disabled
                  }));
                  return { url: location.href.slice(0, 100), bodyLen: bodyTxt.length, hasPromptInBody: bodyTxt.includes("人工智能辅助视频解说"), bodyPreview: bodyTxt.replace(/\\s+/g, " ").slice(0, 360), textareas, btns };
                })()`);
                if (hugeDomDiag && hugeDomDiag.hasPromptInBody && hugeDomDiag.bodyPreview.includes("AI 模式对话")) {
                  break;
                }
              } catch {}
            }
            hugeLiveBody = hugeDomDiag?.bodyPreview || "";
          }

          res.end(
            JSON.stringify({
              ok: true,
              shortQueryClean: shortResolved.query,
              shortEffectiveHasDelimiter: shortResolved.effectiveQuery.includes("【待翻译原文】\n解说ai"),
              shortEffectiveHasLongRule: shortResolved.effectiveQuery.includes("若待译文本较长"),
              shortEffectiveForbidsAskBack: shortResolved.effectiveQuery.includes("严禁反问目标语言"),
              idempotentCheck,
              prefsRoundTrip,
              customFormattedOk: customResolved.effectiveQuery === "请完整直译以下段落（禁反问）：\n<原文>\n解说ai\n</原文>",
              resetRestoredDefaultOk: afterResetResolved.effectiveQuery === shortResolved.effectiveQuery,
              shortUsedDirectUrl: shortOpen?.directTextareaInject === false,
              hugeUsedDirectInject: Boolean(hugeOpen?.directTextareaInject),
              liveAiUrlPrefix: liveAiUrl.slice(0, 80),
              liveAiReplyAfterPrompt: (liveAiBodySample.split("跳至上一个提示")[1] || "").replace(/\s+/g, " ").trim().slice(0, 400),
              hugeLiveSubmittedOk: Boolean(hugeDomDiag?.hasPromptInBody)
            })
          );
          return;
        }
        if (req.url === "/test-v115-perf") {
          const snipRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 120));
          const firstEntry = Array.from(residentSnippers.values())[0];

          // 1. Verify native_screen.exe immediately skips MSAA COM walk on Chrome_WidgetWin_1 / browser surfaces in < 2ms!
          const tAcc0 = performance.now();
          const nativeAccRes = await screenDaemon.queryAccessible(900, 500);
          const nativeAccMs = Number((performance.now() - tAcc0).toFixed(2));

          // 2. Benchmark 200 detecting frames over a simulated maximized Chrome_WidgetWin_1 (ego-browser),
          //    120 rubber-band selecting drag frames, and 100 locked hover frames on 3440x1440!
          const bench = await firstEntry.win.webContents.executeJavaScript(`(async () => {
            // Ensure top window is Chrome_WidgetWin_1 (exact ego-browser / X.com scenario!)
            localWindows = [
              { z: 0, depth: 1, x: 0, y: 80, w: viewCssW, h: viewCssH - 128, title: "X / ego-browser", cls: "Chrome_RenderWidgetHostHWND" },
              { z: 0, depth: 0, x: 0, y: 0, w: viewCssW, h: viewCssH - 48, title: "X / ego-browser", cls: "Chrome_WidgetWin_1" },
              ...localWindows
            ];
            phase = "detecting";
            sel = null;
            isPressingDetect = false;
            manualDepthLocked = false;
            hasCursor = true;
            mousePos = { x: 200, y: 200 };
            rebuildCandidateChain(200, 200);
            renderUi(true);

            perfStats.uiMaskRedraws = 0;
            perfStats.magHudRedraws = 0;
            perfStats.msaaQueriesSent = 0;

            // A. 200 continuous mouse moves + renderUi() frames across ego-browser
            const detectTimes = [];
            for (let i = 0; i < 200; i++) {
              const mx = 220 + (i * 7) % 1600;
              const my = 180 + (i * 5) % 600;
              const t0 = performance.now();
              window.dispatchEvent(new PointerEvent("pointermove", { clientX: mx, clientY: my, bubbles: true }));
              renderUi(false);
              detectTimes.push(performance.now() - t0);
            }

            // Wait 120ms stationary over Chrome_WidgetWin_1 to confirm ZERO MSAA IPC queries fire!
            await new Promise((r) => setTimeout(r, 120));
            const uiMaskRedrawsDuring200Moves = perfStats.uiMaskRedraws;
            const magHudRedrawsDuring200Moves = perfStats.magHudRedraws;
            const msaaQueriesOverBrowser = perfStats.msaaQueriesSent;
            const magHudVisibleInDetect = !magHudCanvas.classList.contains("hidden");
            const magHudSize = { w: magHudCanvas.width, h: magHudCanvas.height };

            // B. 120 rubber-band selecting drag frames (4-quad fillRect mask + hardware sprite magnifier)
            const dragTimes = [];
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 180, clientY: 160, bubbles: true }));
            for (let i = 1; i <= 120; i++) {
              const mx = 180 + i * 8;
              const my = 160 + i * 5;
              const t0 = performance.now();
              window.dispatchEvent(new PointerEvent("pointermove", { clientX: mx, clientY: my, bubbles: true }));
              renderUi(false);
              dragTimes.push(performance.now() - t0);
            }
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 180 + 120 * 8, clientY: 160 + 120 * 5, bubbles: true }));
            const magHudHiddenWhenLocked = magHudCanvas.classList.contains("hidden");

            // C. 100 locked hover frames with activeGroup="shapes" (PaintBar + SubBar open — zero offsetWidth reflow!)
            activeGroup = "shapes";
            updateToolButtons();
            const lockedTimes = [];
            for (let i = 0; i < 100; i++) {
              const mx = 250 + i * 4;
              const my = 240 + i * 2;
              const t0 = performance.now();
              window.dispatchEvent(new PointerEvent("pointermove", { clientX: mx, clientY: my, bubbles: true }));
              renderUi(false);
              lockedTimes.push(performance.now() - t0);
            }

            const statsOf = (arr) => {
              const sorted = arr.slice().sort((a, b) => a - b);
              const avg = arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length);
              const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
              const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] || 0;
              return {
                avgMs: Number(avg.toFixed(3)),
                p95Ms: Number(p95.toFixed(3)),
                p99Ms: Number(p99.toFixed(3))
              };
            };

            return {
              canvasPhysSize: { w: uiCanvas.width, h: uiCanvas.height },
              magHudSize,
              magHudVisibleInDetect,
              magHudHiddenWhenLocked,
              uiMaskRedrawsDuring200Moves,
              magHudRedrawsDuring200Moves,
              msaaQueriesOverBrowser,
              detect200: statsOf(detectTimes),
              rubberBand120: statsOf(dragTimes),
              lockedHover100: statsOf(lockedTimes)
            };
          })()`);

          hideSnipperSession();
          res.end(
            JSON.stringify({
              ok: true,
              snipStartup: { captureMs: snipRes.captureMs, nativeMs: snipRes.nativeMs, totalShowMs: snipRes.totalShowMs },
              nativeAccRes,
              nativeAccMs,
              bench
            })
          );
          return;
        }
        if (req.url === "/test-counter-e2e") {
          const snipRes = await startSnipSession("normal");
          await new Promise((r) => setTimeout(r, 120));
          const firstEntry = Array.from(residentSnippers.values())[0];
          const savedPerColorBefore = Boolean(config.snip?.counterPerColor);
          const e2e = await firstEntry.win.webContents.executeJavaScript(`(async () => {
            phase = "locked";
            sel = snapRectToPhys({ x: 120, y: 120, w: 640, h: 420 });
            actions = [];
            undoStack = [];
            redoStack = [];
            counterState.setPerColor(false, []);
            counterState.setLocked(false);
            counterState.reset({ color: "#FF3B30" });
            setStrokeColor("#FF3B30");
            activeGroup = "counter";
            updateToolButtons();
            renderUi(true);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const subVisible = !document.getElementById("sub-counter").classList.contains("hidden");
            const subRect = document.getElementById("subbar").getBoundingClientRect();
            const subNoOverflow = subRect.right <= window.innerWidth && subRect.left >= 0 && subRect.height <= 42;

            // 1. Move cursor into sel -> ghost preview appears showing "1"
            window.dispatchEvent(new PointerEvent("pointermove", { clientX: 220, clientY: 220, bubbles: true }));
            const ghostVisible1 = !counterGhostPreview.classList.contains("hidden") && counterGhostPreview.textContent === "1";

            // 2. Stamp 1, 2
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 220, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 220, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 300, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 300, clientY: 220, bubbles: true }));
            const afterTwo = { nums: actions.map((a) => a.num), inputVal: inputCounterNext.value };

            // 3. Undo #2 -> nextNum automatically rewinds to 2 (bug fix!)
            undoAnnotation();
            const afterUndo = { nums: actions.map((a) => a.num), inputVal: inputCounterNext.value };

            // 4. Alt+Click -> repeats #1 without advancing nextNum (stays 2)
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, altKey: true, clientX: 360, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, altKey: true, clientX: 360, clientY: 220, bubbles: true }));
            const afterAlt = { nums: actions.map((a) => a.num), inputVal: inputCounterNext.value };

            // 5. Reset to 1 button -> stamps fresh 1, 2 while keeping old badges
            btnCounterReset.click();
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 420, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 420, clientY: 220, bubbles: true }));
            const afterResetStamp = { nums: actions.map((a) => a.num), inputVal: inputCounterNext.value };

            // 6. Keyboard 1-9 direct select (press "5") & Lock toggle
            const prevWidth = groupWidths.counter;
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true }));
            const afterKey5 = { nextNum: counterState.nextNum, inputVal: inputCounterNext.value, widthUnchanged: groupWidths.counter === prevWidth };
            btnCounterLock.click();
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 480, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 480, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 540, clientY: 220, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 540, clientY: 220, bubbles: true }));
            const afterLockTwo = { nums: actions.slice(-2).map((a) => a.num), nextNum: counterState.nextNum };
            btnCounterLock.click();

            // 7. Per-color independent sequence toggle: turn ON -> switch to blue -> starts at 1!
            btnCounterPerColor.click();
            setStrokeColor("#007AFF");
            const blueStartNum = counterState.nextNum;
            window.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 220, clientY: 320, bubbles: true }));
            window.dispatchEvent(new PointerEvent("pointerup", { button: 0, clientX: 220, clientY: 320, bubbles: true }));
            const afterBlueStamp = { lastNum: actions[actions.length - 1].num, nextBlue: counterState.nextNum };
            setStrokeColor("#FF3B30");
            const redResumeNum = counterState.nextNum; // red max is 5 -> resumes 6!

            // 8. Double-click existing counter badge (index 0 at 220,220) to inline-edit -> change to "A"
            activeGroup = null;
            updateToolButtons();
            const ghostHiddenWhenNoTool = counterGhostPreview.classList.contains("hidden");
            window.dispatchEvent(new MouseEvent("dblclick", { clientX: 220, clientY: 220, bubbles: true }));
            const editorOpened = !counterInlineEditor.classList.contains("hidden");
            counterInlineEditor.value = "A";
            counterInlineEditor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            const afterInlineEdit = { firstNum: actions[0].num, editorClosed: counterInlineEditor.classList.contains("hidden") };

            return {
              subVisible,
              subNoOverflow,
              ghostVisible1,
              afterTwo,
              afterUndo,
              afterAlt,
              afterResetStamp,
              afterKey5,
              afterLockTwo,
              blueStartNum,
              afterBlueStamp,
              redResumeNum,
              ghostHiddenWhenNoTool,
              editorOpened,
              afterInlineEdit
            };
          })()`);
          // Restore saved user preference after E2E so test doesn't pollute config.json
          config.snip = { ...(config.snip || {}), counterPerColor: savedPerColorBefore };
          try {
            saveConfig(config);
          } catch {}
          hideSnipperSession();
          res.end(JSON.stringify({ ok: true, snipStartup: Boolean(snipRes?.ok), e2e }));
          return;
        }
        if (req.url === "/hide-snip") {
          hideSnipperSession();
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.url === "/quit") {
          res.end(JSON.stringify({ ok: true }));
          setTimeout(() => {
            isQuitting = true;
            app.quit();
          }, 100);
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: "not found" }));
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  });
  srv.listen(port, "127.0.0.1");
}

/* =========================================================================
 * 9. Application Lifecycle Bootstrap
 * ========================================================================= */
app.on("window-all-closed", () => {});

app.on("before-quit", () => {
  isQuitting = true;
  abortScrollCaptureSyncCleanup({ quitting: true });
  if (mToolboxTrayTimer) {
    clearInterval(mToolboxTrayTimer);
    mToolboxTrayTimer = null;
  }
  if (mToolboxWatcher) {
    try {
      mToolboxWatcher.close();
    } catch {}
    mToolboxWatcher = null;
  }
  if (tray && !tray.isDestroyed()) {
    try {
      tray.destroy();
    } catch {}
    tray = null;
  }
  try {
    globalShortcut.unregisterAll();
  } catch {}
  for (const { win } of residentSnippers.values()) {
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch {}
    }
  }
  screenDaemon.stop({ permanent: true });
});

app.on("will-quit", () => {
  isQuitting = true;
  abortScrollCaptureSyncCleanup({ quitting: true });
  try {
    globalShortcut.unregisterAll();
  } catch {}
  screenDaemon.stop({ permanent: true });
});

app.whenReady().then(() => {
  if (cliArgs.includes("--quit")) {
    isQuitting = true;
    app.quit();
    return;
  }
  config.general.launchAtLogin = readLaunchAtLoginRegistry();
  try {
    nativeTheme.themeSource = config.general?.theme || "light";
  } catch {}

  nativeTheme.on("updated", () => {
    if ((config.general?.theme || "light") === "system") {
      applyThemePreference("system");
    }
  });

  setupIpcHandlers();
  screenDaemon.ensureStarted();
  // Pre-allocate RAM-mapped DIBSection capture slots on startup so even the 1st F1 press runs in ~7ms!
  screenDaemon.captureFast(process.pid).catch(() => {});
  prewarmResidentSnipperPool();
  createStudioWindow();

  electron.screen.on("display-added", () => prewarmResidentSnipperPool());
  electron.screen.on("display-removed", () => prewarmResidentSnipperPool());
  electron.screen.on("display-metrics-changed", () => prewarmResidentSnipperPool());

  syncMToolboxTrayVisibility();
  try {
    if (fs.existsSync(MTOOLBOX_CONFIG_DIR)) {
      mToolboxWatcher = fs.watch(MTOOLBOX_CONFIG_DIR, () => {
        try { syncMToolboxTrayVisibility(); } catch {}
      });
    }
  } catch {}
  mToolboxTrayTimer = setInterval(syncMToolboxTrayVisibility, 15000);
  registerAllHotkeys();

  if (TEST_PORT > 0) {
    startTestControlServer(TEST_PORT);
  } else if (cliArgs.some((a) => ["--snip", "--ocr", "--paste", "--search", "--prefs", "--studio"].includes(a))) {
    handleCliCommand(cliArgs);
  }
});
