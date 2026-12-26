import { useCallback } from "react";
import { useTranslations } from "@rumik/i18n";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  type CreatableProjectAndLabel,
  type CreatedRow,
  type CreateAdapter,
  useCreatableProjectAndLabel,
} from "@rumik/sync-react";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

const DEFAULT_LABEL_COLOR = "#6b7280";

/**
 * The desktop create handlers for an issue's team: a project or a label created in the team scope
 * through the same Convex mutations the web calls, sent by the desktop's online Convex client. The
 * callers only offer them while online; a create is a live write, never an outbox item.
 */
export function useDesktopCreatableProjectAndLabel(options: {
  workspaceId: string | null;
  teamId: string;
  labelCount: number;
  onCreated?: (row: CreatedRow) => void;
}): CreatableProjectAndLabel {
  const { workspaceId, teamId, labelCount, onCreated } = options;
  const client = useConvexClient();
  const t = useTranslations("issuePeek");

  const create = useCallback<CreateAdapter>(
    async (kind, input) => {
      if (workspaceId === null) throw new Error(t("workspaceNotOnDevice"));
      if (kind === "project") {
        const { projectId } = await client.mutation(api.projects.createProject, {
          operationId: input.operationId,
          workspaceId,
          scopeKey: input.scopeKey,
          name: input.name,
        });
        return projectId;
      }
      const { labelId } = await client.mutation(api.labels.createLabel, {
        operationId: input.operationId,
        workspaceId,
        scopeKey: input.scopeKey,
        name: input.name,
        color: input.color ?? DEFAULT_LABEL_COLOR,
      });
      return labelId;
    },
    [client, workspaceId, t],
  );

  // The same key the screen reads its team with (`team:<id>`).
  return useCreatableProjectAndLabel({
    scopeKey: `team:${teamId}`,
    labelCount,
    create,
    ...(onCreated === undefined ? {} : { onCreated }),
  });
}
