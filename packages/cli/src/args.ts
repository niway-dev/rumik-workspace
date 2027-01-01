import { parseArgs } from "node:util";
import { usageError } from "./errors";

export type OptionSpec = {
  type: "string" | "boolean";
  description: string;
  /** Shown in the help as `--name <placeholder>`. */
  placeholder?: string;
  short?: string;
};

export type OptionSpecs = Record<string, OptionSpec>;

/** Options every command takes. */
export const GLOBAL_OPTIONS: OptionSpecs = {
  json: { type: "boolean", description: "Print one deterministic JSON value on stdout." },
  workspace: {
    type: "string",
    placeholder: "slug",
    description:
      "Send this command to the workspace with this slug or id; overrides the repository link.",
  },
  profile: {
    type: "string",
    placeholder: "name",
    description:
      "Profile of the config file: its URL and key win over the environment; login saves it, logout removes it.",
  },
  help: { type: "boolean", short: "h", description: "Show this help." },
};

/** The parsed options of one command, with the type checks a flag needs. */
export class Opts {
  constructor(private readonly values: Record<string, string | boolean | undefined>) {}

  has(name: string): boolean {
    return this.values[name] !== undefined;
  }

  bool(name: string): boolean {
    return this.values[name] === true;
  }

  str(name: string): string | undefined {
    const value = this.values[name];
    return typeof value === "string" ? value : undefined;
  }

  /** A whole number, within `min` and `max`; anything else is a usage error that names the flag. */
  int(name: string, range: { min: number; max?: number }): number | undefined {
    const raw = this.str(name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (
      raw.trim() === "" ||
      !Number.isInteger(value) ||
      value < range.min ||
      (range.max !== undefined && value > range.max)
    ) {
      const bound =
        range.max === undefined ? `${range.min} or more` : `${range.min} to ${range.max}`;
      throw usageError(`--${name} must be a whole number from ${bound}; got "${raw}".`, {
        field: name,
      });
    }
    return value;
  }

  /** `a,b , c` as `["a", "b", "c"]`; an absent flag is `undefined`, and `--labels ""` is `[]` (clear the list). */
  csv(name: string): string[] | undefined {
    const raw = this.str(name);
    if (raw === undefined) return undefined;
    const items = raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
    return items;
  }

  /** The value of `name`, which must be one of `allowed` (case-insensitive); the error lists them. */
  oneOf<T extends string>(name: string, allowed: readonly T[]): T | undefined {
    const raw = this.str(name);
    if (raw === undefined) return undefined;
    const match = allowed.find((item) => item.toLowerCase() === raw.trim().toLowerCase());
    if (match === undefined) {
      throw usageError(`--${name} "${raw}" is not valid. Valid values: ${allowed.join(", ")}.`, {
        field: name,
        options: allowed,
      });
    }
    return match;
  }
}

export type ParsedCommandLine = { opts: Opts; positionals: string[] };

/** Rewrites string option values that start with a dash, so `parseArgs` sees them as attached. */
function normalizeDashValues(argv: string[], merged: OptionSpecs): string[] {
  const longNames = new Set(Object.keys(merged));
  const shortNames = new Set(
    Object.values(merged).flatMap((spec) => (spec.short === undefined ? [] : [`-${spec.short}`])),
  );
  const isKnownOption = (token: string): boolean => {
    if (!token.startsWith("--")) return shortNames.has(token);
    const equals = token.indexOf("=");
    return longNames.has(equals === -1 ? token.slice(2) : token.slice(2, equals));
  };
  const out: string[] = [];
  for (let i = 0; i < argv.length;) {
    const token = argv[i]!;
    if (token === "--") {
      out.push(...argv.slice(i));
      break;
    }
    const name = token.startsWith("--") && !token.includes("=") ? token.slice(2) : undefined;
    const spec = name === undefined ? undefined : merged[name];
    if (spec?.type === "string" && i + 1 < argv.length) {
      const next = argv[i + 1]!;
      if (!next.startsWith("-")) {
        out.push(token, next);
        i += 2;
        continue;
      }
      if (
        next !== "-" &&
        next !== "--" &&
        !isKnownOption(next) &&
        !/^--[A-Za-z][\w-]*(=|$)/.test(next)
      ) {
        out.push(`${token}=${next}`);
        i += 2;
        continue;
      }
    }
    out.push(token);
    i += 1;
  }
  return out;
}

/** Parses `argv` against a command's options plus the global ones. Unknown flags are usage errors. */
export function parseCommandLine(argv: string[], specs: OptionSpecs): ParsedCommandLine {
  const merged = { ...GLOBAL_OPTIONS, ...specs };
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {};
  for (const [name, spec] of Object.entries(merged)) {
    options[name] =
      spec.short === undefined ? { type: spec.type } : { type: spec.type, short: spec.short };
  }
  try {
    const parsed = parseArgs({
      args: normalizeDashValues(argv, merged),
      options,
      allowPositionals: true,
      strict: true,
    });
    return {
      opts: new Opts(parsed.values as Record<string, string | boolean | undefined>),
      positionals: parsed.positionals,
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      throw usageError(
        `${(error as Error).message.split(".")[0]}. Run the command with --help to see its options.`,
      );
    }
    if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
      const message = (error as Error).message;
      const field = /'--([\w-]+)/.exec(message)?.[1];
      const hint =
        message.includes("is ambiguous") && field !== undefined
          ? ` Use --${field}=<value> if the value starts with a dash.`
          : "";
      throw usageError(
        `${message.split(".")[0]}. A flag that takes a value needs one.${hint}`,
        field === undefined ? {} : { field, reason: "missing_value" },
      );
    }
    throw usageError((error as Error).message);
  }
}
