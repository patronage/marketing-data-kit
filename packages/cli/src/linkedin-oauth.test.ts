import { describe, expect, it, vi } from "vitest";

import {
  buildLinkedInAuthorizationUrl,
  exchangeLinkedInAuthorizationCode,
} from "./linkedin-oauth.js";

describe("LinkedIn local OAuth", () => {
  it("defaults to Advertising-only scopes", () => {
    const url = new URL(
      buildLinkedInAuthorizationUrl({
        clientId: "client",
        redirectUri: "http://localhost:3001/oauth/callback",
        state: "state",
      })
    );
    expect(url.searchParams.get("state")).toBe("state");
    const scopes = url.searchParams.get("scope")?.split(" ");
    expect(scopes).toContain("rw_ads");
    expect(scopes).not.toContain("r_marketing_leadgen_automation");
    expect(scopes).not.toContain("rw_conversions");
    expect(scopes).not.toContain("r_lead_gen_forms");
    expect(scopes).not.toContain("w_lead_gen_forms");
  });

  it("adds Lead Sync and Conversions scopes only through explicit capability presets", () => {
    const url = new URL(
      buildLinkedInAuthorizationUrl({
        capabilities: ["advertising", "lead-sync", "conversions"],
        clientId: "client",
        redirectUri: "http://localhost:3001/oauth/callback",
        state: "state",
      })
    );
    const scopes = url.searchParams.get("scope")?.split(" ") ?? [];
    expect(scopes).toContain("r_marketing_leadgen_automation");
    expect(scopes).toContain("r_events");
    expect(scopes).toContain("rw_conversions");
    expect(scopes.filter((scope) => scope === "r_ads")).toHaveLength(1);
    expect(scopes).not.toContain("r_lead_gen_forms");
    expect(scopes).not.toContain("w_lead_gen_forms");
  });

  it("exchanges a callback code without exposing OAuth in the connector package", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ access_token: "token", expires_in: 3600 })
      );
    await expect(
      exchangeLinkedInAuthorizationCode({
        clientId: "client",
        clientSecret: "secret",
        code: "code",
        fetch: fetchMock,
        redirectUri: "http://localhost/callback",
      })
    ).resolves.toMatchObject({ access_token: "token" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
