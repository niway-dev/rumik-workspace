import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchLike } from "@rumik/agent-sdk";
import { removeOwnDir, writeFileAtomic } from "../src/checkout/paths";
import { makeEnv, type Env } from "./harness";

// Keys that climb never go more than two folders above where they start, and every test starts
// several folders deep inside a fresh temporary directory.

/** The server answers `route` with `hostile` wherever it would answer the key `honest`. */
const answering =
  (env: Env, route: string, honest: string, hostile: string): FetchLike =>
  async (url, init) => {
    const response = await env.server.fetch(url, init);
    if (!url.endsWith(`/agent/v1/${route}`)) return response;
    const text = await response.text();
    return new Response(text.replaceAll(`"key":"${honest}"`, `"key":${JSON.stringify(hostile)}`), {
      status: response.status,
      headers: response.headers,
    });
  };

/** Every file and folder under `root` with its content, leaving out the paths in `skip`. */
function tree(root: string, skip: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (skip.includes(path)) continue;
      if (entry.isDirectory()) {
        out[`${relative(root, path)}/`] = "";
        visit(path);
      } else out[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  visit(root);
  return out;
}

const CHECKOUT = "a/b/c/docs";
/** Raw HTML makes it `invalid` to a push, so it is never sent as a new document. */
const RULES = "my rules<br>\n";

/** A checkout folder nested in the temporary directory, with files around it that must survive. */
function nested() {
  const env = makeEnv();
  const dir = join(env.cwd, "a", "b", "c", "docs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(env.cwd, "a", "b", "c", "sibling.txt"), "keep me");
  writeFileSync(join(env.cwd, "a", "keep.txt"), "keep me too");
  writeFileSync(join(dir, "AGENTS.md"), RULES);
  return { env, dir };
}

const HOSTILE = ["../..", "../AGENTS", "ABSOLUTE"];
const keyFor = (env: Env, key: string) => (key === "ABSOLUTE" ? join(env.root, "outside") : key);

describe("a document key from the server", () => {
  it.each(HOSTILE)("%s writes nothing outside a new checkout", async (name) => {
    const { env, dir } = nested();
    // The CLI writes its own cache under the home folder; everything else must stay as it was.
    const skip = [dir, env.home];
    const before = tree(env.root, skip);
    const r = await env.rumik(["docs", "checkout", CHECKOUT], {
      fetch: answering(env, "docs.get", "DOC-3", keyFor(env, name)),
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain("as a document key");
    expect(tree(env.root, skip)).toEqual(before);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(RULES);
    expect(readdirSync(dir).filter((file) => file !== ".rumik-checkout.json")).toEqual([
      "AGENTS.md",
    ]);
  });

  it.each(HOSTILE)("%s deletes and writes nothing on push", async (name) => {
    const { env, dir } = nested();
    expect((await env.rumik(["docs", "checkout", CHECKOUT])).code).toBe(0);
    const file = join(dir, "DOC-3-Login design.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nAnd refresh tokens.\n`);
    const before = tree(env.root);
    const r = await env.rumik(["docs", "push", CHECKOUT], {
      fetch: answering(env, "docs.get", "DOC-3", keyFor(env, name)),
    });
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toContain("as a document key");
    expect(tree(env.root)).toEqual(before);
  });
});

describe("an issue key from the server", () => {
  it.each([
    ["issues.get", ["issues", "get", "CORE-11", "--track"]],
    ["issues.start", ["issues", "start", "CORE-11"]],
  ])("of %s never names a file outside the session folder", async (route, argv) => {
    const env = makeEnv();
    const r = await env.rumik(argv, {
      fetch: answering(env, route, "CORE-11", "../../../../escaped"),
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain("as an issue key");
    expect(existsSync(join(env.root, "escaped.json"))).toBe(false);
  });
});

describe("the checkout's own path helpers", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function deep() {
    const base = mkdtempSync(join(tmpdir(), "rumik-paths-"));
    roots.push(base);
    const root = join(base, "a", "b", "c");
    mkdirSync(join(root, ".rumik-conflicts", "DOC-3"), { recursive: true });
    mkdirSync(join(root, "notes"));
    writeFileSync(join(base, "a", "keep.txt"), "keep me");
    return { base, root };
  }

  it.each(["", ".", "..", "../x.md", "a/../../x.md", "a//x.md", "./x.md", "/x.md", "a\\..\\x.md"])(
    "writeFileAtomic refuses %j",
    (rel) => {
      const { base, root } = deep();
      const before = tree(base);
      expect(() => writeFileAtomic(root, rel, "x")).toThrow(/Refusing/);
      expect(tree(base)).toEqual(before);
    },
  );

  it.each([
    "",
    ".",
    "..",
    "../..",
    ".rumik-conflicts",
    ".rumik-conflicts/",
    ".rumik-conflicts/.",
    ".rumik-conflicts/..",
    ".rumik-conflicts/../..",
    ".rumik-conflicts/DOC-3/../../notes",
    "notes",
  ])("removeOwnDir refuses %j", (rel) => {
    const { base, root } = deep();
    const before = tree(base);
    expect(() => removeOwnDir(root, rel)).toThrow(/Refusing/);
    expect(tree(base)).toEqual(before);
  });

  it("removeOwnDir still removes a conflict report", () => {
    const { root } = deep();
    removeOwnDir(root, ".rumik-conflicts/DOC-3");
    expect(existsSync(join(root, ".rumik-conflicts", "DOC-3"))).toBe(false);
  });
});

// oxlint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
/** OSC 52, a clear screen, a carriage return, DEL and a C1 CSI around plain words. */
const dirty = (word: string) => `${word}\u001b]52;c;aGk=\u0007\u001b[2J\r\u007f\u009b3J`;
const cleaned = (word: string) => `${word}]52;c;aGk=[2J3J`;

describe("control characters in server text", () => {
  function hostileIssue() {
    const env = makeEnv();
    env.server.issues.get("CORE-11")!.issue.title = dirty("Title");
    env.server.humanComment("CORE-11", `${dirty("Comment")}\n\tindented`);
    return env;
  }

  it("never reach stdout from a title or a comment", async () => {
    const env = hostileIssue();
    const list = await env.rumik(["issues", "list", "--team", "CORE"]);
    const get = await env.rumik(["issues", "get", "CORE-11", "--comments"]);
    for (const r of [list, get]) {
      expect(r.code).toBe(0);
      expect(r.out + r.err).not.toMatch(CONTROLS);
    }
    // A table collapses the carriage return to a space before the controls are dropped.
    expect(list.out).toContain("Title]52;c;aGk=[2J 3J");
    expect(get.out).toContain(cleaned("Comment"));
    expect(get.out).toContain("\tindented");
  });

  it("are escaped under --json, which stays the same data", async () => {
    const env = hostileIssue();
    const r = await env.rumik(["issues", "get", "CORE-11", "--comments", "--json"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(CONTROLS);
    expect(r.out).toContain("\\u009b");
    expect(r.out).toContain("\\u007f");
    expect(r.json.issue.title).toBe(dirty("Title"));
    expect(r.json.comments[0].body).toBe(`${dirty("Comment")}\n\tindented`);
  });

  const failing = (env: Env) =>
    env.server.failOnce.set(
      "issues.get",
      new Response(
        JSON.stringify({ error: { code: "INTERNAL", message: dirty("Down"), data: {} } }),
        { status: 500 },
      ),
    );

  it("never reach stderr from an error message", async () => {
    const env = makeEnv();
    failing(env);
    const r = await env.rumik(["issues", "get", "CORE-11"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(cleaned("Down"));
    expect(r.out + r.err).not.toMatch(CONTROLS);
    failing(env);
    const json = await env.rumik(["issues", "get", "CORE-11", "--json"]);
    expect(json.out).not.toMatch(CONTROLS);
    expect(json.json.error.message).toBe(dirty("Down"));
  });

  it("never reach stderr from a note", async () => {
    const env = makeEnv();
    expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    const path = join(env.cwd, ".rumik", "sessions", "ws-1", "CORE-11.json");
    const snapshot = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...snapshot, url: dirty("https://elsewhere") }));
    const r = await env.rumik(["issues", "diff", "CORE-11"]);
    expect(r.err).toContain("elsewhere");
    expect(r.out + r.err).not.toMatch(CONTROLS);
  });
});
