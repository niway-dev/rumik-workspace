import { GLOBAL_OPTIONS } from "../src/args";
import { COMMANDS } from "../src/main";

/** Reads the `rumik ...` commands a document writes, to hold it to the command table. */

const ALWAYS = new Set(["version", "help", ...Object.keys(GLOBAL_OPTIONS)]);

export type Written = {
  text: string;
  /** The command path, or null for a group (`rumik docs`) or a bare `rumik --version`. */
  command: string | null;
  flags: string[];
  known: boolean;
};

const FENCE = /```[a-z]*\n([\s\S]*?)```/g;

/** Every line of a fenced block and every inline code span. */
export function codeOf(markdown: string): string[] {
  const blocks = [...markdown.matchAll(FENCE)].flatMap((match) => match[1]!.split("\n"));
  const spans = [...markdown.replace(FENCE, "").matchAll(/`([^`]+)`/g)].map((match) =>
    match[1]!.replace(/\s+/g, " "),
  );
  return [...blocks, ...spans];
}

export function parseCommand(code: string): Written | null {
  const at = code.search(/(^|\s)rumik(\s|$)/);
  if (at === -1) return null;
  const line = code
    .slice(at)
    .trim()
    .replace(/"[^"]*"|'[^']*'/g, "Q")
    .replace(/\s+#.*$/, "");
  const tokens = line.split(/\s+/).slice(1);
  const words: string[] = [];
  for (const token of tokens) {
    if (!/^[a-z]+$/.test(token) || words.length === 2) break;
    words.push(token);
  }
  const flags = tokens
    .filter((token) => /^--[a-z]/.test(token))
    .map((token) => token.slice(2).replace(/[=\]].*$/, ""));
  const command = [2, 1]
    .map((length) => (words.length < length ? "" : words.slice(0, length).join(" ")))
    .find((path) => COMMANDS.some((c) => c.path.join(" ") === path));
  const group = words.length === 1 && COMMANDS.some((c) => c.path[0] === words[0]);
  return {
    text: line,
    command: command ?? null,
    flags,
    known: command !== undefined || group || words.length === 0,
  };
}

export function commandsIn(markdown: string): Written[] {
  return codeOf(markdown).flatMap((code) => parseCommand(code) ?? []);
}

/** Why a written command does not match the table; empty when it does. */
export function problemsWith(written: Written): string[] {
  if (!written.known) return [`unknown command: ${written.text}`];
  const command = COMMANDS.find((c) => c.path.join(" ") === written.command);
  return written.flags
    .filter((flag) => !ALWAYS.has(flag) && command?.options[flag] === undefined)
    .map((flag) => `--${flag} is not an option of: ${written.text}`);
}

/** Every command path and every flag of the table that no document shows on a command. */
export function notShownIn(documents: readonly string[]): string[] {
  const written = documents.flatMap(commandsIn);
  const missing: string[] = [];
  for (const command of COMMANDS) {
    const path = command.path.join(" ");
    const uses = written.filter((row) => row.command === path);
    if (uses.length === 0) missing.push(path);
    for (const flag of Object.keys(command.options)) {
      if (!uses.some((row) => row.flags.includes(flag))) missing.push(`${path} --${flag}`);
    }
  }
  for (const flag of Object.keys(GLOBAL_OPTIONS)) {
    if (flag !== "help" && !documents.some((text) => text.includes(`--${flag}`))) {
      missing.push(`--${flag}`);
    }
  }
  return missing;
}
