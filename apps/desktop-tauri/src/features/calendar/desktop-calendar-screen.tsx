import { typeScale } from "@rumik/tokens/type.stylex";
import * as stylex from "@stylexjs/stylex";
import { useMemo, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { sprintErrorMessage } from "@rumik/convex-api/convex/lib/errors";
import { newLogicalId } from "@rumik/domain/scope";
import { useTranslations } from "@rumik/i18n";
import { useCalendar } from "@rumik/sync-react";
import { SprintCalendar, type SprintCalendarCopy } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useIsOnline } from "@/features/directory/directory-support";

const styles = stylex.create({
  title: { fontSize: typeScale.h3, fontWeight: 600, margin: "0 0 12px" },
});

type Props = {
  workspaceId: string;
  /** The sprint whose detail is open: the panel's sprint rows set it too. */
  selectedSprintId: string | null;
  onSelect(sprintId: string | null): void;
};

/**
 * Every team's sprints on the same dates. The lanes come from the replica (`useCalendar`), so the
 * screen draws offline; closing and starting are direct online mutations, as on the Sprints
 * screen, because the server checks the caller's role and that the dates do not overlap.
 */
export function DesktopCalendarScreen({ workspaceId, selectedSprintId, onSelect }: Props) {
  const t = useTranslations("calendar");
  const client = useConvexClient();
  const online = useIsOnline();
  const calendar = useCalendar();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = useMemo<SprintCalendarCopy>(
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

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    if (!online) {
      setError(t("offline"));
      return;
    }
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(sprintErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0, padding: "14px 16px" }}>
      <h1 {...stylex.props(styles.title)}>{t("title")}</h1>
      {calendar.state === "syncing" ? (
        <p aria-busy role="status">
          {t("loading")}
        </p>
      ) : calendar.lanes.length === 0 ? (
        <p>{t("noTeams")}</p>
      ) : (
        <SprintCalendar
          lanes={calendar.lanes}
          selectedSprintId={selectedSprintId}
          onSelect={onSelect}
          busy={busy}
          error={error}
          copy={copy}
          onClose={(id, carryTo) =>
            void run(() =>
              client.mutation(api.sprints.closeSprint, {
                workspaceId,
                operationId: newLogicalId(),
                sprintId: id,
                carryTo,
              }),
            )
          }
          onStart={(id, startsOn) =>
            void run(() =>
              client.mutation(api.sprints.updateSprint, {
                workspaceId,
                operationId: newLogicalId(),
                sprintId: id,
                startsOn,
              }),
            )
          }
        />
      )}
    </div>
  );
}
