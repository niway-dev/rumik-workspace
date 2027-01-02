import { accessSync, constants, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { usageError } from "./errors";
import { GUIDE_TOPICS } from "./guides";
import { isSymlink } from "./private";

export const AGENTS_FILE = "AGENTS.md";
const START = "<!-- rumik:start";
const END = "<!-- rumik:end -->";

function block(newline: string): string {
  return [
    `${START}: written by \`rumik link --agents-md\`; edits between these markers are replaced -->`,
    "## Rumik",
    "",
    "This repository tracks its work in Rumik, through the `rumik` command line.",
    "",
    `- Run \`rumik guide\` before your first Rumik command; \`rumik guide <topic>\` covers ${GUIDE_TOPICS.join(", ")}.`,
    "- Run `rumik capabilities` before you tell a person that something cannot be done.",
    "- `rumik.json` names the workspace and the team: pass neither `--workspace` nor `--profile` here.",
    END,
  ].join(newline);
}

export type AgentsFileResult = { path: string; status: "created" | "updated" | "unchanged" };

export function agentsFileFor(linkPath: string): string {
  return join(dirname(linkPath), AGENTS_FILE);
}

function read(path: string): string | null {
  // Keep this check: docs/features/cli.md (How it works), a link could send the write anywhere.
  if (isSymlink(path)) {
    throw usageError(
      `${path} is a symbolic link; \`rumik link --agents-md\` writes only a real file.`,
      { field: "agents-md" },
    );
  }
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw usageError(`Could not read ${path}: ${(error as Error).message}`, { field: "agents-md" });
  }
}

export function hasAgentsBlock(path: string): boolean {
  try {
    return !isSymlink(path) && readFileSync(path, "utf8").includes(START);
  } catch {
    return false;
  }
}

function withBlock(path: string, current: string): string {
  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start === -1 && end === -1) {
    const gap = current === "" ? "" : current.endsWith("\n") ? newline : `${newline}${newline}`;
    return `${current}${gap}${block(newline)}${newline}`;
  }
  const paired =
    start !== -1 &&
    end > start &&
    current.indexOf(START, start + 1) === -1 &&
    current.indexOf(END, end + 1) === -1;
  if (!paired) {
    throw usageError(
      `${path} has unpaired or repeated rumik markers; leave one \`${START}\` and one \`${END}\`, or remove them, and run it again.`,
      { field: "agents-md" },
    );
  }
  return `${current.slice(0, start)}${block(newline)}${current.slice(end + END.length)}`;
}

function assertWritable(path: string, exists: boolean): void {
  try {
    accessSync(exists ? path : dirname(path), constants.W_OK);
  } catch (error) {
    throw usageError(`Cannot write ${path}, so nothing was written: ${(error as Error).message}`, {
      field: "agents-md",
    });
  }
}

// Keep this order: docs/features/cli.md (How it works), a refusal must write nothing.
export function prepareAgentsBlock(path: string): () => AgentsFileResult {
  const current = read(path);
  const next = withBlock(path, current ?? "");
  if (next !== current) assertWritable(path, current !== null);
  return () => {
    if (next === current) return { path, status: "unchanged" };
    writeFileSync(path, next);
    return { path, status: current === null ? "created" : "updated" };
  };
}
