import { buildUsageView, type MeteringUsageResponse, type UsageView } from "./usage-model";

export type UsageConfig = { baseUrl: string; token: string };
export type UsageResult =
  | { status: "unconfigured" }
  | { status: "forbidden" }
  | { status: "error" }
  | { status: "ok"; view: UsageView };

type Role = "owner" | "admin" | "member";

export type UsageDeps = {
  /** `null` when the metering API is not set up on this deployment. */
  config: UsageConfig | null;
  /** The caller's role in `workspaceId`, or `null` when they are not an active member. */
  findRole: (workspaceId: string) => Promise<Role | null>;
  fetchImpl: typeof fetch;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMEOUT_MS = 8_000;

/**
 * Server side of Settings → Usage & Quotas. The read token is one for every workspace, so the
 * metering API cannot tell members apart: this checks that the caller is an owner or admin of
 * `workspaceId` first, and then asks for that workspace only. Whatever goes wrong upstream is one
 * `error` result; a body, a status or the token never reaches the browser.
 */
export async function loadWorkspaceUsage(
  deps: UsageDeps,
  workspaceId: string,
): Promise<UsageResult> {
  if (deps.config === null) return { status: "unconfigured" };
  if (!UUID.test(workspaceId)) return { status: "forbidden" };
  try {
    const role = await deps.findRole(workspaceId);
    if (role !== "owner" && role !== "admin") return { status: "forbidden" };
    const base = deps.config.baseUrl.endsWith("/")
      ? deps.config.baseUrl
      : `${deps.config.baseUrl}/`;
    const url = new URL(`v1/workspaces/${workspaceId}/usage`, base);
    const response = await deps.fetchImpl(url.toString(), {
      method: "GET",
      headers: { authorization: `Bearer ${deps.config.token}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { status: "error" };
    const body = (await response.json()) as MeteringUsageResponse;
    if (!Array.isArray(body?.estimated?.series) || !Array.isArray(body?.reconciled?.series)) {
      return { status: "error" };
    }
    return { status: "ok", view: buildUsageView(body) };
  } catch {
    return { status: "error" };
  }
}
