/**
 * The workspace's General settings: its name, address and time zone. Owners and admins edit them,
 * members read them. Each value saves apart, so saving one never writes another back. Plain props.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useRef, useState } from "react";

import { TimeZoneField, type TimeZoneFieldCopy } from "../onboarding/time-zone-field";
import { SettingsGroup, SettingsRow, useSettingText } from "./settings-page";
import { TextSetting, useDraft, type FieldSaveResult } from "./text-setting";

const MAX_NAME_LENGTH = 80;

const styles = stylex.create({
  value: { color: v5.ink2, overflowWrap: "anywhere" },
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

export type WorkspaceGeneralSettingsCopy = {
  group: string;
  nameRequired: string;
  nameTooLong(max: number): string;
  save: string;
  saving: string;
  zoneField?: Partial<TimeZoneFieldCopy>;
};

export const DEFAULT_WORKSPACE_GENERAL_COPY: WorkspaceGeneralSettingsCopy = {
  group: "Workspace",
  nameRequired: "Workspace name is required.",
  nameTooLong: (max) => `Workspace name must be ${max} characters or fewer.`,
  save: "Save",
  saving: "Saving…",
};

export type WorkspaceGeneralSettingsProps = {
  name: string;
  slug: string;
  timezone: string;
  deviceZone: string;
  canEdit: boolean;
  onSaveName(name: string): Promise<FieldSaveResult>;
  onSaveTimeZone(timezone: string): Promise<FieldSaveResult>;
  copy?: Partial<WorkspaceGeneralSettingsCopy>;
};

export function WorkspaceGeneralSettings(props: WorkspaceGeneralSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_WORKSPACE_GENERAL_COPY, ...props.copy };
  const { canEdit } = props;
  const name = useDraft(props.name);
  const [saving, setSaving] = useState(false);
  const [nameRefusal, setNameRefusal] = useState<string | null>(null);
  const [sentZone, setSentZone] = useState<string | null>(null);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const zoneRequest = useRef(0);

  const validate = (value: string) => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return copy.nameRequired;
    return trimmed.length > MAX_NAME_LENGTH ? copy.nameTooLong(MAX_NAME_LENGTH) : null;
  };

  const saveName = async () => {
    const sent = name.value;
    if (validate(sent) !== null) return;
    if (sent.trim() === props.name) return name.restore();
    setSaving(true);
    setNameRefusal(null);
    const refused = await props.onSaveName(sent.trim());
    setSaving(false);
    if (refused === null) name.saved(sent);
    else if (refused !== false) setNameRefusal(refused);
  };

  const saveZone = async (zone: string) => {
    if (zone.trim() === "" || zone === (sentZone ?? props.timezone)) return;
    const request = ++zoneRequest.current;
    setSentZone(zone);
    setZoneError(null);
    const refused = await props.onSaveTimeZone(zone);
    if (request !== zoneRequest.current) return;
    setZoneError(refused === false ? null : refused);
    setSentZone(null);
  };

  return (
    <SettingsGroup title={copy.group} scope="workspace">
      <SettingsRow
        settingId="workspace-name"
        {...setting("workspace-name")}
        {...(canEdit ? { htmlFor: "general-workspace-name" } : {})}
      >
        {canEdit ? (
          <TextSetting
            id="general-workspace-name"
            draft={name}
            error={(name.dirty ? validate(name.value) : null) ?? nameRefusal}
            saving={saving}
            saveLabel={copy.save}
            savingLabel={copy.saving}
            onSave={() => void saveName()}
            onEdit={() => setNameRefusal(null)}
          />
        ) : (
          <span {...stylex.props(styles.value)}>{props.name}</span>
        )}
      </SettingsRow>
      <SettingsRow settingId="workspace-url" {...setting("workspace-url")}>
        <span {...stylex.props(styles.mono)}>/w/{props.slug}</span>
      </SettingsRow>
      <SettingsRow
        settingId="workspace-time-zone"
        {...setting("workspace-time-zone")}
        {...(canEdit ? { htmlFor: "general-workspace-timezone" } : {})}
      >
        {canEdit ? (
          <>
            <span {...stylex.props(styles.zone)}>
              <TimeZoneField
                id="general-workspace-timezone"
                value={sentZone ?? props.timezone}
                deviceZone={props.deviceZone}
                copy={copy.zoneField}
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
          <span {...stylex.props(styles.mono)}>{props.timezone}</span>
        )}
      </SettingsRow>
    </SettingsGroup>
  );
}
