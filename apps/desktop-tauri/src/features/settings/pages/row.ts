import type { VisibleSettingsPage } from "@rumik/web-ui";

/** The `settingId`, label and hint of one row, as the registry (and so the search) names it. */
export function rowOf(page: VisibleSettingsPage) {
  return (settingId: string): { settingId: string; label: string; hint: string | undefined } => {
    const setting = page.settings.find((candidate) => candidate.id === settingId);
    return { settingId, label: setting?.label ?? settingId, hint: setting?.hint || undefined };
  };
}
