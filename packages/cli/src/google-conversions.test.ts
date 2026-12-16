import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { GoogleAdsClient } from "@patronage/google-ads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { createLocalGoogleAdsClient } from "./google-client.js";
import { createGoogleCommand } from "./google.js";

type LocalGoogleAdsClient = ReturnType<typeof createLocalGoogleAdsClient>;

const search = vi.fn<GoogleAdsClient["search"]>();
const mutate = vi.fn<GoogleAdsClient["mutate"]>();

vi.mock(import("./google-client.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  createLocalGoogleAdsClient: () =>
    ({ mutate, search }) as unknown as LocalGoogleAdsClient,
}));

const ROWS_BY_QUERY: [string, Record<string, unknown>[]][] = [
  [
    "FROM conversion_action",
    [
      {
        conversionAction: {
          category: "SIGNUP",
          googleAnalytics4Settings: {
            eventName: "email_signup",
            propertyId: "123456789",
            propertyName: "Example GA4",
          },
          id: "111",
          includeInConversionsMetric: true,
          name: "Example - GA4 email_signup",
          origin: "WEBSITE",
          primaryForGoal: true,
          status: "ENABLED",
        },
        metrics: { conversionLastConversionDate: "2026-09-24" },
      },
    ],
  ],
  [
    "conversion_tracking_setting",
    [{ customer: { autoTaggingEnabled: true, id: "1234567890" } }],
  ],
  [
    "segments.conversion_action_name",
    [
      {
        campaign: { id: "333", name: "Brand" },
        metrics: { allConversions: 1, conversions: 1, conversionsValue: 10 },
        segments: {
          conversionAction: "customers/1234567890/conversionActions/111",
          conversionActionCategory: "SIGNUP",
          conversionActionName: "Example - GA4 email_signup",
        },
      },
    ],
  ],
];

function check(kind: string) {
  return { customerId: "1234567890", kind };
}

async function run(
  args: string[],
  customerId = "1234567890"
): Promise<unknown> {
  const log = vi.spyOn(console, "log").mockReturnValue();
  await createGoogleCommand().parseAsync(
    ["conversions", ...args, "--customer-id", customerId, "--json"],
    { from: "user" }
  );
  const printed = log.mock.calls.at(-1)?.[0];
  log.mockRestore();
  return JSON.parse(String(printed));
}

describe("patronage google conversions", () => {
  beforeEach(() => {
    search.mockImplementation(async ({ query }) => ({
      requestId: "req",
      rows: ROWS_BY_QUERY.find(([marker]) => query.includes(marker))?.[1] ?? [],
    }));
  });

  afterEach(() => {
    search.mockReset();
    mutate.mockReset();
  });

  it("lists conversion actions with removed and tag-snippet opt-ins", async () => {
    await expect(
      run(["list", "--include-removed", "--tag-snippets"])
    ).resolves.toStrictEqual([
      expect.objectContaining({
        includeInConversionsMetric: true,
        lastConversionDate: "2026-09-24",
        name: "Example - GA4 email_signup",
      }),
    ]);
    const query = search.mock.calls[0]?.[0].query ?? "";
    expect(query).toContain("conversion_action.tag_snippets");
    expect(query).not.toContain("WHERE");
  });

  it("reads goals, settings, per-action reports, and audits without mutating", async () => {
    await expect(run(["goals", "--campaign-id", "333"])).resolves.toStrictEqual(
      {
        campaignConfigs: [],
        campaignGoals: [],
        customConversionGoals: [],
        customerGoals: [],
      }
    );
    await expect(run(["setting"])).resolves.toMatchObject({
      ga4Properties: [{ propertyId: "123456789" }],
      productLinks: [],
      trackingSetting: { autoTaggingEnabled: true, customerId: "1234567890" },
    });
    await expect(
      run(["report", "--days", "30", "--by", "campaign"])
    ).resolves.toStrictEqual([
      expect.objectContaining({ campaignId: "333", conversions: 1 }),
    ]);
    await expect(
      run(["audit", "--days", "30", "--ad-grants"])
    ).resolves.toMatchObject({
      customerId: "1234567890",
      dateRange: { days: 30 },
      flags: expect.arrayContaining([
        expect.objectContaining({ code: "month_below_minimum_conversions" }),
      ]),
    });

    expect(search.mock.calls.length).toBeGreaterThan(0);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("checks a receipt's manual follow-ups with read-only queries", async () => {
    const receiptPath = path.join(
      mkdtempSync(path.join(tmpdir(), "follow-ups-")),
      "receipts.json"
    );
    writeFileSync(
      receiptPath,
      JSON.stringify([
        {
          receipt: {
            manualFollowUps: [
              {
                blocking: false,
                id: "accept-customer-data-terms:customers/1234567890",
                title: "Accept the customer data terms",
                verify: {
                  check: check("customer-data-terms-accepted"),
                  description: "",
                },
              },
              {
                blocking: false,
                id: "turn-on-enhanced-conversions:customers/1234567890",
                title: "Turn on enhanced conversions",
                verify: { check: null, description: "" },
              },
            ],
          },
        },
      ])
    );

    await expect(
      // A hyphenated customer ID, as the Google Ads UI shows it, still matches.
      run(["follow-ups", "--receipt", receiptPath], "123-456-7890")
    ).resolves.toMatchObject([
      { status: "pending", title: "Accept the customer data terms" },
      { status: "manual", title: "Turn on enhanced conversions" },
    ]);
    expect(search.mock.calls[0]?.[0].query).toContain(
      "accepted_customer_data_terms"
    );
    expect(mutate).not.toHaveBeenCalled();
  });
});
