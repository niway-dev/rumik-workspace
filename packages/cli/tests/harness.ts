import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { FetchLike } from "@rumik/agent-sdk";
import { run } from "../src/main";
import type { Runtime } from "../src/runtime";
import { BASE, FakeServer, KEY } from "./fakeServer";

export { BASE, FakeServer, KEY };

export type Result = {
  code: number;
  out: string;
  err: string;
  /** stdout parsed as the one JSON value `--json` prints. */
  json: any;
};

export type Env = ReturnType<typeof makeEnv>;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

export type EnvOptions = {
  server?: FakeServer;
  /** Several fake servers; requests are routed by URL prefix and an unmatched URL throws. */
  servers?: FakeServer[] | Record<string, FakeServer>;
  /** Environment variables; the default holds a working URL and key. */
  env?: Record<string, string | undefined>;
  unset?: string[];
  isTTY?: boolean;
  stderrIsTTY?: boolean;
  stdin?: string;
};

/** A temporary home and working directory, fake servers and a runner for `rumik` commands. */
export function makeEnv(options: EnvOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "rumik-cli-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const cwd = join(root, "work");
  mkdirSync(home);
  mkdirSync(cwd);
  let listed: FakeServer[] = [];
  if (options.servers !== undefined) {
    listed = Array.isArray(options.servers)
      ? [...(options.servers as FakeServer[])]
      : Object.values(options.servers as Record<string, FakeServer>);
  }
  const servers: FakeServer[] =
    listed.length > 0
      ? listed
      : options.server === undefined
        ? [new FakeServer()]
        : [options.server];
  const server = options.server ?? servers[0] ?? new FakeServer();
  if (!servers.includes(server)) servers.unshift(server);
  const routeFetch: FetchLike = async (url, init) => {
    const match = servers.find((candidate) => {
      const base = candidate.baseUrl.endsWith("/")
        ? candidate.baseUrl.slice(0, -1)
        : candidate.baseUrl;
      return url === base || url.startsWith(`${base}/`);
    });
    if (match === undefined) throw new TypeError(`No fake server for ${url}`);
    return await match.fetch(url, init);
  };
  const env: Record<string, string | undefined> = options.env ?? {
    RUMIK_URL: server.baseUrl,
    RUMIK_API_KEY: KEY,
  };
  for (const name of options.unset ?? []) delete env[name];

  function unsetEnv(...names: string[]) {
    for (const name of names) delete env[name];
  }

  async function rumik(argv: string[], extra: Partial<Runtime> = {}): Promise<Result> {
    let out = "";
    let err = "";
    const rt: Runtime = {
      env,
      cwd,
      homeDir: home,
      stdout: { write: (chunk) => (out += chunk), isTTY: options.isTTY ?? false },
      stderr: { write: (chunk) => (err += chunk), isTTY: options.stderrIsTTY ?? false },
      readStdin: async () => options.stdin ?? "",
      now: () => server.now,
      fetch: routeFetch,
      registryFetch: async () => Response.json({ name: "rumik-cli", version: "9.9.9" }),
      retry: { maxRetries: 0 },
      sleep: async () => {},
      version: "9.9.9",
      ...extra,
    };
    const code = await run(argv, rt);
    let json: unknown;
    try {
      json = out.trim() === "" ? undefined : JSON.parse(out);
    } catch {
      json = undefined;
    }
    return { code, out, err, json };
  }

  return { root, home, cwd, server, servers, env, unsetEnv, rumik };
}
