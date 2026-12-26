import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { SprintsPanelCopy } from "@rumik/web-ui";

/** The words of a team's sprints panel. */
export function useSprintsPanelCopy(): SprintsPanelCopy {
  const t = useTranslations("sprints");
  return useMemo<SprintsPanelCopy>(
    () => ({
      zone: (name) => t("zone", { zone: name }),
      newSprint: t("newSprint"),
      create: t("create"),
      save: t("save"),
      cancel: t("cancel"),
      edit: t("edit"),
      close: t("close"),
      archive: t("archive"),
      archiveBlocked: t("archiveBlocked"),
      name: t("name"),
      namePlaceholder: t("namePlaceholder"),
      startsOn: t("startsOn"),
      endsOn: t("endsOn"),
      open: t("open"),
      closed: t("closed"),
      empty: t("empty"),
      readOnly: t("readOnly"),
      states: {
        upcoming: t("states.upcoming"),
        active: t("states.active"),
        ended: t("states.ended"),
        closing: t("states.closing"),
        closed: t("states.closed"),
      },
      issues: (count) => t("issues", { count }),
      closeUpcoming: t("closeUpcoming"),
      closeTitle: (label) => t("closeTitle", { label }),
      closeBody: (label, count) => t("closeBody", { label, count }),
      closeChoice: t("closeChoice"),
      carryNext: (next) => t("carryNext", { next }),
      carryNone: t("carryNone"),
      carryNoNext: t("carryNoNext"),
      closeConfirm: t("closeConfirm"),
    }),
    [t],
  );
}
