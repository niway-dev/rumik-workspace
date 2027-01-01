import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeEnv, type Env } from "./harness";

const snap = (env: Env) => join(env.cwd, ".rumik", "sessions", "ws-1", "CORE-11.json");
const finish = (env: Env, ...flags: string[]) =>
  env.rumik(["issues", "finish", "CORE-11", ...flags]);
const writes = (env: Env) =>
  env.server
    .calledRoutes()
    .filter((route) => ["issues.update", "comments.create", "leases.release"].includes(route));

async function started(): Promise<Env> {
  const env = makeEnv();
  expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
  return env;
}

describe("issues finish", () => {
  it("updates, comments, releases the lease and deletes the snapshot in one command", async () => {
    const env = await started();
    writeFileSync(join(env.cwd, "d.md"), "New text.");
    writeFileSync(join(env.cwd, "c.md"), "Done in the PR.");
    const r = await finish(
      env,
      "--status",
      "In Review",
      "--body-file",
      "d.md",
      "--comment-file",
      "c.md",
      "--json",
    );
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ key: "CORE-11", released: true, snapshotDeleted: true });
    expect(r.json.commentId).toMatch(/^c-/);
    expect(writes(env)).toEqual(["issues.update", "comments.create", "leases.release"]);
    expect(env.server.callsTo("issues.update")[0]!.body.patch).toEqual({ statusId: "st-review" });
    expect(env.server.callsTo("comments.create")[0]!.body.body).toBe("Done in the PR.");
    expect(existsSync(snap(env))).toBe(false);
  });

  it("with no flag only releases", async () => {
    const env = await started();
    expect((await finish(env)).code).toBe(0);
    expect(writes(env)).toEqual(["leases.release"]);
  });

  it.each([
    ["a comment", (env: Env) => void env.server.humanComment("CORE-11", "Wait, one more thing.")],
    ["the description", (env: Env) => env.server.humanEdit("CORE-11", {}, "New scope.")],
    ["the title", (env: Env) => env.server.humanEdit("CORE-11", { title: "Renamed" })],
    ["the status", (env: Env) => env.server.humanEdit("CORE-11", { statusId: "st-canceled" })],
  ])("writes nothing when a person changed %s since the start", async (_, change) => {
    const env = await started();
    change(env);
    const r = await finish(env, "--status", "In Review", "--comment", "Done.", "--json");
    expect(r.code).toBe(4);
    expect(r.json.error.reason).toBe("stale_snapshot");
    expect(r.json.error.message).toContain("issues diff CORE-11");
    expect(writes(env)).toEqual([]);
    expect(existsSync(snap(env))).toBe(true);
    const forced = await finish(env, "--status", "In Review", "--comment", "Done.", "--force");
    expect(forced.code).toBe(0);
    expect(writes(env)).toEqual(["issues.update", "comments.create", "leases.release"]);
  });

  it("goes on when a GitHub rule already moved the issue to the requested status", async () => {
    const env = await started();
    env.server.humanEdit("CORE-11", { statusId: "st-review" });
    const r = await finish(env, "--status", "in review", "--comment", "Done.");
    expect(r.code).toBe(0);
    expect(writes(env)).toEqual(["comments.create", "leases.release"]);
  });

  it("leaves a status alone that moved on its own when --status is not given", async () => {
    const env = await started();
    env.server.humanEdit("CORE-11", { statusId: "st-review" });
    expect((await finish(env, "--comment", "Done.")).code).toBe(0);
    expect(writes(env)).toEqual(["comments.create", "leases.release"]);
  });

  it("does not take its own update or comment for someone else's", async () => {
    const env = await started();
    await env.rumik(["issues", "update", "CORE-11", "--priority", "high"]);
    await env.rumik(["comments", "add", "CORE-11", "--body", "Halfway."]);
    expect((await finish(env, "--status", "In Review")).code).toBe(0);
  });

  it("finishes when the lease already ended, and refuses when another agent holds it", async () => {
    const ended = await started();
    ended.server.issues.get("CORE-11")!.holder = null;
    const r = await finish(ended, "--comment", "Done.", "--json");
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ released: false, snapshotDeleted: true });
    expect(writes(ended)).toEqual(["comments.create"]);

    const taken = await started();
    taken.server.holdLease("CORE-11");
    const refused = await finish(taken, "--comment", "Done.", "--json");
    expect(refused.code).toBe(4);
    expect(refused.json.error.reason).toBe("leased");
    expect(writes(taken)).toEqual([]);
  });

  it("refuses when another agent holds an issue that was only tracked", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "get", "CORE-11", "--track"]);
    env.server.holdLease("CORE-11");
    const r = await finish(env, "--comment", "Done.", "--json");
    expect(r.code).toBe(4);
    expect(r.json.error.reason).toBe("leased");
    expect(writes(env)).toEqual([]);
  });

  it("treats a lease that ends between the check and the release as ended", async () => {
    const env = await started();
    env.server.failOnce.set(
      "leases.release",
      new Response(
        JSON.stringify({
          error: {
            code: "CONFLICT",
            message: "No agent holds this lease",
            data: { reason: "not_held" },
          },
        }),
        { status: 409 },
      ),
    );
    const r = await finish(env, "--comment", "Done.", "--json");
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ released: false, snapshotDeleted: true });
  });

  it("writes nothing when a person deleted a comment since the start", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "Use OAuth.");
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.issues.get("CORE-11")!.comments[0]!.deletedAt = env.server.now;
    expect((await finish(env, "--comment", "Done.")).code).toBe(4);
    expect(writes(env)).toEqual([]);
  });

  it("says what was already written when a later step fails, and keeps the snapshot", async () => {
    const env = await started();
    env.server.failOnce.set("leases.release", new Response("{}", { status: 500 }));
    const r = await finish(env, "--status", "In Review", "--comment", "Done.");
    expect(r.code).toBe(1);
    expect(r.err).toContain("updated and commented");
    expect(r.err).toContain("rumik issues finish CORE-11");
    expect(existsSync(snap(env))).toBe(true);
    const again = await finish(env);
    expect(again.code).toBe(0);
    expect(writes(env).filter((route) => route === "comments.create")).toHaveLength(1);
  });

  it("checks its input before any request", async () => {
    const env = await started();
    const before = env.server.calls.length;
    expect((await finish(env, "--comment", " ")).code).toBe(2);
    expect((await finish(env, "--comment", "a", "--comment-file", "b")).code).toBe(2);
    expect(env.server.calls).toHaveLength(before);
    const none = makeEnv();
    const r = await finish(none, "--status", "In Review");
    expect(r.code).toBe(2);
    expect(r.err).toContain("issues start CORE-11");
    expect(none.server.calls).toHaveLength(0);
  });

  it("refuses an unknown status before writing anything", async () => {
    const env = await started();
    const r = await finish(env, "--status", "Shipped", "--comment", "Done.");
    expect(r.code).toBe(2);
    expect(r.err).toContain("In Review");
    expect(writes(env)).toEqual([]);
  });
});
