// What each role can do, as one table. The Workspace page and the Invite dialog draw it, and a
// scenario test in `convex-api` runs one representative case per row through the model entry
// points, so the copy cannot drift silently from the rules the server enforces.

/** The columns of the table: workspace roles, the team lead (a team role) and an agent. */
export const CAPABILITY_ROLES = ["owner", "admin", "member", "lead", "agent"] as const;
export type CapabilityRole = (typeof CAPABILITY_ROLES)[number];

/** One cell: a plain `yes` or `no`, or a `yes` with the short condition that bounds it. */
export type CapabilityCell = { can: false } | { can: true; condition?: string };

export type RoleCapability = {
  /** Stable id, the key the scenario test and the UI use. */
  id: string;
  /** The action, as a short imperative phrase. */
  action: string;
  cells: Record<CapabilityRole, CapabilityCell>;
};

const YES: CapabilityCell = { can: true };
const NO: CapabilityCell = { can: false };
const yes = (condition: string): CapabilityCell => ({ can: true, condition });

/** Display names of the columns. A team lead is a member with the lead role in one team. */
export const CAPABILITY_ROLE_LABELS: Record<CapabilityRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  lead: "Team lead",
  agent: "Agent",
};

export const ROLE_CAPABILITIES: readonly RoleCapability[] = [
  {
    id: "read-team-work",
    action: "Read a team's issues and docs",
    cells: {
      owner: yes("every team"),
      admin: yes("every team"),
      member: yes("teams they joined"),
      lead: yes("teams they joined"),
      agent: yes("teams its key reaches"),
    },
  },
  {
    id: "write-in-team",
    action: "Write in a team",
    cells: {
      owner: yes("after joining"),
      admin: yes("after joining"),
      member: yes("teams they joined"),
      lead: yes("teams they joined"),
      agent: yes("as drafts, in teams its key reaches"),
    },
  },
  {
    id: "change-team-config",
    action: "Change a team's statuses and labels",
    cells: {
      owner: YES,
      admin: YES,
      member: NO,
      lead: yes("their own team"),
      agent: NO,
    },
  },
  {
    id: "manage-team-members",
    action: "Add or remove team members",
    cells: {
      owner: YES,
      admin: YES,
      member: NO,
      lead: yes("their own team"),
      agent: NO,
    },
  },
  {
    id: "leave-team",
    action: "Leave a team",
    cells: {
      owner: yes("themselves only"),
      admin: yes("themselves only"),
      member: yes("themselves only"),
      lead: yes("themselves only"),
      agent: NO,
    },
  },
  {
    id: "invite",
    action: "Invite people to the workspace",
    cells: {
      owner: YES,
      admin: yes("as members, not admins"),
      member: NO,
      lead: NO,
      agent: NO,
    },
  },
  {
    id: "suspend-remove-members",
    action: "Suspend or remove a member",
    cells: {
      owner: YES,
      admin: yes("not on an owner"),
      member: NO,
      lead: NO,
      agent: NO,
    },
  },
  {
    id: "act-on-owner",
    action: "Suspend or remove an owner",
    cells: {
      owner: yes("never the last owner; change role before removing"),
      admin: NO,
      member: NO,
      lead: NO,
      agent: NO,
    },
  },
  {
    id: "change-roles",
    action: "Change a member's role",
    cells: { owner: YES, admin: NO, member: NO, lead: NO, agent: NO },
  },
  {
    id: "connect-github",
    action: "Connect GitHub",
    cells: { owner: YES, admin: NO, member: NO, lead: NO, agent: NO },
  },
  {
    id: "read-private",
    action: "Read someone else's Private docs",
    cells: { owner: NO, admin: NO, member: NO, lead: NO, agent: NO },
  },
  {
    id: "use-own-private",
    action: "Work in their own Private",
    cells: {
      owner: YES,
      admin: YES,
      member: YES,
      lead: YES,
      agent: yes("only drafts it creates, in its delegator's"),
    },
  },
];

/** The row with this id; throws on an unknown id so a typo fails a test, not a screen. */
export function capabilityRow(id: string): RoleCapability {
  const row = ROLE_CAPABILITIES.find((entry) => entry.id === id);
  if (row === undefined) throw new Error(`Unknown capability row: ${id}`);
  return row;
}

/** The cell as one line of text: `Yes`, `No` or `Yes, <condition>`. */
export function describeCell(cell: CapabilityCell): string {
  if (!cell.can) return "No";
  return cell.condition === undefined ? "Yes" : `Yes, ${cell.condition}`;
}
