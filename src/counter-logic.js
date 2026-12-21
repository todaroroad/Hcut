"use strict";

const MAX_COUNTER_NUM = 99;
const MIN_COUNTER_NUM = 1;
const MAX_COUNTER_LABEL_LEN = 3;

function normalizeColorKey(hex) {
  return String(hex || "#FF3B30").trim().toUpperCase();
}

function parsePositiveCounterInt(val) {
  if (typeof val === "number" && Number.isFinite(val)) {
    const n = Math.trunc(val);
    if (n >= MIN_COUNTER_NUM && n <= MAX_COUNTER_NUM) return n;
    return null;
  }
  const s = String(val ?? "").trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= MIN_COUNTER_NUM && n <= MAX_COUNTER_NUM ? n : null;
}

function clampCounterNum(n) {
  const parsed = Number.isFinite(Number(n)) ? Math.trunc(Number(n)) : MIN_COUNTER_NUM;
  return Math.max(MIN_COUNTER_NUM, Math.min(MAX_COUNTER_NUM, parsed));
}

function sanitizeCounterLabel(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const intVal = parsePositiveCounterInt(s);
  if (intVal !== null) return intVal;
  return s.slice(0, MAX_COUNTER_LABEL_LEN);
}

/**
 * Pure deterministic counter sequence state machine for Hcut Snipper.
 * Supports:
 * - Stepper (-/+/direct edit) & Reset to 1
 * - Lock mode (stamp same number repeatedly)
 * - Alt+Click one-shot repeat of last stamped label (without advancing counter)
 * - Optional per-color independent sequence toggle (switching color resumes that color's max+1 or 1)
 * - Undo/Redo/Delete/Re-select auto-sync so deleted/undone numbers never leak gaps
 */
class CounterSequenceState {
  constructor({ perColor = false, locked = false, color = "#FF3B30" } = {}) {
    this.perColor = Boolean(perColor);
    this.locked = Boolean(locked);
    this.activeColor = normalizeColorKey(color);
    this.nextNum = 1;
    this.lastStampedNum = null;
    this.manualOverride = false;
  }

  reset({ color } = {}) {
    if (color) this.activeColor = normalizeColorKey(color);
    this.nextNum = 1;
    this.lastStampedNum = null;
    this.manualOverride = false;
    return this.nextNum;
  }

  computeNextFromActions(actions, color = this.activeColor) {
    const targetColor = normalizeColorKey(color);
    let maxNum = 0;
    for (const act of actions || []) {
      if (!act || act.tool !== "counter") continue;
      if (this.perColor && normalizeColorKey(act.color) !== targetColor) continue;
      const n = parsePositiveCounterInt(act.num);
      if (n !== null && n > maxNum) maxNum = n;
    }
    return clampCounterNum(maxNum + 1);
  }

  computeLastStampedFromActions(actions, color = this.activeColor) {
    const targetColor = normalizeColorKey(color);
    const list = actions || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const act = list[i];
      if (!act || act.tool !== "counter") continue;
      if (this.perColor && normalizeColorKey(act.color) !== targetColor) continue;
      if (act.num !== undefined && act.num !== null && String(act.num).trim() !== "") {
        return act.num;
      }
    }
    return null;
  }

  getPreviewLabel({ altKey = false } = {}) {
    if (altKey && this.lastStampedNum !== null && this.lastStampedNum !== undefined) {
      return this.lastStampedNum;
    }
    return this.nextNum;
  }

  setNextNum(n) {
    this.nextNum = clampCounterNum(n);
    this.manualOverride = true;
    return this.nextNum;
  }

  step(delta) {
    this.nextNum = clampCounterNum(this.nextNum + Math.trunc(Number(delta) || 0));
    this.manualOverride = true;
    return this.nextNum;
  }

  resetToOne() {
    this.nextNum = 1;
    this.manualOverride = true;
    return this.nextNum;
  }

  setLocked(flag) {
    this.locked = Boolean(flag);
    return this.locked;
  }

  setPerColor(flag, actions = []) {
    const nextFlag = Boolean(flag);
    this.perColor = nextFlag;
    this.manualOverride = false;
    this.syncAfterActionsChanged(actions, this.activeColor);
    return this.nextNum;
  }

  onColorChange(newColor, actions = []) {
    const clean = normalizeColorKey(newColor);
    const changed = clean !== this.activeColor;
    this.activeColor = clean;
    if (changed && this.perColor) {
      this.manualOverride = false;
      this.nextNum = this.computeNextFromActions(actions, clean);
      this.lastStampedNum = this.computeLastStampedFromActions(actions, clean);
    }
    return this.nextNum;
  }

  /**
   * Resolves the label to stamp on click and advances internal state.
   * - Alt+click repeats lastStampedNum (if available) without advancing nextNum.
   * - Locked mode stamps nextNum without advancing nextNum.
   * - Normal mode stamps nextNum and increments nextNum (clamped to MAX_COUNTER_NUM).
   */
  stamp({ altKey = false, color = this.activeColor } = {}) {
    this.activeColor = normalizeColorKey(color);
    const repeating = Boolean(altKey && this.lastStampedNum !== null && this.lastStampedNum !== undefined);
    if (repeating) {
      return {
        label: this.lastStampedNum,
        repeated: true,
        nextNum: this.nextNum
      };
    }
    const label = this.nextNum;
    this.lastStampedNum = label;
    if (!this.locked) {
      this.nextNum = clampCounterNum(this.nextNum + 1);
    }
    this.manualOverride = false;
    return {
      label,
      repeated: false,
      nextNum: this.nextNum
    };
  }

  /**
   * Synchronizes nextNum & lastStampedNum after undo / redo / delete / inline edit.
   * Preserves locked value when user explicitly locked a number, unless actions were cleared.
   */
  syncAfterActionsChanged(actions, color = this.activeColor) {
    this.activeColor = normalizeColorKey(color);
    this.lastStampedNum = this.computeLastStampedFromActions(actions, this.activeColor);
    if (!this.locked || !actions || actions.length === 0) {
      this.nextNum = this.computeNextFromActions(actions, this.activeColor);
      this.manualOverride = false;
    }
    return this.nextNum;
  }

  snapshot() {
    return {
      perColor: this.perColor,
      locked: this.locked,
      activeColor: this.activeColor,
      nextNum: this.nextNum,
      lastStampedNum: this.lastStampedNum,
      manualOverride: this.manualOverride
    };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object") return;
    this.perColor = Boolean(snap.perColor);
    this.locked = Boolean(snap.locked);
    if (snap.activeColor) this.activeColor = normalizeColorKey(snap.activeColor);
    this.nextNum = clampCounterNum(snap.nextNum || 1);
    this.lastStampedNum = snap.lastStampedNum ?? null;
    this.manualOverride = Boolean(snap.manualOverride);
  }
}

module.exports = {
  MIN_COUNTER_NUM,
  MAX_COUNTER_NUM,
  MAX_COUNTER_LABEL_LEN,
  normalizeColorKey,
  parsePositiveCounterInt,
  clampCounterNum,
  sanitizeCounterLabel,
  CounterSequenceState
};
