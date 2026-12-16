import { describe, expect, it, vi } from "vitest";
import { loadWorkspaceUsage } from "./usage-load";

const WS = "01900000-0000-7000-8000-000000000001";
const config = { baseUrl: "https://metering.example.com/", token: "t".repeat(40) };
const body = {
  workspace_id: WS,
  estimated: {
    source: "live_telemetry",
    label: "Estimated usage (live telemetry)",
    from: "2026-12-01",
    to: "2026-12-02",
    series: [],
  },
  reconciled: { source: "convex_invoice", label: "Reconciled monthly usage (final)", series: [] },
};

function deps(over: Partial<Parameters<typeof loadWorkspaceUsage>[0]> = {}) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  const findRole = vi.fn(async () => "owner" as const);
  return {
    fetchImpl,
    findRole,
    all: { config, findRole, fetchImpl: fetchImpl as unknown as typeof fetch, ...over },
  };
}

describe("loadWorkspaceUsage", () => {
  it("is unconfigured, and calls nothing, when the API is not set up", async () => {
    const d = deps({ config: null });
    expect(await loadWorkspaceUsage(d.all, WS)).toEqual({ status: "unconfigured" });
    expect(d.findRole).not.toHaveBeenCalled();
    expect(d.fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a plain member and a stranger without calling the metering API", async () => {
    for (const role of ["member", null] as const) {
      const d = deps({ findRole: async () => role });
      expect(await loadWorkspaceUsage(d.all, WS)).toEqual({ status: "forbidden" });
      expect(d.fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("lets an owner and an admin read, sending the read token to the workspace route", async () => {
    for (const role of ["owner", "admin"] as const) {
      const d = deps({ findRole: async () => role });
      const result = await loadWorkspaceUsage(d.all, WS);
      expect(result.status).toBe("ok");
      const [url, init] = d.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(`https://metering.example.com/v1/workspaces/${WS}/usage`);
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${config.token}`);
    }
  });

  it("keeps a path prefix on the base URL", async () => {
    const d = deps({ config: { ...config, baseUrl: "https://example.com/metering" } });
    await loadWorkspaceUsage(d.all, WS);
    const [url] = d.fetchImpl.mock.calls[0] as unknown as [string];
    expect(url).toBe(`https://example.com/metering/v1/workspaces/${WS}/usage`);
  });

  it("turns a failing role lookup (an expired session) into error, never a thrown 500", async () => {
    const d = deps({
      findRole: async () => {
        throw new Error("UNAUTHENTICATED");
      },
    });
    expect(await loadWorkspaceUsage(d.all, WS)).toEqual({ status: "error" });
    expect(d.fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a workspace id that is not a UUID before any call", async () => {
    const d = deps();
    expect(await loadWorkspaceUsage(d.all, "../operator/summary")).toEqual({ status: "forbidden" });
    expect(d.findRole).not.toHaveBeenCalled();
  });

  it("reports an error, never the token or the upstream body, when the API fails", async () => {
    for (const make of [
      () => new Response("secret upstream detail", { status: 500 }),
      () => new Response("nope", { status: 401 }),
      () => new Response("not json", { status: 200 }),
    ]) {
      const d = deps({ fetchImpl: (async () => make()) as unknown as typeof fetch });
      const result = await loadWorkspaceUsage(d.all, WS);
      expect(result).toEqual({ status: "error" });
    }
    const thrown = deps({
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED " + config.token);
      }) as unknown as typeof fetch,
    });
    const result = await loadWorkspaceUsage(thrown.all, WS);
    expect(JSON.stringify(result)).not.toContain(config.token);
    expect(result).toEqual({ status: "error" });
  });

  it("returns the view the screen renders", async () => {
    const d = deps();
    const result = await loadWorkspaceUsage(d.all, WS);
    expect(result).toMatchObject({
      status: "ok",
      view: { estimated: { total: { calls: 0 } }, reconciled: { months: [] } },
    });
  });
});
