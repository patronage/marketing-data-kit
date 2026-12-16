
CREATE TABLE IF NOT EXISTS ads_sync.schema_migrations (
  id text PRIMARY KEY,
  sha256 text NOT NULL,
  catalog_snapshot jsonb NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);