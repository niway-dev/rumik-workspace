import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FOLDERS,
  isWorkspaceId,
  mergeFolders,
  parseArgs,
  parseDotenvEntries,
  pull,
  requiredKeys,
  requiredKeysOf,
  resolveApp,
  APP_TAGS,
  type RunResult,
  type Runner,
} from "./env-pull";
import { workspaceIdOf } from "./infisical";

// Every value below is fake.
const FAKE: Record<string, string> = {
  "/public": "APP_URL='http://localhost:3000'\nLOG_LEVEL='debug'\n",
};

const pathOf = (args: string[]) =>
  args.find((arg) => arg.startsWith("--path="))?.slice("--path=".length) ?? "";

function runnerFor(outputs: Record<string, string | RunResult>): Runner {
  return (args) => {
    if (args[0] === "user") return { exitCode: 0, stdout: "", stderr: "" };
    const out = outputs[pathOf(args)] ?? "";
    if (typeof out !== "string") return out;
    return { exitCode: 0, stdout: out, stderr: "" };
  };
}

let dir: string;
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "env-pull-"));
  logs = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = () => ({
  appDir: dir,
  appLabel: "apps/example",
  repoRoot: dir,
  tag: "rumik-example",
  workspaceId: "f71a2f34-0000-4000-8000-000000000000",
  required: ["APP_URL"],
  env: "dev",
  processEnv: {},
  log: (line: string) => logs.push(line),
  sleep: () => {},
  hasCli: () => true,
});

describe("parseArgs", () => {
  test("defaults to dev and no app", () => {
    expect(parseArgs([])).toEqual({ env: "dev", app: undefined });
  });
  test("accepts --env=dev, --env dev, --app=x and --app x", () => {
    expect(parseArgs(["--env=dev"])).toEqual({ env: "dev", app: undefined });
    expect(parseArgs(["--env", "dev"])).toEqual({ env: "dev", app: undefined });
    expect(parseArgs(["--app=apps/web-hono"])).toEqual({ env: "dev", app: "apps/web-hono" });
    expect(parseArgs(["--app", "apps/web-hono"])).toEqual({ env: "dev", app: "apps/web-hono" });
  });
  test("refuses prod with a clear message", () => {
    const result = parseArgs(["--env=prod"]);
    expect("error" in result && result.error).toContain("never written to a laptop file");
  });
  test("refuses unknown flags", () => {
    expect("error" in parseArgs(["--wat"])).toBe(true);
  });
});

describe("APP_TAGS, resolveApp and requiredKeys", () => {
  const contract = (label: string, file = ".env.example", text = "A=\n") => {
    mkdirSync(join(dir, label), { recursive: true });
    writeFileSync(join(dir, label, file), text);
  };
  test("maps each app folder to its short-name tag, not to its folder name", () => {
    expect(APP_TAGS).toEqual({
      "apps/fullstack-fn-and-convex": "rumik-web",
      "apps/desktop-tauri": "rumik-desktop",
    });
  });
  test("picks the only tagged app that has a contract file, with its tag", () => {
    contract("apps/fullstack-fn-and-convex", ".env.schema");
    mkdirSync(join(dir, "apps", "desktop-tauri"), { recursive: true });
    expect(resolveApp(dir, undefined)).toEqual({
      label: "apps/fullstack-fn-and-convex",
      dir: join(dir, "apps/fullstack-fn-and-convex"),
      tag: "rumik-web",
    });
  });
  test("a tagged app without a contract file yet is not a candidate", () => {
    contract("apps/fullstack-fn-and-convex", ".env.schema");
    mkdirSync(join(dir, "apps", "desktop-tauri"), { recursive: true });
    const result = resolveApp(dir, "apps/desktop-tauri");
    expect("error" in result && result.error).toContain("apps/fullstack-fn-and-convex");
  });
  test("asks for --app when several apps qualify, and accepts either", () => {
    contract("apps/fullstack-fn-and-convex", ".env.schema");
    contract("apps/desktop-tauri");
    const result = resolveApp(dir, undefined);
    expect("error" in result && result.error).toContain("--app");
    expect(resolveApp(dir, "apps/desktop-tauri/")).toMatchObject({ tag: "rumik-desktop" });
  });
  test("an app with a contract but no tag is refused, naming APP_TAGS", () => {
    contract("apps/new-app");
    const result = resolveApp(dir, "apps/new-app");
    expect("error" in result && result.error).toContain("APP_TAGS");
  });
  test("refuses an app outside the map", () => {
    contract("apps/fullstack-fn-and-convex", ".env.schema");
    expect("error" in resolveApp(dir, "../elsewhere")).toBe(true);
    expect("error" in resolveApp(dir, "apps/missing")).toBe(true);
  });
  test("schema items are required unless marked optional", () => {
    const schema = [
      "# @defaultSensitive=true @defaultRequired=true",
      "# ---",
      "",
      "# @public @type=url",
      "VITE_CONVEX_URL=",
      "",
      "# @optional",
      "LOG_LEVEL=info",
      "",
      "# @required=false",
      "TRACE=",
      "SITE=",
    ].join("\n");
    expect(requiredKeys(schema, "schema")).toEqual(["VITE_CONVEX_URL", "SITE"]);
  });
  test("with @defaultRequired=false only items marked @required are required", () => {
    const schema = "# @defaultRequired=false\n# ---\nA=\n# @required\nB=\n";
    expect(requiredKeys(schema, "schema")).toEqual(["B"]);
  });
  test("every key of an .env.example is required", () => {
    expect(requiredKeys("A=\nB=http://localhost:3004\n", "example")).toEqual(["A", "B"]);
  });
  test("the real web schema requires both Convex URLs", () => {
    const root = join(import.meta.dir, "..");
    expect(requiredKeysOf(join(root, "apps/fullstack-fn-and-convex"))).toEqual([
      "VITE_CONVEX_URL",
      "VITE_CONVEX_SITE_URL",
    ]);
  });
  test("a placeholder workspace id is not a workspace id", () => {
    expect(isWorkspaceId("<infisical-project-id>")).toBe(false);
    expect(isWorkspaceId("")).toBe(false);
    expect(isWorkspaceId("f71a2f34-c4e6-4ae2-b8e3-dccdff2153b7")).toBe(true);
  });
  test("the committed .infisical.json holds the real project id", () => {
    expect(isWorkspaceId(workspaceIdOf(join(import.meta.dir, "..")))).toBe(true);
  });
});

describe("parseDotenvEntries", () => {
  test("keeps names and raw lines, joins a multi-line value to its entry", () => {
    const entries = parseDotenvEntries("A='1'\nB='line1\nline2'\nC=3\n");
    expect(entries.map((e) => e.name)).toEqual(["A", "B", "C"]);
    expect(entries[1]?.raw).toBe("B='line1\nline2'");
  });
});

describe("mergeFolders", () => {
  test("reports a key that appears in two folders", () => {
    const merged = mergeFolders([
      { folder: "/public", text: "A='1'\n" },
      { folder: "/auth", text: "A='2'\nB='3'\n" },
    ]);
    expect(merged.duplicates).toEqual([{ name: "A", folders: ["/public", "/auth"] }]);
  });
});

describe("pull", () => {
  test("asks for every folder with the app tag, from the one constant list", () => {
    const calls: string[][] = [];
    pull({
      ...base(),
      run: (args) => {
        calls.push(args);
        return runnerFor(FAKE)(args);
      },
    });
    const exports = calls.filter((args) => args[0] === "export");
    expect(FOLDERS).toEqual(["/public", "/auth", "/deploy", "/signing"]);
    expect(exports.map(pathOf)).toEqual([...FOLDERS]);
    expect(exports[0]).toEqual([
      "export",
      "--env=dev",
      "--path=/public",
      "--tags",
      "rumik-example",
      "--format=dotenv",
      "--silent",
    ]);
  });

  test("writes .env with mode 600, prints names and counts only", () => {
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    const file = join(dir, ".env");
    expect(readFileSync(file, "utf8")).toContain("APP_URL='http://localhost:3000'");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain("2 variables");
    expect(out).not.toContain("localhost:3000");
    expect(out).not.toContain("debug");
    expect(readdirSync(dir)).toEqual([".env"]);
  });

  test("never touches .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "KEEP='me'\n");
    pull({ ...base(), run: runnerFor(FAKE) });
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toBe("KEEP='me'\n");
  });

  test("warns by name when .env.local also sets a pulled key, since it wins", () => {
    writeFileSync(join(dir, ".env.local"), "APP_URL='http://stale-secret.test'\nOTHER='x'\n");
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain(".env.local");
    expect(out).toContain("wins");
    expect(out).not.toContain("stale-secret");
  });

  test("a folder with no matching secrets is reported, not an error", () => {
    const code = pull({ ...base(), run: runnerFor(FAKE) });
    expect(code).toBe(0);
    expect(logs.join("\n")).toContain("/auth");
    expect(logs.join("\n")).toContain("no secrets matched");
  });

  test("a folder that does not exist in Infisical yet is skipped, without retries", () => {
    let calls = 0;
    const missing: RunResult = {
      exitCode: 1,
      stdout: "",
      stderr: "Response Code: 404 Not Found\nMessage: Folder with path '/signing' not found",
    };
    const code = pull({
      ...base(),
      run: (args) => {
        calls += 1;
        return runnerFor({ ...FAKE, "/signing": missing })(args);
      },
    });
    expect(code).toBe(0);
    expect(calls).toBe(FOLDERS.length + 1); // the session check, then one call per folder
    expect(logs.join("\n")).toContain("folder not found in Infisical");
  });

  test("fails and leaves the old file when nothing matched at all", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({ ...base(), run: runnerFor({}) });
    expect(code).toBe(1);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
    expect(logs.join("\n")).toContain("rumik-example");
  });

  test("a missing required key fails and leaves the old file", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({ ...base(), run: runnerFor({ "/public": "LOG_LEVEL='debug'\n" }) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("missing APP_URL under tag rumik-example in Infisical dev");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
  });

  test("rejects a key present in two folders without printing values", () => {
    const code = pull({
      ...base(),
      run: runnerFor({ ...FAKE, "/auth": "APP_URL='http://other-secret.test'\n" }),
    });
    expect(code).toBe(1);
    const out = logs.join("\n");
    expect(out).toContain("APP_URL");
    expect(out).toContain("/public");
    expect(out).toContain("/auth");
    expect(out).not.toContain("other-secret");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("a CLI failure leaves the old file and no temp file behind", () => {
    writeFileSync(join(dir, ".env"), "OLD='1'\n");
    const code = pull({
      ...base(),
      run: runnerFor({ ...FAKE, "/auth": { exitCode: 1, stdout: "", stderr: "boom" } }),
    });
    expect(code).toBe(1);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("OLD='1'\n");
    expect(readdirSync(dir).sort()).toEqual([".env"]);
  });

  test("retries a transient failure", () => {
    let calls = 0;
    const run: Runner = (args) => {
      if (args[0] === "export") calls += 1;
      if (calls === 1) return { exitCode: 1, stdout: "", stderr: "EOF" };
      return runnerFor(FAKE)(args);
    };
    expect(pull({ ...base(), run })).toBe(0);
  });

  test("tells the developer how to install the CLI, and does not install it", () => {
    const code = pull({ ...base(), hasCli: () => false, run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("brew install infisical");
    expect(logs.join("\n")).toContain("infisical login");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("checks the session first, with a short timeout, so a login prompt cannot hang", () => {
    const calls: { args: string[]; timeoutMs?: number }[] = [];
    const code = pull({
      ...base(),
      run: (args, options) => {
        calls.push({ args, timeoutMs: options?.timeoutMs });
        return { exitCode: 1, stdout: "", stderr: "", timedOut: true };
      },
    });
    expect(code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(0, 3)).toEqual(["user", "get", "token"]);
    expect(calls[0]?.timeoutMs).toBeLessThanOrEqual(10_000);
    expect(logs.join("\n")).toContain("infisical login");
  });

  test("skips the session check when a machine identity token is set", () => {
    const calls: string[][] = [];
    pull({
      ...base(),
      processEnv: { INFISICAL_TOKEN: "fake" },
      run: (args) => {
        calls.push(args);
        return runnerFor(FAKE)(args);
      },
    });
    expect(calls.some((args) => args[0] === "user")).toBe(false);
  });

  test("tells the developer to log in when the session is missing", () => {
    const code = pull({
      ...base(),
      run: () => ({ exitCode: 1, stdout: "", stderr: "You are not logged in. Run login" }),
    });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain("infisical login");
  });

  test("fails with a clear message while .infisical.json still holds the placeholder", () => {
    const code = pull({ ...base(), workspaceId: "<infisical-project-id>", run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(logs.join("\n")).toContain(".infisical.json");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  test("refuses any environment other than dev", () => {
    const code = pull({ ...base(), env: "prod", run: runnerFor(FAKE) });
    expect(code).toBe(1);
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });
});
