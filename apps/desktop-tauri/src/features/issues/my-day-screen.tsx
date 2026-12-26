import { dayGroupHeading, useMyDay, type MyDayView } from "@rumik/sync-react";
import { DayView, PageHeader, toDayViewGroups, useUiCopy, useUiLocale } from "@rumik/web-ui";
import { useTranslations } from "@rumik/i18n";

const EMPTY = {
  today: "myDay.emptyToday",
  "this-week": "myDay.emptyThisWeek",
} as const satisfies Record<MyDayView, string>;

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
  const day = useMyDay(view, t("issuesScreen.unknownStatus"));
  const words = useUiCopy().home.dayGroups;
  const locale = useUiLocale();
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
              (group) => dayGroupHeading(group, words, locale),
              (item) => onOpenIssue(item.teamId, item.id),
              "text",
            )}
            emptyMessage={t(EMPTY[view])}
            notice={day.zoneNotice}
          />
        )}
      </div>
    </>
  );
}
