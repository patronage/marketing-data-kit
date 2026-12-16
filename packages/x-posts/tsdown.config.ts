import { defineConfig } from "tsdown";

export default defineConfig({
  clean: true,
  dts: { generator: "oxc" },
  entry: [
    "src/index.ts",
    "src/compare-providers.ts",
    "src/list-post-reposting-users.ts",
    "src/list-recent-posts.ts",
    "src/lookup-posts.ts",
    "src/lookup-user.ts",
    "src/provider-capabilities.ts",
    "src/search-recent-posts.ts",
    "src/types.ts",
    "src/write-requests.ts",
  ],
  fixedExtension: false,
  format: ["esm"],
  platform: "neutral",
});
