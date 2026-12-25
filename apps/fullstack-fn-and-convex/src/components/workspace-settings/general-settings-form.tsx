import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { WorkspaceGeneralSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { errorData, errorMessage } from "@/lib/convex-errors";

export type GeneralSettingsFormProps = {
  workspaceId: string;
  canEdit: boolean;
  workspace: {
    name: string;
    slug: string;
    timezone: string;
  };
};

/**
 * The workspace's name, address and time zone, saved one field at a time. See
 * docs/features/workspace-and-teams.md (Decisions: general settings).
 */
export function GeneralSettingsForm({ workspaceId, canEdit, workspace }: GeneralSettingsFormProps) {
  const updateWorkspace = useMutation(api.workspaces.updateWorkspace);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  /** `null` once stored; a refusal of the field itself goes back to it, anything else is a toast. */
  const save = async (patch: { name?: string; timezone?: string }): Promise<string | null> => {
    try {
      await updateWorkspace({ workspaceId, ...patch });
      toast.success("Workspace settings saved");
      return null;
    } catch (error) {
      const data = errorData(error);
      if (data?.field === undefined) toast.error(errorMessage(error));
      return data?.code === "VALIDATION" ? data.message : errorMessage(error);
    }
  };

  return (
    <WorkspaceGeneralSettings
      name={workspace.name}
      slug={workspace.slug}
      timezone={workspace.timezone}
      deviceZone={deviceZone}
      canEdit={canEdit}
      onSaveName={(name) => save({ name })}
      onSaveTimeZone={(timezone) => save({ timezone })}
    />
  );
}
