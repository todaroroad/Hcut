"use strict";

const assert = require("assert");
const {
  computeFitImageSize,
  computeScrollViewportSize,
  computePinWindowLayout,
  clampPinPositionToWorkArea
} = require("../src/paster-layout");

function runTests() {
  const ultrawide = { x: 0, y: 0, width: 3440, height: 1392 };
  const fhd125 = { x: 0, y: 0, width: 1536, height: 816 };
  const smallDisp = { x: 0, y: 0, width: 800, height: 500 };

  // 1. Portrait high-res photo pasted from clipboard (the exact reported bug!) must fit 100% with ZERO scrollbar
  {
    const res = computePinWindowLayout({
      kind: "image",
      rawW: 1500,
      rawH: 2250,
      workArea: ultrawide,
      pinPad: 12,
      isLongImage: false,
      exactOrigin: false
    });
    assert.strictEqual(res.isScrollableLongPin, false, "Portrait photo must NOT turn into scrollable cropped pin");
    assert.strictEqual(res.exactOrigin, false);
    assert.ok(res.imgH + 24 <= ultrawide.height, "Total window height must fit inside workArea");
    assert.ok(res.imgW + 24 <= ultrawide.width, "Total window width must fit inside workArea");
    const ratioDiff = Math.abs(res.imgW / res.imgH - 1500 / 2250);
    assert.ok(ratioDiff < 0.01, `Aspect ratio drift too large: ${ratioDiff}`);
    assert.strictEqual(res.fullImageHeight, res.imgH, "fullImageHeight must match imgH in fit mode");
  }

  // 2. Massive 2:3, 9:16, 9:20, 1:3, 1:1, and 4K 16:9 clipboard images all fit completely on 3440x1392 and 1536x816
  {
    const cases = [
      [1200, 1720], // H/W = 1.43 (previously triggered >= 1.4 crop!)
      [2048, 2867], // H/W = 1.40
      [1080, 1920], // 9:16
      [1200, 2600], // 9:19.5
      [1000, 3000], // 1:3
      [2560, 2560], // 1:1 square
      [3840, 2160], // 4K 16:9
      [6000, 4000], // DSLR 3:2
      [4000, 3000]  // 4:3
    ];
    for (const wa of [ultrawide, fhd125, smallDisp]) {
      for (const [rw, rh] of cases) {
        const res = computePinWindowLayout({
          kind: "image",
          rawW: rw,
          rawH: rh,
          workArea: wa,
          pinPad: 12
        });
        assert.strictEqual(res.isScrollableLongPin, false, `Clipboard ${rw}x${rh} on ${wa.width}x${wa.height} must not scroll-crop`);
        assert.ok(res.imgW + 24 <= wa.width, `Width overflow for ${rw}x${rh} on ${wa.width}x${wa.height}: ${res.imgW}`);
        assert.ok(res.imgH + 24 <= wa.height, `Height overflow for ${rw}x${rh} on ${wa.width}x${wa.height}: ${res.imgH}`);
        assert.ok(res.imgW <= rw && res.imgH <= rh, `Must never upscale ${rw}x${rh}`);
      }
    }
  }

  // 3. Small image keeps exact 1:1 dimensions (never upscaled)
  {
    const res = computePinWindowLayout({
      kind: "image",
      rawW: 320,
      rawH: 200,
      workArea: ultrawide,
      pinPad: 12
    });
    assert.deepStrictEqual(res, {
      imgW: 320,
      imgH: 200,
      fullImageHeight: 200,
      isScrollableLongPin: false,
      exactOrigin: false
    });
  }

  // 4. Snipper exactOrigin pin keeps 1:1 pixel dimensions (zero drift)
  {
    const res = computePinWindowLayout({
      kind: "image",
      rawW: 401,
      rawH: 201,
      workArea: fhd125,
      pinPad: 12,
      exactOrigin: true
    });
    assert.deepStrictEqual(res, {
      imgW: 401,
      imgH: 201,
      fullImageHeight: 201,
      isScrollableLongPin: false,
      exactOrigin: true
    });
  }

  // 5. Explicit scrolling long screenshot (isLongImage=true) opens in scrollable viewport mode
  {
    const res = computePinWindowLayout({
      kind: "image",
      rawW: 900,
      rawH: 5000,
      workArea: ultrawide,
      pinPad: 12,
      isLongImage: true
    });
    assert.strictEqual(res.isScrollableLongPin, true);
    assert.strictEqual(res.imgW, 900);
    assert.ok(res.imgH < res.fullImageHeight);
    assert.ok(res.imgH + 24 <= ultrawide.height);
    assert.strictEqual(res.exactOrigin, false);

    // Explicit long image that actually fits inside viewport stays non-scrollable
    const shortLong = computePinWindowLayout({
      kind: "image",
      rawW: 800,
      rawH: 900,
      workArea: ultrawide,
      pinPad: 12,
      isLongImage: true
    });
    assert.strictEqual(shortLong.isScrollableLongPin, false);
    assert.strictEqual(shortLong.imgH, 900);
  }

  // 6. Studio pin cap (maxInitialW: 560) also caps height so tall images never overflow
  {
    const res = computePinWindowLayout({
      kind: "image",
      rawW: 1000,
      rawH: 2400,
      workArea: fhd125,
      pinPad: 12,
      maxInitialW: 560
    });
    assert.strictEqual(res.isScrollableLongPin, false);
    assert.ok(res.imgW <= 560);
    assert.ok(res.imgH + 24 <= fhd125.height);
  }

  // 7. Clamp position keeps window completely inside workArea (including secondary monitor negative coords)
  {
    const secondary = { x: -1920, y: 0, width: 1920, height: 1040 };
    const clamped = clampPinPositionToWorkArea({
      x: -2100,
      y: 900,
      imgW: 500,
      imgH: 400,
      workArea: secondary,
      pinPad: 12
    });
    assert.strictEqual(clamped.x, -1920);
    assert.strictEqual(clamped.y, 1040 - 424);

    // Right-edge overflow
    const clampedRight = clampPinPositionToWorkArea({
      x: 3300,
      y: -50,
      imgW: 775,
      imgH: 1163,
      workArea: ultrawide,
      pinPad: 12
    });
    assert.strictEqual(clampedRight.x, 3440 - 799);
    assert.strictEqual(clampedRight.y, 0);
  }

  // 8. Extreme aspect-ratio rounding guards & scroll candidate check
  {
    const wide = computeFitImageSize({ rawW: 4000, rawH: 10, maxW: 500, maxH: 300 });
    assert.ok(wide.width <= 500 && wide.height <= 300 && wide.height >= 1);

    const sc = computeScrollViewportSize({ rawW: 1500, rawH: 2250, workArea: ultrawide, pinPad: 12 });
    assert.strictEqual(sc.isScrollableLongPin, true, "1500x2250 should allow optional right-click toggle to scroll view");

    const scSmall = computeScrollViewportSize({ rawW: 600, rawH: 800, workArea: ultrawide, pinPad: 12 });
    assert.strictEqual(scSmall.isScrollableLongPin, false, "600x800 fits natively and needs no scroll toggle");
  }

  console.log("test-paster-layout: 8/8 suites PASSED");
}

runTests();
