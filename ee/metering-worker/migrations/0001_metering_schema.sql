-- Metering Worker schema (docs/specs/2026-12-16-convex-log-streams-metering-design.md, 4.4).
-- Zero PII: workspace ids, actor and operation classes, deployment names and numeric counters only.

-- One row per Log Stream webhook batch already aggregated; Convex retries never double count.
CREATE TABLE IF NOT EXISTS ingested_batches (
  deployment TEXT NOT NULL,
  batch_hash TEXT NOT NULL,
  -- Random id of the request (or Cron round) that wrote the row, so a request that failed after
  -- its write may have committed can tell its own commit from a concurrent copy's.
  writer TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, batch_hash)
);

CREATE INDEX IF NOT EXISTS ingested_batches_received_at ON ingested_batches (received_at);

-- Cross-batch stragglers waiting for their partner event (120 s TTL, flushed by the 5-minute Cron).
-- kind = 'function_execution': payload_json holds the numeric usage; kind = 'meter': ws, act, op.
CREATE TABLE IF NOT EXISTS pending_correlations (
  deployment TEXT NOT NULL,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('function_execution', 'meter')),
  payload_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, request_id, kind)
);

CREATE INDEX IF NOT EXISTS pending_correlations_kind_expires_at ON pending_correlations (kind, expires_at);

-- Live telemetry per hour. Displayed as "Estimated usage (live telemetry)"; never billed directly.
CREATE TABLE IF NOT EXISTS usage_buckets_hourly (
  deployment TEXT NOT NULL,
  bucket_hour INTEGER NOT NULL, -- unix ms at the start of the UTC hour
  workspace_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  op_class TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  cached_calls INTEGER NOT NULL DEFAULT 0,
  error_calls INTEGER NOT NULL DEFAULT 0,
  db_read_bytes INTEGER NOT NULL DEFAULT 0,
  db_write_bytes INTEGER NOT NULL DEFAULT 0,
  db_read_docs INTEGER NOT NULL DEFAULT 0,
  db_write_docs INTEGER NOT NULL DEFAULT 0,
  file_read_bytes INTEGER NOT NULL DEFAULT 0,
  file_write_bytes INTEGER NOT NULL DEFAULT 0,
  egress_bytes INTEGER NOT NULL DEFAULT 0,
  exec_time_ms INTEGER NOT NULL DEFAULT 0,
  action_gb_seconds REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, bucket_hour, workspace_id, actor_type, op_class)
);

-- The same counters rolled up per UTC day, upserted in the same transaction as the hourly rows.
CREATE TABLE IF NOT EXISTS usage_buckets_daily (
  deployment TEXT NOT NULL,
  bucket_day INTEGER NOT NULL, -- unix ms at the start of the UTC day
  workspace_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  op_class TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  cached_calls INTEGER NOT NULL DEFAULT 0,
  error_calls INTEGER NOT NULL DEFAULT 0,
  db_read_bytes INTEGER NOT NULL DEFAULT 0,
  db_write_bytes INTEGER NOT NULL DEFAULT 0,
  db_read_docs INTEGER NOT NULL DEFAULT 0,
  db_write_docs INTEGER NOT NULL DEFAULT 0,
  file_read_bytes INTEGER NOT NULL DEFAULT 0,
  file_write_bytes INTEGER NOT NULL DEFAULT 0,
  egress_bytes INTEGER NOT NULL DEFAULT 0,
  exec_time_ms INTEGER NOT NULL DEFAULT 0,
  action_gb_seconds REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, bucket_day, workspace_id, actor_type, op_class)
);
