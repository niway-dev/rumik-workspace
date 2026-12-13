import { dayGroupHeading, useMyDay, type MyDayView } from "@rumik/sync-react";
import { DayView, PageHeader, toDayViewGroups } from "@rumik/web-ui";
import { useTranslations } from "@rumik/i18n";

const EMPTY: Record<MyDayView, string> = {
  today: "Nothing is due today or tomorrow.",
  "this-week": "Nothing is planned for this week.",
};

/** Today and This week on the desktop: the viewer's own issues by day, opened in a team peek. */
export function MyDayScreen({
  view,
  onOpenIssue,
}: {
  view: MyDayView;
  /** Opens the issue in its team's screen with the peek open. */
  onOpenIssue(teamId: string, issueId: string): void;
}) {
  const t = useTranslations();
  const day = useMyDay(view);
  return (
    <>
      <PageHeader title={view === "today" ? t("myDay.today") : t("myDay.thisWeek")} />
      <div style={{ flex: "1 1 0", minHeight: 0, overflow: "auto" }}>
        {day.state === "syncing" ? (
          <DayView syncing groups={[]} emptyMessage="" />
        ) : (
          <DayView
            groups={toDayViewGroups(
              day.groups,
              dayGroupHeading,
              (item) => onOpenIssue(item.teamId, item.id),
              "text",
            )}
            emptyMessage={EMPTY[view]}
            notice={day.zoneNotice}
          />
        )}
      </div>
    </>
  );
}
