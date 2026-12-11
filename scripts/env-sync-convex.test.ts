import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CONVEX_TAG, configuredDeployment, mergeJson, sync } from "./env-sync-convex";
import type { RunResult, Runner } from "./infisical";

// Every value below is fake.
const API = JSON.stringify([
  { key: "SITE_URL", value: "http://localhost:3004" },
  { key: "BETTER_AUTH_SECRET", value: "fake-secret-value" },
]);

const ok = (stdout = ""): RunResult => ({ exitCode: 0, stdout, stderr: "" });
const pathOf = (args: string[]) =>
  args.find((arg) => arg.startsWith("--path="))?.slice("--path=".length) ?? "";

function infisicalFor(outputs: Record<string, string>): Runner {
  return (args) => (args[0] === "user" ? ok() : ok(outputs[pathOf(args)] ?? "[]"));
}

/** A fake Convex deployment: `env get` reads it, `env set` writes the stdin value. */
function fakeConvex(initial: Record<string, string> = {}) {
  const state = new Map(Object.entries(initial));
  const calls: { args: string[]; stdin?: string }[] = [];
  const run: Runner = (args, options) => {
    calls.push({ args, stdin: options?.stdin });
    if (args[1] === "get") {
      const value = state.get(args[2]!);
      return value === undefined
        ? { exitCode: 1, stdout: "", stderr: "not found" }
        : ok(`${value}\n`);
    }
    if (args[1] === "set") state.set(args[2]!, options?.stdin ?? "");
    return ok();
  };
  return { run, state, calls };
}

let dir: string;
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "env-sync-convex-"));
  writeFileSync(join(dir, ".env.local"), "CONVEX_DEPLOYMENT=dev:valiant-blackbird-130 # team: x\n");
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = () => ({
  infisical: infisicalFor({ "/public": API }),
  convexDir: dir,
  workspaceId: "f71a2f34-0000-4000-8000-000000000000",
  processEnv: {},
  log: (line: string) => logs.push(line),
  sleep: () => {},
  hasCli: () => true,
});

describe("sync", () => {
  test("reads tag rumik-api from Infisical dev, one JSON export per folder", () => {
    const calls: string[][] = [];
    const convex = fakeConvex();
    sync({
      ...base(),
      convex: convex.run,
      infisical: (args) => {
        calls.push(args);
        return infisicalFor({ "/public": API })(args);
      },
    });
    const exports = calls.filter((args) => args[0] === "export");
    expect(CONVEX_TAG).toBe("rumik-api");
    expect(exports[0]).toContain("--env=dev");
    expect(exports[0]).toContain("rumik-api");
    expect(exports[0]).toContain("--format=json");
  });

  test("sets each value through stdin on the dev deployment and prints names only", () => {
    const convex = fakeConvex();
    expect(sync({ ...base(), convex: convex.run })).toBe(0);
    expect(convex.state.get("BETTER_AUTH_SECRET")).toBe("fake-secret-value");
    const sets = convex.calls.filter((call) => call.args[1] === "set");
    expect(sets).toHaveLength(2);
    for (const call of convex.calls) {
      expect(call.args).toContain("--deployment");
      expect(call.args[call.args.indexOf("--deployment") + 1]).toBe("dev");
      expect(call.args.join(" ")).not.toContain("fake-secret-value");
    }
    const out = logs.join("\n");
    expect(out).toContain("BETTER_AUTH_SECRET");
    expect(out).not.toContain("fake-secret-value");
    expect(out).not.toContain("localhost:3004");
  });

  test("a second run changes nothing", () => {
    const convex = fakeConvex({
      SITE_URL: "http://localhost:3004",
      BETTER_AUTH_SECRET: "fake-secret-value",
    });
    expect(sync({ ...base(), convex: convex.run })).toBe(0);
    expect(convex.calls.some((call) => call.args[1] === "set")).toBe(false);
    expect(logs.join("\n")).toContain("unchanged");
  });

  test("refuses to run with CONVEX_DEPLOY_KEY set, before calling any CLI", () => {
    const convex = fakeConvex();
    const code = sync({ ...base(), convex: convex.run, processEnv: { CONVEX_DEPLOY_KEY: "x" } });
    expect(code).toBe(1);
    expect(convex.calls).toHaveLength(0);
    expect(logs.join("\n")).toContain("CONVEX_DEPLOY_KEY");
  });

  test("without a configured dev deployment it names dev:setup", () => {
    rmSync(join(dir, ".env.local"));
    const code = sync({ ...base(), convex: fakeConvex().run });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("bun run --cwd packages/convex-api dev:setup");
  });

  test("refuses a production deployment in .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "CONVEX_DEPLOYMENT=prod:deafening-kangaroo-399\n");
    const convex = fakeConvex();
    expect(sync({ ...base(), convex: convex.run })).toBe(1);
    expect(convex.calls).toHaveLength(0);
  });

  test("a Convex CLI without a session names npx convex login", () => {
    const code = sync({
      ...base(),
      convex: () => ({ exitCode: 1, stdout: "", stderr: "", timedOut: true }),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("npx convex login");
  });

  test("an Infisical CLI without a session names infisical login", () => {
    const code = sync({
      ...base(),
      convex: fakeConvex().run,
      infisical: () => ({ exitCode: 1, stdout: "", stderr: "", timedOut: true }),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("infisical login");
  });

  test("nothing tagged rumik-api is an error", () => {
    const code = sync({ ...base(), convex: fakeConvex().run, infisical: infisicalFor({}) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("rumik-api");
  });
});

describe("helpers", () => {
  test("configuredDeployment strips the comment Convex writes", () => {
    expect(configuredDeployment(dir)).toBe("dev:valiant-blackbird-130");
  });
  test("mergeJson rejects a key in two folders", () => {
    const merged = mergeJson([
      { folder: "/public", text: API },
      { folder: "/auth", text: JSON.stringify([{ key: "SITE_URL", value: "x" }]) },
    ]);
    expect("error" in merged && merged.error).toContain("SITE_URL");
  });
});
