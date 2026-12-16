-- Reproduce week.json using the synthetic CLI demo only.
-- Run with psql -X -q -v ON_ERROR_STOP=1 --csv. The paid report adds derived CPC.
BEGIN READ ONLY;

-- Five paid channels. The denominator is paid clicks, with no Search Console rows.
SELECT platform, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
       ROUND(SUM(spend)::numeric, 2) AS spend_usd,
       ROUND(SUM(spend)::numeric / NULLIF(SUM(clicks), 0), 2) AS cpc_usd
FROM ads_sync_reporting.ads_campaign_daily
WHERE date_day BETWEEN DATE '2026-11-01' AND DATE '2026-11-07'
  AND currency_code = 'USD'
GROUP BY platform
ORDER BY cpc_usd, platform;

-- Three organic searches, across all pages for each query.
SELECT query, SUM(clicks) AS clicks, SUM(impressions) AS impressions
FROM ads_sync_reporting.gsc_query_page_daily
WHERE date_day BETWEEN DATE '2026-11-01' AND DATE '2026-11-07'
GROUP BY query
ORDER BY clicks DESC, query;

-- Aggregate each source before joining so campaigns and queries never multiply each other.
WITH paid AS (
  SELECT date_day, SUM(clicks) AS clicks
  FROM ads_sync_reporting.ads_campaign_daily
  WHERE date_day BETWEEN DATE '2026-11-01' AND DATE '2026-11-07'
    AND currency_code = 'USD'
  GROUP BY date_day
), organic AS (
  SELECT date_day, SUM(clicks) AS clicks
  FROM ads_sync_reporting.gsc_query_page_daily
  WHERE date_day BETWEEN DATE '2026-11-01' AND DATE '2026-11-07'
  GROUP BY date_day
)
SELECT date_day AS day, paid.clicks AS paid_clicks, organic.clicks AS organic_clicks
FROM paid FULL OUTER JOIN organic USING (date_day)
ORDER BY day;

COMMIT;
