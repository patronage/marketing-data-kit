import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: { generator: "oxc" },
  entry: [
    "src/code-mode.ts",
    "src/manifest.ts",
    "src/index.ts",
    "src/deployment.ts",
    "src/mutation-canary.ts",
  ],
  fixedExtension: false,
  format: ["esm"],
  platform: "neutral",
});
