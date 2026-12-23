import { describe, expect, it } from "vitest";
import {
  buildUsageView,
  formatBytes,
  meteringConfigured,
  quotaBanner,
  type MeteringUsageResponse,
} from "./usage-model";

const response: MeteringUsageResponse = {
  workspace_id: "ws1",
  estimated: {
    source: "live_telemetry",
    label: "Estimated usage (live telemetry)",
    from: "2026-12-10",
    to: "2026-12-11",
    series: [
      row("2026-12-10", "member", "read", {
        calls: 100,
        db_read_bytes: 4_000,
        egress_bytes: 2_000,
        action_gb_seconds: 120,
      }),
      row("2026-12-10", "agent", "write", {
        calls: 20,
        db_write_bytes: 8_000,
        egress_bytes: 500,
        action_gb_seconds: 60,
      }),
      row("2026-12-11", "member", "write", { calls: 30, db_write_bytes: 1_000 }),
      row("2026-12-11", "agent", "read", { calls: 5, db_read_bytes: 100 }),
      row("2026-12-11", "system", "other", { calls: 7 }),
    ],
  },
  reconciled: {
    source: "convex_invoice",
    label: "Reconciled monthly usage (final)",
    series: [
      month("2026-11", "member", { calls: 1_000, db_io_bytes: 50_000, action_gb_seconds: 300 }),
      month("2026-11", "agent", { calls: 400, db_io_bytes: 20_000, action_gb_seconds: 90 }),
      month("2026-10", "agent", { calls: 10, db_io_bytes: 1_000 }),
    ],
  },
};

function row(
  day: string,
  actor_type: string,
  op_class: string,
  values: Record<string, number>,
): MeteringUsageResponse["estimated"]["series"][number] {
  return {
    day,
    actor_type,
    op_class,
    calls: 0,
    cached_calls: 0,
    error_calls: 0,
    db_read_bytes: 0,
    db_write_bytes: 0,
    file_read_bytes: 0,
    file_write_bytes: 0,
    egress_bytes: 0,
    exec_time_ms: 0,
    action_gb_seconds: 0,
    ...values,
  };
}

function month(
  billing_month: string,
  actor_type: string,
  values: Record<string, number>,
): MeteringUsageResponse["reconciled"]["series"][number] {
  return {
    billing_month,
    deployment: "happy-animal-123",
    invoice_id: "inv_1",
    status: "final",
    actor_type,
    op_class: "read",
    calls: 0,
    db_io_bytes: 0,
    db_storage_bytes: 0,
    file_storage_bytes: 0,
    egress_bytes: 0,
    action_gb_seconds: 0,
    reconciled_at: 1,
    ...values,
  };
}

describe("buildUsageView", () => {
  const view = buildUsageView(response);

  it("keeps live estimated and reconciled usage in separate, labelled blocks", () => {
    expect(view.estimated.label).toMatch(/estimated/i);
    expect(view.reconciled.label).toMatch(/reconciled/i);
    expect(view.estimated).not.toBe(view.reconciled);
  });

  it("splits the estimate into human and agent, with system apart", () => {
    expect(view.estimated.byActor.human).toMatchObject({
      calls: 130,
      dbReadBytes: 4_000,
      actionGbSeconds: 120,
    });
    expect(view.estimated.byActor.agent).toMatchObject({
      calls: 25,
      dbWriteBytes: 8_000,
      dbReadBytes: 100,
      actionGbSeconds: 60,
    });
    expect(view.estimated.byActor.system.calls).toBe(7);
    expect(view.estimated.total).toMatchObject({ calls: 162, actionGbSeconds: 180 });
  });

  it("lists one row per day, oldest first", () => {
    expect(view.estimated.days.map((day) => day.day)).toEqual(["2026-12-10", "2026-12-11"]);
    expect(view.estimated.days[0]).toMatchObject({ humanCalls: 100, agentCalls: 20 });
  });

  it("groups reconciled rows by billing month, newest first, human versus agent", () => {
    expect(view.reconciled.months.map((m) => m.month)).toEqual(["2026-11", "2026-10"]);
    expect(view.reconciled.months[0]).toMatchObject({
      human: { calls: 1_000, dbIoBytes: 50_000, actionGbSeconds: 300 },
      agent: { calls: 400, dbIoBytes: 20_000, actionGbSeconds: 90 },
    });
  });

  it("never carries Rumik internal cost weights or margins, even if the API sent them", () => {
    const withInternalPricing = structuredClone(response) as any;
    withInternalPricing.estimated.series[0].cogs_weight = 0.2e-9;
    withInternalPricing.estimated.series[0].margin_pct = 0.45;
    withInternalPricing.reconciled.series[0].cogs_usd = 12.5;
    withInternalPricing.reconciled.series[0].markup = 1.8;
    expect(JSON.stringify(buildUsageView(withInternalPricing))).not.toMatch(
      /cogs|weight|margin|markup/i,
    );
  });

  it("is empty, not broken, with no rows", () => {
    const empty = buildUsageView({
      ...response,
      estimated: { ...response.estimated, series: [] },
      reconciled: { ...response.reconciled, series: [] },
    });
    expect(empty.estimated.total.calls).toBe(0);
    expect(empty.reconciled.months).toEqual([]);
  });
});

describe("quotaBanner", () => {
  it("shows nothing below 75% or when the deployment does not enforce", () => {
    expect(quotaBanner({ enforced: true, tier: "normal", alertLevel: 0 })).toBeNull();
    expect(quotaBanner({ enforced: false, tier: "hard_cap", alertLevel: 100 })).toBeNull();
  });

  it("warns at 75% and 90%, and names the ladder at the caps", () => {
    expect(quotaBanner({ enforced: true, tier: "normal", alertLevel: 75 })).toMatchObject({
      tone: "info",
      level: 75,
    });
    expect(quotaBanner({ enforced: true, tier: "normal", alertLevel: 90 })).toMatchObject({
      tone: "warning",
      level: 90,
    });
    // 100% reached but the tier has not been pushed yet: warn, never claim agents are slowed.
    const pending = quotaBanner({ enforced: true, tier: "normal", alertLevel: 100 });
    expect(pending).toMatchObject({ level: 100, tone: "warning" });
    expect(pending?.body).not.toMatch(/10 writes/);
    const soft = quotaBanner({ enforced: true, tier: "soft_cap", alertLevel: 100 });
    expect(soft).toMatchObject({ tone: "danger", level: 100 });
    expect(soft!.body).toMatch(/10 writes a minute/);
    const hard = quotaBanner({ enforced: true, tier: "hard_cap", alertLevel: 100 });
    expect(hard!.body).toMatch(/paused/i);
    expect(hard!.body).toMatch(/read|export/i);
  });
});

describe("helpers", () => {
  it("is configured only with a valid http(s) URL and a token together", () => {
    expect(meteringConfigured({})).toBe(false);
    expect(meteringConfigured({ METERING_API_URL: "https://m.example.com" })).toBe(false);
    expect(meteringConfigured({ METERING_USAGE_READ_TOKEN: "x".repeat(40) })).toBe(false);
    expect(
      meteringConfigured({ METERING_API_URL: "not a url", METERING_USAGE_READ_TOKEN: "x" }),
    ).toBe(false);
    expect(
      meteringConfigured({
        METERING_API_URL: "https://m.example.com",
        METERING_USAGE_READ_TOKEN: "x".repeat(40),
      }),
    ).toBe(true);
  });

  it("formats bytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1_536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
