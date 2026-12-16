import { describe, expect, it, vi } from "vitest";

import { createLinkedInCommand } from "./linkedin.js";

const ACCOUNT_URN = "urn:li:sponsoredAccount:123";

/** LinkedIn for an account the developer app may not write to. */
function unlistedAccountFetch() {
  return vi.fn<typeof fetch>((input, init) => {
    const { pathname } = new URL(String(input));
    if (init?.method === "POST") {
      return Promise.resolve(
        Response.json(
          { message: "Not enough permissions", status: 403 },
          { status: 403 }
        )
      );
    }
    if (pathname === "/rest/adAccounts/123") {
      return Promise.resolve(
        Response.json({
          id: 123,
          name: "Synthetic Account",
          reference: "urn:li:organization:9",
          status: "ACTIVE",
        })
      );
    }
    if (pathname === "/rest/adAccountUsers") {
      return Promise.resolve(
        Response.json({
          elements: [
            {
              account: ACCOUNT_URN,
              role: "CAMPAIGN_MANAGER",
              user: "urn:li:person:a",
            },
          ],
        })
      );
    }
    if (pathname === "/rest/adAccounts/123/adCampaignGroups") {
      return Promise.resolve(
        Response.json({
          elements: [{ id: 5, name: "Default", status: "ACTIVE" }],
        })
      );
    }
    return Promise.resolve(
      Response.json({
        elements: [
          {
            organization: "urn:li:organization:9",
            role: "ADMINISTRATOR",
            state: "APPROVED",
          },
        ],
      })
    );
  });
}

describe("write-check commands", () => {
  it("prints what to fix and exits non-zero when the account is not ready", async () => {
    vi.stubGlobal("fetch", unlistedAccountFetch());
    let text = "";
    const stdoutWrite = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        text += String(chunk);
        return true;
      });
    const { exitCode } = process;
    try {
      await createLinkedInCommand().parseAsync(
        [
          "ads",
          "write-check",
          "--ad-account-id",
          "123",
          "--access-token",
          "token",
        ],
        { from: "user" }
      );
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = exitCode;
      stdoutWrite.mockRestore();
      vi.unstubAllGlobals();
    }

    expect(text).toContain("LinkedIn Ads: not ready to write");
    expect(text).toMatch(/FAIL\s+app_account_list/u);
    expect(text).toContain(
      "Fix: Add the ad account to the developer app's ad account list"
    );
    expect(text).toMatch(/PASS\s+organization_role/u);
  });
});
