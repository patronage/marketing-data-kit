/**
 * LinkedIn Ads' share of the Reporting Contract: its one connection profile
 * and its branches of `ads_campaign_daily`, `ads_ad_daily` and
 * `ads_ad_context`.
 *
 * `ad_campaign_analytics` rows carry only the campaign id
 * (`sponsoredCampaign`) and metrics. Account, name, status and currency come
 * from the latest committed `campaigns` and `accounts` rows, joined with left
 * joins that enrich the branch and never gate it. `ad_creative_analytics`
 * rows carry only the creative id (`sponsoredCreative`); the creative's
 * campaign, name and status come from the latest committed `creatives` row
 * the same way.
 *
 * A branch has one row source. This one carries all three relations: each
 * row is `{ relation, record }`, and the guard adds an optional relation to
 * the source only once its Direct Load table exists. A deployment that has
 * synced analytics but not yet the metadata streams still gets its rows,
 * with the joined columns null.
 *
 * Like every report SQL module, this one imports only the provider contract,
 * so it states its stream and metric names itself.
 */
import { committedGenerationPredicate } from "../../sql/reporting-provider.js";
import type {
  ProviderReportingView,
  ReportingRenderTarget,
  ReportingSqlProvider,
  ReportingUnionBranch,
} from "../../sql/reporting-provider.js";

const PROVIDER = "linkedin_ads";
const PROFILE = "linkedin_ads_default";
const ANALYTICS = "ad_campaign_analytics";
const CREATIVE_ANALYTICS = "ad_creative_analytics";
const CAMPAIGNS = "campaigns";
const ACCOUNTS = "accounts";
const CREATIVES = "creatives";

/** Website conversions plus Lead Gen Form submissions (decided on #2514). */
const CONVERSION_METRICS = ["externalWebsiteConversions", "oneClickLeads"];

const sources = {
  optional: [CAMPAIGNS, ACCOUNTS],
  required: [ANALYTICS],
} as const;

const UPPER_CASE_LETTER = /(?<upper>[A-Z])/gu;

/**
 * One analytics field, read under each column spelling a destination may
 * write for a camelCase source field: as sent, lower-cased, and snake_case.
 * Which one destination-postgres keeps is settled by the first credentialed
 * sync (#2498), so the view reads all three until then.
 */
const spellingsOf = (field: string) => [
  ...new Set([
    field,
    field.toLowerCase(),
    field.replaceAll(UPPER_CASE_LETTER, "_$<upper>").toLowerCase(),
  ]),
];

const text = (field: string, record = "row") =>
  `COALESCE(${spellingsOf(field)
    .map((spelling) => `${record} ->> '${spelling}'`)
    .join(", ")})`;

/** One field as `jsonb`, under every column spelling, like `text`. */
const json = (field: string, record: string) =>
  `COALESCE(${spellingsOf(field)
    .map((spelling) => `${record} -> '${spelling}'`)
    .join(", ")})`;

const numeric = (field: string) => `NULLIF(${text(field)}, '')::numeric`;

/** The conversion metrics' sum; null only when LinkedIn reported none of them. */
const conversions = () => {
  const metrics = CONVERSION_METRICS.map(numeric);
  return `CASE
          WHEN COALESCE(${metrics.join(", ")}) IS NULL THEN NULL
          ELSE ${metrics.map((metric) => `COALESCE(${metric}, 0)`).join("\n            + ")}
        END`;
};

/** A row source select for one relation, quoted for a PL/pgSQL string. */
const taggedRows = (schema: string, relation: string, alias: string) =>
  `SELECT jsonb_build_object(''relation'', ''${relation}'', ''record'', to_jsonb(${alias})) AS row FROM ${schema}.${relation} AS ${alias}`;

/** The rows of one relation, as `<column>` holding the record. */
const relationRows = (
  relation: string,
  column: string,
  rowsCte = "linkedin_rows"
) =>
  `SELECT row -> 'record' AS ${column}
          FROM ${rowsCte}
          WHERE row ->> 'relation' = '${relation}'`;

/**
 * Points a branch's tagged row source at its required relation once that
 * exists, adding each optional relation once its table exists too.
 */
const taggedGuard =
  (
    rowsVariable: string,
    required: string,
    optional: readonly string[],
    alias: string
  ) =>
  (schema: string) =>
    `  IF to_regclass('${schema}.${required}') IS NOT NULL THEN
    ${rowsVariable} := '${taggedRows(schema, required, alias)}';
${optional
  .map(
    (relation) => `    IF to_regclass('${schema}.${relation}') IS NOT NULL THEN
      ${rowsVariable} := ${rowsVariable} || ' UNION ALL ${taggedRows(schema, relation, relation.slice(0, 2))}';
    END IF;`
  )
  .join("\n")}
  END IF;`;

/** A LinkedIn URN's trailing id; a bare id passes through. */
const urnId = (expression: string) =>
  `regexp_replace(${expression}, '^urn:li:[A-Za-z]+:', '')`;

/** One record field, read under each column spelling, from `record`. */
const recordText = (record: string, field: string) =>
  text(field).replaceAll("row ->>", `${record} ->>`);

/**
 * The newest committed `creatives` row per creative, read from `rowsCte`.
 * `content` keeps LinkedIn's own field names: Direct Load renames only
 * top-level columns.
 */
const latestCreatives = (
  rowsCte: string,
  controlSchema: string,
  schema: string
) => `SELECT DISTINCT ON (creative_id) *
      FROM (
        SELECT
          ${urnId("creative ->> 'id'")} AS creative_id,
          ${urnId("creative ->> 'account'")} AS account_id,
          ${urnId("creative ->> 'campaign'")} AS campaign_id,
          NULLIF(creative ->> 'name', '') AS creative_name,
          ${recordText("creative", "intendedStatus")} AS creative_status,
          creative -> 'content' AS content,
          creative ->> '_airbyte_generation_id' AS source_generation_id,
          NULLIF(creative ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          creative ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(CREATIVES, "creative", rowsCte)}
        ) AS creative_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "creative")}
      ) AS committed_creatives
      ORDER BY creative_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST`;

/** Every delivery metric LinkedIn's ad analytics have no field for here. */
const unmappedDeliveryMetrics = [
  "reach",
  "frequency",
  "ctr",
  "cpc",
  "cpm",
  "unique_clicks",
  "unique_ctr",
  "inline_link_clicks",
  "inline_link_click_ctr",
  "cost_per_inline_link_click",
  "actions",
  "action_values",
  "cost_per_action_type",
  "unique_actions",
  "cost_per_unique_action_type",
  "outbound_clicks",
  "outbound_clicks_ctr",
  "cost_per_outbound_click",
  "website_purchase_roas",
  "video_2_sec_views",
  "hook_rate",
  "thruplays",
  "video_plays",
  "video_avg_time_watched",
  "video_p25_watched",
  "video_p50_watched",
  "video_p75_watched",
  "video_p95_watched",
  "video_p100_watched",
  "cost_per_thruplay",
  "inline_post_engagement",
] as const;

const adDailySources = {
  optional: [CREATIVES, CAMPAIGNS, ACCOUNTS],
  required: [CREATIVE_ANALYTICS],
} as const;

/**
 * LinkedIn's branch of `ads_ad_daily`: one row per creative and day.
 *
 * LinkedIn has no ad group between a campaign and its creatives, so the
 * group columns stay null. Account, campaign, names, status and currency
 * come from the newest committed `creatives`, `campaigns` and `accounts`
 * rows, joined so a missing relation leaves its columns null and never
 * drops a row.
 */
const adDaily = {
  absentColumns: [
    "group_id",
    "group_name",
    ...unmappedDeliveryMetrics,
    "quality_ranking",
    "engagement_rate_ranking",
    "conversion_rate_ranking",
  ],
  dedupedCte: "linkedin_ad_deduped",
  profile: PROFILE,
  renderCtes: ({ controlSchema, schema }) => `linkedin_ad_rows AS (
      %s
    ),
    linkedin_ad_analytics AS (
      ${relationRows(CREATIVE_ANALYTICS, "row", "linkedin_ad_rows")}
    ),
    linkedin_ad_creatives AS (
      ${latestCreatives("linkedin_ad_rows", controlSchema, schema)}
    ),
    linkedin_ad_campaigns AS (
      SELECT DISTINCT ON (campaign_id)
        campaign_id,
        campaign_name
      FROM (
        SELECT
          campaign ->> 'id' AS campaign_id,
          campaign ->> 'name' AS campaign_name,
          NULLIF(campaign ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          campaign ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(CAMPAIGNS, "campaign", "linkedin_ad_rows")}
        ) AS campaign_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "campaign")}
      ) AS committed_campaigns
      ORDER BY campaign_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    linkedin_ad_accounts AS (
      SELECT DISTINCT ON (account_id)
        account_id,
        account_name,
        currency_code
      FROM (
        SELECT
          account ->> 'id' AS account_id,
          account ->> 'name' AS account_name,
          account ->> 'currency' AS currency_code,
          NULLIF(account ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          account ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(ACCOUNTS, "account", "linkedin_ad_rows")}
        ) AS account_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "account")}
      ) AS committed_accounts
      ORDER BY account_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    linkedin_ad_normalized AS (
      SELECT
        'linkedin_ads'::text AS platform,
        linkedin_ad_creatives.account_id,
        linkedin_ad_accounts.account_name,
        (${text("start_date")})::date AS date_day,
        linkedin_ad_creatives.campaign_id,
        linkedin_ad_campaigns.campaign_name,
        ${text("sponsoredCreative")} AS ad_id,
        linkedin_ad_creatives.creative_name AS ad_name,
        linkedin_ad_creatives.creative_status AS ad_status,
        ${numeric("impressions")} AS impressions,
        ${numeric("clicks")} AS clicks,
        ${numeric("costInLocalCurrency")} AS spend,
        ${conversions()} AS conversions,
        ${numeric("conversionValueInLocalCurrency")} AS conversions_value,
        linkedin_ad_accounts.currency_code,
        '${schema}.${CREATIVE_ANALYTICS}'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM linkedin_ad_analytics
      LEFT JOIN linkedin_ad_creatives
        ON linkedin_ad_creatives.creative_id = ${text("sponsoredCreative")}
      LEFT JOIN linkedin_ad_campaigns
        ON linkedin_ad_campaigns.campaign_id = linkedin_ad_creatives.campaign_id
      LEFT JOIN linkedin_ad_accounts
        ON linkedin_ad_accounts.account_id = linkedin_ad_creatives.account_id
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema)}
    ),
    linkedin_ad_deduped AS (
      SELECT *
      FROM (
        SELECT
          linkedin_ad_normalized.*,
          row_number() OVER (
            PARTITION BY ad_id, date_day
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM linkedin_ad_normalized
      ) AS ranked_linkedin_ad
      WHERE row_rank = 1
    )`,
  renderGuard: taggedGuard(
    "linkedin_ad_rows_sql",
    CREATIVE_ANALYTICS,
    adDailySources.optional,
    "l"
  ),
  rowsVariable: "linkedin_ad_rows_sql",
  sources: adDailySources,
} as const satisfies ReportingUnionBranch;

/** A field of the creative's inline text ad or spotlight ad, whichever it is. */
const inlineContent = (field: string) => `COALESCE(
          NULLIF(content #>> '{textAd,${field}}', ''),
          NULLIF(content #>> '{spotlight,${field}}', '')
        )`;

/**
 * LinkedIn's branch of `ads_ad_context`: each creative's light record from
 * its newest committed `creatives` row.
 *
 * Text and spotlight ads carry their headline, description and landing page
 * inline. Sponsored content carries only a reference to its post; the post's
 * copy and link sit behind LinkedIn's Posts API, which the pinned image reads
 * only for video posts, so those columns stay null for it.
 */
const adContext = {
  absentColumns: ["group_id", "thumbnail_url", "headlines", "descriptions"],
  dedupedCte: "linkedin_context_deduped",
  profile: PROFILE,
  renderCtes: ({ controlSchema, schema }) => `linkedin_context_rows AS (
      %s
    ),
    linkedin_context_creatives AS (
      ${latestCreatives("linkedin_context_rows", controlSchema, schema)}
    ),
    linkedin_context_deduped AS (
      SELECT
        'linkedin_ads'::text AS platform,
        account_id,
        campaign_id,
        creative_id AS ad_id,
        creative_name AS ad_name,
        creative_status AS ad_status,
        CASE
          WHEN content ? 'textAd' THEN 'TEXT_AD'
          WHEN content ? 'spotlight' THEN 'SPOTLIGHT'
          WHEN content ? 'reference' THEN 'SPONSORED_CONTENT'
          ELSE NULL
        END AS ad_type,
        ${inlineContent("headline")} AS headline,
        ${inlineContent("description")} AS body,
        ${inlineContent("landingPage")} AS destination_url,
        '${schema}.${CREATIVES}'::text AS source_table,
        source_generation_id,
        extracted_at,
        raw_record_id
      FROM linkedin_context_creatives
    )`,
  renderGuard: taggedGuard("linkedin_context_rows_sql", CREATIVES, [], "c"),
  rowsVariable: "linkedin_context_rows_sql",
  sources: { optional: [], required: [CREATIVES] },
} as const satisfies ReportingUnionBranch;

/** One column of a current-state view: its name, type, and value. */
interface CurrentStateColumn {
  readonly name: string;
  readonly type: "boolean" | "jsonb" | "text" | "timestamptz";
  /** The column's value, read from the record held in `record`. */
  readonly value: (record: string) => string;
}

/** One LinkedIn list, the latest committed row per id (`linkedin_campaigns`). */
interface CurrentStateView {
  readonly columns: readonly CurrentStateColumn[];
  /** The column that names one entity; the view holds one row per value. */
  readonly key: string;
  readonly name: string;
  readonly relation: string;
}

const column = (
  name: string,
  type: CurrentStateColumn["type"],
  value: CurrentStateColumn["value"]
): CurrentStateColumn => ({ name, type, value });

/** A text field under any of its column spellings. */
const textColumn = (name: string, field: string) =>
  column(name, "text", (record) => text(field, record));

/** A `jsonb` field, such as a budget object, under any of its spellings. */
const jsonColumn = (name: string, field: string) =>
  column(name, "jsonb", (record) => json(field, record));

/** A URN field with its prefix dropped, so it joins as a bare id. */
const urnIdColumn = (name: string, field: string, urnType: string) =>
  column(
    name,
    "text",
    (record) =>
      `regexp_replace(${text(field, record)}, '^urn:li:${urnType}:', '')`
  );

/** A boolean field; any value other than true or false reads as null. */
const booleanColumn = (name: string, field: string) =>
  column(
    name,
    "boolean",
    (record) =>
      `CASE lower(${text(field, record)}) WHEN 'true' THEN true WHEN 'false' THEN false END`
  );

const CAMPAIGN_VIEW = {
  columns: [
    urnIdColumn("account_id", "account", "sponsoredAccount"),
    textColumn("campaign_id", "id"),
    urnIdColumn("campaign_group_id", "campaignGroup", "sponsoredCampaignGroup"),
    textColumn("campaign_name", "name"),
    textColumn("campaign_status", "status"),
    textColumn("campaign_type", "type"),
    textColumn("objective_type", "objectiveType"),
    textColumn("cost_type", "costType"),
    textColumn("format", "format"),
    jsonColumn("serving_statuses", "servingStatuses"),
    jsonColumn("daily_budget", "dailyBudget"),
    jsonColumn("total_budget", "totalBudget"),
    jsonColumn("unit_cost", "unitCost"),
    jsonColumn("run_schedule", "runSchedule"),
    booleanColumn("is_test", "test"),
    textColumn("created", "created"),
    textColumn("last_modified", "lastModified"),
  ],
  key: "campaign_id",
  name: "linkedin_campaigns",
  relation: CAMPAIGNS,
} as const satisfies CurrentStateView;

const ACCOUNT_VIEW = {
  columns: [
    textColumn("account_id", "id"),
    textColumn("account_name", "name"),
    textColumn("currency_code", "currency"),
    textColumn("account_status", "status"),
    textColumn("account_type", "type"),
    textColumn("reference", "reference"),
    jsonColumn("serving_statuses", "servingStatuses"),
    booleanColumn("is_test", "test"),
    textColumn("created", "created"),
    textColumn("last_modified", "lastModified"),
  ],
  key: "account_id",
  name: "linkedin_accounts",
  relation: ACCOUNTS,
} as const satisfies CurrentStateView;

/**
 * One current-state view over a LinkedIn list stream.
 *
 * The `campaigns` and `accounts` streams are full refreshes appended into
 * Direct Load, so their tables hold one copy of the list per sync run. The
 * view keeps, for each id, the row of the latest committed extract: the same
 * row the campaign branch of `ads_campaign_daily` joins. An id a later run no
 * longer returns keeps its last committed row, so historical performance
 * still finds its name.
 */
const currentStateViewSql = (
  view: CurrentStateView,
  { controlSchema, reportingSchema, schema }: ReportingRenderTarget
) => {
  const record = "record";
  const lineage = [
    column("source_table", "text", () => `'${schema}.${view.relation}'::text`),
    column(
      "source_generation_id",
      "text",
      (value) => `${value} ->> '_airbyte_generation_id'`
    ),
    column(
      "extracted_at",
      "timestamptz",
      (value) => `NULLIF(${value} ->> '_airbyte_extracted_at', '')::timestamptz`
    ),
    column(
      "raw_record_id",
      "text",
      (value) => `${value} ->> '_airbyte_raw_id'`
    ),
  ];
  const columns = [
    column("platform", "text", () => `'${PROVIDER}'::text`),
    ...view.columns,
    ...lineage,
  ];
  return `DO $$
BEGIN
  IF to_regclass('${schema}.${view.relation}') IS NOT NULL THEN
    EXECUTE $view$
      CREATE OR REPLACE VIEW ${reportingSchema}.${view.name} AS
      SELECT DISTINCT ON (${view.key})
        ${columns.map(({ name }) => name).join(",\n        ")}
      FROM (
        SELECT
          ${columns.map((entry) => `${entry.value(record)} AS ${entry.name}`).join(",\n          ")}
        FROM (
          SELECT to_jsonb(r) AS ${record} FROM ${schema}.${view.relation} AS r
        ) AS ${view.relation}_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, record)}
      ) AS committed_rows
      ORDER BY ${view.key}, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    $view$;
  ELSE
    EXECUTE $view$
      CREATE OR REPLACE VIEW ${reportingSchema}.${view.name} AS
      SELECT
        ${columns.map((entry) => `NULL::${entry.type} AS ${entry.name}`).join(",\n        ")}
      WHERE false
    $view$;
  END IF;
END $$;`;
};

/** `linkedin_campaigns`: one row per campaign, its latest committed state. */
export const linkedinCampaignsView = {
  dropPosition: 5,
  key: [CAMPAIGN_VIEW.key],
  name: CAMPAIGN_VIEW.name,
  profile: "linkedin_ads_default",
  render: (target) => currentStateViewSql(CAMPAIGN_VIEW, target),
  sources: { optional: [], required: [CAMPAIGN_VIEW.relation] },
  usesActionHelpers: false,
} as const satisfies ProviderReportingView;

/** `linkedin_accounts`: one row per ad account, its latest committed state. */
export const linkedinAccountsView = {
  dropPosition: 6,
  key: [ACCOUNT_VIEW.key],
  name: ACCOUNT_VIEW.name,
  profile: "linkedin_ads_default",
  render: (target) => currentStateViewSql(ACCOUNT_VIEW, target),
  sources: { optional: [], required: [ACCOUNT_VIEW.relation] },
  usesActionHelpers: false,
} as const satisfies ProviderReportingView;

export const linkedinAdsReportingSql = {
  adContext,
  adDaily,
  campaignDaily: {
    dedupedCte: "linkedin_deduped",
    profile: PROFILE,
    renderCtes: ({ controlSchema, schema }) => `linkedin_rows AS (
      %s
    ),
    linkedin_analytics AS (
      ${relationRows(ANALYTICS, "row")}
    ),
    linkedin_campaigns AS (
      SELECT DISTINCT ON (campaign_id)
        campaign_id,
        regexp_replace(account_urn, '^urn:li:sponsoredAccount:', '') AS account_id,
        campaign_name,
        campaign_status
      FROM (
        SELECT
          campaign ->> 'id' AS campaign_id,
          campaign ->> 'account' AS account_urn,
          campaign ->> 'name' AS campaign_name,
          campaign ->> 'status' AS campaign_status,
          NULLIF(campaign ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          campaign ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(CAMPAIGNS, "campaign")}
        ) AS campaign_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "campaign")}
      ) AS committed_campaigns
      ORDER BY campaign_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    linkedin_accounts AS (
      SELECT DISTINCT ON (account_id)
        account_id,
        account_name,
        currency_code
      FROM (
        SELECT
          account ->> 'id' AS account_id,
          account ->> 'name' AS account_name,
          account ->> 'currency' AS currency_code,
          NULLIF(account ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
          account ->> '_airbyte_raw_id' AS raw_record_id
        FROM (
          ${relationRows(ACCOUNTS, "account")}
        ) AS account_rows
        WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema, "account")}
      ) AS committed_accounts
      ORDER BY account_id, extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
    ),
    linkedin_normalized AS (
      SELECT
        'linkedin_ads'::text AS platform,
        linkedin_campaigns.account_id,
        linkedin_accounts.account_name,
        (${text("start_date")})::date AS date_day,
        ${text("sponsoredCampaign")} AS campaign_id,
        linkedin_campaigns.campaign_name,
        linkedin_campaigns.campaign_status,
        ${numeric("impressions")} AS impressions,
        ${numeric("clicks")} AS clicks,
        ${numeric("costInLocalCurrency")} AS spend,
        ${conversions()} AS conversions,
        ${numeric("conversionValueInLocalCurrency")} AS conversions_value,
        linkedin_accounts.currency_code,
        '${schema}.${ANALYTICS}'::text AS source_table,
        row ->> '_airbyte_generation_id' AS source_generation_id,
        NULLIF(row ->> '_airbyte_extracted_at', '')::timestamptz AS extracted_at,
        row ->> '_airbyte_raw_id' AS raw_record_id
      FROM linkedin_analytics
      LEFT JOIN linkedin_campaigns
        ON linkedin_campaigns.campaign_id = ${text("sponsoredCampaign")}
      LEFT JOIN linkedin_accounts
        ON linkedin_accounts.account_id = linkedin_campaigns.account_id
      WHERE ${committedGenerationPredicate(controlSchema, PROVIDER, schema)}
    ),
    linkedin_deduped AS (
      SELECT
        platform,
        account_id,
        account_name,
        date_day,
        campaign_id,
        campaign_name,
        campaign_status,
        impressions,
        clicks,
        spend,
        conversions,
        conversions_value,
        currency_code,
        source_table,
        source_generation_id,
        extracted_at,
        raw_record_id
      FROM (
        SELECT
          linkedin_normalized.*,
          row_number() OVER (
            PARTITION BY campaign_id, date_day
            ORDER BY extracted_at DESC NULLS LAST, raw_record_id DESC NULLS LAST
          ) AS row_rank
        FROM linkedin_normalized
      ) AS ranked_linkedin
      WHERE row_rank = 1
    )`,
    renderGuard: (
      schema
    ) => `  IF to_regclass('${schema}.${ANALYTICS}') IS NOT NULL THEN
    linkedin_rows_sql := '${taggedRows(schema, ANALYTICS, "l")}';
${sources.optional
  .map(
    (relation) => `    IF to_regclass('${schema}.${relation}') IS NOT NULL THEN
      linkedin_rows_sql := linkedin_rows_sql || ' UNION ALL ${taggedRows(schema, relation, relation.charAt(0))}';
    END IF;`
  )
  .join("\n")}
  END IF;`,
    rowsVariable: "linkedin_rows_sql",
    sources,
  },
  connectionProfiles: {
    linkedin_ads_default: {
      schemaToken: "linkedin_ads",
      singleDeploymentSchema: "airbyte_linkedin_ads",
    },
  },
  provider: PROVIDER,
  views: [linkedinCampaignsView, linkedinAccountsView],
} as const satisfies ReportingSqlProvider;
