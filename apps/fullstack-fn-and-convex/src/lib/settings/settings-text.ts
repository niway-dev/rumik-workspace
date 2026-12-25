import { SETTINGS, SETTINGS_PAGES, type SettingsPageId } from "@rumik/web-ui";

/** A page's title and description, from the registry the sidebar and search read. */
export function pageText(page: SettingsPageId): { title: string; description: string } {
  const definition = SETTINGS_PAGES.find((entry) => entry.id === page);
  return { title: definition?.title ?? "", description: definition?.description ?? "" };
}

/** A setting's row label and hint, from the same registry, so a result and its row read alike. */
export function settingText(settingId: string): { label: string; hint: string } {
  const definition = SETTINGS.find((entry) => entry.id === settingId);
  return {
    label: definition?.labels?.web ?? definition?.label ?? "",
    hint: definition?.hint ?? "",
  };
}
