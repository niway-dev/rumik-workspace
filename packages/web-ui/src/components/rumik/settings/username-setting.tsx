import { normalizeUsername, USERNAME_MAX } from "@rumik/domain/people";

import { SettingsRow, useSettingText } from "./settings-page";
import type { FieldSaveResult } from "./text-setting";
import { TextSettingRow } from "./text-setting-row";

export type UsernameSettingCopy = { loading: string; save: string; saving: string };

export const DEFAULT_USERNAME_COPY: UsernameSettingCopy = {
  loading: "Loading…",
  save: "Save",
  saving: "Saving…",
};

export type UsernameSettingProps = {
  ready: boolean;
  /** `null` for a member who has none yet; `suggested` is then shown as an example. */
  username: string | null;
  suggested: string;
  onSave(username: string): Promise<FieldSaveResult>;
  copy?: Partial<UsernameSettingCopy>;
};

export function UsernameSetting({
  ready,
  username,
  suggested,
  onSave,
  copy: words,
}: UsernameSettingProps) {
  const setting = useSettingText();
  const copy = { ...DEFAULT_USERNAME_COPY, ...words };
  if (!ready) {
    return (
      <SettingsRow settingId="username" {...setting("username")}>
        {copy.loading}
      </SettingsRow>
    );
  }
  return (
    <TextSettingRow
      settingId="username"
      stored={username ?? ""}
      onSave={onSave}
      copy={copy}
      transform={normalizeUsername}
      mono
      maxLength={USERNAME_MAX}
      placeholder={suggested}
    />
  );
}
