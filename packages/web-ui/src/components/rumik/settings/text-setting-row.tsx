import { useState } from "react";

import { SettingsRow, useSettingText } from "./settings-page";
import { TextSetting, useDraft, type FieldSaveResult } from "./text-setting";

export type TextSettingRowProps = {
  settingId: string;
  stored: string;
  onSave(value: string): Promise<FieldSaveResult>;
  copy: { save: string; saving: string };
  transform?(value: string): string;
  mono?: boolean;
  multiline?: boolean;
  maxLength?: number;
  placeholder?: string;
  width?: string;
};

export function TextSettingRow({
  settingId,
  stored,
  onSave,
  copy,
  transform,
  ...field
}: TextSettingRowProps) {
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
          transform === undefined
            ? draft
            : { ...draft, change: (value) => draft.change(transform(value)) }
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
