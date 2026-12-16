/**
 * The naming rule of ADR 0070 decision 7, held to the decision's own table.
 * The three live names match today's deployments; LinkedIn's class is
 * spelled by the rule, not by the spike.
 */
import { describe, expect, it } from "vitest";

import { providerCloudflareNames } from "./provider-names.js";

describe(providerCloudflareNames, () => {
  it.each([
    [
      "google_ads",
      "AirbyteGoogleAdsSourceContainer",
      "AIRBYTE_GOOGLE_ADS_SOURCE",
      "airbyte-google-ads-source-container.ts",
    ],
    [
      "google_search_console",
      "AirbyteGoogleSearchConsoleSourceContainer",
      "AIRBYTE_GOOGLE_SEARCH_CONSOLE_SOURCE",
      "airbyte-google-search-console-source-container.ts",
    ],
    [
      "meta_ads",
      "AirbyteMetaAdsSourceContainer",
      "AIRBYTE_META_ADS_SOURCE",
      "airbyte-meta-ads-source-container.ts",
    ],
    [
      "linkedin_ads",
      "AirbyteLinkedinAdsSourceContainer",
      "AIRBYTE_LINKEDIN_ADS_SOURCE",
      "airbyte-linkedin-ads-source-container.ts",
    ],
    [
      "microsoft_ads",
      "AirbyteMicrosoftAdsSourceContainer",
      "AIRBYTE_MICROSOFT_ADS_SOURCE",
      "airbyte-microsoft-ads-source-container.ts",
    ],
  ])(
    "%s derives its class, binding and class file",
    (id, containerClassName, bindingName, containerClassFile) => {
      expect(providerCloudflareNames(id)).toStrictEqual({
        bindingName,
        containerClassFile,
        containerClassName,
      });
    }
  );

  it("leaves the rest of each segment unchanged", () => {
    expect(providerCloudflareNames("ab_cDe").containerClassName).toBe(
      "AirbyteAbCDeSourceContainer"
    );
  });
});
