import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { getWorkspaceUsage } from "@/lib/usage/usage-fns";
import { UsageNotice, UsageScreen } from "./usage-view";

/** The data side of Settings → Usage & Quotas: the live quota tier plus the server-read usage. */
export function UsageSettings({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const usage = useQuery({
    queryKey: ["usage", workspaceId],
    queryFn: () => getWorkspaceUsage({ data: { workspaceId } }),
    enabled: isAdmin,
    // The numbers move with live telemetry; a minute is fresh enough for a settings page.
    staleTime: 60_000,
  });
  const quota = useQuery({
    ...convexQuery(api.workspaceQuotas.getWorkspaceQuota, { workspaceId }),
    enabled: isAdmin,
  });
  if (!isAdmin) return <UsageNotice kind="forbidden" />;
  if (usage.isPending) return <UsageNotice kind="loading" />;
  if (usage.isError || usage.data === undefined || usage.data.status === "error") {
    return <UsageNotice kind="error" />;
  }
  if (usage.data.status === "unconfigured") return <UsageNotice kind="unavailable" />;
  if (usage.data.status === "forbidden") return <UsageNotice kind="forbidden" />;
  return <UsageScreen slug={slug} quota={quota.data} usage={usage.data.view} />;
}
