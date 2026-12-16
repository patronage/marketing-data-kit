import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: { generator: "tsgo" },
  entry: [
    "src/index.ts",
    "src/money.ts",
    "src/tracking.ts",
    "src/conformance.ts",
  ],
  fixedExtension: false,
  format: ["esm"],
  platform: "neutral",
});
