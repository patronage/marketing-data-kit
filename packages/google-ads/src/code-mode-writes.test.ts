import { describe, expect, it, vi } from "vitest";

import type { GoogleCodeModeWriteContext } from "./code-mode.js";
import {
  classifyGoogleCodeModeError,
  googleCodeModeInventory,
} from "./code-mode.js";
import { createGoogleAdsClient } from "./index.js";

// Synthetic identifiers only: no live provider, no real token.
const CUSTOMER = "7000000001";
const prefix = `customers/${CUSTOMER}`;

type Entity = Record<string, unknown>;

/** The id after a collection in a resource name, such as `401` or `501~9`. */
const tail = (name: unknown) => String(name).split("/").at(-1) ?? "";

const idIn = (query: string, field: string) =>
  new RegExp(
    `${field.replaceAll(".", String.raw`\.`)} = (?<id>\\d+)`,
    "u"
  ).exec(query)?.groups?.id;

const namesIn = (query: string) =>
  [...query.matchAll(/'(?<name>customers\/[^']+)'/gu)].map(
    (match) => match.groups?.name ?? ""
  );

/**
 * An in-memory Google Ads customer behind the real REST client: searches
 * answer the GAQL shapes the Code Mode writes read, and a mutate applies its
 * operations all or nothing. `afterMutate` changes what a readback sees;
 * `failNext` answers the next request on a path instead.
 */
function fakeGoogleAds() {
  const customer = {
    currencyCode: "USD",
    id: CUSTOMER,
    timeZone: "America/New_York",
  };
  const budgets = new Map<string, Entity>([
    [
      "301",
      {
        amountMicros: "50000000",
        deliveryMethod: "STANDARD",
        explicitlyShared: false,
        period: "DAILY",
        resourceName: `${prefix}/campaignBudgets/301`,
        type: "STANDARD",
      },
    ],
  ]);
  const campaigns = new Map<string, Entity>([
    [
      "401",
      {
        advertisingChannelType: "SEARCH",
        biddingStrategyType: "TARGET_SPEND",
        campaignBudget: `${prefix}/campaignBudgets/301`,
        endDateTime: "2027-03-31 23:59:59",
        experimentType: "BASE",
        id: "401",
        name: "Spring drive",
        resourceName: `${prefix}/campaigns/401`,
        startDateTime: "2026-12-01 00:00:00",
        status: "PAUSED",
        targetSpend: { cpcBidCeilingMicros: "2000000" },
      },
    ],
    [
      "402",
      {
        advertisingChannelType: "SEARCH",
        biddingStrategyType: "MANUAL_CPC",
        campaignBudget: `${prefix}/campaignBudgets/301`,
        endDateTime: "2026-12-10 23:59:59",
        experimentType: "BASE",
        id: "402",
        manualCpc: {},
        name: "Ended drive",
        resourceName: `${prefix}/campaigns/402`,
        startDateTime: "2026-11-01 00:00:00",
        status: "ENABLED",
      },
    ],
  ]);
  const campaignCriteria = new Map<string, Entity>();
  const adGroups = new Map<string, Entity>([
    [
      "501",
      {
        campaign: `${prefix}/campaigns/402`,
        cpcBidMicros: "1500000",
        id: "501",
        name: "Volunteers",
        resourceName: `${prefix}/adGroups/501`,
        status: "PAUSED",
        type: "SEARCH_STANDARD",
      },
    ],
    [
      "502",
      {
        campaign: `${prefix}/campaigns/401`,
        cpcBidMicros: "10000",
        id: "502",
        name: "Donors",
        resourceName: `${prefix}/adGroups/502`,
        status: "PAUSED",
        type: "SEARCH_STANDARD",
      },
    ],
  ]);
  const adGroupCriteria = new Map<string, Entity>([
    [
      "502~901",
      {
        keyword: { matchType: "PHRASE", text: "donate today" },
        negative: false,
        resourceName: `${prefix}/adGroupCriteria/502~901`,
        status: "ENABLED",
        type: "KEYWORD",
      },
    ],
    [
      "502~902",
      {
        keyword: { matchType: "EXACT", text: "free" },
        negative: true,
        resourceName: `${prefix}/adGroupCriteria/502~902`,
        status: "ENABLED",
        type: "KEYWORD",
      },
    ],
    // A Manual CPC ad group's keyword that takes the ad group's bid.
    [
      "501~903",
      {
        keyword: { matchType: "EXACT", text: "food bank shifts" },
        negative: false,
        resourceName: `${prefix}/adGroupCriteria/501~903`,
        status: "ENABLED",
        type: "KEYWORD",
      },
    ],
  ]);
  const adGroupAds = new Map<string, Entity>([
    [
      "502~801",
      {
        ad: {
          finalUrls: ["https://example.test/give"],
          id: "801",
          resourceName: `${prefix}/ads/801`,
          type: "RESPONSIVE_SEARCH_AD",
        },
        resourceName: `${prefix}/adGroupAds/502~801`,
        status: "ENABLED",
      },
    ],
  ]);
  const sharedSets = new Map<string, Entity>();
  const sharedCriteria = new Map<string, Entity>();
  const campaignSharedSets = new Map<string, Entity>();
  const assets = new Map<string, Entity>();
  const campaignAssets = new Map<string, Entity>();
  const mutates: unknown[][] = [];
  const failures: [string, () => Response][] = [];
  const hooks: (() => void)[] = [];
  let next = 1000;
  const headers = { "request-id": "trace-synthetic" };

  function campaignRow(campaign: Entity) {
    return {
      campaign,
      campaignBudget: budgets.get(tail(campaign.campaignBudget)) ?? {},
      customer: { currencyCode: customer.currencyCode, id: customer.id },
    };
  }

  const liveRows = (
    query: string,
    key: string,
    entities: Map<string, Entity>
  ) =>
    [...entities.values()]
      .filter((entity) => {
        const names = namesIn(query);
        if (names.length > 0) {
          return names.includes(String(entity.resourceName));
        }
        const parent =
          /(?:campaign|ad_group|shared_set)\.id = (?<id>\d+)/u.exec(query)
            ?.groups?.id;
        return tail(entity.resourceName).startsWith(`${parent}~`);
      })
      .filter(
        (entity) =>
          !query.includes("!= 'REMOVED'") || entity.status !== "REMOVED"
      )
      // Google adds the customer to a row whose query selects its fields.
      .map((entity) => ({
        [key]: entity,
        ...(query.includes("customer.currency_code")
          ? { customer: { currencyCode: customer.currencyCode } }
          : {}),
      }));
  const owner = () => ({
    currencyCode: customer.currencyCode,
    id: customer.id,
  });

  // One reader per GAQL resource the Code Mode writes query.
  const readers: Record<string, (query: string) => Entity[]> = {
    ad_group: (query) => {
      const adGroup = adGroups.get(idIn(query, "ad_group.id") ?? "");
      const campaign = adGroup && campaigns.get(tail(adGroup.campaign));
      return adGroup && campaign
        ? [{ adGroup, campaign, customer: owner() }]
        : [];
    },
    ad_group_ad: (query) => {
      const adId = idIn(query, "ad_group_ad.ad.id");
      if (!adId) {
        return liveRows(query, "adGroupAd", adGroupAds);
      }
      return [...adGroupAds.values()]
        .filter(
          (entity) =>
            (entity.ad as Entity).id === adId && entity.status !== "REMOVED"
        )
        .map((adGroupAd) => ({ adGroupAd }));
    },
    ad_group_criterion: (query) =>
      liveRows(query, "adGroupCriterion", adGroupCriteria),
    campaign: (query) => {
      const campaign = campaigns.get(idIn(query, "campaign.id") ?? "");
      return campaign ? [campaignRow(campaign)] : [];
    },
    campaign_asset: (query) => {
      const names = namesIn(query);
      return [...campaignAssets.values()]
        .filter((link) => names.includes(String(link.resourceName)))
        .map((campaignAsset) => ({
          asset: assets.get(tail(campaignAsset.asset)) ?? {},
          campaignAsset,
        }));
    },
    campaign_criterion: (query) =>
      liveRows(query, "campaignCriterion", campaignCriteria),
    campaign_shared_set: (query) => {
      const setName = `${prefix}/sharedSets/${idIn(query, "shared_set.id")}`;
      return [...campaignSharedSets.values()]
        .filter((link) => link.sharedSet === setName)
        .map((campaignSharedSet) => ({ campaignSharedSet }));
    },
    customer: () => [{ customer }],
    shared_criterion: (query) =>
      liveRows(query, "sharedCriterion", sharedCriteria),
    shared_set: (query) => {
      const set = sharedSets.get(idIn(query, "shared_set.id") ?? "");
      return set ? [{ sharedSet: set }] : [];
    },
  };

  function search(query: string): Entity[] {
    const from = /FROM (?<table>\w+)/u.exec(query)?.groups?.table ?? "";
    const reader = readers[from];
    if (!reader) {
      throw new Error(`Unexpected synthetic query ${query}`);
    }
    return reader(query);
  }

  interface Created {
    entity: Entity;
    resolve: (value: unknown) => unknown;
    temps: Map<string, string>;
  }

  /** Stores a created object under a new id; its resource name. */
  function store(
    target: Map<string, Entity>,
    collection: string,
    name: string,
    { entity, temps }: Created,
    fields: Entity
  ) {
    next += 1;
    const real = `${prefix}/${collection}/${name}${next}`;
    temps.set(String(entity.resourceName), real);
    target.set(tail(real), { ...entity, ...fields, resourceName: real });
    return real;
  }

  const criterionType = (entity: Entity) => {
    if (entity.location) {
      return "LOCATION";
    }
    return entity.language ? "LANGUAGE" : "KEYWORD";
  };

  // One creator per mutate operation the Code Mode writes send.
  const creators: Record<string, (input: Created) => string> = {
    adGroupAdOperation: (input) => {
      next += 1;
      const adGroupId = tail(input.resolve(input.entity.adGroup));
      const real = `${prefix}/adGroupAds/${adGroupId}~${next}`;
      adGroupAds.set(tail(real), {
        ad: {
          ...(input.entity.ad as Entity),
          id: String(next),
          resourceName: `${prefix}/ads/${next}`,
          type: "RESPONSIVE_SEARCH_AD",
        },
        resourceName: real,
        status: input.entity.status,
      });
      return real;
    },
    adGroupCriterionOperation: (input) =>
      store(
        adGroupCriteria,
        "adGroupCriteria",
        `${tail(input.resolve(input.entity.adGroup))}~`,
        input,
        {
          adGroup: input.resolve(input.entity.adGroup),
          negative: input.entity.negative === true,
          status: input.entity.status ?? "ENABLED",
          type: "KEYWORD",
        }
      ),
    adGroupOperation: (input) =>
      store(adGroups, "adGroups", "", input, {
        cpcBidMicros: input.entity.cpcBidMicros ?? "10000",
        id: String(next + 1),
      }),
    assetOperation: (input) => store(assets, "assets", "", input, {}),
    campaignAssetOperation: ({ entity, resolve }) => {
      const asset = String(resolve(entity.asset));
      const real = `${prefix}/campaignAssets/${tail(entity.campaign)}~${tail(asset)}~${String(entity.fieldType)}`;
      campaignAssets.set(tail(real), {
        ...entity,
        asset,
        resourceName: real,
        status: "ENABLED",
      });
      return real;
    },
    campaignBudgetOperation: (input) =>
      store(budgets, "campaignBudgets", "", input, {
        period: "DAILY",
        type: "STANDARD",
      }),
    campaignCriterionOperation: (input) =>
      store(
        campaignCriteria,
        "campaignCriteria",
        `${tail(input.resolve(input.entity.campaign))}~`,
        input,
        {
          negative: input.entity.negative === true,
          status: "ENABLED",
          type: criterionType(input.entity),
        }
      ),
    campaignOperation: (input) => {
      const manual = input.entity.manualCpc !== undefined;
      return store(campaigns, "campaigns", "", input, {
        biddingStrategyType: manual ? "MANUAL_CPC" : "TARGET_SPEND",
        campaignBudget: input.resolve(input.entity.campaignBudget),
        experimentType: "BASE",
        id: String(next + 1),
        // Google's REST JSON leaves out a false enhancedCpcEnabled.
        ...(manual ? { manualCpc: {} } : {}),
      });
    },
    campaignSharedSetOperation: (input) =>
      store(
        campaignSharedSets,
        "campaignSharedSets",
        `${tail(input.entity.campaign)}~`,
        input,
        { sharedSet: input.resolve(input.entity.sharedSet), status: "ENABLED" }
      ),
    sharedCriterionOperation: (input) =>
      store(
        sharedCriteria,
        "sharedCriteria",
        `${tail(input.resolve(input.entity.sharedSet))}~`,
        input,
        { type: "KEYWORD" }
      ),
    sharedSetOperation: (input) =>
      store(sharedSets, "sharedSets", "", input, { status: "ENABLED" }),
  };

  const updatable: Record<string, Map<string, Entity>> = {
    adGroupCriterionOperation: adGroupCriteria,
    adGroupOperation: adGroups,
    campaignBudgetOperation: budgets,
    campaignOperation: campaigns,
  };

  function updateEntity(kind: string, update: Entity) {
    if (kind === "adOperation") {
      const entry = [...adGroupAds.values()].find(
        (item) => (item.ad as Entity).resourceName === update.resourceName
      );
      Object.assign((entry?.ad as Entity) ?? {}, update);
      return;
    }
    Object.assign(
      updatable[kind]?.get(tail(update.resourceName)) ?? {},
      update
    );
  }

  function applyOne(operation: unknown, temps: Map<string, string>): Entity {
    const resolve = (value: unknown) => temps.get(String(value)) ?? value;
    const [[kind, body]] = Object.entries(operation as Entity) as [
      [string, { create?: Entity; remove?: string; update?: Entity }],
    ];
    const result = (name: string) => ({
      [`${kind.replace(/Operation$/u, "")}Result`]: { resourceName: name },
    });
    if (body.remove) {
      const target = adGroupCriteria.get(tail(body.remove));
      Object.assign(target ?? {}, { status: "REMOVED" });
      return result(body.remove);
    }
    if (body.update) {
      updateEntity(kind, body.update);
      return result(String(body.update.resourceName));
    }
    const creator = creators[kind];
    if (!creator) {
      throw new Error(`Unexpected synthetic operation ${kind}`);
    }
    return result(creator({ entity: { ...body.create }, resolve, temps }));
  }

  function apply(operations: unknown[]): Entity[] {
    const temps = new Map<string, string>();
    return operations.map((operation) => applyOne(operation, temps));
  }

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const failure = failures.findIndex(([match]) => path.endsWith(match));
    if (failure !== -1) {
      const [[, reply]] = failures.splice(failure, 1) as [
        [string, () => Response],
      ];
      return reply();
    }
    const body = JSON.parse(String(init?.body)) as Entity;
    if (path.endsWith("googleAds:search")) {
      return Response.json(
        { results: search(String(body.query)) },
        { headers }
      );
    }
    if (path.endsWith("googleAds:mutate")) {
      const operations = body.mutateOperations as unknown[];
      mutates.push(operations);
      const responses = apply(operations);
      for (const hook of hooks.splice(0)) {
        hook();
      }
      return Response.json(
        { mutateOperationResponses: responses },
        { headers: { "request-id": "trace-write" } }
      );
    }
    throw new Error(`Unexpected synthetic request ${path}`);
  });

  const client = createGoogleAdsClient({
    auth: { getAccessToken: async () => "synthetic-access" },
    fetch: transport,
    readRetry: { sleep: async () => {} },
  });

  return {
    adGroupAds,
    adGroupCriteria,
    adGroups,
    afterMutate: (hook: () => void) => hooks.push(hook),
    assets,
    budgets,
    campaignAssets,
    campaignCriteria,
    campaignSharedSets,
    campaigns,
    client,
    customer,
    failNext: (pathEnd: string, reply: () => Response) =>
      failures.push([pathEnd, reply]),
    mutates,
    sharedCriteria,
    sharedSets,
    transport,
  };
}

// 12:00 in New York: 2026-12-13 is today in the account's time zone.
const NOW = Date.parse("2026-12-13T17:00:00Z");
type WriteName =
  | "addAdGroupNegativeKeywords"
  | "addCampaignAssets"
  | "addCampaignNegativeKeywords"
  | "addKeywords"
  | "createAdGroup"
  | "createCampaign"
  | "createNegativeKeywordList"
  | "removeKeywords"
  | "updateAd"
  | "updateAdGroup"
  | "updateCampaign"
  | "updateKeyword";

function setup() {
  const google = fakeGoogleAds();
  const context: GoogleCodeModeWriteContext = {
    client: google.client,
    customerId: CUSTOMER,
    now: () => NOW,
  };
  return { context, google };
}

/** Prepares, sends and verifies one write, as the Loop host does. */
async function execute(
  name: WriteName,
  context: GoogleCodeModeWriteContext,
  input: unknown
) {
  const prepared = await googleCodeModeInventory[name].prepare(context, input);
  const result = await prepared.run();
  const field = await result.verification?.unverifiedField();
  return { field, prepared, result };
}

/** The safe projection the host records for a failed write. */
const failure = (promise: Promise<unknown>) =>
  promise.then(() => {
    throw new Error("expected the write to fail");
  }, classifyGoogleCodeModeError);

const campaignInput = {
  bidding: "MAXIMIZE_CLICKS",
  dailyBudget: 40,
  endDate: "2027-01-31",
  languages: ["1003"],
  locations: ["2124"],
  maxCpc: 2.5,
  name: "Campaña de voluntarios",
  negativeKeywords: [{ matchType: "PHRASE", text: "jobs" }],
  startDate: "2026-12-14",
};

describe("Google Ads Code Mode writes", () => {
  it("creates a paused Search campaign in one write and verifies it on readback", async () => {
    const { context, google } = setup();
    const { field, result } = await execute(
      "createCampaign",
      context,
      campaignInput
    );
    expect(field).toBeUndefined();
    expect(google.mutates).toHaveLength(1);
    const [operations] = google.mutates;
    expect(operations).toHaveLength(5);
    const campaign = [...google.campaigns.values()].at(-1);
    expect(campaign).toMatchObject({
      containsEuPoliticalAdvertising:
        "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      endDateTime: "2027-01-31 23:59:59",
      finalUrlSuffix:
        "utm_source=google&utm_medium=cpc&utm_campaign=Campa%C3%B1a%20de%20voluntarios",
      networkSettings: {
        targetContentNetwork: false,
        targetGoogleSearch: true,
        targetSearchNetwork: false,
      },
      startDateTime: "2026-12-14 00:00:00",
      status: "PAUSED",
      targetSpend: { cpcBidCeilingMicros: "2500000" },
    });
    expect(result).toMatchObject({
      providerRequestId: "trace-write",
      returnedObjectIds: [campaign?.id],
      success: true,
      verification: { field: "name", objectId: campaign?.id },
    });
  });

  it("verifies a manual CPC campaign, whose enhancedCpcEnabled Google leaves out", async () => {
    const { context } = setup();
    const { field } = await execute("createCampaign", context, {
      ...campaignInput,
      bidding: "MANUAL_CPC",
      maxCpc: undefined,
      tracking: false,
    });
    expect(field).toBeUndefined();
  });

  const lastCampaign = (google: ReturnType<typeof fakeGoogleAds>) =>
    [...google.campaigns.values()].at(-1) ?? {};
  const lastBudget = (google: ReturnType<typeof fakeGoogleAds>) =>
    [...google.budgets.values()].at(-1) ?? {};
  const addCriterion = (
    google: ReturnType<typeof fakeGoogleAds>,
    criterion: Record<string, unknown>
  ) => {
    const campaignId = String(lastCampaign(google).id);
    google.campaignCriteria.set(`${campaignId}~77`, {
      negative: false,
      resourceName: `${prefix}/campaignCriteria/${campaignId}~77`,
      status: "ENABLED",
      ...criterion,
    });
  };

  it.each([
    ["name", (g) => Object.assign(lastCampaign(g), { name: "Other" })],
    ["status", (g) => Object.assign(lastCampaign(g), { status: "ENABLED" })],
    [
      "advertisingChannelType",
      (g) =>
        Object.assign(lastCampaign(g), { advertisingChannelType: "DISPLAY" }),
    ],
    [
      "biddingStrategyType",
      (g) =>
        Object.assign(lastCampaign(g), {
          biddingStrategyType: "MAXIMIZE_CONVERSIONS",
        }),
    ],
    [
      "portfolioBiddingStrategy",
      (g) =>
        Object.assign(lastCampaign(g), {
          biddingStrategy: `${prefix}/biddingStrategies/9`,
        }),
    ],
    [
      "maxCpc",
      (g) =>
        Object.assign(lastCampaign(g), {
          targetSpend: { cpcBidCeilingMicros: "2600000" },
        }),
    ],
    ["maxCpc", (g) => Object.assign(lastCampaign(g), { targetSpend: {} })],
    // Money is the amount and the currency: a CAD readback is not USD.
    ["maxCpc", (g) => Object.assign(g.customer, { currencyCode: "CAD" })],
    [
      "dailyBudget",
      (g) => Object.assign(lastBudget(g), { amountMicros: "41000000" }),
    ],
    [
      "budgetDeliveryMethod",
      (g) => Object.assign(lastBudget(g), { deliveryMethod: "ACCELERATED" }),
    ],
    [
      "budgetExplicitlyShared",
      (g) => Object.assign(lastBudget(g), { explicitlyShared: true }),
    ],
    [
      "startDateTime",
      (g) =>
        Object.assign(lastCampaign(g), {
          startDateTime: "2026-12-15 00:00:00",
        }),
    ],
    [
      "endDateTime",
      (g) => Object.assign(lastCampaign(g), { endDateTime: undefined }),
    ],
    [
      "finalUrlSuffix",
      (g) => Object.assign(lastCampaign(g), { finalUrlSuffix: "utm_source=x" }),
    ],
    [
      "networkSettings",
      (g) =>
        Object.assign(lastCampaign(g), {
          networkSettings: {
            targetContentNetwork: false,
            targetGoogleSearch: true,
            targetSearchNetwork: true,
          },
        }),
    ],
    [
      "networkSettings",
      (g) =>
        Object.assign(lastCampaign(g), {
          networkSettings: {
            targetGoogleSearch: true,
            targetSearchNetwork: false,
          },
        }),
    ],
    [
      "geoTargetTypeSetting",
      (g) =>
        Object.assign(lastCampaign(g), {
          geoTargetTypeSetting: {
            negativeGeoTargetType: "PRESENCE",
            positiveGeoTargetType: "PRESENCE_OR_INTEREST",
          },
        }),
    ],
    [
      "containsEuPoliticalAdvertising",
      (g) =>
        Object.assign(lastCampaign(g), {
          containsEuPoliticalAdvertising: "CONTAINS_EU_POLITICAL_ADVERTISING",
        }),
    ],
    [
      "locations",
      (g) =>
        addCriterion(g, {
          location: { geoTargetConstant: "geoTargetConstants/2840" },
          type: "LOCATION",
        }),
    ],
    [
      "languages",
      (g) =>
        addCriterion(g, {
          language: { languageConstant: "languageConstants/1000" },
          type: "LANGUAGE",
        }),
    ],
    [
      "negativeKeywords",
      (g) =>
        addCriterion(g, {
          keyword: { matchType: "EXACT", text: "jobs" },
          negative: true,
          type: "KEYWORD",
        }),
    ],
    [
      "otherCriteria",
      (g) =>
        addCriterion(g, {
          location: { geoTargetConstant: "geoTargetConstants/2840" },
          negative: true,
          type: "LOCATION",
        }),
    ],
    [
      "otherCriteria",
      (g) => addCriterion(g, { bidModifier: 0, type: "DEVICE" }),
    ],
    [
      "otherCriteria",
      (g) => addCriterion(g, { bidModifier: 1.2, type: "DEVICE" }),
    ],
  ] as [string, (google: ReturnType<typeof fakeGoogleAds>) => void][])(
    "names %s when a new campaign's readback differs from what Loop sent",
    async (expected, tamper) => {
      const { context, google } = setup();
      google.afterMutate(() => tamper(google));
      const { field } = await execute("createCampaign", context, campaignInput);
      expect(field).toBe(expected);
      expect(google.mutates).toHaveLength(1);
    }
  );

  it.each([
    ["no bid modifier", {}],
    ["a 1.0 bid modifier", { bidModifier: 1 }],
  ])(
    "treats default DEVICE rows with %s as no extra targeting",
    async (_label, device) => {
      const { context, google } = setup();
      google.afterMutate(() => {
        const campaignId = String(lastCampaign(google).id);
        for (const n of [30_000, 30_001, 30_002]) {
          google.campaignCriteria.set(`${campaignId}~${n}`, {
            ...device,
            negative: false,
            resourceName: `${prefix}/campaignCriteria/${campaignId}~${n}`,
            status: "ENABLED",
            type: "DEVICE",
          });
        }
      });
      const { field } = await execute("createCampaign", context, campaignInput);
      expect(field).toBeUndefined();
      expect(google.mutates).toHaveLength(1);
    }
  );

  it.each([
    ["enhancedCpcEnabled", { enhancedCpcEnabled: true }],
    ["dailyBudget", undefined],
  ])(
    "names %s on a manual CPC campaign readback",
    async (expected, manualCpc) => {
      const { context, google } = setup();
      google.afterMutate(() =>
        manualCpc
          ? Object.assign(lastCampaign(google), { manualCpc })
          : Object.assign(google.customer, { currencyCode: "CAD" })
      );
      const { field } = await execute("createCampaign", context, {
        ...campaignInput,
        bidding: "MANUAL_CPC",
        maxCpc: undefined,
      });
      expect(field).toBe(expected);
    }
  );

  it.each([
    ["startDate", { startDate: "2026-12-12" }],
    ["endDate", { endDate: "2026-12-12", startDate: undefined }],
    ["currency", { currency: "CAD" }],
  ])(
    "refuses a campaign whose %s conflicts with the account before any write",
    async (named, change) => {
      const { context, google } = setup();
      await expect(
        failure(
          googleCodeModeInventory.createCampaign.prepare(context, {
            ...campaignInput,
            ...change,
          })
        )
      ).resolves.toMatchObject({
        code: "invalid_input",
        inputMessage: expect.stringContaining(named),
      });
      expect(google.mutates).toHaveLength(0);
    }
  );

  it.each([
    [{ maxCpc: undefined }, "maxCpc"],
    [{ bidding: "MANUAL_CPC" }, "maxCpc"],
    [{ maxCpc: 50 }, "maxCpc"],
    [{ name: "Split \uD83D" }, "name"],
    [{ name: "Nul\u0000name" }, "name"],
    [{ locations: ["2124", "2124"] }, "locations"],
    [{ endDate: "2026-12-13", startDate: "2026-12-14" }, "endDate"],
  ])("refuses an invalid campaign input %j by name", (change, named) => {
    const { inputSchema, invalidInputMessage } =
      googleCodeModeInventory.createCampaign;
    const parsed = inputSchema.safeParse({ ...campaignInput, ...change });
    expect(parsed.success).toBeFalsy();
    expect(parsed.error && invalidInputMessage(parsed.error)).toContain(named);
  });

  it("sets an owned campaign's budget and records the value before and after", async () => {
    const { context, google } = setup();
    const { field, prepared } = await execute("updateCampaign", context, {
      campaignId: "401",
      dailyBudget: 75,
    });
    expect(field).toBeUndefined();
    expect(prepared.history).toStrictEqual({
      dailyBudgetAfter: 75,
      dailyBudgetBefore: 50,
    });
    expect(google.budgets.get("301")?.amountMicros).toBe("75000000");
    expect(google.mutates[0]).toStrictEqual([
      {
        campaignBudgetOperation: {
          update: {
            amountMicros: "75000000",
            resourceName: `${prefix}/campaignBudgets/301`,
          },
          updateMask: "amount_micros",
        },
      },
    ]);
  });

  it("sets a Maximize Clicks ceiling and verifies the strategy it relies on", async () => {
    const { context, google } = setup();
    const ok = await execute("updateCampaign", context, {
      campaignId: "401",
      maxCpc: 3,
    });
    expect(ok.field).toBeUndefined();
    expect(ok.prepared.history).toStrictEqual({
      maxCpcAfter: 3,
      maxCpcBefore: 2,
    });
    google.afterMutate(() =>
      Object.assign(google.campaigns.get("401") ?? {}, {
        biddingStrategyType: "MAXIMIZE_CONVERSIONS",
      })
    );
    const changed = await execute("updateCampaign", context, {
      campaignId: "401",
      maxCpc: 3.5,
    });
    expect(changed.field).toBe("biddingStrategyType");
  });

  it.each([
    [
      "a ceiling on a Manual CPC campaign (lesson 5)",
      { campaignId: "402", maxCpc: 2 },
      "maxCpc",
    ],
    [
      "turning on a campaign whose end has passed (lesson 3)",
      { campaignId: "402", status: "ENABLED" },
      "status",
    ],
    [
      "another currency",
      { campaignId: "401", currency: "EUR", dailyBudget: 9 },
      "currency",
    ],
    [
      "an end before today",
      { campaignId: "401", endDate: "2026-12-12" },
      "endDate",
    ],
  ])("refuses %s before any write", async (_label, input, named) => {
    const { context, google } = setup();
    await expect(
      failure(googleCodeModeInventory.updateCampaign.prepare(context, input))
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining(named),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it.each([
    ["the end date alone", { endDate: "2027-01-01" }],
    ["the end date with a budget", { dailyBudget: 75, endDate: "2027-01-01" }],
  ])(
    "refuses extending an ended ENABLED campaign with %s before any write",
    async (_label, change) => {
      const { context, google } = setup();
      await expect(
        failure(
          googleCodeModeInventory.updateCampaign.prepare(context, {
            campaignId: "402",
            ...change,
          })
        )
      ).resolves.toMatchObject({
        code: "invalid_input",
        inputMessage: expect.stringContaining("send status PAUSED"),
      });
      expect(google.mutates).toHaveLength(0);
      expect(google.campaigns.get("402")?.endDateTime).toBe(
        "2026-12-10 23:59:59"
      );
      expect(google.budgets.get("301")?.amountMicros).toBe("50000000");
    }
  );

  it("extends an ended ENABLED campaign only with a pause it verifies", async () => {
    const { context, google } = setup();
    const ok = await execute("updateCampaign", context, {
      campaignId: "402",
      endDate: "2027-01-01",
      status: "PAUSED",
    });
    expect(ok.field).toBeUndefined();
    expect(google.campaigns.get("402")?.status).toBe("PAUSED");
    const second = setup();
    second.google.afterMutate(() =>
      Object.assign(second.google.campaigns.get("402") ?? {}, {
        status: "ENABLED",
      })
    );
    const unpaused = await execute("updateCampaign", second.context, {
      campaignId: "402",
      endDate: "2027-01-01",
      status: "PAUSED",
    });
    expect(unpaused.field).toBe("status");
  });

  it("names budgetId when the campaign no longer points at the edited budget", async () => {
    const { context, google } = setup();
    google.afterMutate(() => {
      google.budgets.set("302", {
        ...google.budgets.get("301"),
        resourceName: `${prefix}/campaignBudgets/302`,
      });
      Object.assign(google.campaigns.get("401") ?? {}, {
        campaignBudget: `${prefix}/campaignBudgets/302`,
      });
    });
    const { field } = await execute("updateCampaign", context, {
      campaignId: "401",
      dailyBudget: 75,
    });
    expect(field).toBe("budgetId");
    expect(google.mutates).toHaveLength(1);
  });

  it.each([
    ["an experiment", "EXPERIMENT"],
    ["a draft", "DRAFT"],
    ["a campaign whose type Google leaves out", undefined],
  ])(
    "refuses turning on an ad group under %s before any write",
    async (_label, experimentType) => {
      const { context, google } = setup();
      Object.assign(google.campaigns.get("401") ?? {}, {
        experimentType,
        status: "ENABLED",
      });
      await expect(
        failure(
          googleCodeModeInventory.updateAdGroup.prepare(context, {
            adGroupId: "502",
            status: "ENABLED",
          })
        )
      ).resolves.toMatchObject({
        code: "invalid_input",
        inputMessage: expect.stringContaining("experiment or draft"),
      });
      expect(google.mutates).toHaveLength(0);
    }
  );

  it("refuses a shared budget before any write", async () => {
    const { context, google } = setup();
    Object.assign(google.budgets.get("301") ?? {}, { explicitlyShared: true });
    await expect(
      failure(
        googleCodeModeInventory.updateCampaign.prepare(context, {
          campaignId: "401",
          dailyBudget: 60,
        })
      )
    ).resolves.toMatchObject({ code: "invalid_input" });
    expect(google.mutates).toHaveLength(0);
  });

  it("sends ENABLED alone and turns a live campaign on", async () => {
    const { context, google } = setup();
    expect(
      googleCodeModeInventory.updateCampaign.inputSchema.safeParse({
        campaignId: "401",
        dailyBudget: 60,
        status: "ENABLED",
      }).success
    ).toBeFalsy();
    const { field, prepared } = await execute("updateCampaign", context, {
      campaignId: "401",
      status: "ENABLED",
    });
    expect(field).toBeUndefined();
    expect(prepared.history).toStrictEqual({
      statusAfter: "ENABLED",
      statusBefore: "PAUSED",
    });
    expect(google.campaigns.get("401")?.status).toBe("ENABLED");
  });

  it.each([
    ["a campaign that is not in the account", "499"],
    ["a row from another customer", "401"],
  ])("refuses %s as target_unverified", async (_label, campaignId) => {
    const { context, google } = setup();
    if (campaignId === "401") {
      Object.assign(google.campaigns.get("401") ?? {}, {
        resourceName: "customers/7000000002/campaigns/401",
      });
    }
    await expect(
      failure(
        googleCodeModeInventory.updateCampaign.prepare(context, {
          campaignId,
          status: "PAUSED",
        })
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
    expect(google.mutates).toHaveLength(0);
  });

  it.each([
    [
      "a server error",
      () =>
        new Response("unavailable", {
          status: 503,
          headers: { "request-id": "trace-503" },
        }),
    ],
    [
      "a timeout",
      () =>
        new Response("timeout", {
          status: 408,
          headers: { "request-id": "trace-408" },
        }),
    ],
    [
      "a success without operation results",
      () => Response.json({}, { headers: { "request-id": "trace-empty" } }),
    ],
  ])("keeps %s ambiguous and never retries it", async (_label, reply) => {
    const { context, google } = setup();
    google.failNext("googleAds:mutate", reply);
    const prepared = await googleCodeModeInventory.updateCampaign.prepare(
      context,
      { campaignId: "401", status: "PAUSED" }
    );
    await expect(failure(prepared.run())).resolves.toMatchObject({
      code: "provider_ambiguous",
      providerRequestId: expect.stringMatching(/^trace-/u),
    });
    const mutateCalls = google.transport.mock.calls.filter(([url]) =>
      String(url).endsWith("googleAds:mutate")
    );
    expect(mutateCalls).toHaveLength(1);
  });

  it("leaves a failed readback to the host, which marks the whole object", async () => {
    const { context, google } = setup();
    const prepared = await googleCodeModeInventory.updateCampaign.prepare(
      context,
      { campaignId: "401", status: "PAUSED" }
    );
    const result = await prepared.run();
    google.failNext(
      "googleAds:search",
      () => new Response("denied", { status: 400 })
    );
    await expect(result.verification?.unverifiedField()).rejects.toThrow(
      "status 400"
    );
  });

  it("passes Google's refusal code, kind, status and a bounded message through", async () => {
    const { context, google } = setup();
    const refusal = (message: string) =>
      Response.json(
        {
          error: {
            code: 400,
            details: [
              {
                "@type":
                  "type.googleapis.com/google.ads.googleads.v24.errors.GoogleAdsFailure",
                errors: [
                  {
                    errorCode: {
                      campaignBudgetError:
                        "NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT",
                    },
                    message,
                  },
                ],
              },
            ],
            message: "Request contains an invalid argument.",
            status: "INVALID_ARGUMENT",
          },
        },
        { headers: { "request-id": "trace-refused" }, status: 400 }
      );
    google.failNext("googleAds:mutate", () =>
      refusal("The budget amount must be a multiple of the currency's unit.")
    );
    const prepared = await googleCodeModeInventory.updateCampaign.prepare(
      context,
      { campaignId: "401", dailyBudget: 12.34 }
    );
    await expect(failure(prepared.run())).resolves.toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "NON_MULTIPLE_OF_MINIMUM_CURRENCY_UNIT",
        message: "The budget amount must be a multiple of the currency's unit.",
        requestId: "trace-refused",
        status: 400,
        title: "campaignBudgetError",
      },
      providerRequestId: "trace-refused",
    });
    google.failNext("googleAds:mutate", () =>
      refusal("Resource https://example.test/secret?token=x is invalid")
    );
    const again = await googleCodeModeInventory.updateCampaign.prepare(
      context,
      { campaignId: "401", dailyBudget: 12.34 }
    );
    const classified = await failure(again.run());
    expect(classified).toMatchObject({ code: "provider_refused" });
    expect(JSON.stringify(classified)).not.toContain("example.test");
  });

  const adGroupInput = {
    ads: [
      {
        descriptions: ["Sign up to help this weekend.", "Every hour counts."],
        finalUrl: "https://example.test/volunteer",
        headlines: ["Volunteer today", "Help your neighbors", "Join us"],
        path1: "volunteer",
      },
    ],
    campaignId: "402",
    cpcBid: 1.75,
    keywords: [
      { matchType: "PHRASE", text: "volunteer near me" },
      { matchType: "EXACT", text: "food bank volunteer" },
    ],
    name: "Volunteers ES",
    negativeKeywords: [{ matchType: "PHRASE", text: "paid" }],
  };

  it("creates a paused ad group with its keywords, negatives and ads in one write", async () => {
    const { context, google } = setup();
    const { field, result } = await execute(
      "createAdGroup",
      context,
      adGroupInput
    );
    expect(field).toBeUndefined();
    expect(google.mutates[0]).toHaveLength(5);
    const adGroup = [...google.adGroups.values()].at(-1);
    expect(adGroup).toMatchObject({
      cpcBidMicros: "1750000",
      finalUrlSuffix:
        "utm_source=google&utm_medium=cpc&utm_campaign=Ended%20drive&utm_content=Volunteers%20ES",
      status: "PAUSED",
    });
    expect(result.value).toMatchObject({ id: adGroup?.id });
  });

  const lastAdGroupId = (google: ReturnType<typeof fakeGoogleAds>) =>
    String([...google.adGroups.values()].at(-1)?.id);

  it.each([
    [
      "keywords",
      (g) => {
        const id = lastAdGroupId(g);
        g.adGroupCriteria.set(`${id}~66`, {
          keyword: { matchType: "BROAD", text: "volunteer" },
          negative: false,
          resourceName: `${prefix}/adGroupCriteria/${id}~66`,
          status: "ENABLED",
          type: "KEYWORD",
        });
      },
    ],
    [
      "negativeKeywords",
      (g) => {
        const criterion = [...g.adGroupCriteria.values()].find(
          (entry) =>
            entry.negative === true &&
            String(entry.adGroup).endsWith(lastAdGroupId(g))
        );
        Object.assign(criterion ?? {}, {
          keyword: { matchType: "EXACT", text: "paid" },
        });
      },
    ],
    [
      "ads",
      (g) => {
        const ad = [...g.adGroupAds.values()].at(-1)?.ad as Record<
          string,
          unknown
        >;
        (ad.responsiveSearchAd as Record<string, unknown>).headlines = [
          { text: "Volunteer today" },
          { text: "Help your neighbors" },
          { text: "Donate" },
        ];
      },
    ],
    ["cpcBid", (g) => Object.assign(g.customer, { currencyCode: "CAD" })],
    [
      "status",
      (g) =>
        Object.assign([...g.adGroups.values()].at(-1) ?? {}, {
          status: "ENABLED",
        }),
    ],
    [
      "finalUrlSuffix",
      (g) =>
        Object.assign([...g.adGroups.values()].at(-1) ?? {}, {
          finalUrlSuffix: undefined,
        }),
    ],
  ] as [string, (google: ReturnType<typeof fakeGoogleAds>) => void][])(
    "names %s when a new ad group's readback differs",
    async (expected, tamper) => {
      const { context, google } = setup();
      google.afterMutate(() => tamper(google));
      const { field } = await execute("createAdGroup", context, adGroupInput);
      expect(field).toBe(expected);
    }
  );

  it.each([
    ["no bid under Manual CPC", { cpcBid: undefined }, "cpcBid"],
    ["a bid under Maximize Clicks (lesson 5)", { campaignId: "401" }, "cpcBid"],
    [
      "a negative that blocks the ad group's own keyword",
      { negativeKeywords: [{ matchType: "PHRASE", text: "food bank" }] },
      "negativeKeywords",
    ],
  ])("refuses %s before any write", async (_label, change, named) => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.createAdGroup.prepare(context, {
          ...adGroupInput,
          ...change,
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining(named),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("refuses turning on an ad group whose ENABLED campaign has ended (lesson 3)", async () => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.updateAdGroup.prepare(context, {
          adGroupId: "501",
          status: "ENABLED",
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("schedule has ended"),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("refuses an ad group bid under Maximize Clicks before any write (lesson 5)", async () => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.updateAdGroup.prepare(context, {
          adGroupId: "502",
          cpcBid: 2,
        })
      )
    ).resolves.toMatchObject({ code: "invalid_input" });
    expect(google.mutates).toHaveLength(0);
  });

  it("sets a Manual CPC ad group's bid and records it before and after", async () => {
    const { context, google } = setup();
    const { field, prepared } = await execute("updateAdGroup", context, {
      adGroupId: "501",
      cpcBid: 2,
      name: "Volunteers EN",
    });
    expect(field).toBeUndefined();
    expect(prepared.history).toStrictEqual({
      cpcBidAfter: 2,
      cpcBidBefore: 1.5,
      nameAfter: "Volunteers EN",
      nameBefore: "Volunteers",
    });
    expect(google.mutates[0]).toStrictEqual([
      {
        adGroupOperation: {
          update: {
            cpcBidMicros: "2000000",
            name: "Volunteers EN",
            resourceName: `${prefix}/adGroups/501`,
          },
          updateMask: "name,cpc_bid_micros",
        },
      },
    ]);
    google.afterMutate(() =>
      Object.assign(google.campaigns.get("402") ?? {}, {
        biddingStrategyType: "TARGET_SPEND",
      })
    );
    const changed = await execute("updateAdGroup", context, {
      adGroupId: "501",
      cpcBid: 2.25,
    });
    expect(changed.field).toBe("campaignBiddingStrategyType");
  });

  it("adds keywords and verifies each one", async () => {
    const { context, google } = setup();
    const ok = await execute("addKeywords", context, {
      adGroupId: "502",
      keywords: [{ matchType: "EXACT", text: "give monthly" }],
    });
    expect(ok.field).toBeUndefined();
    expect(ok.result.returnedObjectIds).toHaveLength(1);
    google.afterMutate(() => {
      const criterion = [...google.adGroupCriteria.values()].at(-1);
      Object.assign(criterion ?? {}, {
        keyword: { matchType: "BROAD", text: "give monthly" },
      });
    });
    const changed = await execute("addKeywords", context, {
      adGroupId: "502",
      keywords: [{ matchType: "EXACT", text: "give yearly" }],
    });
    expect(changed.field).toBe("keywords");
  });

  it("removes a positive keyword it read first and verifies it is gone", async () => {
    const { context, google } = setup();
    const { field } = await execute("removeKeywords", context, {
      adGroupId: "502",
      criterionIds: ["901"],
      expect: "positive",
    });
    expect(field).toBeUndefined();
    expect(google.adGroupCriteria.get("502~901")?.status).toBe("REMOVED");
  });

  it.each([
    ["the other kind of keyword", ["902"], "expect"],
    ["a criterion it cannot read", ["999"], "criterionIds"],
  ])("refuses removing %s with nothing sent", async (_label, ids, named) => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.removeKeywords.prepare(context, {
          adGroupId: "502",
          criterionIds: ids,
          expect: "positive",
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining(named),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("names a removal Google does not show as remainingKeywords", async () => {
    const { context, google } = setup();
    google.afterMutate(() =>
      Object.assign(google.adGroupCriteria.get("502~901") ?? {}, {
        status: "ENABLED",
      })
    );
    const { field } = await execute("removeKeywords", context, {
      adGroupId: "502",
      criterionIds: ["901"],
      expect: "positive",
    });
    expect(field).toBe("remainingKeywords");
  });

  // #2907: a Manual CPC keyword's own bid, keyword updates, and ad group
  // negatives on an existing ad group. Second use case: a Canadian
  // nonprofit's exact-match keywords that carry their own bids, in CAD.
  it("creates an ad group whose exact keywords carry their own CAD bids, verified by amount and currency", async () => {
    const { context, google } = setup();
    Object.assign(google.customer, { currencyCode: "CAD" });
    const { field } = await execute("createAdGroup", context, {
      ...adGroupInput,
      currency: "CAD",
      keywords: [
        { cpcBid: 2.4, matchType: "EXACT", text: "banque alimentaire" },
        { matchType: "EXACT", text: "food bank volunteer" },
      ],
    });
    expect(field).toBeUndefined();
    const adGroupName = String(
      [...google.adGroups.values()].at(-1)?.resourceName
    );
    const keywordOps = google.mutates[0]?.slice(1, 3);
    expect(keywordOps).toStrictEqual([
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: expect.any(String),
            cpcBidMicros: "2400000",
            keyword: { matchType: "EXACT", text: "banque alimentaire" },
            status: "ENABLED",
          },
        },
      },
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: expect.any(String),
            keyword: { matchType: "EXACT", text: "food bank volunteer" },
            status: "ENABLED",
          },
        },
      },
    ]);
    expect(
      [...google.adGroupCriteria.values()].filter(
        (entry) => entry.adGroup === adGroupName && entry.cpcBidMicros
      )
    ).toHaveLength(1);
  });

  it.each([
    [
      "a different amount",
      (g: ReturnType<typeof fakeGoogleAds>) =>
        Object.assign(
          [...g.adGroupCriteria.values()].find(
            (entry) => entry.cpcBidMicros === "2400000"
          ) ?? {},
          { cpcBidMicros: "2500000" }
        ),
    ],
    [
      "a bid on a keyword sent without one",
      (g: ReturnType<typeof fakeGoogleAds>) =>
        Object.assign(
          [...g.adGroupCriteria.values()].find(
            (entry) =>
              (entry.keyword as Entity).text === "food bank volunteer" &&
              String(entry.adGroup).endsWith(lastAdGroupId(g))
          ) ?? {},
          { cpcBidMicros: "1000000" }
        ),
    ],
  ])(
    "names keywords when a keyword bid reads back as %s",
    async (_label, tamper) => {
      const { context, google } = setup();
      google.afterMutate(() => tamper(google));
      const { field } = await execute("createAdGroup", context, {
        ...adGroupInput,
        keywords: [
          { cpcBid: 2.4, matchType: "EXACT", text: "banque alimentaire" },
          { matchType: "EXACT", text: "food bank volunteer" },
        ],
      });
      expect(field).toBe("keywords");
    }
  );

  it("refuses a keyword bid outside the campaign's own Manual CPC before any write", async () => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.createAdGroup.prepare(context, {
          ...adGroupInput,
          campaignId: "401",
          cpcBid: undefined,
          keywords: [{ cpcBid: 1, matchType: "EXACT", text: "give monthly" }],
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("keywords.cpcBid"),
    });
    await expect(
      failure(
        googleCodeModeInventory.addKeywords.prepare(context, {
          adGroupId: "502",
          keywords: [{ cpcBid: 1, matchType: "EXACT", text: "give monthly" }],
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("keywords.cpcBid"),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("adds a keyword with its own bid under Manual CPC and verifies the bid and the strategy", async () => {
    const { context, google } = setup();
    const ok = await execute("addKeywords", context, {
      adGroupId: "501",
      currency: "USD",
      keywords: [{ cpcBid: 2.25, matchType: "EXACT", text: "weekend shifts" }],
    });
    expect(ok.field).toBeUndefined();
    expect(google.mutates[0]).toStrictEqual([
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: `${prefix}/adGroups/501`,
            cpcBidMicros: "2250000",
            keyword: { matchType: "EXACT", text: "weekend shifts" },
            status: "ENABLED",
          },
        },
      },
    ]);
    google.afterMutate(() =>
      Object.assign(google.campaigns.get("402") ?? {}, {
        biddingStrategyType: "TARGET_SPEND",
      })
    );
    const changed = await execute("addKeywords", context, {
      adGroupId: "501",
      keywords: [{ cpcBid: 2.5, matchType: "EXACT", text: "evening shifts" }],
    });
    expect(changed.field).toBe("campaignBiddingStrategyType");
    await expect(
      failure(
        googleCodeModeInventory.addKeywords.prepare(context, {
          adGroupId: "501",
          currency: "CAD",
          keywords: [{ cpcBid: 1, matchType: "EXACT", text: "night shifts" }],
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("currency"),
    });
  });

  it("sets a keyword's own bid and pauses it, recording both before and after", async () => {
    const { context, google } = setup();
    const { field, prepared, result } = await execute(
      "updateKeyword",
      context,
      {
        adGroupId: "501",
        cpcBid: 2,
        criterionId: "903",
        status: "PAUSED",
      }
    );
    expect(field).toBeUndefined();
    expect(result.returnedObjectIds).toStrictEqual(["903"]);
    expect(prepared).toMatchObject({ objectId: "903", parentId: "501" });
    expect(prepared.history).toStrictEqual({
      cpcBidAfter: 2,
      cpcBidBefore: null,
      statusAfter: "PAUSED",
      statusBefore: "ENABLED",
    });
    expect(google.mutates[0]).toStrictEqual([
      {
        adGroupCriterionOperation: {
          update: {
            cpcBidMicros: "2000000",
            resourceName: `${prefix}/adGroupCriteria/501~903`,
            status: "PAUSED",
          },
          updateMask: "status,cpc_bid_micros",
        },
      },
    ]);
    google.afterMutate(() =>
      Object.assign(google.adGroupCriteria.get("501~903") ?? {}, {
        cpcBidMicros: "2000000",
      })
    );
    const again = await execute("updateKeyword", context, {
      adGroupId: "501",
      cpcBid: 2.75,
      criterionId: "903",
    });
    expect(again.prepared.history).toStrictEqual({
      cpcBidAfter: 2.75,
      cpcBidBefore: 2,
    });
    expect(again.field).toBe("cpcBid");
  });

  it("turns a keyword on with ENABLED alone", async () => {
    const { context, google } = setup();
    Object.assign(google.adGroupCriteria.get("502~901") ?? {}, {
      status: "PAUSED",
    });
    const { field } = await execute("updateKeyword", context, {
      adGroupId: "502",
      criterionId: "901",
      status: "ENABLED",
    });
    expect(field).toBeUndefined();
    expect(google.adGroupCriteria.get("502~901")).toMatchObject({
      status: "ENABLED",
    });
    expect(
      googleCodeModeInventory.updateKeyword.inputSchema.safeParse({
        adGroupId: "502",
        cpcBid: 1,
        criterionId: "901",
        status: "ENABLED",
      }).success
    ).toBeFalsy();
  });

  it.each([
    [
      "a negative",
      { adGroupId: "502", criterionId: "902", status: "PAUSED" },
      "criterionId",
    ],
    [
      "a missing keyword",
      { adGroupId: "502", criterionId: "999", status: "PAUSED" },
      "criterionId",
    ],
    [
      "a bid under Maximize Clicks",
      { adGroupId: "502", cpcBid: 1, criterionId: "901" },
      "cpcBid",
    ],
    [
      "ENABLED under an ended campaign",
      { adGroupId: "501", criterionId: "903", status: "ENABLED" },
      "schedule has ended",
    ],
    [
      "another currency",
      { adGroupId: "501", cpcBid: 1, criterionId: "903", currency: "CAD" },
      "currency",
    ],
  ])("refuses updating %s before any write", async (_label, input, named) => {
    const { context, google } = setup();
    await expect(
      failure(googleCodeModeInventory.updateKeyword.prepare(context, input))
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining(named),
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("adds ad group negatives to an existing ad group and verifies them exactly", async () => {
    const { context, google } = setup();
    const ok = await execute("addAdGroupNegativeKeywords", context, {
      adGroupId: "502",
      keywords: [{ matchType: "EXACT", text: "donation receipt" }],
    });
    expect(ok.field).toBeUndefined();
    expect(ok.prepared).toMatchObject({ objectId: "502", parentId: "401" });
    expect(google.mutates[0]).toStrictEqual([
      {
        adGroupCriterionOperation: {
          create: {
            adGroup: `${prefix}/adGroups/502`,
            keyword: { matchType: "EXACT", text: "donation receipt" },
            negative: true,
          },
        },
      },
    ]);
    google.afterMutate(() =>
      Object.assign([...google.adGroupCriteria.values()].at(-1) ?? {}, {
        status: "REMOVED",
      })
    );
    const changed = await execute("addAdGroupNegativeKeywords", context, {
      adGroupId: "502",
      keywords: [{ matchType: "PHRASE", text: "tax form" }],
    });
    expect(changed.field).toBe("negativeKeywords");
  });

  it("refuses an ad group negative that blocks one of the group's own keywords", async () => {
    const { context, google } = setup();
    await expect(
      failure(
        googleCodeModeInventory.addAdGroupNegativeKeywords.prepare(context, {
          adGroupId: "502",
          keywords: [{ matchType: "PHRASE", text: "donate" }],
        })
      )
    ).resolves.toMatchObject({
      code: "invalid_input",
      inputMessage: expect.stringContaining("keywords"),
    });
    expect(
      googleCodeModeInventory.addAdGroupNegativeKeywords.inputSchema.safeParse({
        adGroupId: "502",
        keywords: [{ matchType: "BROAD", text: "cheap" }],
      }).success
    ).toBeFalsy();
    expect(google.mutates).toHaveLength(0);
  });

  it("adds campaign negatives and verifies them exactly", async () => {
    const { context, google } = setup();
    const ok = await execute("addCampaignNegativeKeywords", context, {
      campaignId: "401",
      keywords: [{ matchType: "PHRASE", text: "free" }],
    });
    expect(ok.field).toBeUndefined();
    google.afterMutate(() =>
      Object.assign([...google.campaignCriteria.values()].at(-1) ?? {}, {
        negative: false,
      })
    );
    const changed = await execute("addCampaignNegativeKeywords", context, {
      campaignId: "401",
      keywords: [{ matchType: "PHRASE", text: "cheap" }],
    });
    expect(changed.field).toBe("negativeKeywords");
  });

  it.each([
    ["REMOVED", { status: "REMOVED" }],
    ["PAUSED", { status: "PAUSED" }],
    ["absent", { status: undefined }],
  ])(
    "names negativeKeywords when a new campaign negative's status is %s",
    async (_label, change) => {
      const { context, google } = setup();
      google.afterMutate(() =>
        Object.assign(
          [...google.campaignCriteria.values()].at(-1) ?? {},
          change
        )
      );
      const { field } = await execute("addCampaignNegativeKeywords", context, {
        campaignId: "401",
        keywords: [{ matchType: "PHRASE", text: "free" }],
      });
      expect(field).toBe("negativeKeywords");
      expect(google.mutates).toHaveLength(1);
    }
  );

  it.each([
    ["description1", { description1: "Pick a shift" }],
    ["description2", { description2: "Weekdays and weekends" }],
  ])("refuses a sitelink with only %s", (_label, description) => {
    const parsed =
      googleCodeModeInventory.addCampaignAssets.inputSchema.safeParse({
        campaignId: "401",
        sitelinks: [
          {
            ...description,
            finalUrl: "https://example.test/shifts",
            linkText: "Shifts",
          },
        ],
      });
    expect(parsed.error?.issues).toMatchObject([
      {
        message: "set description1 and description2 together, or neither",
        path: ["sitelinks", 0, Object.keys(description)[0]],
      },
    ]);
  });

  it("creates a negative keyword list attached to owned campaigns", async () => {
    const { context, google } = setup();
    const input = {
      campaignIds: ["401", "402"],
      keywords: [{ matchType: "EXACT", text: "jobs" }],
      listName: "Account negatives",
    };
    const ok = await execute("createNegativeKeywordList", context, input);
    expect(ok.field).toBeUndefined();
    google.afterMutate(() => {
      const link = [...google.campaignSharedSets.values()].at(-1);
      Object.assign(link ?? {}, { status: "REMOVED", sharedSet: "none" });
    });
    const changed = await execute("createNegativeKeywordList", context, {
      ...input,
      listName: "Account negatives 2",
    });
    expect(changed.field).toBe("campaignIds");
    await expect(
      failure(
        googleCodeModeInventory.createNegativeKeywordList.prepare(context, {
          ...input,
          campaignIds: ["401", "499"],
        })
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("replaces an ad's final URLs and records the landing host before and after", async () => {
    const { context, google } = setup();
    const ok = await execute("updateAd", context, {
      adId: "801",
      finalUrls: ["https://donate.example.test/now"],
    });
    expect(ok.field).toBeUndefined();
    expect(ok.prepared).toMatchObject({
      history: {
        finalUrlHostAfter: "donate.example.test",
        finalUrlHostBefore: "example.test",
      },
      parentId: "502",
    });
    google.afterMutate(() =>
      Object.assign(google.adGroupAds.get("502~801")?.ad ?? {}, {
        finalUrls: ["https://other.example.test/"],
      })
    );
    const changed = await execute("updateAd", context, {
      adId: "801",
      finalUrls: ["https://donate.example.test/later"],
    });
    expect(changed.field).toBe("finalUrls");
    await expect(
      failure(
        googleCodeModeInventory.updateAd.prepare(context, {
          adId: "899",
          finalUrls: ["https://example.test/"],
        })
      )
    ).resolves.toStrictEqual({ code: "target_unverified" });
  });

  it("creates and links sitelink, callout and snippet assets, verified exactly", async () => {
    const { context, google } = setup();
    const input = {
      callouts: ["Free to join"],
      campaignId: "401",
      sitelinks: [
        {
          description1: "Pick a shift",
          description2: "Weekdays and weekends",
          finalUrl: "https://example.test/shifts",
          linkText: "Shifts",
        },
      ],
      structuredSnippets: [
        { header: "Services", values: ["Meals", "Rides", "Visits"] },
      ],
    };
    const ok = await execute("addCampaignAssets", context, input);
    expect(ok.field).toBeUndefined();
    expect(ok.result.returnedObjectIds).toHaveLength(3);
    google.afterMutate(() => {
      const callout = [...google.assets.values()].findLast(
        (asset) => asset.calloutAsset
      );
      Object.assign(callout ?? {}, { calloutAsset: { calloutText: "Join" } });
    });
    const changed = await execute("addCampaignAssets", context, input);
    expect(changed.field).toBe("callouts");
  });
});

// Review round 1 on #3208: Google follows the rules Meta follows since
// #3167 and #3182.
describe("Google Ads Code Mode writes: review round 1 (#3208)", () => {
  const googleRefusal = (requestId: string, headers = {}) =>
    Response.json(
      {
        error: {
          details: [
            {
              errors: [
                {
                  errorCode: { authorizationError: "ACTION_NOT_PERMITTED" },
                  message: "The action is not permitted.",
                },
              ],
              requestId,
            },
          ],
        },
      },
      { headers, status: 400 }
    );

  /** The client with every search matching `match` answered by `rows`. */
  function answering(
    context: GoogleCodeModeWriteContext,
    match: string,
    rows: () => Entity[],
    requestId = "trace-lookup"
  ): GoogleCodeModeWriteContext {
    const { client } = context;
    return {
      ...context,
      client: {
        ...client,
        search: async (input) =>
          input.query.includes(match)
            ? { requestId, rows: rows() }
            : client.search(input),
      },
    };
  }

  const mutateAnswering = (resourceName: string) => () =>
    Response.json(
      {
        mutateOperationResponses: [
          { adGroupCriterionResult: { resourceName } },
        ],
      },
      { headers: { "request-id": "trace-write" } }
    );

  it("keeps a lookup's trace in the activity log only when a write's preparation fails", async () => {
    const { context, google } = setup();
    google.failNext("googleAds:search", () =>
      googleRefusal("prep1", { "request-id": "prep1" })
    );
    const refused = await failure(
      googleCodeModeInventory.updateKeyword.prepare(context, {
        adGroupId: "501",
        cpcBid: 2.4,
        criterionId: "903",
      })
    );
    expect(refused).toStrictEqual({
      code: "provider_refused",
      hideProviderRequestId: true,
      providerError: {
        code: "ACTION_NOT_PERMITTED",
        status: 400,
        title: "authorizationError",
      },
      providerRequestId: "prep1",
    });
    expect(JSON.stringify(refused.providerError)).not.toContain("prep1");
    expect(google.mutates).toHaveLength(0);
  });

  it("names the write's own trace when Google refuses the sent write", async () => {
    const { context, google } = setup();
    const prepared = await googleCodeModeInventory.updateKeyword.prepare(
      context,
      { adGroupId: "501", cpcBid: 2.4, criterionId: "903" }
    );
    google.failNext("googleAds:mutate", () => googleRefusal("write1"));
    await expect(failure(prepared.run())).resolves.toStrictEqual({
      code: "provider_refused",
      providerError: {
        code: "ACTION_NOT_PERMITTED",
        message: "The action is not permitted.",
        requestId: "write1",
        status: 400,
        title: "authorizationError",
      },
      providerRequestId: "write1",
    });
  });

  it.each(["addKeywords", "addAdGroupNegativeKeywords"] as const)(
    "%s keeps an acknowledgement that names another ad group's criterion ambiguous",
    async (name) => {
      const { context, google } = setup();
      // A row with the same text exists in the other group.
      google.adGroupCriteria.set("502~904", {
        keyword: { matchType: "EXACT", text: "pantry hours" },
        negative: name === "addAdGroupNegativeKeywords",
        resourceName: `${prefix}/adGroupCriteria/502~904`,
        status: "ENABLED",
        type: "KEYWORD",
      });
      const prepared = await googleCodeModeInventory[name].prepare(context, {
        adGroupId: "501",
        keywords: [{ matchType: "EXACT", text: "pantry hours" }],
      });
      google.failNext(
        "googleAds:mutate",
        mutateAnswering(`${prefix}/adGroupCriteria/502~904`)
      );
      await expect(failure(prepared.run())).resolves.toStrictEqual({
        code: "provider_ambiguous",
        providerRequestId: "trace-write",
      });
    }
  );

  it.each(["addKeywords", "addAdGroupNegativeKeywords"] as const)(
    "%s does not verify a readback row for a criterion Google did not acknowledge",
    async (name) => {
      const { context, google } = setup();
      const input = {
        adGroupId: "501",
        keywords: [{ matchType: "EXACT", text: "pantry hours" }],
      };
      const other = answering(
        context,
        "ad_group_criterion.resource_name IN",
        () => [
          {
            adGroupCriterion: {
              keyword: { matchType: "EXACT", text: "pantry hours" },
              negative: name === "addAdGroupNegativeKeywords",
              resourceName: `${prefix}/adGroupCriteria/502~999`,
              status: "ENABLED",
              type: "KEYWORD",
            },
          },
        ]
      );
      const prepared = await googleCodeModeInventory[name].prepare(
        other,
        input
      );
      const result = await prepared.run();
      expect(google.mutates).toHaveLength(1);
      await expect(result.verification?.unverifiedField()).rejects.toThrow(
        "target_unverified"
      );
    }
  );

  it.each([
    ["a REMOVED row", { status: "REMOVED" }],
    ["a negative row", { negative: true }],
  ])(
    "does not verify a keyword bid that reads back on %s",
    async (_label, tamper) => {
      const { context, google } = setup();
      google.afterMutate(() =>
        Object.assign(google.adGroupCriteria.get("501~903") ?? {}, tamper)
      );
      const { field } = await execute("updateKeyword", context, {
        adGroupId: "501",
        cpcBid: 2.4,
        criterionId: "903",
      });
      expect(field).toBe("liveKeyword");
    }
  );

  it("keeps an update Google acknowledges for another criterion ambiguous", async () => {
    const { context, google } = setup();
    // The requested keyword already shows the bid, so only the
    // acknowledgement can tell.
    Object.assign(google.adGroupCriteria.get("501~903") ?? {}, {
      cpcBidMicros: "2400000",
    });
    const prepared = await googleCodeModeInventory.updateKeyword.prepare(
      context,
      { adGroupId: "501", cpcBid: 2.4, criterionId: "903" }
    );
    google.failNext(
      "googleAds:mutate",
      mutateAnswering(`${prefix}/adGroupCriteria/502~999`)
    );
    await expect(failure(prepared.run())).resolves.toStrictEqual({
      code: "provider_ambiguous",
      providerRequestId: "trace-write",
    });
  });

  it("refuses ad group negatives when one of the group's keywords reads back without text", async () => {
    const { context, google } = setup();
    Object.assign(google.adGroupCriteria.get("502~901") ?? {}, {
      keyword: { matchType: "PHRASE" },
    });
    await expect(
      failure(
        googleCodeModeInventory.addAdGroupNegativeKeywords.prepare(context, {
          adGroupId: "502",
          keywords: [{ matchType: "PHRASE", text: "donate" }],
        })
      )
    ).resolves.toStrictEqual({
      code: "target_unverified",
      hideProviderRequestId: true,
      providerRequestId: "trace-synthetic",
      refusal: {
        message: expect.stringContaining("cannot read"),
        reason: "keyword_unreadable",
      },
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("refuses a keyword lookup that answers with another criterion, with a fixed reason and that lookup's trace", async () => {
    const { context, google } = setup();
    const other = answering(
      context,
      "ad_group_criterion.resource_name =",
      () => [
        {
          adGroupCriterion: {
            resourceName: `${prefix}/adGroupCriteria/502~903`,
            status: "ENABLED",
            type: "KEYWORD",
          },
        },
      ],
      "trace-mismatch"
    );
    await expect(
      failure(
        googleCodeModeInventory.updateKeyword.prepare(other, {
          adGroupId: "501",
          criterionId: "903",
          status: "PAUSED",
        })
      )
    ).resolves.toStrictEqual({
      code: "target_unverified",
      hideProviderRequestId: true,
      providerRequestId: "trace-mismatch",
      refusal: {
        message: expect.stringContaining("different ad group criterion"),
        reason: "criterion_mismatch",
      },
    });
    expect(google.mutates).toHaveLength(0);
  });

  it.each([
    ["11 words", "one two three four five six seven eight nine ten eleven"],
    ["81 characters", "a".repeat(81)],
  ])("refuses keyword text of %s", (_label, text) => {
    const keywords = [{ matchType: "EXACT", text }];
    for (const [name, target] of [
      ["addKeywords", { adGroupId: "501" }],
      ["addAdGroupNegativeKeywords", { adGroupId: "501" }],
      ["addCampaignNegativeKeywords", { campaignId: "401" }],
    ] as const) {
      const { inputSchema } = googleCodeModeInventory[name];
      // The same input with a valid keyword passes, so only the text fails.
      expect(
        inputSchema.safeParse({
          ...target,
          keywords: [{ matchType: "EXACT", text: "pantry hours" }],
        }).success
      ).toBeTruthy();
      expect(
        inputSchema.safeParse({ ...target, keywords }).success
      ).toBeFalsy();
    }
    expect(
      googleCodeModeInventory.addKeywords.inputSchema.safeParse({
        adGroupId: "501",
        keywords: [
          {
            matchType: "EXACT",
            text: "one two three four five six seven eight nine ten",
          },
        ],
      }).success
    ).toBeTruthy();
  });

  it("refuses a bid finer than the account currency's billable unit before any write", async () => {
    const { context, google } = setup();
    google.customer.currencyCode = "JPY";
    const refusals = [
      [
        "updateKeyword",
        { adGroupId: "501", cpcBid: 2.4, criterionId: "903" },
        "cpcBid",
      ],
      [
        "addKeywords",
        {
          adGroupId: "501",
          keywords: [{ cpcBid: 2.4, matchType: "EXACT", text: "pantry" }],
        },
        "keywords.cpcBid",
      ],
      ["updateAdGroup", { adGroupId: "501", cpcBid: 150.5 }, "cpcBid"],
    ] as const;
    await Promise.all(
      refusals.map(async ([name, input, named]) => {
        await expect(
          failure(googleCodeModeInventory[name].prepare(context, input))
        ).resolves.toMatchObject({
          code: "invalid_input",
          inputMessage: expect.stringContaining(
            `${named}: the account currency`
          ),
        });
      })
    );
    expect(google.mutates).toHaveLength(0);
    const { field } = await execute("updateKeyword", context, {
      adGroupId: "501",
      cpcBid: 240,
      criterionId: "903",
    });
    expect(field).toBeUndefined();
    expect(google.mutates[0]).toMatchObject([
      {
        adGroupCriterionOperation: {
          update: { cpcBidMicros: "240000000" },
        },
      },
    ]);
  });
});

describe("Google Ads Code Mode writes: review round 2 (#3208)", () => {
  /** The client with every search matching `match` answered in two pages. */
  function paged(
    context: GoogleCodeModeWriteContext,
    match: string,
    pages: [Entity[], string | undefined][]
  ): GoogleCodeModeWriteContext {
    const { client } = context;
    return {
      ...context,
      client: {
        ...client,
        search: async (input) => {
          if (!input.query.includes(match)) {
            return client.search(input);
          }
          const index = Number(input.pageToken ?? 0);
          const [rows, requestId] = pages[index] ?? [[], undefined];
          return {
            requestId: requestId ?? null,
            rows,
            ...(index + 1 < pages.length
              ? { nextPageToken: String(index + 1) }
              : {}),
          };
        },
      },
    };
  }

  const criterion = (id: string, fields: Entity) => ({
    adGroupCriterion: {
      resourceName: `${prefix}/adGroupCriteria/${id}`,
      status: "ENABLED",
      ...fields,
    },
  });
  const readable = criterion("501~905", {
    keyword: { matchType: "EXACT", text: "volunteer" },
    negative: false,
    type: "KEYWORD",
  });
  const negatives = {
    adGroupId: "501",
    keywords: [{ matchType: "EXACT", text: "food bank" }],
  };

  it.each([
    ["no type", { keyword: { matchType: "EXACT", text: "food bank" } }],
    [
      "an UNSPECIFIED type",
      {
        keyword: { matchType: "EXACT", text: "food bank" },
        type: "UNSPECIFIED",
      },
    ],
    [
      "blank text",
      { keyword: { matchType: "EXACT", text: "" }, type: "KEYWORD" },
    ],
    [
      "whitespace-only text",
      { keyword: { matchType: "EXACT", text: "   " }, type: "KEYWORD" },
    ],
    [
      "a negative flag that is not a boolean",
      {
        keyword: { matchType: "EXACT", text: "food bank" },
        negative: "true",
        type: "KEYWORD",
      },
    ],
  ])(
    "refuses ad group negatives before sending when a live row has %s, naming that row's page privately",
    async (_label, fields) => {
      const { context, google } = setup();
      const other = paged(
        context,
        "FROM ad_group_criterion WHERE ad_group.id = 501",
        [
          [[readable], "get1"],
          [[criterion("501~906", fields)], "get2"],
        ]
      );
      await expect(
        failure(
          googleCodeModeInventory.addAdGroupNegativeKeywords.prepare(
            other,
            negatives
          )
        )
      ).resolves.toStrictEqual({
        code: "target_unverified",
        hideProviderRequestId: true,
        providerRequestId: "get2",
        refusal: {
          message: expect.stringContaining("cannot read"),
          reason: "keyword_unreadable",
        },
      });
      expect(google.mutates).toHaveLength(0);
    }
  );

  it("still sends ad group negatives beside a known non-keyword criterion", async () => {
    const { context, google } = setup();
    google.adGroupCriteria.set("501~950", {
      ageRange: { type: "AGE_RANGE_18_24" },
      resourceName: `${prefix}/adGroupCriteria/501~950`,
      status: "ENABLED",
      type: "AGE_RANGE",
    });
    const { field } = await execute(
      "addAdGroupNegativeKeywords",
      context,
      negatives
    );
    expect(google.mutates).toHaveLength(1);
    expect(field).toBeUndefined();
  });

  it.each([
    ["the second page's trace", "get2"],
    ["no trace when that page has none", undefined],
  ])(
    "names %s when the excess row of a keyword lookup is on it",
    async (_label, expected) => {
      const { context, google } = setup();
      const other = paged(context, "ad_group_criterion.resource_name =", [
        [[criterion("501~903", { type: "KEYWORD" })], "get1"],
        [[criterion("502~903", { type: "KEYWORD" })], expected],
      ]);
      await expect(
        failure(
          googleCodeModeInventory.updateKeyword.prepare(other, {
            adGroupId: "501",
            criterionId: "903",
            status: "PAUSED",
          })
        )
      ).resolves.toStrictEqual({
        code: "target_unverified",
        ...(expected
          ? { hideProviderRequestId: true, providerRequestId: expected }
          : {}),
        refusal: {
          message: expect.stringContaining("different ad group criterion"),
          reason: "criterion_mismatch",
        },
      });
      expect(google.mutates).toHaveLength(0);
    }
  );

  it("refuses a keyword update before sending when the keyword's negative flag is not a boolean", async () => {
    const { context, google } = setup();
    Object.assign(google.adGroupCriteria.get("501~903") ?? {}, {
      negative: "true",
    });
    await expect(
      failure(
        googleCodeModeInventory.updateKeyword.prepare(context, {
          adGroupId: "501",
          cpcBid: 2.4,
          criterionId: "903",
        })
      )
    ).resolves.toMatchObject({
      code: "target_unverified",
      refusal: { reason: "keyword_unreadable" },
    });
    expect(google.mutates).toHaveLength(0);
  });

  it("does not verify a keyword update whose readback shows a negative flag that is not a boolean", async () => {
    const { context, google } = setup();
    const prepared = await googleCodeModeInventory.updateKeyword.prepare(
      context,
      { adGroupId: "501", cpcBid: 2.4, criterionId: "903" }
    );
    google.afterMutate(() =>
      Object.assign(google.adGroupCriteria.get("501~903") ?? {}, {
        negative: "true",
      })
    );
    const result = await prepared.run();
    expect(google.mutates).toHaveLength(1);
    await expect(result.verification?.unverifiedField()).rejects.toThrow(
      "target_unverified"
    );
  });

  it("does not verify new keywords that read back with a negative flag that is not a boolean", async () => {
    const { context, google } = setup();
    google.afterMutate(() => {
      for (const entity of google.adGroupCriteria.values()) {
        if ((entity.keyword as { text?: string })?.text === "pantry hours") {
          entity.negative = "false";
        }
      }
    });
    const { field } = await execute("addKeywords", context, {
      adGroupId: "501",
      keywords: [{ matchType: "EXACT", text: "pantry hours" }],
    });
    expect(google.mutates).toHaveLength(1);
    expect(field).toBe("keywords");
  });

  it.each([
    ["the header", { "request-id": "prep1" }, undefined],
    ["the body", {}, "prep1"],
  ])(
    "keeps a lookup's provider text out of the result when it repeats the lookup id from %s",
    async (_label, headers, bodyId) => {
      const { context, google } = setup();
      google.failNext("googleAds:search", () =>
        Response.json(
          {
            error: {
              details: [
                {
                  fieldViolations: [
                    {
                      description: "Invalid request. Request ID: prep1.",
                      field: "campaign.name",
                    },
                  ],
                  ...(bodyId ? { requestId: bodyId } : {}),
                },
              ],
              message: "Invalid request. Request ID: prep1.",
              status: "INVALID_ARGUMENT",
            },
          },
          { headers, status: 400 }
        )
      );
      const refused = await failure(
        googleCodeModeInventory.addKeywords.prepare(context, {
          adGroupId: "501",
          keywords: [{ matchType: "EXACT", text: "pantry hours" }],
        })
      );
      expect(refused).toStrictEqual({
        code: "provider_refused",
        hideProviderRequestId: true,
        providerError: {
          code: "INVALID_ARGUMENT",
          fieldPath: "campaign.name",
          status: 400,
        },
        providerRequestId: "prep1",
      });
      expect(google.mutates).toHaveLength(0);
    }
  );
});
