# Ads Sync

`@patronage/marketing-sync` contains composable ingestion contracts for Cloudflare-hosted ad platform data pipelines.

## Release Boundary

Ads Sync is published from `packages/marketing-sync` in the `github.com/patronage/agentic-marketing-connectors` monorepo.

The nested `deploy/` workspace provides operator reference content but is not part of the npm package tarball. It consumes only the public `@patronage/marketing-sync` entry point.

`@patronage/marketing-sync` is the new name of `@patronage/ads-sync`. Install it with `pnpm add @patronage/marketing-sync@0.4.0`; `@patronage/ads-sync@0.3.0` stays installable, and new releases come out only under the new name. The rename changes the package name, its folder and the command; `ADS_SYNC_*` settings, the `ads_sync` schemas and every deployed resource keep their names. [Move from `@patronage/ads-sync`](https://adsync.patronage.com/how-to/migrate-from-ads-sync) covers the upgrade, the way back, and how to stay on 0.3.0.

## Docs

The Ads Sync docs at [adsync.patronage.com](https://adsync.patronage.com) route by task:

- [Quickstart](https://adsync.patronage.com/tutorial/quickstart): deploy the nested Ads Sync Reference Deployment (`deploy/`) to your own Cloudflare account and Postgres with one Supported Provider, one Sync Connection, and single-tenant custody (ADR 0047), and complete one scheduled Qualified Run in under an hour.
- [Ejection Path](https://adsync.patronage.com/how-to/eject-from-loop): how a Loop tenant resumes single-tenant on this package. Same seam, same schema contract, documented re-enrollment of credentials and state; an informal posture, not a guarantee.
- [Google Search Console caveats](https://adsync.patronage.com/explanation/google-search-console-caveats): the seven-day Testing-mode refresh token, the seam's cold-start retry, final versus provisional data, and the two image auth modes.
- [Run the demo](https://adsync.patronage.com/tutorial/run-the-demo): six sources from a terminal, with made-up data and no ad accounts.
- [Public contract reference](https://adsync.patronage.com/reference/public-contract), the [connector image HTTP contract](https://adsync.patronage.com/reference/connector-image-http-contract), and the [CLI reference](https://adsync.patronage.com/reference/cli).

## CLI

The package ships a `marketing-sync` bin for Node 24, from 0.4.0: `npx --package @patronage/marketing-sync marketing-sync sources`. In a clone, build the package and run `node packages/marketing-sync/dist/cli/bin.mjs`.

- `marketing-sync sources` lists every supported source from the Provider Manifest registry: Google Ads, Google Search Console, LinkedIn Ads, Meta Ads, Microsoft Ads and TikTok Ads. It reads only the package.
- `marketing-sync status` and `marketing-sync report campaigns` read a single-deployment database directly and read-only: through a connection string in `ADS_SYNC_DATABASE_URL` (or the variable `--database-url-env` names), or through a short-lived read-only PlanetScale role the CLI mints with `pscale` for `--pscale <org>/<database>[/<branch>]`. No Ads Sync deployment serves status or reports over HTTP.
- `marketing-sync demo up` starts a local Postgres in Docker on `127.0.0.1`, replays every provider folder's shipped fixtures into it, and prints the connection string that reads it. `marketing-sync demo down` removes it. `marketing-sync demo seed` fills a hosted database the same way. The demo refuses a Docker daemon that is not on this machine, and calls no provider API.

The demo data covers fixed dates, 1 to 7 November 2026, so read it with the `--from` and `--to` window `demo up` prints rather than the default last seven days. `src/cli/five-source-demo.test.ts` runs the demo script end to end and checks its output.

## Runnable Source Tutorials

Build the package, then run any tutorial from the public repository root:

```bash
pnpm --filter @patronage/marketing-sync build
node --experimental-strip-types packages/marketing-sync/src/tutorials/configure-connections.ts
```

- [`configure-connections.ts`](src/tutorials/configure-connections.ts) defines isolated Google Ads, Meta performance, and Meta metadata connections.
- [`prepare-bounded-run.ts`](src/tutorials/prepare-bounded-run.ts) validates a canary request and prints its request hash, backfill policy, and artifact keys.
- [`run-historical-comparison.ts`](src/tutorials/run-historical-comparison.ts) runs the Historical Comparison Gate with in-memory provider and warehouse adapters.

The tutorial test executes all three examples. Run it with `pnpm --filter @patronage/marketing-sync test`.

## Public contract

The package publishes ten entry points:

- `@patronage/marketing-sync` — configuration, protocol, provider registry, canary, comparison, and SQL surface
- `@patronage/marketing-sync/instance` — Reference Deployment instance spec and mode transitions
- `@patronage/marketing-sync/providers` — the Provider Manifest registry and provider-neutral dispatch
- `@patronage/marketing-sync/google-ads`, `@patronage/marketing-sync/google-search-console`, `@patronage/marketing-sync/meta-ads` — compatibility entry points over each provider folder: configured catalogs, source-identity builders, and access-token builders
- `@patronage/marketing-sync/sql` — control-store and reporting SQL text
- `@patronage/marketing-sync/run` — the Qualified Run seam
- `@patronage/marketing-sync/credentials` — Credential Roles and the secret names each source's credentials derive
- `@patronage/marketing-sync/schedule` — watermark rules and scheduled-window planning

Every public export of every entry point has a written contract at [adsync.patronage.com/reference/public-contract](https://adsync.patronage.com/reference/public-contract). Six functions carry a full inputs, outputs, invariants, and failure-modes contract:

- `compileDestinationInput()` keeps only `RECORD`, `STATE`, and `STREAM_STATUS` trace messages, in source order, and counts every other line as dropped. It throws instead of truncating when the compiled input exceeds a byte or line limit.
- `enforceTextArtifactLimits()` measures UTF-8 bytes and non-empty lines. Text at the exact limit passes. One byte or one line above a limit throws an error that names the label.
- `committedStateAfterSuccessfulDestinationWrite()` reads state only from destination stdout and keeps the latest state per stream descriptor. It returns `null` when the destination emitted no state, even when the source did.
- `destinationConfigForProvider()` returns a clone with the provider's isolated Airbyte schema. An explicit schema wins over the provider default. A non-object config comes back unchanged.
- `supportedImageVersions` pins one destination image and one source image per Supported Provider, each by digest. The generated [provider compatibility matrix](https://marketing-connectors.patronage.com/reference/provider-compatibility) records each pin and the provider API the image implements; that effective API is compatibility metadata, not an operator option, and is independent of the direct connector packages.
- `createQualifiedRunAdapter()` returns the run adapter. It verifies the exact image pin, bounds and redacts artifacts, and commits state only after a successful destination write and a fresh lifecycle check.

`src/public-contract.test.ts` pins those contracts by name, with `src/core.test.ts` and `src/run.test.ts`.

Each provider folder (`src/providers/<id>/`, described by its Provider Manifest) also ships a fully configured catalog and a semantic source-identity builder. A source whose pinned image reads a bearer token also ships an access-token-only source-config builder, and `accessTokenSourceConfigProviders` lists those sources. Reach them through the provider-neutral helpers in `@patronage/marketing-sync/providers` (`configuredCatalogForProvider()`, `accessTokenSourceConfigForProvider()`, `accessTokenSourceConfigProviders`); the `./google-ads`, `./google-search-console` and `./meta-ads` compatibility entry points also export their sources' builders by name. The root entry point does not re-export them. Google Ads has no access-token builder, because its pinned source image requires OAuth refresh-token credentials. The Google Search Console token-only config requires the derived image built with `GSC_AUTH_MODE=access_token`. Builders never read an environment variable or a secret store; dates are ISO `YYYY-MM-DD` and `endDate` is exclusive.

The docs test `documents every public export of every package entry point` in `apps/ads-sync-docs/test/site.test.ts` parses the `exports` map, collects each entry file's exported names, and fails when any public export is missing from the reference page.

## Qualified Run Seam

`@patronage/marketing-sync/run` is the one entry point that executes a Sync Connection. `createQualifiedRunAdapter(dependencies)` returns an adapter whose methods are the durable step boundaries of a run, plus `run()` for an inline execution. The seam owns, with tests:

- source-container invocation with an exact `connectorImage` + `wrapperVersion` metadata pin and a bounded, unavailable-only cold-start retry;
- artifact bounds and redaction, including Python-repr and other non-JSON secret forms, and bounded failure text;
- destination write;
- state commit only after destination success and a fresh lifecycle check.

The caller supplies Cloudflare bindings and app policy: container handles and pins, an R2 bucket, a postgres.js client factory, the configured catalog for a connection, and a custody adapter. Custody follows ADR 0047: the seam never reads deployment env fields itself. `workerSecretsCustodyAdapter(env)` is the single-tenant implementation; it reads only names in `ADS_SYNC_MANAGED_SECRET_NAMES`. The entry point's module doc in `src/run.ts` is the reference for the dependency shape.

## Historical Comparison Gate

`runHistoricalComparisonGate()` is the launch gate harness for reporting correctness. It accepts a provider API adapter and a warehouse adapter, reads both sides over the same bounded half-open window `[startDate, endDate)`, and emits a Source Comparison Artifact:

- `apiValue`, `warehouseValue`, `delta`, and `relativeDelta` per metric
- missing-row and duplicate-row detection by exact identity and day
- explicit per-metric tolerances
- provider-specific stable-window checks
- documented known deltas, waived only for the exact identity, day, and metric
- `readinessRecommendation: "ready" | "review"`

The provider's read spec chooses the entity grain and the ordered list of metrics. The gate compares exactly `historicalProviderApiReadSpecs[provider].metrics` at that grain. A missing value for any declared metric fails the comparison, even with a documented known delta.

- `campaign` compares provider campaign/day rows against `ads_sync_reporting.ads_campaign_daily`. The standard metrics are impressions, clicks, spend, conversions, and conversion value. TikTok Ads compares impressions, clicks, spend, and conversions. It omits conversion value because there is no single value across event types. The warehouse adapter receives the SQL from `warehouseCampaignDailyComparisonQuery()`.
- `query_page` (every source that feeds `gsc_query_page_daily`) compares impressions, clicks, CTR, and average position at the exact `(property, search_type, date, query, page)` identity from `ads_sync_reporting.gsc_query_page_daily` against Search Analytics rows. The comparison declares a `queryPageScope`, and the warehouse adapter receives the SQL from `warehouseGscQueryPageDailyComparisonQuery()` bound to that same property and search type. Dates are Pacific reporting dates and are never converted.

Incomplete evidence never qualifies. Either adapter may return `limitations`, and each declared limitation — a paginated response that reached `spec.rowLimit`, withheld anonymized queries, a partly covered interval — becomes a data issue.

Rows are reported rather than silently dropped. At either grain, a row raises a data issue when it drops a dimension its identity needs or falls outside the window, including a warehouse row the reporting view returned without a complete identity: the gate reports that row and still compares the rest, rather than failing the whole run. A `query_page` row raises one additionally when it falls outside the compared property and search type, or when its CTR is not its own clicks divided by its own impressions within the CTR tolerance — which is how averaged evidence from a coarser grain is caught. That CTR check honours the same absolute-or-relative tolerance the metric comparison uses, so an ordinary rounded CTR is compared normally instead of being mistaken for an aggregate.

For test fixtures or pre-fetched data, call `buildHistoricalComparisonArtifact()` directly with normalized provider and warehouse rows.

Provider reads must use stable historical windows: `window.endDate` must be at least the source's `minStableDays` before `window.stableAsOf`. Each source's manifest states that policy, and `historicalComparisonStabilityPolicies` lists it for every source.

The gate is considered passing only when the artifact summary has `passed: true` and `readinessRecommendation: "ready"`. Known deltas are allowed only when recorded in the artifact with an exact identity, date, metric, and reason. A launch rerun should persist the emitted artifact at a deterministic path chosen by the deployment or release workflow.

## Seeded Reporting Tests

`src/sql-reporting-views.postgres.test.ts` runs the Reporting Contract on a real Postgres. The harness in `src/test-support/reporting-database.ts` starts PGlite in process, so no Docker is needed. It applies `controlSchemaSql` and the reporting views exactly as the package renders them, for a one-off deployment or for one shared-runtime tenant. The harness is test support: it is not an entry point and is not published.

`startReportingDatabase()` creates each enrolled profile's Direct Load tables from package facts. The relations come from `REPORTING_CONTRACT_VIEWS`, and the columns come from the provider's configured catalog. A provider registered in `src/providers/` therefore gets its tables with no change to the harness. To show a view still builds before a stream's first sync, name that relation in `absentRelations`.

A provider port keeps its seeded test in its own folder, as `src/providers/<id>/report-sql.postgres.test.ts`, and imports the harness from `../../test-support/reporting-database.js`. The test:

1. Seeds rows with `insertRows(profile, stream, rows)`. Each row carries its `rawId`, `extractedAt` and `generationId`, plus its values keyed by Direct Load column name.
2. Commits a generation with `recordGeneration({ profile, stream, generationId })`. To leave a generation uncommitted, pass a failed `runStatus` or `streamRunStatus`, or skip the call so the generation has no ledger row.
3. Reads the provider's view and asserts two things. First, the latest committed extract of one key wins, even when it is written first and has the lower raw id. Second, a later extract from each uncommitted form is excluded.
4. Proves each assertion. Break the SQL under test locally (drop the committed-generation predicate, or invert the dedupe order), confirm the test fails, then restore the SQL. Never change the SQL to suit the engine.

PGlite runs as a superuser, so these tests do not cover row-level security. A tenant database's `queryAsReportingReader()` reads as the tenant's reporting reader, so reads made through it are subject to that reader's grants.
