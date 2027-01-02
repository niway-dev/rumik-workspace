import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/main";
import { BASE, FakeServer, KEY, makeEnv } from "./harness";

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/;

describe("exit codes", () => {
  it("0 on success", async () => {
    expect((await makeEnv().rumik(["whoami"])).code).toBe(0);
  });

  it("1 for an error the server reports (not found, rate limit, server error, network)", async () => {
    const env = makeEnv();
    expect((await env.rumik(["issues", "get", "CORE-404"])).code).toBe(1);
    env.server.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "boom", data: {} } }), {
        status: 500,
      }),
    );
    expect((await env.rumik(["whoami"])).code).toBe(1);
    const net = await env.rumik(["whoami"], {
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(net.code).toBe(1);
    expect(net.err).toContain("error [NETWORK]");
    expect(net.err).toContain("hint:");
  });

  it("2 for validation: unknown flag, missing argument, bad value, unknown command", async () => {
    const env = makeEnv();
    expect((await env.rumik(["whoami", "--nope"])).code).toBe(2);
    expect((await env.rumik(["issues", "get"])).code).toBe(2);
    expect((await env.rumik(["issues", "get", "CORE-11", "extra"])).code).toBe(2);
    expect((await env.rumik(["issues", "list", "--team", "CORE", "--limit", "0"])).code).toBe(2);
    expect((await env.rumik(["issues", "list", "--team", "CORE", "--limit", "abc"])).code).toBe(2);
    const unknown = await env.rumik(["frobnicate"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("rumik --help");
    const unknownSub = await env.rumik(["issues", "frobnicate"]);
    expect(unknownSub.code).toBe(2);
    expect(unknownSub.err).toContain("list, get, create");
    expect(env.server.calls).toHaveLength(0);
  });

  it("3 for authentication and permission", async () => {
    const none = makeEnv({ env: {} });
    const noCreds = await none.rumik(["whoami"]);
    expect(noCreds.code).toBe(3);
    expect(noCreds.err).toContain("rumik auth login");
    expect(none.server.calls).toHaveLength(0);
    const badKey = makeEnv({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: `rmk_${"q".repeat(43)}` } });
    expect((await badKey.rumik(["whoami"])).code).toBe(3);
    const partialEnv = makeEnv({ unset: ["RUMIK_URL"] });
    const partial = await partialEnv.rumik(["whoami"]);
    expect(partial.code).toBe(3);
    expect(partial.err).toContain("RUMIK_URL");
    expect(partial.err).not.toContain(KEY);
    expect(partialEnv.server.calls).toHaveLength(0);
    const server = new FakeServer();
    server.scopes = ["read"];
    const scoped = makeEnv({ server });
    const denied = await scoped.rumik(["issues", "start", "CORE-11"]);
    expect(denied.code).toBe(3);
    expect(denied.err).toContain("scope");
  });

  it("4 for a conflict", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--body", "x", "--base-rev", "0"]);
    expect(r.code).toBe(4);
    expect(r.err).toContain("hint:");
  });

  it("never throws: an unexpected exception becomes exit 1", async () => {
    const env = makeEnv();
    const r = await env.rumik(["whoami"], {
      fetch: () => {
        throw new Error("kaput");
      },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("kaput");
  });
});

describe("self-correcting errors", () => {
  it("--team missing lists the valid teams and shows an example", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Missing --team");
    expect(r.err).toContain("Valid teams: CORE, WEB");
    expect(r.err).toContain("rumik issues list --team CORE");
  });

  it("--team with no value does the same", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Valid teams: CORE, WEB");
  });

  it("an unknown team names the valid ones", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--team", "NOPE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("CORE");
    expect(r.err).toContain("WEB");
  });

  it("--status with no value lists the statuses of the team", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "create", "--team", "CORE", "--title", "T", "--status"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("In Progress");
    expect(r.err).toContain("In Review");
  });

  it("an unknown status, label, project and priority say what is valid", async () => {
    const env = makeEnv();
    const status = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--status",
      "Doing",
    ]);
    expect(status.code).toBe(2);
    expect(status.err).toContain("Backlog");
    const label = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--labels",
      "nope",
    ]);
    expect(label.code).toBe(2);
    expect(label.err).toContain("Bug");
    const project = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--project",
      "nope",
    ]);
    expect(project.code).toBe(2);
    expect(project.err).toContain("Importer");
    const priority = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--priority",
      "huge",
    ]);
    expect(priority.code).toBe(2);
    expect(priority.err).toContain("urgent");
    expect(env.server.callsTo("issues.create")).toHaveLength(0);
  });

  it("a missing scope names the scope and points at capabilities", async () => {
    const server = new FakeServer();
    server.scopes = ["read"];
    const env = makeEnv({ server });
    const r = await env.rumik(["comments", "add", "CORE-11", "--body", "x"]);
    expect(r.err).toContain("next: rumik capabilities");
    expect(r.err).toContain("guide: rumik guide permissions");
  });
});

describe("--json errors", () => {
  it("print one object on stdout and nothing on stderr", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "get", "CORE-404", "--json"]);
    expect(r.code).toBe(1);
    expect(r.err).toBe("");
    expect(r.json.error).toMatchObject({ code: "NOT_FOUND" });
    expect(typeof r.json.error.message).toBe("string");
    expect(typeof r.json.error.hint).toBe("string");
  });

  it("carry the valid options of a validation error", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "list", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.options).toEqual(["CORE", "WEB"]);
    expect(r.json.error.field).toBe("team");
  });

  it("carry the current revision of a conflict", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "issues",
      "update",
      "CORE-11",
      "--body",
      "x",
      "--base-rev",
      "0",
      "--json",
    ]);
    expect(r.code).toBe(4);
    expect(r.json.error.currentRev).toBe(1);
  });

  it("never print the key", async () => {
    const env = makeEnv({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: `rmk_${"q".repeat(43)}` } });
    const r = await env.rumik(["whoami", "--json"]);
    expect(r.out + r.err).not.toContain("q".repeat(43));
    const partial = await makeEnv({ unset: ["RUMIK_URL"] }).rumik(["whoami", "--json"]);
    expect(partial.code).toBe(3);
    expect(partial.out + partial.err).not.toContain(KEY);
    const ok = await makeEnv().rumik(["doctor", "--json"]);
    expect(ok.out + ok.err).not.toContain(KEY);
  });
});

describe("output discipline", () => {
  it("--json is byte-identical across runs and ends with a newline", async () => {
    const a = makeEnv();
    const b = makeEnv();
    for (const argv of [
      ["issues", "list", "--team", "CORE"],
      ["issues", "get", "CORE-11", "--comments"],
      ["docs", "list"],
      ["context"],
    ]) {
      const x = await a.rumik([...argv, "--json"]);
      const y = await b.rumik([...argv, "--json"]);
      expect(x.out).toBe(y.out);
      expect(x.out.endsWith("\n")).toBe(true);
      expect(x.out.trim().split("\n")).toHaveLength(1);
    }
  });

  it("emits no ANSI escape when stdout is not a TTY, with or without --json", async () => {
    const env = makeEnv({ isTTY: false });
    for (const argv of [
      ["whoami"],
      ["context"],
      ["issues", "list", "--team", "CORE"],
      ["doctor"],
      ["--help"],
      ["issues", "get", "CORE-11"],
    ]) {
      const r = await env.rumik(argv);
      expect(ANSI.test(r.out + r.err), argv.join(" ")).toBe(false);
    }
  });

  it("never prompts: stdin is read only when a flag asks for it", async () => {
    let reads = 0;
    const env = makeEnv();
    await env.rumik(["issues", "create", "--team", "CORE", "--title", "T"], {
      readStdin: async () => {
        reads += 1;
        return "";
      },
    });
    expect(reads).toBe(0);
  });

  it("writes human notes to stderr so stdout stays parseable", async () => {
    const env = makeEnv();
    const r = await env.rumik(["issues", "update", "CORE-11", "--body", "New.", "--json"]);
    expect(r.err).toContain("No snapshot");
    expect(r.json.key).toBe("CORE-11");
  });
});

describe("help", () => {
  it("every command has --help with a runnable example and the exit codes", async () => {
    const env = makeEnv({ env: {} });
    for (const command of COMMANDS) {
      const r = await env.rumik([...command.path, "--help"]);
      const name = command.path.join(" ");
      expect(r.code, name).toBe(0);
      expect(r.out, name).toContain(`rumik ${command.usage}`);
      expect(r.out, name).toContain(command.example);
      expect(command.example.startsWith(`rumik ${name}`), name).toBe(true);
      expect(r.out, name).toMatch(/Exit codes?/i);
      expect(r.out.split("\n").length, name).toBeLessThan(40);
    }
    expect(env.server.calls).toHaveLength(0);
  });

  it("every example parses: it resolves to its own command and its flags exist", async () => {
    for (const command of COMMANDS) {
      const tokens = command.example.match(/"[^"]*"|\S+/g)!.map((t) => t.replace(/^"|"$/g, ""));
      expect(tokens[0]).toBe("rumik");
      const flags = tokens.filter((t) => t.startsWith("--")).map((t) => t.slice(2));
      for (const flag of flags) {
        expect(
          Object.keys(command.options).concat(["json", "profile", "help"]),
          `${command.path.join(" ")} --${flag}`,
        ).toContain(flag);
      }
    }
  });

  it("top-level help lists every group, `help <cmd>` works, a bare group exits 2", async () => {
    const env = makeEnv({ env: {} });
    const top = await env.rumik(["--help"]);
    expect(top.code).toBe(0);
    for (const group of new Set(COMMANDS.map((c) => c.path[0]))) expect(top.out).toContain(group);
    const viaHelp = await env.rumik(["help", "issues", "get"]);
    expect(viaHelp.out).toContain("rumik issues get CORE-11");
    const bare = await env.rumik(["issues"]);
    expect(bare.code).toBe(2);
    expect(bare.err).toContain("issues list");
    expect((await env.rumik(["issues", "--help"])).code).toBe(0);
    expect((await env.rumik([])).code).toBe(2);
    const version = await env.rumik(["--version"]);
    expect(version.out.trim()).toBe("9.9.9");
  });
});

describe("retries", () => {
  it("retries a 503 on a read and reports success", async () => {
    const env = makeEnv();
    env.server.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 503,
      }),
    );
    const r = await env.rumik(["whoami"], { retry: { maxRetries: 2 } });
    expect(r.code).toBe(0);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(2);
  });
});
