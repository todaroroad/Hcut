"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

function resolveUnpacked(p) {
  return p.includes("app.asar") && !p.includes("app.asar.unpacked")
    ? p.replace("app.asar", "app.asar.unpacked")
    : p;
}

const APP_DIR = path.resolve(__dirname, ".."); // .../resources/app or .../resources/app.asar
const UNPACKED_APP_DIR = resolveUnpacked(APP_DIR);
const IS_ASAR = APP_DIR.includes("app.asar");
const PORTABLE_DIR = process.env.PORTABLE_EXECUTABLE_DIR || "";

function resolveDataAndSaveDirs() {
  // 1. Single-file electron-builder Portable .exe: persist next to the real .exe (never in %TEMP%!)
  if (PORTABLE_DIR) {
    const portableData = path.join(PORTABLE_DIR, "Hcut_Data");
    try {
      fs.mkdirSync(portableData, { recursive: true });
      return { dataDir: portableData, savedDir: path.join(portableData, "captures") };
    } catch {}
  }

  // 2. Unpacked green portable folder (e.g. Hcut/Hcut.exe + resources/app): keep ./data inside folder
  if (!IS_ASAR) {
    const rootDir = path.resolve(APP_DIR, "..", "..");
    // When running via `electron .` during dev, APP_DIR itself is project root if package.json is in APP_DIR
    const baseRoot = fs.existsSync(path.join(APP_DIR, "src", "main.js")) && !APP_DIR.endsWith(path.join("resources", "app"))
      ? APP_DIR
      : rootDir;
    const localData = path.join(baseRoot, "data");
    try {
      fs.mkdirSync(localData, { recursive: true });
      return { dataDir: localData, savedDir: path.join(localData, "captures") };
    } catch {}
  }

  // 3. Installed NSIS build (Program Files / AppData\Local\Programs): use %LOCALAPPDATA%\Hcut + Pictures\Hcut
  const appLocal = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Hcut");
  const picturesDir = path.join(os.homedir(), "Pictures", "Hcut");
  return { dataDir: appLocal, savedDir: picturesDir };
}

const { dataDir: DATA_DIR, savedDir: SAVED_DIR } = resolveDataAndSaveDirs();
const ROOT_DIR = PORTABLE_DIR || path.resolve(APP_DIR, "..", "..");
const USERDATA_DIR = path.join(DATA_DIR, "userdata");
const SNAP_DIR = path.join(DATA_DIR, "temp_snap");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");

const ASSETS_DIR = path.join(UNPACKED_APP_DIR, "assets");
const PPOCR_DIR = path.join(ASSETS_DIR, "onnx", "ppocr");
const LOGO_DIR = path.join(ASSETS_DIR, "logo");
const LIB_DIR = path.join(UNPACKED_APP_DIR, "lib");

const DEFAULT_ENGINES = [
  { id: "bing", name: "必应", type: "search", url: "https://cn.bing.com/search?q=%s" },
  { id: "google", name: "Google", type: "search", url: "https://www.google.com/search?q=%s" },
  { id: "baidu", name: "百度", type: "search", url: "https://www.baidu.com/s?wd=%s" },
  { id: "github", name: "GitHub", type: "search", url: "https://github.com/search?q=%s" },
  { id: "zhihu", name: "知乎", type: "search", url: "https://www.bing.com/search?q=site%3Azhihu.com+%s" },
  { id: "google_ai_tr", name: "Google AI 翻译", type: "translate", url: "https://www.google.com/search?udm=50&q=%s" },
  { id: "google_tr", name: "Google 翻译", type: "translate", url: "https://translate.google.com/?sl=auto&tl=zh-CN&text=%s&op=translate" },
  { id: "deepl", name: "DeepL", type: "translate", url: "https://www.deepl.com/zh/translator#auto/zh-hans/%s" },
  { id: "bing_dict", name: "必应翻译", type: "translate", url: "https://www.bing.com/translator?text=%s&from=auto&to=zh-Hans" },
  { id: "baidu_tr", name: "百度翻译", type: "translate", url: "https://fanyi.baidu.com/mtpe-individual/transText?query=%s&lang=auto2zh" }
];

const DEFAULT_CONFIG = {
  general: {
    launchAtLogin: false,
    defaultSaveDir: SAVED_DIR,
    quickSaveWithoutDialog: false,
    theme: "light" // "light" | "dark" | "system"
  },
  hotkeys: {
    snip: "F1",
    clipTranslate: "F2",
    paste: "F3",
    togglePins: "Shift+F3",
    ocrSnip: "Alt+O",
    selectSearch: "Alt+S"
  },
  snip: {
    autoDetectWindows: true,
    showMagnifier: true,
    hexColorDefault: false,
    copyOnSelection: false,
    toolPresets: {}
  },
  pin: {
    shadow: true,
    borderColor: "#007AFF",
    defaultOpacity: 100,
    doubleClickClose: true
  },
  ocr: {
    autoCopyOcrText: false,
    autoRemoveNewlines: false,
    chineseRatioThreshold: 0.2
  },
  search: {
    autoSelectSearch: true,
    openInBuiltinTab: true,
    autoChunkTranslate: true,
    defaultSearchEngine: "bing",
    defaultTranslateEngine: "google_ai_tr",
    enginesVersion: 3,
    engines: DEFAULT_ENGINES
  }
};

function ensureDirs() {
  for (const d of [DATA_DIR, USERDATA_DIR, SNAP_DIR, SAVED_DIR]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

function getEffectiveSaveDir(cfg) {
  const custom = cfg && cfg.general && typeof cfg.general.defaultSaveDir === "string"
    ? cfg.general.defaultSaveDir.trim()
    : "";
  const target = custom || SAVED_DIR;
  try {
    fs.mkdirSync(target, { recursive: true });
    return target;
  } catch {
    fs.mkdirSync(SAVED_DIR, { recursive: true });
    return SAVED_DIR;
  }
}

function buildCaptureFilename(prefix = "Hcut") {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
}

function deepMerge(base, extra) {
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function migrateLegacyEngines(merged) {
  let dirty = false;
  if (!Array.isArray(merged.search.engines) || merged.search.engines.length === 0) {
    merged.search.engines = DEFAULT_ENGINES.map((e) => ({ ...e }));
    merged.search.enginesVersion = 2;
    return true;
  }

  const LEGACY_URL_UPGRADES = {
    deepl: {
      oldPattern: /^https:\/\/www\.deepl\.com\/translator#auto\/zh\/%s$/i,
      nextUrl: "https://www.deepl.com/zh/translator#auto/zh-hans/%s"
    },
    baidu_tr: {
      oldPattern: /^https:\/\/fanyi\.baidu\.com\/#auto\/zh\/%s$/i,
      nextUrl: "https://fanyi.baidu.com/mtpe-individual/transText?query=%s&lang=auto2zh"
    },
    bing_dict: {
      oldPattern: /^https:\/\/cn\.bing\.com\/dict\/search\?q=%s$/i,
      nextUrl: "https://www.bing.com/translator?text=%s&from=auto&to=zh-Hans"
    },
    zhihu: {
      oldPattern: /^https:\/\/www\.zhihu\.com\/search\?type=content&q=%s$/i,
      nextUrl: "https://www.bing.com/search?q=site%3Azhihu.com+%s"
    }
  };

  for (const eng of merged.search.engines) {
    const up = LEGACY_URL_UPGRADES[eng.id];
    if (up && up.oldPattern.test(String(eng.url || ""))) {
      eng.url = up.nextUrl;
      dirty = true;
    }
  }

  if (!merged.search.engines.some((e) => e.id === "google_ai_tr")) {
    const aiDef = DEFAULT_ENGINES.find((e) => e.id === "google_ai_tr");
    const trIdx = merged.search.engines.findIndex((e) => e.type === "translate");
    if (trIdx >= 0) merged.search.engines.splice(trIdx, 0, { ...aiDef });
    else merged.search.engines.push({ ...aiDef });
    dirty = true;
  }

  if ((merged.search.enginesVersion || 0) < 3) {
    merged.search.defaultTranslateEngine = "google_ai_tr";
    merged.search.enginesVersion = 3;
    dirty = true;
  }
  return dirty;
}

function loadConfig() {
  ensureDirs();
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      const hadVersion = raw?.search?.enginesVersion || 0;
      const merged = deepMerge(DEFAULT_CONFIG, raw);
      merged.search.enginesVersion = hadVersion;
      const migrated = migrateLegacyEngines(merged);
      if (!merged.general.defaultSaveDir) {
        merged.general.defaultSaveDir = SAVED_DIR;
      }
      if (migrated) saveConfig(merged);
      return merged;
    }
  } catch {}
  saveConfig(DEFAULT_CONFIG);
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function saveConfig(cfg) {
  ensureDirs();
  const merged = deepMerge(DEFAULT_CONFIG, cfg);
  if (!merged.general.defaultSaveDir) {
    merged.general.defaultSaveDir = SAVED_DIR;
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), "utf8");
  return merged;
}

function resolveSearchUrl(cfg, query, preferredEngineId = null, forceType = null) {
  const clean = String(query || "").trim();
  if (!clean) return null;
  if (/^https?:\/\/\S+$/i.test(clean) && !preferredEngineId && !forceType) {
    return { url: clean, engineName: "直达链接", engineId: "direct", query: clean };
  }
  const engines = (cfg.search && cfg.search.engines) || DEFAULT_ENGINES;
  let engine = preferredEngineId ? engines.find((e) => e.id === preferredEngineId) : null;

  if (!engine) {
    if (forceType === "translate") {
      engine = engines.find((e) => e.id === cfg.search.defaultTranslateEngine) || engines.find((e) => e.type === "translate");
    } else if (forceType === "search") {
      engine = engines.find((e) => e.id === cfg.search.defaultSearchEngine) || engines.find((e) => e.type === "search");
    } else {
      const chars = Array.from(clean.replace(/\s+/g, ""));
      const cjkCount = chars.filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length;
      const ratio = chars.length > 0 ? cjkCount / chars.length : 1;
      const threshold = Number(cfg.ocr?.chineseRatioThreshold ?? 0.2);
      const isSingleWordOrShortEnglish =
        chars.length > 0 &&
        chars.length <= 42 &&
        ratio < threshold &&
        /^[a-zA-Z0-9\s\-_.,'"?!]+$/.test(clean) &&
        clean.split(/\s+/).length <= 4;
      const targetId = isSingleWordOrShortEnglish ? cfg.search.defaultTranslateEngine : cfg.search.defaultSearchEngine;
      engine = engines.find((e) => e.id === targetId) || engines[0];
    }
  }

  const tpl = engine ? engine.url : "https://cn.bing.com/search?q=%s";
  const engId = engine ? engine.id : "bing";

  // Engine-specific formatting:
  // - Google AI Translate (`google_ai_tr`): append "\n\n翻译这一段" prompt automatically!
  // - DeepL (`deepl`): escape '/' and '|' in hash route as '\/' and '\|' before percent-encoding!
  let effectiveQuery = clean;
  let encodedForUrl = encodeURIComponent(clean);
  if (engId === "google_ai_tr") {
    effectiveQuery = /翻译这一段\s*$/.test(clean) ? clean : `${clean}\n\n翻译这一段`;
    encodedForUrl = encodeURIComponent(effectiveQuery);
  } else if (engId === "deepl") {
    const escapedForDeepL = clean.replace(/\\/g, "\\\\").replace(/\//g, "\\/").replace(/\|/g, "\\|");
    encodedForUrl = encodeURIComponent(escapedForDeepL);
  }

  return {
    url: tpl.replace("%s", encodedForUrl),
    engineName: engine ? engine.name : "必应",
    engineId: engId,
    query: clean,
    effectiveQuery
  };
}

module.exports = {
  APP_DIR,
  ROOT_DIR,
  DATA_DIR,
  USERDATA_DIR,
  SNAP_DIR,
  SAVED_DIR,
  CONFIG_PATH,
  ASSETS_DIR,
  PPOCR_DIR,
  LOGO_DIR,
  LIB_DIR,
  DEFAULT_CONFIG,
  DEFAULT_ENGINES,
  ensureDirs,
  getEffectiveSaveDir,
  buildCaptureFilename,
  loadConfig,
  saveConfig,
  resolveSearchUrl
};
