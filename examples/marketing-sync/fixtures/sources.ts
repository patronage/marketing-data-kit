// Projected from the CLI's synthetic demo catalog with
// marketing-sync sources --json | jq '.sources | map({ id, displayName, streams })'
export const sources = [
  {
    id: "google_ads",
    displayName: "Google Ads",
    streams: [
      "campaign_daily_performance",
      "ad_group_daily_performance",
      "ad_daily_performance",
      "keyword_daily_performance",
      "search_term_daily_performance",
      "ads",
    ],
  },
  {
    id: "google_search_console",
    displayName: "Google Search Console",
    streams: ["search_analytics_query_page"],
  },
  {
    id: "linkedin_ads",
    displayName: "LinkedIn Ads",
    streams: [
      "ad_campaign_analytics",
      "campaigns",
      "accounts",
      "ad_creative_analytics",
      "creatives",
    ],
  },
  {
    id: "meta_ads",
    displayName: "Meta Ads",
    streams: [
      "customcampaign_daily_performance",
      "customadset_daily_performance",
      "customad_daily_performance",
      "ads",
      "ad_creatives",
      "images",
      "videos",
    ],
  },
  {
    id: "microsoft_ads",
    displayName: "Microsoft Ads",
    streams: ["campaign_daily_performance"],
  },
  {
    id: "tiktok_ads",
    displayName: "TikTok Ads",
    streams: ["campaigns_reports_daily", "campaigns", "advertisers"],
  },
] as const;
