import type { Command } from "../ctx";
import { usageError } from "../errors";
import {
  SKILL_TARGETS,
  detectTargets,
  installSkill,
  readSkill,
  skillRoots,
  skillsDirFromPath,
  type InstallResult,
  type SkillTarget,
} from "../skill";

const install: Command = {
  path: ["skill", "install"],
  destination: "local",
  summary: "Install the rumik skill so coding agents (Claude, Codex, Cursor, ...) know the CLI.",
  usage:
    "skill install [--target claude|codex|cursor|agents|all] [--path <dir>] [--force] [--json]",
  example: "rumik skill install --target claude",
  options: {
    target: {
      type: "string",
      placeholder: "name",
      description:
        "claude, codex, cursor, agents or all. Default: every one whose folder exists (else agents).",
    },
    path: {
      type: "string",
      placeholder: "dir",
      description:
        "A skills folder of your own, e.g. .claude/skills in a repository. The skill lands in <dir>/rumik/.",
    },
    force: { type: "boolean", description: "Replace a rumik skill that differs from this one." },
  },
  positionals: [],
  async run(ctx) {
    const targetFlag = ctx.opts.oneOf("target", [...SKILL_TARGETS, "all"] as const);
    const pathFlag = ctx.opts.str("path");
    if (targetFlag !== undefined && pathFlag !== undefined) {
      throw usageError("Use --target or --path, not both.", { field: "path" });
    }
    if (pathFlag !== undefined && pathFlag.trim() === "") {
      throw usageError("--path needs a folder.", { field: "path" });
    }
    const force = ctx.opts.bool("force");
    const content = readSkill();
    const roots = skillRoots(ctx.rt);

    const results: InstallResult[] = [];
    if (pathFlag !== undefined) {
      const dir = skillsDirFromPath(ctx.rt, pathFlag);
      results.push({ target: "path", ...installSkill(dir, content, force) });
    } else {
      const targets: SkillTarget[] =
        targetFlag === undefined
          ? detectTargets(ctx.rt)
          : targetFlag === "all"
            ? [...SKILL_TARGETS]
            : [targetFlag];
      for (const target of targets) {
        results.push({ target, ...installSkill(roots[target].skillsDir, content, force) });
      }
    }

    const blocked = results.filter((r) => r.status === "exists");
    const lines = results.map((r) => `${r.status.padEnd(9)} ${r.target.padEnd(6)} ${r.path}`);
    if (blocked.length > 0) {
      lines.push(
        `${blocked.length} file(s) already hold a different rumik skill; nothing was replaced. Add --force to update them.`,
      );
    } else if (results.some((r) => r.status === "installed" || r.status === "updated")) {
      lines.push("Start a new agent session so it picks the skill up, then ask it about Rumik.");
    }
    ctx.print(
      {
        skill: "rumik",
        ok: blocked.length === 0,
        results,
        ...(blocked.length === 0 ? {} : { next: "rumik skill print", guide: "permissions" }),
      },
      lines.join("\n"),
    );
    return blocked.length === 0 ? 0 : 4;
  },
};

const print: Command = {
  path: ["skill", "print"],
  destination: "local",
  summary: "Print the rumik skill (SKILL.md) to stdout, to read it or to pipe it somewhere.",
  usage: "skill print [--json]",
  example: "rumik skill print > SKILL.md",
  options: {},
  positionals: [],
  async run(ctx) {
    const content = readSkill();
    ctx.print({ skill: "rumik", content }, content);
  },
};

export const skillCommands: Command[] = [install, print];
