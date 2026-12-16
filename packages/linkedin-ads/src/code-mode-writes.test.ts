import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  classifyLinkedInCodeModeError,
  LINKEDIN_NOT_POLITICAL_DECLARATION,
  linkedInCodeModeInventory,
} from "./code-mode.js";
import type { LinkedInCodeModeWriteContext } from "./code-mode.js";
import { createLinkedInAdsClient } from "./index.js";

// Synthetic identifiers only: no live provider, no real token.
const accountId = "80001";
const account = `urn:li:sponsoredAccount:${accountId}`;
const otherAccount = "urn:li:sponsoredAccount:80002";
const organizationUrn = "urn:li:organization:90001";
const NOW = Date.parse("2026-12-12T12:00:00Z");
const base = `/rest/adAccounts/${accountId}`;
const usd = (amount: string) => ({ amount, currencyCode: "USD" });
const imageSha = "a".repeat(64);
const geo = {
  includedTargetingFacets: {
    "urn:li:adTargetingFacet:locations": ["urn:li:geo:103644278"],
  },
};

type Entity = Record<string, unknown>;

/**
 * An in-memory LinkedIn: GETs read the stored objects, creates add one with
 * the next id, and PARTIAL_UPDATEs apply `$set`. `override` answers one
 * request first, by method and path.
 */
function fakeLinkedIn() {
  const groups = new Map<string, Entity>([
    [
      "501",
      {
        account,
        id: 501,
        name: "Group",
        runSchedule: { start: NOW - 86_400_000 },
        status: "DRAFT",
      },
    ],
    [
      "502",
      { account: otherAccount, id: 502, name: "Foreign", status: "ACTIVE" },
    ],
  ]);
  const campaigns = new Map<string, Entity>([
    [
      "401",
      {
        account,
        campaignGroup: "urn:li:sponsoredCampaignGroup:501",
        costType: "CPC",
        dailyBudget: usd("50"),
        id: 401,
        name: "Campaign",
        optimizationTargetType: "NONE",
        runSchedule: { start: NOW - 86_400_000 },
        status: "DRAFT",
        unitCost: usd("4"),
      },
    ],
    [
      "402",
      {
        account: otherAccount,
        campaignGroup: "urn:li:sponsoredCampaignGroup:502",
        id: 402,
        name: "Foreign",
        status: "PAUSED",
      },
    ],
  ]);
  const creatives = new Map<string, Entity>([
    [
      "urn:li:sponsoredCreative:601",
      {
        account,
        campaign: "urn:li:sponsoredCampaign:401",
        content: { reference: "urn:li:share:7001" },
        id: "urn:li:sponsoredCreative:601",
        intendedStatus: "DRAFT",
      },
    ],
  ]);
  const images = new Map<string, Entity>();
  const posts = new Map<string, Entity>();
  const writes: { body: unknown; method: string; path: string }[] = [];
  /** Every request in order, reads included, as "METHOD path". */
  const requests: string[] = [];
  const overrides: [string, () => Response][] = [];
  let next = 700;
  const headers = { "x-li-uuid": "trace-synthetic" };
  const created = (id: string) =>
    new Response(null, {
      headers: { ...headers, "x-restli-id": id },
      status: 201,
    });
  const read = (entity: Entity | undefined) =>
    entity
      ? Response.json(entity, { headers })
      : Response.json(
          { code: "NOT_FOUND", message: "Not found", status: 404 },
          { headers, status: 404 }
        );

  const listing = (elements: Entity[]) =>
    Response.json({ elements, paging: { total: elements.length } });
  const patch = (store: Map<string, Entity>, id: string, body: unknown) => {
    Object.assign(
      store.get(id) ?? {},
      (body as { patch: { $set: Entity } }).patch.$set
    );
    return new Response(null, { headers, status: 204 });
  };
  const add = (store: Map<string, Entity>, id: string, entity: Entity) => {
    store.set(id, entity);
    return created(id);
  };
  const nextId = () => String((next += 1));
  // Each route: a key pattern with an optional `id` group, and its reply.
  type Route = [
    RegExp,
    (request: { body: unknown; id: string; url: URL }) => Response,
  ];
  const routes: Route[] = [
    [
      new RegExp(`^GET ${base}$`, "u"),
      () =>
        Response.json(
          { currency: "USD", id: Number(accountId), status: "ACTIVE" },
          { headers }
        ),
    ],
    [
      /^GET .*\/adCampaignGroups\/(?<id>\d+)$/u,
      ({ id }) => read(groups.get(id)),
    ],
    [/^GET .*\/adCampaigns\/(?<id>\d+)$/u, ({ id }) => read(campaigns.get(id))],
    [
      /^GET .*\/adCampaigns$/u,
      ({ url }) =>
        listing(
          [...campaigns.values()].filter((campaign) =>
            (url.searchParams.get("search") ?? "").includes(
              String(campaign.campaignGroup)
            )
          )
        ),
    ],
    [/^GET .*\/creatives\/(?<id>.+)$/u, ({ id }) => read(creatives.get(id))],
    [
      /^GET .*\/creatives$/u,
      ({ url }) =>
        listing(
          [...creatives.values()].filter((creative) =>
            (url.searchParams.get("campaigns") ?? "").includes(
              String(creative.campaign)
            )
          )
        ),
    ],
    [/^GET \/rest\/images\/(?<id>.+)$/u, ({ id }) => read(images.get(id))],
    [/^GET \/rest\/posts\/(?<id>.+)$/u, ({ id }) => read(posts.get(id))],
    [
      /^GET \/rest\/posts$/u,
      () =>
        Response.json({
          elements: [{ author: organizationUrn, id: "urn:li:share:7001" }],
          paging: { count: 10, start: 0, total: 1 },
        }),
    ],
    [
      /^POST .*\/adCampaignGroups$/u,
      ({ body }) => {
        const id = nextId();
        return add(groups, id, { ...(body as Entity), id: Number(id) });
      },
    ],
    [
      /^POST .*\/adCampaigns$/u,
      ({ body }) => {
        const id = nextId();
        return add(campaigns, id, { ...(body as Entity), id: Number(id) });
      },
    ],
    [
      /^POST .*\/creatives$/u,
      ({ body, url }) => {
        const id = `urn:li:sponsoredCreative:${nextId()}`;
        const { creative } = body as { creative?: Entity };
        // LinkedIn refuses a read-only field in a create, as it did in the
        // #3149 live test, and sets the account itself from the URL.
        const sentCreative = creative ?? (body as Entity);
        const readOnly = ["account", "id", "isServing", "review"].find(
          (key) => key in sentCreative
        );
        if (readOnly) {
          return Response.json(
            {
              code: "UNPROCESSABLE_ENTITY",
              message: `ERROR :: /${readOnly} :: ReadOnly field present in a create request`,
              status: 422,
            },
            { headers, status: 422 }
          );
        }
        if (!(url.searchParams.has("action") && creative)) {
          return add(creatives, id, { ...(body as Entity), account, id });
        }
        const { post } = creative.inlineContent as { post: Entity };
        posts.set("urn:li:share:7002", { ...post, id: "urn:li:share:7002" });
        return add(creatives, id, {
          account,
          campaign: creative.campaign,
          content: { reference: "urn:li:share:7002" },
          id,
          intendedStatus: creative.intendedStatus,
          name: creative.name,
        });
      },
    ],
    [
      /^DELETE .*\/adCampaigns\/(?<id>\d+)$/u,
      ({ id }) => {
        const campaign = campaigns.get(id);
        if (!campaign) {
          return read(undefined);
        }
        if (campaign.status !== "DRAFT") {
          return Response.json(
            {
              code: "INVALID_STATUS",
              message: "Only a DRAFT campaign can be deleted.",
              status: 400,
            },
            { headers, status: 400 }
          );
        }
        campaigns.delete(id);
        return new Response(null, { headers, status: 204 });
      },
    ],
    [
      /^POST .*\/adCampaignGroups\/(?<id>\d+)$/u,
      ({ body, id }) => patch(groups, id, body),
    ],
    [
      /^POST .*\/adCampaigns\/(?<id>\d+)$/u,
      ({ body, id }) => patch(campaigns, id, body),
    ],
    [
      /^POST .*\/creatives\/(?<id>.+)$/u,
      ({ body, id }) => patch(creatives, id, body),
    ],
    [
      /^POST \/rest\/images$/u,
      () => {
        const image = `urn:li:image:D4E${nextId()}`;
        images.set(image, {
          id: image,
          owner: organizationUrn,
          status: "AVAILABLE",
        });
        return Response.json(
          { value: { image, uploadUrl: "https://upload.example.test/put" } },
          { headers }
        );
      },
    ],
  ];

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "upload.example.test") {
      return new Response(null, { status: 201 });
    }
    const method = init?.method ?? "GET";
    const path = decodeURIComponent(url.pathname);
    const key = `${method} ${path}`;
    requests.push(key);
    const override = overrides.findIndex(([match]) => match === key);
    if (override !== -1) {
      const [[, reply]] = overrides.splice(override, 1) as [
        [string, () => Response],
      ];
      return reply();
    }
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (method !== "GET") {
      writes.push({ body, method, path });
    }
    for (const [pattern, reply] of routes) {
      const match = pattern.exec(key);
      if (match) {
        return reply({ body, id: match.groups?.id ?? "", url });
      }
    }
    throw new Error(`Unexpected synthetic request ${key}`);
  });

  const client = createLinkedInAdsClient({
    accessToken: "synthetic-access",
    adAccountId: accountId,
    fetch: transport,
  });
  const context: LinkedInCodeModeWriteContext = {
    accountId,
    client,
    fetchImage: async () => ({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: "image/png",
      sha256: imageSha,
    }),
    linkTracking: { medium: "paid_social", source: "linkedin" },
    now: () => NOW,
    organizationUrn,
  };
  return {
    campaigns,
    context,
    creatives,
    groups,
    images,
    override: (key: string, reply: () => Response) =>
      overrides.push([key, reply]),
    posts,
    requests,
    writes,
  };
}

function write(name: keyof typeof linkedInCodeModeInventory) {
  const method = linkedInCodeModeInventory[name];
  if (typeof method === "string" || method.rwClass !== "write") {
    throw new TypeError(`Expected ${name} to be a write`);
  }
  return method;
}

/** Prepares and runs one write, then runs its readback like the host does. */
async function runWrite(
  linkedIn: ReturnType<typeof fakeLinkedIn>,
  name: keyof typeof linkedInCodeModeInventory,
  input: unknown
) {
  const prepared = await write(name).prepare(linkedIn.context, input);
  if ("activation" in prepared) {
    throw new TypeError("Expected a single write");
  }
  const result = await prepared.run();
  const mismatch = await result.verification?.unverifiedField();
  return { mismatch, prepared, result };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error("Expected a refusal");
    },
    (error_: unknown) => error_
  );
  return classifyLinkedInCodeModeError(error);
}

/**
 * Plans an activation and runs its steps in order like the host does: each
 * step is prepared just before it sends, and the first failure stops the rest.
 */
async function runActivation(
  linkedIn: ReturnType<typeof fakeLinkedIn>,
  campaignId: string
) {
  const plan = await write("updateCampaign").prepare(linkedIn.context, {
    activateChildren: true,
    campaignId,
    status: "ACTIVE",
  });
  if (!("activation" in plan)) {
    throw new TypeError("Expected an activation");
  }
  const { steps } = plan.activation;
  const done: string[] = [];
  const runStep = async (index: number): Promise<string | undefined> => {
    const step = steps[index];
    if (!step) {
      return undefined;
    }
    const failure = await runWrite(
      linkedIn,
      step.name as keyof typeof linkedInCodeModeInventory,
      step.input
    ).then(
      ({ mismatch }) => mismatch,
      (error: unknown) => classifyLinkedInCodeModeError(error).code
    );
    if (failure) {
      return failure;
    }
    done.push(step.name);
    return runStep(index + 1);
  };
  const failure = await runStep(0);
  return { done, failure, steps };
}

const isRecord = (value: unknown): value is Entity =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Another value each enum the client parses accepts. */
const OTHER_ENUM: Record<string, string> = {
  ACTIVE: "PAUSED",
  CPC: "CPM",
  DRAFT: "PAUSED",
  LIFETIME: "ACCELERATED",
  NONE: "MAX_CLICK",
  PAUSED: "ACTIVE",
};

/** A different value of the same kind; an id in a URN moves to another. */
function changedValue(value: unknown): unknown {
  if (typeof value === "string" && OTHER_ENUM[value]) {
    return OTHER_ENUM[value];
  }
  if (typeof value === "string") {
    const numbered = /^(?<urn>.*:)(?<id>\d+)$/u.exec(value)?.groups;
    return numbered
      ? `${numbered.urn}${Number(numbered.id) + 1}`
      : `${value}-changed`;
  }
  if (typeof value === "number") {
    return value + 1;
  }
  if (typeof value === "boolean") {
    return !value;
  }
  if (Array.isArray(value)) {
    return [];
  }
  if (isRecord(value)) {
    const [key] = Object.keys(value);
    return key === undefined
      ? { added: true }
      : { ...value, [key]: changedValue(value[key]) };
  }
  return "changed";
}

/** The field names the activity ledger accepts (ledger.ts outputField). */
const LEDGER_FIELD = /^[a-z][a-zA-Z0-9]{0,63}$/u;

/** A nested field's reported name: `post` and `commentary`, `postCommentary`. */
const camelPath = (prefix: string, name: string) =>
  prefix ? `${prefix}${name.charAt(0).toUpperCase()}${name.slice(1)}` : name;

const NAMES: Entity = {
  campaign: "campaignId",
  campaignGroup: "campaignGroupId",
  intendedStatus: "status",
};

/**
 * Each way one sent field can come back wrong, with the name Loop reports:
 * money by amount and by currency, a schedule by either boundary.
 */
function variants(key: string, value: unknown): [string, unknown][] {
  const name = String(NAMES[key] ?? key);
  if (key === "runSchedule" && isRecord(value)) {
    const { end, start } = value as { end?: number; start: number };
    return [
      ["startTime", { ...value, start: start + 1 }],
      ["endTime", { ...value, end: (end ?? start) + 1 }],
    ];
  }
  if (isRecord(value) && "currencyCode" in value) {
    return [
      [name, { ...value, amount: String(Number(value.amount) + 1) }],
      [name, { ...value, currencyCode: "EUR" }],
    ];
  }
  return [[name, changedValue(value)]];
}

type Fake = ReturnType<typeof fakeLinkedIn>;
interface SentFieldScenario {
  input: Entity;
  method: keyof typeof linkedInCodeModeInventory;
  names?: Record<string, string>;
  /** The object a sent group of fields reads back from. */
  readback: (linkedIn: Fake, prefix: string) => Entity;
  /** The fields sent, grouped by the object that reads them back. */
  sent: (linkedIn: Fake) => [string, Entity][];
  /** Objects the write needs to exist first. */
  seed?: (linkedIn: Fake) => void;
  /** Fields the ownership read checks before verification runs. */
  skip?: string[];
}

const bodyOf = (linkedIn: Fake, index = 0) =>
  linkedIn.writes.filter((entry) => entry.method === "POST")[index]
    ?.body as Entity;
const setOf = (linkedIn: Fake) =>
  (bodyOf(linkedIn) as { patch: { $set: Entity } }).patch.$set;
const stored = (store: Map<string, Entity>, id: string) => {
  const entity = store.get(id);
  if (!entity) {
    throw new Error(`No synthetic object ${id}`);
  }
  return entity;
};

const sentFieldScenarios: [string, SentFieldScenario][] = [
  [
    "createCampaignGroup",
    {
      input: { endTime: "2027-01-31T00:00:00Z", name: "Spring" },
      method: "createCampaignGroup",
      readback: (linkedIn) => stored(linkedIn.groups, "701"),
      sent: (linkedIn) => [["", bodyOf(linkedIn)]],
      skip: ["account"],
    },
  ],
  [
    "createCampaign",
    {
      input: {
        campaignGroupId: "501",
        dailyBudget: 40,
        endTime: "2027-01-31T00:00:00Z",
        lifetimePacing: true,
        locale: { country: "US", language: "es" },
        maxCpc: 3.5,
        name: "Visits",
        objectiveType: "WEBSITE_VISIT",
        sponsorsCompanyPagePosts: true,
        targetingCriteria: geo,
        totalBudget: 400,
      },
      method: "createCampaign",
      readback: (linkedIn) => stored(linkedIn.campaigns, "701"),
      sent: (linkedIn) => [["", bodyOf(linkedIn)]],
      skip: ["account"],
    },
  ],
  [
    "uploadImage",
    {
      input: {
        imageUrl: "https://assets.example.test/ad.png",
        sha256: imageSha,
      },
      method: "uploadImage",
      readback: (linkedIn) => [...linkedIn.images.values()][0] ?? {},
      sent: () => [["", { owner: organizationUrn }]],
    },
  ],
  [
    "createInlineImageCreative",
    {
      input: {
        callToAction: "LEARN_MORE",
        campaignId: "401",
        headline: "Headline",
        imageUrn: "urn:li:image:D4E1",
        introText: "Intro",
        landingPageUrl: "https://www.example.test/offer",
        name: "Ad one",
      },
      method: "createInlineImageCreative",
      seed: (linkedIn) => {
        linkedIn.images.set("urn:li:image:D4E1", {
          id: "urn:li:image:D4E1",
          owner: organizationUrn,
          status: "AVAILABLE",
        });
      },
      readback: (linkedIn, prefix) =>
        prefix === "post"
          ? stored(linkedIn.posts, "urn:li:share:7002")
          : stored(linkedIn.creatives, "urn:li:sponsoredCreative:701"),
      sent: (linkedIn) => {
        const { inlineContent, ...creative } = (
          bodyOf(linkedIn) as { creative: Entity }
        ).creative;
        return [
          ["", creative],
          ["post", (inlineContent as { post: Entity }).post],
        ];
      },
    },
  ],
  [
    "createCreative",
    {
      input: { campaignId: "401", postUrn: "urn:li:share:7001" },
      method: "createCreative",
      names: { content: "postUrn" },
      readback: (linkedIn) =>
        stored(linkedIn.creatives, "urn:li:sponsoredCreative:701"),
      sent: (linkedIn) => [["", bodyOf(linkedIn)]],
      skip: ["account"],
    },
  ],
  [
    "updateCampaign",
    {
      input: {
        campaignId: "401",
        dailyBudget: 40,
        endTime: "2027-02-01T00:00:00Z",
        name: "Renamed",
        totalBudget: 400,
        unitCost: 5,
      },
      method: "updateCampaign",
      readback: (linkedIn) => stored(linkedIn.campaigns, "401"),
      // A bid edit also relies on the bidding mode and billing unit.
      sent: (linkedIn) => [
        [
          "",
          {
            costType: "CPC",
            optimizationTargetType: "NONE",
            ...setOf(linkedIn),
          },
        ],
      ],
    },
  ],
  [
    "updateCampaignGroup",
    {
      input: {
        campaignGroupId: "501",
        endTime: "2027-02-01T00:00:00Z",
        name: "Renamed",
        status: "PAUSED",
      },
      method: "updateCampaignGroup",
      readback: (linkedIn) => stored(linkedIn.groups, "501"),
      sent: (linkedIn) => [["", setOf(linkedIn)]],
    },
  ],
  [
    "updateCreative",
    {
      input: { creativeId: "601", name: "Renamed", status: "PAUSED" },
      method: "updateCreative",
      readback: (linkedIn) =>
        stored(linkedIn.creatives, "urn:li:sponsoredCreative:601"),
      sent: (linkedIn) => [["", setOf(linkedIn)]],
    },
  ],
];

describe("LinkedIn Code Mode writes", () => {
  it("creates a DRAFT campaign group and verifies it on readback", async () => {
    const linkedIn = fakeLinkedIn();
    const { mismatch, result } = await runWrite(
      linkedIn,
      "createCampaignGroup",
      { name: "Spring", endTime: "2027-01-31T00:00:00Z" }
    );
    expect(result.value).toStrictEqual({ id: "701" });
    expect(result.verification?.field).toBe("name");
    expect(mismatch).toBeUndefined();
    expect(linkedIn.writes[0]?.body).toMatchObject({
      account,
      runSchedule: { end: Date.parse("2027-01-31T00:00:00Z"), start: NOW },
      status: "DRAFT",
    });
  });

  it("creates a manual-bid campaign in an owned group, NOT_POLITICAL, and verifies budgets and bid", async () => {
    const linkedIn = fakeLinkedIn();
    const { mismatch, prepared, result } = await runWrite(
      linkedIn,
      "createCampaign",
      {
        campaignGroupId: "501",
        dailyBudget: 40,
        maxCpc: 3.5,
        name: "Visits",
        objectiveType: "WEBSITE_VISIT",
        targetingCriteria: geo,
        totalBudget: 400,
      }
    );
    expect(prepared.objectId).toBe("501");
    expect(result.value).toStrictEqual({ id: "701" });
    expect(mismatch).toBeUndefined();
    expect(linkedIn.writes[0]?.body).toMatchObject({
      campaignGroup: "urn:li:sponsoredCampaignGroup:501",
      costType: "CPC",
      dailyBudget: usd("40"),
      optimizationTargetType: "NONE",
      politicalIntent: "NOT_POLITICAL",
      status: "DRAFT",
      totalBudget: usd("400"),
      unitCost: usd("3.5"),
    });
  });

  it("refuses an EU location before any write", async () => {
    const parsed = write("createCampaign").inputSchema.safeParse({
      campaignGroupId: "501",
      dailyBudget: 40,
      maxCpc: 3.5,
      name: "Visits",
      objectiveType: "WEBSITE_VISIT",
      targetingCriteria: {
        includedTargetingFacets: {
          "urn:li:adTargetingFacet:locations": ["urn:li:geo:101282230"],
        },
      },
    });
    expect(parsed.success).toBeFalsy();
  });

  describe("locations outside the US and California (#2909)", () => {
    const canada = "urn:li:geo:101174742";
    const navarre = "urn:li:geo:100146939";
    const campaignIn = (
      included: Record<string, string[]>,
      extra: Record<string, unknown> = {}
    ) => ({
      campaignGroupId: "501",
      dailyBudget: 40,
      maxCpm: 6,
      name: "Outreach",
      objectiveType: "ENGAGEMENT",
      targetingCriteria: { includedTargetingFacets: included },
      ...extra,
    });
    const issuesOf = (input: unknown) => {
      const parsed = write("createCampaign").inputSchema.safeParse(input);
      return parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join("."));
    };

    it("creates a Canadian nonprofit's French engagement campaign in a CAD account and verifies it", async () => {
      const linkedIn = fakeLinkedIn();
      linkedIn.override(`GET ${base}`, () =>
        Response.json({
          currency: "CAD",
          id: Number(accountId),
          status: "ACTIVE",
        })
      );
      const { mismatch, result } = await runWrite(
        linkedIn,
        "createCampaign",
        campaignIn(
          { "urn:li:adTargetingFacet:locations": [canada] },
          { locale: { country: "CA", language: "fr" } }
        )
      );
      expect(result.value).toStrictEqual({ id: "701" });
      expect(mismatch).toBeUndefined();
      expect(linkedIn.writes[0]?.body).toMatchObject({
        dailyBudget: { amount: "40", currencyCode: "CAD" },
        locale: { country: "CA", language: "fr" },
        objectiveType: "ENGAGEMENT",
        politicalIntent: "NOT_POLITICAL",
        targetingCriteria: {
          include: {
            and: [{ or: { "urn:li:adTargetingFacet:locations": [canada] } }],
          },
        },
        unitCost: { amount: "6", currencyCode: "CAD" },
      });
    });

    it("refuses an EU location without the declaration, and a declaration in other words", () => {
      const eu = { "urn:li:adTargetingFacet:locations": [canada, navarre] };
      expect(issuesOf(campaignIn(eu))).toStrictEqual([
        "politicalAdvertisingDeclaration",
      ]);
      expect(
        issuesOf(
          campaignIn(eu, {
            politicalAdvertisingDeclaration: "This is not political.",
          })
        )
      ).toStrictEqual(["politicalAdvertisingDeclaration"]);
      // profileLocations is held to the same rule.
      expect(
        issuesOf(
          campaignIn({
            "urn:li:adTargetingFacet:locations": [canada],
            "urn:li:adTargetingFacet:profileLocations": [navarre],
          })
        )
      ).toStrictEqual(["politicalAdvertisingDeclaration"]);
    });

    it("excluding an EU location needs no declaration", () => {
      expect(
        issuesOf({
          ...campaignIn({ "urn:li:adTargetingFacet:locations": [canada] }),
          targetingCriteria: {
            excludedTargetingFacets: {
              "urn:li:adTargetingFacet:locations": [navarre],
            },
            includedTargetingFacets: {
              "urn:li:adTargetingFacet:locations": [canada],
            },
          },
        })
      ).toStrictEqual([]);
    });

    it("creates an EU campaign with the declaration as NOT_POLITICAL and verifies the declaration on readback", async () => {
      const linkedIn = fakeLinkedIn();
      const { mismatch, result } = await runWrite(
        linkedIn,
        "createCampaign",
        campaignIn(
          { "urn:li:adTargetingFacet:locations": [navarre] },
          {
            politicalAdvertisingDeclaration: LINKEDIN_NOT_POLITICAL_DECLARATION,
          }
        )
      );
      expect(mismatch).toBeUndefined();
      expect(linkedIn.writes[0]?.body).toMatchObject({
        politicalIntent: "NOT_POLITICAL",
      });
      // The consent text itself is never sent to LinkedIn.
      expect(JSON.stringify(linkedIn.writes[0]?.body)).not.toContain(
        "I confirm"
      );
      stored(linkedIn.campaigns, "701").politicalIntent = "NOT_DECLARED";
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "politicalIntent"
      );
      stored(linkedIn.campaigns, "701").politicalIntent = "POLITICAL";
      await expect(result.verification?.unverifiedField()).resolves.toBe(
        "politicalIntent"
      );
    });

    it.each([
      ["an unlisted geo", ["urn:li:geo:101282230"]],
      ["an unlisted geo beside a listed one", [canada, "urn:li:geo:101282230"]],
      ["Africa, which reaches EU outermost regions", ["urn:li:geo:103537801"]],
      ["North America", ["urn:li:geo:102221843"]],
    ])("still refuses %s, declaration or not", (_label, values) => {
      for (const extra of [
        {},
        { politicalAdvertisingDeclaration: LINKEDIN_NOT_POLITICAL_DECLARATION },
      ]) {
        expect(
          issuesOf(
            campaignIn({ "urn:li:adTargetingFacet:locations": values }, extra)
          )
        ).toContain("targetingCriteria.includedTargetingFacets");
      }
    });

    const germany = "urn:li:geo:101282230";
    const locationsKey = "urn:li:adTargetingFacet:locations";
    const profileKey = "urn:li:adTargetingFacet:profileLocations";
    const localesKey = "urn:li:adTargetingFacet:interfaceLocales";
    const targetingRefusal = (input: unknown) => {
      const method = write("createCampaign");
      const parsed = method.inputSchema.safeParse(input);
      return parsed.success
        ? undefined
        : method.invalidInputMessage?.(parsed.error);
    };

    it.each([
      ["Germany excluded", {}, { [locationsKey]: [germany] }],
      ["Germany excluded by profile", {}, { [profileKey]: [germany] }],
      ["a bogus geo excluded", {}, { [locationsKey]: ["urn:li:geo:bogus"] }],
      ["a country URN", { [locationsKey]: [canada, "urn:li:country:de"] }, {}],
      ["a leading-zero id", { [locationsKey]: ["urn:li:geo:0101174742"] }, {}],
      ["a suffixed id", { [locationsKey]: ["urn:li:geo:101174742%20"] }, {}],
      ["a bogus locale", { [localesKey]: ["urn:li:locale:bogus"] }, {}],
      ["a Navarre geo in locales", { [localesKey]: [navarre] }, {}],
      [
        "a misspelled facet",
        { "urn:li:adTargetingFacet:locationz": [germany] },
        {},
      ],
    ])(
      "refuses %s before any send, with a fixed reason (#2909 r1)",
      async (_label, included, excluded) => {
        const input = {
          ...campaignIn({ [locationsKey]: [canada], ...included }),
          targetingCriteria: {
            excludedTargetingFacets: Object.keys(excluded).length
              ? excluded
              : undefined,
            includedTargetingFacets: { [locationsKey]: [canada], ...included },
          },
        };
        const message = targetingRefusal(input);
        expect(message).toMatch(/^targetingCriteria\./u);
        for (const value of [germany, "bogus", "country:de", "0101174742"]) {
          expect(message).not.toContain(value);
        }
        const linkedIn = fakeLinkedIn();
        await expect(
          write("createCampaign").prepare(linkedIn.context, input)
        ).rejects.toThrow("targetingCriteria");
        expect(linkedIn.writes).toStrictEqual([]);
      }
    );

    it.each([
      ["an empty unknown facet beside Canada", { futureGeo: [] }],
      ["an encoded alias beside Canada", { alias: [canada] }],
    ])(
      "leaves a Canadian create unverified when it reads back with %s (#2909 r1)",
      async (_label, extra) => {
        const linkedIn = fakeLinkedIn();
        const { mismatch, result } = await runWrite(
          linkedIn,
          "createCampaign",
          campaignIn({ [locationsKey]: [canada] })
        );
        expect(mismatch).toBeUndefined();
        const or = {
          [locationsKey]: [canada],
          ...("futureGeo" in extra
            ? { "urn:li:adTargetingFacet:futureGeo": [] }
            : { [encodeURIComponent(locationsKey)]: [canada] }),
        };
        stored(linkedIn.campaigns, "701").targetingCriteria = {
          include: { and: [{ or }] },
        };
        await expect(result.verification?.unverifiedField()).resolves.toBe(
          "targetingCriteria"
        );
      }
    );

    it("excludes a listed EU location and includes a valid locale without the declaration", () => {
      expect(
        targetingRefusal({
          ...campaignIn({}),
          targetingCriteria: {
            excludedTargetingFacets: { [profileKey]: [navarre] },
            includedTargetingFacets: {
              [locationsKey]: [canada],
              [localesKey]: ["urn:li:locale:fr_CA"],
            },
          },
        })
      ).toBeUndefined();
    });

    it("keeps every targeting refusal whole, under the 512-character cap (#2909 r1)", () => {
      const message = targetingRefusal(
        campaignIn({
          [locationsKey]: ["urn:li:geo:bogus"],
          [profileKey]: [germany],
          "urn:li:adTargetingFacet:locationz": [germany],
        })
      );
      const path = "targetingCriteria.includedTargetingFacets";
      expect(message).toBe(
        [
          `${path}: has a facet LinkedIn does not document for targeting`,
          `${path}: has a value of the wrong entity for its facet, such as a geo in interfaceLocales`,
          `${path}: locations and profileLocations take only geos listed in codemode_search`,
        ].join("; ")
      );
      expect(
        targetingRefusal(campaignIn({ [localesKey]: ["urn:li:locale:fr_CA"] }))
      ).toBe(
        `${path}: must include locations or profileLocations, with geos listed in codemode_search`
      );
    });

    it("never quotes the consent in a refusal, so no cap can cut it; the description quotes it whole (#2909 r2)", () => {
      const message = targetingRefusal({
        ...campaignIn({
          [locationsKey]: [navarre, "urn:li:geo:bogus"],
          [profileKey]: [germany],
          "urn:li:adTargetingFacet:locationz": [germany],
        }),
        politicalAdvertisingDeclaration: "I confirm this is not political",
      });
      expect(message).not.toContain("I confirm");
      expect(message?.endsWith("; 1 more")).toBeTruthy();
      expect(
        targetingRefusal(
          campaignIn(
            { [locationsKey]: [navarre] },
            { politicalAdvertisingDeclaration: "I confirm" }
          )
        )
      ).toBe(
        "politicalAdvertisingDeclaration: must be LinkedIn's consent text exactly, as quoted in codemode_search for createCampaign"
      );
      expect(write("createCampaign").description).toContain(
        `"${LINKEDIN_NOT_POLITICAL_DECLARATION}"`
      );
      const schema = z.toJSONSchema(write("createCampaign").inputSchema, {
        io: "input",
      }) as { properties: Record<string, { const?: string }> };
      expect(schema.properties.politicalAdvertisingDeclaration?.const).toBe(
        LINKEDIN_NOT_POLITICAL_DECLARATION
      );
    });

    it("names the allowed locations in createCampaign's description", () => {
      expect(write("createCampaign").description).toContain(canada);
      expect(write("createCampaign").description).toContain(navarre);
    });
  });

  it("uploads an image the Company Page owns and checks the bytes first", async () => {
    const linkedIn = fakeLinkedIn();
    const { mismatch, result } = await runWrite(linkedIn, "uploadImage", {
      imageUrl: "https://assets.example.test/ad.png",
      sha256: imageSha,
    });
    expect(result.value).toStrictEqual({ imageUrn: "urn:li:image:D4E701" });
    expect(mismatch).toBeUndefined();

    const changed = fakeLinkedIn();
    await expect(
      refusal(
        write("uploadImage").prepare(changed.context, {
          imageUrl: "https://assets.example.test/ad.png",
          sha256: "b".repeat(64),
        })
      )
    ).resolves.toMatchObject({ code: "invalid_input" });
    expect(changed.writes).toStrictEqual([]);
  });

  it("creates an inline image creative with Project UTM tags and verifies campaign and status", async () => {
    const linkedIn = fakeLinkedIn();
    const upload = await runWrite(linkedIn, "uploadImage", {
      imageUrl: "https://assets.example.test/ad.png",
      sha256: imageSha,
    });
    const { imageUrn } = upload.result.value as { imageUrn: string };
    const { mismatch, result } = await runWrite(
      linkedIn,
      "createInlineImageCreative",
      {
        callToAction: "LEARN_MORE",
        campaignId: "401",
        headline: "Headline",
        imageUrn,
        introText: "Intro",
        landingPageUrl: "https://www.example.test/offer",
        name: "Ad one",
      }
    );
    expect(mismatch).toBeUndefined();
    const { landingPageUrl } = result.value as { landingPageUrl: string };
    const tagged = new URL(landingPageUrl);
    expect(Object.fromEntries(tagged.searchParams)).toMatchObject({
      utm_campaign: "Campaign",
      utm_content: "Ad one",
      utm_medium: "paid_social",
      utm_source: "linkedin",
    });
  });

  it("sponsors only a recent Company Page post", async () => {
    const linkedIn = fakeLinkedIn();
    const { mismatch, result } = await runWrite(linkedIn, "createCreative", {
      campaignId: "401",
      postUrn: "urn:li:share:7001",
    });
    expect(mismatch).toBeUndefined();
    expect(result.value).toMatchObject({ id: "701" });
    await expect(
      refusal(
        write("createCreative").prepare(fakeLinkedIn().context, {
          campaignId: "401",
          postUrn: "urn:li:share:7999",
        })
      )
    ).resolves.toMatchObject({ code: "invalid_input" });
  });

  it("updates a campaign's budget, bid and end date with before/after history and readback", async () => {
    const linkedIn = fakeLinkedIn();
    const { mismatch, prepared } = await runWrite(linkedIn, "updateCampaign", {
      campaignId: "401",
      dailyBudget: 75,
      endTime: "2027-02-01T00:00:00Z",
      unitCost: 5,
    });
    expect(mismatch).toBeUndefined();
    expect(prepared).toMatchObject({
      objectId: "401",
      parentId: "501",
      // The request, recorded before the send; the host records After
      // only from the readback.
      history: {
        dailyBudgetBefore: 50,
        dailyBudgetRequested: 75,
        endTimeBefore: null,
        endTimeRequested: "2027-02-01T00:00:00Z",
        unitCostBefore: 4,
        unitCostRequested: 5,
      },
    });
    expect(linkedIn.campaigns.get("401")).toMatchObject({
      dailyBudget: usd("75"),
      unitCost: usd("5"),
    });
  });

  it("refuses a bid edit on an automated-bidding campaign before any send (review r4: boost)", async () => {
    const linkedIn = fakeLinkedIn();
    const campaign = linkedIn.campaigns.get("401") ?? {};
    campaign.optimizationTargetType = "MAX_CLICK";
    await expect(
      refusal(
        write("updateCampaign").prepare(linkedIn.context, {
          campaignId: "401",
          unitCost: 5,
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("automated bidding"),
    });
    // A budget-only edit on the same campaign still goes through.
    const budget = await runWrite(linkedIn, "updateCampaign", {
      campaignId: "401",
      dailyBudget: 60,
    });
    expect(budget.mismatch).toBeUndefined();
    expect(linkedIn.writes.map((entry) => entry.body)).toStrictEqual([
      { patch: { $set: { dailyBudget: usd("60") } } },
    ]);
  });

  it.each([
    [
      "the bidding mode (review r4: mode)",
      "optimizationTargetType",
      "MAX_CLICK",
    ],
    ["a missing bidding mode", "optimizationTargetType", undefined],
    ["the billing unit (review r4: unit)", "costType", "CPM"],
  ] as const)(
    "reports a bid edit whose readback changes %s as ambiguous",
    async (_label, field, value) => {
      const linkedIn = fakeLinkedIn();
      const prepared = await write("updateCampaign").prepare(linkedIn.context, {
        campaignId: "401",
        unitCost: 5,
      });
      if ("activation" in prepared) {
        throw new TypeError("Expected a single write");
      }
      const result = await prepared.run();
      const campaign = linkedIn.campaigns.get("401") ?? {};
      campaign[field] = value;
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  const settingsCampaign = {
    campaignGroupId: "501",
    dailyBudget: 40,
    endTime: "2027-01-31T00:00:00Z",
    lifetimePacing: true,
    locale: { country: "US", language: "es" },
    maxCpm: 5,
    name: "Outreach",
    objectiveType: "BRAND_AWARENESS",
    targetingCriteria: geo,
    totalBudget: 400,
  };
  const bidEdit = {
    campaignId: "401",
    dailyBudget: 40,
    totalBudget: 400,
    unitCost: 5,
  };

  it.each([
    ["createCampaign", "unitCost", "EUR"],
    ["createCampaign", "dailyBudget", "EUR"],
    ["createCampaign", "totalBudget", "EUR"],
    ["updateCampaign", "unitCost", "EUR"],
    ["updateCampaign", "dailyBudget", "EUR"],
    ["updateCampaign", "totalBudget", "EUR"],
    ["createCampaign", "unitCost", undefined],
    ["updateCampaign", "unitCost", undefined],
  ] as const)(
    "reports %s whose %s comes back in currency %s as ambiguous (review r5: currency)",
    async (method, field, currencyCode) => {
      const linkedIn = fakeLinkedIn();
      const created = method === "createCampaign";
      const { result } = await runWrite(
        linkedIn,
        method,
        created ? settingsCampaign : bidEdit
      );
      const campaign =
        linkedIn.campaigns.get(created ? "701" : "401") ?? ({} as Entity);
      // The amount stays the one sent: only the currency differs.
      campaign[field] = {
        amount: (campaign[field] as { amount: string }).amount,
        ...(currencyCode ? { currencyCode } : {}),
      };
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it.each([
    ["locale", { country: "US", language: "en" }],
    ["objectiveType", "ENGAGEMENT"],
    ["pacingStrategy", "ACCELERATED"],
    ["name", "Other"],
  ] as const)(
    "reports a new campaign whose %s contradicts the request as ambiguous (review r5: settings)",
    async (field, value) => {
      const linkedIn = fakeLinkedIn();
      const { mismatch, result } = await runWrite(
        linkedIn,
        "createCampaign",
        settingsCampaign
      );
      expect(mismatch).toBeUndefined();
      const campaign = linkedIn.campaigns.get("701") ?? {};
      campaign[field] = value;
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it.each(sentFieldScenarios)(
    "reports every field %s sent, changed one at a time on readback, as ambiguous",
    async (_method, scenario) => {
      const sample = fakeLinkedIn();
      scenario.seed?.(sample);
      await runWrite(sample, scenario.method, scenario.input);
      const flips = scenario
        .sent(sample)
        .flatMap(([prefix, sent]) =>
          Object.entries(sent).flatMap(([key, value]) =>
            (scenario.skip ?? []).includes(key)
              ? []
              : variants(key, value).map(
                  ([name, changed]) =>
                    [
                      prefix,
                      key,
                      changed,
                      camelPath(prefix, scenario.names?.[key] ?? name),
                    ] as const
                )
          )
        );
      expect(flips.length).toBeGreaterThan(0);
      const reported = await Promise.all(
        flips.map(async ([prefix, key, changed]) => {
          const linkedIn = fakeLinkedIn();
          scenario.seed?.(linkedIn);
          const { mismatch, result } = await runWrite(
            linkedIn,
            scenario.method,
            scenario.input
          );
          expect(mismatch).toBeUndefined();
          const target = scenario.readback(linkedIn, prefix);
          target[key] = changed;
          return result.verification?.unverifiedField();
        })
      );
      expect(reported).toStrictEqual(flips.map((flip) => flip[3]));
      // Every name must persist: the activity ledger takes only these.
      for (const name of reported) {
        expect(name).toMatch(LEDGER_FIELD);
      }
    }
  );

  const california = "urn:li:geo:102095887";
  const unitedStates = "urn:li:geo:103644278";
  const locations = "urn:li:adTargetingFacet:locations";
  const targetedCampaign = (values: string[]) => ({
    campaignGroupId: "501",
    dailyBudget: 40,
    maxCpm: 5,
    name: "Outreach",
    objectiveType: "BRAND_AWARENESS",
    targetingCriteria: { includedTargetingFacets: { [locations]: values } },
  });
  const readLocations = (linkedIn: Fake, values: string[]) => {
    const campaign = stored(linkedIn.campaigns, "701");
    campaign.targetingCriteria = {
      include: { and: [{ or: { [locations]: values } }] },
    };
  };

  it.each([
    [
      "a reordered list",
      [california, unitedStates],
      [unitedStates, california],
      undefined,
    ],
    ["a substituted value", [california], [unitedStates], "targetingCriteria"],
    [
      "one value read for two (review r6: duplicate)",
      [california, unitedStates],
      [california, california],
      "targetingCriteria",
    ],
    [
      "an extra value",
      [california],
      [california, unitedStates],
      "targetingCriteria",
    ],
  ] as const)(
    "matches targeting values one to one: %s",
    async (_label, sentValues, readValues, field) => {
      const linkedIn = fakeLinkedIn();
      const { mismatch, result } = await runWrite(
        linkedIn,
        "createCampaign",
        targetedCampaign([...sentValues])
      );
      expect(mismatch).toBeUndefined();
      readLocations(linkedIn, [...readValues]);
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it("verifies a create whose targeting LinkedIn reads back with the locale's interface-locale clause (#3149)", async () => {
    // A hypothesis, not a recorded readback: the #3149 live test logged only
    // the mismatched field. LinkedIn's campaign examples pair each locale
    // with this interface-locale clause, so the fixture adds it.
    const linkedIn = fakeLinkedIn();
    const { result } = await runWrite(linkedIn, "createCampaign", {
      ...targetedCampaign([california]),
      locale: { country: "US", language: "en" },
    });
    const campaign = stored(linkedIn.campaigns, "701");
    campaign.targetingCriteria = {
      include: {
        and: [
          {
            or: {
              "urn:li:adTargetingFacet:interfaceLocales": [
                "urn:li:locale:en_US",
              ],
            },
          },
          { or: { [locations]: [california] } },
        ],
      },
    };
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
    // The same readback with a widened location still fails.
    campaign.targetingCriteria = {
      include: {
        and: [
          {
            or: {
              "urn:li:adTargetingFacet:interfaceLocales": [
                "urn:li:locale:en_US",
              ],
            },
          },
          { or: { [locations]: [california, unitedStates] } },
        ],
      },
    };
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "targetingCriteria"
    );
  });

  it("sends a repeated targeting value once, so a readback of US and CA cannot match CA twice (review r6: duplicate)", async () => {
    const linkedIn = fakeLinkedIn();
    const { result } = await runWrite(
      linkedIn,
      "createCampaign",
      targetedCampaign([california, california])
    );
    expect(
      (bodyOf(linkedIn) as { targetingCriteria: unknown }).targetingCriteria
    ).toStrictEqual({
      include: { and: [{ or: { [locations]: [california] } }] },
    });
    readLocations(linkedIn, [unitedStates, california]);
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "targetingCriteria"
    );
  });

  it.each([
    [
      "a budget with no currency",
      "dailyBudget",
      (campaign: Entity) => {
        campaign.dailyBudget = { amount: "40" };
      },
    ],
    [
      "no name",
      "name",
      (campaign: Entity) => {
        delete campaign.name;
      },
    ],
  ] as const)(
    "names the field an unparseable readback fails on: %s (review r6: diagnosis)",
    async (_label, field, corrupt) => {
      const linkedIn = fakeLinkedIn();
      const { result } = await runWrite(
        linkedIn,
        "createCampaign",
        targetedCampaign([california])
      );
      corrupt(stored(linkedIn.campaigns, "701"));
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it("reports an unreadable dark post as postUrn, not the creative's first field (review r6: noPost)", async () => {
    const linkedIn = fakeLinkedIn();
    linkedIn.images.set("urn:li:image:D4E1", {
      id: "urn:li:image:D4E1",
      owner: organizationUrn,
      status: "AVAILABLE",
    });
    const { result } = await runWrite(linkedIn, "createInlineImageCreative", {
      callToAction: "LEARN_MORE",
      campaignId: "401",
      headline: "Headline",
      imageUrn: "urn:li:image:D4E1",
      introText: "Intro",
      landingPageUrl: "https://www.example.test/offer",
    });
    linkedIn.override(
      "GET /rest/posts/urn:li:share:7002",
      () => new Response("unavailable", { status: 503 })
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "postUrn"
    );
  });

  it("still lets a failed creative read reach the host, which marks the whole object", async () => {
    const linkedIn = fakeLinkedIn();
    const { result } = await runWrite(linkedIn, "updateCreative", {
      creativeId: "601",
      name: "Renamed",
    });
    linkedIn.override(
      "GET /rest/adAccounts/80001/creatives/urn:li:sponsoredCreative:601",
      () => new Response("unavailable", { status: 503 })
    );
    await expect(result.verification?.unverifiedField()).rejects.toBeInstanceOf(
      Error
    );
  });

  it("pauses a campaign group and a creative, each verified", async () => {
    const linkedIn = fakeLinkedIn();
    const group = await runWrite(linkedIn, "updateCampaignGroup", {
      campaignGroupId: "501",
      status: "PAUSED",
    });
    const creative = await runWrite(linkedIn, "updateCreative", {
      creativeId: "601",
      status: "PAUSED",
    });
    expect([group.mismatch, creative.mismatch]).toStrictEqual([
      undefined,
      undefined,
    ]);
    expect(creative.prepared.parentId).toBe("401");
  });

  it("expands an activation into creatives, group and campaign steps, moving a past DRAFT start", async () => {
    const linkedIn = fakeLinkedIn();
    const prepared = await write("updateCampaign").prepare(linkedIn.context, {
      activateChildren: true,
      campaignId: "401",
      status: "ACTIVE",
    });
    expect(prepared).toStrictEqual({
      activation: {
        steps: [
          {
            input: { creativeId: "601", status: "ACTIVE" },
            name: "updateCreative",
            parentId: "401",
          },
          {
            input: {
              campaignGroupId: "501",
              soleCampaignId: "401",
              status: "ACTIVE",
            },
            name: "updateCampaignGroup",
          },
          {
            input: { campaignId: "401", status: "ACTIVE" },
            name: "updateCampaign",
            parentId: "501",
          },
        ],
      },
    });
    expect(linkedIn.writes).toStrictEqual([]);

    const step = await runWrite(linkedIn, "updateCampaign", {
      campaignId: "401",
      status: "ACTIVE",
    });
    expect(step.mismatch).toBeUndefined();
    const schedule = linkedIn.campaigns.get("401")?.runSchedule as
      | { start: number }
      | undefined;
    expect(schedule?.start).toBeGreaterThan(NOW);
  });

  it("keeps a paused group off until every requested creative succeeds (review: active)", async () => {
    const linkedIn = fakeLinkedIn();
    const campaign = linkedIn.campaigns.get("401") ?? {};
    campaign.status = "ACTIVE";
    const group = linkedIn.groups.get("501") ?? {};
    group.status = "PAUSED";
    const first = linkedIn.creatives.get("urn:li:sponsoredCreative:601") ?? {};
    first.intendedStatus = "ACTIVE";
    const second = "urn:li:sponsoredCreative:602";
    linkedIn.creatives.set(second, {
      ...first,
      id: second,
      intendedStatus: "PAUSED",
    });
    linkedIn.override(`POST ${base}/creatives/${second}`, () =>
      Response.json(
        { code: "INVALID_CREATIVE", message: "refused", status: 400 },
        { status: 400 }
      )
    );
    const run = await runActivation(linkedIn, "401");
    expect(run.steps.map((step) => step.name)).toStrictEqual([
      "updateCreative",
      "updateCampaignGroup",
    ]);
    expect(run).toMatchObject({ done: [], failure: "provider_refused" });
    expect(group.status).toBe("PAUSED");
    expect(linkedIn.writes).toStrictEqual([]);
  });

  it("rechecks the group's campaigns just before the group step (review: shared)", async () => {
    const linkedIn = fakeLinkedIn();
    const group = linkedIn.groups.get("501") ?? {};
    group.status = "PAUSED";
    const campaign = linkedIn.campaigns.get("401") ?? {};
    // A sibling joins the group while the activation lists creatives.
    linkedIn.override(`GET ${base}/creatives`, () => {
      linkedIn.campaigns.set("403", { ...campaign, id: 403, status: "ACTIVE" });
      return Response.json({
        elements: [linkedIn.creatives.get("urn:li:sponsoredCreative:601")],
        paging: { total: 1 },
      });
    });
    const run = await runActivation(linkedIn, "401");
    expect(run).toMatchObject({
      done: ["updateCreative"],
      failure: "invalid_input",
    });
    expect(group.status).toBe("PAUSED");
    expect(linkedIn.campaigns.get("403")?.status).toBe("ACTIVE");
    expect(linkedIn.writes.map((entry) => entry.path)).toStrictEqual([
      `${base}/creatives/urn:li:sponsoredCreative:601`,
    ]);
  });

  it.each([
    ["a DRAFT campaign whose end has passed", "DRAFT"],
    ["a PAUSED campaign whose end has passed", "PAUSED"],
  ])(
    "refuses activating %s before any write (review: expired)",
    async (_label, status) => {
      const linkedIn = fakeLinkedIn();
      const group = linkedIn.groups.get("501") ?? {};
      group.status = "PAUSED";
      const campaign = linkedIn.campaigns.get("401") ?? {};
      campaign.status = status;
      campaign.runSchedule = {
        end: 1_610_000_000_000,
        start: 1_600_000_000_000,
      };
      await expect(
        refusal(
          write("updateCampaign").prepare(linkedIn.context, {
            activateChildren: true,
            campaignId: "401",
            status: "ACTIVE",
          })
        )
      ).resolves.toMatchObject({ code: "invalid_input" });
      expect(linkedIn.writes).toStrictEqual([]);
    }
  );

  it("refuses a DRAFT group whose end has passed before any write", async () => {
    const linkedIn = fakeLinkedIn();
    const group = linkedIn.groups.get("501") ?? {};
    group.runSchedule = { end: NOW - 1000, start: NOW - 86_400_000 };
    await expect(
      refusal(
        write("updateCampaign").prepare(linkedIn.context, {
          activateChildren: true,
          campaignId: "401",
          status: "ACTIVE",
        })
      )
    ).resolves.toMatchObject({ code: "invalid_input" });
    expect(linkedIn.writes).toStrictEqual([]);
  });

  it.each([
    [
      "an ignored activation start (review: start)",
      { campaignId: "401", status: "ACTIVE" },
      "startTime",
      (sent: { end?: number; start: number }) => ({
        end: sent.end,
        start: NOW - 86_400_000,
      }),
    ],
    [
      "a lost end date that was kept (review: end)",
      { campaignId: "401", startTime: "2027-01-01T00:00:00Z" },
      "endTime",
      (sent: { end?: number; start: number }) => ({ start: sent.start }),
    ],
  ] as const)(
    "reports %s as an unverified schedule boundary",
    async (_label, input, field, readback) => {
      const linkedIn = fakeLinkedIn();
      const campaign = linkedIn.campaigns.get("401") ?? {};
      campaign.runSchedule = {
        end: 1_990_000_000_000,
        start: NOW - 86_400_000,
      };
      const prepared = await write("updateCampaign").prepare(
        linkedIn.context,
        input
      );
      if ("activation" in prepared) {
        throw new TypeError("Expected a single write");
      }
      const result = await prepared.run();
      const sent = campaign.runSchedule as { end?: number; start: number };
      campaign.runSchedule = readback(sent);
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it("checks both boundaries of a schedule Loop chose for a new group", async () => {
    const linkedIn = fakeLinkedIn();
    const result = await write("createCampaignGroup").prepare(
      linkedIn.context,
      { name: "Defaulted" }
    );
    if ("activation" in result) {
      throw new TypeError("Expected a single write");
    }
    const ran = await result.run();
    const created = linkedIn.groups.get("701") ?? {};
    expect(created.runSchedule).toStrictEqual({ start: NOW });
    created.runSchedule = { start: NOW - 86_400_000 };
    await expect(ran.verification?.unverifiedField()).resolves.toBe(
      "startTime"
    );
    created.runSchedule = { end: NOW + 86_400_000, start: NOW };
    await expect(ran.verification?.unverifiedField()).resolves.toBe("endTime");
  });

  it("checks a moved group start on readback", async () => {
    const linkedIn = fakeLinkedIn();
    const prepared = await write("updateCampaignGroup").prepare(
      linkedIn.context,
      { campaignGroupId: "501", status: "ACTIVE" }
    );
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const ran = await prepared.run();
    await expect(ran.verification?.unverifiedField()).resolves.toBeUndefined();
    const group = linkedIn.groups.get("501") ?? {};
    group.runSchedule = { start: NOW - 86_400_000 };
    await expect(ran.verification?.unverifiedField()).resolves.toBe(
      "startTime"
    );
  });

  it.each([
    ["a CPM bid read back as CPC (review: bid)", "CPC", "costType"],
    ["a matching CPM bid (review: control)", "CPM", undefined],
  ])(
    "verifies the billing unit with %s",
    async (_label, readCostType, field) => {
      const linkedIn = fakeLinkedIn();
      const request = {
        campaignGroupId: "501",
        dailyBudget: 40,
        locale: { country: "US", language: "es" },
        maxCpm: 5,
        name: "Outreach",
        objectiveType: "BRAND_AWARENESS",
        targetingCriteria: {
          includedTargetingFacets: {
            "urn:li:adTargetingFacet:locations": ["urn:li:geo:102095887"],
          },
        },
      };
      const prepared = await write("createCampaign").prepare(
        linkedIn.context,
        request
      );
      if ("activation" in prepared) {
        throw new TypeError("Expected a single write");
      }
      const ran = await prepared.run();
      expect(ran.value).toStrictEqual({ id: "701" });
      const created = linkedIn.campaigns.get("701") ?? {};
      expect(created).toMatchObject({ costType: "CPM", unitCost: usd("5") });
      created.costType = readCostType;
      await expect(ran.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it.each([
    ["ACTIVE parents (review r2: live)", "ACTIVE", "ACTIVE"],
    ["a PAUSED group and ACTIVE campaign", "PAUSED", "ACTIVE"],
    ["an ACTIVE group and PAUSED campaign", "ACTIVE", "PAUSED"],
    [
      "PAUSED parents that may resume at any time (review r3)",
      "PAUSED",
      "PAUSED",
    ],
    ["DRAFT parents", "DRAFT", "DRAFT"],
  ])(
    "declines activating several creatives under %s before any write",
    async (_label, groupStatus, campaignStatus) => {
      const linkedIn = fakeLinkedIn();
      const group = linkedIn.groups.get("501") ?? {};
      group.status = groupStatus;
      const campaign = linkedIn.campaigns.get("401") ?? {};
      campaign.status = campaignStatus;
      const first =
        linkedIn.creatives.get("urn:li:sponsoredCreative:601") ?? {};
      first.intendedStatus = "PAUSED";
      const second = "urn:li:sponsoredCreative:602";
      linkedIn.creatives.set(second, { ...first, id: second });
      await expect(
        refusal(
          write("updateCampaign").prepare(linkedIn.context, {
            activateChildren: true,
            campaignId: "401",
            status: "ACTIVE",
          })
        )
      ).resolves.toMatchObject({ code: "invalid_input" });
      expect(first.intendedStatus).toBe("PAUSED");
      expect(linkedIn.writes).toStrictEqual([]);
    }
  );

  it.each([
    [
      "MAX_CLICK echoed back (review r3: mode)",
      "MAX_CLICK",
      "optimizationTargetType",
    ],
    ["no bidding mode read back", undefined, "optimizationTargetType"],
    ["NONE read back (review r3: control)", "NONE", undefined],
  ])("verifies the bidding mode with %s", async (_label, readMode, field) => {
    const linkedIn = fakeLinkedIn();
    const prepared = await write("createCampaign").prepare(linkedIn.context, {
      campaignGroupId: "501",
      dailyBudget: 40,
      maxCpc: 3,
      name: "Visits",
      objectiveType: "WEBSITE_VISIT",
      targetingCriteria: geo,
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const ran = await prepared.run();
    const created = linkedIn.campaigns.get("701") ?? {};
    expect(created).toMatchObject({ optimizationTargetType: "NONE" });
    created.optimizationTargetType = readMode;
    await expect(ran.verification?.unverifiedField()).resolves.toBe(field);
  });

  it("still activates a single creative under ACTIVE parents (review r2: singleControl)", async () => {
    const linkedIn = fakeLinkedIn();
    const group = linkedIn.groups.get("501") ?? {};
    group.status = "ACTIVE";
    const campaign = linkedIn.campaigns.get("401") ?? {};
    campaign.status = "ACTIVE";
    const first = linkedIn.creatives.get("urn:li:sponsoredCreative:601") ?? {};
    first.intendedStatus = "PAUSED";
    const run = await runActivation(linkedIn, "401");
    expect(run).toMatchObject({ done: ["updateCreative"], failure: undefined });
    expect(first.intendedStatus).toBe("ACTIVE");
  });

  it.each([
    ["the ACTIVE group's (review r2: groupEnded)", "group"],
    ["the ACTIVE campaign's (review r2: campaignEnded)", "campaign"],
  ] as const)(
    "refuses an activation when %s end has passed, with zero sends",
    async (_label, ended) => {
      const linkedIn = fakeLinkedIn();
      const group = linkedIn.groups.get("501") ?? {};
      const campaign = linkedIn.campaigns.get("401") ?? {};
      group.status = ended === "group" ? "ACTIVE" : "PAUSED";
      campaign.status = ended === "campaign" ? "ACTIVE" : "PAUSED";
      const expired = ended === "group" ? group : campaign;
      expired.runSchedule = {
        end: 1_610_000_000_000,
        start: 1_600_000_000_000,
      };
      const first =
        linkedIn.creatives.get("urn:li:sponsoredCreative:601") ?? {};
      first.intendedStatus = "PAUSED";
      await expect(
        refusal(
          write("updateCampaign").prepare(linkedIn.context, {
            activateChildren: true,
            campaignId: "401",
            status: "ACTIVE",
          })
        )
      ).resolves.toMatchObject({ code: "invalid_input" });
      expect(linkedIn.writes).toStrictEqual([]);
    }
  );

  it("refuses a target in another sponsored account before any write", async () => {
    const linkedIn = fakeLinkedIn();
    const refusals = await Promise.all([
      refusal(
        write("updateCampaign").prepare(linkedIn.context, {
          campaignId: "402",
          status: "PAUSED",
        })
      ),
      refusal(
        write("updateCampaignGroup").prepare(linkedIn.context, {
          campaignGroupId: "502",
          status: "PAUSED",
        })
      ),
      refusal(
        write("createCampaign").prepare(linkedIn.context, {
          campaignGroupId: "502",
          dailyBudget: 40,
          maxCpc: 3,
          name: "Elsewhere",
          objectiveType: "WEBSITE_VISIT",
          targetingCriteria: geo,
        })
      ),
    ]);
    expect(refusals.map(({ code }) => code)).toStrictEqual([
      "target_unverified",
      "target_unverified",
      "target_unverified",
    ]);
    expect(linkedIn.writes).toStrictEqual([]);
  });

  it("passes LinkedIn's refusal through with its code, status and bounded message", async () => {
    const linkedIn = fakeLinkedIn();
    linkedIn.override(`POST ${base}/adCampaigns/401`, () =>
      Response.json(
        {
          code: "DATE_TOO_EARLY",
          message: "Start date cannot be in the past.",
          serviceErrorCode: 100,
          status: 400,
        },
        { headers: { "x-li-uuid": "trace-refused" }, status: 400 }
      )
    );
    const prepared = await write("updateCampaign").prepare(linkedIn.context, {
      campaignId: "401",
      startTime: "2026-12-01T00:00:00Z",
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    await expect(refusal(prepared.run())).resolves.toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "DATE_TOO_EARLY",
        message: "Start date cannot be in the past.",
        status: 400,
        subcode: 100,
      },
      providerRequestId: "trace-refused",
    });
  });

  it.each([
    ["a server error", () => new Response("upstream", { status: 503 })],
    ["a timeout", () => new Response(null, { status: 408 })],
  ])(
    "reports %s on a write as ambiguous, never refused",
    async (_label, reply) => {
      const linkedIn = fakeLinkedIn();
      linkedIn.override(`POST ${base}/adCampaigns/401`, reply);
      const prepared = await write("updateCampaign").prepare(linkedIn.context, {
        campaignId: "401",
        status: "PAUSED",
      });
      if ("activation" in prepared) {
        throw new TypeError("Expected a single write");
      }
      await expect(refusal(prepared.run())).resolves.toMatchObject({
        code: "provider_ambiguous",
      });
    }
  );

  it("names the field a readback does not show", async () => {
    const linkedIn = fakeLinkedIn();
    const prepared = await write("updateCampaign").prepare(linkedIn.context, {
      campaignId: "401",
      name: "Renamed",
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const result = await prepared.run();
    linkedIn.campaigns.set("401", {
      ...linkedIn.campaigns.get("401"),
      name: "Stale",
    });
    await expect(result.verification?.unverifiedField()).resolves.toBe("name");
  });
});

/**
 * Fields LinkedIn's Marketing API docs (li-lms-2026-08) mark read-only or
 * server-set on each object a Code Mode create or update sends:
 * - creatives: account, id, isServing, review, servingHoldReasons, created*
 *   and lastModified* (create-and-manage-creatives)
 * - campaigns: id, test, servingStatuses, versionTag and the *Info fields
 *   (create-and-manage-campaigns)
 * - campaign groups: id, backfilled, servingStatuses, test, accountInfo
 *   (create-and-manage-campaign-groups)
 */
const READ_ONLY: Record<string, readonly string[]> = {
  adCampaignGroups: [
    "accountInfo",
    "backfilled",
    "id",
    "servingStatuses",
    "test",
  ],
  adCampaigns: [
    "accountInfo",
    "associatedEntityInfo",
    "campaignGroupInfo",
    "id",
    "servingStatuses",
    "test",
    "versionTag",
  ],
  creatives: [
    "account",
    "createdAt",
    "createdBy",
    "id",
    "isServing",
    "lastModifiedAt",
    "lastModifiedBy",
    "review",
    "servingHoldReasons",
  ],
};

describe("LinkedIn Code Mode request bodies (#3149)", () => {
  /** Runs every write once against one fake and returns what it sent. */
  async function sendEveryWrite() {
    const linkedIn = fakeLinkedIn();
    const upload = await runWrite(linkedIn, "uploadImage", {
      imageUrl: "https://assets.example.test/ad.png",
      sha256: imageSha,
    });
    const { imageUrn } = upload.result.value as { imageUrn: string };
    await runWrite(linkedIn, "createCampaignGroup", {
      endTime: "2027-01-31T00:00:00Z",
      name: "Spring",
    });
    await runWrite(linkedIn, "createCampaign", {
      campaignGroupId: "501",
      dailyBudget: 5,
      locale: { country: "US", language: "en" },
      maxCpc: 2,
      name: "Live test",
      objectiveType: "ENGAGEMENT",
      sponsorsCompanyPagePosts: true,
      targetingCriteria: {
        includedTargetingFacets: {
          "urn:li:adTargetingFacet:locations": ["urn:li:geo:102095887"],
        },
      },
    });
    await runWrite(linkedIn, "createInlineImageCreative", {
      callToAction: "LEARN_MORE",
      campaignId: "401",
      headline: "Headline",
      imageUrn,
      introText: "Intro",
      landingPageUrl: "https://www.example.test/offer",
      name: "Ad one",
      tracking: false,
    });
    await runWrite(linkedIn, "createCreative", {
      campaignId: "401",
      postUrn: "urn:li:share:7001",
    });
    await runWrite(linkedIn, "updateCampaign", {
      campaignId: "401",
      dailyBudget: 7,
    });
    await runWrite(linkedIn, "updateCampaignGroup", {
      campaignGroupId: "501",
      name: "Renamed",
    });
    await runWrite(linkedIn, "updateCreative", {
      creativeId: "601",
      status: "PAUSED",
    });
    await runWrite(linkedIn, "deleteCampaign", { campaignId: "703" });
    return linkedIn.writes;
  }

  it("pins every create, update and delete body Code Mode sends", async () => {
    const writes = await sendEveryWrite();
    expect(writes).toStrictEqual([
      {
        body: { initializeUploadRequest: { owner: organizationUrn } },
        method: "POST",
        path: "/rest/images",
      },
      {
        body: {
          account,
          name: "Spring",
          runSchedule: { end: Date.parse("2027-01-31T00:00:00Z"), start: NOW },
          status: "DRAFT",
        },
        method: "POST",
        path: `${base}/adCampaignGroups`,
      },
      {
        body: {
          account,
          associatedEntity: organizationUrn,
          audienceExpansionEnabled: false,
          campaignGroup: "urn:li:sponsoredCampaignGroup:501",
          costType: "CPC",
          creativeSelection: "OPTIMIZED",
          dailyBudget: usd("5"),
          locale: { country: "US", language: "en" },
          name: "Live test",
          objectiveType: "ENGAGEMENT",
          offsiteDeliveryEnabled: false,
          optimizationTargetType: "NONE",
          politicalIntent: "NOT_POLITICAL",
          runSchedule: { start: NOW },
          status: "DRAFT",
          targetingCriteria: {
            include: {
              and: [
                {
                  or: {
                    "urn:li:adTargetingFacet:locations": [
                      "urn:li:geo:102095887",
                    ],
                  },
                },
              ],
            },
          },
          type: "SPONSORED_UPDATES",
          unitCost: usd("2"),
        },
        method: "POST",
        path: `${base}/adCampaigns`,
      },
      {
        body: {
          creative: {
            campaign: "urn:li:sponsoredCampaign:401",
            inlineContent: {
              post: {
                adContext: { dscAdAccount: account, dscStatus: "ACTIVE" },
                author: organizationUrn,
                commentary: "Intro",
                content: {
                  media: { id: "urn:li:image:D4E701", title: "Headline" },
                },
                contentCallToActionLabel: "LEARN_MORE",
                contentLandingPage: "https://www.example.test/offer",
                isReshareDisabledByAuthor: false,
                lifecycleState: "PUBLISHED",
                visibility: "PUBLIC",
              },
            },
            intendedStatus: "DRAFT",
            name: "Ad one",
          },
        },
        method: "POST",
        path: `${base}/creatives`,
      },
      {
        body: {
          campaign: "urn:li:sponsoredCampaign:401",
          content: { reference: "urn:li:share:7001" },
          intendedStatus: "DRAFT",
        },
        method: "POST",
        path: `${base}/creatives`,
      },
      {
        body: { patch: { $set: { dailyBudget: usd("7") } } },
        method: "POST",
        path: `${base}/adCampaigns/401`,
      },
      {
        body: { patch: { $set: { name: "Renamed" } } },
        method: "POST",
        path: `${base}/adCampaignGroups/501`,
      },
      {
        body: { patch: { $set: { intendedStatus: "PAUSED" } } },
        method: "POST",
        path: `${base}/creatives/urn:li:sponsoredCreative:601`,
      },
      {
        body: undefined,
        method: "DELETE",
        path: `${base}/adCampaigns/703`,
      },
    ]);
  });

  it("sends no field LinkedIn documents as read-only on any create or update", async () => {
    const writes = await sendEveryWrite();
    for (const { body, path } of writes) {
      const object =
        /\/(?<kind>adCampaignGroups|adCampaigns|creatives)\b/u.exec(path)
          ?.groups?.kind;
      if (!(object && isRecord(body))) {
        continue;
      }
      const entity = isRecord(body.patch)
        ? (body.patch.$set as Entity)
        : ((body.creative as Entity | undefined) ?? body);
      const sent = Object.keys(entity);
      expect({
        path,
        readOnly: sent.filter((key) => READ_ONLY[object]?.includes(key)),
      }).toStrictEqual({ path, readOnly: [] });
    }
  });
});

describe("LinkedIn Code Mode deleteCampaign (#3149)", () => {
  /**
   * A DRAFT campaign in a DRAFT group, like the #3149 live test's. It needs
   * no earlier Loop create: a nonprofit can remove a draft it started in
   * Campaign Manager the same way.
   */
  function draftInDraftGroup() {
    const linkedIn = fakeLinkedIn();
    linkedIn.campaigns.set("403", {
      account,
      campaignGroup: "urn:li:sponsoredCampaignGroup:501",
      id: 403,
      name: "DELETE ME",
      status: "DRAFT",
    });
    return linkedIn;
  }

  it("deletes an owned DRAFT campaign with one read, the delete and one readback", async () => {
    const linkedIn = draftInDraftGroup();
    const { mismatch, prepared, result } = await runWrite(
      linkedIn,
      "deleteCampaign",
      { campaignId: "403" }
    );
    expect(result.value).toStrictEqual({ id: "403", status: "DELETED" });
    expect(mismatch).toBeUndefined();
    expect(result.verification?.observed?.()).toStrictEqual({
      statusAfter: "DELETED",
    });
    expect(prepared).toMatchObject({
      history: { statusBefore: "DRAFT", statusRequested: "DELETED" },
      objectId: "403",
      parentId: "501",
    });
    expect(linkedIn.campaigns.has("403")).toBeFalsy();
    expect(linkedIn.requests).toStrictEqual([
      `GET ${base}/adCampaigns/403`,
      `DELETE ${base}/adCampaigns/403`,
      `GET ${base}/adCampaigns/403`,
    ]);
  });

  /** Runs the delete, then answers its readback with `readback`. */
  async function deleteThenRead(readback: Entity) {
    const linkedIn = draftInDraftGroup();
    const prepared = await write("deleteCampaign").prepare(linkedIn.context, {
      campaignId: "403",
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const result = await prepared.run();
    linkedIn.override(`GET ${base}/adCampaigns/403`, () =>
      Response.json(readback)
    );
    const field = await result.verification?.unverifiedField();
    return {
      field,
      history: prepared.history,
      observed: result.verification?.observed?.(),
      value: result.value,
    };
  }

  const draft403 = {
    account,
    campaignGroup: "urn:li:sponsoredCampaignGroup:501",
    id: 403,
    name: "DELETE ME",
  };
  const noAccount = {
    campaignGroup: draft403.campaignGroup,
    id: 403,
    name: draft403.name,
  };

  // The request is recorded before the send; what the readback observes is
  // reported separately, so pending, still-DRAFT and deleted never blur.
  it.each([
    [
      "still DRAFT",
      { ...draft403, status: "DRAFT" },
      {
        field: "status",
        observed: { statusAfter: "DRAFT" },
        status: undefined,
      },
    ],
    [
      "PENDING_DELETION",
      { ...draft403, status: "PENDING_DELETION" },
      {
        field: undefined,
        observed: { statusAfter: "PENDING_DELETION" },
        status: "PENDING_DELETION",
      },
    ],
    [
      "REMOVED",
      { ...draft403, status: "REMOVED" },
      {
        field: undefined,
        observed: { statusAfter: "REMOVED" },
        status: "DELETED",
      },
    ],
    // A readback about another object never confirms or records anything.
    [
      "another campaign",
      { ...draft403, id: 999, status: "REMOVED" },
      { field: "id", observed: undefined, status: undefined },
    ],
    [
      "another account",
      { ...draft403, account: otherAccount, status: "REMOVED" },
      { field: "account", observed: undefined, status: undefined },
    ],
    [
      "no account",
      { ...noAccount, status: "REMOVED" },
      { field: "account", observed: undefined, status: undefined },
    ],
  ] as const)(
    "reads a deleted campaign back as %s",
    async (_label, readback, expected) => {
      const {
        field,
        history: recorded,
        observed,
        value,
      } = await deleteThenRead(readback);
      expect(field).toBe(expected.field);
      expect(observed).toStrictEqual(expected.observed);
      expect(value).toStrictEqual({
        id: "403",
        ...(expected.status ? { status: expected.status } : {}),
      });
      expect(recorded).toStrictEqual({
        statusBefore: "DRAFT",
        statusRequested: "DELETED",
      });
    }
  );

  it.each(["PAUSED", "ACTIVE", "ARCHIVED"])(
    "refuses a %s campaign after its one account-scoped read",
    async (status) => {
      const linkedIn = draftInDraftGroup();
      const campaign = linkedIn.campaigns.get("403") ?? {};
      campaign.status = status;
      await expect(
        refusal(
          write("deleteCampaign").prepare(linkedIn.context, {
            campaignId: "403",
          })
        )
      ).resolves.toMatchObject({
        code: "invalid_input",
        inputMessage: expect.stringContaining("only a DRAFT campaign"),
      });
      expect(linkedIn.requests).toStrictEqual([`GET ${base}/adCampaigns/403`]);
    }
  );

  it("refuses another account's DRAFT campaign after its one account-scoped read", async () => {
    const linkedIn = fakeLinkedIn();
    const foreign = linkedIn.campaigns.get("402") ?? {};
    foreign.status = "DRAFT";
    await expect(
      refusal(
        write("deleteCampaign").prepare(linkedIn.context, {
          campaignId: "402",
        })
      )
    ).resolves.toMatchObject({ code: "target_unverified" });
    expect(linkedIn.requests).toStrictEqual([`GET ${base}/adCampaigns/402`]);
  });

  it("passes LinkedIn's refusal through when the campaign left DRAFT after the read", async () => {
    const linkedIn = draftInDraftGroup();
    const prepared = await write("deleteCampaign").prepare(linkedIn.context, {
      campaignId: "403",
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const campaign = linkedIn.campaigns.get("403") ?? {};
    campaign.status = "PAUSED";
    await expect(refusal(prepared.run())).resolves.toMatchObject({
      code: "provider_refused",
      providerRequestId: "trace-synthetic",
    });
    expect(linkedIn.campaigns.has("403")).toBeTruthy();
  });

  it("documents delete for a DRAFT campaign and no longer says archive is the only way", () => {
    expect(write("updateCampaign").description).toContain("deleteCampaign");
    expect(write("deleteCampaign").description).toContain("DRAFT");
  });
});

describe("LinkedIn Code Mode readback identity (#3149)", () => {
  type Kind = "adCampaignGroups" | "adCampaigns" | "creatives";
  const writes: [string, Kind, Entity][] = [
    ["createCampaignGroup", "adCampaignGroups", { name: "Spring" }],
    [
      "createCampaign",
      "adCampaigns",
      {
        campaignGroupId: "501",
        dailyBudget: 5,
        maxCpc: 2,
        name: "Fall",
        objectiveType: "ENGAGEMENT",
        targetingCriteria: geo,
      },
    ],
    [
      "createCreative",
      "creatives",
      { campaignId: "401", postUrn: "urn:li:share:7001" },
    ],
    ["updateCampaign", "adCampaigns", { campaignId: "401", dailyBudget: 7 }],
    [
      "updateCampaignGroup",
      "adCampaignGroups",
      { campaignGroupId: "501", name: "Renamed" },
    ],
    ["updateCreative", "creatives", { creativeId: "601", status: "PAUSED" }],
  ];
  const readbacks = [
    ["another id", "id"],
    ["another account", "account"],
    ["no account", "account"],
  ] as const;

  it.each(
    writes.flatMap(([name, kind, input]) =>
      readbacks.map(
        ([variant, field]) => [name, variant, kind, input, field] as const
      )
    )
  )(
    "%s reads back %s as unverified",
    async (name, variant, kind, input, field) => {
      const linkedIn = fakeLinkedIn();
      const prepared = await write(
        name as keyof typeof linkedInCodeModeInventory
      ).prepare(linkedIn.context, input);
      if ("activation" in prepared) {
        throw new TypeError("Expected a single write");
      }
      const result = await prepared.run();
      const objectId = result.verification?.objectId ?? "";
      const key =
        kind === "creatives"
          ? `urn:li:sponsoredCreative:${objectId}`
          : objectId;
      const store = {
        adCampaignGroups: linkedIn.groups,
        adCampaigns: linkedIn.campaigns,
        creatives: linkedIn.creatives,
      }[kind];
      const { account: _owner, ...unowned } = stored(store, key);
      const readback = {
        "another account": { ...unowned, account: otherAccount },
        "another id": {
          ...unowned,
          account,
          id: kind === "creatives" ? "urn:li:sponsoredCreative:999" : 999,
        },
        "no account": unowned,
      }[variant];
      linkedIn.override(`GET ${base}/${kind}/${key}`, () =>
        Response.json(readback)
      );
      await expect(result.verification?.unverifiedField()).resolves.toBe(field);
    }
  );

  it("does not verify an inline creative whose dark post reads back as another post", async () => {
    const linkedIn = fakeLinkedIn();
    const upload = await runWrite(linkedIn, "uploadImage", {
      imageUrl: "https://assets.example.test/ad.png",
      sha256: imageSha,
    });
    const { imageUrn } = upload.result.value as { imageUrn: string };
    const prepared = await write("createInlineImageCreative").prepare(
      linkedIn.context,
      {
        callToAction: "LEARN_MORE",
        campaignId: "401",
        headline: "Headline",
        imageUrn,
        introText: "Intro",
        landingPageUrl: "https://www.example.test/offer",
        name: "Ad one",
        tracking: false,
      }
    );
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const result = await prepared.run();
    await expect(
      result.verification?.unverifiedField()
    ).resolves.toBeUndefined();
    const post = linkedIn.posts.get("urn:li:share:7002") ?? {};
    linkedIn.override("GET /rest/posts/urn:li:share:7002", () =>
      Response.json({ ...post, id: "urn:li:share:7999" })
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe(
      "postUrn"
    );
  });

  it("does not verify an upload whose readback is another image", async () => {
    const linkedIn = fakeLinkedIn();
    const prepared = await write("uploadImage").prepare(linkedIn.context, {
      imageUrl: "https://assets.example.test/ad.png",
      sha256: imageSha,
    });
    if ("activation" in prepared) {
      throw new TypeError("Expected a single write");
    }
    const result = await prepared.run();
    const { imageUrn } = result.value as { imageUrn: string };
    linkedIn.override(`GET /rest/images/${imageUrn}`, () =>
      Response.json({ id: "urn:li:image:D4E999", owner: organizationUrn })
    );
    await expect(result.verification?.unverifiedField()).resolves.toBe("id");
  });
});
