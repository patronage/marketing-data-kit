/**
 * `marketing-sync report campaigns`: one campaign table across platforms, summed
 * over a window from the Reporting Contract's campaign-daily rows.
 *
 * Each campaign's days are summed into one line. Each platform gets a total
 * and the last day the deployment has committed for it. Spend is never added
 * across currencies, and a metric no row reported stays empty, never zero.
 */
import { addDays, daysBetween, isUtcDay, lastCompleteDay } from "./calendar.js";
import type { CampaignDailyReport, CampaignDailyRow } from "./reads.js";
import { compareText, EMPTY_CELL, renderTable } from "./table.js";
import type { TableColumn } from "./table.js";
import { printableJson } from "./terminal-text.js";

export interface ReportWindow {
  readonly from: string;
  readonly to: string;
}

export interface ReportWindowValues {
  readonly from?: string;
  readonly last?: string;
  readonly to?: string;
}

const DEFAULT_LAST = "7d";
const LAST_DAYS = /^(?<days>[1-9]\d*)d$/u;
/** A year of days, the most one report reads. */
const MAX_WINDOW_DAYS = 366;

const windowTooLong = (days: number) =>
  new Error(
    `The window spans ${days} days; read at most ${MAX_WINDOW_DAYS} at a time`
  );

/** Refuses a window longer than a year. */
function bounded(window: ReportWindow): ReportWindow {
  const days = daysBetween(window.from, window.to) + 1;
  if (days > MAX_WINDOW_DAYS) {
    throw windowTooLong(days);
  }
  return window;
}

/**
 * The window to read. `--last Nd` is the N complete UTC days ending
 * yesterday, and is the default at 7 days. `--from` and `--to` name an
 * inclusive window and come together. Either way it spans at most a year.
 */
export function reportWindow(
  values: ReportWindowValues,
  now: Date
): ReportWindow {
  const { from, last, to } = values;
  const namesDays = from !== undefined || to !== undefined;
  if (last !== undefined && namesDays) {
    throw new Error("Give --last, or --from with --to, not both");
  }
  if (namesDays) {
    if (from === undefined || to === undefined) {
      throw new Error("Give --from and --to together");
    }
    if (!(isUtcDay(from) && isUtcDay(to))) {
      throw new Error("--from and --to each take a day such as 2026-11-01");
    }
    if (from > to) {
      throw new Error("--from must be on or before --to");
    }
    return bounded({ from, to });
  }
  const days = LAST_DAYS.exec(last ?? DEFAULT_LAST)?.groups?.days;
  // The refusal repeats nothing: a connection string pasted here by mistake
  // must not be printed.
  if (days === undefined) {
    throw new Error("--last takes a number of days such as 7d");
  }
  // Counted before any date arithmetic, which a huge count would overflow.
  if (Number(days) > MAX_WINDOW_DAYS) {
    throw windowTooLong(Number(days));
  }
  const end = lastCompleteDay(now);
  return { from: addDays(end, 1 - Number(days)), to: end };
}

interface Metrics {
  clicks: number | null;
  conversions: number | null;
  impressions: number | null;
}

/** One campaign as `--json` prints it: its days summed. */
interface CampaignSummary extends Metrics {
  accountId: string | null;
  accountName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  currency: string | null;
  spend: number | null;
}

interface SpendTotal {
  amount: number;
  currency: string | null;
}

/** One platform as `--json` prints it. */
interface PlatformSummary {
  campaigns: CampaignSummary[];
  committedThrough: string | null;
  platform: string;
  total: Metrics & { campaigns: number; spend: SpendTotal[] };
}

// Six places hold a micro-unit amount and drop float noise from a sum.
const SUM_SCALE = 1_000_000;

const round = (value: number) => Math.round(value * SUM_SCALE) / SUM_SCALE;

/** Adds two metrics; a sum stays `null` until some row reports a value. */
const add = (sum: number | null, value: number | null) =>
  value === null ? sum : round((sum ?? 0) + value);

const sumMetrics = (target: Metrics, source: Metrics) => {
  target.clicks = add(target.clicks, source.clicks);
  target.conversions = add(target.conversions, source.conversions);
  target.impressions = add(target.impressions, source.impressions);
};

/** A campaign is one account's campaign in one currency. */
const campaignKey = ({
  accountId,
  campaignId,
  currency,
}: Pick<CampaignSummary, "accountId" | "campaignId" | "currency">) =>
  JSON.stringify([accountId, campaignId, currency]);

const label = (name: string | null, id: string | null) =>
  name ?? id ?? EMPTY_CELL;

const byAccountThenCampaign = (left: CampaignSummary, right: CampaignSummary) =>
  compareText(
    label(left.accountName, left.accountId),
    label(right.accountName, right.accountId)
  ) ||
  compareText(
    label(left.campaignName, left.campaignId),
    label(right.campaignName, right.campaignId)
  ) ||
  compareText(campaignKey(left), campaignKey(right));

function summarizeCampaigns(
  rows: readonly CampaignDailyRow[]
): CampaignSummary[] {
  const campaigns = new Map<string, CampaignSummary>();
  for (const row of rows) {
    const key = campaignKey(row);
    const campaign = campaigns.get(key) ?? {
      accountId: row.accountId,
      accountName: row.accountName,
      campaignId: row.campaignId,
      campaignName: row.campaignName,
      clicks: null,
      conversions: null,
      currency: row.currency,
      impressions: null,
      spend: null,
    };
    sumMetrics(campaign, row);
    campaign.spend = add(campaign.spend, row.spend);
    campaigns.set(key, campaign);
  }
  return [...campaigns.values()].toSorted(byAccountThenCampaign);
}

function platformTotal(
  campaigns: readonly CampaignSummary[]
): PlatformSummary["total"] {
  const total: Metrics = { clicks: null, conversions: null, impressions: null };
  const spend = new Map<string | null, number>();
  for (const campaign of campaigns) {
    sumMetrics(total, campaign);
    if (campaign.spend !== null) {
      spend.set(
        campaign.currency,
        round((spend.get(campaign.currency) ?? 0) + campaign.spend)
      );
    }
  }
  return {
    campaigns: campaigns.length,
    clicks: total.clicks,
    conversions: total.conversions,
    impressions: total.impressions,
    spend: [...spend]
      .map(([currency, amount]) => ({ amount, currency }))
      .toSorted((left, right) =>
        compareText(left.currency ?? "", right.currency ?? "")
      ),
  };
}

/** Every platform with rows or a committed-through entry, in id order. */
function summarizePlatforms(report: CampaignDailyReport): PlatformSummary[] {
  const platforms = [
    ...new Set([
      ...Object.keys(report.committedThrough),
      ...report.rows.map(({ platform }) => platform),
    ]),
  ].toSorted(compareText);
  return platforms.map((platform) => {
    const campaigns = summarizeCampaigns(
      report.rows.filter((row) => row.platform === platform)
    );
    return {
      campaigns,
      committedThrough: report.committedThrough[platform] ?? null,
      platform,
      total: platformTotal(campaigns),
    };
  });
}

/** The `--json` document: the window, then one entry per platform. */
export const reportJson = (
  report: CampaignDailyReport,
  window: ReportWindow
): string =>
  printableJson({ ...window, platforms: summarizePlatforms(report) });

const SPEND_DECIMALS = 2;

const countCell = (value: number | null) =>
  value === null ? EMPTY_CELL : String(value);

const decimalCell = (value: number | null) =>
  value === null ? EMPTY_CELL : String(Number(value.toFixed(SPEND_DECIMALS)));

const moneyCell = (amount: number, currency: string | null) =>
  [amount.toFixed(SPEND_DECIMALS), currency].filter(Boolean).join(" ");

const CAMPAIGN_COLUMNS: readonly TableColumn[] = [
  { header: "PLATFORM" },
  { header: "ACCOUNT" },
  { header: "CAMPAIGN" },
  { align: "right", header: "IMPRESSIONS" },
  { align: "right", header: "CLICKS" },
  { align: "right", header: "SPEND" },
  { align: "right", header: "CONVERSIONS" },
];

const metricCells = (metrics: Metrics, spend: string) => [
  countCell(metrics.impressions),
  countCell(metrics.clicks),
  spend,
  decimalCell(metrics.conversions),
];

const campaignCells = (platform: string, campaign: CampaignSummary) => [
  platform,
  label(campaign.accountName, campaign.accountId),
  label(campaign.campaignName, campaign.campaignId),
  ...metricCells(
    campaign,
    campaign.spend === null
      ? EMPTY_CELL
      : moneyCell(campaign.spend, campaign.currency)
  ),
];

const totalCells = ({ platform, total }: PlatformSummary) => [
  platform,
  "Total",
  total.campaigns === 1 ? "1 campaign" : `${total.campaigns} campaigns`,
  ...metricCells(
    total,
    total.spend.length === 0
      ? EMPTY_CELL
      : total.spend
          .map(({ amount, currency }) => moneyCell(amount, currency))
          .join(" + ")
  ),
];

/**
 * The human report: the window, the campaign table with each platform's
 * campaigns followed by its total, then each platform's committed-through day.
 */
export function reportTable(
  report: CampaignDailyReport,
  window: ReportWindow
): string[] {
  const heading = `Campaigns from ${window.from} to ${window.to}`;
  const platforms = summarizePlatforms(report);
  if (platforms.length === 0) {
    return [heading, "", "No campaign rows in this window"];
  }
  return [
    heading,
    "",
    ...renderTable(
      CAMPAIGN_COLUMNS,
      platforms.flatMap((platform) => [
        ...platform.campaigns.map((campaign) =>
          campaignCells(platform.platform, campaign)
        ),
        totalCells(platform),
      ])
    ),
    "",
    ...renderTable(
      [{ header: "PLATFORM" }, { header: "COMMITTED THROUGH" }],
      platforms.map(({ committedThrough, platform }) => [
        platform,
        committedThrough ?? "never",
      ])
    ),
  ];
}
