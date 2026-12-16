/**
 * LinkedIn Ads' branch of `ads_campaign_daily`, executed on a real Postgres.
 *
 * The harness applies the package's Reporting Contract unmodified and creates
 * the Direct Load tables from the catalog, with Direct Load's lower-cased
 * column names. Each case seeds its own campaign and account ids, so cases
 * share one database without reading each other's rows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startReportingDatabase } from "../../test-support/reporting-database.js";
import type {
  GenerationEvidence,
  ReportingDatabase,
  ReportingDatabaseTarget,
} from "../../test-support/reporting-database.js";

const PROFILE = "linkedin_ads_default";
const CLIENT_KEY = "tenant-alpha";
const SIBLING_KEY = "tenant-beta";
const DAY = "2026-11-01";

/** A committed extract, and a later one that must win. */
const EARLIER = "2026-11-02T10:00:00.000Z";
const LATER = "2026-11-02T12:00:00.000Z";
/** Later than every committed extract, so a leaked row would win. */
const LATEST = "2026-11-02T14:00:00.000Z";

const TARGETS: readonly (readonly [string, ReportingDatabaseTarget])[] = [
  ["single deployment", { kind: "single-deployment" }],
  [
    "shared-runtime tenant",
    { clientKey: CLIENT_KEY, kind: "tenant", profiles: [PROFILE] },
  ],
];

type Stream = "accounts" | "ad_campaign_analytics" | "campaigns";

/** Ways a generation fails to be committed, with the evidence each leaves. */
type Uncommitted = Omit<
  GenerationEvidence,
  "generationId" | "profile" | "stream"
> | null;

const UNCOMMITTED_FORMS: readonly (readonly [string, Uncommitted, boolean])[] =
  [
    ["has no ledger row", null, false],
    ["belongs to a run that did not succeed", { runStatus: "failed" }, false],
    [
      "belongs to a stream run that did not succeed",
      { streamRunStatus: "failed" },
      false,
    ],
    // Only a tenant reads the shared ledger, where another tenant's rows sit.
    ["is committed only for another tenant", { clientKey: SIBLING_KEY }, true],
  ];

/** One analytics row, under Direct Load's lower-cased column names. */
const analytics = (campaignId: string, spend: number) => ({
  clicks: 20,
  conversionvalueinlocalcurrency: 40,
  costinlocalcurrency: spend,
  end_date: DAY,
  externalwebsiteconversions: 2,
  impressions: 1000,
  oneclickleads: 3,
  sponsoredcampaign: campaignId,
  start_date: DAY,
});

const campaign = (campaignId: string, accountId: string, name: string) => ({
  account: `urn:li:sponsoredAccount:${accountId}`,
  id: Number(campaignId),
  name,
  status: "ACTIVE",
});

const account = (accountId: string, name: string) => ({
  currency: "USD",
  id: Number(accountId),
  name,
});

const harness = (target: ReportingDatabaseTarget) => {
  let database: ReportingDatabase;
  let nextGeneration = 0;
  let nextKey = 0;

  beforeAll(async () => {
    database = await startReportingDatabase(target);
  });

  afterAll(async () => {
    await database.close();
  });

  /** A fresh campaign id and account id for one case. */
  const keys = () => {
    nextKey += 1;
    return {
      accountId: String(9_000_000_000 + nextKey),
      campaignId: String(9_000_100_000 + nextKey),
    };
  };

  /** Write one row in a fresh generation and record the evidence asked for. */
  const seed = async (
    stream: Stream,
    values: Record<string, unknown>,
    row: { extractedAt: string; rawId: string },
    evidence: Uncommitted = {}
  ) => {
    nextGeneration += 1;
    const generationId = nextGeneration;
    await database.insertRows(PROFILE, stream, [
      { extractedAt: row.extractedAt, generationId, rawId: row.rawId, values },
    ]);
    if (evidence !== null) {
      await database.recordGeneration({
        ...evidence,
        generationId,
        profile: PROFILE,
        stream,
      });
    }
  };

  const campaignRows = async (campaignId: string) => {
    const { rows } = await database.query(
      `SELECT raw_record_id, account_id, account_name, campaign_name,
  campaign_status, currency_code, spend::text AS spend,
  conversions::text AS conversions, source_table
FROM ${database.reportingSchema}.ads_campaign_daily
WHERE platform = 'linkedin_ads' AND campaign_id = $1`,
      [campaignId]
    );
    return rows;
  };

  const destinationSchema = () => database.destinationSchema(PROFILE);

  /** The rows a current-state view holds for one id. */
  const listRows = async (
    view: "linkedin_accounts" | "linkedin_campaigns",
    id: string
  ) => {
    const key = view === "linkedin_campaigns" ? "campaign_id" : "account_id";
    const { rows } = await database.query(
      `SELECT * FROM ${database.reportingSchema}.${view} WHERE ${key} = $1`,
      [id]
    );
    return rows;
  };

  const readAsReportingReader = async (sql: string) => {
    const { rows } = await database.queryAsReportingReader(sql);
    return rows;
  };

  return {
    campaignRows,
    destinationSchema,
    keys,
    listRows,
    readAsReportingReader,
    seed,
  };
};

describe.each(TARGETS)(
  "LinkedIn Ads campaign rows on Postgres: %s",
  (_, target) => {
    const { campaignRows, destinationSchema, keys, seed } = harness(target);
    const uncommittedForms = UNCOMMITTED_FORMS.filter(
      (form) => !form[2] || target.kind === "tenant"
    ).map(([form, evidence]) => [form, evidence] as const);

    it("keeps the latest committed extract of a campaign day", async () => {
      const { campaignId } = keys();
      await seed("ad_campaign_analytics", analytics(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-earlier`,
      });
      await seed("ad_campaign_analytics", analytics(campaignId, 20), {
        extractedAt: LATER,
        rawId: `${campaignId}-later`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { raw_record_id: `${campaignId}-later`, spend: "20" },
      ]);
    });

    it.each(uncommittedForms)(
      "excludes an analytics row whose generation %s",
      async (_form, evidence) => {
        const { campaignId } = keys();
        await seed("ad_campaign_analytics", analytics(campaignId, 10), {
          extractedAt: EARLIER,
          rawId: `${campaignId}-committed`,
        });
        await seed(
          "ad_campaign_analytics",
          analytics(campaignId, 99),
          { extractedAt: LATEST, rawId: `${campaignId}-uncommitted` },
          evidence
        );

        await expect(campaignRows(campaignId)).resolves.toMatchObject([
          { raw_record_id: `${campaignId}-committed`, spend: "10" },
        ]);
      }
    );

    it("joins the campaign and its account, and sums conversions", async () => {
      const { accountId, campaignId } = keys();
      await seed("ad_campaign_analytics", analytics(campaignId, 45.5), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });
      await seed(
        "campaigns",
        campaign(campaignId, accountId, "Demo campaign (synthetic)"),
        { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
      );
      await seed("accounts", account(accountId, "Demo account (synthetic)"), {
        extractedAt: EARLIER,
        rawId: `${accountId}-account`,
      });

      await expect(campaignRows(campaignId)).resolves.toStrictEqual([
        {
          account_id: accountId,
          account_name: "Demo account (synthetic)",
          campaign_name: "Demo campaign (synthetic)",
          campaign_status: "ACTIVE",
          conversions: "5",
          currency_code: "USD",
          raw_record_id: `${campaignId}-analytics`,
          source_table: `${destinationSchema()}.ad_campaign_analytics`,
          spend: "45.5",
        },
      ]);
    });

    it("names a campaign and its account by their latest committed rows", async () => {
      const { accountId, campaignId } = keys();
      await seed("ad_campaign_analytics", analytics(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "Old campaign"), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-campaign-old`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "New campaign"), {
        extractedAt: LATER,
        rawId: `${campaignId}-campaign-new`,
      });
      await seed("accounts", account(accountId, "Old account"), {
        extractedAt: EARLIER,
        rawId: `${accountId}-account-old`,
      });
      await seed("accounts", account(accountId, "New account"), {
        extractedAt: LATER,
        rawId: `${accountId}-account-new`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        { account_name: "New account", campaign_name: "New campaign" },
      ]);
    });

    it.each(uncommittedForms)(
      "ignores a campaign or account row whose generation %s",
      async (_form, evidence) => {
        const { accountId, campaignId } = keys();
        await seed("ad_campaign_analytics", analytics(campaignId, 10), {
          extractedAt: EARLIER,
          rawId: `${campaignId}-analytics`,
        });
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Committed campaign"),
          { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
        );
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Leaked campaign"),
          { extractedAt: LATEST, rawId: `${campaignId}-campaign-leak` },
          evidence
        );
        await seed("accounts", account(accountId, "Committed account"), {
          extractedAt: EARLIER,
          rawId: `${accountId}-account`,
        });
        await seed(
          "accounts",
          account(accountId, "Leaked account"),
          { extractedAt: LATEST, rawId: `${accountId}-account-leak` },
          evidence
        );

        await expect(campaignRows(campaignId)).resolves.toMatchObject([
          {
            account_name: "Committed account",
            campaign_name: "Committed campaign",
          },
        ]);
      }
    );
  }
);

describe.each(TARGETS)(
  "LinkedIn Ads campaign and account lists on Postgres: %s",
  (_, target) => {
    const { campaignRows, keys, listRows, seed } = harness(target);
    const uncommittedForms = UNCOMMITTED_FORMS.filter(
      (form) => !form[2] || target.kind === "tenant"
    ).map(([form, evidence]) => [form, evidence] as const);

    it("holds one row per campaign and account however many runs synced them", async () => {
      const { accountId, campaignId } = keys();
      for (const [run, extractedAt] of [
        ["first", EARLIER],
        ["second", LATER],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- rows land in order.
        await seed(
          "campaigns",
          {
            ...campaign(campaignId, accountId, `Campaign, ${run} run`),
            campaigngroup: "urn:li:sponsoredCampaignGroup:9000000201",
            dailybudget: { amount: "25.00", currencyCode: "USD" },
            objectivetype: "WEBSITE_VISIT",
            test: false,
          },
          { extractedAt, rawId: `${campaignId}-campaign-${run}` }
        );
        // oxlint-disable-next-line no-await-in-loop -- rows land in order.
        await seed("accounts", account(accountId, `Account, ${run} run`), {
          extractedAt,
          rawId: `${accountId}-account-${run}`,
        });
      }

      await expect(
        listRows("linkedin_campaigns", campaignId)
      ).resolves.toMatchObject([
        {
          account_id: accountId,
          campaign_group_id: "9000000201",
          campaign_id: campaignId,
          campaign_name: "Campaign, second run",
          campaign_status: "ACTIVE",
          daily_budget: { amount: "25.00", currencyCode: "USD" },
          is_test: false,
          objective_type: "WEBSITE_VISIT",
          platform: "linkedin_ads",
          raw_record_id: `${campaignId}-campaign-second`,
        },
      ]);
      await expect(
        listRows("linkedin_accounts", accountId)
      ).resolves.toMatchObject([
        {
          account_id: accountId,
          account_name: "Account, second run",
          currency_code: "USD",
          platform: "linkedin_ads",
          raw_record_id: `${accountId}-account-second`,
        },
      ]);
    });

    it("names a campaign as ads_campaign_daily does", async () => {
      const { accountId, campaignId } = keys();
      await seed("ad_campaign_analytics", analytics(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "Old name"), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-campaign-old`,
      });
      await seed("campaigns", campaign(campaignId, accountId, "New name"), {
        extractedAt: LATER,
        rawId: `${campaignId}-campaign-new`,
      });

      const [daily] = await campaignRows(campaignId);
      const [listed] = await listRows("linkedin_campaigns", campaignId);
      expect(listed).toMatchObject({
        account_id: daily?.account_id,
        campaign_name: daily?.campaign_name,
        campaign_status: daily?.campaign_status,
      });
    });

    it.each(uncommittedForms)(
      "ignores a list row whose generation %s",
      async (_form, evidence) => {
        const { accountId, campaignId } = keys();
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Committed campaign"),
          { extractedAt: EARLIER, rawId: `${campaignId}-campaign` }
        );
        await seed(
          "campaigns",
          campaign(campaignId, accountId, "Leaked campaign"),
          { extractedAt: LATEST, rawId: `${campaignId}-campaign-leak` },
          evidence
        );
        await seed("accounts", account(accountId, "Committed account"), {
          extractedAt: EARLIER,
          rawId: `${accountId}-account`,
        });
        await seed(
          "accounts",
          account(accountId, "Leaked account"),
          { extractedAt: LATEST, rawId: `${accountId}-account-leak` },
          evidence
        );

        await expect(
          listRows("linkedin_campaigns", campaignId)
        ).resolves.toMatchObject([{ campaign_name: "Committed campaign" }]);
        await expect(
          listRows("linkedin_accounts", accountId)
        ).resolves.toMatchObject([{ account_name: "Committed account" }]);
      }
    );
  }
);

describe("LinkedIn Ads campaign and account lists for a tenant's reporting reader", () => {
  const { keys, readAsReportingReader, seed } = harness({
    clientKey: CLIENT_KEY,
    kind: "tenant",
    profiles: [PROFILE],
  });

  it("are readable by unqualified name, as sql_query reads them", async () => {
    const { accountId, campaignId } = keys();
    await seed("campaigns", campaign(campaignId, accountId, "Readable"), {
      extractedAt: EARLIER,
      rawId: `${campaignId}-campaign`,
    });
    await seed("accounts", account(accountId, "Readable account"), {
      extractedAt: EARLIER,
      rawId: `${accountId}-account`,
    });

    await expect(
      readAsReportingReader(
        `SELECT campaign_name FROM linkedin_campaigns WHERE campaign_id = '${campaignId}'`
      )
    ).resolves.toStrictEqual([{ campaign_name: "Readable" }]);
    await expect(
      readAsReportingReader(
        `SELECT account_name FROM linkedin_accounts WHERE account_id = '${accountId}'`
      )
    ).resolves.toStrictEqual([{ account_name: "Readable account" }]);
  });
});

describe.each(TARGETS)(
  "LinkedIn Ads campaign rows before the metadata streams sync: %s",
  (_, target) => {
    const { campaignRows, keys, listRows, seed } = harness({
      ...target,
      absentRelations: ["campaigns", "accounts"],
    });

    it("still builds both lists as empty views", async () => {
      const { accountId, campaignId } = keys();

      await expect(
        listRows("linkedin_campaigns", campaignId)
      ).resolves.toStrictEqual([]);
      await expect(
        listRows("linkedin_accounts", accountId)
      ).resolves.toStrictEqual([]);
    });

    it("still builds the view and leaves the joined columns null", async () => {
      const { campaignId } = keys();
      await seed("ad_campaign_analytics", analytics(campaignId, 10), {
        extractedAt: EARLIER,
        rawId: `${campaignId}-analytics`,
      });

      await expect(campaignRows(campaignId)).resolves.toMatchObject([
        {
          account_id: null,
          account_name: null,
          campaign_name: null,
          campaign_status: null,
          currency_code: null,
          raw_record_id: `${campaignId}-analytics`,
          spend: "10",
        },
      ]);
    });
  }
);
