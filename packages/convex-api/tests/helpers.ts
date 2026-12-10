import { convexTest } from "convex-test";
import type { WithoutSystemFields } from "convex/server";
import type { Doc, TableNames } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import type { VerifiedIdentity } from "../convex/lib/identity";

export const modules = import.meta.glob("../convex/**/*.ts");
export const newTest = () => convexTest(schema, modules);
export type TestConvex = ReturnType<typeof newTest>;

/** UUIDv7 literal `01900000-0000-7000-8000-00000000000N`; the defaults use 1 to 4. */
export const testId = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, "0")}`;
export const WORKSPACE_ID = testId(1);
export const MEMBER_ID = testId(2);
export const TEAM_ID = testId(3);
export const TEAM_MEMBER_ID = testId(4);

export const USER_1 = "https://x.convex.site|u1";
export const USER_2 = "https://x.convex.site|u2";
export const identityOf = (tokenIdentifier: string = USER_1): VerifiedIdentity => ({
  tokenIdentifier,
  email: "a@x.io",
  name: null,
});

/** The object `t.withIdentity` takes; `tokenIdentifier` is explicit because convex-test keeps a given value. */
export function identityFor(email: string) {
  return {
    tokenIdentifier: `test|${email}`,
    subject: `test|${email}`,
    issuer: "test",
    email,
    emailVerified: true,
    name: email.split("@")[0],
  };
}

const root = {
  rev: 1,
  createdAt: 0,
  updatedAt: 0,
  createdBy: { kind: "system", id: "system" } as const,
};

type Overrides<T extends TableNames> = Partial<WithoutSystemFields<Doc<T>>>;

async function insertRow<T extends "workspaces" | "members" | "teams" | "teamMembers">(
  t: TestConvex,
  table: T,
  row: WithoutSystemFields<Doc<T>>,
): Promise<Doc<T>> {
  return await t.run(async (ctx) => {
    // The table name is a union here, so the insert argument cannot be narrowed per table.
    const _id = await ctx.db.insert(table, row as never);
    const doc = await ctx.db.get(_id);
    if (doc === null) throw new Error(`inserted ${table} row vanished`);
    return doc as Doc<T>;
  });
}

export function insertWorkspace(t: TestConvex, overrides: Overrides<"workspaces"> = {}) {
  const id = overrides.id ?? WORKSPACE_ID;
  return insertRow(t, "workspaces", {
    ...root,
    id,
    workspaceId: id,
    scopeKey: "ws",
    name: "W",
    slug: "w",
    issuePrefix: "RMK",
    previousPrefixes: [],
    timezone: "UTC",
    ...overrides,
  });
}

export function insertMember(t: TestConvex, overrides: Overrides<"members"> = {}) {
  return insertRow(t, "members", {
    ...root,
    id: MEMBER_ID,
    workspaceId: WORKSPACE_ID,
    scopeKey: "ws",
    userId: USER_1,
    email: "a@x.io",
    role: "member",
    status: "active",
    accessVersion: 1,
    displayName: "A",
    ...overrides,
  });
}

export function insertTeam(t: TestConvex, overrides: Overrides<"teams"> = {}) {
  return insertRow(t, "teams", {
    ...root,
    id: TEAM_ID,
    workspaceId: WORKSPACE_ID,
    scopeKey: "ws",
    name: "T",
    key: "TEAM",
    ...overrides,
  });
}

export function insertTeamMember(t: TestConvex, overrides: Overrides<"teamMembers"> = {}) {
  const teamId = overrides.teamId ?? TEAM_ID;
  return insertRow(t, "teamMembers", {
    ...root,
    id: TEAM_MEMBER_ID,
    workspaceId: WORKSPACE_ID,
    scopeKey: `team:${teamId}`,
    teamId,
    memberId: MEMBER_ID,
    role: "member",
    ...overrides,
  });
}
