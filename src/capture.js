"use strict";

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { spawn, execFile } = require("child_process");
let electron = null;
try {
  electron = require("electron");
} catch {}
const { LIB_DIR, SNAP_DIR } = require("./config");

const NATIVE_SCREEN_EXE = path.join(LIB_DIR, "native_screen.exe");
const COPY_EXE = path.join(LIB_DIR, "copy.exe");

class NativeScreenDaemon {
  constructor(exePath = NATIVE_SCREEN_EXE) {
    this.exePath = exePath;
    this.proc = null;
    this.buffer = "";
    this.pending = [];
    this.stopping = false;
    this.eventListeners = new Set();
    this.exitListeners = new Set();
  }

  onEvent(fn) {
    if (typeof fn === "function") this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  onDaemonExit(fn) {
    if (typeof fn === "function") this.exitListeners.add(fn);
    return () => this.exitListeners.delete(fn);
  }

  _emitAsyncEvent(line) {
    for (const fn of this.eventListeners) {
      try { fn(line); } catch {}
    }
  }

  isRunning() {
    return Boolean(this.proc && !this.proc.killed && !this.stopping);
  }

  _drainPending(reason = "daemon exited") {
    while (this.pending.length) {
      const w = this.pending.shift();
      clearTimeout(w.timer);
      w.resolve({ ok: false, error: reason });
    }
  }

  ensureStarted() {
    if (this.stopping) return;
    if (this.proc && !this.proc.killed) return;
    if (!fs.existsSync(this.exePath)) return;
    try {
      const child = spawn(this.exePath, [], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true
      });
      this.proc = child;
      this.buffer = "";

      // Absorb async EPIPE / EOF errors on child pipes so shutdown teardown never throws uncaughtException in Electron main process
      child.on("error", () => {});
      if (child.stdin) {
        child.stdin.on("error", () => {});
      }
      if (child.stdout) {
        child.stdout.on("error", () => {});
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          if (this.proc !== child) return;
          this.buffer += chunk;
          let idx;
          while ((idx = this.buffer.indexOf("\n")) >= 0) {
            const line = this.buffer.slice(0, idx).trim();
            this.buffer = this.buffer.slice(idx + 1);
            if (!line) continue;
            if (line.startsWith("EVT|")) {
              this._emitAsyncEvent(line);
              continue;
            }
            const waiter = this.pending.shift();
            if (waiter) {
              clearTimeout(waiter.timer);
              try {
                waiter.resolve(JSON.parse(line));
              } catch (err) {
                waiter.resolve({ ok: false, error: err.message });
              }
            }
          }
        });
      }
      child.on("exit", () => {
        if (this.proc === child) {
          this.proc = null;
          this._drainPending("daemon exited");
          for (const fn of this.exitListeners) {
            try { fn(); } catch {}
          }
        }
      });
    } catch {
      this.proc = null;
    }
  }

  sendCommand(cmdLine, timeoutMs = 2500) {
    if (this.stopping) {
      return Promise.resolve({ ok: false, error: "daemon stopping" });
    }
    this.ensureStarted();
    const child = this.proc;
    if (
      !child ||
      child.killed ||
      !child.stdin ||
      child.stdin.destroyed ||
      !child.stdin.writable ||
      child.stdin.writableEnded
    ) {
      return Promise.resolve({ ok: false });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.pending.findIndex((p) => p.resolve === resolve);
        if (idx >= 0) this.pending.splice(idx, 1);
        resolve({ ok: false, error: "timeout" });
      }, timeoutMs);
      this.pending.push({ resolve, timer });
      try {
        child.stdin.write(`${cmdLine}\n`, (err) => {
          if (err) {
            const idx = this.pending.findIndex((p) => p.resolve === resolve);
            if (idx >= 0) {
              clearTimeout(this.pending[idx].timer);
              this.pending.splice(idx, 1);
              resolve({ ok: false, error: err.message });
            }
          }
        });
      } catch (err) {
        clearTimeout(timer);
        const idx = this.pending.findIndex((p) => p.resolve === resolve);
        if (idx >= 0) this.pending.splice(idx, 1);
        resolve({ ok: false, error: err.message });
      }
    });
  }

  capture(ignorePid = process.pid) {
    return this.sendCommand(`capture|${ignorePid}|${SNAP_DIR}`, 2500);
  }

  captureFast(ignorePid = process.pid) {
    return this.sendCommand(`fastcap|${ignorePid}|${SNAP_DIR}`, 2000);
  }

  captureWindowChildren(ignorePid = process.pid) {
    return this.sendCommand(`winchildren|${ignorePid}`, 1500);
  }

  queryAccessible(px, py) {
    return this.sendCommand(`acc|${Math.round(px)}|${Math.round(py)}`, 180);
  }

  setTopmostPhysicalBounds(browserWindow, physBounds) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal || !physBounds) return false;
    return this.sendNoReply(
      `settop_nr|${hwndVal}|${Math.round(physBounds.x)}|${Math.round(physBounds.y)}|${Math.round(physBounds.width)}|${Math.round(physBounds.height)}`
    );
  }

  resizePinAnchored(browserWindow, physW, physH, anchorCenter = true) {
    if (!Number.isFinite(physW) || !Number.isFinite(physH)) return false;
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    const w = Math.max(40, Math.round(physW));
    const h = Math.max(40, Math.round(physH));
    return this.sendNoReply(`pinzoom_nr|${hwndVal}|${w}|${h}|${anchorCenter ? "1" : "0"}`);
  }

  preloadPinProxyImage(browserWindow, filePath) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal || !filePath) return false;
    return this.sendNoReply(`pinproxy_load_nr|${hwndVal}|${filePath}`);
  }

  wheelPinProxy(browserWindow, opts) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal || !opts || !opts.filePath) return false;
    const dir = Number(opts.dir) > 0 ? 1 : Number(opts.dir) < 0 ? -1 : 0;
    if (!dir) return false;
    const bw = Number(opts.baseW) || 280;
    const bh = Number(opts.baseH) || 180;
    const sc = Number(opts.curScale) || 1.0;
    const rot = Math.round(Number(opts.rotation) || 0);
    const fx = Number(opts.flipX) < 0 ? -1 : 1;
    const fy = Number(opts.flipY) < 0 ? -1 : 1;
    const op = Number.isFinite(opts.opacity) ? opts.opacity : 1.0;
    const dpr = Number(opts.dpr) > 0.1 ? Number(opts.dpr) : 1.0;
    const borderHex = String(opts.borderColor || "#007AFF").replace(/\|/g, "");
    const isDark = opts.isDark ? "1" : "0";
    const exW = Math.max(0, Math.round(Number(opts.exactPhysW) || 0));
    const exH = Math.max(0, Math.round(Number(opts.exactPhysH) || 0));
    const isLong = opts.isLongScrollPin ? "1" : "0";
    const scrollRatio = Number.isFinite(opts.scrollRatio) ? Math.max(0, Math.min(1, opts.scrollRatio)) : 0;
    const safePath = String(opts.filePath).replace(/[\r\n]/g, "");
    return this.sendNoReply(
      `pinproxy_wheel_nr|${hwndVal}|${dir}|${bw}|${bh}|${sc}|${rot}|${fx}|${fy}|${op}|${dpr}|${borderHex}|${isDark}|${exW}|${exH}|${isLong}|${scrollRatio}|${safePath}`
    );
  }

  prepPinProxyResize(browserWindow, seq, finalW, finalH) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(
      `pinproxy_prep|${hwndVal}|${Math.round(seq)}|${Math.max(40, Math.round(finalW))}|${Math.max(40, Math.round(finalH))}`,
      600
    );
  }

  commitPinProxy(browserWindow, seq, finalX, finalY) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    return this.sendNoReply(
      `pinproxy_commit_nr|${hwndVal}|${Math.round(seq)}|${Math.round(finalX)}|${Math.round(finalY)}`
    );
  }

  cancelPinProxyByHwnd(hwndVal, { restoreOnScreen = true, disposeBmp = false } = {}) {
    if (!hwndVal) return Promise.resolve({ ok: true });
    return this.sendCommand(
      `pinproxy_cancel|${hwndVal}|${restoreOnScreen ? "1" : "0"}|${disposeBmp ? "1" : "0"}`,
      500
    );
  }

  cancelPinProxy(browserWindow, { restoreOnScreen = true, disposeBmp = false } = {}) {
    const hwndVal = this.getHwndString(browserWindow);
    return this.cancelPinProxyByHwnd(hwndVal, { restoreOnScreen, disposeBmp });
  }

  getHwndString(browserWindow) {
    try {
      if (!browserWindow || browserWindow.isDestroyed()) return null;
      const buf = browserWindow.getNativeWindowHandle();
      return buf.length >= 8 ? buf.readBigInt64LE(0).toString() : String(buf.readInt32LE(0));
    } catch {
      return null;
    }
  }

  sendNoReply(cmdLine) {
    if (this.stopping) return false;
    this.ensureStarted();
    const child = this.proc;
    if (
      !child ||
      child.killed ||
      !child.stdin ||
      child.stdin.destroyed ||
      !child.stdin.writable ||
      child.stdin.writableEnded
    ) {
      return false;
    }
    try {
      child.stdin.write(`${cmdLine}\n`, () => {});
      return true;
    } catch {
      return false;
    }
  }

  disableWindowTransitions(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(`notrans|${hwndVal}`, 500);
  }

  applyZeroAnimPopupStyle(browserWindow, noRoundCorners = false) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(`rawpopup|${hwndVal}|${noRoundCorners ? "1" : "0"}`, 500);
  }

  atomicShowSnippers(focusWin, items) {
    const focusHwnd = focusWin ? this.getHwndString(focusWin) || "0" : "0";
    const spec = items
      .map(({ win, physBounds }) => {
        const h = this.getHwndString(win);
        if (!h || !physBounds) return null;
        // CRITICAL: height + 1 (1 transparent row below bottom edge) prevents Windows 11 DWM / NVIDIA DXGI
        // from promoting/demoting Snipper into Fullscreen Independent Flip MPO mode (eliminates 1-frame black blink!)
        return `${h},${Math.round(physBounds.x)},${Math.round(physBounds.y)},${Math.round(physBounds.width)},${Math.round(physBounds.height + 1)}`;
      })
      .filter(Boolean)
      .join(";");
    if (!spec) return Promise.resolve({ ok: false });
    return this.sendCommand(`snipshow|${focusHwnd}|${spec}`, 500);
  }

  atomicParkSnippers(items) {
    const spec = items
      .map(({ win, physBounds }) => {
        const h = this.getHwndString(win);
        if (!h || !physBounds) return null;
        // With CalculateNativeWinOcclusion disabled, off-screen parking at height + 300 keeps same-monitor DPI (px === physBounds.x),
        // 0 pixels on screen, constant W x (H+1) for SWP_NOSIZE, AND full 144Hz/240Hz un-throttled rAF swapchain commits!
        const px = Math.round(physBounds.x);
        const py = Math.round(physBounds.y + physBounds.height + 300);
        return `${h},${px},${py},${Math.round(physBounds.width)},${Math.round(physBounds.height + 1)}`;
      })
      .filter(Boolean)
      .join(";");
    if (!spec) return false;
    return this.sendNoReply(`snippark_nr|${spec}`);
  }

  reassertTopmostSnippers(wins) {
    const spec = (wins || [])
      .map((win) => this.getHwndString(win))
      .filter(Boolean)
      .join(";");
    if (!spec) return false;
    return this.sendNoReply(`retop_nr|${spec}`);
  }

  nudgeWindowPhysical(browserWindow, dx, dy) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    return this.sendNoReply(`nudge_nr|${hwndVal}|${Math.round(dx)}|${Math.round(dy)}`);
  }

  setWindowPhysicalBounds(browserWindow, physRect) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal || !physRect) return Promise.resolve({ ok: false });
    const w = physRect.w ?? physRect.width;
    const h = physRect.h ?? physRect.height;
    return this.sendCommand(
      `setbounds|${hwndVal}|${Math.round(physRect.x)}|${Math.round(physRect.y)}|${Math.round(w)}|${Math.round(h)}`,
      400
    );
  }

  dwmFlush() {
    return this.sendCommand("dwmflush", 300);
  }

  sendCopyShortcut() {
    return this.sendCommand("sendcopy", 900);
  }

  beginPinDrag(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    return this.sendNoReply(`dragstart_nr|${hwndVal}`);
  }

  stepPinDrag(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    return this.sendNoReply(`dragmove_nr|${hwndVal}`);
  }

  endPinDrag(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return false;
    return this.sendNoReply(`dragend_nr|${hwndVal}`);
  }

  getWindowPhysicalRect(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(`wrect|${hwndVal}`, 400);
  }

  moveWindowPhysical(browserWindow, physX, physY) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(`move|${hwndVal}|${Math.round(physX)}|${Math.round(physY)}`, 400);
  }

  capturePhysicalRect(physRect, outPath) {
    if (!physRect || !outPath) return Promise.resolve({ ok: false, error: "invalid args" });
    const w = Math.round(physRect.w ?? physRect.width ?? 0);
    const h = Math.round(physRect.h ?? physRect.height ?? 0);
    if (w <= 0 || h <= 0) return Promise.resolve({ ok: false, error: "invalid dimensions" });
    return this.sendCommand(
      `rectcap|${Math.round(physRect.x)}|${Math.round(physRect.y)}|${w}|${h}|${outPath}`,
      900
    );
  }

  setWindowHoleRegion(browserWindow, physRect) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal || !physRect) return Promise.resolve({ ok: false });
    const w = Math.round(physRect.w ?? physRect.width ?? 0);
    const h = Math.round(physRect.h ?? physRect.height ?? 0);
    return this.sendCommand(
      `holergn|${hwndVal}|${Math.round(physRect.x)}|${Math.round(physRect.y)}|${w}|${h}`,
      450
    );
  }

  clearWindowRegion(browserWindow) {
    const hwndVal = this.getHwndString(browserWindow);
    if (!hwndVal) return Promise.resolve({ ok: false });
    return this.sendCommand(`clearrgn|${hwndVal}`, 450);
  }

  sendWheelAtPhysicalPoint(px, py, delta) {
    return this.sendCommand(`wheel|${Math.round(px)}|${Math.round(py)}|${Math.round(delta)}`, 450);
  }

  queryHardwareWheelState() {
    return this.sendCommand("wheelstate", 250);
  }

  startWheelGovernor({ targetX, targetY, ignorePid = process.pid, rateDeltaPerSec = 720, panelRect = null } = {}) {
    const pL = panelRect ? Math.round(panelRect.left || 0) : 0;
    const pT = panelRect ? Math.round(panelRect.top || 0) : 0;
    const pR = panelRect ? Math.round(panelRect.right || 0) : 0;
    const pB = panelRect ? Math.round(panelRect.bottom || 0) : 0;
    return this.sendCommand(
      `wheelgov_start|${Math.round(targetX)}|${Math.round(targetY)}|${Math.round(ignorePid)}|${Math.round(rateDeltaPerSec)}|${pL}|${pT}|${pR}|${pB}`,
      600
    );
  }

  updateWheelGovernorRate(rateDeltaPerSec) {
    return this.sendNoReply(`wheelgov_rate_nr|${Math.round(rateDeltaPerSec)}`);
  }

  updateWheelGovernorPanelRect(panelRect) {
    if (!panelRect) return this.sendNoReply("wheelgov_panel_nr|0|0|0|0");
    return this.sendNoReply(
      `wheelgov_panel_nr|${Math.round(panelRect.left || 0)}|${Math.round(panelRect.top || 0)}|${Math.round(panelRect.right || 0)}|${Math.round(panelRect.bottom || 0)}`
    );
  }

  pingWheelGovernor() {
    return this.sendNoReply("wheelgov_ping_nr");
  }

  stopWheelGovernor() {
    return this.sendCommand("wheelgov_stop", 500);
  }

  stop({ permanent = false } = {}) {
    if (permanent) {
      this.stopping = true;
    }
    const child = this.proc;
    this.proc = null;
    this.buffer = "";
    this._drainPending("daemon stopped");

    if (child && !child.killed) {
      try {
        if (
          child.stdin &&
          !child.stdin.destroyed &&
          child.stdin.writable &&
          !child.stdin.writableEnded
        ) {
          // Gracefully flush "quit\n" + EOF so native_screen.exe cleans up WH_MOUSE_LL / regions / DIBSections
          // and exits on its own without breaking stdin mid-write (eliminates async write EPIPE!)
          child.stdin.end("quit\n");
        } else {
          child.kill();
          return;
        }
      } catch {
        try {
          child.kill();
        } catch {}
        return;
      }

      const killTimer = setTimeout(() => {
        try {
          if (child.exitCode === null && !child.killed) {
            child.kill();
          }
        } catch {}
      }, 180);
      if (typeof killTimer.unref === "function") {
        killTimer.unref();
      }
    }
  }
}

const screenDaemon = new NativeScreenDaemon();

function projectPhysicalWindowsToDisplay(md, physWindows) {
  const px0 = md.physBounds.x;
  const py0 = md.physBounds.y;
  const pw = Math.max(1, md.physBounds.width);
  const ph = Math.max(1, md.physBounds.height);
  const invSf = 1 / (md.scaleFactor || 1);

  return (physWindows || [])
    .map((w) => {
      const ix0 = Math.max(px0, w.x);
      const iy0 = Math.max(py0, w.y);
      const ix1 = Math.min(px0 + pw, w.x + w.w);
      const iy1 = Math.min(py0 + ph, w.y + w.h);
      if (ix1 - ix0 < 8 || iy1 - iy0 < 8) return null;
      return {
        z: w.z,
        depth: w.depth || 0,
        // Preserve exact fractional CSS coordinates (NO Math.round!) so multiplying by scaleFactor recovers exact integer physical pixels!
        x: (ix0 - px0) * invSf,
        y: (iy0 - py0) * invSf,
        w: (ix1 - ix0) * invSf,
        h: (iy1 - iy0) * invSf,
        physX: ix0 - px0,
        physY: iy0 - py0,
        physW: ix1 - ix0,
        physH: iy1 - iy0,
        title: w.title || "",
        cls: w.cls || ""
      };
    })
    .filter(Boolean);
}

/**
 * Exact Per-Monitor DPI-Aware Display & Window Capture
 * When fast=true (default for live F1 Snipper), uses zero-disk RAM-mapped DIBSection + top-level windows (< 10ms),
 * while child controls are fetched asynchronously in the background right after screen freeze!
 */
async function captureAllDisplaysSnapshot({ fast = true } = {}) {
  const displays = electron.screen.getAllDisplays();
  const cursorDip = electron.screen.getCursorScreenPoint();
  const raw = fast ? await screenDaemon.captureFast(process.pid) : await screenDaemon.capture(process.pid);
  const physMonitors = Array.isArray(raw.monitors) ? raw.monitors : [];
  const physWindows = Array.isArray(raw.windows) ? raw.windows : [];
  const stamp = Date.now();

  const usedMonitorIndices = new Set();
  const mappedDisplays = displays.map((d, idx) => {
    const sf = d.scaleFactor || 1;
    let expectedPhys;
    try {
      expectedPhys = electron.screen.dipToScreenRect(null, d.bounds);
    } catch {
      expectedPhys = {
        x: Math.round(d.bounds.x * sf),
        y: Math.round(d.bounds.y * sf),
        width: Math.round(d.bounds.width * sf),
        height: Math.round(d.bounds.height * sf)
      };
    }

    let bestMon = null;
    let bestScore = Infinity;
    for (const m of physMonitors) {
      if (usedMonitorIndices.has(m.index)) continue;
      const score =
        Math.abs(m.x - expectedPhys.x) +
        Math.abs(m.y - expectedPhys.y) +
        Math.abs(m.w - expectedPhys.width) +
        Math.abs(m.h - expectedPhys.height);
      if (score < bestScore) {
        bestScore = score;
        bestMon = m;
      }
    }
    if (!bestMon) bestMon = physMonitors.find((m) => !usedMonitorIndices.has(m.index)) || physMonitors[idx];
    if (bestMon) usedMonitorIndices.add(bestMon.index);

    const physBounds = bestMon
      ? { x: bestMon.x, y: bestMon.y, width: bestMon.w, height: bestMon.h }
      : { x: expectedPhys.x, y: expectedPhys.y, width: expectedPhys.width, height: expectedPhys.height };

    let imageSrc = "";
    let rawBmpPath = "";
    let rawBmpBytes = 0;
    if (bestMon && bestMon.bmp && fs.existsSync(bestMon.bmp)) {
      rawBmpPath = bestMon.bmp;
      rawBmpBytes = Number(bestMon.rawBytes) || 0;
      imageSrc = `${pathToFileURL(bestMon.bmp).href}?t=${stamp}`;
    }

    return {
      id: d.id,
      index: idx,
      bounds: d.bounds,
      scaleFactor: sf,
      physBounds,
      rawBmpPath,
      rawBmpBytes,
      directMap: Boolean(bestMon && bestMon.directMap),
      imageSrc
    };
  });

  // Fallback to Electron desktopCapturer (WGC/DXGI) with bounded timeout if any monitor lacks GDI BMP
  if (mappedDisplays.some((md) => !md.imageSrc)) {
    try {
      const maxW = Math.min(3840, Math.max(...mappedDisplays.map((m) => m.physBounds.width), 1920));
      const maxH = Math.min(2160, Math.max(...mappedDisplays.map((m) => m.physBounds.height), 1080));
      const sources = await Promise.race([
        electron.desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: maxW, height: maxH }
        }),
        new Promise((r) => setTimeout(() => r([]), 1500))
      ]);
      for (let i = 0; i < mappedDisplays.length; i++) {
        const md = mappedDisplays[i];
        if (md.imageSrc) continue;
        const byId = sources.find((s) => String(s.display_id) === String(md.id)) || sources[i];
        if (byId && byId.thumbnail && !byId.thumbnail.isEmpty()) {
          const pngBuf = byId.thumbnail.toPNG();
          const outPng = path.join(SNAP_DIR, `capturer_${i}.png`);
          fs.writeFileSync(outPng, pngBuf);
          md.imageSrc = `${pathToFileURL(outPng).href}?t=${stamp}`;
        }
      }
    } catch {}
  }

  for (const md of mappedDisplays) {
    md.localWindows = projectPhysicalWindowsToDisplay(md, physWindows);
  }

  return {
    elapsedMs: raw.elapsedMs || 0,
    cursorDip,
    cursorPhys: raw && raw.cursorOk && raw.cursor ? { x: raw.cursor.x, y: raw.cursor.y } : null,
    displays: mappedDisplays
  };
}

async function fetchAsyncChildWindowsForDisplays(mappedDisplays) {
  const res = await screenDaemon.captureWindowChildren(process.pid);
  if (!res || !res.ok || !Array.isArray(res.windows)) return null;
  const byDisplayId = new Map();
  for (const md of mappedDisplays) {
    byDisplayId.set(md.id, projectPhysicalWindowsToDisplay(md, res.windows));
  }
  return { elapsedMs: res.elapsedMs || 0, byDisplayId };
}

async function readClipboardText() {
  try {
    return (await electron.clipboard.readText()) || "";
  } catch {
    return "";
  }
}

async function writeClipboardText(text) {
  try {
    await electron.clipboard.writeText(String(text ?? ""));
    return true;
  } catch {
    return false;
  }
}

async function writeClipboardPngBuffer(pngBuf) {
  try {
    if (!Buffer.isBuffer(pngBuf) || pngBuf.length === 0) return false;
    const img = electron.nativeImage.createFromBuffer(pngBuf);
    if (!img || img.isEmpty()) return false;
    electron.clipboard.writeImage(img);
    return true;
  } catch {
    return false;
  }
}

async function writeClipboardDataUrlPng(dataUrl) {
  try {
    const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(dataUrl || "");
    if (!m) return false;
    const buf = Buffer.from(m[1], "base64");
    return await writeClipboardPngBuffer(buf);
  } catch {
    return false;
  }
}

async function readClipboardImageDataUrl() {
  try {
    const img = electron.clipboard.readImage();
    if (img && !img.isEmpty()) {
      return img.toDataURL();
    }
  } catch {}
  return null;
}

async function captureGlobalSelectedText() {
  const prevText = await readClipboardText();
  let prevImg = null;
  try {
    const img = electron.clipboard.readImage();
    if (img && !img.isEmpty()) prevImg = img;
  } catch {}

  const sentinel = `__HCUT_SEL_${Date.now()}__`;
  await writeClipboardText(sentinel);

  const copyRes = await screenDaemon.sendCopyShortcut();
  if ((!copyRes || !copyRes.ok) && fs.existsSync(COPY_EXE)) {
    await new Promise((resolve) => {
      execFile(COPY_EXE, [], { timeout: 1200, windowsHide: true }, () => resolve());
    });
    await new Promise((r) => setTimeout(r, 90));
  }

  const nowText = await readClipboardText();
  const captured = nowText && nowText !== sentinel ? nowText.trim() : "";

  try {
    if (prevImg) {
      electron.clipboard.writeImage(prevImg);
    } else {
      await writeClipboardText(prevText);
    }
  } catch {
    await writeClipboardText(prevText);
  }

  return captured || prevText.trim();
}

module.exports = {
  NativeScreenDaemon,
  screenDaemon,
  captureAllDisplaysSnapshot,
  fetchAsyncChildWindowsForDisplays,
  readClipboardText,
  writeClipboardText,
  writeClipboardPngBuffer,
  writeClipboardDataUrlPng,
  readClipboardImageDataUrl,
  captureGlobalSelectedText
};
