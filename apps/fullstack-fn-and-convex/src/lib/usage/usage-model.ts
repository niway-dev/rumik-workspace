/**
 * The pure side of Settings → Usage & Quotas: the shape of the metering API's usage answer
 * (`GET /v1/workspaces/:wsId/usage` of `ee/metering-worker`; nothing here imports `ee/*`), the view
 * the screen renders from it, and the banner the quota tier calls for. Live estimated telemetry and
 * reconciled monthly usage stay two separate blocks: they come from different sources and must
 * never be added together.
 */

export type MeteringUsageResponse = {
  workspace_id: string;
  estimated: {
    source: "live_telemetry";
    label: string;
    from: string;
    to: string;
    series: {
      day: string;
      actor_type: string;
      op_class: string;
      calls: number;
      cached_calls: number;
      error_calls: number;
      db_read_bytes: number;
      db_write_bytes: number;
      file_read_bytes: number;
      file_write_bytes: number;
      egress_bytes: number;
      exec_time_ms: number;
      action_gb_seconds: number;
    }[];
  };
  reconciled: {
    source: "convex_invoice";
    label: string;
    series: {
      billing_month: string;
      deployment: string;
      invoice_id: string;
      status: string;
      actor_type: string;
      op_class: string;
      calls: number;
      db_io_bytes: number;
      db_storage_bytes: number;
      file_storage_bytes: number;
      egress_bytes: number;
      action_gb_seconds: number;
      reconciled_at: number;
    }[];
  };
};

export type ActorTotals = {
  calls: number;
  errorCalls: number;
  dbReadBytes: number;
  dbWriteBytes: number;
  egressBytes: number;
  actionGbSeconds: number;
};

export type MonthlyActorTotals = {
  calls: number;
  dbIoBytes: number;
  dbStorageBytes: number;
  fileStorageBytes: number;
  egressBytes: number;
  actionGbSeconds: number;
};

export type StorageUsageSummary = {
  bytes: number;
  files: number;
  store: "convex" | "r2" | null;
};

export type UsageView = {
  estimated: {
    label: string;
    from: string;
    to: string;
    total: ActorTotals;
    byActor: { human: ActorTotals; agent: ActorTotals; system: ActorTotals };
    days: { day: string; humanCalls: number; agentCalls: number }[];
  };
  reconciled: {
    label: string;
    months: {
      month: string;
      human: MonthlyActorTotals;
      agent: MonthlyActorTotals;
      system: MonthlyActorTotals;
    }[];
  };
};

const emptyActor = (): ActorTotals => ({
  calls: 0,
  errorCalls: 0,
  dbReadBytes: 0,
  dbWriteBytes: 0,
  egressBytes: 0,
  actionGbSeconds: 0,
});
const emptyMonthly = (): MonthlyActorTotals => ({
  calls: 0,
  dbIoBytes: 0,
  dbStorageBytes: 0,
  fileStorageBytes: 0,
  egressBytes: 0,
  actionGbSeconds: 0,
});

/** `member` rows are the human side; an unknown actor lands under `system`, never lost. */
const actorKey = (actorType: string): "human" | "agent" | "system" =>
  actorType === "member" ? "human" : actorType === "agent" ? "agent" : "system";

/**
 * Pure. Folds the API answer into the screen's view. Only the known quantity fields are copied, so
 * Rumik's internal cost weights or margins can never reach the browser.
 */
export function buildUsageView(response: MeteringUsageResponse): UsageView {
  const byActor = { human: emptyActor(), agent: emptyActor(), system: emptyActor() };
  const total = emptyActor();
  const days = new Map<string, { day: string; humanCalls: number; agentCalls: number }>();
  for (const row of response.estimated.series) {
    const actor = byActor[actorKey(row.actor_type)];
    for (const target of [actor, total]) {
      target.calls += row.calls;
      target.errorCalls += row.error_calls;
      target.dbReadBytes += row.db_read_bytes;
      target.dbWriteBytes += row.db_write_bytes;
      target.egressBytes += row.egress_bytes;
      target.actionGbSeconds += row.action_gb_seconds ?? 0;
    }
    const day = days.get(row.day) ?? { day: row.day, humanCalls: 0, agentCalls: 0 };
    if (actorKey(row.actor_type) === "human") day.humanCalls += row.calls;
    if (actorKey(row.actor_type) === "agent") day.agentCalls += row.calls;
    days.set(row.day, day);
  }

  const months = new Map<string, UsageView["reconciled"]["months"][number]>();
  for (const row of response.reconciled.series) {
    const entry = months.get(row.billing_month) ?? {
      month: row.billing_month,
      human: emptyMonthly(),
      agent: emptyMonthly(),
      system: emptyMonthly(),
    };
    const target = entry[actorKey(row.actor_type)];
    target.calls += row.calls;
    target.dbIoBytes += row.db_io_bytes;
    target.dbStorageBytes += row.db_storage_bytes;
    target.fileStorageBytes += row.file_storage_bytes;
    target.egressBytes += row.egress_bytes;
    target.actionGbSeconds += row.action_gb_seconds ?? 0;
    months.set(row.billing_month, entry);
  }

  return {
    estimated: {
      label: response.estimated.label,
      from: response.estimated.from,
      to: response.estimated.to,
      total,
      byActor,
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    },
    reconciled: {
      label: response.reconciled.label,
      months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    },
  };
}

export type QuotaSummary = {
  enforced: boolean;
  tier: "normal" | "soft_cap" | "hard_cap";
  alertLevel: 0 | 75 | 90 | 100;
};

export type QuotaBanner = {
  level: 75 | 90 | 100;
  tone: "info" | "warning" | "danger";
  title: string;
  body: string;
};

/**
 * Pure. The status banner of the quota tier: none below 75% of the budget, or on a deployment that
 * does not enforce degradation (self-hosted). At 100% the tier decides the copy.
 */
export function quotaBanner(quota: QuotaSummary): QuotaBanner | null {
  if (!quota.enforced || quota.alertLevel === 0) return null;
  if (quota.alertLevel === 75) {
    return {
      level: 75,
      tone: "info",
      title: "75% of the usage budget used",
      body: "Everything runs at full speed. Review the usage below, or ask the deployment operator to raise the budget before it runs out.",
    };
  }
  if (quota.alertLevel === 90) {
    return {
      level: 90,
      tone: "warning",
      title: "90% of the usage budget used",
      body: "Everything still runs at full speed, but the budget runs out soon. Ask the deployment operator to raise it to avoid slowing your agents.",
    };
  }
  if (quota.tier === "normal") {
    return {
      level: 100,
      tone: "warning",
      title: "100% of the usage budget used",
      body: "Everything still runs at full speed, but the budget is used up. Ask the deployment operator to raise it to avoid limits on your agents.",
    };
  }
  if (quota.tier === "hard_cap") {
    return {
      level: 100,
      tone: "danger",
      title: "Usage budget reached: agent writes are paused",
      body: "Agent writes are paused. You, your team, reads, exports and the replica on your devices keep working, and you can still revoke agent keys. Ask the deployment operator to raise the budget, or move to your own deployment, to resume.",
    };
  }
  return {
    level: 100,
    tone: "danger",
    title: "Usage budget reached: agent writes are slowed",
    body: "Agents are limited to 10 writes a minute and get a 429 with Retry-After when they go over. Humans, reads and exports are not affected.",
  };
}

/**
 * Pure. The metering API is reachable only with both a valid http(s) base URL and a token. Unset
 * on a self-hosted deployment, which hides the screen.
 */
export function meteringConfigured(env: {
  METERING_API_URL?: string | undefined;
  METERING_USAGE_READ_TOKEN?: string | undefined;
}): boolean {
  const token = env.METERING_USAGE_READ_TOKEN?.trim();
  const raw = env.METERING_API_URL?.trim();
  if (token === undefined || token === "" || raw === undefined || raw === "") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Pure. Binary units, one decimal from KB up. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${UNITS[unit]}`;
}
