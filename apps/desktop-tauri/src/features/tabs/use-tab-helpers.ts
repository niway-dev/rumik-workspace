import { useMemo } from "react";
import { useReplicaRows, useReplicaScopes } from "@rumik/sync-react";
import { useDesktopTabs } from "./desktop-tabs-provider";
import { currentLocation } from "./tabs-reducer";

/**
 * The team a new tab opens on: the active tab's, else any tab's, else the first warm team. A team
 * the member lost is never a candidate, so a new tab never opens as "Unavailable". `null` while
 * there is none (no team is known yet).
 */
export function useNewTabTeam(): string | null {
  const { state, active } = useDesktopTabs();
  const teams = useReplicaRows("teams");
  const scopes = useReplicaScopes();
  return useMemo(() => {
    const warm = new Set(scopes?.warm ?? []);
    const fromTabs = [
      active,
      ...(state?.tabs.map((tab) => ({ location: currentLocation(tab) })) ?? []),
    ]
      .map((entry) => entry?.location)
      .find((location) => location?.kind === "team-issues" && warm.has(`team:${location.teamId}`));
    if (fromTabs?.kind === "team-issues") return fromTabs.teamId;
    return (
      (teams ?? [])
        .filter((team) => warm.has(`team:${team.id}`))
        .sort((a, b) => String(a.data.key ?? "").localeCompare(String(b.data.key ?? "")))[0]?.id ??
      null
    );
  }, [active, state, teams, scopes]);
}
