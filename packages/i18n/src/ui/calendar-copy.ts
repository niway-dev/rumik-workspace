import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { SprintCalendarCopy } from "@rumik/web-ui";

/** The words of the sprint calendar. */
export function useSprintCalendarCopy(): SprintCalendarCopy {
  const t = useTranslations("calendar");
  return useMemo<SprintCalendarCopy>(
    () => ({
      label: t("label"),
      zone: (zone) => t("zone", { zone }),
      loadingLane: (team) => t("loadingLane", { team }),
      noSprints: t("noSprints"),
      today: (day) => t("today", { day }),
      detail: t("detail"),
      pickSprint: t("pickSprint"),
      states: {
        upcoming: t("states.upcoming"),
        active: t("states.active"),
        ended: t("states.ended"),
        closing: t("states.closing"),
        closed: t("states.closed"),
      },
      issues: (count) => t("issues", { count }),
      unfinished: (count) => t("unfinished", { count }),
      close: t("close"),
      closeUpcoming: t("closeUpcoming"),
      startNow: (next) => t("startNow", { next }),
      readOnly: t("readOnly"),
      bar: (label, startsOn, endsOn, state) => t("bar", { label, startsOn, endsOn, state }),
      cancel: t("cancel"),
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
