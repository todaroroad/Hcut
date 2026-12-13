"use strict";

const assert = require("assert");
const {
  WHEEL_DELTA,
  DEFAULT_BUCKET_CAP,
  DEFAULT_WATCHDOG_MS,
  MAX_RATE_DELTA_PER_SEC,
  MAX_PIXEL_VEL_PER_SEC,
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
    const maxAllowed = DEFAULT_BUCKET_CAP + (2.0 * rate) + 1e-3;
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

// 7. v1.2.7 Hardening: 135 bucket cap, 1080 max rate, 1650 px/s ceiling, tall-ROI cold start, fastScrollWarning emergency brake
runSuite("7. v1.2.7 Hardening (135 cap blocks 2-notch burst, 1080/1650 ceilings, tall ROI cold start, fastScrollWarning brake)", () => {
  assert.strictEqual(DEFAULT_BUCKET_CAP, 135);
  assert.strictEqual(MAX_RATE_DELTA_PER_SEC, 1080);
  assert.strictEqual(MAX_PIXEL_VEL_PER_SEC, 1650);
  assert.strictEqual(DEFAULT_WATCHDOG_MS, 3500);

  // Even after long idle fill to bucketCap=135, a back-to-back 2-notch burst (-120, -120 within 5ms) MUST drop the 2nd notch!
  let now = 0;
  const b = new WheelTokenBucket({ rateDeltaPerSec: 1080, nowMs: () => now });
  b.start({ rateDeltaPerSec: 1080, targetRect: TARGET_RECT, panelRect: PANEL_RECT });
  now += 500;
  b.ping();
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "pass");
  now += 5;
  assert.strictEqual(b.handleEvent({ delta: -120, pt: IN_TARGET }).action, "drop", "2nd notch in 5ms burst must be dropped to block Chromium wheel-fling");

  // Rate clamping strictly caps at 1080 delta/s (9 notches/sec)
  b.setRate(2880);
  assert.strictEqual(b.rateDeltaPerSec, 1080);

  // Tall fullscreen browser ROI (1440px @ 1.5x DPI, 3 lines) -> conservative cold-start gain 3*68*1.5 = 306, safe rate << 1080
  const tallCtrl = new ScrollSpeedController({ frameHeight: 1440, scaleFactor: 1.5, scrollLines: 3 });
  assert.strictEqual(tallCtrl.estimatedGainPxPerNotch, 306);
  assert.ok(tallCtrl.currentRateDeltaPerSec <= 700, `Tall fullscreen ROI rate should start conservative, got ${tallCtrl.currentRateDeltaPerSec}`);
  const effectiveVelPxPerSec = (tallCtrl.currentRateDeltaPerSec / WHEEL_DELTA) * tallCtrl.estimatedGainPxPerNotch;
  assert.ok(effectiveVelPxPerSec <= MAX_PIXEL_VEL_PER_SEC + 10, `Expected cold-start px/s <= 1650, got ${effectiveVelPxPerSec}`);

  // Even on a small-gain ROI pinned at 1080 ceiling, fastScrollWarning MUST immediately brake safetyScale & lower rate!
  const fastCtrl = new ScrollSpeedController({ frameHeight: 900, scaleFactor: 1.0, scrollLines: 1 });
  const preBrakeRate = fastCtrl.currentRateDeltaPerSec;
  assert.strictEqual(preBrakeRate, 1080, `Expected pinned ceiling 1080 before brake, got ${preBrakeRate}`);

  const brake1 = fastCtrl.onStitchObservation({
    accepted: false,
    dy: 0,
    lockedDirection: "down",
    fastScrollWarning: true,
    reverseScrollWarning: false,
    inPlaceChange: false
  });
  assert.ok(Math.abs(fastCtrl.safetyScale - 0.62) < 1e-6, `Expected safetyScale=0.62 after 1st brake, got ${fastCtrl.safetyScale}`);
  assert.strictEqual(brake1.rateChanged, true, "Emergency brake MUST report rateChanged=true");
  assert.ok(brake1.rateDeltaPerSec < preBrakeRate * 0.7, `Expected immediate drop below 70% of ceiling, got ${brake1.rateDeltaPerSec}`);

  // Reverse warning or in-place animation must NOT trigger fast-scroll emergency brake
  const scaleBeforeRev = fastCtrl.safetyScale;
  fastCtrl.onStitchObservation({ accepted: false, dy: 0, lockedDirection: "down", fastScrollWarning: true, reverseScrollWarning: true });
  fastCtrl.onStitchObservation({ accepted: false, dy: 0, lockedDirection: "down", fastScrollWarning: true, inPlaceChange: true });
  assert.strictEqual(fastCtrl.safetyScale, scaleBeforeRev);

  // Repeated fastScrollWarning clamps safely at floor 0.30
  for (let i = 0; i < 6; i++) {
    fastCtrl.onStitchObservation({ accepted: false, dy: 0, lockedDirection: "down", fastScrollWarning: true });
  }
  assert.strictEqual(fastCtrl.safetyScale, 0.30);
});

(async () => {
  const { NativeScreenDaemon } = require("../src/capture");
  let uncaughtErr = null;
  const onUncaught = (err) => {
    uncaughtErr = err;
  };
  process.on("uncaughtException", onUncaught);

  try {
    // 8a. Graceful before-quit + will-quit sequence: no EPIPE & zero will-quit respawn
    const d1 = new NativeScreenDaemon();
    const ws = await d1.queryHardwareWheelState();
    assert.strictEqual(ws.ok, true, "NativeScreenDaemon should answer wheelstate before shutdown");
    const child1 = d1.proc;
    assert.ok(child1 && !child1.killed, "Expected active native_screen.exe child");

    // Simulate in-flight command right as before-quit stops daemon permanently
    const inflightPromise = d1.stopWheelGovernor();
    d1.stop({ permanent: true });
    assert.strictEqual(d1.isRunning(), false);

    // Simulate will-quit calling commands & stop() again -> must NOT respawn native_screen.exe!
    const postStopRes = await d1.stopWheelGovernor();
    assert.strictEqual(postStopRes.ok, false);
    assert.strictEqual(d1.pingWheelGovernor(), false);
    assert.strictEqual(d1.proc, null, "Permanent stop must never respawn native_screen.exe during will-quit");
    d1.stop({ permanent: true });

    const inflightSettled = await inflightPromise;
    assert.strictEqual(inflightSettled.ok, false);

    await new Promise((resolve) => {
      if (child1.exitCode !== null) return resolve();
      child1.once("exit", resolve);
      setTimeout(resolve, 400);
    });
    assert.notStrictEqual(child1.exitCode, null, "native_screen.exe should exit gracefully via quit+EOF");

    // 8b. Abrupt mid-write child termination stress test (exact WriteWrap EPIPE trigger)
    const d2 = new NativeScreenDaemon();
    const ws2 = await d2.queryHardwareWheelState();
    assert.strictEqual(ws2.ok, true);
    const child2 = d2.proc;
    child2.kill();
    const burstPromises = [];
    for (let i = 0; i < 20; i++) {
      d2.pingWheelGovernor();
      burstPromises.push(d2.stopWheelGovernor());
    }
    d2.stop({ permanent: true });
    await Promise.all(burstPromises);
    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(uncaughtErr, null, `Expected zero uncaught EPIPE, got: ${uncaughtErr && uncaughtErr.stack}`);
    console.log("[PASS] 8. NativeScreenDaemon shutdown EPIPE & will-quit respawn immunity");
    console.log(`ALL 8 SCROLL-GOVERNOR TEST SUITES PASSED in ${Date.now() - tStart}ms!`);
  } finally {
    process.removeListener("uncaughtException", onUncaught);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
