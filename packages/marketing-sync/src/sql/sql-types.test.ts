/**
 * Type pins for the `./sql` entry point.
 *
 * The byte snapshots in `sql-output.test.ts` cannot see types, and callers
 * outside this package read the literal ones: `z.enum` takes
 * `ADS_SYNC_CONNECTION_PROFILE_KEYS` as a tuple of profile names, and the
 * migration lane indexes `REPORTING_CONTRACT_VIEWS` by view and profile. These
 * assertions are checked by the package typecheck, so a looser derived type
 * fails it.
 *
 * Each pin is cut to the three live sources' profiles and views (#2538), so a
 * source joining the package neither changes nor fails it. A widened type
 * still fails: cutting `string` to a literal union leaves nothing.
 */
import { describe, expectTypeOf, it } from "vitest";

import type {
  ADS_SYNC_CONNECTION_PROFILE_KEYS,
  AdsSyncConnectionProfileKey,
  CONNECTION_PROFILE_PROVIDERS,
  CONNECTION_SCHEMA_TOKENS,
  REPORTING_CONTRACT_VIEW_NAMES,
  REPORTING_CONTRACT_VIEWS,
  ReportingContractViewName,
  TenantConnectionSchemas,
  TenantDestinationPlan,
  TenantPrincipalRole,
  TenantSchemaGrant,
} from "../sql.js";

type ProfileKey =
  | "google_ads_default"
  | "google_search_console_default"
  | "meta_ads_metadata"
  | "meta_ads_performance";

type ViewName =
  | "ads_ad_context"
  | "ads_ad_daily"
  | "ads_campaign_daily"
  | "ads_group_daily"
  | "google_ads_keyword_daily"
  | "google_ads_search_term_daily"
  | "gsc_query_page_daily"
  | "meta_ad_creative_context";

/** The live profiles' entries of a record keyed by profile. */
type LiveProfiles<Record> = Pick<Record, Extract<keyof Record, ProfileKey>>;

/** The live views, each with only the live profiles' entries. */
type LiveContractViews = {
  readonly [View in ViewName]: LiveProfiles<
    (typeof REPORTING_CONTRACT_VIEWS)[View]
  >;
};

describe("the ./sql type surface", () => {
  it("keeps the connection profile types literal", () => {
    expectTypeOf<
      Extract<AdsSyncConnectionProfileKey, ProfileKey>
    >().toEqualTypeOf<ProfileKey>();
    expectTypeOf<typeof ADS_SYNC_CONNECTION_PROFILE_KEYS>().toEqualTypeOf<
      [AdsSyncConnectionProfileKey, ...AdsSyncConnectionProfileKey[]]
    >();
    expectTypeOf<
      LiveProfiles<typeof CONNECTION_SCHEMA_TOKENS>
    >().toEqualTypeOf<{
      readonly google_ads_default: "google_ads";
      readonly google_search_console_default: "google_search_console";
      readonly meta_ads_metadata: "meta_ads_metadata";
      readonly meta_ads_performance: "meta_ads_performance";
    }>();
    expectTypeOf<
      LiveProfiles<typeof CONNECTION_PROFILE_PROVIDERS>
    >().toEqualTypeOf<{
      readonly google_ads_default: "google_ads";
      readonly google_search_console_default: "google_search_console";
      readonly meta_ads_metadata: "meta_ads";
      readonly meta_ads_performance: "meta_ads";
    }>();
  });

  it("keeps the Reporting Contract view types literal", () => {
    expectTypeOf<
      Extract<ReportingContractViewName, ViewName>
    >().toEqualTypeOf<ViewName>();
    expectTypeOf<typeof REPORTING_CONTRACT_VIEW_NAMES>().toEqualTypeOf<
      [ReportingContractViewName, ...ReportingContractViewName[]]
    >();
    expectTypeOf<LiveContractViews>().toEqualTypeOf<{
      readonly ads_ad_context: {
        readonly google_ads_default: {
          readonly required: readonly ["ads"];
          readonly optional: readonly [];
        };
        readonly meta_ads_metadata: {
          readonly required: readonly ["ads", "ad_creatives"];
          readonly optional: readonly [];
        };
      };
      readonly ads_ad_daily: {
        readonly google_ads_default: {
          readonly required: readonly ["ad_daily_performance"];
          readonly optional: readonly [];
        };
        readonly meta_ads_performance: {
          readonly required: readonly ["customad_daily_performance"];
          readonly optional: readonly [];
        };
      };
      readonly ads_campaign_daily: {
        readonly google_ads_default: {
          readonly required: readonly ["campaign_daily_performance"];
          readonly optional: readonly [];
        };
        readonly meta_ads_performance: {
          readonly required: readonly ["customcampaign_daily_performance"];
          readonly optional: readonly [];
        };
      };
      readonly ads_group_daily: {
        readonly google_ads_default: {
          readonly required: readonly ["ad_group_daily_performance"];
          readonly optional: readonly [];
        };
        readonly meta_ads_performance: {
          readonly required: readonly ["customadset_daily_performance"];
          readonly optional: readonly [];
        };
      };
      readonly google_ads_keyword_daily: {
        readonly google_ads_default: {
          readonly required: readonly ["keyword_daily_performance"];
          readonly optional: readonly [];
        };
      };
      readonly google_ads_search_term_daily: {
        readonly google_ads_default: {
          readonly required: readonly ["search_term_daily_performance"];
          readonly optional: readonly [];
        };
      };
      readonly gsc_query_page_daily: {
        readonly google_search_console_default: {
          readonly required: readonly ["search_analytics_query_page"];
          readonly optional: readonly [];
        };
      };
      readonly meta_ad_creative_context: {
        readonly meta_ads_metadata: {
          readonly required: readonly ["ads", "ad_creatives"];
          readonly optional: readonly ["images", "videos"];
        };
      };
    }>();
  });

  it("keeps the tenant plan types keyed by profile", () => {
    expectTypeOf<
      TenantConnectionSchemas["profile"]
    >().toEqualTypeOf<AdsSyncConnectionProfileKey>();
    expectTypeOf<TenantDestinationPlan["connectionSchemas"]>().toEqualTypeOf<
      readonly TenantConnectionSchemas[]
    >();
    expectTypeOf<
      TenantSchemaGrant["principal"]
    >().toEqualTypeOf<TenantPrincipalRole>();
  });
});
