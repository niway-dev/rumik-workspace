import { register } from "@convex-dev/better-auth/test";
import { Presence } from "@convex-dev/presence";
import { newLogicalId } from "@rumik/domain/scope";
import { expect, vi } from "vitest";
import { api, components } from "../convex/_generated/api";
import { addressKey } from "../convex/lib/authRateLimit";
import { recipientKey } from "../convex/lib/rateLimits";
import { componentDocId, presenceRoomId } from "../convex/lib/docOt";
import { agentKeyPrefix, hashToken, newAgentKey } from "../convex/lib/tokens";
import {
  allRows,
  fillWorkspace,
  newDeletionTest,
  seedDeploymentRows,
  type FilledWorkspace,
} from "./deletionWorld";
import { identityFor, type TestConvex } from "./helpers";
import { browser, ORIGIN, PASSWORD, totpFrom, wrongCode } from "./twoStepHelpers";

export const SITE = "https://invented-deployment.convex.site";
export const EMAIL = "marisol.quintero@person.example";
export const NAME = "Marisol Quintero";
export const AGENT_NAME = "Marisol Quintero's agent";
export const OTHER_EMAIL = "bruno.salas@person.example";

const presence = new Presence(components.presence);

export function stubDeployment() {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  vi.stubEnv("CONVEX_SITE_URL", SITE);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const t = newDeletionTest();
  register(t);
  return { t, log };
}

type Log = ReturnType<typeof stubDeployment>["log"];

export async function signUp(t: TestConvex, log: Log, email: string, name: string) {
  const response = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD, name }),
  });
  expect(response.status).toBe(200);
  const line = log.mock.calls
    .map((call) => String(call[0]))
    .findLast((entry) => entry.includes(`verification link for ${email}`));
  const url = new URL(/https?:\/\/\S+verify-email\S+/.exec(line!)![0]);
  await t.fetch(`${url.pathname}${url.search}`, { method: "GET", headers: { origin: ORIGIN } });
  return await userIdOf(t, email);
}

export async function userIdOf(t: TestConvex, email: string): Promise<string> {
  const user = await t.run(
    async (ctx) =>
      await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", value: email }],
      }),
  );
  return (user as { _id: string })._id;
}

export function personIdentity(userId: string, email = EMAIL, name = NAME) {
  return {
    issuer: SITE,
    subject: userId,
    tokenIdentifier: `${SITE}|${userId}`,
    email,
    emailVerified: true,
    name,
  };
}

export async function signInWithEveryKindOfState(t: TestConvex) {
  const first = browser(t, "198.51.100.10");
  expect((await first.signIn(EMAIL)).status).toBe(200);
  const enable = await first.post("/two-factor/enable", { password: PASSWORD });
  const { totpURI } = (await enable.json()) as { totpURI: string };
  expect(
    (await first.post("/two-factor/verify-totp", { code: await totpFrom(totpURI) })).status,
  ).toBe(200);

  const trusted = browser(t, "198.51.100.11");
  await trusted.signIn(EMAIL);
  await trusted.post("/two-factor/verify-totp", {
    code: await totpFrom(totpURI),
    trustDevice: true,
  });

  const half = browser(t, "198.51.100.12");
  await half.signIn(EMAIL);
  await half.post("/two-factor/verify-totp", { code: wrongCode(await totpFrom(totpURI)) });

  await t.fetch("/api/auth/request-password-reset", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: EMAIL, redirectTo: `${ORIGIN}/reset` }),
  });
  return { first, trusted };
}

export const AUTH_MODELS = ["user", "session", "account", "twoFactor", "verification"] as const;

export async function authRows(t: TestConvex) {
  return await t.run(async (ctx) => {
    const out: Record<string, Record<string, unknown>[]> = {};
    for (const model of AUTH_MODELS) {
      const page = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
        model,
        paginationOpts: { numItems: 500, cursor: null },
      })) as { page: Record<string, unknown>[] };
      out[model] = page.page;
    }
    return out;
  });
}

export type Membership = FilledWorkspace & {
  agentToken: string;
  ownRows: Record<string, string>;
};

async function makeThePersonOwnIt(
  t: TestConvex,
  world: FilledWorkspace,
  userId: string,
): Promise<Membership> {
  const ws = world.workspaceId;
  const tid = `${SITE}|${userId}`;
  const agentToken = newAgentKey();
  const keyHash = await hashToken(agentToken);
  const emailHash = await hashToken(EMAIL);
  const ids = {
    folder: newLogicalId(),
    view: newLogicalId(),
    project: newLogicalId(),
    sharedIssue: newLogicalId(),
    sharedComment: newLogicalId(),
    privateFile: newLogicalId(),
    remoteFile: newLogicalId(),
    pendingFile: newLogicalId(),
    otherNotification: newLogicalId(),
    stopNotification: newLogicalId(),
    revisionBySomeoneElse: newLogicalId(),
    joinRequest: newLogicalId(),
    privateIssue: newLogicalId(),
  };
  await t.run(async (ctx) => {
    const db = ctx.db;
    const now = Date.now();
    const members = await db
      .query("members")
      .withIndex("by_ws_user", (q) => q.eq("workspaceId", ws))
      .collect();
    const person = members.find((m) => m.id === world.member)!;
    const host = members.find((m) => m.id === world.member2)!;
    await db.patch(person._id, {
      userId: tid,
      email: EMAIL,
      displayName: NAME,
      role: "member",
    });
    await db.patch(host._id, { role: "owner" });

    const by = { kind: "member" as const, id: world.member };
    const rows = (id: string, scopeKey: string) => ({
      id,
      workspaceId: ws,
      scopeKey,
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: by,
    });
    const mine = `user:${world.member}`;
    const team = `team:${world.team}`;

    await db.insert("docFolders", {
      ...rows(ids.folder, mine),
      name: "Private folder",
      nameLower: "private folder",
      sortKey: "a0",
    });
    await db.insert("views", {
      ...rows(ids.view, mine),
      name: "Private view",
      filters: {},
      display: {},
    });
    await db.insert("teamJoinRequests", {
      id: ids.joinRequest,
      workspaceId: ws,
      teamId: world.team,
      memberId: world.member,
      message: `${NAME} asks to join`,
      status: "pending",
      createdAt: now,
    });
    await db.insert("issues", {
      ...rows(ids.privateIssue, mine),
      number: 3,
      teamId: world.team,
      title: `Private issue of ${NAME}`,
      statusId: world.status,
      priority: 0,
      labelIds: [],
      sortKey: "a2",
    });
    await db.insert("comments", {
      id: newLogicalId(),
      workspaceId: ws,
      rootKind: "issue",
      rootId: ids.privateIssue,
      body: `private comment of ${NAME}`,
      author: by,
      createdAt: now,
    });
    await db.insert("projects", {
      ...rows(ids.project, mine),
      name: "Private project",
      state: "planned",
    });
    await db.insert("issues", {
      ...rows(ids.sharedIssue, team),
      number: 2,
      teamId: world.team,
      title: "Shared work written by the person",
      statusId: world.status,
      assigneeMemberId: world.member,
      priority: 0,
      labelIds: [],
      sortKey: "a1",
    });
    await db.insert("comments", {
      id: ids.sharedComment,
      workspaceId: ws,
      rootKind: "issue",
      rootId: ids.sharedIssue,
      body: `what the person wrote in ${world.slug}`,
      author: by,
      createdAt: now,
    });

    await db.insert("comments", {
      id: newLogicalId(),
      workspaceId: ws,
      rootKind: "issue",
      rootId: ids.sharedIssue,
      body: `reply from somebody else in ${world.slug}`,
      author: { kind: "member", id: world.member2 },
      createdAt: now,
    });

    for (const [id, rootKind, rootId, state] of [
      [ids.privateFile, "doc", world.privateDoc, "attached"],
      [ids.pendingFile, "issue", ids.sharedIssue, "pending"],
    ] as const) {
      const bytes = `private bytes of ${NAME}`;
      await db.insert("attachments", {
        id,
        workspaceId: ws,
        rootKind,
        rootId,
        store: "convex",
        storageId: await ctx.storage.store(new Blob([bytes])),
        contentType: "image/png",
        fileName: `${NAME}.png`,
        size: bytes.length,
        sha256: "sha",
        uploadedBy: by,
        state,
        createdAt: now,
      });
    }
    await db.insert("attachments", {
      id: ids.remoteFile,
      workspaceId: ws,
      rootKind: "doc",
      rootId: world.privateDoc,
      store: "r2",
      key: `files/${ids.remoteFile}`,
      contentType: "image/png",
      size: 1,
      sha256: "sha",
      uploadedBy: by,
      state: "attached",
      createdAt: now,
    });

    const agent = await db
      .query("agents")
      .withIndex("by_logical_id", (q) => q.eq("id", world.agent))
      .first();
    await db.patch(agent!._id, { name: AGENT_NAME });
    const key = await db
      .query("agentKeys")
      .withIndex("by_logical_id", (q) => q.eq("id", world.agentKey))
      .first();
    await db.patch(key!._id, {
      keyHash,
      keyPrefix: agentKeyPrefix(agentToken),
      label: "Marisol laptop",
    });

    const lease = await db
      .query("issueLeases")
      .withIndex("by_issue", (q) => q.eq("workspaceId", ws).eq("issueId", world.issue))
      .first();
    const holder = {
      agentId: world.agent,
      agentName: AGENT_NAME,
      onBehalfOfMemberId: world.member,
      claimedAt: now,
      expiresAt: now + 60_000_000,
    };
    await db.patch(lease!._id, { holder });

    const notify = (id: string, fields: { actorMemberId: string; preview: string }) => ({
      ...rows(id, `user:${world.member2}`),
      recipientMemberId: world.member2,
      kind: "agent_lease" as const,
      bucket: "waiting" as const,
      issueId: world.issue,
      teamId: world.team,
      issueTitle: "Issue",
      ...fields,
    });
    const claimed = {
      ...notify(ids.otherNotification, {
        actorMemberId: world.member,
        preview: "Claimed the lease",
      }),
      actorAgentName: AGENT_NAME,
    };
    const stopped = notify(ids.stopNotification, {
      actorMemberId: world.member2,
      preview: `Stopped ${AGENT_NAME}'s lease`,
    });
    await db.insert("notifications", claimed);
    await db.insert("notifications", stopped);

    let seq = 1;
    const operation = async (
      scopeKey: string,
      rootKind: "member" | "externalIdentity" | "issue" | "issueLease" | "notification" | "note",
      rootId: string,
      patch: Record<string, unknown>,
    ) => {
      seq += 1;
      await db.insert("operations", {
        workspaceId: ws,
        operationId: newLogicalId(),
        scopeKey,
        seq,
        kind: "create",
        rootKind,
        rootId,
        rootRev: 1,
        entityKind: rootKind,
        entityId: rootId,
        patch,
        actor: by,
        source: "web",
        createdAt: now,
      });
    };
    await operation("ws", "member", world.member, {
      displayName: NAME,
      email: EMAIL,
      userId: tid,
      role: "member",
    });
    const identity = await db
      .query("externalIdentities")
      .withIndex("by_ws_member", (q) => q.eq("workspaceId", ws).eq("memberId", world.member))
      .first();
    await db.patch(identity!._id, { login: "marisol-q", externalUserId: "quintero-1" });
    await operation("ws", "externalIdentity", identity!.id, {
      memberId: world.member,
      login: "marisol-q",
      externalUserId: "quintero-1",
    });
    await operation(team, "issueLease", lease!.id, { holder });
    await operation(team, "issue", world.issue, {
      move: { assignee: { dropped: { id: world.member, name: NAME } } },
    });
    await operation(`user:${world.member2}`, "notification", ids.otherNotification, claimed);
    await operation(`user:${world.member2}`, "notification", ids.stopNotification, stopped);
    await operation(mine, "note", world.note, { title: `private note of ${NAME}` });
    await db.insert("scopeSequences", { workspaceId: ws, scopeKey: mine, lastSeq: seq });
    const wsSequence = await db
      .query("scopeSequences")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", ws).eq("scopeKey", "ws"))
      .first();
    await db.patch(wsSequence!._id, { lastSeq: seq });

    const state = await db
      .query("githubOAuthStates")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", ws))
      .first();
    await db.patch(state!._id, { userId: tid });
    await db.insert("rateLimits", { name: "workspaceCreates", key: tid, value: 1, ts: now });
    await db.insert("rateLimits", { name: "authTwoFactorAccount", key: userId, value: 1, ts: now });
    for (const email of [EMAIL, OTHER_EMAIL]) {
      const recipient = await recipientKey(email);
      for (const name of ["authResetMail", "authVerificationMail"]) {
        const pair = `${recipient}:${await addressKey("192.0.2.1")}`;
        await db.insert("rateLimits", { name, key: pair, value: 1, ts: now });
        await db.insert("rateLimits", {
          name: `${name}Ceiling`,
          key: recipient,
          value: 1,
          ts: now,
        });
      }
    }
    await db.insert("rateLimits", {
      name: "invitationCreatesByUser",
      key: tid,
      value: 1,
      ts: now,
    });
    await db.insert("rateLimits", {
      name: "invitationMailsByRecipient",
      key: emailHash,
      value: 1,
      ts: now,
    });
    for (const name of ["bodySaves", "commentCreates"] as const) {
      await db.insert("rateLimits", { name, key: `${ws}:${world.agent}`, value: 1, ts: now });
    }

    for (const [email, extra] of [
      [EMAIL, {}],
      [EMAIL, { acceptedAt: now }],
    ] as const) {
      await db.insert("invitations", {
        id: newLogicalId(),
        workspaceId: ws,
        email,
        role: "member",
        teamIds: [],
        tokenHash: newLogicalId(),
        invitedBy: world.member2,
        expiresAt: now + 60_000_000,
        createdAt: now,
        ...extra,
      });
    }
    await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
      id: componentDocId(world.privateDoc, 0),
      version: 1,
      content: JSON.stringify({ type: "doc", content: [{ type: "text", text: NAME }] }),
    });
    await presence.heartbeat(
      ctx,
      presenceRoomId(ws, world.doc),
      `${world.member2}:tab`,
      `host-session-${world.slug}`,
      10_000,
    );
  });
  return { ...world, agentToken, ownRows: ids };
}

export async function buildPersonWorld() {
  const { t, log } = stubDeployment();
  const userId = await signUp(t, log, EMAIL, NAME);
  await signUp(t, log, OTHER_EMAIL, "Bruno Salas");
  const browsers = await signInWithEveryKindOfState(t);
  const other = browser(t, "198.51.100.90");
  expect((await other.signIn(OTHER_EMAIL)).status).toBe(200);

  const acme = await makeThePersonOwnIt(t, await fillWorkspace(t, { slug: "acme" }), userId);
  const globex = await makeThePersonOwnIt(t, await fillWorkspace(t, { slug: "globex" }), userId);
  const initech = await fillWorkspace(t, { slug: "initech" });
  await seedDeploymentRows(t);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("invitations", {
      id: newLogicalId(),
      workspaceId: initech.workspaceId,
      email: EMAIL,
      role: "member",
      teamIds: [],
      tokenHash: "initech-hash",
      invitedBy: initech.member,
      expiresAt: now + 60_000_000,
      createdAt: now,
    });
    await ctx.db.insert("signupAllowlist", {
      emailNormalized: EMAIL,
      status: "approved",
      note: NAME,
      approvedAt: now,
      updatedAt: now,
    });
    const app = await ctx.db.query("githubAppConfig").first();
    await ctx.db.patch(app!._id, { createdByUserId: `${SITE}|${userId}` });
  });
  return { t, log, userId, acme, globex, initech, ...browsers, other };
}

export async function listMemberNames(t: TestConvex, world: Membership) {
  const host = t.withIdentity(identityFor(`second@${world.slug}.example`));
  const names = new Map<string, unknown>();
  let page: { tableIndex: number; cursor: string | null } | null = null;
  do {
    const result: {
      rows: { table: string; row: Record<string, unknown> }[];
      next: typeof page;
    } = await host.query(api.sync.bootstrapScope, {
      workspaceId: world.workspaceId,
      scopeKey: "ws",
      ...(page === null ? {} : { page }),
    });
    for (const { table, row } of result.rows) {
      if (table === "members") names.set(String(row["id"]), row["displayName"]);
    }
    page = result.next;
  } while (page !== null);
  return names;
}

export async function everyStoredString(t: TestConvex, skipRowIds: string[] = []) {
  const found: { where: string; value: string }[] = [];
  const add = (where: string, value: unknown) =>
    found.push({ where, value: JSON.stringify(value) });
  for (const [table, rows] of Object.entries(await allRows(t))) {
    for (const row of rows) {
      if (!skipRowIds.includes(String(row["id"]))) add(table, row);
    }
  }
  for (const [model, rows] of Object.entries(await authRows(t))) {
    for (const row of rows) add(`betterAuth.${model}`, row);
  }
  const files = await t.run(async (ctx) => {
    const stored = await ctx.db.system.query("_storage").collect();
    const out: string[] = [];
    for (const file of stored) out.push(await (await ctx.storage.get(file._id))!.text());
    return out;
  });
  for (const text of files) add("storage", text);
  const rooms = await t.run(async (ctx) => {
    const out: unknown[] = [];
    for (const doc of await ctx.db.query("docs").collect()) {
      out.push(await presence.listRoom(ctx, presenceRoomId(doc.workspaceId, doc.id), false));
    }
    return out;
  });
  add("presence", rooms);
  return found;
}

export function holding(found: { where: string; value: string }[], needles: string[]) {
  return found.filter(({ value }) =>
    needles.some((needle) => value.toLowerCase().includes(needle.toLowerCase())),
  );
}
