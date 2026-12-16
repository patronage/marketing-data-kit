import { readFileSync } from "node:fs";

import { getConversionsByAction } from "@patronage/google-ads/reports";
import {
  getCampaignConversionGoals,
  getConversionActions,
  getConversionGoalCampaignConfigs,
  getConversionTrackingAudit,
  getConversionTrackingSetting,
  getCustomConversionGoals,
  getCustomerConversionGoals,
  getProductLinks,
  summarizeGa4Properties,
} from "@patronage/google-ads/workflows/conversion-goals";
import type { ConversionActionStatus } from "@patronage/google-ads/workflows/conversion-goals";
import { verifyManualFollowUp } from "@patronage/google-ads/workflows/validate-search-optimization";
import type { ManualFollowUp } from "@patronage/google-ads/workflows/validate-search-optimization";
import { Option } from "commander";
import type { Command } from "commander";

import { createLocalGoogleAdsClient } from "./google-client.js";
import { dates, output } from "./google-extra.js";

const CONVERSION_ACTION_STATUSES: ConversionActionStatus[] = [
  "ENABLED",
  "HIDDEN",
  "REMOVED",
];

/**
 * Manual follow-ups from a publisher receipt artifact, or from every receipt
 * in a publisher `receipts.json` (#2259).
 */
function receiptFollowUps(value: unknown): ManualFollowUp[] {
  const receipts = Array.isArray(value)
    ? value.map((entry) => (entry as { receipt?: unknown }).receipt ?? entry)
    : [value];
  return receipts.flatMap((receipt) => {
    const followUps = (receipt as { manualFollowUps?: unknown })
      ?.manualFollowUps;
    return Array.isArray(followUps) ? (followUps as ManualFollowUp[]) : [];
  });
}

/**
 * Read-only conversion tracking commands. Each action is a thin wrapper over
 * `@patronage/google-ads` getters; none of them calls mutate.
 */
export function addGoogleConversionCommands(google: Command): void {
  const conversions = google
    .command("conversions")
    .description("Read Google Ads conversion tracking (read only)");

  conversions
    .command("list")
    .description("List conversion actions with goal, value, and GA4 settings")
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .addOption(
      new Option("--status <status>", "Only this status").choices(
        CONVERSION_ACTION_STATUSES
      )
    )
    .option("--include-removed", "Include REMOVED actions", false)
    .option("--tag-snippets", "Include site tag snippets", false)
    .option("--json", "JSON output", false)
    .option("--format <type>", "table, json, or csv", "table")
    .option("-o, --output <path>", "Write output file")
    .action(async (options) =>
      output(
        await getConversionActions(createLocalGoogleAdsClient(), {
          customerId: options.customerId,
          includeRemoved: options.includeRemoved === true,
          includeTagSnippets: options.tagSnippets === true,
          status: options.status,
        }),
        options
      )
    );

  conversions
    .command("goals")
    .description(
      "Customer and campaign goals, campaign goal config, and custom goals"
    )
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .option("--campaign-id <id>", "Limit campaign goals and config")
    .option("--json", "JSON output", false)
    .option("-o, --output <path>", "Write output file")
    .action(async (options) => {
      const client = createLocalGoogleAdsClient();
      const read = { customerId: options.customerId };
      const campaignRead = { ...read, campaignId: options.campaignId };
      const [customerGoals, campaignGoals, campaignConfigs, customGoals] =
        await Promise.all([
          getCustomerConversionGoals(client, read),
          getCampaignConversionGoals(client, campaignRead),
          getConversionGoalCampaignConfigs(client, campaignRead),
          getCustomConversionGoals(client, read),
        ]);
      output(
        {
          campaignConfigs,
          campaignGoals,
          customConversionGoals: customGoals,
          customerGoals,
        },
        options
      );
    });

  conversions
    .command("setting")
    .description("Tracking setting, product links, and derived GA4 properties")
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .option("--json", "JSON output", false)
    .option("-o, --output <path>", "Write output file")
    .action(async (options) => {
      const client = createLocalGoogleAdsClient();
      const read = { customerId: options.customerId };
      const [trackingSetting, productLinks, conversionActions] =
        await Promise.all([
          getConversionTrackingSetting(client, read),
          getProductLinks(client, read),
          getConversionActions(client, read),
        ]);
      output(
        {
          ga4Properties: summarizeGa4Properties(conversionActions),
          productLinks,
          trackingSetting,
        },
        options
      );
    });

  conversions
    .command("follow-ups")
    .description(
      "Check a publisher receipt's manual follow-ups with read-only queries"
    )
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .requiredOption(
      "--receipt <path>",
      "Publisher receipt JSON, or the run's receipts.json"
    )
    .option("--json", "JSON output", false)
    .option("--format <type>", "table, json, or csv", "table")
    .option("-o, --output <path>", "Write output file")
    .action(async (options) => {
      const customerId = String(options.customerId).replaceAll("-", "");
      const followUps = receiptFollowUps(
        JSON.parse(readFileSync(options.receipt, "utf-8"))
      );
      const foreign = followUps.find(
        ({ verify }) => verify.check && verify.check.customerId !== customerId
      );
      if (foreign) {
        throw new Error(
          `Follow-up ${foreign.id} checks another customer than --customer-id.`
        );
      }
      const client = createLocalGoogleAdsClient();
      const results = await Promise.all(
        followUps.map(async (followUp) => {
          const result = await verifyManualFollowUp(client, followUp);
          return {
            blocking: followUp.blocking,
            id: result.id,
            observed: result.observed,
            requestId: result.requestId,
            status: result.status,
            title: followUp.title,
          };
        })
      );
      output(results, options);
    });

  conversions
    .command("report")
    .description("Conversions segmented by conversion action")
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .option("-d, --days <number>", "Lookback days (7, 14, or 30)", "30")
    .option("--since <date>", "Start date (YYYY-MM-DD)")
    .option("--until <date>", "End date (YYYY-MM-DD)")
    .addOption(
      new Option("--by <level>", "Segment level").choices([
        "account",
        "campaign",
      ])
    )
    .option("--campaign-id <id>", "Limit to one campaign")
    .option("--json", "JSON output", false)
    .option("--format <type>", "table, json, or csv", "table")
    .option("-o, --output <path>", "Write output file")
    .action(async (options) =>
      output(
        await getConversionsByAction(createLocalGoogleAdsClient(), {
          campaignId: options.campaignId,
          customerId: options.customerId,
          level: options.by,
          ...dates(options),
        }),
        options
      )
    );

  conversions
    .command("audit")
    .description("Audit conversion tracking and derive policy flags")
    .requiredOption("--customer-id <id>", "Google Ads customer ID")
    .option("-d, --days <number>", "Lookback days (7, 14, or 30)", "30")
    .option("--since <date>", "Start date (YYYY-MM-DD)")
    .option("--until <date>", "End date (YYYY-MM-DD)")
    .option("--months <number>", "Completed calendar months to check", "3")
    .option("--ad-grants", "Apply Google Ad Grants policy flags", false)
    .option("--json", "JSON output", false)
    .option("-o, --output <path>", "Write output file")
    .action(async (options) =>
      output(
        await getConversionTrackingAudit(createLocalGoogleAdsClient(), {
          adGrants: options.adGrants === true,
          customerId: options.customerId,
          dateRange: dates(options),
          months: Number(options.months),
        }),
        options
      )
    );
}
