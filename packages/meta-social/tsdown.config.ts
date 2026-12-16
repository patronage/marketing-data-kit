import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: { generator: "oxc" },
  entry: [
    "src/index.ts",
    "src/comments.ts",
    "src/instagram.ts",
    "src/oauth.ts",
    "src/pages.ts",
  ],
  fixedExtension: false,
  format: ["esm"],
  platform: "neutral",
});
