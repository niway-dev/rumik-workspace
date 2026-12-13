import { useNavigate } from "@tanstack/react-router";
import { dayGroupHeading, useMyDay, type MyDayView } from "@rumik/sync-react";
import { DayView, PageHeader, toDayViewGroups } from "@rumik/web-ui";

const TITLES: Record<MyDayView, string> = { today: "Today", "this-week": "This week" };
const EMPTY: Record<MyDayView, string> = {
  today: "Nothing is due today or tomorrow.",
  "this-week": "Nothing is planned for this week.",
};

/** Today and This week: the viewer's own issues, grouped by day, from the synced replica. */
export function MyDayScreen({ slug, view }: { slug: string; view: MyDayView }) {
  const day = useMyDay(view);
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title={TITLES[view]} />
      {day.state === "syncing" ? (
        <DayView syncing groups={[]} emptyMessage="" />
      ) : (
        <DayView
          groups={toDayViewGroups(
            day.groups,
            dayGroupHeading,
            (item) =>
              void navigate({
                to: "/w/$slug/team/$teamKey/issues",
                params: { slug, teamKey: item.teamKey },
                // A create the server has not numbered opens by its id, like the board does.
                search: { layout: "board", peek: item.key ?? item.id },
              }),
            "link",
          )}
          emptyMessage={EMPTY[view]}
          notice={day.zoneNotice}
        />
      )}
    </>
  );
}
