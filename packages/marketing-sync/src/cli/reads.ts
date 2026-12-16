/**
 * What `marketing-sync status` and `marketing-sync report campaigns` read from a
 * single-deployment database: the control schema's connections and progress
 * functions, and the Reporting Contract's campaign view. Nothing here reads a
 * Direct Load table.
 *
 * Dates are UTC calendar days (`YYYY-MM-DD`). `committedThrough` is the last
 * fully committed day, inclusive: committed progress is an exclusive UTC
 * midnight, so progress at `2026-11-27T00:00Z` commits through `2026-11-26`.
 */
import { isAdsSyncProvider, providerModule } from "../providers.js";
import { HostedSeedRefusalError } from "./demo/hosted.js";

/** A query on the command's one read-only transaction. */
export type ReadQuery = (
  text: string,
  parameters?: readonly unknown[]
) => Promise<readonly Record<string, unknown>[]>;

/** One Sync Connection and its committed progress. */
export interface ConnectionStatus {
  readonly committedThrough: string | null;
  readonly connectionId: string;
  readonly coveredFrom: string | null;
  readonly displayName: string;
  /**
   * When the latest run that committed progress finished: a succeeded forward
   * run with a state commit, the runs `committedThrough` counts.
   */
  readonly lastCommittedRunAt: string | null;
  readonly provider: string;
  readonly state: string;
}

/** One campaign's day, as the Reporting Contract view holds it. */
export interface CampaignDailyRow {
  readonly accountId: string | null;
  readonly accountName: string | null;
  readonly campaignId: string | null;
  readonly campaignName: string | null;
  readonly clicks: number | null;
  readonly conversions: number | null;
  readonly currency: string | null;
  readonly date: string;
  readonly impressions: number | null;
  readonly platform: string;
  readonly spend: number | null;
}

export interface CampaignDailyReport {
  /** The last committed day per platform. `null` when nothing is committed. */
  readonly committedThrough: Readonly<Record<string, string | null>>;
  readonly rows: readonly CampaignDailyRow[];
}

const CAMPAIGN_DAILY_VIEW = "ads_sync_reporting.ads_campaign_daily";
/**
 * The most rows one report reads. A larger window is refused, never
 * truncated, so a report total is never silently short.
 */
const MAX_CAMPAIGN_DAILY_ROWS = 50_000;
const DAY_MS = 86_400_000;

/**
 * Refuses a database that is not a single-deployment Ads Sync database. Its
 * campaign view is the Reporting Contract's mark.
 */
export async function assertSingleDeployment(query: ReadQuery) {
  const [row] = await query(
    `SELECT to_regclass('${CAMPAIGN_DAILY_VIEW}') IS NOT NULL AS present`
  );
  if (row?.present !== true) {
    throw new HostedSeedRefusalError(
      `The database has no ${CAMPAIGN_DAILY_VIEW} view; marketing-sync reads a single-deployment Marketing Sync database, with the Reporting Contract views and the ads_sync control schema`
    );
  }
}

const isoOrNull = (value: unknown) =>
  value === null || value === undefined
    ? null
    : new Date(value as Date | string).toISOString();

const dayOrNull = (value: unknown) => isoOrNull(value)?.slice(0, 10) ?? null;

/** Committed progress is an exclusive midnight; the day before is the last committed. */
const lastCommittedDay = (value: unknown) =>
  value === null || value === undefined
    ? null
    : new Date(new Date(value as Date | string).getTime() - DAY_MS)
        .toISOString()
        .slice(0, 10);

const textOrNull = (value: unknown) =>
  value === null || value === undefined ? null : String(value);

/** Postgres `numeric` arrives as a string. */
const metric = (value: unknown) =>
  value === null || value === undefined ? null : Number(value);

/** Every Sync Connection, by id, with its committed progress. */
export async function readStatus(
  query: ReadQuery
): Promise<ConnectionStatus[]> {
  const rows = await query(`SELECT
  c.id, c.provider, c.display_name, c.status,
  ads_sync.committed_through(c.id) AS committed_through,
  ads_sync.covered_from(c.id) AS covered_from,
  (
    SELECT max(run.finished_at)
    FROM ads_sync.sync_runs AS run
    WHERE run.connection_id = c.id
      AND run.status = 'succeeded'
      AND run.backfill_plan_id IS NULL
      AND run.trigger_type NOT IN ('attended_backfill', 'backfill')
      AND EXISTS (
        SELECT 1
        FROM ads_sync.sync_state_commits AS state_commit
        WHERE state_commit.run_id = run.id
      )
  ) AS committed_at
FROM ads_sync.sync_connections AS c
ORDER BY c.id`);
  return rows.map((row) => ({
    committedThrough: lastCommittedDay(row.committed_through),
    connectionId: String(row.id),
    coveredFrom: dayOrNull(row.covered_from),
    displayName: String(row.display_name),
    lastCommittedRunAt: isoOrNull(row.committed_at),
    provider: String(row.provider),
    state: String(row.status),
  }));
}

/** Whether a provider's report feeds the campaign view. */
const feedsCampaignDaily = (provider: string) =>
  isAdsSyncProvider(provider) &&
  providerModule(provider).reportingViews.includes(CAMPAIGN_DAILY_VIEW);

/** The earlier of two days, where `null` (nothing committed) is earliest. */
function earliestDay(left: string | null, right: string | null) {
  if (left === null || right === null) {
    return null;
  }
  return left < right ? left : right;
}

/**
 * The last committed day per platform that feeds the campaign view: one this
 * package's registry says does, or one with rows in the window, which a
 * newer deployment's source can be. When one platform has several
 * connections, the report is only whole through the one that lags most.
 */
function committedThroughByPlatform(
  connections: readonly ConnectionStatus[],
  rows: readonly CampaignDailyRow[],
  platform: string | undefined
) {
  const reported = new Set(rows.map((row) => row.platform));
  const committed: Record<string, string | null> = {};
  for (const { committedThrough, provider } of connections) {
    if (
      (platform !== undefined && provider !== platform) ||
      !(feedsCampaignDaily(provider) || reported.has(provider))
    ) {
      continue;
    }
    const previous = committed[provider];
    committed[provider] =
      previous === undefined
        ? committedThrough
        : earliestDay(previous, committedThrough);
  }
  return committed;
}

/**
 * The campaign view's rows in an inclusive window, and each platform's
 * committed-through day. Both reads run on the caller's one transaction, so
 * they describe the same snapshot.
 */
export async function readCampaignDaily(
  query: ReadQuery,
  window: { from: string; platform?: string; to: string }
): Promise<CampaignDailyReport> {
  const rows = await query(
    `SELECT
  date_day::text AS date_day, platform, account_id, account_name,
  campaign_id, campaign_name, currency_code,
  spend, clicks, impressions, conversions
FROM ${CAMPAIGN_DAILY_VIEW}
WHERE date_day >= $1::date
  AND date_day <= $2::date
  AND ($3::text IS NULL OR platform = $3::text)
ORDER BY date_day, platform, account_id, campaign_id
LIMIT $4`,
    [
      window.from,
      window.to,
      window.platform ?? null,
      MAX_CAMPAIGN_DAILY_ROWS + 1,
    ]
  );
  if (rows.length > MAX_CAMPAIGN_DAILY_ROWS) {
    throw new HostedSeedRefusalError(
      `The window holds more than ${MAX_CAMPAIGN_DAILY_ROWS} campaign rows; read a shorter window, or one platform with --platform`
    );
  }
  const campaignRows = rows.map((row): CampaignDailyRow => ({
    accountId: textOrNull(row.account_id),
    accountName: textOrNull(row.account_name),
    campaignId: textOrNull(row.campaign_id),
    campaignName: textOrNull(row.campaign_name),
    clicks: metric(row.clicks),
    conversions: metric(row.conversions),
    currency: textOrNull(row.currency_code),
    date: String(row.date_day),
    impressions: metric(row.impressions),
    platform: String(row.platform),
    spend: metric(row.spend),
  }));
  return {
    committedThrough: committedThroughByPlatform(
      await readStatus(query),
      campaignRows,
      window.platform
    ),
    rows: campaignRows,
  };
}
