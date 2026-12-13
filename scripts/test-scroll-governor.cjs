"use strict";

const assert = require("assert");
const {
  WHEEL_DELTA,
  WheelTokenBucket,
  ScrollSpeedController
} = require("../src/scroll-governor");

const tStart = Date.now();
const TARGET_RECT = { left: 100, top: 100, right: 1100, bottom: 900 };
const PANEL_RECT = { left: 1112, top: 100, right: 1304, bottom: 350 };
const IN_TARGET = { x: 500, y: 400 };
const IN_PANEL = { x: 1180, y: 200 };
const OUTSIDE_OTHER_MON = { x: -400, y: 300 };

function runSuite(name, fn) {
  fn();
  console.log(`[PASS] ${name}`);
}

// 1. Single slow notch passes at 0ms latency across 120, 60, 30, 15 deltas (even when rate < 120 delta/s!)
runSuite("1. Zero-latency single notch & micro-delta pass-through (15/30/60/120)", () => {
  for (const rate of [60, 240, 960]) {
    for (const d of [15, 30, 60, 120]) {
      let now = 1000;
      const b = new WheelTokenBucket({ rateDeltaPerSec: rate, nowMs: () => now });
      b.start({ rateDeltaPerSec: rate, targetRect: TARGET_RECT, panelRect: PANEL_RECT });
      const r = b.handleEvent({ delta: -d, pt: IN_TARGET });
      assert.strictEqual(r.action, "pass", `rate=${rate} d=${d} should pass immediately`);
      assert.strictEqual(r.clamping, false);
      assert.strictEqual(b.passedDeltaAbs, d);
      assert.strictEqual(b.droppedCount, 0);
    }
  }
});

// 2. Fast burst over ceiling strictly obeys rate envelope for notched (120) and high-res (15/30) mice
runSuite("2. Fast spin burst obeys ceiling envelope for 120 / 60 / 30 / 15 deltas", () => {
  for (const deltaStep of [120, 60, 30, 15]) {
    let now = 0;
    const rate = 720; // 6 notches/sec
    const b = new WheelTokenBucket({ rateDeltaPerSec: rate, nowMs: () => now });
    b.start({ rateDeltaPerSec: rate, targetRect: TARGET_RECT, panelRect: PANEL_RECT });

    // Simulate 2 seconds of aggressive spinning at 5x the ceiling (3600 delta/s)
    const intervalMs = Math.max(4, Math.round((deltaStep / 3600) * 1000));
    let lastPing = 0;
    for (let t = 0; t <= 2000; t += intervalMs) {
      now = t;
      if (t - lastPing >= 500) {
        b.ping();
        lastPing = t;
      }
      b.handleEvent({ delta: -deltaStep, pt: IN_TARGET });
    }
    const tel = b.getTelemetry();
    const maxAllowed = 210 + (2.0 * rate) + 1e-3;
    assert.ok(tel.passedDeltaAbs <= maxAllowed, `deltaStep=${deltaStep}: passed=${tel.passedDeltaAbs} > maxAllowed=${maxAllowed}`);
    assert.ok(tel.passedDeltaAbs >= 0.90 * (2.0 * rate), `deltaStep=${deltaStep}: passed=${tel.passedDeltaAbs} too low (stalled)`);
    assert.ok(tel.droppedCount > 0, `deltaStep=${deltaStep}: expected drops`);
    assert.strictEqual(tel.clamping, true);

    // Hysteresis release after 400ms idle
    now += 400;
    assert.strictEqual(b.isClamping(), false);
  }
});

// 3. Scope isolation: panel exclusion, negative-coordinate secondary monitor, injected & horizontal bypass
runSuite("3. Scope & fail-open isolation (panel, other monitor, horizontal, injected, reverse)", () => {
  let now = 0;
  const b = new WheelTokenBucket({ rateDeltaPerSec: 120, nowMs: () => now });
  b.start({ rateDeltaPerSec: 120, targetRect: TARGET_RECT, panelRect: PANEL_RECT });

  // Drain bucket completely inside target
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "pass");
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "drop");

  // Even while saturated, panel scroll, other monitor, horizontal wheel, and injected events MUST pass!
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_PANEL }).action, "pass");
  assert.strictEqual(b.handleEvent({ delta: -120, pt: OUTSIDE_OTHER_MON }).action, "pass");
  assert.strictEqual(b.handleEvent({ delta: 120, pt: IN_TARGET, horizontal: true }).action, "pass");
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET, injected: true }).action, "pass");

  // Reverse direction inside target is also rate-limited when saturated, and passes cleanly once refilled
  assert.strictEqual(b.handleEvent({ delta: 120, pt: IN_TARGET }).action, "drop");
  now += 1050;
  assert.strictEqual(b.handleEvent({ delta: 120, pt: IN_TARGET }).action, "pass");
});

// 4. Watchdog fail-open & stop/start race safety
runSuite("4. Watchdog 1500ms fail-open and hot rate update", () => {
  let now = 0;
  const b = new WheelTokenBucket({ rateDeltaPerSec: 240, watchdogMs: 1500, nowMs: () => now });
  b.start({ rateDeltaPerSec: 240, targetRect: TARGET_RECT, panelRect: PANEL_RECT });

  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "pass");
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "drop");

  // Hot rate increase refills cleanly without negative tokens
  now += 200;
  b.setRate(1200);
  now += 100;
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "pass");

  // Node hangs for 1600ms without ping -> watchdog trips and fails open!
  now += 1600;
  const r = b.handleEvent({ delta: -120, pt: IN_TARGET });
  assert.strictEqual(r.action, "pass");
  assert.strictEqual(r.reason, "watchdog-fail-open");
  assert.strictEqual(b.active, false);
  assert.strictEqual(b.watchdogTripped, true);
});

// 5. Controller tiny-ROI math (fixes Astra Max P1 #2: NO dangerous 240 delta/s floor!)
runSuite("5. Tiny 90px ROI + high gain drops safely below 240 delta/s (no overspeed floor)", () => {
  const c = new ScrollSpeedController({
    frameHeight: 90,
    scaleFactor: 1.5,
    scrollLines: 6,
    initialLoopPeriodSec: 0.1
  });
  // bodyH=90, T_eff=0.2s -> vPxMax = 0.35*90/0.2 = 157.5 px/s; G_est=432 -> rate ≈ 44 delta/s (MUST NOT clamp up to 240!)
  const st = c.getState();
  assert.ok(st.rateDeltaPerSec < 120, `Expected tiny ROI rate < 120, got ${st.rateDeltaPerSec}`);
  assert.ok(st.rateDeltaPerSec >= 30, `Expected rate >= 30, got ${st.rateDeltaPerSec}`);

  // WHEEL_PAGESCROLL (-1) sets conservative page-scroll gain
  const cPage = new ScrollSpeedController({ frameHeight: 600, scaleFactor: 1.5, scrollLines: -1 });
  assert.strictEqual(cPage.isPageScrollMode, true);
  assert.ok(cPage.estimatedGainPxPerNotch >= 450, `Expected high page gain, got ${cPage.estimatedGainPxPerNotch}`);
});

// 6. Segmented gain calibration: rejects dy=0/reachedEnd/coasting tail, tightens fast & relaxes slowly
runSuite("6. Segmented gain calibration immunity (bottom dy=0, coasting tail, asymmetric EMA, >55% brake)", () => {
  const c = new ScrollSpeedController({ frameHeight: 600, scaleFactor: 1.0, scrollLines: 3 });
  const initGain = c.estimatedGainPxPerNotch;
  const initRate = c.currentRateDeltaPerSec;

  // Hitting page bottom (dy=0, reachedEnd=true, large wheel delta) MUST NOT change gain!
  for (let i = 0; i < 5; i++) {
    const r = c.onStitchObservation({
      accepted: false,
      dy: 0,
      lockedDirection: "down",
      passedDeltaSigned: -240,
      passedDeltaAbs: 240,
      reachedEnd: true
    });
    assert.strictEqual(r.gainUpdated, false);
  }
  assert.strictEqual(c.estimatedGainPxPerNotch, initGain);

  // Smooth-scroll coasting tail (dy=90, wheel delta=0) MUST NOT corrupt gain!
  const coast = c.onStitchObservation({
    accepted: true,
    dy: 90,
    lockedDirection: "down",
    passedDeltaSigned: 0,
    passedDeltaAbs: 0
  });
  assert.strictEqual(coast.gainUpdated, false);

  // Real high-gain target (360 px per 120 delta) across 2 clean steps -> tightens rate rapidly!
  c.resetSegment();
  c.onStitchObservation({ accepted: true, dy: 180, lockedDirection: "down", passedDeltaSigned: -60, passedDeltaAbs: 60 });
  const segRes = c.onStitchObservation({ accepted: true, dy: 180, lockedDirection: "down", passedDeltaSigned: -60, passedDeltaAbs: 60 });
  assert.strictEqual(segRes.gainUpdated, true);
  assert.ok(c.estimatedGainPxPerNotch > initGain + 80, `Expected rapid upward gain adaptation, got ${c.estimatedGainPxPerNotch}`);
  assert.ok(c.currentRateDeltaPerSec < initRate, `Expected tighter rate cap, got ${c.currentRateDeltaPerSec} vs ${initRate}`);

  // Sudden large step (> 55% bodyH = 360px on 600px box) triggers immediate proactive safetyScale brake
  const beforeBrakeRate = c.currentRateDeltaPerSec;
  c.onStitchObservation({ accepted: true, dy: 360, lockedDirection: "down", passedDeltaSigned: -120, passedDeltaAbs: 120 });
  assert.ok(c.safetyScale < 0.8, `Expected proactive brake safetyScale < 0.8, got ${c.safetyScale}`);
  assert.ok(c.currentRateDeltaPerSec < beforeBrakeRate, "Rate should drop immediately after >55% step");
});

console.log(`ALL 6 SCROLL-GOVERNOR TEST SUITES PASSED in ${Date.now() - tStart}ms!`);
