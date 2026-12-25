import type { VisibleSettingsPage } from "@rumik/web-ui";

export function rowOf(page: VisibleSettingsPage) {
  return (settingId: string): { settingId: string; label: string; hint: string | undefined } => {
    const setting = page.settings.find((candidate) => candidate.id === settingId);
    return { settingId, label: setting?.label ?? settingId, hint: setting?.hint || undefined };
  };
}
