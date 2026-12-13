import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USAGE, parseTeamKeys, parseTeamMap } from "../src/cli";
import {
  chunkItems,
  configuredDeployment,
  createConvexRunner,
  parseRunOutput,
  refuseTarget,
  type Exec,
} from "../src/convex";

const DOTENV = ".env" + ".local";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "linear-convex-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const withDeployment = (line: string) => writeFileSync(join(dir, DOTENV), `${line}\n`);

describe("refuseTarget", () => {
  it("accepts a personal dev deployment", () => {
    withDeployment("CONVEX_DEPLOYMENT=dev:happy-animal-123 # team: acme");
    expect(configuredDeployment(dir)).toBe("dev:happy-animal-123");
    expect(refuseTarget(dir, {})).toBeNull();
  });

  it("refuses a production deployment", () => {
    withDeployment("CONVEX_DEPLOYMENT=prod:real-app-999");
    expect(refuseTarget(dir, {})).toMatch(/not a dev deployment/);
  });

  it("refuses when no deployment is configured", () => {
    expect(refuseTarget(dir, {})).toMatch(/names no deployment/);
    writeFileSync(join(dir, DOTENV), "OTHER=1\n");
    expect(refuseTarget(dir, {})).toMatch(/names no deployment/);
  });

  it("refuses a deploy key, which would override --deployment dev", () => {
    withDeployment("CONVEX_DEPLOYMENT=dev:happy-animal-123");
    expect(refuseTarget(dir, { CONVEX_DEPLOY_KEY: "prod:abc|secret" })).toMatch(
      /CONVEX_DEPLOY_KEY/,
    );
    expect(refuseTarget(dir, { CONVEX_DEPLOY_KEY: "" })).toBeNull();
  });
});

describe("createConvexRunner", () => {
  it("runs the function on the dev deployment with the arguments as one JSON argument", async () => {
    const seen: { cmd: string[]; cwd: string }[] = [];
    const exec: Exec = async (cmd, cwd) => {
      seen.push({ cmd, cwd });
      return { exitCode: 0, stdout: '[{"a":1}]\n', stderr: "" };
    };
    const runner = createConvexRunner({ convexDir: "/convex", exec });
    await expect(runner.run("linearImport:mappedIds", { x: 1 })).resolves.toEqual([{ a: 1 }]);
    expect(seen).toEqual([
      {
        cmd: ["bunx", "convex", "run", "--deployment", "dev", "linearImport:mappedIds", '{"x":1}'],
        cwd: "/convex",
      },
    ]);
  });

  it("throws with the CLI's stderr when the run fails", async () => {
    const exec: Exec = async () => ({ exitCode: 1, stdout: "", stderr: "boom\n" });
    const runner = createConvexRunner({ convexDir: "/convex", exec });
    await expect(runner.run("f", {})).rejects.toThrow(/f failed \(exit 1\):\nboom/);
  });
});

describe("parseRunOutput", () => {
  it("reads plain JSON", () => {
    expect(parseRunOutput<{ ok: boolean }>('{"ok":true}')).toEqual({ ok: true });
  });

  it("skips log lines before the JSON", () => {
    const out = "[CONVEX M(linearImport:importBatch)] [LOG] 'hi'\n{\n  \"ok\": true\n}\n";
    expect(parseRunOutput<{ ok: boolean }>(out)).toEqual({ ok: true });
  });

  it("fails clearly on output that is not JSON", () => {
    expect(() => parseRunOutput("nothing here")).toThrow(/Could not read the Convex output/);
  });
});

describe("chunkItems", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ i }));

  it("splits by item count and keeps order", () => {
    const batches = chunkItems(items, 1_000_000, 4);
    expect(batches.map((b) => b.length)).toEqual([4, 4, 2]);
    expect(batches.flat()).toEqual(items);
  });

  it("splits by bytes, and sends an oversized item alone", () => {
    const big = { text: "x".repeat(100) };
    const batches = chunkItems([{ i: 1 }, big, { i: 2 }], 50, 100);
    expect(batches).toEqual([[{ i: 1 }], [big], [{ i: 2 }]]);
  });

  it("gives no batches for no items", () => {
    expect(chunkItems([], 100, 10)).toEqual([]);
  });
});

describe("cli arguments", () => {
  it("parses team pairs", () => {
    expect(parseTeamMap(["ENG=RMK", " OPS = OPS "])).toEqual({ ENG: "RMK", OPS: "OPS" });
  });

  it("rejects a malformed pair", () => {
    expect(() => parseTeamMap(["ENG"])).toThrow(/--team expects/);
    expect(() => parseTeamMap(["A=B=C"])).toThrow(/--team expects/);
  });

  it("takes the Linear side of a pair for prepare", () => {
    expect(parseTeamKeys(["ENG=RMK", "OPS", ""])).toEqual(["ENG", "OPS"]);
  });

  it("documents both stages", () => {
    expect(USAGE).toContain("prepare");
    expect(USAGE).toContain("upload");
  });
});
