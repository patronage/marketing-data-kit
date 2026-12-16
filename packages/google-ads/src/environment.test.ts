import { describe, expect, it } from "vitest";

import {
  createGoogleAdsClientFromEnvironment,
  GoogleAdsEnvironmentError,
  resolveGoogleAdsEnvironment,
  tryCreateGoogleAdsClientFromEnvironment,
} from "./environment.js";

const complete = {
  GOOGLE_ADS_CLIENT_ID: "client-id",
  GOOGLE_ADS_CLIENT_SECRET: "client-secret",
  GOOGLE_ADS_REFRESH_TOKEN: "refresh-token",
};

describe(resolveGoogleAdsEnvironment, () => {
  it("resolves a complete environment and trims values", () => {
    const resolution = resolveGoogleAdsEnvironment({
      ...complete,
      GOOGLE_ADS_LOGIN_CUSTOMER_ID: " 1234567890 ",
    });
    expect(resolution).toStrictEqual({
      environment: {
        clientId: "client-id",
        clientSecret: "client-secret",
        loginCustomerId: "1234567890",
        refreshToken: "refresh-token",
      },
      ok: true,
    });
  });

  it("treats absent and blank required variables as missing", () => {
    const resolution = resolveGoogleAdsEnvironment({
      GOOGLE_ADS_CLIENT_ID: "client-id",
      GOOGLE_ADS_CLIENT_SECRET: "client-secret",
      GOOGLE_ADS_REFRESH_TOKEN: "  ",
    });
    expect(resolution).toStrictEqual({
      missing: ["GOOGLE_ADS_REFRESH_TOKEN"],
      ok: false,
    });
  });

  it("omits a blank optional login customer id", () => {
    const resolution = resolveGoogleAdsEnvironment({
      ...complete,
      GOOGLE_ADS_LOGIN_CUSTOMER_ID: "   ",
    });
    expect(resolution.ok).toBeTruthy();
    expect(
      resolution.ok ? resolution.environment : undefined
    ).not.toHaveProperty("loginCustomerId");
  });
});

describe(createGoogleAdsClientFromEnvironment, () => {
  it("throws an error that names every missing variable", () => {
    expect(() => createGoogleAdsClientFromEnvironment({})).toThrow(
      GoogleAdsEnvironmentError
    );
    expect(() =>
      createGoogleAdsClientFromEnvironment({
        ...complete,
        GOOGLE_ADS_CLIENT_SECRET: "",
        GOOGLE_ADS_REFRESH_TOKEN: " ",
      })
    ).toThrow(
      "Missing required environment variables: GOOGLE_ADS_CLIENT_SECRET, GOOGLE_ADS_REFRESH_TOKEN."
    );
  });

  it("builds a client from a complete environment", () => {
    expect(createGoogleAdsClientFromEnvironment(complete)).toBeDefined();
    expect(tryCreateGoogleAdsClientFromEnvironment({})).toBeUndefined();
  });
});
