"use strict";

/**
 * Pure deterministic scroll speed governor logic for Hcut long screenshots.
 *
 * Exports:
 * 1. WheelTokenBucket: Exact reference model of the native WH_MOUSE_LL pure
 *    pass-through / drop-excess token bucket (injectable clock for unit tests).
 * 2. ScrollSpeedController: Production closed-loop segmented adaptive ceiling
 *    controller used by src/main.js to compute & update rateDeltaPerSec.
 */

const WHEEL_DELTA = 120;
// 1.125 * WHEEL_DELTA = 135: single 120-notch still passes at 0ms latency, while strictly blocking
// back-to-back 2-notch bursts that trigger Chromium's exponential wheel-fling booster!
const DEFAULT_BUCKET_CAP = 135;
const WHEEL_PAGESCROLL_UINT = 0xffffffff;
const DEFAULT_CLAMP_HYSTERESIS_MS = 350;
const DEFAULT_WATCHDOG_MS = 3500;
const MIN_RATE_DELTA_PER_SEC = 30; // Allows down to 1 notch / 4s on tiny capture ROIs (never clamps upward!)
const MAX_RATE_DELTA_PER_SEC = 1080; // 9 notches/sec hard ceiling
const MAX_PIXEL_VEL_PER_SEC = 1650; // Hard visual & compositor safety ceiling (phys px/s)

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function medianOf(arr) {
  if (!arr || arr.length === 0) return 0;
  const sorted = arr.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return (sorted.length & 1) === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function pointInRect(pt, rect) {
  if (!pt || !rect) return false;
  return pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom;
}

/**
 * Pure pass-through / excess-drop token bucket matching native_screen.cs WH_MOUSE_LL logic.
 * - Never synthesizes or re-injects events (zero UIPI / wrong-window / tail-scroll hazard).
 * - Bucket capacity = max(120, singleTickCost) so single slow notches pass at 0ms latency.
 * - Strictly fail-open on inactive, watchdog expiry, unknown target, injected events,
 *   horizontal wheel, or cursor inside Hcut's floating #scroll-panel.
 */
class WheelTokenBucket {
  constructor({
    rateDeltaPerSec = 960,
    bucketCap = DEFAULT_BUCKET_CAP,
    hysteresisMs = DEFAULT_CLAMP_HYSTERESIS_MS,
    watchdogMs = DEFAULT_WATCHDOG_MS,
    nowMs = () => Date.now()
  } = {}) {
    this._now = nowMs;
    this.active = false;
    this.rateDeltaPerSec = clamp(Number(rateDeltaPerSec) || 960, MIN_RATE_DELTA_PER_SEC, MAX_RATE_DELTA_PER_SEC);
    this.bucketCap = Math.max(WHEEL_DELTA, Number(bucketCap) || DEFAULT_BUCKET_CAP);
    this.hysteresisMs = Math.max(50, Number(hysteresisMs) || DEFAULT_CLAMP_HYSTERESIS_MS);
    this.watchdogMs = Math.max(250, Number(watchdogMs) || DEFAULT_WATCHDOG_MS);

    this.tokens = WHEEL_DELTA;
    this.lastRefillMs = this._now();
    this.lastHeartbeatMs = this.lastRefillMs;
    this.lastDropMs = -Infinity;

    this.targetRect = null;
    this.panelRect = null;

    // Strictly separated telemetry counters
    this.hwObservedCount = 0;
    this.hwObservedDeltaAbs = 0;
    this.passedCount = 0;
    this.passedDeltaAbs = 0;
    this.passedDeltaSigned = 0;
    this.droppedCount = 0;
    this.droppedDeltaAbs = 0;
    this.watchdogTripped = false;
  }

  start({ rateDeltaPerSec, targetRect = null, panelRect = null } = {}) {
    const t = this._now();
    if (typeof rateDeltaPerSec === "number" && Number.isFinite(rateDeltaPerSec)) {
      this.rateDeltaPerSec = clamp(rateDeltaPerSec, MIN_RATE_DELTA_PER_SEC, MAX_RATE_DELTA_PER_SEC);
    }
    this.targetRect = targetRect ? { ...targetRect } : null;
    this.panelRect = panelRect ? { ...panelRect } : null;
    this.tokens = WHEEL_DELTA;
    this.lastRefillMs = t;
    this.lastHeartbeatMs = t;
    this.lastDropMs = -Infinity;
    this.hwObservedCount = 0;
    this.hwObservedDeltaAbs = 0;
    this.passedCount = 0;
    this.passedDeltaAbs = 0;
    this.passedDeltaSigned = 0;
    this.droppedCount = 0;
    this.droppedDeltaAbs = 0;
    this.watchdogTripped = false;
    this.active = true;
  }

  stop() {
    this.active = false;
    this.targetRect = null;
    this.panelRect = null;
  }

  ping() {
    this.lastHeartbeatMs = this._now();
  }

  setRate(rateDeltaPerSec) {
    if (typeof rateDeltaPerSec !== "number" || !Number.isFinite(rateDeltaPerSec)) return;
    this._refill(this._now());
    this.rateDeltaPerSec = clamp(rateDeltaPerSec, MIN_RATE_DELTA_PER_SEC, MAX_RATE_DELTA_PER_SEC);
  }

  setTargetRect(rect) {
    this.targetRect = rect ? { ...rect } : null;
  }

  setPanelRect(rect) {
    this.panelRect = rect ? { ...rect } : null;
  }

  checkWatchdog() {
    if (!this.active) return false;
    const t = this._now();
    if (t - this.lastHeartbeatMs > this.watchdogMs) {
      this.active = false;
      this.watchdogTripped = true;
      return true;
    }
    return false;
  }

  isClamping() {
    if (!this.active) return false;
    return this._now() - this.lastDropMs <= this.hysteresisMs;
  }

  _refill(nowMs) {
    const dtMs = Math.max(0, nowMs - this.lastRefillMs);
    this.lastRefillMs = nowMs;
    if (dtMs > 0) {
      const added = (dtMs / 1000) * this.rateDeltaPerSec;
      this.tokens = Math.min(this.bucketCap, this.tokens + added);
    }
  }

  /**
   * Evaluates one incoming wheel event.
   * Returns { action: "pass" | "drop", reason: string, clamping: boolean }.
   */
  handleEvent({ delta, pt = null, injected = false, horizontal = false } = {}) {
    const d = Math.trunc(Number(delta) || 0);
    if (horizontal) {
      return { action: "pass", reason: "horizontal-bypass", clamping: this.isClamping() };
    }
    if (injected) {
      return { action: "pass", reason: "injected-bypass", clamping: this.isClamping() };
    }
    if (!this.active) {
      return { action: "pass", reason: "inactive", clamping: false };
    }
    if (this.checkWatchdog()) {
      return { action: "pass", reason: "watchdog-fail-open", clamping: false };
    }
    if (d === 0) {
      return { action: "pass", reason: "zero-delta", clamping: this.isClamping() };
    }

    this.hwObservedCount++;
    this.hwObservedDeltaAbs += Math.abs(d);

    // Exclude Hcut floating scroll panel so #scroll-thumb-wrap stays 100% natively scrollable
    if (this.panelRect && pt && pointInRect(pt, this.panelRect)) {
      return { action: "pass", reason: "panel-excluded", clamping: this.isClamping() };
    }
    // Fail-open if target window bounds are unknown or cursor is outside target window
    if (!this.targetRect || !pt || !pointInRect(pt, this.targetRect)) {
      return { action: "pass", reason: "outside-target", clamping: this.isClamping() };
    }

    const nowMs = this._now();
    this._refill(nowMs);
    const cost = Math.abs(d);

    // If a single physical event exceeds bucketCap (rare exotic driver), allow once bucket is full
    const effectiveCost = Math.min(cost, this.bucketCap);
    if (this.tokens + 1e-6 >= effectiveCost) {
      this.tokens = Math.max(0, this.tokens - effectiveCost);
      this.passedCount++;
      this.passedDeltaAbs += cost;
      this.passedDeltaSigned += d;
      return { action: "pass", reason: "within-budget", clamping: this.isClamping() };
    }

    // Over speed ceiling -> drop excess cleanly (zero SendInput, zero tail)
    this.droppedCount++;
    this.droppedDeltaAbs += cost;
    this.lastDropMs = nowMs;
    return { action: "drop", reason: "rate-limited", clamping: true };
  }

  getTelemetry() {
    return {
      active: this.active,
      clamping: this.isClamping(),
      rateDeltaPerSec: this.rateDeltaPerSec,
      hwObservedCount: this.hwObservedCount,
      hwObservedDeltaAbs: this.hwObservedDeltaAbs,
      passedCount: this.passedCount,
      passedDeltaAbs: this.passedDeltaAbs,
      passedDeltaSigned: this.passedDeltaSigned,
      droppedCount: this.droppedCount,
      droppedDeltaAbs: this.droppedDeltaAbs,
      watchdogTripped: this.watchdogTripped
    };
  }
}

/**
 * Closed-loop segmented adaptive speed ceiling controller.
 * Computes conservative cold-start rateDeltaPerSec and calibrates px-per-notch gain
 * strictly over multi-step clean directional segments (immune to smooth-scroll coasting
 * tail phase error, page-bottom dy=0 traps, and tiny-ROI floor overspeed).
 */
class ScrollSpeedController {
  constructor({
    frameHeight,
    scaleFactor = 1,
    scrollLines = 3,
    safeStepRatio = 0.35,
    initialLoopPeriodSec = 0.045
  } = {}) {
    this.frameHeight = Math.max(40, Math.round(Number(frameHeight) || 400));
    this.bodyHeight = this.frameHeight;
    this.scaleFactor = Math.max(0.75, Math.min(4, Number(scaleFactor) || 1));
    this.safeStepRatio = clamp(Number(safeStepRatio) || 0.35, 0.2, 0.5);
    this.emaLoopPeriodSec = clamp(Number(initialLoopPeriodSec) || 0.045, 0.02, 0.25);

    this.scrollLines = 3;
    this.isPageScrollMode = false;
    this.estimatedGainPxPerNotch = 160;
    this.safetyScale = 1.0;

    // Rolling robust gain calibration window
    this.gainSamples = [];
    this.segment = {
      direction: null,
      dySum: 0,
      deltaAbsSum: 0,
      steps: 0
    };

    // Last pushed rate (for >= 5% deadband hysteresis to avoid noisy native commands)
    this.currentRateDeltaPerSec = 720;
    this.applySystemScrollLines(scrollLines);
    this.recomputeRate();
  }

  applySystemScrollLines(rawLines) {
    const n = Number(rawLines);
    if (!Number.isFinite(n)) return this.currentRateDeltaPerSec;
    if (n < 0 || n >= WHEEL_PAGESCROLL_UINT || n > 40) {
      // Windows WHEEL_PAGESCROLL (-1 / 0xFFFFFFFF): 1 notch can scroll nearly a full viewport!
      this.isPageScrollMode = true;
      this.scrollLines = -1;
      this.estimatedGainPxPerNotch = clamp(Math.round(this.bodyHeight * 0.82), 180, 1200);
    } else {
      this.isPageScrollMode = false;
      this.scrollLines = Math.max(1, Math.round(n));
      if (this.frameHeight >= 800) {
        // Conservative cold-start on tall/fullscreen browser ROIs so the very first flick doesn't overshoot
        const est = Math.round(this.scrollLines * 68 * this.scaleFactor);
        this.estimatedGainPxPerNotch = clamp(est, 120, 620);
      } else {
        // Conservative initial gain estimate (slightly overestimates px/notch so cold start errs safe)
        const est = Math.round(this.scrollLines * 48 * this.scaleFactor);
        this.estimatedGainPxPerNotch = clamp(est, 96, 480);
      }
    }
    return this.recomputeRate();
  }

  recordLoopDuration(loopMs) {
    const sec = clamp((Number(loopMs) || 32) / 1000, 0.016, 0.4);
    this.emaLoopPeriodSec = this.emaLoopPeriodSec * 0.8 + sec * 0.2;
    return this.recomputeRate();
  }

  updateBodyHeight(bodyH) {
    const h = Math.max(32, Math.round(Number(bodyH) || this.frameHeight));
    if (h !== this.bodyHeight) {
      this.bodyHeight = h;
      this.recomputeRate();
    }
  }

  resetSegment() {
    this.segment.direction = null;
    this.segment.dySum = 0;
    this.segment.deltaAbsSum = 0;
    this.segment.steps = 0;
  }

  /**
   * Feeds one capture-loop observation after stitcher.pushFrame().
   * Returns { rateDeltaPerSec, rateChanged, gainUpdated, estimatedGainPxPerNotch }.
   */
  onStitchObservation({
    accepted = false,
    dy = 0,
    bodyHeight = this.bodyHeight,
    lockedDirection = null,
    passedDeltaSigned = 0,
    passedDeltaAbs = 0,
    reachedEnd = false,
    fastScrollWarning = false,
    reverseScrollWarning = false,
    inPlaceChange = false
  } = {}) {
    if (bodyHeight > 0) {
      this.bodyHeight = Math.max(32, Math.round(bodyHeight));
    }

    const prevRate = this.currentRateDeltaPerSec;
    let gainUpdated = false;

    // Emergency brake on fastScrollWarning (lost overlap): immediately tighten safetyScale & push lower rate!
    if (fastScrollWarning && !reverseScrollWarning && !inPlaceChange) {
      this.safetyScale = Math.max(0.30, this.safetyScale * 0.62);
      this.resetSegment();
      const nextRate = this.recomputeRate();
      return {
        rateDeltaPerSec: nextRate,
        rateChanged: Math.abs(nextRate - prevRate) / Math.max(1, prevRate) >= 0.05,
        gainUpdated: false,
        estimatedGainPxPerNotch: Math.round(this.estimatedGainPxPerNotch)
      };
    }

    // Never calibrate gain on invalid/boundary/warning/stationary states!
    if (
      !accepted ||
      dy <= 0 ||
      reachedEnd ||
      fastScrollWarning ||
      reverseScrollWarning ||
      inPlaceChange ||
      !lockedDirection
    ) {
      if (reachedEnd || fastScrollWarning || reverseScrollWarning) {
        this.resetSegment();
      }
      const nextRate = this.recomputeRate();
      return {
        rateDeltaPerSec: nextRate,
        rateChanged: Math.abs(nextRate - prevRate) / Math.max(1, prevRate) >= 0.05,
        gainUpdated: false,
        estimatedGainPxPerNotch: Math.round(this.estimatedGainPxPerNotch)
      };
    }

    // Proactive brake when approaching Stitcher's 0.85 overlap cliff (independent of fastScrollWarning)
    const dyRatio = dy / Math.max(1, this.bodyHeight);
    if (dyRatio > 0.55) {
      this.safetyScale = Math.max(0.45, this.safetyScale * 0.72);
    } else if (dyRatio <= 0.38 && this.safetyScale < 1.0) {
      this.safetyScale = Math.min(1.0, this.safetyScale + 0.05);
    }

    // Check directional consistency between lockedDirection and wheel delta sign
    // Win32: negative wheel delta = scrolling DOWN, positive wheel delta = scrolling UP
    const expectedSign = lockedDirection === "down" ? -1 : 1;
    const netAlignedDelta = passedDeltaSigned * expectedSign;
    const isMixedDirection = passedDeltaAbs > 0 && netAlignedDelta < passedDeltaAbs * 0.75;

    if (isMixedDirection || (this.segment.direction && this.segment.direction !== lockedDirection)) {
      this.resetSegment();
    }

    if (!isMixedDirection) {
      this.segment.direction = lockedDirection;
      this.segment.dySum += dy;
      this.segment.deltaAbsSum += Math.max(0, netAlignedDelta);
      this.segment.steps++;

      // Commit segment only when we have enough paired displacement AND wheel input
      // (filters out smooth-scroll coasting tail where dy > 0 after wheel input stopped!)
      const minSegDy = Math.max(64, Math.round(this.bodyHeight * 0.25));
      if (
        this.segment.deltaAbsSum >= 60 &&
        (this.segment.steps >= 2 || this.segment.dySum >= minSegDy)
      ) {
        const gMeasured = clamp(
          this.segment.dySum / (this.segment.deltaAbsSum / WHEEL_DELTA),
          24,
          1400
        );
        this.gainSamples.push(gMeasured);
        if (this.gainSamples.length > 5) this.gainSamples.shift();

        const gMed = medianOf(this.gainSamples);
        // Asymmetric smoothing: tighten fast when page scrolls faster than expected, relax slowly when slower
        if (gMed > this.estimatedGainPxPerNotch) {
          this.estimatedGainPxPerNotch = this.estimatedGainPxPerNotch * 0.45 + gMed * 0.55;
        } else {
          this.estimatedGainPxPerNotch = this.estimatedGainPxPerNotch * 0.85 + gMed * 0.15;
        }
        gainUpdated = true;
        this.resetSegment();
      } else if (this.segment.steps >= 4 && this.segment.deltaAbsSum < 30) {
        // Pure non-wheel scroll (scrollbar drag / keyboard) -> reset segment without touching gain
        this.resetSegment();
      }
    }

    const nextRate = this.recomputeRate();
    return {
      rateDeltaPerSec: nextRate,
      rateChanged: Math.abs(nextRate - prevRate) / Math.max(1, prevRate) >= 0.05,
      gainUpdated,
      estimatedGainPxPerNotch: Math.round(this.estimatedGainPxPerNotch)
    };
  }

  recomputeRate() {
    // 2x loop-period safety margin absorbs GC / BitBlt spikes + browser smooth-scroll acceleration
    const tEff = Math.max(0.075, this.emaLoopPeriodSec * 2.0);
    const vPxMax = Math.min(MAX_PIXEL_VEL_PER_SEC, (this.safeStepRatio * this.bodyHeight) / tEff);
    const baseDeltaPerSec = Math.min(
      MAX_RATE_DELTA_PER_SEC,
      (vPxMax / Math.max(24, this.estimatedGainPxPerNotch)) * WHEEL_DELTA
    );
    const scaledDeltaPerSec = baseDeltaPerSec * this.safetyScale;
    this.currentRateDeltaPerSec = Math.round(
      clamp(scaledDeltaPerSec, MIN_RATE_DELTA_PER_SEC, MAX_RATE_DELTA_PER_SEC)
    );
    return this.currentRateDeltaPerSec;
  }

  getState() {
    return {
      bodyHeight: this.bodyHeight,
      scrollLines: this.scrollLines,
      isPageScrollMode: this.isPageScrollMode,
      emaLoopPeriodMs: Math.round(this.emaLoopPeriodSec * 1000),
      estimatedGainPxPerNotch: Math.round(this.estimatedGainPxPerNotch),
      safetyScale: Math.round(this.safetyScale * 100) / 100,
      rateDeltaPerSec: this.currentRateDeltaPerSec
    };
  }
}

module.exports = {
  WHEEL_DELTA,
  DEFAULT_BUCKET_CAP,
  DEFAULT_WATCHDOG_MS,
  MIN_RATE_DELTA_PER_SEC,
  MAX_RATE_DELTA_PER_SEC,
  MAX_PIXEL_VEL_PER_SEC,
  WheelTokenBucket,
  ScrollSpeedController
};
