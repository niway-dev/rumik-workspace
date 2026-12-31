import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { identityFor, insertMember, insertTeamMember, newTest, seedWorkspace } from "./helpers";
import { newLogicalId } from "@rumik/domain/scope";

export const IGNORED_TABLES: Record<string, string> = {
  rateLimits: "token buckets of convex-helpers: a debit is accounting, not team data",
};

export const IGNORED_FIELDS: Record<string, { field: string; reason: string }> = {
  agentKeys: { field: "lastUsedAt", reason: "bookkeeping of the write debit, not team data" },
};

const SYSTEM_TABLES = ["_storage", "_scheduled_functions"] as const;

export const ATTACKERS = [
  "anonymous",
  "outsider",
  "otherOwnerInVictim",
  "otherOwnerSmuggling",
  "teamBMember",
  "teamBLead",
  "suspended",
  "removed",
  "formerMember",
] as const;
export type Attacker = (typeof ATTACKERS)[number];
export type LegitActor = "olivia" | "alice" | "carol" | "invitee";
export type ActorName =
  | LegitActor
  | Exclude<Attacker, "otherOwnerInVictim" | "otherOwnerSmuggling" | "formerMember">;
export type Actor = ActorName | "otherOwner";

export async function seedWorld() {
  const t = newTest();
  presenceTest.register(t);
  prosemirrorSyncTest.register(t);
  const base = await seedWorkspace(t);
  const { workspaceId, teamA, teamB } = base;

  const join = async (
    name: string,
    teamId: string,
    role: "member" | "lead",
    status: "active" | "suspended" | "removed",
  ) => {
    const identity = identityFor(`${name}@example.com`);
    const memberId = newLogicalId();
    await insertMember(t, {
      id: memberId,
      workspaceId,
      userId: identity.tokenIdentifier,
      email: identity.email,
      displayName: name,
      status,
    });
    await insertTeamMember(t, { id: newLogicalId(), workspaceId, teamId, memberId, role });
    return { memberId, identity };
  };
  const dave = await join("dave", teamB, "member", "active");
  const erin = await join("erin", teamB, "lead", "active");
  const sam = await join("sam", teamA, "member", "suspended");
  const ria = await join("ria", teamA, "member", "removed");

  const wes = identityFor("wes@example.com");
  const other = await t.withIdentity(wes).mutation(api.workspaces.createWorkspace, {
    name: "Elsewhere",
    slug: "elsewhere",
    issuePrefix: "ELS",
    timezone: "UTC",
    displayName: "Wes",
    firstTeam: { name: "Their team", key: "THR" },
  });

  const otherTeamId = await t.run(async (ctx) => {
    const team = await ctx.db
      .query("teams")
      .withIndex("by_ws_key", (q) => q.eq("workspaceId", other.workspaceId).eq("key", "THR"))
      .first();
    if (team === null) throw new Error("the other workspace has no team");
    return team.id;
  });

  const callers = {
    olivia: t.withIdentity(base.olivia.identity),
    alice: t.withIdentity(base.alice.identity),
    carol: t.withIdentity(base.carol.identity),
    invitee: t.withIdentity(identityFor("invitee@example.com")),
    anonymous: t,
    outsider: t.withIdentity(identityFor("nobody@example.com")),
    otherOwner: t.withIdentity(wes),
    teamBMember: t.withIdentity(dave.identity),
    teamBLead: t.withIdentity(erin.identity),
    suspended: t.withIdentity(sam.identity),
    removed: t.withIdentity(ria.identity),
  };

  return {
    t,
    workspaceId,
    otherWorkspaceId: other.workspaceId,
    otherTeamId,
    teamA,
    teamB,
    scopeA: `team:${teamA}`,
    as: callers,
    identities: {
      olivia: base.olivia.identity,
      alice: base.alice.identity,
      carol: base.carol.identity,
      otherOwner: wes,
    },
    members: {
      olivia: base.olivia.memberId,
      alice: base.alice.memberId,
      carol: base.carol.memberId,
      teamBMember: dave.memberId,
      teamBLead: erin.memberId,
      suspended: sam.memberId,
      removed: ria.memberId,
    },
  };
}
export type World = Awaited<ReturnType<typeof seedWorld>>;

type Row = { _id: string } & Record<string, unknown>;
export type Snapshot = Map<string, Map<string, Row>>;

export async function snapshot(t: World["t"]): Promise<Snapshot> {
  const tables = Object.keys(schema.tables).filter((table) => !(table in IGNORED_TABLES));
  const dumped = await t.run(async (ctx) => {
    const result: [string, Row[]][] = [];
    for (const table of tables) {
      const rows = await ctx.db.query(table as never).collect();
      result.push([table, rows as unknown as Row[]]);
    }
    for (const table of SYSTEM_TABLES) {
      const rows = await ctx.db.system.query(table).collect();
      result.push([table, rows as unknown as Row[]]);
    }
    return result;
  });
  return new Map(
    dumped.map(([table, rows]) => {
      const ignored = IGNORED_FIELDS[table]?.field;
      if (ignored !== undefined) for (const row of rows) delete row[ignored];
      return [table, new Map(rows.map((row) => [row._id, row]))];
    }),
  );
}

export type Change = {
  table: string;
  kind: "added" | "changed" | "removed";
  row: Row;
  /** A changed row as it is now; `row` holds it as it was. */
  now?: Row;
};

export function changesBetween(before: Snapshot, after: Snapshot): Change[] {
  const changes: Change[] = [];
  for (const [table, rows] of after) {
    const earlier = before.get(table) ?? new Map<string, Row>();
    for (const [id, row] of rows) {
      const old = earlier.get(id);
      if (old === undefined) changes.push({ table, kind: "added", row });
      else if (JSON.stringify(old) !== JSON.stringify(row)) {
        changes.push({ table, kind: "changed", row: old, now: row });
      }
    }
    for (const [id, row] of earlier) {
      if (!rows.has(id)) changes.push({ table, kind: "removed", row });
    }
  }
  return changes;
}

export const describeChanges = (changes: Change[]) =>
  changes.map((change) => `${change.kind} ${change.table} ${JSON.stringify(change.row)}`);

export const touches = (change: Change, matches: (row: Row) => boolean) =>
  matches(change.row) || (change.now !== undefined && matches(change.now));

export const isTeamARow = (world: World, row: Record<string, unknown>) =>
  row.teamId === world.teamA || row.scopeKey === world.scopeA;

export type Outcome = { ok: true; value: unknown } | { ok: false; code: string; detail: string };

export async function outcomeOf(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    const raw = (error as { data?: unknown }).data;
    const data = typeof raw === "string" ? safeParse(raw) : raw;
    const code = (data as { code?: unknown } | undefined)?.code;
    return {
      ok: false,
      code: typeof code === "string" ? code : "not-an-app-error",
      detail: String((error as Error).message ?? error),
    };
  }
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
