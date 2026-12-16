import type { LinkTracking } from "@patronage/connector-lifecycle";

export type BriefBiddingStrategy =
  | "manual-cpc"
  | "maximize-clicks"
  | "maximize-conversions";

export interface BriefFrontmatter {
  bidding: BriefBiddingStrategy;
  budget_daily: number;
  campaign_name: string;
  campaign_type: "SEARCH";
  client: string;
  end_date: string;
  geographic_targets: string[];
  language: string;
  /**
   * Maximum CPC in whole-cent dollars (0.01–1000). Under maximize-clicks it
   * is emitted as targetSpend.cpcBidCeilingMicros; under manual-cpc it is
   * every ad group's default bid (cpcBidMicros), which caps each keyword.
   * validate-brief rejects it under maximize-conversions. Ad Grants briefs
   * on Maximize Clicks set 2.
   */
  max_cpc?: number;
  start_date: string;
  /**
   * UTM tagging for every ad's landing page, applied as Google final URL
   * suffixes. Unset tags with source google, medium cpc, the campaign name,
   * and each ad group's name as content; false sends no suffix.
   */
  tracking?: LinkTracking;
}

export type BriefMatchType = "BROAD" | "EXACT" | "PHRASE";

export interface BriefKeyword {
  match_type: BriefMatchType;
  text: string;
}

export type BriefNegativeKeyword = BriefKeyword;

export interface BriefAd {
  descriptions: string[];
  final_url: string;
  /**
   * This ad's own final URL suffix, which replaces its ad group's and
   * campaign's. Set by callers that tag each ad, such as the ad connector
   * manifest; a brief leaves it unset and tags each ad group instead.
   */
  final_url_suffix?: string;
  headlines: string[];
  path_1?: string;
  path_2?: string;
}

export interface BriefSitelink {
  description_1?: string;
  description_2?: string;
  final_url?: string;
  link_text: string;
  path?: string;
}

export interface BriefAdGroup {
  ads: BriefAd[];
  keywords: BriefKeyword[];
  name: string;
  negative_keywords: BriefNegativeKeyword[];
  theme: string;
}

export interface BriefExtensions {
  callouts: string[];
  sitelinks: BriefSitelink[];
  structured_snippets: { header: string; values: string[] }[];
}

export interface CampaignBrief {
  ad_groups: BriefAdGroup[];
  campaign_negative_keywords: BriefNegativeKeyword[];
  extensions: BriefExtensions;
  frontmatter: BriefFrontmatter;
  objective: string;
}

export interface DeployCampaignInput {
  /**
   * The status ad groups and their ads are created in. Defaults to ENABLED,
   * which leaves the campaign status alone in control; PAUSED keeps every ad
   * group and ad off until each is turned on itself (#2887).
   */
  adGroupStatus?: "ENABLED" | "PAUSED";
  brief: CampaignBrief;
  customerId: string;
  mode?: "execute" | "validate";
  status: "ENABLED" | "PAUSED";
}
