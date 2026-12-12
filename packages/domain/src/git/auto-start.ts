export type AutoStartStatus = {
  id: string;
  category: "backlog" | "unstarted" | "started" | "review" | "completed" | "canceled";
  position: number;
};

/**
 * Where copying an issue's branch name moves it, when the member turned on `autoStartOnBranchCopy`:
 * the team's first `started` status, and only from `backlog` or `unstarted`. An issue already
 * started, in review, completed or canceled never moves (nothing goes backwards). `null` means
 * "leave it where it is".
 */
export function resolveAutoStartStatus(
  currentCategory: AutoStartStatus["category"],
  statuses: readonly AutoStartStatus[],
): string | null {
  if (currentCategory !== "backlog" && currentCategory !== "unstarted") return null;
  const first = statuses
    .filter((status) => status.category === "started")
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  return first?.id ?? null;
}
