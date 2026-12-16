import { createServerFn } from "@tanstack/react-start";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { fetchAuthQuery } from "@/lib/auth/auth-server";
import { env } from "@/env/server";
import { loadWorkspaceUsage, type UsageConfig, type UsageResult } from "./usage-load";
import { meteringConfigured } from "./usage-model";

/** The metering API settings, or `null` on a deployment that does not run one (BYOC, self-hosted). */
function usageConfig(): UsageConfig | null {
  if (!meteringConfigured(env)) return null;
  return { baseUrl: env.METERING_API_URL!.trim(), token: env.METERING_USAGE_READ_TOKEN!.trim() };
}

/**
 * Whether Settings → Usage & Quotas exists on this deployment. It carries no secret: the screen and
 * its menu entry hide when this is `false`.
 */
export const getUsageAvailability = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ configured: boolean }> => ({ configured: usageConfig() !== null }),
);

/**
 * The usage of one workspace, read from the metering API on the server. The browser never sees the
 * API's URL or token; the caller must be an owner or admin of `workspaceId`.
 */
export const getWorkspaceUsage = createServerFn({ method: "GET" })
  .inputValidator((input: { workspaceId: string }) => ({
    workspaceId: String(input?.workspaceId ?? ""),
  }))
  .handler(
    ({ data }): Promise<UsageResult> =>
      loadWorkspaceUsage(
        {
          config: usageConfig(),
          fetchImpl: fetch,
          findRole: async (workspaceId) => {
            const mine = await fetchAuthQuery(api.workspaces.listMyWorkspaces, {});
            return mine.find((workspace) => workspace.workspaceId === workspaceId)?.role ?? null;
          },
        },
        data.workspaceId,
      ),
  );
