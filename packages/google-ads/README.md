# @patronage/google-ads

Worker-safe Google Ads REST primitives for Patronage Core.

Version 0.1 is the initial public preview. It is not a full clone of `google-ads-api`; it supports the Google Ads workflows needed by Patronage tools while keeping the runtime boundary safe for Cloudflare Workers.

## Runtime Boundary

The root import is safe to load in Worker runtimes without `nodejs_compat`:

```ts
import { createGoogleAdsClient } from "@patronage/google-ads";
```

Runtime code uses `fetch` and explicit client construction. It does not read environment variables, create module-level Google Ads clients, or import Node-only Google Ads libraries.

The default provider version is exported as `DEFAULT_GOOGLE_ADS_API_VERSION` and is currently `v24`. Callers may override `apiVersion` during a provider migration; overrides are sent unchanged so unsupported versions fail visibly. The exported `GOOGLE_ADS_API_VERSION_POLICY` records the default, the provider-visible override behavior, and the before-each-public-release review cadence. Review the default when Google publishes or sunsets a major Ads API version. The generated [provider compatibility matrix](https://marketing-connectors.patronage.com/reference/provider-compatibility) shows this target beside the separate Ads Sync image clock.

## Basic Usage

```ts
import { createGoogleAdsClient } from "@patronage/google-ads";
import { getCampaignPerformance } from "@patronage/google-ads/reports";

const client = createGoogleAdsClient({
  auth: {
    async getAccessToken() {
      return accessToken;
    },
  },
  loginCustomerId,
});

const campaigns = await getCampaignPerformance(client, {
  customerId: "1234567890",
  days: 30,
});
```

The connector accepts already-resolved auth material. Tenant policy, logical secret handles, run permits, approvals, and audit sinks belong in the calling Loop or broker layer.

## Campaign Briefs

Parse Markdown or JSON source through one validated interface:

```ts
import {
  CampaignBriefParseError,
  parseCampaignBrief,
} from "@patronage/google-ads/deploy/parse-brief";

const brief = parseCampaignBrief(source, {
  defaultBidding: "maximize-conversions",
  format: "markdown",
});
```

Successful parsing returns a valid Campaign Brief. `defaultBidding` applies only when frontmatter omits `bidding`; it defaults to `manual-cpc` when omitted. Invalid syntax or campaign input throws `CampaignBriefParseError` with the source format and ordered `{ path, message }` findings. Grammar helpers and direct validation functions are implementation details; deployment still validates Campaign Brief objects supplied without parsing.

## Migrating from `google-ads-api`

The upstream `google-ads-api` package is a useful semantic reference, but it is Node-oriented. Migrating code should move from long-lived `GoogleAdsApi` / `Customer` instances to explicit Worker-safe clients:

```ts
// Before
const customer = client.Customer({
  customer_id,
  refresh_token,
});

const rows = await customer.query(gaql);
```

```ts
// After
const client = createGoogleAdsClient({
  auth,
  loginCustomerId,
});

const { rows } = await client.search({
  customerId,
  query: gaql,
});
```

Key differences:

- no module-level singleton client or customer;
- no `process.env` or `.env` loading in the connector;
- no runtime `customer.query()` compatibility shim;
- REST `searchStream` returns flattened rows from JSON batches, not a Node stream;
- writes must pass an explicit `validateOnly` value.

For reports, prefer package report helpers such as `getCampaignPerformance()`, `getKeywordPerformance()`, `getSearchTerms()`, and `getVideoPerformance()` when the workflow is supported. Those helpers normalize REST lower-camel rows and legacy snake-case parity fixtures into stable metric objects. Pass `matchedKeyword: true` to `getSearchTerms()` to add the keyword each term matched (`matchedKeyword`, `matchedKeywordMatchType`); Google then returns one row per search term and matched keyword.

`getDailyPerformance()` returns one row per day at a `level` of `campaign`, `adGroup`, `ad`, `keyword` or `searchTerm`, with conversion value and the account currency, and includes every status, so rows total the selected view. The `searchTerm` level reads `search_term_view`, which leaves out Performance Max. `getAdPerformance()` returns per-ad metrics, `getAdInventory()` returns ad creative fields across channel types, and `getKeywordInventory()` returns keywords of every channel with `approvalStatus` and `systemServingStatus`. `getConversionActions()` and `getRecommendations()` take an optional `rowLimit` that asks Google for at most that many rows.

`getVideoPerformance()` is the Worker-safe helper for YouTube / video campaign reporting. It includes TrueView views, view rate, average CPV, and quartile completion metrics so channel reports do not have to infer video performance from CPC-only campaign rows. `getReachFrequencyPerformance()` adds campaign-level unique-user and average-frequency evidence for video reach checks.

### Search optimization evidence

The reports entry point exposes provider-semantic reads for post-launch Search evidence without embedding optimizer policy:

```ts
import {
  getCampaignOptimizationScores,
  getCustomerOptimizationScore,
  getResponsiveSearchAdAssetPerformance,
  getResponsiveSearchAdDiagnostics,
} from "@patronage/google-ads/reports";

// Synthetic example identifier.
const customerId = "1234567890";
const [ads, assets, customerScore, campaignScores] = await Promise.all([
  getResponsiveSearchAdDiagnostics(client, { customerId }),
  getResponsiveSearchAdAssetPerformance(client, { customerId, days: 30 }),
  getCustomerOptimizationScore(client, { customerId }),
  getCampaignOptimizationScores(client, { customerId }),
]);
```

RSA diagnostics include current headline/description text and pinning, paths, ad strength and action items, serving status reasons, and ad policy summary. Linked-asset performance comes from `ad_group_ad_asset_view` and includes asset identity/text, field and pinned positions, performance labels, association-level policy summary, and impression/click/cost/conversion metrics. `getAssetPolicyDiagnostics()` remains the separate asset-resource policy read when callers need policy evidence outside a specific ad/asset association.

Optimization scores use Google's native 0–1 scale. Unscored customers and campaigns remain `null`, including when proto3 JSON omits the field, so callers can distinguish “unscored” from a real zero score.

`getRecommendations()` on `@patronage/google-ads/workflows/recommendations` preserves the selected whole type-specific message for Search-relevant recommendations in `typeSpecificPayload`. The GAQL query selects message fields such as `recommendation.responsive_search_ad_improve_ad_strength_recommendation` as whole messages; it does not request unsupported nested members. Recommendation metadata and type filters continue to work independently of whether a supported type-specific payload is present.

## Public Interfaces

The package exposes deliberate interfaces for `core`, `rest`, `reports`, `research`, `resolvers`, `compliance`, `cloudflare`, `partial-failure`, `planning`, campaign brief parsing, and individual guarded workflows. The package export map is the canonical list; release verification fails when an exported interface is not built or cannot load in a Worker runtime.

## Writes

Write helpers use one public subpath per Google Ads operation:

```ts
import { addKeywords } from "@patronage/google-ads/workflows/add-keywords";
import { updateCampaignBudget } from "@patronage/google-ads/workflows/update-campaign-budget";
```

These per-operation subpaths are the intentional workflow contract. They let consumers depend on one narrowly scoped capability without turning every write helper into a single workflow barrel. Only subpaths declared in `package.json` are public; sibling source files such as `workflows/shared.ts` remain private implementation details. New operations must add an explicit package export and matching build entry rather than a wildcard export.

Campaign-level negative keyword creation defaults to validation mode:

Guarded interfaces cover campaign deployment, keywords, ad groups, URLs, budgets, bidding, conversion goals, recommendations, responsive search ads, assets, Performance Max groups, locations, demographics, frequency caps, and experiments. Each workflow requires an explicit validation/execution mode or `validateOnly` value. For example:

```ts
import { addCampaignNegativeKeywords } from "@patronage/google-ads/workflows/negative-keywords";

await addCampaignNegativeKeywords(client, {
  campaignId: "111",
  customerId: "1234567890",
  keywords: [{ matchType: "PHRASE", text: "bad query" }],
});
```

`addAdGroupNegativeKeywords` adds negatives to one existing ad group, so they block a query for that ad group only; `addAdGroups` also accepts `negativeKeywords` per ad group and creates them in the same mutate as the group. Both apply the same checks as campaign negatives, and both refuse a negative that would block one of the same ad group's own keywords. `addAdGroupNegativeKeywords` reads the live ad group first, in validate mode too, and refuses one that is missing, removed, or not named `expectedAdGroupName` when that is given.

One call accepts at most `MAX_CAMPAIGN_NEGATIVE_KEYWORDS_PER_REQUEST` keywords (1,000), exported from the same subpath. That is deliberately stricter than the Google Ads `googleAds:mutate` ceiling of 10,000 operations per request: the accepted lifecycle is one approved batch, one mutate request, one receipt, and 1,000 terms is the largest list an operator can still review as a single approval. Oversized input throws before any operation is built and before any provider call, in validate and execute mode alike. The helper never chunks; callers with more terms submit independent batches with independent receipts.

Live execution requires `mode: "execute"`, but that is only a provider capability. The calling system must still enforce campaign-write authorization, approvals, and audit logging before executing mutations.

Compound campaign deployment returns a caller-persisted execution receipt. Retry the same operation with its receipt to reconcile completed steps; ambiguous steps stop for reconciliation or manual review instead of being blindly replayed.

`updateAdGroups` on `@patronage/google-ads/workflows/update-ad-groups` sets existing ad groups' status (`ENABLED` or `PAUSED`) and/or default max CPC, with an update mask naming only the changed fields. It reads the ad groups live first, in validate mode too, and refuses one that is missing or removed, a bid in a campaign that is not manual CPC, a bid above an optional `maxBid` ceiling, and any ad group in a campaign that is not `PAUSED` unless `allowLiveCampaigns` is set. The CLI is `patronage google ad-groups update` with `--max-bid` and `--allow-live`.

Deployment creates the campaign with the status you pass, usually `PAUSED`. Publishing is a separate step: `setCampaignStatus` on `@patronage/google-ads/workflows/set-campaign-status` sets existing campaigns to `ENABLED` or `PAUSED`. To clean up a rehearsal or a failed run, `removeDeployedCampaign` on `@patronage/google-ads/workflows/remove-campaigns` removes only the campaign recorded in a `campaign.deploy` receipt for the same customer. Removal is permanent.

A brief's `max_cpc` caps bids under both `manual-cpc` (it becomes every ad group's default bid) and `maximize-clicks` (it becomes the campaign's CPC bid ceiling). Without it, manual-CPC ad groups bid 1.50. Validation also enforces the responsive search ad limits: 3–15 headlines, 2–4 descriptions, and display paths of at most 15 characters.

## Write Readiness

Before any write work starts, prove that the credentials may change the account:

```ts
import { checkGoogleAdsWriteReadiness } from "@patronage/google-ads";

const readiness = await checkGoogleAdsWriteReadiness({ client, customerId });
// { ready, checks: [{ check, status, detail, fix }] }
```

It reads the account through the client's manager sign-in, fails a test, manager, or non-enabled account, and sends a campaign budget create with `validateOnly: true`, which stores nothing. Google Ads exposes no Ad Grants flag through its API, so the check does not tell an Ad Grants account from a paid one, and its account finding says so. `patronage google write-check` runs it locally.

## Credentialed Read Canary

The package-owned canary accepts an already configured client and performs a bounded, read-only campaign, keyword, and search-term matrix. With a client that can call services, as `createGoogleAdsClient` returns, it also sends one planless keyword forecast (`keyword-forecast`), so the live smoke sees Google's own answer to the forecast request shape, which the mocked tests cannot ([#3163](https://github.com/patronage/paitronage/issues/3163)). A forecast creates and spends nothing:

```ts
import { runGoogleAdsReadCanary } from "@patronage/google-ads";

const results = await runGoogleAdsReadCanary(client, { customerId });
```

For an operator smoke test, run `pnpm --filter @patronage/google-ads smoke:live -- --customer-id <id>`. It builds first, resolves local credentials in the script (outside the Worker-safe package), and exits nonzero when any canary read fails. This default is always read-only.

Mutation coverage requires both the unmistakable opt-in flag and an operator-reviewed fixture file:

```sh
pnpm --filter @patronage/google-ads smoke:live -- \
  --customer-id <smoke-account-id> \
  --allow-mutations \
  --mutation-fixtures /absolute/path/to/google-ads-smoke-fixtures.json
```

The nine #442 baseline results identify `provider-validate-only` for the seven Google Ads API `validateOnly: true` requests and `local-preview` for recommendation apply/dismiss, whose endpoints do not support provider validation. The runner has no execute mode and never discovers or creates a fixture. See [Run connector smokes](../../../apps/developer-docs/docs/how-to/run-connector-smokes.mdx) for the operator contract.

Successful provider responses are shape-checked at high-value transport seams. A malformed search envelope throws `GoogleAdsContractError` with version, operation, and request-id evidence rather than becoming plausible empty data. The one shape that reads as empty rather than malformed is a response object with no `results` key at all, which is how the API returns a page of zero rows: proto3 JSON drops empty repeated fields. A `results` value that is present but not an array, and any body that is not a JSON object, still throw. The cost of that carve-out is that a future rename of `results` would read as zero rows instead of raising.

## Validation

The deterministic test suite does not call live Google Ads. Validate package changes with:

```bash
pnpm --filter @patronage/google-ads test
pnpm --filter @patronage/google-ads typecheck
```

## Runnable tutorials

- [`examples/hello-world-campaign-snapshot.ts`](examples/hello-world-campaign-snapshot.ts) is the credential-free first path through the Worker-safe REST client.
- [`examples/flue-search-term-review.ts`](examples/flue-search-term-review.ts) shows a Flue-owned task composing report and validate-only mutation primitives without moving Flue into the connector package.
