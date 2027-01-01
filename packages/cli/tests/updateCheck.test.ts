import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Runtime } from "../src/runtime";
import {
  CHECK_TTL_MS,
  EXIT_WAIT_MS,
  FAILURE_BACKOFF_MS,
  REGISTRY_URL,
  isOlder,
} from "../src/updateCheck";
import { BASE, KEY, makeEnv, type EnvOptions } from "./harness";

type Registry = {
  calls: string[];
  fetch: NonNullable<Runtime["registryFetch"]>;
};

function registry(answer: () => Promise<Response>): Registry {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url) => {
      calls.push(url);
      return answer();
    },
  };
}

const latest = (version: string) =>
  registry(async () => Response.json({ name: "rumik-cli", version }));

function setup(options: EnvOptions = {}) {
  const env = makeEnv({ stderrIsTTY: true, ...options });
  let clock = env.server.now;
  const run = (argv: string[], reg: Registry, extra: Partial<Runtime> = {}) =>
    env.rumik(argv, {
      installed: true,
      version: "0.2.0",
      registryFetch: reg.fetch,
      now: () => clock,
      ...extra,
    });
  const advance = (ms: number) => {
    clock += ms;
  };
  const cachePath = join(env.home, ".config", "rumik", "update-check.json");
  const cache = () => JSON.parse(readFileSync(cachePath, "utf8"));
  return { env, run, advance, cachePath, cache };
}

describe("passive update notice", () => {
  it("prints one line on stderr after the command when a newer version is out", async () => {
    const { run, cachePath, cache } = setup();
    const reg = latest("0.3.1");
    const r = await run(["whoami"], reg);
    expect(r.code).toBe(0);
    expect(r.out).toContain("agent:");
    expect(r.out).not.toContain("0.3.1");
    expect(r.err).toBe(
      "A newer rumik is available: 0.2.0 -> 0.3.1. Update with: bun add -g rumik-cli@latest (or npm i -g rumik-cli@latest)\n",
    );
    expect(reg.calls).toEqual([REGISTRY_URL]);
    expect(cache().latest).toBe("0.3.1");
    if (process.platform !== "win32") expect(statSync(cachePath).mode & 0o777).toBe(0o600);
  });

  it("stays quiet when the installed version is the latest or newer", async () => {
    const { run } = setup();
    expect((await run(["whoami"], latest("0.2.0"))).err).toBe("");
    const { run: run2 } = setup();
    expect((await run2(["whoami"], latest("0.1.9"))).err).toBe("");
  });

  it("also prints after a failed command", async () => {
    const { run } = setup();
    const r = await run(["nope"], latest("0.3.1"));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^error \[/);
    expect(r.err).toContain("0.2.0 -> 0.3.1");
  });

  it.each([
    ["--json", ["whoami", "--json"], {}, {}],
    ["--help", ["whoami", "--help"], {}, {}],
    ["-h", ["issues", "-h"], {}, {}],
    ["help", ["help"], {}, {}],
    ["CI", ["whoami"], { CI: "true" }, {}],
    ["GITHUB_ACTIONS", ["whoami"], { GITHUB_ACTIONS: "true" }, {}],
    ["DO_NOT_TRACK", ["whoami"], { DO_NOT_TRACK: "1" }, {}],
    ["RUMIK_NO_UPDATE_CHECK", ["whoami"], { RUMIK_NO_UPDATE_CHECK: "1" }, {}],
    ["a checkout", ["whoami"], {}, { installed: false }],
    ["a version that is not a release", ["whoami"], {}, { version: "dev" }],
  ] as const)("makes no request with %s", async (_name, argv, vars, extra) => {
    const { run } = setup({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, ...vars } });
    const reg = latest("0.3.1");
    const r = await run([...argv], reg, extra);
    expect(reg.calls).toEqual([]);
    expect(r.err).not.toContain("newer rumik");
  });

  it("makes no request when stderr is not a terminal", async () => {
    const { run } = setup({ stderrIsTTY: false });
    const reg = latest("0.3.1");
    const r = await run(["whoami"], reg);
    expect(reg.calls).toEqual([]);
    expect(r.err).toBe("");
  });

  it("asks at most once a day and prints from the cache in between", async () => {
    const { run, advance } = setup();
    const reg = latest("0.3.1");
    await run(["whoami"], reg);
    advance(CHECK_TTL_MS - 1);
    const cached = await run(["whoami"], reg);
    expect(reg.calls).toHaveLength(1);
    expect(cached.err).toContain("0.2.0 -> 0.3.1");
    advance(1);
    await run(["whoami"], reg);
    expect(reg.calls).toHaveLength(2);
  });

  it("backs off for an hour after a failure and never breaks the command", async () => {
    const { run, advance, cache } = setup();
    const down = registry(async () => new Response("nope", { status: 503 }));
    const first = await run(["whoami"], down);
    expect(first.code).toBe(0);
    expect(first.err).toBe("");
    expect(cache().failedAt).not.toBeNull();
    advance(FAILURE_BACKOFF_MS - 1);
    await run(["whoami"], down);
    expect(down.calls).toHaveLength(1);
    advance(1);
    const throwing = registry(async () => {
      throw new Error("offline");
    });
    const third = await run(["whoami"], throwing);
    expect(third.code).toBe(0);
    expect(third.err).toBe("");
    expect(throwing.calls).toHaveLength(1);
  });

  it("ignores a malformed answer", async () => {
    const { run } = setup();
    const r = await run(
      ["whoami"],
      registry(async () => Response.json({ version: "latest" })),
    );
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
  });

  it("waits only briefly for a slow registry, then records it as a failure", async () => {
    const { run, cache, cachePath } = setup();
    let aborted = false;
    const slow: Registry = {
      calls: [],
      fetch: (url, init) =>
        new Promise((_resolve, reject) => {
          slow.calls.push(url);
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    };
    const started = Date.now();
    const r = await run(["whoami"], slow);
    expect(Date.now() - started).toBeLessThan(EXIT_WAIT_MS + 700);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(aborted).toBe(true);
    expect(existsSync(cachePath)).toBe(true);
    expect(cache().failedAt).not.toBeNull();
  });
});

describe("doctor version row", () => {
  const row = (json: { checks: { name: string; status: string; detail: string }[] }) =>
    json.checks.find((check) => check.name === "version");

  it("warns when the installed version is older, without failing the doctor", async () => {
    const { run } = setup();
    const r = await run(["doctor", "--json"], latest("0.3.1"));
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(row(r.json)).toEqual({
      name: "version",
      status: "warn",
      detail:
        "rumik 0.2.0 is installed; 0.3.1 is the latest. Update with: bun add -g rumik-cli@latest (or npm i -g rumik-cli@latest)",
    });
    expect(r.err).toBe("");
    const human = await run(["doctor"], latest("0.3.1"));
    expect(human.err).not.toContain("newer rumik");
  });

  it("is ok on the latest version", async () => {
    const { run } = setup();
    const r = await run(["doctor"], latest("0.2.0"));
    expect(r.out).toMatch(/OK\s+version\s+rumik 0\.2\.0 \(latest on npm: 0\.2\.0\)/);
  });

  it("is skipped when the registry cannot be reached", async () => {
    const { run } = setup();
    const r = await run(
      ["doctor", "--json"],
      registry(async () => new Response("", { status: 500 })),
    );
    expect(r.code).toBe(0);
    expect(row(r.json)?.status).toBe("skipped");
  });

  it("makes no request when the check is turned off", async () => {
    const { run } = setup({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY, RUMIK_NO_UPDATE_CHECK: "1" },
    });
    const reg = latest("0.3.1");
    const r = await run(["doctor", "--json"], reg);
    expect(reg.calls).toEqual([]);
    expect(row(r.json)?.status).toBe("skipped");
  });
});

describe("isOlder", () => {
  it.each([
    ["0.2.0", "0.3.1", true],
    ["0.3.1", "0.3.1", false],
    ["0.10.0", "0.9.9", false],
    ["0.9.9", "0.10.0", true],
    ["1.0.0", "0.9.9", false],
    ["0.4.0-rc.1", "0.4.0", true],
    ["0.4.0", "0.4.0-rc.1", false],
    ["0.4.0-rc.2", "0.4.0-rc.10", true],
    ["dev", "0.3.1", false],
    ["0.2.0", "garbage", false],
  ])("%s older than %s: %s", (current, newest, expected) => {
    expect(isOlder(current, newest)).toBe(expected);
  });
});
