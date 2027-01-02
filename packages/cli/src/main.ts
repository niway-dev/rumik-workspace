import { RumikApiError, exitCodeFor } from "@rumik/agent-sdk";
import { Opts, parseCommandLine } from "./args";
import { authCommands } from "./commands/auth";
import { checkoutCommands } from "./commands/checkout";
import { docCommands } from "./commands/docs";
import { importCommands } from "./commands/import";
import { finishCommands } from "./commands/finish";
import { issueCommands } from "./commands/issues";
import { linkCommands } from "./commands/link";
import { orientationCommands } from "./commands/orientation";
import { projectCommands } from "./commands/projects";
import { skillCommands } from "./commands/skill";
import { workflowCommands } from "./commands/workflow";
import { workCommands } from "./commands/work";
import { makeCtx, type Command, type Ctx } from "./ctx";
import { findTeamElsewhere, resolveDestination, type DestinationResolution } from "./destination";
import { normalizeError, usageError } from "./errors";
import { withNewline } from "./format";
import { commandHelp, groupHelp, topHelp } from "./help";
import { findLink } from "./link";
import { stableStringify } from "./json";
import { describeError, type CommandContext } from "./nextStep";
import type { Runtime } from "./runtime";
import { missingFlag } from "./suggest";
import { startUpdateCheck } from "./updateCheck";

/** Every command, in the order the help lists them. */
export const COMMANDS: Command[] = [
  ...authCommands,
  ...linkCommands,
  ...orientationCommands,
  ...issueCommands,
  ...finishCommands,
  ...workCommands,
  ...docCommands,
  ...checkoutCommands,
  ...importCommands,
  ...projectCommands,
  ...workflowCommands,
  ...skillCommands,
];

/** Runs one `rumik` invocation and returns its exit code. Never throws. */
export async function run(argv: string[], rt: Runtime): Promise<number> {
  const json = argv.includes("--json");
  const updateCheck = startUpdateCheck(argv, rt);
  let code: number;
  try {
    code = await dispatch(argv, rt);
  } catch (error) {
    code = report(rt, normalizeError(error), argv, json);
  }
  await updateCheck?.finish();
  return code;
}

function commandContext(argv: string[]): CommandContext {
  const found = find(leadingWords(argv));
  if (found === null) return { path: [] };
  const key = argv[found.consumed];
  return {
    path: found.command.path,
    ...(key !== undefined && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? { key } : {}),
  };
}

function report(rt: Runtime, error: RumikApiError, argv: string[], json: boolean): number {
  const described = describeError(error, commandContext(argv));
  const { hint, next, guide } = described as { hint?: string; next?: string; guide: string };
  if (json) {
    rt.stdout.write(`${stableStringify({ error: described })}\n`);
  } else {
    const candidates = error.candidates ?? [];
    const candidateLine =
      candidates.length === 0
        ? ""
        : `candidates: ${candidates
            .map((candidate) =>
              candidate.teams === undefined || candidate.teams.length === 0
                ? candidate.workspace
                : `${candidate.workspace} (${candidate.teams.join(", ")})`,
            )
            .join(", ")}\n`;
    rt.stderr.write(
      [
        `error [${error.code}]: ${error.message}\n${candidateLine}`,
        hint === undefined ? "" : `hint: ${hint}\n`,
        next === undefined ? "" : `next: ${next}\n`,
        `guide: rumik guide ${guide}\n`,
      ].join(""),
    );
  }
  return exitCodeFor(error);
}

async function resolveFor(
  command: Command,
  rt: Runtime,
  opts: Opts,
  positionals: readonly string[] = [],
): Promise<DestinationResolution | undefined> {
  if (opts.has("workspace") && (opts.str("workspace") ?? "").trim() === "") {
    throw usageError("--workspace must not be empty.", { field: "workspace" });
  }
  if (opts.has("profile") && (opts.str("profile") ?? "").trim() === "") {
    throw usageError("--profile must not be empty.", { field: "profile" });
  }
  const mode = command.destination ?? "required";
  if (mode === "local") return undefined;
  const checkoutDir = command.checkoutFolder === true ? positionals[0] : undefined;
  const resolution = await resolveDestination(rt, opts, {
    mode,
    ...(command.destinationOffline === true ? { offline: true } : {}),
    ...(checkoutDir === undefined ? {} : { checkoutDir }),
  });
  if (mode === "required") {
    const failure = resolution.error ?? resolution.mismatch;
    if (failure !== null) throw failure;
  }
  return resolution;
}

function recoverLine(
  command: Command,
  argv: string[],
  missingField: "team" | "status",
): { opts: Opts; positionals: string[] } {
  const filtered: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === `--${missingField}`) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) continue;
    }
    filtered.push(token);
  }
  // See docs/features/cli.md (missing --team or --status).
  return parseCommandLine(filtered, command.options);
}

function teamInputOf(rt: Runtime, opts: Opts): string | undefined {
  const flag = opts.str("team");
  if (flag !== undefined && flag.trim() !== "") return flag;
  try {
    return findLink(rt)?.link.team;
  } catch {
    return undefined;
  }
}

async function withTeamElsewhere(
  rt: Runtime,
  ctx: Ctx,
  opts: Opts,
  error: unknown,
): Promise<unknown> {
  if (!(error instanceof RumikApiError)) return error;
  if (error.reason !== "unknown_name" || error.field !== "teamKey") return error;
  const team = teamInputOf(rt, opts);
  if (team === undefined) return error;
  let activeProfile: string | null = null;
  try {
    activeProfile = ctx.creds().profile;
  } catch {
    // Keep the original error when the active credentials cannot be read.
  }
  const elsewhere = await findTeamElsewhere(rt, activeProfile, team);
  return elsewhere ?? error;
}

function leadingWords(argv: string[]): string[] {
  const words: string[] = [];
  for (const token of argv) {
    if (token.startsWith("-") || words.length === 2) break;
    words.push(token);
  }
  return words;
}

function find(words: string[]): { command: Command; consumed: number } | null {
  for (const length of [2, 1]) {
    if (words.length < length) continue;
    const wanted = words.slice(0, length).join(" ");
    const command = COMMANDS.find((c) => c.path.join(" ") === wanted);
    if (command !== undefined) return { command, consumed: length };
  }
  return null;
}

async function dispatch(argv: string[], rt: Runtime): Promise<number> {
  const json = argv.includes("--json");
  // Help and version honor --json too: one JSON value on stdout, never plain text.
  const out = (text: string, key: "help" | "version" = "help") =>
    rt.stdout.write(json ? `${stableStringify({ [key]: text })}\n` : withNewline(text));
  const first = argv[0];
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    // `rumik help issues get` and `rumik help` both end here.
    const target = first === "help" ? argv.slice(1) : [];
    const found = target.length === 0 ? null : find(target);
    if (found !== null) out(commandHelp(found.command));
    else out(topHelp(COMMANDS, rt.version));
    return first === undefined ? 2 : 0;
  }
  if (first === "--version" || first === "-v") {
    out(rt.version, "version");
    return 0;
  }

  const words = leadingWords(argv);
  const found = find(words);
  if (found === null) {
    const head = words[0];
    const members = COMMANDS.filter((c) => c.path[0] === head);
    if (head !== undefined && members.length > 0) {
      if (words.length === 1) {
        // A group named alone: show what is inside, and exit 2 unless help was asked for.
        const asked = argv.includes("--help") || argv.includes("-h");
        if (asked) {
          out(groupHelp(head, members));
          return 0;
        }
        if (json) {
          throw usageError(
            `"rumik ${head}" needs a command: ${members.map((m) => m.path.slice(1).join(" ")).join(", ")}.`,
            { options: members.map((m) => m.path.join(" ")) },
          );
        }
        rt.stderr.write(withNewline(groupHelp(head, members)));
        return 2;
      }
      throw usageError(
        `Unknown command "rumik ${words.join(" ")}". ${head} commands: ${members.map((m) => m.path.slice(1).join(" ")).join(", ")}.`,
        { options: members.map((m) => m.path.join(" ")) },
      );
    }
    throw usageError(
      `Unknown command "${head ?? ""}". Run \`rumik --help\` for the list, or \`rumik guide\` for the workflow.`,
      { options: [...new Set(COMMANDS.map((c) => c.path[0] ?? ""))] },
    );
  }

  const { command, consumed } = found;
  const rest = argv.slice(consumed);
  let parsed;
  let missingField: "team" | "status" | undefined;
  try {
    parsed = parseCommandLine(rest, command.options);
  } catch (error) {
    if (
      error instanceof Error &&
      (error as { reason?: string }).reason === "missing_value" &&
      ((error as { field?: string }).field === "team" ||
        (error as { field?: string }).field === "status")
    ) {
      missingField = (error as { field?: string }).field as "team" | "status";
    } else {
      throw error;
    }
  }
  if (missingField !== undefined) {
    // Keep this order: docs/features/cli.md.
    const { opts, positionals } = recoverLine(command, rest, missingField);
    const resolution = await resolveFor(command, rt, opts, positionals);
    throw await missingFlag(
      makeCtx(rt, opts, positionals, resolution),
      missingField,
      command.example,
    );
  }
  if (parsed === undefined) throw new Error("The command line was not parsed.");
  if (parsed.opts.bool("help")) {
    out(commandHelp(command));
    return 0;
  }
  const names = command.positionals;
  const variadic = names.at(-1)?.endsWith("...") === true;
  const required = names.filter((name) => !name.endsWith("?") && !name.endsWith("...")).length;
  if (parsed.positionals.length < required) {
    throw usageError(
      `Missing <${names[parsed.positionals.length]}>. Usage: rumik ${command.usage}. Example: ${command.example}`,
      { field: names[parsed.positionals.length] ?? "argument" },
    );
  }
  if (!variadic && parsed.positionals.length > names.length) {
    throw usageError(
      `Unexpected argument "${parsed.positionals[names.length]}". Usage: rumik ${command.usage}.`,
    );
  }
  const resolution = await resolveFor(command, rt, parsed.opts, parsed.positionals);
  const ctx = makeCtx(rt, parsed.opts, parsed.positionals, resolution);
  let code: number | void;
  try {
    code = await command.run(ctx);
  } catch (error) {
    throw await withTeamElsewhere(rt, ctx, parsed.opts, error);
  }
  return code === undefined ? 0 : code;
}
