/**
 * What one provider contributes to the Reporting Contract.
 *
 * A provider folder's `report-sql.ts` states its connection profiles, the contract
 * views it owns, and its branch of each shared view it feeds. It
 * imports this module and nothing else, so no provider reaches into another,
 * and the assembler renders whatever list of providers it is handed.
 */

/** The Direct Load relations one profile's branch of a view reads. */
export interface ReportingViewSources {
  /** Relations that gate the branch: it binds only once all of them exist. */
  readonly required: readonly string[];
  /** Relations that enrich the branch when present and never block it. */
  readonly optional: readonly string[];
}

/** Where one provider's SQL reads from and writes to. */
export interface ReportingRenderTarget {
  /** The control schema whose ledger decides which generations are committed. */
  readonly controlSchema: string;
  /** The schema the contract views are created in. */
  readonly reportingSchema: string;
  /** The Direct Load schema of the profile being rendered. */
  readonly schema: string;
}

/** One connection profile: one provider's one stream group. */
interface ReportingConnectionProfile {
  /**
   * The Airbyte Direct Load schema token a tenant's schema name carries. It
   * drops the redundant `_default` suffix so a derived schema name stays inside
   * the Postgres identifier limit.
   */
  readonly schemaToken: string;
  /** The fixed Direct Load schema a single deployment reads this profile from. */
  readonly singleDeploymentSchema: string;
}

/** A Reporting Contract view one provider owns outright. */
export interface ProviderReportingView {
  /**
   * Where a refresh drops this view among every contract view, lowest first.
   * No contract view reads another, so Postgres needs no order; the position
   * keeps the rendered refresh script stable byte for byte.
   */
  readonly dropPosition: number;
  /**
   * The columns that name one row: the view's grain. However many committed
   * generations hold a row, the view returns at most one row per key. The
   * cross-generation key test in `reporting-view-keys.postgres.test.ts` holds
   * every view to it.
   */
  readonly key: readonly [string, ...string[]];
  readonly name: string;
  /** The one connection profile the view reads. */
  readonly profile: string;
  /** Renders the view, or its typed empty placeholder before its source exists. */
  readonly render: (target: ReportingRenderTarget) => string;
  readonly sources: ReportingViewSources;
  /** Whether the view body calls the reporting schema's action helpers. */
  readonly usesActionHelpers: boolean;
}

/**
 * One provider's branch of a shared view: a Reporting Contract view several
 * platforms union into, such as `ads_campaign_daily`.
 *
 * The assembler owns the union: it declares every branch's row source, points
 * it at the Direct Load table once that exists, and unions the deduplicated
 * rows under the view's one projection. The branch owns how its platform's
 * rows become that projection.
 */
export interface ReportingUnionBranch {
  /**
   * Projection columns this platform has no value for. The union fills each
   * with a typed null, so a branch states only the columns it carries.
   */
  readonly absentColumns?: readonly string[];
  /** The CTE the union reads this branch's deduplicated rows from. */
  readonly dedupedCte: string;
  readonly profile: string;
  /**
   * The branch's CTE chain. It reads its raw rows through the `%s` slot, so
   * its text holds no other `%`.
   */
  readonly renderCtes: (target: ReportingRenderTarget) => string;
  /** Points the row source variable at the Direct Load table once it exists. */
  readonly renderGuard: (schema: string) => string;
  /** The PL/pgSQL variable that holds this branch's row source. */
  readonly rowsVariable: string;
  readonly sources: ReportingViewSources;
}

/** One provider's branch of `ads_campaign_daily`, the grain every ad platform serves. */
export type CampaignDailyBranch = ReportingUnionBranch;

/**
 * The shared views, keyed by the `ReportingSqlProvider` member that carries a
 * provider's branch of each.
 */
export const SHARED_REPORTING_VIEWS = {
  adContext: "ads_ad_context",
  adDaily: "ads_ad_daily",
  adGroupDaily: "ads_group_daily",
  campaignDaily: "ads_campaign_daily",
} as const;

export type SharedReportingBranchKey = keyof typeof SHARED_REPORTING_VIEWS;

/** Everything one Supported Provider contributes to the Reporting Contract. */
export interface ReportingSqlProvider {
  /** Its branch of `ads_ad_context`, one light record per ad. */
  readonly adContext?: ReportingUnionBranch;
  /** Its branch of `ads_ad_daily`. */
  readonly adDaily?: ReportingUnionBranch;
  /** Its branch of `ads_group_daily`. */
  readonly adGroupDaily?: ReportingUnionBranch;
  /** Its branch of `ads_campaign_daily`. */
  readonly campaignDaily?: CampaignDailyBranch;
  /** The provider's connection profiles, keyed by profile. */
  readonly connectionProfiles: Readonly<
    Record<string, ReportingConnectionProfile>
  >;
  /** The Supported Provider every one of its profiles syncs. */
  readonly provider: string;
  /** The views it owns outright, in render order. */
  readonly views: readonly ProviderReportingView[];
}

/**
 * Keeps a raw row only when a succeeded run committed its Airbyte generation.
 *
 * A tenant reads its committed generations through its reporting schema's
 * lookup function, once per view. A single deployment joins its own ledger.
 */
export const committedGenerationPredicate = (
  controlSchema: string,
  provider: string,
  destinationSchema: string,
  rowExpression = "row"
) => {
  const generationId = `NULLIF(${rowExpression} ->> '_airbyte_generation_id', '')::bigint`;
  if (controlSchema !== "ads_sync") {
    const reportingSchema = controlSchema.replace(
      /__ads_sync$/u,
      "__ads_sync_reporting"
    );
    // One call per view returns the tenant's committed generations; the raw
    // rows then join against that set. Calling a function per raw row cost a
    // ledger lookup for every row ever written.
    return `${generationId} IN (
          SELECT committed.generation_id
          FROM ${reportingSchema}.committed_generation_ids('${provider}', '${destinationSchema}') AS committed(generation_id)
        )`;
  }
  return `EXISTS (
          SELECT 1
          FROM ${controlSchema}.sync_generation_ledger AS committed_generation
          JOIN ${controlSchema}.sync_runs AS committed_run
            ON committed_run.id = committed_generation.run_id
           AND committed_run.status = 'succeeded'
          JOIN ${controlSchema}.sync_stream_runs AS committed_stream_run
            ON committed_stream_run.id = committed_generation.stream_run_id
           AND committed_stream_run.status = 'succeeded'
          WHERE committed_generation.provider = '${provider}'
            AND committed_generation.destination_schema = '${destinationSchema}'
            AND committed_generation.generation_id =
              ${generationId}
        )`;
};
