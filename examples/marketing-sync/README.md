# Marketing Sync: one synthetic week

Run the `marketing-sync` CLI on your own machine and check its numbers. The example replays one made-up week of paid and organic data into a local Postgres, reads it back three ways, and compares every row with [`fixtures/week.json`](./fixtures/week.json). It needs no ad accounts, credentials or cloud services.

The same week is the sample report on the Marketing Sync website. All accounts, campaigns and queries are synthetic, the dates are 1 to 7 November 2026, and amounts are in US dollars.

## Before you start

- Node.js `24.x` and `pnpm` through Corepack
- Docker running on this machine. The demo refuses a Docker daemon on another machine.

## Run it

From the repository root:

```bash
corepack enable
pnpm install
pnpm --filter @patronage/marketing-sync build
pnpm --filter @patronage/example-marketing-sync start
```

It takes about ten seconds once Docker has the Postgres image. Expected output:

```text
ok    six sources and their streams
ok    demo up
ok    campaign report totals, five paid channels
ok    SQL: paid channels, weighted CPC
ok    SQL: organic queries
ok    SQL: daily paid and organic clicks
ok    demo down

All 15 rows match fixtures/week.json.
```

A difference prints the expected and actual rows, and the command exits with code 1.

## What it runs

[`src/index.ts`](./src/index.ts) calls the CLI and Postgres in this order:

1. `marketing-sync sources --json` lists the six sources and their 23 streams. It reads only the package.
2. `marketing-sync demo up` starts Postgres in Docker on `127.0.0.1` and replays the shipped fixtures.
3. `marketing-sync report campaigns --json --from 2026-11-01 --to 2026-11-07` gives each paid channel's clicks, impressions and spend.
4. [`fixtures/reports.sql`](./fixtures/reports.sql) runs three read-only queries on the committed reporting views `ads_sync_reporting.ads_campaign_daily` and `ads_sync_reporting.gsc_query_page_daily`.
5. `marketing-sync demo down` removes the container and volume. This runs even when a check fails.

The views keep their `ads_sync` names. They are what a deployment stores, and the rename to Marketing Sync did not change them.

## The numbers

|                  | rows | what is checked                                    |
| ---------------- | ---- | -------------------------------------------------- |
| Paid channels    | 5    | clicks, impressions, spend and cost per click      |
| Organic searches | 3    | clicks and impressions per query, across all pages |
| Days             | 7    | paid and organic clicks                            |

Cost per click is total spend divided by total paid clicks, so the five channels together come to $2,972.08 / 3,125 = $0.95. It is never an average of each row's cost per click. Search Console clicks are not paid clicks and stay out of it. Google Ads has the lowest: $903.00 / 1,274 = $0.71.

The daily rows break down the same week. Each source is summed by day before the join, so campaigns and queries never multiply each other. Do not add the daily rows to the weekly totals.

## Clean up

The example removes only what `demo up` created: the `ads-sync-demo` container and the `ads-sync-demo-data` volume. If a demo database already exists, `demo up` refuses and the example stops without touching it. Run one copy at a time: removing the demo and starting another while the example runs gives the example's cleanup the new one to remove. Remove it yourself with:

```bash
pnpm --filter @patronage/example-marketing-sync demo:down
```

## Use your own data

Point the same commands at a deployment's database instead of the demo:

```bash
export ADS_SYNC_DATABASE_URL='postgres://reader:…@db.example.com:5432/ads_sync'
pnpm --filter @patronage/example-marketing-sync exec marketing-sync report campaigns --last 7d
```

The CLI reads in a read-only transaction. `reports.sql` is read-only too. Change its dates, then run it from the repository root:

```bash
psql -X -q -v ON_ERROR_STOP=1 --csv --dbname="$ADS_SYNC_DATABASE_URL" -f examples/marketing-sync/fixtures/reports.sql
```
