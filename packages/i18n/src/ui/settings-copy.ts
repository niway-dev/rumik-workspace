import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { messages } from "..";
import { isLocale, type Locale } from "../config";
import { useLocale } from "../provider";
import { GLOBAL_SHORTCUT_ACTIONS, SHORTCUT_LIST } from "@rumik/domain/shortcuts";
import {
  settingDefaults,
  type SettingsPageCopy,
  type SettingsPanelCopy,
  type SettingsRegistryCopy,
} from "@rumik/web-ui";

export function globalShortcutSettingId(action: (typeof GLOBAL_SHORTCUT_ACTIONS)[number]): string {
  return `global-shortcut-${action.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/**
 * The registry's words in one language. The shortcut rows take theirs from the shortcut catalog's
 * own messages, so a key's name is translated once.
 */
export function settingsRegistryCopy(locale: Locale): SettingsRegistryCopy {
  const { settingsRegistry, shortcuts } = messages[locale];
  const inApp = shortcuts.inApp as Record<string, { label: string; desktopLabel?: string }>;
  const global = GLOBAL_SHORTCUT_ACTIONS.map((action) => [
    globalShortcutSettingId(action),
    { label: shortcuts.actions[action].label, hint: shortcuts.actions[action].hint },
  ]);
  const listed = SHORTCUT_LIST.filter((spec) => spec.menu !== undefined).flatMap((spec) => {
    const entry = inApp[spec.i18nKey.slice(spec.i18nKey.lastIndexOf(".") + 1)];
    return entry === undefined
      ? []
      : [[`shortcut-${spec.id}`, { label: entry.desktopLabel ?? entry.label }]];
  });
  return {
    groups: settingsRegistry.groups,
    pages: settingsRegistry.pages,
    settings: { ...settingsRegistry.settings, ...Object.fromEntries([...global, ...listed]) },
  };
}

export type SettingsCopy = {
  registry: SettingsRegistryCopy;
  panel: SettingsPanelCopy;
  page: SettingsPageCopy;
};

/** Every word the shared settings components show, so none of them stays in English. */
export function useSettingsCopy(): SettingsCopy {
  const current = useLocale();
  const panel = useTranslations("settingsPanel");
  const scope = useTranslations("settingsScope");
  const locale: Locale = isLocale(current) ? current : "en";
  const registry = useMemo(() => settingsRegistryCopy(locale), [locale]);
  return useMemo(
    () => ({
      registry,
      panel: {
        title: panel("title"),
        search: panel("search"),
        clearSearch: panel("clearSearch"),
        results: (count) => panel("results", { count }),
        noMatch: (query) => panel("noMatch", { query }),
        noMatchHint: panel("noMatchHint"),
        showAll: panel("showAll"),
        opensBrowser: panel("opensBrowser"),
      },
      page: {
        scopeDevice: scope("device"),
        scopeAccount: scope("account"),
        scopeWorkspace: scope("workspace"),
        scopeTeam: (team) => scope("team", { team }),
        // The rows of the shared views take their words from the registry, like search results.
        setting: (id) => {
          const fallback = settingDefaults(id);
          const words = registry.settings?.[id];
          return { label: words?.label ?? fallback.label, hint: words?.hint ?? fallback.hint };
        },
      },
    }),
    [registry, panel, scope],
  );
}
