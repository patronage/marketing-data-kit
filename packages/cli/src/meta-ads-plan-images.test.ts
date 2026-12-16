import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { MetaCampaignDeploymentPlan } from "@patronage/meta-ads/deployment";
import { describe, expect, it } from "vitest";

import { resolvePlanImageFiles } from "./meta-ads.js";

describe(resolvePlanImageFiles, () => {
  it("reads creative image paths relative to the plan file into bytes", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "meta-plan-images-"));
    try {
      writeFileSync(path.join(directory, "square.png"), "square-bytes");
      const plan = {
        ads: [
          { adsetId: "$adSetId", creativeId: "1", name: "Existing creative" },
          {
            adsetId: "$adSetId",
            creative: {
              callToActionType: "LEARN_MORE",
              headline: "Headline",
              images: [
                { filename: "square.png", label: "square", path: "square.png" },
                {
                  filename: "landscape.png",
                  label: "landscape",
                  sourceUrl: "https://example.com/landscape.png",
                },
              ],
              linkUrl: "https://example.com",
              pageId: "1",
              primaryText: "Text",
            },
            name: "New creative",
          },
        ],
        campaign: { name: "Campaign", objective: "OUTCOME_TRAFFIC" },
      } as unknown as MetaCampaignDeploymentPlan;

      const resolved = resolvePlanImageFiles(
        plan,
        path.join(directory, "plan.json")
      );

      const ad = resolved.ads?.[1];
      const images = ad && "creative" in ad ? ad.creative.images : [];
      expect(resolved.ads?.[0]).toStrictEqual(plan.ads?.[0]);
      expect(images[0]).not.toHaveProperty("path");
      expect(new TextDecoder().decode(images[0]?.bytes as ArrayBuffer)).toBe(
        "square-bytes"
      );
      expect(images[1]).toStrictEqual({
        filename: "landscape.png",
        label: "landscape",
        sourceUrl: "https://example.com/landscape.png",
      });
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
