import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import * as agentApi from "../convex/agentApi";
import { api } from "../convex/_generated/api";
import { AGENT_ROUTES, describeAgentRoutes, routeCallable } from "../convex/lib/agentRoutes";
import { MAX_AGENT_BODY_BYTES, MAX_AGENT_DOC_BODY_BYTES } from "../convex/lib/agentTransport";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// Plan 1, items 3 and 5: `agent.whoami` with `includeContext`, and `agent.catalog`.

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

async function call(t: TestConvex, name: string, key: string | null, body: unknown = {}) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: key === null ? {} : { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
  return {
    status: response.status,
    text,
    json: (parsed.data ?? parsed) as Json,
    error: parsed.error,
  };
}

/** Bob (teams A and B) delegates; Olivia writes the labels and projects of both teams and the workspace. */
async function setup(opts: { scopes?: Scope[]; teamIds?: "A" | "all" | "none" } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const teamIds = opts.teamIds === "A" ? [s.teamA] : opts.teamIds === "none" ? [] : undefined;
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    scopes: opts.scopes ?? ["read", "drafts:write", "publish", "lease"],
    ...(teamIds === undefined ? {} : { teamIds }),
  });
  const label = async (scopeKey: string, name: string) =>
    (
      await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
        color: "#112233",
      })
    ).labelId as string;
  const project = async (scopeKey: string, name: string) =>
    (
      await olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
      })
    ).projectId as string;
  const run = (name: string, body: unknown = {}, key: string | null = agent.key) =>
    call(t, name, key, body);
  return { t, s, w, olivia, agent, label, project, run };
}

describe("agent.whoami with includeContext", () => {
  it("returns the same response as before when includeContext is omitted or false", async () => {
    const x = await setup();
    await x.label("ws", "bug");
    const plain = await x.run("agent.whoami");
    const explicit = await x.run("agent.whoami", { includeContext: false });
    expect(plain.status).toBe(200);
    expect(plain.json.context).toBeUndefined();
    expect(explicit.json).toEqual(plain.json);
  });

  it("adds statuses, labels and projects per team, with the workspace's listed once", async () => {
    const x = await setup();
    const wsLabel = await x.label("ws", "bug");
    const aLabel = await x.label(`team:${x.s.teamA}`, "frontend");
    const bLabel = await x.label(`team:${x.s.teamB}`, "backend");
    const wsProject = await x.project("ws", "Platform");
    const aProject = await x.project(`team:${x.s.teamA}`, "Alpha");
    const bProject = await x.project(`team:${x.s.teamB}`, "Beta");

    const { status, json } = await x.run("agent.whoami", { includeContext: true });
    expect(status).toBe(200);
    expect(json.agent.name).toBe("Test agent");
    expect(json.teams.map((team: Json) => team.key)).toEqual(["TMA", "TMB"]);
    const context = json.context;
    expect(context.workspace.labels.map((row: Json) => row.id)).toEqual([wsLabel]);
    expect(context.workspace.projects.map((row: Json) => row.id)).toEqual([wsProject]);
    expect(context.teams.map((team: Json) => [team.teamKey, team.teamId])).toEqual([
      ["TMA", x.s.teamA],
      ["TMB", x.s.teamB],
    ]);
    const [a, b] = context.teams as Json[];
    expect(a!.labels.map((row: Json) => row.id)).toEqual([aLabel]);
    expect(b!.labels.map((row: Json) => row.id)).toEqual([bLabel]);
    expect(a!.projects.map((row: Json) => row.id)).toEqual([aProject]);
    expect(b!.projects.map((row: Json) => row.id)).toEqual([bProject]);
    expect(a!.statuses.length).toBeGreaterThan(0);
    expect(a!.statuses.every((row: Json) => row.teamId === x.s.teamA)).toBe(true);
    expect(b!.statuses.every((row: Json) => row.teamId === x.s.teamB)).toBe(true);

    // The same rows the three list routes answer.
    const statuses = await x.run("statuses.list", { teamKey: "TMA" });
    expect(a!.statuses).toEqual(statuses.json.statuses);
    const labels = await x.run("labels.list", { teamKey: "TMA" });
    expect([...context.workspace.labels, ...a!.labels]).toEqual(
      expect.arrayContaining(labels.json.labels),
    );
    expect(labels.json.labels).toHaveLength(a!.labels.length + context.workspace.labels.length);
  });

  it("never reaches a team outside the key's teamIds", async () => {
    const x = await setup({ teamIds: "A" });
    await x.label(`team:${x.s.teamA}`, "frontend");
    const bLabel = await x.label(`team:${x.s.teamB}`, "backend");
    const bProject = await x.project(`team:${x.s.teamB}`, "Beta");
    const { json, text } = await x.run("agent.whoami", { includeContext: true });
    expect(json.teams.map((team: Json) => team.key)).toEqual(["TMA"]);
    expect(json.context.teams.map((team: Json) => team.teamKey)).toEqual(["TMA"]);
    expect(text).not.toContain(bLabel);
    expect(text).not.toContain(bProject);
    expect(text).not.toContain(x.s.teamB);
  });

  it("returns empty teams for a key with no teams, and still the workspace's lists", async () => {
    const x = await setup({ teamIds: "none" });
    const wsLabel = await x.label("ws", "bug");
    const { json } = await x.run("agent.whoami", { includeContext: true });
    expect(json.context.teams).toEqual([]);
    expect(json.context.workspace.labels.map((row: Json) => row.id)).toEqual([wsLabel]);
  });

  it("needs the read scope: a key without it still gets plain whoami, but not the context", async () => {
    const x = await setup({ scopes: ["drafts:write", "lease"] });
    await x.label(`team:${x.s.teamA}`, "frontend");
    const plain = await x.run("agent.whoami");
    expect(plain.status).toBe(200);
    expect(plain.json.scopes).toEqual(["drafts:write", "lease"]);
    for (const body of [{ includeContext: true }]) {
      const refused = await x.run("agent.whoami", body);
      expect(refused.status).toBe(403);
      expect(refused.error).toMatchObject({ code: "FORBIDDEN", data: { reason: "scope" } });
      expect(refused.text).not.toContain("frontend");
    }
    const falsy = await x.run("agent.whoami", { includeContext: false });
    expect(falsy.status).toBe(200);
  });

  it("refuses a non-boolean includeContext with a 400 that names it", async () => {
    const x = await setup();
    const bad = await x.run("agent.whoami", { includeContext: "yes" });
    expect(bad.status).toBe(400);
    expect(bad.error.code).toBe("VALIDATION");
    expect(bad.error.message).toContain("boolean");
  });
});

describe("agent.catalog", () => {
  it("lists every route of the table, built from it, with its metadata", async () => {
    const x = await setup();
    const { status, json } = await x.run("agent.catalog");
    expect(status).toBe(200);
    expect(json.routes.map((route: Json) => route.name)).toEqual(AGENT_ROUTES.map((r) => r.name));
    const byName = new Map<string, Json>(json.routes.map((route: Json) => [route.name, route]));
    expect(byName.get("agent.catalog")).toMatchObject({
      kind: "read",
      scope: "any",
      path: "/agent/v1/agent.catalog",
      callable: true,
      args: [],
    });
    expect(byName.get("issues.update")).toMatchObject({
      kind: "write",
      scope: "publish",
      maxBodyBytes: MAX_AGENT_BODY_BYTES,
    });
    expect(byName.get("docs.update")!.scope).toEqual(["drafts:write", "publish"]);
    expect(byName.get("docs.create")!.maxBodyBytes).toBe(MAX_AGENT_DOC_BODY_BYTES);
    expect(byName.get("issues.create")!.maxBodyBytes).toBe(MAX_AGENT_DOC_BODY_BYTES);
    for (const route of json.routes as Json[]) {
      expect(route.summary.length).toBeGreaterThan(10);
      for (const arg of route.args as Json[]) {
        expect(arg).toEqual({
          name: expect.any(String),
          type: expect.any(String),
          required: expect.any(Boolean),
          description: expect.any(String),
        });
      }
    }
  });

  it("marks which routes the key's scopes can call", async () => {
    const readOnly = await setup({ scopes: ["read"] });
    const callable = async (x: Awaited<ReturnType<typeof setup>>) => {
      const { json } = await x.run("agent.catalog");
      return new Map<string, boolean>(
        json.routes.map((route: Json) => [route.name, route.callable]),
      );
    };
    const a = await callable(readOnly);
    for (const name of [
      "agent.whoami",
      "agent.catalog",
      "issues.list",
      "docs.get",
      "labels.list",
    ]) {
      expect(a.get(name), name).toBe(true);
    }
    for (const name of [
      "issues.create",
      "issues.update",
      "docs.update",
      "leases.renew",
      "docs.publish",
    ]) {
      expect(a.get(name), name).toBe(false);
    }
    const drafter = await callable(await setup({ scopes: ["drafts:write"] }));
    expect(drafter.get("issues.create")).toBe(true);
    expect(drafter.get("docs.update")).toBe(true);
    expect(drafter.get("issues.list")).toBe(false);
    expect(drafter.get("docs.publish")).toBe(false);
    const publisher = await callable(await setup({ scopes: ["publish"] }));
    expect(publisher.get("docs.update")).toBe(true);
    expect(publisher.get("comments.create")).toBe(true);
    expect(publisher.get("issues.create")).toBe(false);
  });

  it("agrees with what a route answers: a route marked callable is not refused for its scope", async () => {
    const x = await setup({ scopes: ["read"] });
    const { json } = await x.run("agent.catalog");
    const read = json.routes.find((route: Json) => route.name === "statuses.list");
    expect(read.callable).toBe(true);
    expect((await x.run("statuses.list", { teamKey: "TMA" })).status).toBe(200);
    const write = json.routes.find((route: Json) => route.name === "comments.create");
    expect(write.callable).toBe(false);
    const refused = await x.run("comments.create", {
      key: "RMK-1",
      operationId: newLogicalId(),
      body: "hi",
    });
    expect(refused.status).toBe(403);
  });

  it("needs a valid key, and shows no secret", async () => {
    const x = await setup();
    expect((await x.run("agent.catalog", {}, null)).status).toBe(401);
    const { text } = await x.run("agent.catalog");
    expect(text).not.toContain(x.agent.key);
    expect(text).not.toContain(x.agent.keyHash);
    expect(text).not.toContain("leaseTokenHash");
    expect(text).not.toContain("keyHash");
  });

  it("works for a key whose teams are all gone", async () => {
    const x = await setup({ teamIds: "none", scopes: ["read"] });
    expect((await x.run("agent.catalog")).status).toBe(200);
  });
});

describe("AGENT_ROUTES metadata cannot drift from the handlers", () => {
  /** The top-level argument names of a handler's validator, the way the caller sends them. */
  function validatorArgs(handlerName: string): Map<string, boolean> {
    const [, exportName] = handlerName.split(":");
    const fn = (agentApi as unknown as Record<string, { exportArgs: () => string }>)[exportName!]!;
    const parsed = JSON.parse(fn.exportArgs()) as {
      value: Record<string, { optional: boolean }>;
    };
    const names = new Map<string, boolean>();
    for (const [name, field] of Object.entries(parsed.value)) {
      if (name === "keyHash" || name === "source") continue;
      // `issues.list` takes `filters` only to refuse it by name until saved-view filters land.
      if (handlerName === "agentApi:issuesList" && name === "filters") continue;
      names.set(name === "leaseTokenHash" ? "leaseToken" : name, !field.optional);
    }
    return names;
  }

  it("describes exactly the arguments the validator takes, and which are required", () => {
    for (const route of AGENT_ROUTES) {
      const expected = validatorArgs(route.handlerName);
      const described = new Map(route.args.map((arg) => [arg.name, arg.required]));
      expect([...described.keys()].sort(), route.name).toEqual([...expected.keys()].sort());
      for (const [name, isRequired] of expected) {
        // `docs.publish` requires one of two optional arguments, which no validator can say.
        if (route.name === "docs.publish" && name === "teamKey") continue;
        expect(described.get(name), `${route.name}.${name}`).toBe(isRequired);
      }
    }
  });

  it("has a unique argument list and a summary for every route", () => {
    for (const route of AGENT_ROUTES) {
      expect(route.summary.trim().length, route.name).toBeGreaterThan(10);
      expect(new Set(route.args.map((arg) => arg.name)).size, route.name).toBe(route.args.length);
      for (const arg of route.args) {
        expect(arg.type.length, `${route.name}.${arg.name}`).toBeGreaterThan(0);
        expect(arg.description.length, `${route.name}.${arg.name}`).toBeGreaterThan(0);
      }
    }
  });

  it("routeCallable reads a single scope, a list of scopes and any", () => {
    expect(routeCallable({ scope: "any" }, [])).toBe(true);
    expect(routeCallable({ scope: "read" }, ["read"])).toBe(true);
    expect(routeCallable({ scope: "read" }, ["publish"])).toBe(false);
    expect(routeCallable({ scope: ["drafts:write", "publish"] }, ["publish"])).toBe(true);
    expect(routeCallable({ scope: ["drafts:write", "publish"] }, ["read", "lease"])).toBe(false);
    expect(describeAgentRoutes([]).filter((route) => route.callable)).toHaveLength(
      AGENT_ROUTES.filter((route) => route.scope === "any").length,
    );
  });
});
