import { buildMetaPostCampaignPlan } from "../src/index.js";

/** Builds a paused local post-based campaign plan. It sends no provider request. */
export function runMetaBoostPlanTutorial() {
  return buildMetaPostCampaignPlan({
    endTime: "2026-12-02T23:59:00-08:00",
    lifetimeBudget: 50,
    name: "Tutorial boost",
    pageId: "123",
    posts: [{ postId: "123_456" }],
  });
}
