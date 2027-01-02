import type { CatalogRoute, WhoAmI } from "@rumik/agent-sdk";
import { table, truncate } from "./format";

export const ROUTE_COMMANDS: Record<string, string> = {
  "agent.whoami": "rumik whoami",
  "agent.catalog": "rumik capabilities",
  "issues.list": "rumik issues list",
  "issues.get": "rumik issues get",
  "issues.activity": "rumik issues history",
  "issues.start": "rumik issues start",
  "issues.create": "rumik issues create",
  "issues.update": "rumik issues update",
  "comments.list": "rumik comments list",
  "comments.create": "rumik comments add",
  "leases.renew": "rumik leases renew",
  "leases.release": "rumik leases release",
  "drafts.create": "rumik docs push",
  "drafts.publish": "rumik drafts publish",
  "statuses.list": "rumik context",
  "labels.list": "rumik context",
  "projects.list": "rumik projects list",
  "projects.create": "rumik projects create",
  "workflow.get": "rumik workflow show",
  "workflow.apply": "rumik workflow apply",
  "docs.list": "rumik docs list",
  "docs.get": "rumik docs get",
  "docs.create": "rumik docs create",
  "docs.update": "rumik docs update",
  "docs.publish": "rumik docs publish",
};

// Keep `route` on an entry an agent may gain: docs/features/cli.md (capabilities), else it goes stale.
export const PERSON_ACTIONS: readonly { action: string; route?: string }[] = [
  { action: "Create a team", route: "teams.create" },
  { action: "Create a label", route: "labels.create" },
  { action: "Create a project", route: "projects.create" },
  { action: "Change a team's statuses and GitHub rules", route: "workflow.apply" },
  { action: "Rename, edit or delete a label, project, status or team" },
  { action: "Invite or remove members, and change roles or team membership" },
  { action: "Create agents, and mint or revoke API keys with their scopes and teams" },
  { action: "Delete, archive or restore an issue or a document" },
  { action: "Move an issue to another team" },
  { action: "Choose who an issue is assigned to (this CLI cannot name a member)" },
  { action: "Edit or delete a comment, and upload files or images" },
  { action: "Plan and close sprints, and save views" },
  { action: "Connect GitHub and link repositories" },
  { action: "Publish a publish-mode document, or share a document with another team" },
  { action: "Edit a workspace-wide document directly (an agent can only propose the change)" },
  { action: "Release another agent's lease" },
  { action: "Change workspace settings, and export or delete an account" },
];

export type Capability = { route: string; command: string | null; summary: string; inApp?: string };

export type Capabilities = {
  workspace: { id: string; slug: string };
  teams: string[];
  scopes: string[];
  can: Capability[];
  needsScope: (Capability & { scopes: string[] })[];
  personOnly: string[];
  notOnServer: { route: string; command: string }[];
  notes: string[];
};

function importNote(has: (scope: string) => boolean): string {
  const missing = ["read", "drafts:write"].filter((scope) => !has(scope));
  if (missing.length > 0) {
    return `\`rumik import linear\` needs the ${missing.join(" and ")} scope(s): see \`rumik guide import\`.`;
  }
  return has("publish")
    ? "`rumik import linear` writes issues and comments live; `rumik guide import` says what it leaves out."
    : "`rumik import linear` makes private drafts without comments until the key has publish.";
}

export function capabilitiesOf(who: WhoAmI, routes: readonly CatalogRoute[]): Capabilities {
  const scopes: string[] = [...who.scopes];
  const has = (scope: string) => scopes.includes(scope);
  const offered = new Set(routes.map((route) => route.name));
  const can: Capabilities["can"] = [];
  const needsScope: Capabilities["needsScope"] = [];
  for (const route of routes) {
    const command = ROUTE_COMMANDS[route.name] ?? null;
    const inApp = PERSON_ACTIONS.find((entry) => entry.route === route.name)?.action;
    const row = {
      route: route.name,
      command,
      summary: route.summary,
      ...(command === null && inApp !== undefined ? { inApp } : {}),
    };
    if (route.callable) can.push(row);
    else needsScope.push({ ...row, scopes: [route.scope].flat() });
  }

  const notes = [
    "Scopes are not the whole answer: the server also checks the person's current role and the key's teams on each call.",
  ];
  if (has("workflow:write") && offered.has("workflow.apply")) {
    notes.push(
      "`rumik workflow apply` works only on a team the person leads, or for an owner or admin.",
    );
  }
  if (has("drafts:write") && !has("publish")) {
    notes.push(
      "Without publish, `rumik issues create` and `rumik docs create` make private drafts that a person publishes.",
    );
  }
  if (!has("read")) {
    notes.push("Without read, `rumik context` and looking up names do not work.");
  }
  notes.push(importNote(has));
  if ([...can, ...needsScope].some((row) => row.command === null)) {
    notes.push(
      "A route with no rumik command (`command` is null in --json) cannot be done with this CLI yet. Never call the HTTP API for it.",
    );
  }

  return {
    workspace: { id: who.workspace.id, slug: who.workspace.slug },
    teams: who.teams.map((team) => team.key),
    scopes,
    can,
    needsScope,
    personOnly: PERSON_ACTIONS.filter(
      (entry) => entry.route === undefined || !offered.has(entry.route),
    ).map((entry) => entry.action),
    notOnServer: Object.entries(ROUTE_COMMANDS)
      .filter(([route]) => !offered.has(route))
      .map(([route, command]) => ({ route, command })),
    notes,
  };
}

const label = (row: Capability) => row.command ?? row.route;

const hasCommand = (row: Capability) => row.command !== null;

const needs = (scopes: readonly string[]) => `needs ${scopes.join(" or ")}`;

const unique = (rows: string[][]) => [
  ...new Map(rows.map((row) => [`${row[0]}\n${row[1]}`, row])).values(),
];

function canRows(can: readonly Capability[]): string[][] {
  const summaries = new Map<string, string[]>();
  for (const row of can) {
    summaries.set(label(row), [...(summaries.get(label(row)) ?? []), row.summary]);
  }
  return [...summaries].map(([name, parts]) => [`  ${name}`, truncate(parts.join(" "), 80)]);
}

export function renderCapabilities(value: Capabilities): string {
  const lines = [
    `workspace ${value.workspace.slug}; teams ${value.teams.join(", ") || "none"}; scopes ${value.scopes.join(", ") || "none"}`,
    "",
    "THIS KEY CAN",
    table(canRows(value.can.filter(hasCommand))),
  ];
  const needsScope = value.needsScope.filter(hasCommand);
  if (needsScope.length > 0) {
    lines.push(
      "",
      "NEEDS ANOTHER SCOPE (a person mints a key with it: Settings, Agents, Mint key)",
      table(unique(needsScope.map((row) => [`  ${label(row)}`, needs(row.scopes)]))),
    );
  }
  const noCommand = [
    ...value.can
      .filter((row) => !hasCommand(row))
      .map((row) => ({ row, scope: "the key has its scope" })),
    ...value.needsScope
      .filter((row) => !hasCommand(row))
      .map((row) => ({ row, scope: needs(row.scopes) })),
  ];
  if (noCommand.length > 0) {
    lines.push(
      "",
      "NO RUMIK COMMAND YET",
      table(
        noCommand.map(({ row, scope }) => [
          `  ${row.route}`,
          row.inApp === undefined ? scope : `${scope}; a person does it in the app for now`,
        ]),
      ),
    );
  }
  lines.push("", "ONLY A PERSON, IN THE APP", ...value.personOnly.map((action) => `  - ${action}`));
  if (value.notOnServer.length > 0) {
    lines.push(
      "",
      "NOT ON THIS SERVER (it is older than this CLI)",
      table(value.notOnServer.map((row) => [`  ${row.command}`, row.route])),
    );
  }
  lines.push("", "NOTES", ...value.notes.map((note) => `  - ${note}`));
  return lines.join("\n");
}
