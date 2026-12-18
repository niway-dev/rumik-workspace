import { RumikClient } from "@rumik/agent-sdk";
import { fileContextStore } from "./cache";
import { resolveCredentials, type Credentials } from "./config";
import type { Opts, OptionSpecs } from "./args";
import { withNewline } from "./format";
import { stableStringify } from "./json";
import type { Runtime } from "./runtime";

/** What a command receives: its parsed command line, the runtime and the helpers that print. */
export type Ctx = {
  rt: Runtime;
  opts: Opts;
  /** The positional arguments, after the command words. */
  args: string[];
  json: boolean;
  /** The stored or environment credentials; throws an auth error (exit 3) when there are none. */
  creds(): Credentials;
  /** One client per run, with the file-backed name cache. */
  client(): RumikClient;
  /** Data on stdout: `value` as JSON under `--json`, else `text`. */
  print(value: unknown, text: string): void;
  /** A note on stderr (progress, warnings): never on stdout, so `--json` stays one value. */
  note(message: string): void;
};

export type Command = {
  /** `["issues", "get"]` */
  path: string[];
  summary: string;
  /** What follows `rumik `, for the help: `issues get <KEY> [--md | --json]`. */
  usage: string;
  /** One runnable line. */
  example: string;
  options: OptionSpecs;
  /** Positional arguments by name; a trailing `?` makes one optional. */
  positionals: string[];
  /** A non-zero return is the exit code (the command already printed why). */
  run(ctx: Ctx): Promise<number | void>;
};

export function makeCtx(rt: Runtime, opts: Opts, args: string[]): Ctx {
  let creds: Credentials | undefined;
  let client: RumikClient | undefined;
  const getCreds = () => (creds ??= resolveCredentials(rt, opts.str("profile")));
  const json = opts.bool("json");
  return {
    rt,
    opts,
    args,
    json,
    creds: getCreds,
    client() {
      if (client === undefined) {
        const c = getCreds();
        client = new RumikClient({
          baseUrl: c.url,
          apiKey: c.apiKey,
          client: "cli",
          contextStore: fileContextStore(rt, c),
          now: rt.now,
          ...(rt.fetch === undefined ? {} : { fetch: rt.fetch }),
          ...(rt.retry === undefined ? {} : { retry: rt.retry }),
          ...(rt.sleep === undefined ? {} : { sleep: rt.sleep }),
        });
      }
      return client;
    },
    print(value, text) {
      rt.stdout.write(json ? `${stableStringify(value)}\n` : withNewline(text));
    },
    note(message) {
      rt.stderr.write(withNewline(message));
    },
  };
}
