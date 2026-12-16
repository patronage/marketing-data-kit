# @patronage/meta-ads

Worker-safe Meta paid ads reporting and guarded mutation primitives for Patronage Core.

This package is the public-shaped paid counterpart to `@patronage/meta-social`. It exposes read/reporting surfaces plus explicit write contracts for guarded campaign deployment, boosts, audiences, Lead Ads, Conversions API, and token/account utilities. Local execution mode and run logs live in `@patronage/cli`.

## Runtime Boundary

The root import is safe to load in Worker runtimes without `nodejs_compat`:

```ts
import { createMetaAdsClient } from "@patronage/meta-ads";
```

Runtime code uses caller-provided auth material and `fetch`. It does not read environment variables, import `dotenv`, import `automation/meta`, load local client config, create module-level clients, or use Node-only APIs.

## Provider Library Spike

The official Meta Business SDK (`facebook-nodejs-business-sdk`) remains the main candidate for a later paid package spike because it covers Marketing API object surfaces. This first slice keeps direct fetch REST because the required read/reporting edges are narrow and the SDK's broad generated model, mutation-heavy surface, and Worker import/runtime behavior still need explicit proof before adoption.

## Basic Usage

```ts
const client = createMetaAdsClient({
  accessToken,
  adAccountId: "act_123",
});

const adsets = await client.getInsights({
  level: "adset",
  since: "2026-03-31",
  until: "2026-03-31",
});
```

A plain `getInsights` call returns an array and throws if the 5,000-row cap cuts off results. For a bounded report, pass `includePagination: true`. The client returns `{ rows, rowCount, limit, truncated }`. If `truncated` is true, narrow the dates or filters before totaling rows.

By default the client sends `access_token` (and `appsecret_proof`) in the request URL. Where a runtime records outbound URLs, as Cloudflare Workers traces do, pass `credentialTransport: "body"`: writes then carry the token as form fields, and reads, including `paging.next` follow-ups, go as one-request Graph batches with the token in the POST body. Pass `appSecret` as well to prove each token the client sends. Body transport needs `graphBaseUrl` to be a Graph origin with no path prefix.

Validate a post-based campaign (a boost of existing posts) without network access. The budget sits on the campaign, and each post gets one ad set on its own platform and one ad:

```ts
import { buildMetaPostCampaignPlan } from "@patronage/meta-ads";

const plan = buildMetaPostCampaignPlan({
  endTime: "2026-12-02T23:59:00-08:00",
  lifetimeBudget: 50,
  name: "Spring boost",
  pageId: "123",
  posts: [{ postId: "123_456" }],
});
```

Read back a prepared creative or created resource with `getAdCreative({ creativeId })`, `getCampaign({ campaignId })`, `getAdSet({ adSetId })`, or `getAd({ adId })`. These fixed-field reads validate the returned ID and account against this client, reject malformed responses, and retain provider status, parent, budget, targeting, and creative identity fields. Monetary readback fields are provider minor-unit strings; account currency comes from `getAdAccount()`. Optional evidence stays absent when Meta omits it. The calling workflow must compare approved inputs and fail closed when evidence is missing; these reads do not authorize writes.

`getLeadFormPage({ formId })` reads which Page owns a lead form (`id,page`) and rejects a response for another form or one without a Page. Compare the Page ID with the Page you expect before calling `getLeads({ formId })`; the client does not make that comparison.

## Provider Version Policy

The default Graph API version is exported as `DEFAULT_META_GRAPH_API_VERSION` and is currently `v27.0`. Callers may override it with the `apiVersion` client option. Overrides are sent unchanged so an unsupported version fails visibly at Meta rather than being silently rewritten. Review the default before each public release because Meta retires Graph API versions on its published lifecycle. The generated [provider compatibility matrix](https://marketing-connectors.patronage.com/reference/provider-compatibility) shows this target beside the separate Ads Sync image clock.

## Write Readiness

Before any write work starts, prove that the token may create ads in the ad account as the Page:

```ts
import { checkMetaWriteReadiness } from "@patronage/meta-ads";

const readiness = await checkMetaWriteReadiness({
  client,
  linkUrl: "https://example.org/landing",
  pageId: "123",
});
// { ready, checks: [{ check, status, detail, fix }] }
```

It checks that the token holds `ads_management`, that the ad account is active, that a paused campaign passes Meta's validate-only create, that the token has the Page's ADVERTISE task, and that a link creative for the Page passes Meta's validate-only create, which fails when the ad account may not use the Page. Every write carries `execution_options=["validate_only"]`, so nothing is stored. `patronage meta ads write-check` runs it locally.

## Read Canary and Contract Drift

Run the package-owned, read-only canary with an already authenticated client:

```ts
import { runMetaAdsReadCanary } from "@patronage/meta-ads";

const results = await runMetaAdsReadCanary(client, {
  since: "2026-07-01",
  until: "2026-07-02",
});
```

The canary performs representative account reads for insights, audiences, labels, automated rules, and account activity. It never invokes a mutation method. The caller supplies credentials and decides how failed results affect release promotion.

Run the credentialed operator canary with explicit environment-provided credentials:

```sh
META_ACCESS_TOKEN=... META_AD_ACCOUNT_ID=act_123 \
  pnpm --filter @patronage/meta-ads smoke:live
```

Optional `META_ADS_CANARY_SINCE` and `META_ADS_CANARY_UNTIL` values use `YYYY-MM-DD`. The command exits nonzero when any read fails.

The default remains read-only. Add `--allow-mutations` to also exercise representative campaign-deploy and boost-create plans:

```sh
META_ACCESS_TOKEN=... META_AD_ACCOUNT_ID=act_123 \
  pnpm --filter @patronage/meta-ads smoke:live -- --allow-mutations
```

Meta does not expose a general provider-side validate-only mode. These mutation results therefore report `validationMode: "local-preview"` and `providerRequestSent: false`; the runner never invokes a Meta mutation client method and has no execute mode. See [Run connector smokes](../../../apps/developer-docs/docs/how-to/run-connector-smokes.mdx).

Successful paginated responses are validated before normalization. Missing or malformed `data` and paging fields throw `MetaAdsContractDriftError` with only the operation, provider version, and safe provider request ID. This prevents a changed provider envelope from looking like a valid empty report.

## Rate Limits

When Meta throttles a call (Graph error codes 4, 17, 32, 613, or 80000–80014), the client waits and sends it again, for reads and writes alike: Meta refuses a throttled call before acting on it, so resending a write cannot apply it twice. It waits as long as Meta asks (`retry-after`, else the longest `estimated_time_to_regain_access` in `x-business-use-case-usage` or `reset_time_duration` in `x-ad-account-usage`), or 2 s, then 4 s, then 8 s when Meta names no wait. Each call has its own budget, set with `createMetaAdsClient({ rateLimit: { maxAttempts, maxWaitMs, deadlineAt } })`: 4 attempts and 30 s of waiting by default. Retries of a transient read failure (HTTP 429 or 5xx) wait inside the same budget, so a long `Retry-After` cannot hold a call past it. `deadlineAt`, in whole epoch milliseconds, stops the client sending anything at or after it, first attempts and resends alike, across all its calls: the call throws `MetaAdsDeadlineError` before sending, so a write it carried was not applied. A retry wait must end before it. Leave headroom for the last answer to arrive: Loop passes its lease end minus 30 s. A transient read failure (HTTP 429 or 5xx) whose retry wait would not end before the deadline is not retried: the call throws that answer's original `MetaAdsApiError`, not `MetaAdsDeadlineError`, since that request was sent and answered. A value below 10^12 (likely epoch seconds), zero, negative, or fractional is refused. A NaN, infinite, or out-of-range policy value throws when the client is created. When the budget runs out, a wait would pass the deadline, or Meta asks for a longer wait than the budget has left, the call throws `MetaAdsRateLimitError`. A quota Meta documents as hourly or daily (613/1487632, an ad set budget changed 4 times in an hour; 613/1487225, ad creation limited by the daily spend limit; 17/1885172, the spending limit changed 10 times in a day) throws it at once with `quotaExhausted: true`, since a short retry cannot clear it. It extends `MetaAdsApiError`, so a write that throws it was refused, not ambiguous, and it adds `attempts` and `retryAfterMs` (Meta's requested wait, when it gave one). `isMetaRateLimitCode(code)` tells a throttling code apart. HTTP 429 and 5xx answers to a write stay `MetaAdsAmbiguousWriteError` and are not resent.

## Writes and Resumable Deployment

The client exposes explicit primitive writes for campaigns, ad sets, creatives, ads, audiences, labels, automated rules, Lead Ads, media uploads, and Conversions API events. These methods are provider capabilities, not authorization: the calling system owns tenant policy, approval, audit logging, and any kill switch. Raw Graph requests and compound boost execution are not part of the client interface.

`updateAd({ adId, creativeId?, name?, status? })` changes an existing ad in place and requires at least one of the optional fields. `creativeId` must be a bare numeric creative ID; the ad then serves that creative, so a caller can swap the post a live boost promotes without rebuilding its campaign. Confirm the change with `getAd({ adId })`, which reads back `creative{id}`.

Compound campaign and post-based campaign execution is available from the explicit deployment subpath:

```ts
import {
  deployMetaCampaignPlan,
  deployMetaPostCampaignPlan,
} from "@patronage/meta-ads/deployment";
```

Deployment returns JSON-serializable receipts for safe retry and resume. Ambiguous provider writes stop for reconciliation or manual review instead of blindly replaying creates. Local planning and operator run logs remain owned by `@patronage/cli`; package deployment requires a caller-created client and explicit plan.

An ad in a campaign plan either names an existing `creativeId` or carries a `creative`: copy, a landing page, a Page ID, and images given as `bytes` or an https `sourceUrl`. The deployment uploads each distinct image once, as its own receipt step, before it creates the campaign, then creates each creative and ad. Images are the same upload when they share a `sha256`, else a URL, else a file name; Meta stores them by content hash, so resuming never duplicates one. A plan may use at most 50 distinct images. Plans create PAUSED objects: a plan that sets any status to ACTIVE is refused unless the caller passes `allowActive: true`. One image makes a link ad. Several images make an asset-feed creative whose `asset_customization_rules` serve each image in the placements it names, for example a 1080x1080 image in feeds and a 1200x628 image in the right column.

An ad carries exactly one of `creativeId` or `creative`. An image pinned by `sha256` is read (from `bytes`, or by the `fetchImage` option for a `sourceUrl`) and checked by its upload step, which runs before the campaign exists, so a missing fetcher or a changed file stops the deployment with no campaign object created. Budgets and bids are sent in the account currency's minor units: create the client with `accountCurrency` (whole units for JPY, KRW, and other zero-decimal currencies; hundredths otherwise). A plan carrying money reads the ad account first and refuses when the client's scale does not match its currency, and an amount that rounds to zero minor units is refused before any write. A validate-only answer that carries an object id is treated as a possible real create: the step becomes ambiguous and is reconciled by name.

Pass `validateBeforeCreate: true` to send each campaign, ad set, creative, and ad create with `execution_options=["validate_only"]` first; the deployment stops before the first create Meta refuses and records Meta's message as the step's `failureDetail`. Meta validates a child only against parents that exist, so each check runs just before its own create. A plan puts a budget at one level only, and an ad set with `LOWEST_COST_WITH_BID_CAP` or `COST_CAP` must carry `bidAmount`.

`removeMetaCampaignDeployment(client, receipt, { mode })` archives or deletes what a receipt created, children first. It touches an object only when its current name equals the name the deployment gave it, ending in exactly that operation's `[patronage:<operationId>...]` tag, and it keeps uploaded images. Meta deletes a campaign's or ad set's children with it, so delete mode refuses a parent that still has any undeleted child, including ones the receipt never created. Archiving a parent stops its children, so archive mode refuses a parent with any child the receipt did not create. A step whose write was ambiguous is reported as `unresolved`.

## Runnable tutorial

[`examples/preview-boost-plan.ts`](examples/preview-boost-plan.ts) builds a paused post-based campaign plan without credentials, network access, or a provider mutation.
