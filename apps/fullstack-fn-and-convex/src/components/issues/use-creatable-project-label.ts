import { useMutation } from "convex/react";
import { useCallback } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { scopeKey } from "@rumik/domain/scope";
import { type CreateAdapter, useCreatableProjectAndLabel } from "@rumik/sync-react";

const DEFAULT_LABEL_COLOR = "#6b7280";

/**
 * The web create handlers for an issue's team: a project or a label created in the team scope
 * through the Convex mutations, as the team settings do. The Convex queries that list them
 * refetch by themselves, so the picker sees the new row without more work.
 */
export function useWebCreatableProjectAndLabel(options: {
  workspaceId: string;
  teamId: string;
  labelCount: number;
}) {
  const { workspaceId, teamId, labelCount } = options;
  const createProject = useMutation(api.projects.createProject);
  const createLabel = useMutation(api.labels.createLabel);

  const create = useCallback<CreateAdapter>(
    async (kind, input) => {
      if (kind === "project") {
        const { projectId } = await createProject({
          operationId: input.operationId,
          workspaceId,
          scopeKey: input.scopeKey,
          name: input.name,
        });
        return projectId;
      }
      const { labelId } = await createLabel({
        operationId: input.operationId,
        workspaceId,
        scopeKey: input.scopeKey,
        name: input.name,
        color: input.color ?? DEFAULT_LABEL_COLOR,
      });
      return labelId;
    },
    [createLabel, createProject, workspaceId],
  );

  return useCreatableProjectAndLabel({ scopeKey: scopeKey.team(teamId), labelCount, create });
}
