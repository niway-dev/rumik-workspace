import { useNavigate, useRouter } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { SidebarItem } from "@rumik/web-ui";
import { useOpenChangeset, useReplicaRows } from "@rumik/sync-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  groupLabel: { fontSize: typeScale.caption, opacity: 0.7, padding: "4px 8px" },
});

type LiveTeam = { teamId: string; key: string };

/**
 * The member's open private draft, with its name and the number of changes in it, as a way back to
 * the issues page of the team its first change targets. The draft and the team come from the
 * replica, so a reload shows the entry before Convex answers; live `listTeams` wins once it has.
 * A draft with no changes shows nothing.
 */
export function PrivateDraftEntry({
  slug,
  liveTeams,
}: {
  slug: string;
  liveTeams: readonly LiveTeam[] | undefined;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const { changeset } = useOpenChangeset();
  const replicaTeams = useReplicaRows("teams");
  const target = changeset?.ops[0]?.targetScopeKey;
  const teamId = target?.startsWith("team:") ? target.slice("team:".length) : undefined;
  if (changeset === null || changeset.ops.length === 0 || teamId === undefined) return null;
  const teamKey =
    liveTeams !== undefined
      ? liveTeams.find((team) => team.teamId === teamId)?.key
      : (replicaTeams ?? []).find((row) => row.id === teamId && row.data.archivedAt === undefined)
          ?.data.key;
  if (typeof teamKey !== "string") return null;
  // A plain anchor, not a router `Link`: the router would mark the row current next to the team's
  // own Issues row, and the draft row is never the place you are, only the way back to it.
  const destination = {
    to: "/w/$slug/team/$teamKey/issues",
    params: { slug, teamKey },
    search: { layout: "board", peek: undefined },
  } as const;
  return (
    <section aria-label="Private drafts">
      <div {...stylex.props(styles.groupLabel)}>Private drafts</div>
      <SidebarItem
        label={changeset.name}
        count={changeset.ops.length}
        icon={<FileText size={14} aria-hidden />}
        href={router.buildLocation(destination).href}
        onClick={(event) => {
          if (
            event === undefined ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          void navigate(destination);
        }}
      />
    </section>
  );
}
