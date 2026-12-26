/**
 * A team's General settings: name, key, description and time zone. Leads and admins edit them,
 * members read them. Plain props: the app saves and says what the server refused.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useState } from "react";

import { Button } from "../../ui/button";
import { TimeZoneField, type TimeZoneFieldCopy } from "../onboarding/time-zone-field";
import { SettingsGroup, SettingsRow, useSettingText } from "./settings-page";
import { TextSetting, useDraft, type FieldSaveResult } from "./text-setting";

const styles = stylex.create({
  note: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
  value: { color: v5.ink2, overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  zone: { display: "flex", flexDirection: "column", gap: "6px", maxWidth: "100%", width: "280px" },
  zoneNote: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
});

const DESCRIPTION_MAX = 500;
const KEY_MAX = 5;

export type TeamGeneralSettingsCopy = {
  group: string;
  join(team: string): string;
  noDescription: string;
  /** Under the picker while the team stores no zone of its own. */
  inherited(zone: string): string;
  useWorkspaceZone: string;
  save: string;
  saving: string;
  zoneField?: Partial<TimeZoneFieldCopy>;
};

export const DEFAULT_TEAM_GENERAL_COPY: TeamGeneralSettingsCopy = {
  group: "Team",
  join: (team) => `Join ${team} to see its settings.`,
  noDescription: "No description",
  inherited: (zone) => `Follows the workspace's zone: ${zone}`,
  useWorkspaceZone: "Use the workspace's zone",
  save: "Save",
  saving: "Saving…",
};

export type TeamGeneralSettingsProps = {
  teamName: string;
  teamKey: string;
  description: string;
  /** The team's own IANA zone, or `null` when it follows the workspace's. */
  timezone: string | null;
  workspaceTimezone: string;
  deviceZone: string;
  canRead: boolean;
  canManage: boolean;
  onSaveName(name: string): Promise<FieldSaveResult>;
  onSaveKey(key: string): Promise<FieldSaveResult>;
  onSaveDescription(description: string): Promise<FieldSaveResult>;
  onZoneChange(zone: string | null): void;
  copy?: Partial<TeamGeneralSettingsCopy>;
};

function TextRow({
  settingId,
  stored,
  onSave,
  copy,
  upperCase,
  ...field
}: {
  settingId: string;
  stored: string;
  onSave(value: string): Promise<FieldSaveResult>;
  copy: TeamGeneralSettingsCopy;
  upperCase?: boolean;
  mono?: boolean;
  multiline?: boolean;
  maxLength?: number;
  width?: string;
}) {
  const setting = useSettingText();
  const draft = useDraft(stored);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const value = draft.value;
    setSaving(true);
    setError(null);
    const refused = await onSave(value);
    setSaving(false);
    if (refused === null) draft.saved(value);
    else if (refused !== false) setError(refused);
  };
  const id = `${settingId}-field`;
  return (
    <SettingsRow settingId={settingId} htmlFor={id} {...setting(settingId)}>
      <TextSetting
        {...field}
        id={id}
        draft={
          upperCase === true
            ? { ...draft, change: (value) => draft.change(value.toUpperCase()) }
            : draft
        }
        error={error}
        saving={saving}
        saveLabel={copy.save}
        savingLabel={copy.saving}
        onSave={() => void save()}
        onEdit={() => setError(null)}
      />
    </SettingsRow>
  );
}

export function TeamGeneralSettings(props: TeamGeneralSettingsProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_TEAM_GENERAL_COPY, ...props.copy };
  if (!props.canRead) return <p {...stylex.props(styles.note)}>{copy.join(props.teamName)}</p>;
  const { canManage, timezone, workspaceTimezone } = props;

  return (
    <SettingsGroup title={copy.group} scope="team">
      {canManage ? (
        <>
          <TextRow
            settingId="team-name"
            stored={props.teamName}
            onSave={props.onSaveName}
            copy={copy}
          />
          <TextRow
            settingId="team-key"
            stored={props.teamKey}
            onSave={props.onSaveKey}
            copy={copy}
            upperCase
            mono
            maxLength={KEY_MAX}
            width="120px"
          />
          <TextRow
            settingId="team-description"
            stored={props.description}
            onSave={props.onSaveDescription}
            copy={copy}
            multiline
            maxLength={DESCRIPTION_MAX}
          />
          <SettingsRow
            settingId="team-time-zone"
            htmlFor="team-time-zone-field"
            {...setting("team-time-zone")}
          >
            <div {...stylex.props(styles.zone)}>
              <TimeZoneField
                id="team-time-zone-field"
                value={timezone ?? workspaceTimezone}
                deviceZone={props.deviceZone}
                copy={copy.zoneField}
                onValueChange={props.onZoneChange}
              />
              {timezone === null ? (
                <p {...stylex.props(styles.zoneNote)}>{copy.inherited(workspaceTimezone)}</p>
              ) : (
                <>
                  <p {...stylex.props(styles.zoneNote)}>{timezone}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => props.onZoneChange(null)}
                  >
                    {copy.useWorkspaceZone}
                  </Button>
                </>
              )}
            </div>
          </SettingsRow>
        </>
      ) : (
        <>
          <SettingsRow settingId="team-name" {...setting("team-name")}>
            <span {...stylex.props(styles.value)}>{props.teamName}</span>
          </SettingsRow>
          <SettingsRow settingId="team-key" {...setting("team-key")}>
            <span {...stylex.props(styles.value, styles.mono)}>{props.teamKey}</span>
          </SettingsRow>
          <SettingsRow settingId="team-description" {...setting("team-description")}>
            <span {...stylex.props(styles.value)}>{props.description || copy.noDescription}</span>
          </SettingsRow>
          <SettingsRow settingId="team-time-zone" {...setting("team-time-zone")}>
            <span {...stylex.props(styles.value)}>
              {timezone ?? copy.inherited(workspaceTimezone)}
            </span>
          </SettingsRow>
        </>
      )}
    </SettingsGroup>
  );
}
