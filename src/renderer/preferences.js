"use strict";

const { ipcRenderer } = require("electron");

const PANE_TITLES = {
  general: "常规与保存",
  hk: "全局快捷键",
  snip: "截屏与放大镜",
  pin: "悬浮贴图",
  ocr: "OCR 与选中搜索"
};

let cfg = null;
let defaultAiPrompt = "";

function applyTheme(resolved) {
  document.documentElement.dataset.theme = resolved === "dark" ? "dark" : "light";
}

ipcRenderer.on("theme-changed", (_e, { resolved, pref }) => {
  applyTheme(resolved);
  if (cfg && pref) {
    cfg.general.theme = pref;
    syncThemeSegmented(pref);
  }
});

ipcRenderer.on("prefs-external-update", (_e, nextCfg, meta) => {
  if (!nextCfg) return;
  const changed = Array.isArray(meta?.changedKeys) ? new Set(meta.changedKeys) : null;
  if (!cfg) {
    cfg = nextCfg;
  } else {
    // Only merge externally changed fields so unsaved user drafts (hotkeys/dir/prompt/toggles) are NEVER clobbered!
    if (!changed || changed.has("general.launchAtLogin")) {
      if (!cfg.general) cfg.general = {};
      cfg.general.launchAtLogin = Boolean(nextCfg.general?.launchAtLogin);
      document.getElementById("cfg-launchAtLogin").checked = cfg.general.launchAtLogin;
    }
    if (!changed || changed.has("snip.quality")) {
      if (!cfg.snip) cfg.snip = {};
      cfg.snip.quality = nextCfg.snip?.quality || "high";
      syncQualitySegmented(cfg.snip.quality);
    }
    if (!changed || changed.has("search.autoChunkTranslate")) {
      if (!cfg.search) cfg.search = {};
      cfg.search.autoChunkTranslate = nextCfg.search?.autoChunkTranslate !== false;
      const chunkEl = document.getElementById("cfg-autoChunkTranslate");
      if (chunkEl) chunkEl.checked = cfg.search.autoChunkTranslate;
    }
    return;
  }
  document.getElementById("cfg-launchAtLogin").checked = Boolean(cfg.general?.launchAtLogin);
  syncQualitySegmented(cfg.snip?.quality || "high");
  const chunkEl = document.getElementById("cfg-autoChunkTranslate");
  if (chunkEl) chunkEl.checked = cfg.search?.autoChunkTranslate !== false;
});

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => {
    const id = item.dataset.pane;
    document.querySelectorAll(".nav-item").forEach((n) => {
      const active = n === item;
      n.classList.toggle("active", active);
      n.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".pane").forEach((p) => {
      p.classList.toggle("active", p.id === `pane-${id}`);
    });
    document.getElementById("pane-heading").textContent = PANE_TITLES[id] || "";
  });
});

function syncThemeSegmented(themeVal) {
  document.querySelectorAll("#theme-segmented .apple-seg-btn").forEach((btn) => {
    const active = btn.dataset.themeVal === themeVal;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
    btn.tabIndex = active ? 0 : -1;
  });
}

function syncQualitySegmented(qualityVal) {
  const q = qualityVal === "low" || qualityVal === "medium" || qualityVal === "high" ? qualityVal : "high";
  document.querySelectorAll("#quality-segmented .apple-seg-btn").forEach((btn) => {
    const active = btn.dataset.qualityVal === q;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
    btn.tabIndex = active ? 0 : -1;
  });
}

function bindRadioGroupArrowKeys(groupId) {
  const grp = document.getElementById(groupId);
  if (!grp) return;
  grp.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const btns = Array.from(grp.querySelectorAll('[role="radio"]'));
    const cur = btns.indexOf(document.activeElement);
    if (cur < 0 || btns.length < 2) return;
    e.preventDefault();
    const nextIdx = e.key === "ArrowRight" ? (cur + 1) % btns.length : (cur - 1 + btns.length) % btns.length;
    btns[nextIdx].focus();
    btns[nextIdx].click();
  });
}
bindRadioGroupArrowKeys("theme-segmented");
bindRadioGroupArrowKeys("quality-segmented");

document.querySelectorAll("#theme-segmented .apple-seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!cfg) return;
    const val = btn.dataset.themeVal;
    if (!cfg.general) cfg.general = {};
    cfg.general.theme = val;
    syncThemeSegmented(val);
    // Surgical patch IPC so instant theme toggle NEVER commits unsaved hotkey/dir/prompt drafts!
    const res = await ipcRenderer.invoke("prefs-patch-config", { general: { theme: val } });
    if (res && res.resolvedTheme) applyTheme(res.resolvedTheme);
  });
});

document.querySelectorAll("#quality-segmented .apple-seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!cfg) return;
    const val = btn.dataset.qualityVal;
    if (!cfg.snip) cfg.snip = {};
    cfg.snip.quality = val;
    syncQualitySegmented(val);
    // Surgical patch IPC so instant quality toggle NEVER commits unsaved hotkey/dir/prompt drafts!
    await ipcRenderer.invoke("prefs-patch-config", { snip: { quality: val } });
  });
});

function renderHotkeyStatuses(hkStatus) {
  for (const [k, st] of Object.entries(hkStatus || {})) {
    const el = document.getElementById(`st-${k}`);
    if (!el) continue;
    if (!st.ok) {
      el.className = "hk-pill hk-warn";
      el.textContent = "冲突未生效";
    } else if (st.fallbackUsed) {
      el.className = "hk-pill hk-warn";
      el.textContent = `备用: ${st.active}`;
    } else {
      el.className = "hk-pill hk-ok";
      el.textContent = "已生效";
    }
  }
}

async function init() {
  const state = await ipcRenderer.invoke("prefs-get-state");
  cfg = state.config;
  defaultAiPrompt = state.defaultAiTranslatePrompt || cfg?.search?.aiTranslatePrompt || "";
  applyTheme(state.resolvedTheme || "light");

  // General & Save
  document.getElementById("cfg-launchAtLogin").checked = Boolean(cfg.general?.launchAtLogin);
  document.getElementById("cfg-defaultSaveDir").value = cfg.general?.defaultSaveDir || state.defaultCapturesDir || "";
  document.getElementById("cfg-quickSaveWithoutDialog").checked = Boolean(cfg.general?.quickSaveWithoutDialog);
  syncThemeSegmented(cfg.general?.theme || "light");
  syncQualitySegmented(cfg.snip?.quality || "high");

  // Hotkeys
  document.querySelectorAll(".hk-input").forEach((inp) => {
    const keyName = inp.dataset.hk;
    inp.value = cfg.hotkeys[keyName] || "";
    inp.addEventListener("keydown", (e) => {
      e.preventDefault();
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      if (e.key === "Backspace" || e.key === "Escape") {
        inp.blur();
        return;
      }
      const mods = [];
      if (e.ctrlKey || e.metaKey) mods.push("CommandOrControl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      const mainKey = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      const combo = [...mods, mainKey].join("+");
      inp.value = combo;
      cfg.hotkeys[keyName] = combo;
    });
  });

  renderHotkeyStatuses(state.hotkeyStatus);

  // Snip
  document.getElementById("cfg-autoDetectWindows").checked = cfg.snip.autoDetectWindows !== false;
  document.getElementById("cfg-showMagnifier").checked = cfg.snip.showMagnifier !== false;
  document.getElementById("cfg-hexColorDefault").checked = Boolean(cfg.snip.hexColorDefault);
  document.getElementById("cfg-copyOnSelection").checked = Boolean(cfg.snip.copyOnSelection);

  // Pin
  document.getElementById("cfg-borderColor").value = cfg.pin.borderColor || "#007AFF";
  const opVal = Number(cfg.pin.defaultOpacity || 100);
  const opSlider = document.getElementById("cfg-defaultOpacity");
  const opOut = document.getElementById("opacity-readout");
  opSlider.value = opVal;
  opOut.textContent = `${opVal}%`;
  opSlider.addEventListener("input", () => {
    opOut.textContent = `${opSlider.value}%`;
  });
  document.getElementById("cfg-doubleClickClose").checked = cfg.pin.doubleClickClose !== false;

  // OCR & Search
  document.getElementById("cfg-autoSelectSearch").checked = cfg.search.autoSelectSearch !== false;
  document.getElementById("cfg-openInBuiltinTab").checked = cfg.search.openInBuiltinTab !== false;
  document.getElementById("cfg-autoChunkTranslate").checked = cfg.search.autoChunkTranslate !== false;
  document.getElementById("cfg-autoCopyOcrText").checked = Boolean(cfg.ocr.autoCopyOcrText);
  document.getElementById("cfg-autoRemoveNewlines").checked = Boolean(cfg.ocr.autoRemoveNewlines);

  const sSel = document.getElementById("cfg-defaultSearchEngine");
  const tSel = document.getElementById("cfg-defaultTranslateEngine");
  sSel.innerHTML = "";
  tSel.innerHTML = "";
  for (const eng of cfg.search.engines || []) {
    const o1 = document.createElement("option");
    o1.value = eng.id;
    o1.textContent = eng.name;
    sSel.appendChild(o1);

    const o2 = document.createElement("option");
    o2.value = eng.id;
    o2.textContent = eng.name;
    tSel.appendChild(o2);
  }
  sSel.value = cfg.search.defaultSearchEngine || "bing";
  tSel.value = cfg.search.defaultTranslateEngine || "google_ai_tr";
  document.getElementById("cfg-aiTranslatePrompt").value = cfg.search.aiTranslatePrompt || defaultAiPrompt;
}

document.getElementById("btn-reset-ai-prompt").addEventListener("click", () => {
  const promptEl = document.getElementById("cfg-aiTranslatePrompt");
  promptEl.value = defaultAiPrompt;
  if (cfg && cfg.search) {
    cfg.search.aiTranslatePrompt = defaultAiPrompt;
  }
});

ipcRenderer.on("prefs-hotkey-status", (_e, hk) => renderHotkeyStatuses(hk));

document.getElementById("btn-choose-dir").addEventListener("click", async () => {
  const res = await ipcRenderer.invoke("prefs-choose-save-dir");
  if (res && res.ok && res.dir) {
    document.getElementById("cfg-defaultSaveDir").value = res.dir;
    if (cfg) cfg.general.defaultSaveDir = res.dir;
  }
});

document.getElementById("btn-open-dir").addEventListener("click", async () => {
  const dir = document.getElementById("cfg-defaultSaveDir").value;
  await ipcRenderer.invoke("prefs-open-save-dir", dir);
});

document.getElementById("btn-reclaim").addEventListener("click", async () => {
  const res = await ipcRenderer.invoke("prefs-rebind-hotkeys");
  renderHotkeyStatuses(res.hotkeyStatus);
});

document.getElementById("btn-save").addEventListener("click", async () => {
  if (!cfg) return;
  cfg.general.launchAtLogin = document.getElementById("cfg-launchAtLogin").checked;
  cfg.general.defaultSaveDir = document.getElementById("cfg-defaultSaveDir").value.trim();
  cfg.general.quickSaveWithoutDialog = document.getElementById("cfg-quickSaveWithoutDialog").checked;

  cfg.snip.autoDetectWindows = document.getElementById("cfg-autoDetectWindows").checked;
  cfg.snip.showMagnifier = document.getElementById("cfg-showMagnifier").checked;
  cfg.snip.hexColorDefault = document.getElementById("cfg-hexColorDefault").checked;
  cfg.snip.copyOnSelection = document.getElementById("cfg-copyOnSelection").checked;

  cfg.pin.borderColor = document.getElementById("cfg-borderColor").value;
  cfg.pin.defaultOpacity = Number(document.getElementById("cfg-defaultOpacity").value || 100);
  cfg.pin.doubleClickClose = document.getElementById("cfg-doubleClickClose").checked;

  cfg.search.autoSelectSearch = document.getElementById("cfg-autoSelectSearch").checked;
  cfg.search.openInBuiltinTab = document.getElementById("cfg-openInBuiltinTab").checked;
  cfg.search.autoChunkTranslate = document.getElementById("cfg-autoChunkTranslate").checked;
  cfg.search.defaultSearchEngine = document.getElementById("cfg-defaultSearchEngine").value;
  cfg.search.defaultTranslateEngine = document.getElementById("cfg-defaultTranslateEngine").value;
  const promptInputVal = document.getElementById("cfg-aiTranslatePrompt").value.trim();
  cfg.search.aiTranslatePrompt = promptInputVal || defaultAiPrompt;
  document.getElementById("cfg-aiTranslatePrompt").value = cfg.search.aiTranslatePrompt;
  cfg.ocr.autoCopyOcrText = document.getElementById("cfg-autoCopyOcrText").checked;
  cfg.ocr.autoRemoveNewlines = document.getElementById("cfg-autoRemoveNewlines").checked;

  const res = await ipcRenderer.invoke("prefs-save-config", cfg);
  renderHotkeyStatuses(res.hotkeyStatus);
  if (res.resolvedTheme) applyTheme(res.resolvedTheme);
  document.getElementById("cfg-launchAtLogin").checked = Boolean(res.config?.general?.launchAtLogin);

  const toast = document.getElementById("save-toast");
  toast.textContent = "设置已保存并立即生效";
  setTimeout(() => (toast.textContent = ""), 2200);
});

document.getElementById("btn-close").addEventListener("click", () => window.close());

init();
