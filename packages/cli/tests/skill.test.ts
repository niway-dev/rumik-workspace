import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOBAL_OPTIONS } from "../src/args";
import { COMMANDS } from "../src/main";
import { readSkill } from "../src/skill";
import { makeEnv } from "./harness";
import pkg from "../package.json" with { type: "json" };

const SKILL = readSkill();

describe("the packaged skill", () => {
  it("is short, named rumik and carries the five dialect rules and the permission rules", () => {
    expect(SKILL.split("\n").length).toBeLessThanOrEqual(200);
    expect(SKILL).toMatch(/^---\nname: rumik\ndescription: .{40,}\n---\n/);
    for (const needle of [
      "rumik context --json",
      "rumik guide",
      "rumik issues start",
      "rumik issues diff",
      "rumik issues history",
      "rumik docs checkout",
      "rumik docs status",
      "rumik docs push",
      "rumik import linear",
      ":---:",
      "[!NOTE]",
      "[[CORE-11]]",
      "drafts:write",
      "publish",
      "mirror",
      "npx convex run",
      "## 3. Find before you ask",
      "## 4. Write issues and comments",
    ]) {
      expect(SKILL, needle).toContain(needle);
    }
    const rules = SKILL.slice(SKILL.indexOf("## 7."), SKILL.indexOf("## 8."));
    expect(rules.match(/^\d\. /gm)).toHaveLength(5);
  });

  it("states the workspace rules and the destination errors an agent must act on", () => {
    for (const needle of [
      "In a repository with `rumik.json`, pass neither `--workspace` nor `--profile`.",
      "Outside one, take the workspace from what the person said; if they did not say, ask.",
      "Never try workspaces one after another until a command works.",
      "Report the workspace printed by each write.",
      "`destination_required`",
      "`team_elsewhere`",
      "`link_workspace`",
    ]) {
      expect(SKILL, needle).toContain(needle);
    }
    expect(SKILL).not.toContain("`--profile <name>` ignores the environment");
  });

  it("tells an agent to stop and ask when a named project or label does not exist", () => {
    for (const needle of [
      "**stop before you write**",
      "`[Project]` title prefix",
      "rumik projects create",
      "**never to a project**",
    ]) {
      expect(SKILL, needle).toContain(needle);
    }
  });

  it("only names commands and flags that exist", () => {
    const known = new Set(COMMANDS.map((c) => c.path.join(" ")));
    const mentioned = [...SKILL.matchAll(/\brumik ([a-z]+)(?: ([a-z]+))?/g)];
    expect(mentioned.length).toBeGreaterThan(15);
    for (const [, first, second] of mentioned) {
      // Prose such as "rumik is the command line" or "through the rumik CLI" names no command.
      if (first === "is" || first === "CLI") continue;
      const ok =
        known.has(first!) ||
        (second !== undefined && known.has(`${first} ${second}`)) ||
        (second === undefined && COMMANDS.some((c) => c.path[0] === first));
      expect(ok, `rumik ${first} ${second ?? ""}`).toBe(true);
    }
    // Every `--flag` on a rumik command line in a code block is an option of some command.
    const flags = new Set(Object.keys(GLOBAL_OPTIONS).map((name) => `--${name}`));
    for (const command of COMMANDS)
      for (const name of Object.keys(command.options)) flags.add(`--${name}`);
    const blocks = [...SKILL.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]!);
    for (const line of blocks.join("\n").split("\n")) {
      if (!line.includes("rumik ")) continue;
      for (const [flag] of line.matchAll(/--[a-z][a-z-]*/g))
        expect(flags.has(flag), line).toBe(true);
    }
  });

  it("is shipped: package.json lists skills in files and the file sits in that folder", () => {
    expect(pkg.files).toContain("skills");
    expect(existsSync(new URL("../skills/rumik/SKILL.md", import.meta.url))).toBe(true);
  });
});

describe("rumik skill print", () => {
  it("prints the skill without credentials or requests", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["skill", "print"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(SKILL);
    const json = await env.rumik(["skill", "print", "--json"]);
    expect(json.json).toEqual({ content: SKILL, skill: "rumik" });
    expect(env.server.calls).toHaveLength(0);
  });
});

describe("rumik skill install", () => {
  it("installs into one target, with no credentials, and says what happened", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["skill", "install", "--target", "claude"]);
    expect(r.code).toBe(0);
    const path = join(env.home, ".claude", "skills", "rumik", "SKILL.md");
    expect(readFileSync(path, "utf8")).toBe(SKILL);
    expect((statSync(path).mode & 0o777).toString(8)).toBe("644");
    expect(r.out).toContain(`installed claude ${path}`);
    expect(r.out).toContain("new agent session");
    expect(env.server.calls).toHaveLength(0);
  });

  it("honors CLAUDE_CONFIG_DIR and CODEX_HOME", async () => {
    const env = makeEnv({ env: {} });
    env.env.CLAUDE_CONFIG_DIR = join(env.root, "claude-personal");
    env.env.CODEX_HOME = join(env.root, "codex-home");
    const r = await env.rumik(["skill", "install", "--target", "all", "--json"]);
    expect(r.code).toBe(0);
    const paths = r.json.results.map((x: { path: string }) => x.path);
    expect(paths).toEqual([
      join(env.root, "claude-personal", "skills", "rumik", "SKILL.md"),
      join(env.root, "codex-home", "skills", "rumik", "SKILL.md"),
      join(env.home, ".cursor", "skills", "rumik", "SKILL.md"),
      join(env.home, ".agents", "skills", "rumik", "SKILL.md"),
    ]);
    for (const path of paths) expect(readFileSync(path, "utf8")).toBe(SKILL);
  });

  it("without a target installs where an agent already lives, else into ~/.agents", async () => {
    const env = makeEnv({ env: {} });
    const none = await env.rumik(["skill", "install", "--json"]);
    expect(none.json.results.map((x: { target: string }) => x.target)).toEqual(["agents"]);

    const env2 = makeEnv({ env: {} });
    mkdirSync(join(env2.home, ".codex"));
    mkdirSync(join(env2.home, ".cursor"));
    const some = await env2.rumik(["skill", "install", "--json"]);
    expect(some.json.results.map((x: { target: string }) => x.target)).toEqual(["codex", "cursor"]);
    expect(existsSync(join(env2.home, ".claude"))).toBe(false);
  });

  it("--path installs into a skills folder of your own, relative to the working directory", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["skill", "install", "--path", ".claude/skills", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results).toEqual([
      {
        path: join(env.cwd, ".claude", "skills", "rumik", "SKILL.md"),
        status: "installed",
        target: "path",
      },
    ]);
    const both = await env.rumik(["skill", "install", "--path", "x", "--target", "claude"]);
    expect(both.code).toBe(2);
    expect((await env.rumik(["skill", "install", "--target", "vim"])).err).toContain(
      "claude, codex, cursor, agents, all",
    );
  });

  it("is idempotent, refuses to replace a different skill, and --force replaces it", async () => {
    const env = makeEnv({ env: {} });
    const args = ["skill", "install", "--target", "agents", "--json"];
    expect((await env.rumik(args)).json.results[0].status).toBe("installed");
    expect((await env.rumik(args)).json.results[0].status).toBe("unchanged");

    const path = join(env.home, ".agents", "skills", "rumik", "SKILL.md");
    writeFileSync(path, "my own edits\n");
    const refused = await env.rumik(args);
    expect(refused.code).toBe(4);
    expect(refused.json).toMatchObject({ ok: false, results: [{ status: "exists" }] });
    expect(readFileSync(path, "utf8")).toBe("my own edits\n");
    const human = await env.rumik(["skill", "install", "--target", "agents"]);
    expect(human.out).toContain("--force");

    const forced = await env.rumik([...args, "--force"]);
    expect(forced.code).toBe(0);
    expect(forced.json.results[0].status).toBe("updated");
    expect(readFileSync(path, "utf8")).toBe(SKILL);
  });

  it("replaces a symbolic link instead of writing through it", async () => {
    const env = makeEnv({ env: {} });
    const dir = join(env.home, ".agents", "skills", "rumik");
    mkdirSync(dir, { recursive: true });
    const elsewhere = join(env.root, "elsewhere.md");
    writeFileSync(elsewhere, "keep me\n");
    symlinkSync(elsewhere, join(dir, "SKILL.md"));
    const r = await env.rumik(["skill", "install", "--target", "agents", "--force"]);
    expect(r.code).toBe(0);
    expect(readFileSync(elsewhere, "utf8")).toBe("keep me\n");
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toBe(SKILL);
  });
});
