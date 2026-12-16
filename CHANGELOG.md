# Changelog

## 0.4.0 - 2026-12-15

`@patronage/marketing-sync` 0.4.0, the new name of `@patronage/ads-sync`. The package, its folder (`packages/marketing-sync`) and its command change name. Exported names, `ADS_SYNC_*` settings, the `ads_sync` and `ads_sync_reporting` schemas and every deployed resource keep theirs. `@patronage/ads-sync` 0.3.0 stays on npm and is not unpublished. New releases come out only under the new name.

- A `marketing-sync` command: `sources`, `status`, `report campaigns`, and a local `demo` with made-up data for every source.
- Six sources: Google Ads, Google Search Console, LinkedIn Ads, Meta Ads, Microsoft Ads and TikTok Ads.
- Report views show only rows from committed runs. Connector images report `ads-sync-wrapper-v0.6`.
- `examples/marketing-sync` replays one synthetic week and checks every row.

Breaking: `googleAdsProvider`, `googleSearchConsoleProvider`, `metaAdsProvider`, `AdsSyncProviderModule`, the v1 and v2 instance spec schemas, `historicalComparisonMetrics` (use `historicalComparisonEntityMetrics.campaign`), `SourceReportingWindow` (use `SourceWindow`) and `ConnectorContainerResponse` are removed. The schema upgrade drops three tables 0.4.0 no longer uses. Upgrade, rollback and replacements: https://adsync.patronage.com/how-to/migrate-from-ads-sync

## 0.3.0 - 2026-08-20

`@patronage/ads-sync` 0.3.0. Qualified Run seam at `@patronage/ads-sync/run` (`createQualifiedRunAdapter`, `workerSecretsCustodyAdapter`). Seam invariants: exact `connectorImage` + `wrapperVersion` metadata pin, bounded unavailable-only cold-start retry, artifact bounds and redaction, destination write, and state commit only after destination success. Named contracts for `compileDestinationInput`, `enforceTextArtifactLimits`, `committedStateAfterSuccessfulDestinationWrite`, `destinationConfigForProvider`, and `supportedImageVersions`. Configured catalogs and token-only source-config builders. Dockerfiles-first images and wrapper HTTP contract. Reference Deployment Cron-scheduled Qualified Runs with watermark discipline. `provider-admission`. Quickstart, Ejection Path, and Google Search Console caveats.

Shipped follow-ups: stranded queued-run re-enqueue from the `already_active` path (#1596); provider admission live rung uses dispatcher-shaped windowed source config (#1598).

Not in this cut: concurrent-tick serialization (partial unique index on one active run per connection, the deferred half of #1596); live `POST /write` in provider admission (the deferred half of #1598; the write path still needs a destination database the admission command does not provision).

Other npm packages stay on 0.1.0 `latest`.

## 0.2.0 - 2026-08-18

`@patronage/ads-sync` 0.2.0. Provider interface, Google Search Console source, and named entry points for `providers`, `google-ads`, `google-search-console`, `meta-ads`, and `sql`.

Other npm packages stay on 0.1.0 `latest`.

## 0.1.0 - 2026-08-13

First public npm cut from this generated repository.

Published on npm as 0.1.0 `latest`:

- `@patronage/ads-sync` 0.1.0
- `@patronage/connector-lifecycle` 0.1.0
- `@patronage/google-ads` 0.1.0
- `@patronage/linkedin-ads` 0.1.0
- `@patronage/meta-ads` 0.1.0
- `@patronage/reddit-ads` 0.1.0
- `@patronage/tiktok-ads` 0.1.0

These packages remain dest-only and are not on npm:

- `@patronage/cli` 0.0.0. The public CLI tree is incomplete because a private canonical dependency is dropped during generation.
- `@patronage/meta-social` 0.0.0. Not pack-safe: no `publishConfig`, and packed `exports` keep `default` on `./src`.
- `@patronage/x-posts` 0.0.0. Not pack-safe: no `publishConfig`, and packed `exports` keep `default` on `./src`.

Package versions are independent. Ads Sync is not lockstepped to google-ads.
