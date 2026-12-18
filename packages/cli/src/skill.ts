import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Runtime } from "./runtime";

/** The skill's folder name, and the `name:` in its frontmatter. */
export const SKILL_NAME = "rumik";

/** The agents the installer knows. `all` is every one of them. */
export const SKILL_TARGETS = ["claude", "codex", "cursor", "agents"] as const;
export type SkillTarget = (typeof SKILL_TARGETS)[number];

/**
 * `skills/rumik/SKILL.md` sits next to `src/` in a checkout and next to `dist/` in the published
 * package (`files` lists `skills`), and both folders are one level below the package root, so the
 * same relative URL finds it from `src/skill.ts` and from any bundled chunk in `dist/`.
 */
const SKILL_FILE = new URL(`../skills/${SKILL_NAME}/SKILL.md`, import.meta.url);

/** The packaged skill text. Throws when the package was built without its `skills/` folder. */
export function readSkill(): string {
  try {
    return readFileSync(SKILL_FILE, "utf8");
  } catch (error) {
    throw new Error(
      `The packaged skill is missing (${fileURLToPath(SKILL_FILE)}): ${(error as Error).message}`,
      { cause: error },
    );
  }
}

/** The folder that holds one agent's skills, and the tool folder whose existence means it is in use. */
export function skillRoots(rt: Pick<Runtime, "env" | "homeDir">): Record<
  SkillTarget,
  {
    skillsDir: string;
    toolDir: string;
  }
> {
  const pick = (value: string | undefined, fallback: string) =>
    value === undefined || value.trim() === "" ? fallback : value;
  const claude = pick(rt.env.CLAUDE_CONFIG_DIR, join(rt.homeDir, ".claude"));
  const codex = pick(rt.env.CODEX_HOME, join(rt.homeDir, ".codex"));
  return {
    claude: { toolDir: claude, skillsDir: join(claude, "skills") },
    codex: { toolDir: codex, skillsDir: join(codex, "skills") },
    cursor: {
      toolDir: join(rt.homeDir, ".cursor"),
      skillsDir: join(rt.homeDir, ".cursor", "skills"),
    },
    agents: {
      toolDir: join(rt.homeDir, ".agents"),
      skillsDir: join(rt.homeDir, ".agents", "skills"),
    },
  };
}

/** Targets whose tool folder exists; the shared `agents` folder when none does. */
export function detectTargets(rt: Pick<Runtime, "env" | "homeDir">): SkillTarget[] {
  const roots = skillRoots(rt);
  const found = SKILL_TARGETS.filter((target) => existsSync(roots[target].toolDir));
  return found.length === 0 ? ["agents"] : found;
}

export type InstallStatus = "installed" | "updated" | "unchanged" | "exists";
export type InstallResult = {
  /** The target name, or `path` for `--path`. */
  target: SkillTarget | "path";
  path: string;
  status: InstallStatus;
};

/**
 * Writes `content` as `<skillsDir>/rumik/SKILL.md`. A file already there with the same text is left
 * alone; a different one is replaced only with `force`, and otherwise reported as `exists`. The
 * write goes to a fresh temporary file renamed over the target, so a symbolic link at the target
 * is replaced rather than written through, and a half-written skill is never left behind.
 */
export function installSkill(
  skillsDir: string,
  content: string,
  force: boolean,
): { path: string; status: InstallStatus } {
  const path = join(skillsDir, SKILL_NAME, "SKILL.md");
  let previous: string | undefined;
  try {
    previous = readFileSync(path, "utf8");
  } catch {
    previous = undefined;
  }
  if (previous === content) return { path, status: "unchanged" };
  if (previous !== undefined && !force) return { path, status: "exists" };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o644, flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return { path, status: previous === undefined ? "installed" : "updated" };
}

/** `--path <dir>`: the skills folder itself (the skill goes in `<dir>/rumik/`). */
export function skillsDirFromPath(rt: Pick<Runtime, "cwd">, path: string): string {
  return resolve(rt.cwd, path);
}
