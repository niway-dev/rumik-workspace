import type { RumikClient, WhoAmIWithContext } from "@rumik/agent-sdk";

/** Ids to the names the workspace gave them, from the cached context; empty when the key cannot read it. */
export type NameBook = {
  status(id: string): string;
  statusCategory(id: string): string | undefined;
  label(id: string): string;
  project(id: string): string;
  teamKeyOfScope(scopeKey: string): string | undefined;
};

export function nameBookOf(context: WhoAmIWithContext | null): NameBook {
  const statuses = new Map<string, { name: string; category: string }>();
  const labels = new Map<string, string>();
  const projects = new Map<string, string>();
  const teams = new Map<string, string>();
  if (context !== null) {
    for (const row of context.context.workspace.labels) labels.set(row.id, row.name);
    for (const row of context.context.workspace.projects) projects.set(row.id, row.name);
    for (const team of context.context.teams) {
      teams.set(`team:${team.teamId}`, team.teamKey);
      for (const row of team.statuses)
        statuses.set(row.id, { name: row.name, category: row.category });
      for (const row of team.labels) labels.set(row.id, row.name);
      for (const row of team.projects) projects.set(row.id, row.name);
    }
  }
  return {
    status: (id) => statuses.get(id)?.name ?? id,
    statusCategory: (id) => statuses.get(id)?.category,
    label: (id) => labels.get(id) ?? id,
    project: (id) => projects.get(id) ?? id,
    teamKeyOfScope: (scopeKey) => teams.get(scopeKey),
  };
}

/** The name book, or an id-only one when the context cannot be read (a key without the `read` scope). */
export async function loadNames(client: RumikClient): Promise<NameBook> {
  try {
    return nameBookOf(await client.context());
  } catch {
    return nameBookOf(null);
  }
}
