import { RumikClient } from "@rumik/agent-sdk";
import { fileContextStore } from "./cache";
import { rememberWorkspace, type Credentials } from "./config";
import type { DestinationResolution, WorkspaceRef } from "./destination";
import { authError } from "./errors";
import type { Opts, OptionSpecs } from "./args";
import { stripControls, withNewline } from "./format";
import { jsonLine } from "./json";
import { identityOf } from "./link";
import type { Runtime } from "./runtime";

/** What a command receives: its parsed command line, the runtime and the helpers that print. */
export type Ctx = {
  rt: Runtime;
  opts: Opts;
  /** The positional arguments, after the command words. */
  args: string[];
  json: boolean;
  resolution?: DestinationResolution;
  /** The stored or environment credentials; throws an auth error (exit 3) when there are none. */
  creds(): Credentials;
  /** One client per run, with the file-backed name cache. */
  client(): RumikClient;
  workspace(): Promise<WorkspaceRef>;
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
  /** See docs/features/cli.md (destination mode). */
  destination?: "report" | "local";
  destinationOffline?: boolean;
  checkoutFolder?: boolean;
  /** A non-zero return is the exit code (the command already printed why). */
  run(ctx: Ctx): Promise<number | void>;
};

export function makeCtx(
  rt: Runtime,
  opts: Opts,
  args: string[],
  resolution?: DestinationResolution,
): Ctx {
  let creds: Credentials | undefined;
  let client: RumikClient | undefined;
  let workspaceCache: WorkspaceRef | undefined;
  const getCreds = (): Credentials => {
    if (creds !== undefined) return creds;
    if (resolution?.creds !== null && resolution?.creds !== undefined) {
      creds = resolution.creds;
      return creds;
    }
    const error = resolution?.error ?? resolution?.mismatch;
    throw (
      error ??
      authError(`No credentials. Run \`rumik auth login\` or set RUMIK_URL and RUMIK_API_KEY.`)
    );
  };
  const json = opts.bool("json");
  const ctx: Ctx = {
    rt,
    opts,
    args,
    json,
    ...(resolution === undefined ? {} : { resolution }),
    creds: getCreds,
    async workspace() {
      if (workspaceCache !== undefined) return workspaceCache;
      if (resolution?.workspace !== null && resolution?.workspace !== undefined) {
        workspaceCache = resolution.workspace;
        return workspaceCache;
      }
      const who = await identityOf(ctx);
      const workspace = { id: who.workspace.id, slug: who.workspace.slug };
      workspaceCache = workspace;
      rememberWorkspace(rt, getCreds(), workspace);
      return workspace;
    },
    client() {
      if (client === undefined) {
        const c = getCreds();
        const created = new RumikClient({
          baseUrl: c.url,
          apiKey: c.apiKey,
          client: "cli",
          contextStore: fileContextStore(rt, c),
          now: rt.now,
          ...(rt.fetch === undefined ? {} : { fetch: rt.fetch }),
          ...(rt.retry === undefined ? {} : { retry: rt.retry }),
          ...(rt.sleep === undefined ? {} : { sleep: rt.sleep }),
        });
        const remember = (who: { workspace: { id: string; slug: string } }) =>
          rememberWorkspace(rt, c, { id: who.workspace.id, slug: who.workspace.slug });
        const context = created.context.bind(created);
        created.context = async (options = {}) => {
          const who = await context(options);
          remember(who);
          return who;
        };
        const whoami = created.whoami.bind(created);
        created.whoami = async (options = {}) => {
          const who = await whoami(options);
          remember(who);
          return who;
        };
        client = created;
      }
      return client;
    },
    print(value, text) {
      rt.stdout.write(json ? jsonLine(value) : stripControls(withNewline(text)));
    },
    note(message) {
      rt.stderr.write(stripControls(withNewline(message)));
    },
  };
  return ctx;
}
