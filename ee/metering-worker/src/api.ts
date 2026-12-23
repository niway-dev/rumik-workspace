import { authorize, type ApiTokens, type Scope } from "./auth";
import { CensusError, parseCensus, storeCensus } from "./census";
import {
  DAY_MS,
  INVESTIGATE_COGS_USD,
  PRIORITIZE_COGS_USD,
  RESOURCES,
  UNATTRIBUTED_WORKSPACE,
} from "./constants";
import { collect, TooLargeError } from "./ingest";
import { ReconcileError, reconcileMonthlyInvoice, type ReconcileErrorCode } from "./reconcile";

export type ApiDeps = { db: D1Database; tokens: ApiTokens; now: number };

const MAX_INVOICE_BODY_BYTES = 256 * 1024;
const MAX_CENSUS_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_WINDOW_DAYS = 31;
const MAX_WINDOW_DAYS = 93;
const DEFAULT_MONTHS = 12;
const MAX_MONTHS = 24;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const json = (status: number, body: unknown, headers?: HeadersInit): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
const error = (status: number, code: string, message: string, headers?: HeadersInit) =>
  json(status, { error: code, message }, headers);

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** The `LATEST` filter: when a month has several invoices, reads use the most recent one. */
const LATEST_INVOICE = `NOT EXISTS (
  SELECT 1 FROM invoice_reconciliations later
   WHERE later.deployment = i.deployment AND later.billing_month = i.billing_month
     AND (later.reconciled_at > i.reconciled_at
          OR (later.reconciled_at = i.reconciled_at AND later.invoice_id > i.invoice_id)))`;

const JOIN_INVOICE = `JOIN invoice_reconciliations i
  ON i.deployment = m.deployment AND i.billing_month = m.billing_month AND i.invoice_id = m.invoice_id`;

function parseDay(value: string): number | null {
  const match = DATE_RE.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  // Date.UTC rolls 2026-02-31 into March; a real date reads back unchanged.
  return back.getUTCFullYear() === year &&
    back.getUTCMonth() === month - 1 &&
    back.getUTCDate() === day
    ? ms
    : null;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

async function readJson(request: Request, limit: number): Promise<{ value: unknown } | Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limit) return error(413, "too_large", "the request body is too large");
  let text: string;
  try {
    const bytes = request.body === null ? new Uint8Array() : await collect(request.body, limit);
    text = new TextDecoder().decode(bytes);
  } catch (caught) {
    if (caught instanceof TooLargeError)
      return error(413, "too_large", "the request body is too large");
    throw caught;
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return error(400, "invalid_json", "the request body is not valid JSON");
  }
}

const RECONCILE_STATUS: Record<ReconcileErrorCode, number> = {
  invalid_invoice: 422,
  month_not_closed: 409,
  invoice_conflict: 409,
  too_many_rows: 422,
};

async function postInvoice(request: Request, url: URL, deps: ApiDeps): Promise<Response> {
  for (const key of url.searchParams.keys()) {
    if (key !== "dry_run")
      return error(400, "invalid_query", "dry_run is the only query parameter");
  }
  const dryRunValues = url.searchParams.getAll("dry_run");
  if (dryRunValues.length > 1) {
    return error(400, "invalid_dry_run", "dry_run may only be passed once");
  }
  let dryRun = false;
  if (dryRunValues.length === 1) {
    const value = dryRunValues[0]!;
    if (value === "1" || value === "true") dryRun = true;
    else if (value === "0" || value === "false") dryRun = false;
    else return error(400, "invalid_dry_run", "dry_run must be 1, true, 0 or false");
  }
  const body = await readJson(request, MAX_INVOICE_BODY_BYTES);
  if (body instanceof Response) return body;
  try {
    const result = await reconcileMonthlyInvoice(deps.db, body.value, { now: deps.now, dryRun });
    return json(result.outcome === "reconciled" ? 201 : 200, result);
  } catch (caught) {
    if (caught instanceof ReconcileError)
      return error(RECONCILE_STATUS[caught.code], caught.code, caught.message);
    throw caught;
  }
}

async function postCensus(request: Request, deps: ApiDeps): Promise<Response> {
  const body = await readJson(request, MAX_CENSUS_BODY_BYTES);
  if (body instanceof Response) return body;
  try {
    const census = parseCensus(body.value, deps.now);
    const rows = await storeCensus(deps.db, census);
    return json(200, {
      deployment: census.deployment,
      snapshot_at: census.snapshotAt,
      rows,
    });
  } catch (caught) {
    if (caught instanceof CensusError) return error(422, "invalid_census", caught.message);
    throw caught;
  }
}

async function getWorkspaceUsage(workspaceId: string, url: URL, deps: ApiDeps): Promise<Response> {
  if (!UUID_RE.test(workspaceId) && workspaceId !== UNATTRIBUTED_WORKSPACE)
    return error(400, "invalid_workspace", "the workspace id must be a UUID");

  const today = Math.floor(deps.now / DAY_MS) * DAY_MS;
  const toParam = url.searchParams.get("to");
  const fromParam = url.searchParams.get("from");
  const to = toParam === null ? today : parseDay(toParam);
  const from =
    fromParam === null ? (to ?? today) - (DEFAULT_WINDOW_DAYS - 1) * DAY_MS : parseDay(fromParam);
  if (from === null || to === null)
    return error(400, "invalid_range", "from and to must be dates like 2026-11-30");
  if (to < from || (to - from) / DAY_MS + 1 > MAX_WINDOW_DAYS)
    return error(400, "invalid_range", `the window must be 1 to ${MAX_WINDOW_DAYS} days`);

  const monthsParam = url.searchParams.get("months");
  const months = monthsParam === null ? DEFAULT_MONTHS : Number(monthsParam);
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS)
    return error(400, "invalid_months", `months must be an integer from 1 to ${MAX_MONTHS}`);
  const current = new Date(deps.now);
  const firstMonth = monthOf(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - months, 1));

  const estimated = await deps.db
    .prepare(
      `SELECT bucket_day, actor_type, op_class,
              SUM(calls) AS calls, SUM(cached_calls) AS cached_calls, SUM(error_calls) AS error_calls,
              SUM(db_read_bytes) AS db_read_bytes, SUM(db_write_bytes) AS db_write_bytes,
              SUM(file_read_bytes) AS file_read_bytes, SUM(file_write_bytes) AS file_write_bytes,
              SUM(egress_bytes) AS egress_bytes, SUM(exec_time_ms) AS exec_time_ms,
              SUM(action_gb_seconds) AS action_gb_seconds
         FROM usage_buckets_daily
        WHERE workspace_id = ? AND bucket_day >= ? AND bucket_day < ?
        GROUP BY bucket_day, actor_type, op_class
        ORDER BY bucket_day, actor_type, op_class`,
    )
    .bind(workspaceId, from, to + DAY_MS)
    .all<Record<string, number | string>>();

  // `cogs_usd` is the operator's cost data: it never leaves through the workspace-facing route.
  const reconciled = await deps.db
    .prepare(
      `SELECT m.billing_month, m.deployment, m.invoice_id, m.status, m.actor_type, m.op_class,
              m.calls, m.db_io_bytes, m.db_storage_bytes, m.file_storage_bytes, m.egress_bytes,
              m.action_gb_seconds, m.reconciled_at
         FROM usage_reconciled_monthly m ${JOIN_INVOICE}
        WHERE m.workspace_id = ? AND m.billing_month >= ? AND ${LATEST_INVOICE}
        ORDER BY m.billing_month DESC, m.deployment, m.actor_type, m.op_class`,
    )
    .bind(workspaceId, firstMonth)
    .all<Record<string, number | string>>();

  return json(200, {
    workspace_id: workspaceId,
    estimated: {
      source: "live_telemetry",
      label: "Estimated usage (live telemetry)",
      from: isoDay(from),
      to: isoDay(to),
      series: estimated.results.map(({ bucket_day, ...rest }) => ({
        day: isoDay(Number(bucket_day)),
        ...rest,
      })),
    },
    reconciled: {
      source: "convex_invoice",
      label: "Reconciled monthly usage (final)",
      series: reconciled.results,
    },
  });
}

const flagOf = (cogsUsd: number): "investigate" | "prioritize" | null =>
  cogsUsd > PRIORITIZE_COGS_USD
    ? "prioritize"
    : cogsUsd > INVESTIGATE_COGS_USD
      ? "investigate"
      : null;

async function getOperatorSummary(url: URL, deps: ApiDeps): Promise<Response> {
  const monthParam = url.searchParams.get("month");
  if (monthParam !== null && !MONTH_RE.test(monthParam))
    return error(400, "invalid_month", "month must look like 2026-11");
  const priceParam = url.searchParams.get("workspace_price_usd");
  let price: number | null = null;
  if (priceParam !== null) {
    price = Number(priceParam);
    if (priceParam.trim() === "" || !Number.isFinite(price) || price <= 0)
      return error(400, "invalid_price", "workspace_price_usd must be a number above 0");
  }

  const latest =
    monthParam === null
      ? await deps.db
          .prepare("SELECT MAX(billing_month) AS month FROM invoice_reconciliations")
          .first<{ month: string | null }>()
      : { month: monthParam };
  const month = latest?.month ?? null;
  const empty = {
    month,
    workspace_price_usd: price,
    thresholds: { investigate_usd: INVESTIGATE_COGS_USD, prioritize_usd: PRIORITIZE_COGS_USD },
    invoices: [] as unknown[],
    workspaces: [] as unknown[],
    total_cogs_usd: 0,
    unattributed_cogs_usd: 0,
  };
  if (month === null) return json(200, empty);

  const invoices = await deps.db
    .prepare(
      `SELECT * FROM invoice_reconciliations i
        WHERE i.billing_month = ? AND ${LATEST_INVOICE} ORDER BY i.deployment`,
    )
    .bind(month)
    .all<Record<string, number | string | null>>();
  const cogs = await deps.db
    .prepare(
      `SELECT m.workspace_id, m.actor_type, SUM(m.cogs_usd) AS cogs_usd
         FROM usage_reconciled_monthly m ${JOIN_INVOICE}
        WHERE m.billing_month = ? AND ${LATEST_INVOICE}
        GROUP BY m.workspace_id, m.actor_type`,
    )
    .bind(month)
    .all<{ workspace_id: string; actor_type: string; cogs_usd: number }>();

  const perWorkspace = new Map<string, { total: number; byActor: Record<string, number> }>();
  for (const row of cogs.results) {
    const entry = perWorkspace.get(row.workspace_id) ?? { total: 0, byActor: {} };
    entry.total += Number(row.cogs_usd);
    entry.byActor[row.actor_type] = round6(
      (entry.byActor[row.actor_type] ?? 0) + Number(row.cogs_usd),
    );
    perWorkspace.set(row.workspace_id, entry);
  }

  const workspaces = [...perWorkspace]
    .filter(([id]) => id !== UNATTRIBUTED_WORKSPACE)
    .map(([workspaceId, entry]) => {
      const cogsUsd = round6(entry.total);
      return {
        workspace_id: workspaceId,
        cogs_usd: cogsUsd,
        by_actor: entry.byActor,
        estimated_margin_usd: price === null ? null : round6(price - cogsUsd),
        estimated_gross_margin: price === null ? null : round6((price - cogsUsd) / price),
        isolation: flagOf(cogsUsd),
      };
    })
    .sort((a, b) => b.cogs_usd - a.cogs_usd || a.workspace_id.localeCompare(b.workspace_id));

  const resourceKeys = (prefix: string, row: Record<string, number | string | null>) =>
    Object.fromEntries(RESOURCES.map((r) => [r, row[`${prefix}_${r}`] ?? null]));
  return json(200, {
    ...empty,
    invoices: invoices.results.map((row) => ({
      deployment: row.deployment,
      invoice_id: row.invoice_id,
      billed_total_usd: row.billed_total_usd,
      billed: resourceKeys("billed", row),
      attributed: resourceKeys("attributed", row),
      factors: resourceKeys("factor", row),
      drift: JSON.parse(String(row.drift_json)),
      census_snapshots: row.census_snapshots,
      reconciled_at: row.reconciled_at,
    })),
    workspaces,
    total_cogs_usd: round6([...perWorkspace.values()].reduce((sum, e) => sum + e.total, 0)),
    unattributed_cogs_usd: round6(perWorkspace.get(UNATTRIBUTED_WORKSPACE)?.total ?? 0),
  });
}

const USAGE_ROUTE = /^\/v1\/workspaces\/([^/]+)\/usage$/;

/**
 * The `/v1` read and import API. Authenticates first (401), then routes (404, 405), then checks the
 * scope (403): the read token reaches the workspace usage and nothing that writes or compares
 * workspaces.
 */
export async function handleApi(request: Request, deps: ApiDeps): Promise<Response> {
  const scope: Scope | null = await authorize(request, deps.tokens);
  if (scope === null)
    return error(401, "unauthorized", "a valid bearer token is required", {
      "www-authenticate": 'Bearer realm="metering"',
    });

  const url = new URL(request.url);
  const usage = USAGE_ROUTE.exec(url.pathname);
  const route: { method: string; scopes: Scope[]; run: () => Promise<Response> } | null = usage
    ? {
        method: "GET",
        scopes: ["operator", "usage_read"],
        run: () => getWorkspaceUsage(usage[1]!, url, deps),
      }
    : url.pathname === "/v1/operator/summary"
      ? { method: "GET", scopes: ["operator"], run: () => getOperatorSummary(url, deps) }
      : url.pathname === "/v1/invoices"
        ? { method: "POST", scopes: ["operator"], run: () => postInvoice(request, url, deps) }
        : url.pathname === "/v1/census"
          ? { method: "POST", scopes: ["operator"], run: () => postCensus(request, deps) }
          : null;
  if (route === null) return error(404, "not_found", "no such route");
  if (request.method !== route.method)
    return error(405, "method_not_allowed", `use ${route.method}`, { allow: route.method });
  if (!route.scopes.includes(scope))
    return error(403, "forbidden", "this token cannot use this route");
  return route.run();
}
