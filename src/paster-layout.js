"use strict";

const DEFAULT_WORK_AREA = Object.freeze({ x: 0, y: 0, width: 1920, height: 1040 });

function normalizeWorkArea(workArea) {
  const x = Number.isFinite(workArea?.x) ? workArea.x : DEFAULT_WORK_AREA.x;
  const y = Number.isFinite(workArea?.y) ? workArea.y : DEFAULT_WORK_AREA.y;
  const width = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : DEFAULT_WORK_AREA.width;
  const height = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : DEFAULT_WORK_AREA.height;
  return { x, y, width, height };
}

function normalizePositiveDim(val, fallback) {
  const n = Number(val);
  if (Number.isFinite(n) && n > 0) return Math.max(12, Math.round(n));
  return fallback;
}

/**
 * Proportionally fits an image inside (maxW, maxH) without upscaling.
 * Guarantees returned integer dimensions never exceed maxW or maxH (when >= 12).
 */
function computeFitImageSize({ rawW, rawH, maxW, maxH }) {
  const srcW = Math.max(1, Number.isFinite(rawW) && rawW > 0 ? rawW : 280);
  const srcH = Math.max(1, Number.isFinite(rawH) && rawH > 0 ? rawH : 180);
  const capW = Math.max(1, Math.floor(Number.isFinite(maxW) && maxW > 0 ? maxW : srcW));
  const capH = Math.max(1, Math.floor(Number.isFinite(maxH) && maxH > 0 ? maxH : srcH));
  const minW = Math.min(12, capW, Math.ceil(srcW));
  const minH = Math.min(12, capH, Math.ceil(srcH));

  const fitScale = Math.min(1, capW / srcW, capH / srcH);
  let width = Math.max(minW, Math.round(srcW * fitScale));
  let height = Math.max(minH, Math.round(srcH * fitScale));

  if (width > capW) {
    width = capW;
    height = Math.max(minH, Math.min(capH, Math.round(srcH * (width / srcW))));
  }
  if (height > capH) {
    height = capH;
    width = Math.max(minW, Math.min(capW, Math.round(srcW * (height / srcH))));
  }
  return { width, height, scale: Math.min(width / srcW, height / srcH) };
}

/**
 * Computes scrollable viewport dimensions for explicit scrolling long screenshots.
 */
function computeScrollViewportSize({ rawW, rawH, workArea, pinPad = 12 }) {
  const wa = normalizeWorkArea(workArea);
  const pad = Math.max(0, Number.isFinite(pinPad) ? pinPad : 12);
  const srcW = normalizePositiveDim(rawW, 280);
  const srcH = normalizePositiveDim(rawH, 180);

  const availW = Math.max(120, wa.width - pad * 2);
  const availH = Math.max(120, wa.height - pad * 2);
  const maxLongW = Math.max(120, Math.round(availW * 0.85));
  const maxLongViewportH = Math.min(availH, Math.max(340, Math.round(wa.height * 0.80)));

  const imgW = Math.min(srcW, maxLongW);
  const scaledFullH = Math.max(12, Math.round(srcH * (imgW / Math.max(1, srcW))));
  const imgH = Math.min(scaledFullH, maxLongViewportH);
  const isScrollableLongPin = scaledFullH > imgH + 4;

  return {
    imgW,
    imgH,
    fullImageHeight: isScrollableLongPin ? scaledFullH : imgH,
    isScrollableLongPin
  };
}

/**
 * Single source of truth for Paster initial/switched window layout:
 * - Non-image pins (text / color) keep requested size.
 * - Snipper pins with exactOrigin=true (and not explicit long images) keep exact 1:1 physical size.
 * - Explicit scrolling long screenshots (isLongImage / isScrollableLongPin) open in scrollable viewport mode.
 * - All other image pins (clipboard F3, Studio pin, etc.) ALWAYS fit completely inside display workArea
 *   with zero scrollbar and zero surprise aspect-ratio cropping.
 */
function computePinWindowLayout({
  kind = "image",
  rawW,
  rawH,
  workArea,
  pinPad = 12,
  isLongImage = false,
  isScrollableLongPin = false,
  exactOrigin = false,
  maxInitialW = null
}) {
  const srcW = normalizePositiveDim(rawW, 280);
  const srcH = normalizePositiveDim(rawH, 180);

  if (kind !== "image") {
    return {
      imgW: srcW,
      imgH: srcH,
      fullImageHeight: srcH,
      isScrollableLongPin: false,
      exactOrigin: false
    };
  }

  const explicitLong = Boolean(isLongImage) || Boolean(isScrollableLongPin);
  if (exactOrigin && !explicitLong) {
    return {
      imgW: srcW,
      imgH: srcH,
      fullImageHeight: srcH,
      isScrollableLongPin: false,
      exactOrigin: true
    };
  }

  if (explicitLong) {
    const scrollLayout = computeScrollViewportSize({ rawW: srcW, rawH: srcH, workArea, pinPad });
    return {
      ...scrollLayout,
      exactOrigin: false
    };
  }

  const wa = normalizeWorkArea(workArea);
  const pad = Math.max(0, Number.isFinite(pinPad) ? pinPad : 12);
  const availW = Math.max(80, wa.width - pad * 2);
  const availH = Math.max(80, wa.height - pad * 2);
  let maxFitW = Math.max(80, Math.round(availW * 0.82));
  const maxFitH = Math.max(80, Math.round(availH * 0.85));
  if (Number.isFinite(maxInitialW) && maxInitialW > 0) {
    maxFitW = Math.min(maxFitW, Math.max(12, Math.round(maxInitialW)));
  }

  const fit = computeFitImageSize({ rawW: srcW, rawH: srcH, maxW: maxFitW, maxH: maxFitH });
  return {
    imgW: fit.width,
    imgH: fit.height,
    fullImageHeight: fit.height,
    isScrollableLongPin: false,
    exactOrigin: false
  };
}

function clampPinPositionToWorkArea({ x, y, imgW, imgH, workArea, pinPad = 12 }) {
  const wa = normalizeWorkArea(workArea);
  const pad = Math.max(0, Number.isFinite(pinPad) ? pinPad : 12);
  const totalW = Math.max(12, Math.round(imgW)) + pad * 2;
  const totalH = Math.max(12, Math.round(imgH)) + pad * 2;
  const maxX = wa.x + Math.max(0, wa.width - totalW);
  const maxY = wa.y + Math.max(0, wa.height - totalH);
  return {
    x: Math.round(Math.max(wa.x, Math.min(maxX, Number.isFinite(x) ? x : wa.x))),
    y: Math.round(Math.max(wa.y, Math.min(maxY, Number.isFinite(y) ? y : wa.y)))
  };
}

module.exports = {
  computeFitImageSize,
  computeScrollViewportSize,
  computePinWindowLayout,
  clampPinPositionToWorkArea
};
