// Built-in views, as pure builders. Each call returns fresh objects so a caller can never corrupt
// the next one. The preset ids live in `refs.ts` (`PRESET_IDS`).
import { OPEN_STATUS_CATEGORIES } from "./filters";
import type { ViewDisplay, ViewFiltersV1 } from "./filters";

export type ViewPreset = { filters: ViewFiltersV1; display: ViewDisplay };

const activeCategories = () => ["unstarted", "started", "review"] as const;

/** Every issue of the team. */
export function allIssuesPreset(teamId: string): ViewPreset {
  return {
    filters: { v: 1, teams: [teamId] },
    display: { layout: "board", groupBy: "status", orderBy: "manual" },
  };
}

/** Work that is not waiting in the backlog and not finished. */
export function activePreset(teamId: string): ViewPreset {
  return {
    filters: { v: 1, teams: [teamId], statusCategory: [...activeCategories()] },
    display: { layout: "board", groupBy: "status", orderBy: "manual" },
  };
}

/** Urgent and high priority issues that are still open. */
export function needsAttentionPreset(teamId: string): ViewPreset {
  return {
    filters: {
      v: 1,
      teams: [teamId],
      priority: [1, 2],
      statusCategory: [...OPEN_STATUS_CATEGORIES],
    },
    display: { layout: "list", groupBy: "priority", orderBy: "manual" },
  };
}

/** Issues an agent holds an active lease on. */
export function agentLeasesPreset(teamId: string): ViewPreset {
  return {
    filters: { v: 1, teams: [teamId], lease: ["active"] },
    display: { layout: "list", groupBy: "none", orderBy: "updatedAt" },
  };
}

/** The viewer's own work in progress or about to start. */
export function myActiveWorkPreset(): ViewPreset {
  return {
    filters: { v: 1, assignee: ["me"], statusCategory: [...activeCategories()] },
    display: { layout: "list", groupBy: "status", orderBy: "priority" },
  };
}

// The Today and This week views group by day. That grouping is added later by the view layer; the
// base preset only fixes the filters and the ordering by due date.
function openAssignedToMe(): ViewPreset {
  return {
    filters: { v: 1, assignee: ["me"], statusCategory: [...OPEN_STATUS_CATEGORIES] },
    display: { layout: "list", groupBy: "none", orderBy: "dueDate" },
  };
}

/** Base of the Today view (day grouping comes later). */
export function todayBasePreset(): ViewPreset {
  return openAssignedToMe();
}

/** Base of the This week view (day grouping comes later). */
export function thisWeekBasePreset(): ViewPreset {
  return openAssignedToMe();
}
