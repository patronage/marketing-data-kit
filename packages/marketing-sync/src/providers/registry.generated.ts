/**
 * The Provider Manifest registry (ADR 0070 decision 6). Generated from the
 * provider folders by `registry.test.ts`; do not edit by hand.
 *
 * Both lists are sorted by provider id. A folder without `report-sql.ts` is
 * absent from `providerReportingSql`. This is the only module that imports a
 * provider folder's `manifest.ts` or `report-sql.ts`.
 */
import { googleAdsManifest } from "./google_ads/manifest.js";
import { googleAdsReportingSql } from "./google_ads/report-sql.js";
import {
  googleSearchConsoleManifest,
} from "./google_search_console/manifest.js";
import {
  googleSearchConsoleReportingSql,
} from "./google_search_console/report-sql.js";
import { linkedinAdsManifest } from "./linkedin_ads/manifest.js";
import { linkedinAdsReportingSql } from "./linkedin_ads/report-sql.js";
import { metaAdsManifest } from "./meta_ads/manifest.js";
import { metaAdsReportingSql } from "./meta_ads/report-sql.js";
import { microsoftAdsManifest } from "./microsoft_ads/manifest.js";
import { microsoftAdsReportingSql } from "./microsoft_ads/report-sql.js";
import { tiktokAdsManifest } from "./tiktok_ads/manifest.js";
import { tiktokAdsReportingSql } from "./tiktok_ads/report-sql.js";

export const providerManifests = [
  googleAdsManifest,
  googleSearchConsoleManifest,
  linkedinAdsManifest,
  metaAdsManifest,
  microsoftAdsManifest,
  tiktokAdsManifest,
] as const;

export const providerReportingSql = [
  googleAdsReportingSql,
  googleSearchConsoleReportingSql,
  linkedinAdsReportingSql,
  metaAdsReportingSql,
  microsoftAdsReportingSql,
  tiktokAdsReportingSql,
] as const;
