/**
 * The non-secret half of a source configuration.
 *
 * A template is what custody places credentials into, so the one rule that
 * matters is that it carries no credential itself. The other rule is that it
 * reads the account coordinate from the control row rather than inventing one.
 */
import { describe, expect, it } from "vitest";

import {
  sourceCredentialRole,
  TENANT_SOURCE_CREDENTIAL_ROLES,
} from "./credentials.js";
import type { SourceIdentity } from "./provider-contract.js";
import {
  accessTokenSourceConfigForProvider,
  tenantSourceTemplateForProvider,
} from "./providers.js";

const START_DATE = "2026-08-01";

const readPath = (config: unknown, path: readonly string[]): unknown => {
  let cursor: unknown = config;
  for (const key of path) {
    if (typeof cursor !== "object" || cursor === null) {
      return;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
};

const identities: Record<
  "google_ads" | "google_search_console" | "meta_ads",
  SourceIdentity
> = {
  google_ads: { customer_id: "1234567890", login_customer_id: "9876543210" },
  google_search_console: { site_urls: ["sc-domain:example.invalid"] },
  meta_ads: { account_ids: ["1111111111"] },
};

describe(tenantSourceTemplateForProvider, () => {
  it.each(Object.keys(identities) as (keyof typeof identities)[])(
    "leaves every %s credential path empty",
    (provider) => {
      const template = tenantSourceTemplateForProvider(provider, {
        identity: identities[provider],
        startDate: START_DATE,
      });

      // The seam refuses a template that already carries material at a
      // credential path, so a template that filled one would fail every run.
      for (const role of TENANT_SOURCE_CREDENTIAL_ROLES[provider]) {
        const path = sourceCredentialRole(provider, role)?.placement;
        expect(path).toBeDefined();
        expect(readPath(template, path ?? [])).toBeUndefined();
      }
    }
  );

  it("reads the Google Ads account coordinate out of the control row", () => {
    const template = tenantSourceTemplateForProvider("google_ads", {
      identity: identities.google_ads,
      startDate: START_DATE,
    });

    expect(template.customer_id).toBe("1234567890");
    expect(template.login_customer_id).toBe("9876543210");
    expect(template.start_date).toBe(START_DATE);
  });

  it("omits the Google Ads manager account when the row carries none", () => {
    const template = tenantSourceTemplateForProvider("google_ads", {
      identity: { customer_id: "1234567890", login_customer_id: null },
      startDate: START_DATE,
    });

    expect(template).not.toHaveProperty("login_customer_id");
  });

  it("refuses a Google Ads row with no customer id", () => {
    expect(() =>
      tenantSourceTemplateForProvider("google_ads", {
        identity: { customer_id: null },
        startDate: START_DATE,
      })
    ).toThrow(/states a customer_id/u);
  });

  it("refuses a Google Search Console row with no site", () => {
    expect(() =>
      tenantSourceTemplateForProvider("google_search_console", {
        identity: { site_urls: [] },
        startDate: START_DATE,
      })
    ).toThrow(/at least one site_url/u);
  });

  it("refuses a Meta Ads row with no account", () => {
    expect(() =>
      tenantSourceTemplateForProvider("meta_ads", {
        identity: { account_ids: [] },
        startDate: START_DATE,
      })
    ).toThrow(/at least one account_id/u);
  });

  it("ships the package-owned Google Ads custom queries", () => {
    const template = tenantSourceTemplateForProvider("google_ads", {
      identity: identities.google_ads,
      startDate: START_DATE,
    });

    // Without the queries the source produces no rows at all, so the template
    // states them rather than expecting a stored config to carry them.
    expect(template.custom_queries_array).toStrictEqual([
      {
        query: expect.stringContaining("FROM campaign\n") as string,
        table_name: "campaign_daily_performance",
      },
      {
        query: expect.stringContaining("FROM ad_group\n") as string,
        table_name: "ad_group_daily_performance",
      },
      {
        query: expect.stringContaining("FROM ad_group_ad\n") as string,
        table_name: "ad_daily_performance",
      },
      {
        query: expect.stringContaining("FROM keyword_view\n") as string,
        table_name: "keyword_daily_performance",
      },
      {
        query: expect.stringContaining("FROM search_term_view\n") as string,
        table_name: "search_term_daily_performance",
      },
      {
        query: expect.stringMatching(/FROM ad_group_ad$/u) as string,
        table_name: "ads",
      },
    ]);
  });

  it.each(["google_search_console", "meta_ads"] as const)(
    "gives %s the same shape as its access-token builder, minus the token",
    (provider) => {
      // One shape, two callers. A drift here would mean a custody-resolved run
      // and an access-token run sent the same source two different configs.
      const template = tenantSourceTemplateForProvider(provider, {
        identity: identities[provider],
        startDate: START_DATE,
      });
      const accountIds = (
        provider === "google_search_console"
          ? identities.google_search_console.site_urls
          : identities.meta_ads.account_ids
      ) as readonly string[];
      const withToken = accessTokenSourceConfigForProvider(provider, {
        accessToken: "a-token",
        accountIds,
        startDate: START_DATE,
      });
      const path = sourceCredentialRole(
        provider,
        TENANT_SOURCE_CREDENTIAL_ROLES[provider][0] ?? ""
      )?.placement as readonly string[];

      expect(readPath(withToken, path)).toBe("a-token");
      expect(stripPath(withToken, path)).toStrictEqual(template);
    }
  );
});

/** The access-token config with the token removed, for the shape comparison. */
function stripPath(config: Record<string, unknown>, path: readonly string[]) {
  const clone = structuredClone(config);
  let cursor: Record<string, unknown> = clone;
  for (const key of path.slice(0, -1)) {
    cursor = cursor[key] as Record<string, unknown>;
  }
  const leaf = path.at(-1) ?? "";
  cursor = Object.fromEntries(
    Object.entries(cursor).filter(([key]) => key !== leaf)
  );
  let parent: Record<string, unknown> = clone;
  for (const key of path.slice(0, -1)) {
    if (key === path.at(-2)) {
      parent[key] = cursor;
      break;
    }
    parent = parent[key] as Record<string, unknown>;
  }
  return path.length === 1 ? cursor : clone;
}
