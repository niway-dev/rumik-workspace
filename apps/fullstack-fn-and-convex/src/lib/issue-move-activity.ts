type Named = { id: string; name: string };

/** What `moveIssue` recorded, by display name; every part is optional because a row may be old. */
type MoveSummary = {
  fromTeam?: Named;
  toTeam?: Named;
  status?: { from: Named | null; to: Named };
  labels?: { mapped: { from: Named; to: Named }[]; dropped: Named[] };
  project?: { dropped: Named };
  sprint?: { dropped: { id: string } };
  assignee?: { dropped: Named };
  specDoc?: { dropped: { id: string } };
  docs?: { dropped: { id: string }[] };
  lease?: { expired: true };
};

/**
 * One line for a `move` entry of the activity:
 * `moved the issue from Team A to Team B: status to Doing; dropped label only A, the sprint`.
 */
export function describeMove(patch: unknown): string {
  if (typeof patch !== "object" || patch === null) return "moved the issue";
  const move = patch as MoveSummary;
  const route =
    move.fromTeam !== undefined && move.toTeam !== undefined
      ? `moved the issue from ${move.fromTeam.name} to ${move.toTeam.name}`
      : "moved the issue to another team";
  const changes: string[] = [];
  if (move.status !== undefined && move.status.from?.id !== move.status.to.id) {
    changes.push(`status to ${move.status.to.name}`);
  }
  const mapped = move.labels?.mapped.filter((pair) => pair.from.id !== pair.to.id) ?? [];
  if (mapped.length > 0) {
    changes.push(
      `labels ${mapped.map((pair) => `${pair.from.name} to ${pair.to.name}`).join(", ")}`,
    );
  }
  const dropped: string[] = [];
  for (const label of move.labels?.dropped ?? []) dropped.push(`label ${label.name}`);
  if (move.project !== undefined) dropped.push(`project ${move.project.dropped.name}`);
  if (move.assignee !== undefined) dropped.push(`assignee ${move.assignee.dropped.name}`);
  if (move.sprint !== undefined) dropped.push("the sprint");
  if (move.specDoc !== undefined) dropped.push("the spec document");
  const docsDropped = move.docs?.dropped.length ?? 0;
  if (docsDropped === 1) dropped.push("1 linked document");
  else if (docsDropped > 1) dropped.push(`${docsDropped} linked documents`);
  if (move.lease !== undefined) dropped.push("the expired lease");
  if (dropped.length > 0) changes.push(`dropped ${dropped.join(", ")}`);
  return changes.length === 0 ? route : `${route}: ${changes.join("; ")}`;
}
