-- Resting storage census and monthly invoice reconciliation (spec 4.1 and 4.4).
-- Zero PII: workspace ids, deployment names, invoice ids and numbers only.

-- One row per (snapshot, workspace, table): the output of the Convex `meteringCensus` query,
-- summed per table by the operator and posted to `POST /v1/census`. Resting storage is a stock, so
-- a reconciliation averages the snapshots taken inside its billing month.
CREATE TABLE IF NOT EXISTS storage_census_snapshots (
  deployment TEXT NOT NULL,
  snapshot_at INTEGER NOT NULL, -- unix ms
  workspace_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  approx_bytes INTEGER NOT NULL,
  PRIMARY KEY (deployment, snapshot_at, workspace_id, table_name)
);

-- One row per imported Convex invoice: the billed totals, what the telemetry attributed, and the
-- allocation factor per resource (billed / attributed; NULL when nothing was attributed).
-- Immutable once written.
CREATE TABLE IF NOT EXISTS invoice_reconciliations (
  deployment TEXT NOT NULL,
  billing_month TEXT NOT NULL, -- 'YYYY-MM' (UTC)
  invoice_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status = 'final'),
  billed_calls REAL NOT NULL,
  billed_db_io_bytes REAL NOT NULL,
  billed_db_storage_bytes REAL NOT NULL,
  billed_file_storage_bytes REAL NOT NULL,
  billed_egress_bytes REAL NOT NULL,
  billed_action_gb_seconds REAL NOT NULL,
  billed_total_usd REAL NOT NULL,
  attributed_calls REAL NOT NULL,
  attributed_db_io_bytes REAL NOT NULL,
  attributed_db_storage_bytes REAL NOT NULL,
  attributed_file_storage_bytes REAL NOT NULL,
  attributed_egress_bytes REAL NOT NULL,
  attributed_action_gb_seconds REAL NOT NULL,
  factor_calls REAL,
  factor_db_io_bytes REAL,
  factor_db_storage_bytes REAL,
  factor_file_storage_bytes REAL,
  factor_egress_bytes REAL,
  factor_action_gb_seconds REAL,
  drift_json TEXT NOT NULL, -- the DRIFT_ALERT records raised for this invoice, JSON array
  census_snapshots INTEGER NOT NULL, -- snapshots averaged for the storage resources
  reconciled_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, billing_month, invoice_id)
);

-- The workspace-facing usage route filters daily buckets by workspace: the 0001 primary key leads with
-- the deployment, so without this index every request scans the whole table.
CREATE INDEX IF NOT EXISTS usage_buckets_daily_workspace ON usage_buckets_daily (workspace_id, bucket_day);

CREATE INDEX IF NOT EXISTS invoice_reconciliations_month ON invoice_reconciliations (billing_month, reconciled_at);

-- The invoice allocated to workspaces. Used for billing, COGS reporting and isolation flags.
-- Storage rows use actor_type 'all' and op_class 'storage' (a stock has no actor); usage that no
-- tag explained sits on workspace '__unattributed__'.
CREATE TABLE IF NOT EXISTS usage_reconciled_monthly (
  deployment TEXT NOT NULL,
  billing_month TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  op_class TEXT NOT NULL,
  calls REAL NOT NULL DEFAULT 0,
  db_io_bytes REAL NOT NULL DEFAULT 0,
  db_storage_bytes REAL NOT NULL DEFAULT 0,
  file_storage_bytes REAL NOT NULL DEFAULT 0,
  egress_bytes REAL NOT NULL DEFAULT 0,
  action_gb_seconds REAL NOT NULL DEFAULT 0,
  cogs_usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status = 'final'),
  reconciled_at INTEGER NOT NULL,
  PRIMARY KEY (deployment, billing_month, invoice_id, workspace_id, actor_type, op_class)
);

CREATE INDEX IF NOT EXISTS usage_reconciled_monthly_workspace ON usage_reconciled_monthly (workspace_id, billing_month);

-- Reconciled records are final: nothing edits or deletes them (a corrected invoice is a new
-- invoice_id and supersedes the old one on reads).
CREATE TRIGGER IF NOT EXISTS invoice_reconciliations_immutable_update
BEFORE UPDATE ON invoice_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'invoice_reconciliations is immutable');
END;

CREATE TRIGGER IF NOT EXISTS invoice_reconciliations_immutable_delete
BEFORE DELETE ON invoice_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'invoice_reconciliations is immutable');
END;

CREATE TRIGGER IF NOT EXISTS usage_reconciled_monthly_immutable_update
BEFORE UPDATE ON usage_reconciled_monthly
BEGIN
  SELECT RAISE(ABORT, 'usage_reconciled_monthly is immutable');
END;

CREATE TRIGGER IF NOT EXISTS usage_reconciled_monthly_immutable_delete
BEFORE DELETE ON usage_reconciled_monthly
BEGIN
  SELECT RAISE(ABORT, 'usage_reconciled_monthly is immutable');
END;
