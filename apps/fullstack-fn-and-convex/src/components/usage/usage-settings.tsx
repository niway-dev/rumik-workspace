import { convexQuery } from "@convex-dev/react-query";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { getWorkspaceUsage } from "@/lib/usage/usage-fns";
import type { QuotaSummary, StorageUsageSummary } from "@/lib/usage/usage-model";
import { TrialQuotaMeter } from "./trial-quota-card";
import { AttachmentStorageSection, UsageNotice, UsageScreen } from "./usage-view";

/** The data side of Settings → Usage & Quotas: the live quota tier, storage counter and server-read usage. */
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
  const storage = useQuery({
    ...convexQuery(api.workspaceQuotas.getWorkspaceStorageUsage, { workspaceId }),
    enabled: isAdmin,
  });
  if (!isAdmin) return <UsageNotice kind="forbidden" />;
  return (
    <>
      {/* The trial meter reads Convex only, so it shows even where no metering API is set up. */}
      <TrialQuotaMeter workspaceId={workspaceId} />
      <UsageBody slug={slug} usage={usage} quota={quota.data} storage={storage.data} />
    </>
  );
}

function UsageBody({
  slug,
  usage,
  quota,
  storage,
}: {
  slug: string;
  usage: UseQueryResult<Awaited<ReturnType<typeof getWorkspaceUsage>>>;
  quota: QuotaSummary | undefined;
  storage: StorageUsageSummary | undefined;
}) {
  if (usage.isPending) return <UsageNotice kind="loading" />;
  if (usage.isError || usage.data === undefined || usage.data.status === "error") {
    return <UsageNotice kind="error" />;
  }
  if (usage.data.status === "unconfigured") {
    return (
      <>
        <UsageNotice kind="unavailable" />
        {storage !== undefined && <AttachmentStorageSection storage={storage} />}
      </>
    );
  }
  if (usage.data.status === "forbidden") return <UsageNotice kind="forbidden" />;
  return <UsageScreen slug={slug} quota={quota} usage={usage.data.view} storage={storage} />;
}
