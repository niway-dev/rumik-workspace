import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";
import { useUiCopy } from "@rumik/web-ui";
import type { TabWords } from "./tab-title";

/** The words of the tab titles that are not a name from the replica, in the app's language. */
export function useTabWords(): TabWords {
  const tSettings = useTranslations("settingsPanel");
  const tSidebar = useTranslations("sidebar");
  const tShell = useTranslations("shellNav");
  const { card, presets } = useUiCopy().issues;
  return useMemo(
    () => ({
      settings: tSettings("title"),
      unavailable: tShell("unavailable"),
      issues: tSidebar("issues"),
      inbox: tSidebar("inbox"),
      home: tSidebar("home"),
      calendar: tSidebar("calendar"),
      trash: tSidebar("trash"),
      workspace: tSidebar("workspace"),
      overview: tSidebar("overview"),
      today: tSidebar("today"),
      thisWeek: tSidebar("thisWeek"),
      notes: tSidebar("notes"),
      knowledgeBank: tShell("knowledgeBank"),
      untitled: tShell("untitled"),
      docs: tSidebar("docs"),
      sprints: tSidebar("sprints"),
      unsynced: card.unsynced,
      presets,
    }),
    [tSettings, tSidebar, tShell, card, presets],
  );
}
