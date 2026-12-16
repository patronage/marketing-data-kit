import { describe, expect, it, vi } from "vitest";

import {
  classifyMetaCodeModeError,
  metaCodeModeInventory,
} from "./code-mode.js";
import { createMetaAdsClient, MetaAdsApiError } from "./index.js";
import type { MetaAdsClient } from "./index.js";

// Synthetic ids and obviously fake lead answers only.
const ACCOUNT = "70001";
const PAGE = "501";

const READS = [
  "getAdPreviews",
  "getAdSetReachEstimate",
  "getAdvertiserSummary",
  "getInsights",
  "getLeads",
  "listAdAccountActivities",
  "listAdTargetingSentenceLines",
  "searchAdLibrary",
] as const;

function method(name: (typeof READS)[number]) {
  const entry = metaCodeModeInventory[name];
  if (entry === "excluded") {
    throw new Error(`${name} is excluded`);
  }
  return entry;
}

/** A client whose every method is a spy, with the given answers. */
function fakeClient(answers: Partial<Record<keyof MetaAdsClient, unknown>>) {
  const calls: { input: unknown; name: string }[] = [];
  const client = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        vi.fn<(input: unknown) => Promise<unknown>>((input) => {
          calls.push({ input, name });
          const answer = answers[name as keyof MetaAdsClient];
          if (answer instanceof Error) {
            return Promise.reject(answer);
          }
          return Promise.resolve(
            typeof answer === "function" ? answer(input) : answer
          );
        }),
    }
  ) as MetaAdsClient;
  return { calls, client };
}

async function read(
  name: (typeof READS)[number],
  client: MetaAdsClient,
  input: unknown,
  pageId: string | null = PAGE
) {
  const prepared = await method(name).prepare(
    client,
    input,
    ACCOUNT,
    pageId ?? undefined,
    { businessId: "4001" }
  );
  if ("activation" in prepared) {
    throw new Error("A read prepared an activation");
  }
  return prepared.run();
}

const refusal = async (promise: Promise<unknown>) =>
  classifyMetaCodeModeError(
    await promise.then(
      () => null,
      (error: unknown) => error
    )
  ).code;

const lead = (index: number) => ({
  ad_id: "101",
  created_time: `2026-12-0${index}T10:00:00+0000`,
  field_data: [
    { name: "email", values: [`synthetic-lead-${index}@example.test`] },
    { name: "full_name", values: [`Synthetic Lead ${index}`] },
    { name: "zip_code", values: ["00000"] },
  ],
  form_id: "601",
  id: `60100${index}`,
});

describe("Meta Code Mode typed reads", () => {
  it("tags every report and research replacement read", () => {
    for (const name of READS) {
      expect(method(name).rwClass).toBe("read");
    }
  });
});

describe("Meta Code Mode insights", () => {
  const row = {
    account_id: ACCOUNT,
    campaign_id: "103",
    campaign_name: "Spring",
    clicks: "40",
    date_start: "2026-11-01",
    date_stop: "2026-11-30",
    actions: [{ action_type: "link_click", value: "30" }],
    impressions: "1000",
    spend: "20.00",
  };
  const page = (rows: unknown[]) => ({
    limit: 5000,
    rowCount: rows.length,
    rows,
    truncated: false,
  });

  it("asks for the report's metric set and account_id, then returns numbers without account_id", async () => {
    const { calls, client } = fakeClient({ getInsights: page([row]) });
    const result = await read("getInsights", client, {
      actionAttributionWindows: ["7d_click"],
      breakdown: "age",
      level: "campaign",
      metrics: "full",
      since: "2026-11-01",
      until: "2026-11-30",
    });
    expect(calls[0]?.input).toMatchObject({
      actionAttributionWindows: ["7d_click"],
      breakdownPreset: "age",
      fields: expect.stringMatching(
        /^account_id,campaign_id,campaign_name,objective,impressions,reach,/u
      ),
      includePagination: true,
      level: "campaign",
    });
    expect(result.value).toStrictEqual({
      limit: 5000,
      rowCount: 1,
      rows: [
        {
          actions: [{ action_type: "link_click", value: 30 }],
          campaign_id: "103",
          campaign_name: "Spring",
          clicks: 40,
          date_start: "2026-11-01",
          date_stop: "2026-11-30",
          impressions: 1000,
          spend: 20,
        },
      ],
      truncated: false,
    });
  });

  it("projects full daily rows to the report's fields, dropping one Meta added", async () => {
    const daily = {
      ...row,
      date_start: "2026-11-02",
      date_stop: "2026-11-02",
      age: "25-34",
      extra_field: "unrequested",
    };
    const { client } = fakeClient({ getInsights: page([daily]) });
    const result = await read("getInsights", client, {
      breakdown: "age",
      level: "campaign",
      metrics: "full",
      since: "2026-11-01",
      time_increment: 1,
      until: "2026-11-30",
    });
    expect(result.value).toMatchObject({
      rows: [
        {
          age: "25-34",
          campaign_id: "103",
          date_start: "2026-11-02",
          date_stop: "2026-11-02",
        },
      ],
    });
    expect(
      (result.value as { rows: Record<string, unknown>[] }).rows[0]
    ).not.toHaveProperty("extra_field");
  });

  it("refuses a full row of another account", async () => {
    const { client } = fakeClient({
      getInsights: page([{ ...row, account_id: "70002" }]),
    });
    await expect(
      refusal(
        read("getInsights", client, {
          level: "campaign",
          metrics: "full",
          since: "2026-11-01",
          until: "2026-11-30",
        })
      )
    ).resolves.toBe("target_unverified");
  });

  // A range may end the day before the same day 37 months on, clamped to
  // the target month's last day.
  it.each([
    ["37 months", "2023-11-01", "2026-11-30", true],
    ["a day past 37 months", "2023-11-01", "2026-12-01", false],
    ["37 months from a 31st into February", "2023-01-31", "2026-02-27", true],
    ["a day past that, still in February", "2023-01-31", "2026-02-28", false],
    [
      "the March day month arithmetic rolls into",
      "2023-01-31",
      "2026-03-01",
      false,
    ],
    ["37 months into a leap February", "2025-01-31", "2028-02-28", true],
    ["a day past that", "2025-01-31", "2028-02-29", false],
    ["an until before since", "2026-11-02", "2026-11-01", false],
  ])("bounds the range: %s", (_label, since, until, accepted) => {
    const parsed = method("getInsights").inputSchema.safeParse({
      level: "campaign",
      since,
      until,
    });
    expect(parsed.success).toBe(accepted);
  });

  it.each([
    ["since", { since: "2026-11-1", until: "2026-11-30" }],
    ["until", { since: "2026-11-01", until: "2026-11-3" }],
    ["since", { since: "2026-02-30", until: "2026-03-01" }],
  ])(
    "refuses a malformed %s with its path, before any month arithmetic",
    (field, range) => {
      const parsed = method("getInsights").inputSchema.safeParse({
        level: "campaign",
        ...range,
      });
      expect(parsed.error?.issues.map((issue) => issue.path)).toStrictEqual([
        [field],
      ]);
    }
  );

  it("takes a breakdown or attribution windows only with full metrics", () => {
    for (const extra of [
      { breakdown: "age" },
      { actionAttributionWindows: ["7d_click"] },
    ]) {
      expect(
        method("getInsights").inputSchema.safeParse({
          ...extra,
          level: "campaign",
          since: "2026-11-01",
          until: "2026-11-30",
        }).success
      ).toBeFalsy();
    }
  });
});

describe("Meta Code Mode account activity", () => {
  it("passes the Business and bounds the page, reporting truncated", async () => {
    const activity = (index: number) => ({
      event_type: "update_campaign_run_status",
      object_id: String(index),
    });
    const { calls, client } = fakeClient({
      // The client stops at maxResults and signals the rest.
      listAdAccountActivities: (input: { onTruncated: () => void }) => {
        input.onTruncated();
        return [activity(1), activity(2)];
      },
    });
    const result = await read("listAdAccountActivities", client, { limit: 2 });
    expect(calls[0]).toStrictEqual({
      input: {
        businessId: "4001",
        category: undefined,
        maxResults: 2,
        onTruncated: expect.any(Function),
        pageSize: 2,
        since: undefined,
        until: undefined,
      },
      name: "listAdAccountActivities",
    });
    expect(result.value).toStrictEqual({
      limit: 2,
      rowCount: 2,
      rows: [activity(1), activity(2)],
      truncated: true,
    });
  });

  it("refuses more than 100 rows", () => {
    expect(
      method("listAdAccountActivities").inputSchema.safeParse({ limit: 101 })
        .success
    ).toBeFalsy();
  });
});

describe("Meta Code Mode leads", () => {
  const formPage = { id: "601", page: { id: PAGE } };
  // The client's answer: these rows, signalling more when truncated.
  const leadsPage =
    (rows: unknown[], truncated = false) =>
    (input: { onTruncated?: () => void }) => {
      if (truncated) {
        input.onTruncated?.();
      }
      return rows;
    };
  const customLead = {
    ...lead(1),
    field_data: [
      ...lead(1).field_data,
      { name: "favorite_color", values: ["synthetic-teal"] },
    ],
  };

  it("refuses a Project with no Page before any Meta call", async () => {
    const { calls, client } = fakeClient({
      getLeadFormPage: formPage,
      getLeads: leadsPage([lead(1)]),
    });
    await expect(
      refusal(
        read("getLeads", client, { fields: ["email"], formId: "601" }, null)
      )
    ).resolves.toBe("page_not_configured");
    expect(calls).toStrictEqual([]);
  });

  it.each([
    ["another Page's form", { id: "601", page: { id: "599" } }],
    ["a failed lookup", new MetaAdsApiError({ code: 100, message: "no" })],
  ])("refuses %s before reading leads", async (_label, answer) => {
    const { calls, client } = fakeClient({
      getLeadFormPage: answer,
      getLeads: leadsPage([lead(1)]),
    });
    await expect(
      refusal(read("getLeads", client, { fields: ["email"], formId: "601" }))
    ).resolves.toBe("target_unverified");
    expect(calls.map(({ name }) => name)).toStrictEqual(["getLeadFormPage"]);
  });

  it.each([
    ["no fields", { formId: "601" }],
    ["an empty list", { fields: [], formId: "601" }],
    ["a key no form can ask", { fields: ["favorite color"], formId: "601" }],
    ["a ZIP passed as a name", { fields: ["90210"], formId: "601" }],
    ["a phone passed as a name", { fields: ["+15550100"], formId: "601" }],
    [
      "an email passed as a name",
      { fields: ["a@example.test"], formId: "601" },
    ],
    ["a capitalized key", { fields: ["Email"], formId: "601" }],
    ["a repeated field", { fields: ["email", "email"], formId: "601" }],
  ])("refuses %s: there is no all-fields default", (_label, input) => {
    expect(method("getLeads").inputSchema.safeParse(input).success).toBeFalsy();
  });

  it("returns only the named answers and audits the count, never an answer", async () => {
    const { calls, client } = fakeClient({
      getLeadFormPage: formPage,
      getLeads: leadsPage([lead(1), lead(2)], true),
    });
    const result = await read("getLeads", client, {
      fields: ["email"],
      formId: "601",
      limit: 2,
    });
    // A standard key needs no question lookup, and the client stops at
    // the limit.
    expect(calls.map(({ name }) => name)).toStrictEqual([
      "getLeadFormPage",
      "getLeads",
    ]);
    expect(calls[1]?.input).toStrictEqual({
      createdAfterUnix: undefined,
      formId: "601",
      maxResults: 2,
      onTruncated: expect.any(Function),
      pageSize: 2,
    });
    expect(result.value).toStrictEqual({
      limit: 2,
      rowCount: 2,
      rows: [1, 2].map((index) => ({
        ad_id: "101",
        created_time: `2026-12-0${index}T10:00:00+0000`,
        field_data: [
          { name: "email", values: [`synthetic-lead-${index}@example.test`] },
        ],
        form_id: "601",
        id: `60100${index}`,
      })),
      truncated: true,
    });
    expect(result.audit).toStrictEqual({
      leadRowCount: 2,
      leadTruncated: true,
    });
  });

  it("replaces Meta's error text, which can echo an answer", async () => {
    const { client } = fakeClient({
      getLeadFormPage: formPage,
      getLeads: new MetaAdsApiError({
        code: 100,
        error_subcode: 33,
        error_user_msg: "synthetic-lead-1@example.test is invalid",
        fbtrace_id: "trace-leads",
        message: "Synthetic Lead 1 could not be read",
      }),
    });
    const error = await read("getLeads", client, {
      fields: ["email"],
      formId: "601",
    }).then(
      () => null,
      (error_: unknown) => error_
    );
    const classified = classifyMetaCodeModeError(error);
    expect(classified).toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: 100,
        message: "Meta refused the lead read.",
        subcode: 33,
      },
      providerRequestId: "trace-leads",
      refusedObjectId: undefined,
    });
    expect(JSON.stringify(error)).not.toContain("example.test");
    expect(String(error)).not.toContain("Synthetic Lead");
  });

  it("returns a custom question's answer when the form asks it", async () => {
    const { calls, client } = fakeClient({
      getLeadFormPage: formPage,
      getLeadFormQuestions: {
        id: "601",
        questionKeys: ["email", "favorite_color"],
      },
      getLeads: leadsPage([customLead]),
    });
    const result = await read("getLeads", client, {
      fields: ["email", "favorite_color"],
      formId: "601",
    });
    expect(calls.map(({ name }) => name)).toStrictEqual([
      "getLeadFormPage",
      "getLeadFormQuestions",
      "getLeads",
    ]);
    expect(
      (result.value as { rows: { field_data: unknown }[] }).rows[0]?.field_data
    ).toStrictEqual([
      { name: "email", values: ["synthetic-lead-1@example.test"] },
      { name: "favorite_color", values: ["synthetic-teal"] },
    ]);
  });

  it("refuses a custom key the form does not ask before reading leads", async () => {
    const { calls, client } = fakeClient({
      getLeadFormPage: formPage,
      getLeadFormQuestions: { id: "601", questionKeys: ["email"] },
      getLeads: leadsPage([customLead]),
    });
    await expect(
      refusal(
        read("getLeads", client, { fields: ["favorite_color"], formId: "601" })
      )
    ).resolves.toBe("invalid_input");
    expect(calls.map(({ name }) => name)).toStrictEqual([
      "getLeadFormPage",
      "getLeadFormQuestions",
    ]);
  });

  it("never names an unknown key a lead read is given", () => {
    const { error } = method("getLeads").inputSchema.safeParse({
      fields: ["email"],
      formId: "601",
      synthetic: true,
    });
    const message = error && method("getLeads").invalidInputMessage?.(error);
    expect(message).toBe("input: has an unsupported field");
  });

  it("names only the failing index when it refuses a custom key", async () => {
    const { client } = fakeClient({
      getLeadFormPage: formPage,
      getLeadFormQuestions: { id: "601", questionKeys: ["email"] },
      getLeads: leadsPage([customLead]),
    });
    const error = await read("getLeads", client, {
      fields: ["email", "synthetic_answer_text"],
      formId: "601",
    }).then(
      () => null,
      (error_: unknown) => error_
    );
    expect(classifyMetaCodeModeError(error).code).toBe("invalid_input");
    expect(String((error as Error).message)).toBe(
      "fields[1]: is not a standard key or a question on this form"
    );
    expect(JSON.stringify(classifyMetaCodeModeError(error))).not.toContain(
      "synthetic_answer_text"
    );
  });

  it("audits a standard name at once and a custom name only once the form confirms it", async () => {
    const audits = async (questionKeys: string[]) => {
      const facts: unknown[] = [];
      const { client } = fakeClient({
        getLeadFormPage: formPage,
        getLeadFormQuestions: { id: "601", questionKeys },
        getLeads: leadsPage([customLead]),
      });
      const prepared = await method("getLeads")
        .prepare(
          client,
          { fields: ["email", "favorite_color"], formId: "601" },
          ACCOUNT,
          PAGE,
          { audit: (fact) => facts.push(fact) }
        )
        .catch(() => null);
      return { facts, prepared: prepared !== null };
    };
    await expect(audits(["email"])).resolves.toStrictEqual({
      facts: [{ leadFields: "email" }],
      prepared: false,
    });
    await expect(audits(["email", "favorite_color"])).resolves.toStrictEqual({
      facts: [{ leadFields: "email" }, { leadFields: "email,favorite_color" }],
      prepared: true,
    });
  });

  it("refuses a custom key when the question lookup fails", async () => {
    const { calls, client } = fakeClient({
      getLeadFormPage: formPage,
      getLeadFormQuestions: new MetaAdsApiError({ code: 100, message: "no" }),
      getLeads: leadsPage([customLead]),
    });
    await expect(
      refusal(
        read("getLeads", client, { fields: ["favorite_color"], formId: "601" })
      )
    ).resolves.toBe("target_unverified");
    expect(calls.map(({ name }) => name)).not.toContain("getLeads");
  });

  it("stops at the limit when Meta offers another page, and reports truncated", async () => {
    const graphPage = (rows: unknown[], next?: string) =>
      Response.json([
        {
          body: JSON.stringify({
            data: rows,
            ...(next ? { paging: { next } } : {}),
          }),
          code: 200,
          headers: [],
        },
      ]);
    const sent: string[] = [];
    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      const [operation] = JSON.parse(
        new URLSearchParams(String(init?.body)).get("batch") ?? "[]"
      ) as { relative_url: string }[];
      sent.push(operation?.relative_url ?? "");
      return Promise.resolve(
        sent.length === 1
          ? graphPage(
              [lead(1), lead(2)],
              "https://graph.facebook.com/v27.0/601/leads?after=cursor-2"
            )
          : Response.json({ error: { code: 1, message: "page two" } })
      );
    });
    const client = createMetaAdsClient({
      accessToken: "synthetic-token",
      adAccountId: `act_${ACCOUNT}`,
      credentialTransport: "body",
      fetch: fetchMock,
      rateLimit: { maxAttempts: 1 },
    });
    let truncated = false;
    await expect(
      client.getLeads({
        formId: "601",
        maxResults: 2,
        onTruncated: () => {
          truncated = true;
        },
        pageSize: 2,
      })
    ).resolves.toHaveLength(2);
    expect(truncated).toBeTruthy();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("limit=2");
  });

  it("refuses a lead of another form", async () => {
    const { client } = fakeClient({
      getLeadFormPage: formPage,
      getLeads: leadsPage([{ ...lead(1), form_id: "602" }]),
    });
    await expect(
      refusal(read("getLeads", client, { fields: ["email"], formId: "601" }))
    ).resolves.toBe("target_unverified");
  });
});

describe("Meta Code Mode research", () => {
  const ownAd = { account_id: ACCOUNT, id: "101" };

  const targeting = ["listAdTargetingSentenceLines", { adId: "101" }] as const;
  const previews = [
    "getAdPreviews",
    { adFormat: "DESKTOP_FEED_STANDARD", adId: "101" },
  ] as const;
  const foreignAd = { ...ownAd, account_id: "70002" };
  const failedLookup = new MetaAdsApiError({ code: 100, message: "no" });

  it.each([
    [...targeting, "another account's ad", foreignAd],
    [...targeting, "a failed lookup", failedLookup],
    [...previews, "another account's ad", foreignAd],
    [...previews, "a failed lookup", failedLookup],
  ] as const)(
    "%s refuses with input %o on %s",
    async (name, input, _label, answer) => {
      const { calls, client } = fakeClient({ getAd: answer });
      await expect(refusal(read(name, client, input))).resolves.toBe(
        "target_unverified"
      );
      expect(calls.map((call) => call.name)).toStrictEqual(["getAd"]);
    }
  );

  it("reads an own ad's targeting with a bounded page", async () => {
    const line = { children: ["18 - 65+"], content: "Age:" };
    const { calls, client } = fakeClient({
      getAd: ownAd,
      listAdTargetingSentenceLines: (input: { onTruncated: () => void }) => {
        input.onTruncated();
        return [line];
      },
    });
    const result = await read("listAdTargetingSentenceLines", client, {
      adId: "101",
      limit: 1,
    });
    expect(calls[1]?.input).toStrictEqual({
      adId: "101",
      maxResults: 1,
      onTruncated: expect.any(Function),
    });
    expect(result.value).toStrictEqual({
      limit: 1,
      rowCount: 1,
      rows: [line],
      truncated: true,
    });
  });

  it("drops account identifiers from research results", async () => {
    const { client } = fakeClient({
      getAdSetReachEstimate: {
        account_id: ACCOUNT,
        data: { users: 1000, owner: `act_${ACCOUNT}` },
      },
    });
    const result = await read("getAdSetReachEstimate", client, {
      targeting: { geo_locations: { countries: ["US"] } },
    });
    expect(result.value).toStrictEqual({
      data: { owner: "[redacted-account-identifier]", users: 1000 },
    });
  });
});
