import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: { generator: "oxc" },
  entry: [
    "src/code-mode.ts",
    "src/manifest.ts",
    "src/index.ts",
    "src/deployment.ts",
    "src/targeting.ts",
    "src/reporting.ts",
    "src/accounts.ts",
    "src/campaigns.ts",
    "src/conversions.ts",
    "src/creatives.ts",
    "src/lifecycle.ts",
    "src/normalized-reporting.ts",
    "src/lead-sync.ts",
    "src/conversion-events.ts",
    "src/guarded-lifecycle.ts",
    "src/lead-backfill.ts",
  ],
  fixedExtension: false,
  format: ["esm"],
  platform: "neutral",
});
