import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { SettingsGroup, SettingsRow, TimeZoneField } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { TextSetting, useDraft } from "@/components/settings/text-setting";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { settingText } from "@/lib/settings/settings-text";

const MAX_NAME_LENGTH = 80;

const styles = stylex.create({
  value: { color: v5.ink2 },
  mono: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.label },
  zone: { maxWidth: "100%", width: "260px" },
  error: {
    color: v5.danger,
    flexBasis: "100%",
    fontSize: typeScale.label,
    margin: 0,
    textAlign: "end",
  },
});

export type GeneralSettingsFormProps = {
  workspaceId: string;
  canEdit: boolean;
  workspace: {
    name: string;
    slug: string;
    timezone: string;
  };
};

type EditableField = "name" | "timezone";

function validateName(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Workspace name is required.";
  if (trimmed.length > MAX_NAME_LENGTH) {
    return `Workspace name must be ${MAX_NAME_LENGTH} characters or fewer.`;
  }
  return null;
}

/**
 * The workspace's name, address and time zone. Each value saves apart, so saving one never writes
 * another back. See docs/features/workspace-and-teams.md (Decisions: general settings).
 */
export function GeneralSettingsForm({ workspaceId, canEdit, workspace }: GeneralSettingsFormProps) {
  const updateWorkspace = useMutation(api.workspaces.updateWorkspace);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const name = useDraft(workspace.name);
  const [sentZone, setSentZone] = useState<string | null>(null);
  const [saving, setSaving] = useState<EditableField | null>(null);
  const [serverIssue, setServerIssue] = useState<{ field: EditableField; message: string } | null>(
    null,
  );

  const nameText = settingText("workspace-name");
  const urlText = settingText("workspace-url");
  const zoneText = settingText("workspace-time-zone");

  const nameError =
    (name.dirty ? validateName(name.value) : null) ??
    (serverIssue?.field === "name" ? serverIssue.message : null);
  const zoneError = serverIssue?.field === "timezone" ? serverIssue.message : null;

  const save = async (field: EditableField, value: string) => {
    setSaving(field);
    setServerIssue(null);
    try {
      await updateWorkspace({ workspaceId, [field]: value });
      toast.success("Workspace settings saved");
      return true;
    } catch (error) {
      const data = errorData(error);
      if (data?.field === field) {
        setServerIssue({
          field,
          message: data.code === "VALIDATION" ? data.message : errorMessage(error),
        });
      } else {
        toast.error(errorMessage(error));
      }
      return false;
    } finally {
      setSaving(null);
    }
  };

  const saveName = async () => {
    const sent = name.value;
    if (validateName(sent) !== null) return;
    if (sent.trim() === workspace.name) return name.restore();
    if (await save("name", sent.trim())) name.saved(sent);
  };

  const saveZone = async (zone: string) => {
    if (zone.trim() === "" || zone === workspace.timezone) return;
    setSentZone(zone);
    await save("timezone", zone);
    setSentZone(null);
  };

  return (
    <SettingsGroup title="Workspace" scope="workspace">
      <SettingsRow
        settingId="workspace-name"
        label={nameText.label}
        {...(canEdit ? { htmlFor: "general-workspace-name" } : {})}
      >
        {canEdit ? (
          <TextSetting
            id="general-workspace-name"
            draft={name}
            error={nameError}
            saving={saving === "name"}
            onSave={() => void saveName()}
            onEdit={() => setServerIssue(null)}
          />
        ) : (
          <span {...stylex.props(styles.value)}>{workspace.name}</span>
        )}
      </SettingsRow>
      <SettingsRow settingId="workspace-url" label={urlText.label} hint={urlText.hint}>
        <span {...stylex.props(styles.mono)}>/w/{workspace.slug}</span>
      </SettingsRow>
      <SettingsRow
        settingId="workspace-time-zone"
        label={zoneText.label}
        hint={zoneText.hint}
        {...(canEdit ? { htmlFor: "general-workspace-timezone" } : {})}
      >
        {canEdit ? (
          <>
            <span {...stylex.props(styles.zone)}>
              <TimeZoneField
                id="general-workspace-timezone"
                value={sentZone ?? workspace.timezone}
                deviceZone={deviceZone}
                onValueChange={(zone) => void saveZone(zone)}
              />
            </span>
            {zoneError === null ? null : (
              <p role="alert" {...stylex.props(styles.error)}>
                {zoneError}
              </p>
            )}
          </>
        ) : (
          <span {...stylex.props(styles.mono)}>{workspace.timezone}</span>
        )}
      </SettingsRow>
    </SettingsGroup>
  );
}
