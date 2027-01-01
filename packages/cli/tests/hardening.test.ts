import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeEnv, type Env } from "./harness";

const sessions = (env: Env) => join(env.cwd, ".rumik", "sessions");
const snapshotPath = (env: Env) => join(sessions(env), "ws-1", "CORE-11.json");

describe("snapshot files", () => {
  it("replaces a symlink at the snapshot path instead of writing through it", async () => {
    const env = makeEnv();
    const victim = join(env.root, "victim.txt");
    writeFileSync(victim, "keep me");
    mkdirSync(join(sessions(env), "ws-1"), { recursive: true });
    symlinkSync(victim, snapshotPath(env));
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(readFileSync(victim, "utf8")).toBe("keep me");
    expect(lstatSync(snapshotPath(env)).isSymbolicLink()).toBe(false);
    expect(statSync(snapshotPath(env)).mode & 0o777).toBe(0o600);
  });

  it("refuses a symlinked session folder before claiming the lease", async () => {
    const env = makeEnv();
    const elsewhere = join(env.root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(env.cwd, ".rumik"));
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
    expect(existsSync(join(elsewhere, "sessions"))).toBe(false);
  });

  it("keeps the lease token on disk when reading the issue back fails after the claim", async () => {
    const env = makeEnv();
    env.server.failOnce.set(
      "comments.list",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 500,
      }),
    );
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(1);
    const snap = JSON.parse(readFileSync(snapshotPath(env), "utf8"));
    expect(typeof snap.leaseToken).toBe("string");
    expect(snap.leaseToken.length).toBeGreaterThan(0);
    expect(statSync(snapshotPath(env)).mode & 0o777).toBe(0o600);
    const release = await env.rumik(["leases", "release", "CORE-11"]);
    expect(release.code).toBe(0);
  });
});

describe("attribution after a forced write", () => {
  it("still shows who made the change that the forced write went over, and hides the CLI's own", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 4 });
    const forced = await env.rumik(["issues", "update", "CORE-11", "--title", "Mine", "--force"]);
    expect(forced.code).toBe(0);
    const diff = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(diff.code).toBe(0);
    const fields = diff.json.fields as { field: string; by?: { name: string } }[];
    expect(fields.map((f) => f.field)).toEqual(["priority"]);
    expect(fields[0]!.by?.name).toBe("Bob");
    expect(
      diff.json.activity.entries.every(
        (e: { actor: { kind: string } }) => e.actor.kind !== "agent",
      ),
    ).toBe(true);
  });

  it("a write by the CLI alone leaves the diff clean", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const write = await env.rumik(["issues", "update", "CORE-11", "--title", "Mine"]);
    expect(write.code).toBe(0);
    const diff = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(diff.json.changed).toBe(false);
  });
});

describe("diff --accept", () => {
  it("prints one result and moves the baseline", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    env.server.humanEdit("CORE-11", { priority: 2 });
    const accepted = await env.rumik(["issues", "diff", "CORE-11", "--accept", "--json"]);
    expect(accepted.code).toBe(0);
    expect(accepted.json.changed).toBe(true);
    const after = await env.rumik(["issues", "diff", "CORE-11", "--json"]);
    expect(after.json.changed).toBe(false);
  });
});

describe("empty values and --json help", () => {
  it("--labels '' clears the labels", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--labels", ""]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.update")[0]!.body.patch.labelIds).toEqual([]);
  });

  it("--help and a bare group print JSON under --json", async () => {
    const env = makeEnv();
    const help = await env.rumik(["--help", "--json"]);
    expect(help.code).toBe(0);
    expect(typeof help.json).toBe("object");
    const group = await env.rumik(["issues", "--json"]);
    expect(group.code).toBe(2);
  });
});
