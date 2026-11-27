"use strict";

const fs = require("fs");
const path = require("path");

const ARCH_BY_ID = { 0: "ia32", 1: "x64", 2: "armv7l", 3: "arm64" };

exports.default = async function afterPack(context) {
  const archName =
    ARCH_BY_ID[context.arch] ||
    (String(context.appOutDir || "").toLowerCase().includes("arm64") ? "arm64" : "x64");

  const unpackedOrtWin = path.join(
    context.appOutDir,
    "resources",
    "app.asar.unpacked",
    "node_modules",
    "onnxruntime-node",
    "bin",
    "napi-v6",
    "win32"
  );

  if (!fs.existsSync(unpackedOrtWin)) return;

  for (const entry of fs.readdirSync(unpackedOrtWin)) {
    if (entry !== archName) {
      const dropDir = path.join(unpackedOrtWin, entry);
      fs.rmSync(dropDir, { recursive: true, force: true });
      console.log(`[afterPack] Pruned non-target ONNXRuntime arch folder: win32/${entry} (keeping win32/${archName})`);
    }
  }
};
