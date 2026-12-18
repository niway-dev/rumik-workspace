import { GLOBAL_OPTIONS, type OptionSpec } from "./args";
import type { Command } from "./ctx";

const EXIT_CODES = "Exit codes: 0 ok, 1 error, 2 bad input, 3 auth or permission, 4 conflict.";

function optionLine(name: string, spec: OptionSpec): [string, string] {
  const flag = `${spec.short === undefined ? "" : `-${spec.short}, `}--${name}${spec.type === "string" ? ` <${spec.placeholder ?? "value"}>` : ""}`;
  return [flag, spec.description];
}

function columns(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}

export function topHelp(commands: Command[], version: string): string {
  const groups = new Map<string, Command[]>();
  for (const command of commands) {
    const head = command.path[0] ?? "";
    groups.set(head, [...(groups.get(head) ?? []), command]);
  }
  const rows: [string, string][] = [...groups.entries()].map(([head, members]) => [
    members.length === 1 && members[0]?.path.length === 1
      ? head
      : `${head} ${members.map((m) => m.path.slice(1).join(" ")).join("|")}`,
    members.length === 1 ? (members[0]?.summary ?? "") : "",
  ]);
  return [
    `rumik ${version} - the Rumik command line, built first for coding agents`,
    "",
    "Usage: rumik <command> [options]",
    "",
    "Commands:",
    columns(rows.map(([left, right]) => [left, right])),
    "",
    "Start with `rumik guide` (workflow and Markdown rules) and `rumik doctor` (checks your setup).",
    "Run `rumik <command> --help` for a command's options and an example.",
    "",
    columns(Object.entries(GLOBAL_OPTIONS).map(([name, spec]) => optionLine(name, spec))),
    EXIT_CODES,
    "Example: rumik issues list --team CORE --json",
  ].join("\n");
}

export function groupHelp(group: string, members: Command[]): string {
  return [
    `rumik ${group}`,
    "",
    columns(members.map((m): [string, string] => [m.path.join(" "), m.summary])),
    "",
    `Run \`rumik ${group} <command> --help\` for options.`,
    `Example: ${members[0]?.example ?? ""}`,
  ].join("\n");
}

export function commandHelp(command: Command): string {
  const rows = Object.entries(command.options).map(([name, spec]) => optionLine(name, spec));
  const globals = Object.entries(GLOBAL_OPTIONS).map(([name, spec]) => optionLine(name, spec));
  return [
    `rumik ${command.path.join(" ")} - ${command.summary}`,
    "",
    `Usage: rumik ${command.usage}`,
    "",
    ...(rows.length === 0 ? [] : ["Options:", columns(rows), ""]),
    columns(globals),
    "",
    "Example:",
    `  ${command.example}`,
    EXIT_CODES,
  ].join("\n");
}
