"use strict";

const assert = require("assert");
const {
  CounterSequenceState,
  sanitizeCounterLabel,
  parsePositiveCounterInt,
  clampCounterNum
} = require("../src/counter-logic");

const tStart = Date.now();

function runSuite(name, fn) {
  fn();
  console.log(`[PASS] ${name}`);
}

runSuite("1. Basic auto-increment, stepper, reset-to-1 & bounds clamping", () => {
  const s = new CounterSequenceState({ perColor: false, locked: false, color: "#FF3B30" });
  assert.strictEqual(s.nextNum, 1);
  assert.strictEqual(s.stamp().label, 1);
  assert.strictEqual(s.nextNum, 2);
  assert.strictEqual(s.stamp().label, 2);
  assert.strictEqual(s.nextNum, 3);

  // Reset to 1 while old stamps stay on canvas
  s.resetToOne();
  assert.strictEqual(s.nextNum, 1);
  assert.strictEqual(s.stamp().label, 1);
  assert.strictEqual(s.stamp().label, 2);
  assert.strictEqual(s.nextNum, 3);

  // Stepper & bounds [1, 99]
  s.step(-1);
  assert.strictEqual(s.nextNum, 2);
  s.step(-10);
  assert.strictEqual(s.nextNum, 1);
  s.setNextNum(99);
  assert.strictEqual(s.stamp().label, 99);
  assert.strictEqual(s.nextNum, 99);
  assert.strictEqual(clampCounterNum(0), 1);
  assert.strictEqual(clampCounterNum(150), 99);
});

runSuite("2. Lock mode & Alt+Click one-shot repeat without advancing nextNum", () => {
  const s = new CounterSequenceState({ perColor: false, locked: false, color: "#FF3B30" });
  assert.strictEqual(s.getPreviewLabel({ altKey: true }), 1, "Before first stamp, Alt preview falls back to nextNum");
  assert.strictEqual(s.stamp().label, 1);
  assert.strictEqual(s.nextNum, 2);
  assert.strictEqual(s.getPreviewLabel({ altKey: false }), 2);
  assert.strictEqual(s.getPreviewLabel({ altKey: true }), 1);

  // Alt+Click repeats 1 without advancing nextNum (remains 2)
  const altRes = s.stamp({ altKey: true });
  assert.strictEqual(altRes.label, 1);
  assert.strictEqual(altRes.repeated, true);
  assert.strictEqual(s.nextNum, 2);

  // Lock mode repeats current number indefinitely until unlocked
  s.setLocked(true);
  assert.strictEqual(s.stamp().label, 2);
  assert.strictEqual(s.stamp().label, 2);
  assert.strictEqual(s.nextNum, 2);
  s.setLocked(false);
  assert.strictEqual(s.stamp().label, 2);
  assert.strictEqual(s.nextNum, 3);
});

runSuite("3. Undo / Redo / Delete / Re-select auto-sync prevents sequence leaks", () => {
  const s = new CounterSequenceState({ perColor: false, locked: false, color: "#FF3B30" });
  const actions = [];
  actions.push({ tool: "counter", num: s.stamp().label, color: "#FF3B30" }); // 1
  actions.push({ tool: "counter", num: s.stamp().label, color: "#FF3B30" }); // 2
  assert.strictEqual(s.nextNum, 3);

  // Undo #2 -> nextNum automatically rewinds to 2!
  actions.pop();
  s.syncAfterActionsChanged(actions, "#FF3B30");
  assert.strictEqual(s.nextNum, 2);
  assert.strictEqual(s.lastStampedNum, 1);

  // Undo #1 -> nextNum rewinds to 1, lastStampedNum clears to null
  actions.pop();
  s.syncAfterActionsChanged(actions, "#FF3B30");
  assert.strictEqual(s.nextNum, 1);
  assert.strictEqual(s.lastStampedNum, null);

  // Deleting middle badge or non-numeric label keeps nextNum at max numeric + 1
  const mixed = [
    { tool: "counter", num: 1, color: "#FF3B30" },
    { tool: "counter", num: "A", color: "#FF3B30" },
    { tool: "counter", num: 4, color: "#FF3B30" }
  ];
  s.syncAfterActionsChanged(mixed, "#FF3B30");
  assert.strictEqual(s.nextNum, 5);
  assert.strictEqual(s.lastStampedNum, 4);
});

runSuite("4. Optional per-color independent sequence toggle", () => {
  const actions = [];
  const s = new CounterSequenceState({ perColor: false, locked: false, color: "#FF3B30" });

  // Off by default: switching color keeps continuous numbering
  actions.push({ tool: "counter", num: s.stamp().label, color: "#FF3B30" }); // red 1
  actions.push({ tool: "counter", num: s.stamp().label, color: "#FF3B30" }); // red 2
  s.onColorChange("#007AFF", actions);
  assert.strictEqual(s.nextNum, 3, "When perColor is OFF, switching to blue continues at 3");

  // Enable per-color mode -> blue has 0 badges so blue immediately starts at 1!
  s.setPerColor(true, actions);
  assert.strictEqual(s.nextNum, 1, "When perColor is ON, blue starts fresh at 1");
  actions.push({ tool: "counter", num: s.stamp({ color: "#007AFF" }).label, color: "#007AFF" }); // blue 1
  assert.strictEqual(s.nextNum, 2);

  // Switch back to red -> resumes red's max + 1 = 3!
  s.onColorChange("#FF3B30", actions);
  assert.strictEqual(s.nextNum, 3);
  assert.strictEqual(s.lastStampedNum, 2);

  // Switch to green -> green starts at 1
  s.onColorChange("#34C759", actions);
  assert.strictEqual(s.nextNum, 1);
  assert.strictEqual(s.lastStampedNum, null);

  // Toggle back OFF -> global max is 2 (red 1, red 2, blue 1) -> nextNum = 3
  s.setPerColor(false, actions);
  assert.strictEqual(s.nextNum, 3);
});

runSuite("5. Inline label sanitization & nested layer snapshot/restore", () => {
  assert.strictEqual(sanitizeCounterLabel("  7 "), 7);
  assert.strictEqual(sanitizeCounterLabel("01"), 1);
  assert.strictEqual(sanitizeCounterLabel("A"), "A");
  assert.strictEqual(sanitizeCounterLabel("AB12"), "AB1");
  assert.strictEqual(sanitizeCounterLabel("   "), null);
  assert.strictEqual(parsePositiveCounterInt("0"), null);
  assert.strictEqual(parsePositiveCounterInt("99"), 99);
  assert.strictEqual(parsePositiveCounterInt("100"), null);

  const s = new CounterSequenceState({ perColor: true, locked: true, color: "#007AFF" });
  s.setNextNum(6);
  s.stamp();
  const snap = s.snapshot();
  s.reset({ color: "#FF3B30" });
  s.setLocked(false);
  s.setPerColor(false, []);
  s.restore(snap);
  assert.strictEqual(s.perColor, true);
  assert.strictEqual(s.locked, true);
  assert.strictEqual(s.activeColor, "#007AFF");
  assert.strictEqual(s.nextNum, 6);
  assert.strictEqual(s.lastStampedNum, 6);
});

console.log(`ALL 5 COUNTER-LOGIC TEST SUITES PASSED in ${Date.now() - tStart}ms!`);
