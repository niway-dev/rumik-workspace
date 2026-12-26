import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { WorkspaceGeneralSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { saveField } from "@/lib/attempt";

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

  const save = (field: "name" | "timezone", value: string) =>
    saveField(field, async () => {
      await updateWorkspace({ workspaceId, [field]: value });
      toast.success("Workspace settings saved");
    });

  return (
    <WorkspaceGeneralSettings
      name={workspace.name}
      slug={workspace.slug}
      timezone={workspace.timezone}
      deviceZone={deviceZone}
      canEdit={canEdit}
      onSaveName={(name) => save("name", name)}
      onSaveTimeZone={(timezone) => save("timezone", timezone)}
    />
  );
}
