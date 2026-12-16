import {
  COGS_WEIGHT_PER_UNIT,
  DRIFT_THRESHOLD,
  MAX_RECONCILED_ROWS,
  RECONCILED_INSERT_CHUNK,
  RESOURCES,
  UNATTRIBUTED_WORKSPACE,
  UNKNOWN_CLASS,
  type Resource,
} from "./constants";

export type ReconcileErrorCode =
  | "invalid_invoice"
  | "month_not_closed"
  | "invoice_conflict"
  | "too_many_rows";

export class ReconcileError extends Error {
  constructor(
    readonly code: ReconcileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ReconcileError";
  }
}

export type Invoice = {
  deployment: string;
  billingMonth: string;
  invoiceId: string;
  billed: Record<Resource, number>;
  totalUsd: number;
};

/** The invoice and the telemetry disagree by more than the threshold. Stored on the invoice row. */
export type DriftAlert = {
  event: "DRIFT_ALERT";
  deployment: string;
  billing_month: string;
  invoice_id: string;
  resource: Resource;
  billed: number;
  attributed: number;
  /** `billed / attributed`; null when nothing was attributed. */
  factor: number | null;
  threshold: number;
};

/**
 * The telemetry itself carries more than the threshold on `__unattributed__`: the signature of missing
 * correlation tags, which the factor alone hides because it absorbs that overhead. Logged only.
 */
export type UnattributedAlert = {
  event: "UNATTRIBUTED_ALERT";
  deployment: string;
  billing_month: string;
  invoice_id: string;
  resource: Resource;
  unattributed: number;
  attributed: number;
  /** `unattributed / attributed`, over the telemetry total. */
  share: number;
  threshold: number;
};

export type ReconcileResult = {
  outcome: "reconciled" | "already_reconciled" | "dry_run";
  deployment: string;
  billing_month: string;
  invoice_id: string;
  status: "final";
  billed: Record<Resource, number>;
  attributed: Record<Resource, number>;
  factors: Record<Resource, number | null>;
  drift: DriftAlert[];
  census_snapshots: number;
  rows: number;
};

export type ReconcileOptions = {
  now: number;
  /** Compute and return the result without writing or alerting. */
  dryRun?: boolean;
  /** Where DRIFT_ALERT lines go; defaults to `console.warn`. */
  warn?: (line: string) => void;
};

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const DEPLOYMENT_RE = /^[A-Za-z0-9_.-]{1,128}$/;

const INVOICE_FIELDS: Record<Resource, string> = {
  calls: "billed_calls",
  db_io_bytes: "billed_db_io_bytes",
  db_storage_bytes: "billed_db_storage_bytes",
  file_storage_bytes: "billed_file_storage_bytes",
  egress_bytes: "billed_egress_bytes",
  action_gb_seconds: "billed_action_gb_seconds",
};

const invalid = (message: string) => new ReconcileError("invalid_invoice", message);

/** Validates the imported invoice. Everything here is permanent once written, so it is strict. */
export function parseInvoice(input: unknown): Invoice {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw invalid("the invoice must be a JSON object");
  const raw = input as Record<string, unknown>;
  const deployment = raw.deployment;
  if (typeof deployment !== "string" || !DEPLOYMENT_RE.test(deployment))
    throw invalid("deployment must be a Convex deployment name");
  const billingMonth = raw.billing_month;
  if (typeof billingMonth !== "string" || !MONTH_RE.test(billingMonth))
    throw invalid("billing_month must look like 2026-11");
  const invoiceId = raw.invoice_id;
  if (typeof invoiceId !== "string" || !ID_RE.test(invoiceId))
    throw invalid("invoice_id must be 1 to 128 letters, digits or _ . : -");
  const number = (field: string): number => {
    const value = raw[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw invalid(`${field} must be a finite number of at least 0`);
    return value;
  };
  const billed = Object.fromEntries(
    RESOURCES.map((resource) => [resource, number(INVOICE_FIELDS[resource])]),
  ) as Record<Resource, number>;
  return { deployment, billingMonth, invoiceId, billed, totalUsd: number("billed_total_usd") };
}

/** UTC bounds of a `YYYY-MM` month: `[start, end)` in unix ms. */
export function monthBounds(month: string): { start: number; end: number } {
  const match = MONTH_RE.exec(month);
  if (match === null) throw invalid("billing_month must look like 2026-11");
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  return { start: Date.UTC(year, index, 1), end: Date.UTC(year, index + 1, 1) };
}

type Cell = { workspaceId: string; actor: string; op: string; amount: Record<Resource, number> };

const emptyAmounts = (): Record<Resource, number> =>
  Object.fromEntries(RESOURCES.map((r) => [r, 0])) as Record<Resource, number>;

const STORAGE_RESOURCES = new Set<Resource>(["db_storage_bytes", "file_storage_bytes"]);
const STORAGE_ACTOR = "all";
const STORAGE_OP = "storage";

class CellMap {
  private readonly cells = new Map<string, Cell>();
  get(workspaceId: string, actor: string, op: string): Cell {
    const key = [workspaceId, actor, op].join("\u0000");
    let cell = this.cells.get(key);
    if (cell === undefined) {
      cell = { workspaceId, actor, op, amount: emptyAmounts() };
      this.cells.set(key, cell);
    }
    return cell;
  }
  values(): Cell[] {
    return [...this.cells.values()];
  }
}

/** What the telemetry (daily buckets) and the census say each workspace used in the month. */
async function attribute(
  db: D1Database,
  invoice: Invoice,
): Promise<{ cells: CellMap; snapshots: number }> {
  const { start, end } = monthBounds(invoice.billingMonth);
  const cells = new CellMap();

  const flow = await db
    .prepare(
      `SELECT workspace_id, actor_type, op_class, SUM(calls) AS calls,
              SUM(db_read_bytes + db_write_bytes) AS db_io_bytes,
              SUM(egress_bytes) AS egress_bytes, SUM(action_gb_seconds) AS action_gb_seconds
         FROM usage_buckets_daily
        WHERE deployment = ? AND bucket_day >= ? AND bucket_day < ?
        GROUP BY workspace_id, actor_type, op_class`,
    )
    .bind(invoice.deployment, start, end)
    .all<Record<string, string | number>>();
  for (const row of flow.results) {
    const cell = cells.get(String(row.workspace_id), String(row.actor_type), String(row.op_class));
    cell.amount.calls += Number(row.calls);
    cell.amount.db_io_bytes += Number(row.db_io_bytes);
    cell.amount.egress_bytes += Number(row.egress_bytes);
    cell.amount.action_gb_seconds += Number(row.action_gb_seconds);
  }

  const taken = await db
    .prepare(
      `SELECT COUNT(DISTINCT snapshot_at) AS snapshots FROM storage_census_snapshots
        WHERE deployment = ? AND snapshot_at >= ? AND snapshot_at < ?`,
    )
    .bind(invoice.deployment, start, end)
    .first<{ snapshots: number }>();
  const snapshots = Number(taken?.snapshots ?? 0);
  if (snapshots > 0) {
    const stored = await db
      .prepare(
        `SELECT workspace_id, SUM(approx_bytes) AS bytes FROM storage_census_snapshots
          WHERE deployment = ? AND snapshot_at >= ? AND snapshot_at < ?
          GROUP BY workspace_id`,
      )
      .bind(invoice.deployment, start, end)
      .all<{ workspace_id: string; bytes: number }>();
    for (const row of stored.results) {
      // A workspace missing from a snapshot held nothing then: the average divides by every snapshot.
      cells.get(row.workspace_id, STORAGE_ACTOR, STORAGE_OP).amount.db_storage_bytes =
        Number(row.bytes) / snapshots;
    }
  }
  return { cells, snapshots };
}

const sumOf = (cells: Cell[], resource: Resource) =>
  cells.reduce((total, cell) => total + cell.amount[resource], 0);

/** Drift is more than `threshold` off, written without dividing so 110 vs 100 is exactly 10%. */
const drifts = (billed: number, attributed: number): boolean =>
  attributed > 0 ? Math.abs(billed - attributed) > DRIFT_THRESHOLD * attributed : billed > 0;

type Allocation = {
  cells: Cell[];
  cogs: Map<Cell, number>;
  attributed: Record<Resource, number>;
  factors: Record<Resource, number | null>;
  drift: DriftAlert[];
  unattributedAlerts: UnattributedAlert[];
};

/** Pure: scales every attributed amount by `billed / attributed` so each resource adds up to the invoice. */
export function allocate(invoice: Invoice, attributedCells: CellMap): Allocation {
  const cells = attributedCells.values();
  const attributed = Object.fromEntries(
    RESOURCES.map((resource) => [resource, sumOf(cells, resource)]),
  ) as Record<Resource, number>;
  const factors = emptyAmounts() as Record<Resource, number | null>;
  const drift: DriftAlert[] = [];
  const unattributedAlerts: UnattributedAlert[] = [];
  const unattributedFlow = attributedCells.get(
    UNATTRIBUTED_WORKSPACE,
    UNKNOWN_CLASS,
    UNKNOWN_CLASS,
  );
  const unattributedStorage = attributedCells.get(
    UNATTRIBUTED_WORKSPACE,
    STORAGE_ACTOR,
    STORAGE_OP,
  );

  for (const resource of RESOURCES) {
    const billed = invoice.billed[resource];
    const seen = attributed[resource];
    const unattributed = cells
      .filter((cell) => cell.workspaceId === UNATTRIBUTED_WORKSPACE)
      .reduce((total, cell) => total + cell.amount[resource], 0);
    if (!STORAGE_RESOURCES.has(resource) && seen > 0 && unattributed > DRIFT_THRESHOLD * seen) {
      unattributedAlerts.push({
        event: "UNATTRIBUTED_ALERT",
        deployment: invoice.deployment,
        billing_month: invoice.billingMonth,
        invoice_id: invoice.invoiceId,
        resource,
        unattributed,
        attributed: seen,
        share: unattributed / seen,
        threshold: DRIFT_THRESHOLD,
      });
    }
    if (drifts(billed, seen)) {
      drift.push({
        event: "DRIFT_ALERT",
        deployment: invoice.deployment,
        billing_month: invoice.billingMonth,
        invoice_id: invoice.invoiceId,
        resource,
        billed,
        attributed: seen,
        factor: seen > 0 ? billed / seen : null,
        threshold: DRIFT_THRESHOLD,
      });
    }
    if (seen > 0) {
      const factor = billed / seen;
      factors[resource] = factor;
      for (const cell of cells) cell.amount[resource] *= factor;
    } else if (billed > 0) {
      // Nothing explains this spend: it is overhead, shown as such, never spread over customers.
      factors[resource] = null;
      const target = STORAGE_RESOURCES.has(resource) ? unattributedStorage : unattributedFlow;
      target.amount[resource] = billed;
    } else {
      factors[resource] = 1;
    }
  }

  // COGS: the invoice total split by each cell's share of the weighted billed usage.
  const all = attributedCells.values();
  const weightedBilled = RESOURCES.reduce(
    (total, r) => total + COGS_WEIGHT_PER_UNIT[r] * invoice.billed[r],
    0,
  );
  const cogs = new Map<Cell, number>();
  for (const cell of all) {
    const weighted = RESOURCES.reduce(
      (total, r) => total + COGS_WEIGHT_PER_UNIT[r] * cell.amount[r],
      0,
    );
    cogs.set(cell, weightedBilled > 0 ? (invoice.totalUsd * weighted) / weightedBilled : 0);
  }
  if (weightedBilled === 0 && invoice.totalUsd > 0) {
    // A bill with no metered usage (a plan fee): all of it is overhead.
    cogs.set(unattributedFlow, (cogs.get(unattributedFlow) ?? 0) + invoice.totalUsd);
  }
  const kept = all.filter(
    (cell) => RESOURCES.some((r) => cell.amount[r] > 0) || (cogs.get(cell) ?? 0) > 0,
  );
  return { cells: kept, cogs, attributed, factors, drift, unattributedAlerts };
}

const INVOICE_COLUMNS = [
  "deployment",
  "billing_month",
  "invoice_id",
  "status",
  ...RESOURCES.map((r) => `billed_${r}`),
  "billed_total_usd",
  ...RESOURCES.map((r) => `attributed_${r}`),
  ...RESOURCES.map((r) => `factor_${r}`),
  "drift_json",
  "census_snapshots",
  "reconciled_at",
];
const INVOICE_INSERT =
  `INSERT INTO invoice_reconciliations (${INVOICE_COLUMNS.join(", ")}) ` +
  `VALUES (${INVOICE_COLUMNS.map(() => "?").join(", ")})`;

const MONTHLY_COLUMNS = [
  "deployment",
  "billing_month",
  "invoice_id",
  "workspace_id",
  "actor_type",
  "op_class",
  "calls",
  "db_io_bytes",
  "db_storage_bytes",
  "file_storage_bytes",
  "egress_bytes",
  "action_gb_seconds",
  "cogs_usd",
  "status",
  "reconciled_at",
];
const monthlyInsert = (rowCount: number) =>
  `INSERT INTO usage_reconciled_monthly (${MONTHLY_COLUMNS.join(", ")}) VALUES ` +
  Array.from({ length: rowCount }, () => `(${MONTHLY_COLUMNS.map(() => "?").join(", ")})`).join(
    ", ",
  );

type StoredInvoice = Record<string, string | number | null>;

function resultFromStored(
  stored: StoredInvoice,
  outcome: ReconcileResult["outcome"],
  rows: number,
) {
  const pick = (prefix: string) =>
    Object.fromEntries(RESOURCES.map((r) => [r, stored[`${prefix}_${r}`]])) as Record<
      Resource,
      number | null
    >;
  return {
    outcome,
    deployment: String(stored.deployment),
    billing_month: String(stored.billing_month),
    invoice_id: String(stored.invoice_id),
    status: "final",
    billed: pick("billed") as Record<Resource, number>,
    attributed: pick("attributed") as Record<Resource, number>,
    factors: pick("factor"),
    drift: JSON.parse(String(stored.drift_json)) as DriftAlert[],
    census_snapshots: Number(stored.census_snapshots),
    rows,
  } satisfies ReconcileResult;
}

async function loadStored(db: D1Database, invoice: Invoice) {
  const stored = await db
    .prepare(
      "SELECT * FROM invoice_reconciliations WHERE deployment = ? AND billing_month = ? AND invoice_id = ?",
    )
    .bind(invoice.deployment, invoice.billingMonth, invoice.invoiceId)
    .first<StoredInvoice>();
  if (stored === null) return null;
  const same =
    RESOURCES.every((r) => Number(stored[`billed_${r}`]) === invoice.billed[r]) &&
    Number(stored.billed_total_usd) === invoice.totalUsd;
  if (!same)
    throw new ReconcileError(
      "invoice_conflict",
      `invoice ${invoice.invoiceId} was already reconciled with different billed numbers; a correction needs a new invoice_id`,
    );
  const count = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM usage_reconciled_monthly WHERE deployment = ? AND billing_month = ? AND invoice_id = ?",
    )
    .bind(invoice.deployment, invoice.billingMonth, invoice.invoiceId)
    .first<{ n: number }>();
  return resultFromStored(stored, "already_reconciled", Number(count?.n ?? 0));
}

/**
 * Month-end close (spec 4.4): imports one finalized Convex invoice, allocates each billed resource
 * to workspaces by `factor = billed / attributed` and writes immutable `final` rows linked to the
 * `invoice_id`. Idempotent per `(deployment, billing_month, invoice_id)`; raises a `DRIFT_ALERT`
 * for every resource whose factor is more than 10% away from 1.
 */
export async function reconcileMonthlyInvoice(
  db: D1Database,
  input: unknown,
  options: ReconcileOptions,
): Promise<ReconcileResult> {
  const invoice = parseInvoice(input);
  const { end } = monthBounds(invoice.billingMonth);
  if (options.now < end)
    throw new ReconcileError(
      "month_not_closed",
      `${invoice.billingMonth} has not ended yet; import the invoice once the month is over`,
    );

  const existing = await loadStored(db, invoice);
  if (existing !== null) return existing;

  const { cells: attributedCells, snapshots } = await attribute(db, invoice);
  const allocation = allocate(invoice, attributedCells);
  if (allocation.cells.length > MAX_RECONCILED_ROWS)
    throw new ReconcileError(
      "too_many_rows",
      `${allocation.cells.length} rows exceed the ${MAX_RECONCILED_ROWS} one reconciliation may write`,
    );

  const result: ReconcileResult = {
    outcome: options.dryRun ? "dry_run" : "reconciled",
    deployment: invoice.deployment,
    billing_month: invoice.billingMonth,
    invoice_id: invoice.invoiceId,
    status: "final",
    billed: invoice.billed,
    attributed: allocation.attributed,
    factors: allocation.factors,
    drift: allocation.drift,
    census_snapshots: snapshots,
    rows: allocation.cells.length,
  };
  if (options.dryRun) return result;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(INVOICE_INSERT)
      .bind(
        invoice.deployment,
        invoice.billingMonth,
        invoice.invoiceId,
        "final",
        ...RESOURCES.map((r) => invoice.billed[r]),
        invoice.totalUsd,
        ...RESOURCES.map((r) => allocation.attributed[r]),
        ...RESOURCES.map((r) => allocation.factors[r]),
        JSON.stringify(allocation.drift),
        snapshots,
        options.now,
      ),
  ];
  for (let i = 0; i < allocation.cells.length; i += RECONCILED_INSERT_CHUNK) {
    const chunk = allocation.cells.slice(i, i + RECONCILED_INSERT_CHUNK);
    statements.push(
      db
        .prepare(monthlyInsert(chunk.length))
        .bind(
          ...chunk.flatMap((cell) => [
            invoice.deployment,
            invoice.billingMonth,
            invoice.invoiceId,
            cell.workspaceId,
            cell.actor,
            cell.op,
            cell.amount.calls,
            cell.amount.db_io_bytes,
            cell.amount.db_storage_bytes,
            cell.amount.file_storage_bytes,
            cell.amount.egress_bytes,
            cell.amount.action_gb_seconds,
            allocation.cogs.get(cell) ?? 0,
            "final",
            options.now,
          ]),
        ),
    );
  }

  try {
    await db.batch(statements);
  } catch (error) {
    // A concurrent import of the same invoice wins the primary key; ours is then a repeat.
    const winner = await loadStored(db, invoice).catch((caught: unknown) => {
      if (caught instanceof ReconcileError) throw caught; // the winner billed other numbers: a conflict
      return null;
    });
    if (winner !== null) return winner;
    throw error;
  }

  const warn = options.warn ?? ((line: string) => console.warn(line));
  for (const alert of [...allocation.drift, ...allocation.unattributedAlerts])
    warn(JSON.stringify(alert));
  return result;
}
