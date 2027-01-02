import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, KEY, makeEnv, type Env } from "./harness";

const LOGIN = "DOC-3-Login design.md";
const SEARCH = "DOC-4-Search design.md";

/** A server with the stock login doc and a three-paragraph search doc, and a checkout of both. */
async function setup(options: { server?: FakeServer } = {}) {
  const server = options.server ?? new FakeServer();
  server.addDoc({
    title: "Search design",
    markdown: "# Search\n\nIndex first.\n\nRank later.\n\nShip it.",
  });
  const env = makeEnv({ server });
  const dir = join(env.cwd, "docs");
  const r = await env.rumik(["docs", "checkout", "docs"]);
  expect(r.code).toBe(0);
  return { env, server, dir, r };
}

const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");
const write = (dir: string, name: string, text: string) => writeFileSync(join(dir, name), text);
const manifest = (dir: string) => JSON.parse(read(dir, ".rumik-checkout.json"));
const updates = (env: Env) => env.server.callsTo("docs.update");

describe("docs checkout", () => {
  it("exports every readable document as a real .md file with its base snapshot", async () => {
    const { dir, r } = await setup();
    expect(r.out).toContain("Checked out 2 document(s) into docs");
    const text = read(dir, LOGIN);
    expect(text).toContain("key: DOC-3");
    expect(text).toContain('title: "Login design"');
    expect(text).toContain("# Login");
    expect(text).toContain("Use OAuth.");
    expect(read(dir, ".rumik-base/DOC-3.md")).toBe(text);
    const m = manifest(dir);
    expect(m.version).toBe(1);
    expect(m.docs.map((d: { key: string }) => d.key)).toEqual(["DOC-3", "DOC-4"]);
    expect(m.docs[0]).toMatchObject({
      docId: "doc-3",
      key: "DOC-3",
      scopeKey: "team:team-core",
      teamKey: "CORE",
      path: LOGIN,
      baseBodyRev: 1,
    });
    expect(m.docs[0].baseHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("prints one deterministic JSON value with --json", async () => {
    const env = makeEnv();
    const a = await env.rumik(["docs", "checkout", "one", "--json"]);
    const b = await env.rumik(["docs", "checkout", "two", "--json"]);
    expect(a.code).toBe(0);
    expect(a.json.counts).toEqual({ written: 1 });
    expect(a.json.results).toEqual([{ key: "DOC-3", path: LOGIN, action: "written" }]);
    expect(a.json.dir).toBe("one");
    expect(a.out.replace("one", "two")).toBe(b.out);
  });

  it("exports one document with --doc and one team with --team", async () => {
    const server = new FakeServer();
    server.addDoc({ title: "Mine", scopeKey: "user:member-ana" });
    const env = makeEnv({ server });
    const one = await env.rumik(["docs", "checkout", "one", "--doc", "doc-3"]);
    expect(one.code).toBe(0);
    expect(readdirSync(join(env.cwd, "one")).filter((n) => n.endsWith(".md"))).toEqual([LOGIN]);
    const team = await env.rumik(["docs", "checkout", "team", "--team", "CORE"]);
    expect(team.code).toBe(0);
    expect(manifest(join(env.cwd, "team")).teamKey).toBe("CORE");
    expect(manifest(join(env.cwd, "team")).docs).toHaveLength(1);
    const both = await env.rumik(["docs", "checkout", "x", "--team", "CORE", "--doc", "DOC-3"]);
    expect(both.code).toBe(2);
  });

  it("gives a title with path characters a safe file name inside the folder", async () => {
    const server = new FakeServer();
    server.addDoc({ title: "../../etc/passwd: a|b*", markdown: "Body." });
    const env = makeEnv({ server });
    expect((await env.rumik(["docs", "checkout", "out"])).code).toBe(0);
    const names = readdirSync(join(env.cwd, "out")).filter((n) => n.endsWith(".md"));
    expect(names).toContain("DOC-4-etc-passwd- a-b.md");
    for (const name of names) expect(name).not.toMatch(/[\\/:*?"<>|]/);
    expect(existsSync(join(env.root, "etc"))).toBe(false);
  });

  it("refreshes untouched files, keeps local edits and restores a deleted file", async () => {
    const { env, server, dir } = await setup();
    write(dir, LOGIN, `${read(dir, LOGIN)}\nMine.\n`);
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.");
    rmSync(join(dir, "DOC-4-Search design.md"));
    const r = await env.rumik(["docs", "checkout", "docs", "--json"]);
    expect(r.json.results).toEqual([
      {
        key: "DOC-3",
        path: LOGIN,
        action: "skipped",
        reason: expect.stringContaining("local changes"),
      },
      { key: "DOC-4", path: SEARCH, action: "restored" },
    ]);
    expect(read(dir, SEARCH)).toContain("Ship it now.");
    expect(read(dir, LOGIN)).toContain("Mine.");
    expect(manifest(dir).docs[1].baseBodyRev).toBe(2);
    const again = await env.rumik(["docs", "checkout", "docs", "--doc", "DOC-4", "--json"]);
    expect(again.json.results[0].action).toBe("unchanged");
  });

  it("never overwrites a file it does not own", async () => {
    const env = makeEnv();
    mkdirSync(join(env.cwd, "docs"));
    writeFileSync(join(env.cwd, "docs", LOGIN), "my own notes\n");
    const r = await env.rumik(["docs", "checkout", "docs", "--json"]);
    expect(r.json.results[0].action).toBe("skipped");
    expect(read(join(env.cwd, "docs"), LOGIN)).toBe("my own notes\n");
  });

  it("refuses the desktop mirror folder and anything inside it", async () => {
    const env = makeEnv();
    const mirror = join(env.cwd, "Rumik");
    for (const sub of ["workspace", "teams", "drafts/inner"]) {
      mkdirSync(join(mirror, sub), { recursive: true });
    }
    for (const target of ["Rumik", "Rumik/drafts/inner", "Rumik/new"]) {
      const r = await env.rumik(["docs", "checkout", target]);
      expect(r.code, target).toBe(2);
      expect(r.err).toContain("desktop app's .md mirror");
    }
    expect(readdirSync(join(mirror, "workspace"))).toEqual([]);
    expect(existsSync(join(mirror, "new"))).toBe(false);
  });

  it("refuses to write through a link planted at the base folder", async () => {
    const env = makeEnv();
    const outside = join(env.root, "outside");
    mkdirSync(outside);
    mkdirSync(join(env.cwd, "docs"));
    symlinkSync(outside, join(env.cwd, "docs", ".rumik-base"));
    const r = await env.rumik(["docs", "checkout", "docs"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses a manifest that names a path outside the folder", async () => {
    const { env, dir } = await setup();
    const m = manifest(dir);
    m.docs[0].path = "../escape.md";
    write(dir, ".rumik-checkout.json", JSON.stringify(m));
    for (const command of ["status", "push"]) {
      const r = await env.rumik(["docs", command, "docs"]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("not a valid checkout manifest");
    }
    expect(existsSync(join(env.cwd, "escape.md"))).toBe(false);
  });
});

describe("docs status", () => {
  it("is clean right after checkout", async () => {
    const { env } = await setup();
    const r = await env.rumik(["docs", "status", "docs"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("docs: 2 clean, 0 modified, 0 new, 0 deleted, 0 invalid.\n");
    expect(env.server.callsTo("docs.update")).toHaveLength(0);
  });

  it("classifies modified, new, deleted and invalid files", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    rmSync(join(dir, SEARCH));
    write(dir, "notes.md", "# Notes\n\nA new idea.\n");
    mkdirSync(join(dir, "ideas"));
    write(dir, "ideas/bad.md", "# Bad\n\nok\n\n<div>raw</div>\n");
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.counts).toEqual({ clean: 0, modified: 1, new: 1, deleted: 1, invalid: 1 });
    const byPath = Object.fromEntries(r.json.files.map((f: { path: string }) => [f.path, f]));
    expect(byPath[LOGIN]).toMatchObject({ status: "modified", key: "DOC-3" });
    expect(byPath[SEARCH]).toMatchObject({ status: "deleted", key: "DOC-4" });
    expect(byPath["notes.md"]).toMatchObject({ status: "new" });
    expect(byPath["ideas/bad.md"]).toMatchObject({
      status: "invalid",
      line: 5,
      construct: "html",
      reason: expect.stringContaining("raw HTML at line 5"),
    });
    const text = await env.rumik(["docs", "status", "docs"]);
    expect(text.out).toContain("M ");
    expect(text.out).toContain("ideas/bad.md  raw HTML at line 5 (html) (line 5, html)");
  });

  it("names the frontmatter field of an invalid file", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("status: draft", "status: finished"));
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(r.json.files.find((f: { key?: string }) => f.key === "DOC-3")).toMatchObject({
      status: "invalid",
      construct: "frontmatter:status",
      line: expect.any(Number),
    });
  });

  it("ignores line-ending and trailing-newline differences", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, `${read(dir, LOGIN).replace(/\n/g, "\r\n")}\r\n\r\n`);
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(r.json.counts.clean).toBe(2);
  });

  it("trusts the manifest, not a hand-edited frontmatter key or id", async () => {
    const { env, dir } = await setup();
    write(
      dir,
      LOGIN,
      read(dir, LOGIN).replace("key: DOC-3", "key: DOC-4").replace("id: doc-3", "id: doc-4"),
    );
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    const file = r.json.files.find((f: { path: string }) => f.path === LOGIN);
    expect(file).toMatchObject({ status: "modified", key: "DOC-3", docId: "doc-3" });
  });

  it("never reads through a symbolic link", async () => {
    const { env, dir } = await setup();
    const outside = join(env.root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.md"), "# Secret\n");
    symlinkSync(join(outside, "secret.md"), join(dir, "linked.md"));
    symlinkSync(outside, join(dir, "linked-dir"));
    rmSync(join(dir, LOGIN));
    symlinkSync(join(outside, "secret.md"), join(dir, LOGIN));
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    const byPath = Object.fromEntries(r.json.files.map((f: { path: string }) => [f.path, f]));
    expect(byPath["linked.md"]).toMatchObject({ status: "invalid", construct: "symlink" });
    expect(byPath["linked-dir"]).toMatchObject({ status: "invalid", construct: "symlink" });
    expect(byPath[LOGIN]).toMatchObject({ status: "invalid", construct: "symlink" });
    expect(JSON.stringify(r.json)).not.toContain("Secret");
    const push = await env.rumik(["docs", "push", "docs", "--team", "CORE"]);
    expect(push.code).toBe(2);
    expect(env.server.callsTo("docs.create")).toHaveLength(0);
  });

  it("does not take the CLI's own folders or dot-folders for documents", async () => {
    const { env, dir } = await setup();
    mkdirSync(join(dir, ".git"));
    write(dir, ".git/readme.md", "# git\n");
    write(dir, ".hidden.md", "# hidden\n");
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(r.json.counts).toMatchObject({ clean: 2, new: 0, invalid: 0 });
  });

  it("needs a checkout folder", async () => {
    const env = makeEnv();
    mkdirSync(join(env.cwd, "plain"));
    const r = await env.rumik(["docs", "status", "plain"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("not a checkout");
    expect((await env.rumik(["docs", "status", "missing"])).code).toBe(2);
    expect((await env.rumik(["docs", "status"])).code).toBe(2);
  });
});

describe("docs push", () => {
  it("creates new files in the team and writes the document identity back", async () => {
    const { env, dir } = await setup();
    mkdirSync(join(dir, "ideas"));
    write(
      dir,
      "ideas/search.md",
      "---\ntitle: Search ideas\ntags: [ux]\n---\n\n# Ideas\n\nFaster.\n",
    );
    const r = await env.rumik(["docs", "push", "docs", "--team", "CORE", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results).toEqual([
      expect.objectContaining({
        path: "ideas/search.md",
        action: "created",
        key: "DOC-5",
        draft: false,
      }),
    ]);
    const create = env.server.callsTo("docs.create")[0]!.body;
    expect(create).toMatchObject({ title: "Search ideas", teamKey: "CORE", tags: ["ux"] });
    expect(create.docId).toMatch(/^[0-9a-f-]{36}$/);
    const file = read(dir, "ideas/search.md");
    expect(file).toContain("key: DOC-5");
    expect(manifest(dir).docs.find((d: { key: string }) => d.key === "DOC-5")).toMatchObject({
      path: "ideas/search.md",
      baseBodyRev: 1,
    });
    const status = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(status.json.counts).toMatchObject({ clean: 3, new: 0 });
  });

  it("creates a private draft when the key lacks the publish scope", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const { env, dir } = await setup({ server });
    write(dir, "draft.md", "# Draft\n\nMaybe.\n");
    const r = await env.rumik(["docs", "push", "docs", "--team", "CORE"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("a private draft");
    expect(r.out).toContain("rumik docs publish DOC-5 --team CORE");
    expect(manifest(dir).docs.find((d: { key: string }) => d.key === "DOC-5").scopeKey).toBe(
      "user:member-ana",
    );
  });

  it("uses the checkout's team for new files, and needs one otherwise", async () => {
    const env = makeEnv();
    await env.rumik(["docs", "checkout", "docs", "--team", "CORE"]);
    const dir = join(env.cwd, "docs");
    write(dir, "a.md", "# A\n");
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    expect(env.server.callsTo("docs.create")[0]!.body.teamKey).toBe("CORE");

    const bare = makeEnv();
    await bare.rumik(["docs", "checkout", "docs"]);
    write(join(bare.cwd, "docs"), "a.md", "# A\n");
    const r = await bare.rumik(["docs", "push", "docs"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--team");
    expect(bare.server.callsTo("docs.create")).toHaveLength(0);
  });

  it("ignores the frontmatter id and key of a new file", async () => {
    const { env, dir } = await setup();
    write(dir, "copy.md", read(dir, LOGIN).replace('title: "Login design"', 'title: "Login copy"'));
    const r = await env.rumik(["docs", "push", "docs", "--team", "CORE", "--json"]);
    expect(r.json.results[0]).toMatchObject({ action: "created", key: "DOC-5" });
    expect(r.json.results[0].note).toContain("ignored");
    expect(env.server.docs.get("DOC-3")!.doc.title).toBe("Login design");
  });

  it("sends a clean edit with the base revision and the base text", async () => {
    const { env, server, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results).toEqual([
      expect.objectContaining({ path: LOGIN, action: "updated", key: "DOC-3", bodyRev: 2 }),
    ]);
    const body = updates(env)[0]!.body;
    expect(body.key).toBe("DOC-3");
    expect(body.body.baseBodyRev).toBe(1);
    expect(JSON.stringify(body.body.baseContent)).toContain("Use OAuth.");
    expect(JSON.stringify(body.body.content)).toContain("Use passkeys.");
    expect(JSON.stringify(server.docs.get("DOC-3")!.content)).toContain("Use passkeys.");
    expect(manifest(dir).docs[0].baseBodyRev).toBe(2);
    expect(read(dir, ".rumik-base/DOC-3.md")).toContain("Use passkeys.");
    expect((await env.rumik(["docs", "status", "docs", "--json"])).json.counts.clean).toBe(2);
  });

  it("sends a title or tag edit as a patch and leaves the body alone", async () => {
    const { env, server, dir } = await setup();
    write(
      dir,
      LOGIN,
      read(dir, LOGIN)
        .replace('title: "Login design"', 'title: "Sign-in design"')
        .replace("---\n\n", "tags: [auth]\n---\n\n"),
    );
    const r = await env.rumik(["docs", "push", "docs"]);
    expect(r.code).toBe(0);
    const body = updates(env)[0]!.body;
    expect(body.patch).toEqual({ title: "Sign-in design", tags: ["auth"] });
    expect(body.body).toBeUndefined();
    expect(server.docs.get("DOC-3")!.doc.title).toBe("Sign-in design");
  });

  it("applies a repeated title change A -> B -> A -> B without swallowing the third push", async () => {
    const { env, server, dir } = await setup();
    expect(manifest(dir).docs[0].docRev).toBe(1);

    write(dir, LOGIN, read(dir, LOGIN).replace('title: "Login design"', 'title: "Auth design"'));
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    expect(server.docs.get("DOC-3")!.doc.title).toBe("Auth design");
    expect(manifest(dir).docs[0].docRev).toBe(2);

    write(dir, LOGIN, read(dir, LOGIN).replace('title: "Auth design"', 'title: "Login design"'));
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    expect(server.docs.get("DOC-3")!.doc.title).toBe("Login design");
    expect(manifest(dir).docs[0].docRev).toBe(3);

    write(dir, LOGIN, read(dir, LOGIN).replace('title: "Login design"', 'title: "Auth design"'));
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    expect(server.docs.get("DOC-3")!.doc.title).toBe("Auth design");
    expect(manifest(dir).docs[0].docRev).toBe(4);
    expect(server.docs.get("DOC-3")!.bodyRev).toBe(1);

    const opIds = updates(env).map((call) => call.body.operationId);
    expect(opIds).toHaveLength(3);
    expect(new Set(opIds).size).toBe(3);
  });

  it("works with an older manifest that has no docRev and replays an interrupted push", async () => {
    const { env, server, dir } = await setup();
    const oldManifest = manifest(dir);
    for (const entry of oldManifest.docs) delete entry.docRev;
    write(dir, ".rumik-checkout.json", JSON.stringify(oldManifest, null, 2));
    const savedBase = read(dir, ".rumik-base/DOC-3.md");

    write(dir, LOGIN, savedBase.replace("Use OAuth.", "Use passkeys."));
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    const first = updates(env)[0]!.body;
    expect(manifest(dir).docs[0].docRev).toBe(2);

    write(dir, ".rumik-checkout.json", JSON.stringify(oldManifest, null, 2));
    write(dir, ".rumik-base/DOC-3.md", savedBase);
    write(dir, LOGIN, savedBase.replace("Use OAuth.", "Use passkeys."));
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(0);
    const retry = updates(env)[1]!.body;
    expect(retry.operationId).toBe(first.operationId);
    expect(retry.body.operationId).toBe(first.body.operationId);
    expect(server.docs.get("DOC-3")!.bodyRev).toBe(2);
    expect(manifest(dir).docs[0].docRev).toBe(2);
  });

  it("keeps untouched documents unchanged on the first checkout after an upgrade and records docRev", async () => {
    const { env, dir } = await setup();
    const oldManifest = manifest(dir);
    for (const entry of oldManifest.docs) delete entry.docRev;
    write(dir, ".rumik-checkout.json", JSON.stringify(oldManifest, null, 2));
    const r = await env.rumik(["docs", "checkout", "docs", "--doc", "DOC-3", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results.map((result: { action: string }) => result.action)).toEqual([
      "unchanged",
    ]);
    const entry = manifest(dir).docs.find((doc: { key: string }) => doc.key === "DOC-3");
    expect(entry.docRev).toBe(1);
  });

  it("refreshes docRev on checkout when the remote rev moved without changing the body", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-3")!.doc.rev = 5;
    const r = await env.rumik(["docs", "checkout", "docs", "--doc", "DOC-3", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0].action).toBe("updated");
    expect(manifest(dir).docs[0].docRev).toBe(5);
  });

  it.each([-1, 1.5, "2"])("refuses a manifest whose docRev is %j", async (docRev) => {
    const { env, dir } = await setup();
    const m = manifest(dir);
    m.docs[0].docRev = docRev;
    write(dir, ".rumik-checkout.json", JSON.stringify(m));
    const r = await env.rumik(["docs", "status", "docs"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("docRev");
  });

  it("treats a formatting-only change as nothing to send", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("# Login\n\nUse", "# Login\n\n\n\nUse"));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.json.results[0].action).toBe("unchanged");
    expect(updates(env)).toHaveLength(0);
    expect((await env.rumik(["docs", "status", "docs", "--json"])).json.counts.clean).toBe(2);
  });

  it("pushes one document per request with the same operationId on a retry", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    write(dir, SEARCH, read(dir, SEARCH).replace("Ship it.", "Ship it today."));
    const saved = readFileSync(join(dir, ".rumik-checkout.json"), "utf8");
    const savedBase = read(dir, ".rumik-base/DOC-3.md");
    await env.rumik(["docs", "push", "docs"]);
    expect(updates(env)).toHaveLength(2);
    const first = updates(env)[0]!.body;
    // The run died before the manifest moved: the same file at the same base replays.
    write(dir, ".rumik-checkout.json", saved);
    write(dir, ".rumik-base/DOC-3.md", savedBase);
    write(dir, LOGIN, read(dir, LOGIN).replace("Use passkeys.", "Use passkeys.").replace(/^/, ""));
    const m = manifest(dir);
    expect(m.docs[0].baseBodyRev).toBe(1);
    write(dir, LOGIN, savedBase.replace("Use OAuth.", "Use passkeys."));
    await env.rumik(["docs", "push", "docs"]);
    const again = updates(env).find((c, i) => i >= 2 && c.body.key === "DOC-3")!.body;
    expect(again.operationId).toBe(first.operationId);
    expect(again.body.operationId).toBe(first.body.operationId);
    expect(env.server.docs.get("DOC-3")!.bodyRev).toBe(2);
  });

  it("changes nothing with --dry-run", async () => {
    const { env, server, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    write(dir, "new.md", "# New\n");
    rmSync(join(dir, SEARCH));
    const before = readFileSync(join(dir, ".rumik-checkout.json"), "utf8");
    const callsBefore = server.calls.length;
    const r = await env.rumik(["docs", "push", "docs", "--team", "CORE", "--dry-run", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.dryRun).toBe(true);
    expect(r.json.results.map((x: { action: string }) => x.action).sort()).toEqual([
      "would-create",
      "would-update",
    ]);
    expect(r.json.deleted).toEqual([SEARCH]);
    expect(server.calls.length).toBe(callsBefore);
    expect(readFileSync(join(dir, ".rumik-checkout.json"), "utf8")).toBe(before);
    expect(read(dir, ".rumik-base/DOC-3.md")).not.toContain("passkeys");
  });

  it("reports a deleted file and never deletes the document", async () => {
    const { env, server, dir } = await setup();
    rmSync(join(dir, SEARCH));
    const r = await env.rumik(["docs", "push", "docs"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 file(s) deleted locally");
    expect(server.docs.has("DOC-4")).toBe(true);
    expect(
      server.calls
        .map((c) => c.route)
        .filter((x) => x.startsWith("docs.") && x !== "docs.list" && x !== "docs.get"),
    ).toEqual([]);
  });

  it("skips an invalid file with its line and pushes the others", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use OAuth.\n\n<b>bold</b>"));
    write(dir, SEARCH, read(dir, SEARCH).replace("Ship it.", "Ship it today."));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(2);
    const byKey = Object.fromEntries(r.json.results.map((x: { key: string }) => [x.key, x]));
    expect(byKey["DOC-3"]).toMatchObject({
      action: "invalid",
      invalid: { construct: "html", line: expect.any(Number) },
    });
    expect(byKey["DOC-4"].action).toBe("updated");
    expect(updates(env)).toHaveLength(1);
  });

  it("merges a stale revision locally when the changes do not overlap", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.");
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0]).toMatchObject({ action: "merged", key: "DOC-4" });
    const stored = JSON.stringify(server.docs.get("DOC-4")!.content);
    expect(stored).toContain("Index everything first.");
    expect(stored).toContain("Ship it now.");
    expect(read(dir, SEARCH)).toContain("Ship it now.");
    expect(read(dir, SEARCH)).toContain("Index everything first.");
    expect(manifest(dir).docs[1].baseBodyRev).toBe(3);
    expect(existsSync(join(dir, ".rumik-conflicts"))).toBe(false);
  });

  it("reports an overlapping stale edit without overwriting anything, and still pushes the rest", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank by popularity.\n\nShip it.");
    const before = read(dir, SEARCH);
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(4);
    const byKey = Object.fromEntries(r.json.results.map((x: { key: string }) => [x.key, x]));
    expect(byKey["DOC-3"].action).toBe("updated");
    expect(byKey["DOC-4"].action).toBe("conflict");
    expect(byKey["DOC-4"].conflict).toMatchObject({
      key: "DOC-4",
      reason: "overlap",
      reportDir: ".rumik-conflicts/DOC-4",
      theirsBodyRev: 2,
    });
    expect(byKey["DOC-4"].conflict.hunks).toEqual([
      expect.objectContaining({
        reason: "modify-modify",
        base: "Rank later.",
        mine: "Rank by recency.",
        theirs: "Rank by popularity.",
      }),
    ]);
    // Nothing was overwritten, on either side.
    expect(read(dir, SEARCH)).toBe(before);
    expect(JSON.stringify(server.docs.get("DOC-4")!.content)).toContain("Rank by popularity.");
    expect(JSON.stringify(server.docs.get("DOC-4")!.content)).not.toContain("recency");
    // The report holds the three versions and a merge draft.
    const report = join(dir, ".rumik-conflicts/DOC-4");
    expect(readFileSync(join(report, "base.md"), "utf8")).toContain("Rank later.");
    expect(readFileSync(join(report, "mine.md"), "utf8")).toContain("Rank by recency.");
    expect(readFileSync(join(report, "theirs.md"), "utf8")).toContain("Rank by popularity.");
    const merge = readFileSync(join(report, "merge.md"), "utf8");
    expect(merge).toContain("<<<<<<< mine");
    expect(merge).toContain("||||||| base");
    expect(merge).toContain(">>>>>>> theirs");
    // The manifest moved only for the document that went up.
    const m = manifest(dir);
    expect(m.docs[0].baseBodyRev).toBe(2);
    expect(m.docs[1].baseBodyRev).toBe(1);
    expect(m.docs[1].conflict).toMatchObject({ theirsBodyRev: 2 });
    // The report is not a document, and the conflicted file says so.
    const status = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(status.json.counts).toMatchObject({ modified: 1, new: 0 });
    expect(status.json.files.find((f: { key?: string }) => f.key === "DOC-4").conflicted).toBe(
      true,
    );
    const text = await env.rumik(["docs", "push", "docs"]);
    expect(text.code).toBe(4);
    expect(text.out).toContain("CONFLICT");
    expect(text.out).toContain("hunk 0 (modify-modify)");
    expect(text.out).toContain("theirs:");
  });

  it("pushes a resolved conflict from the remote text it was reported against", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank by popularity.\n\nShip it.");
    expect((await env.rumik(["docs", "push", "docs"])).code).toBe(4);
    write(
      dir,
      SEARCH,
      read(dir, SEARCH).replace("Rank by recency.", "Rank by recency and popularity."),
    );
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0].action).toBe("updated");
    expect(JSON.stringify(server.docs.get("DOC-4")!.content)).toContain("recency and popularity");
    expect(existsSync(join(dir, ".rumik-conflicts/DOC-4"))).toBe(false);
    expect(manifest(dir).docs[1].conflict).toBeUndefined();
  });

  it("uploads an overlapping edit as a proposal with --on-conflict draft, and leaves the file alone", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank by popularity.\n\nShip it.");
    const before = read(dir, SEARCH);
    const r = await env.rumik(["docs", "push", "docs", "--on-conflict", "draft", "--json"]);
    expect(r.code).toBe(0);
    const [result] = r.json.results;
    expect(result).toMatchObject({ key: "DOC-4", action: "proposed" });
    expect(result.note).toContain("both changed it (overlap)");
    const ops = server.proposals.get(result.changesetId)!;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      opType: "update",
      targetKind: "doc",
      targetScopeKey: "team:team-core",
      baseRev: 1,
    });
    expect(JSON.stringify(JSON.parse(ops[0]!.patch.contentJson))).toContain("recency");
    expect(JSON.stringify(JSON.parse(ops[0]!.patch.baseContentJson))).toContain("Rank later.");
    // The document is untouched, no report is written and the file stays as it was.
    expect(JSON.stringify(server.docs.get("DOC-4")!.content)).not.toContain("recency");
    expect(existsSync(join(dir, ".rumik-conflicts"))).toBe(false);
    expect(read(dir, SEARCH)).toBe(before);
    // A retry replays into the same changeset instead of adding another operation.
    const again = await env.rumik(["docs", "push", "docs", "--on-conflict", "draft", "--json"]);
    expect(again.json.results[0].changesetId).toBe(result.changesetId);
    expect(server.proposals.get(result.changesetId)).toHaveLength(1);
  });

  it("proposes a body edit of a publish-mode document without being asked to", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-3")!.doc.editMode = "publish";
    write(
      dir,
      LOGIN,
      read(dir, LOGIN)
        .replace("Use OAuth.", "Use passkeys.")
        .replace("status: draft", "status: published"),
    );
    const before = read(dir, LOGIN);
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    const [result] = r.json.results;
    expect(result).toMatchObject({ key: "DOC-3", action: "proposed" });
    expect(result.note).toContain("needs a person to publish changes");
    const [sent] = server.proposals.get(result.changesetId)!;
    expect(sent!.patch).toMatchObject({ status: "published" });
    expect(sent!.patch.contentJson).toContain("passkeys");
    expect(JSON.stringify(server.docs.get("DOC-3")!.content)).not.toContain("passkeys");
    expect(read(dir, LOGIN)).toBe(before);
    const again = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(again.json.results[0].changesetId).toBe(result.changesetId);
    expect(server.proposals.get(result.changesetId)).toHaveLength(1);
  });

  it("proposes when publish mode is turned on between a stale write and its merged retry", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index early."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.");
    server.docs.get("DOC-4")!.doc.editMode = "publish";
    server.failOnce.set(
      "docs.update",
      new Response(
        JSON.stringify({ error: { code: "CONFLICT", message: "Stale.", data: { currentRev: 2 } } }),
        { status: 409 },
      ),
    );
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0]).toMatchObject({ key: "DOC-4", action: "proposed" });
    expect(server.proposals.size).toBe(1);
    expect(existsSync(join(dir, ".rumik-conflicts"))).toBe(false);
  });

  it("writes a publish-mode document's properties as usual", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-3")!.doc.editMode = "publish";
    write(dir, LOGIN, read(dir, LOGIN).replace("status: draft", "status: published"));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.json.results[0].action).toBe("updated");
    expect(server.proposals.size).toBe(0);
  });

  it("still merges a clean stale edit with --on-conflict draft", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index early."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.");
    const r = await env.rumik(["docs", "push", "docs", "--on-conflict", "draft", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0].action).toBe("merged");
    expect(server.proposals.size).toBe(0);
  });

  it("parks every body change as a proposal with --draft, writing nothing", async () => {
    const { env, server, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    const r = await env.rumik(["docs", "push", "docs", "--draft", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0]).toMatchObject({ key: "DOC-3", action: "proposed" });
    expect(updates(env)).toHaveLength(0);
    expect(server.proposals.size).toBe(1);
    const dry = await env.rumik(["docs", "push", "docs", "--draft", "--dry-run", "--json"]);
    expect(dry.json.results[0].note).toContain("as a proposal");
  });

  it("sends a metadata-only edit as a normal update even with --draft", async () => {
    const { env, server, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("status: draft", "status: published"));
    const r = await env.rumik(["docs", "push", "docs", "--draft", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0].action).not.toBe("proposed");
    expect(server.proposals.size).toBe(0);
    expect(updates(env)).toHaveLength(1);
  });

  it("refuses an unknown --on-conflict value", async () => {
    const { env } = await setup();
    const r = await env.rumik(["docs", "push", "docs", "--on-conflict", "force"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--on-conflict takes report or draft");
  });

  it("reports a MERGE_CONFLICT from a live editing session and keeps the others going", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-4")!.doc.live = true;
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank by popularity.\n\nShip it.");
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(4);
    const byKey = Object.fromEntries(r.json.results.map((x: { key: string }) => [x.key, x]));
    expect(byKey["DOC-3"].action).toBe("updated");
    expect(byKey["DOC-4"].action).toBe("conflict");
    expect(byKey["DOC-4"].conflict.reason).toBe("MERGE_CONFLICT");
    expect(byKey["DOC-4"].error).toMatchObject({ code: "CONFLICT", reason: "MERGE_CONFLICT" });
    expect(JSON.stringify(server.docs.get("DOC-4")!.content)).not.toContain("recency");
    expect(read(dir, SEARCH)).toContain("Rank by recency.");
  });

  it("suggests a status command that accepts a folder named like a flag", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-4")!.doc.live = true;
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank by popularity.\n\nShip it.");
    renameSync(dir, join(env.cwd, "-docs"));
    const push = await env.rumik(["docs", "push", "--json", "--", "-docs"]);
    const row = push.json.results.find((x: { key: string }) => x.key === "DOC-4");
    expect(row.next).toBe("rumik docs status './-docs'");
    expect((await env.rumik(["docs", "status", "./-docs"])).code).toBe(0);
  });

  it("lets the server merge into a live session and refreshes the file", async () => {
    const { env, server, dir } = await setup();
    server.docs.get("DOC-4")!.doc.live = true;
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
    server.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.");
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0]).toMatchObject({
      action: "merged",
      note: expect.stringContaining("live"),
    });
    expect(read(dir, SEARCH)).toContain("Ship it now.");
    expect(read(dir, SEARCH)).toContain("Index everything first.");
  });

  const searchBase = (dir: string) => read(dir, ".rumik-base/DOC-4.md");
  const SESSION = "# Search\n\nIndex first.\n\nRank later.\n\nShip it now.";

  it("keeps both sides on disk while the live session is not materialized, push after push", async () => {
    const { env, server, dir } = await setup();
    server.typeLive("DOC-4", SESSION);
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.results[0].action).toBe("merged");
    expect(r.json.results[0]).not.toHaveProperty("bodyRev");
    for (const text of [read(dir, SEARCH), searchBase(dir)]) {
      expect(text).toContain("Index everything first.");
      expect(text).toContain("Ship it now.");
    }
    // The same block again, before anything materialized.
    write(dir, SEARCH, read(dir, SEARCH).replace("Index everything first.", "Index it all first."));
    const again = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(again.code).toBe(0);
    expect(again.json.results[0].action).toBe("merged");
    expect(read(dir, SEARCH)).toContain("Index it all first.");
    expect(read(dir, SEARCH)).toContain("Ship it now.");
  });

  it.each([
    ["at the base revision", false],
    ["past the base revision", true],
  ])(
    "keeps the merged body through a metadata-only push while the session's stored body is %s",
    async (_name, movedOn) => {
      const { env, server, dir } = await setup();
      if (movedOn) {
        server.editDoc("DOC-4", SESSION);
        server.docs.get("DOC-4")!.doc.live = true;
      } else server.typeLive("DOC-4", SESSION);
      write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
      expect((await env.rumik(["docs", "push", "docs", "--json"])).code).toBe(0);
      const baseRev = manifest(dir).docs[1].baseBodyRev;
      write(dir, SEARCH, read(dir, SEARCH).replace("Search design", "Search plan"));
      const r = await env.rumik(["docs", "push", "docs", "--json"]);
      expect(r.code).toBe(0);
      expect(r.json.results[0].action).toBe("updated");
      for (const text of [read(dir, SEARCH), searchBase(dir)]) {
        expect(text).toContain("Search plan");
        expect(text).toContain("Index everything first.");
        expect(text).toContain("Ship it now.");
      }
      expect(r.json.results[0]).not.toHaveProperty("bodyRev");
      expect(manifest(dir).docs[1].baseBodyRev).toBe(baseRev);
      const status = await env.rumik(["docs", "status", "docs", "--json"]);
      expect(status.json.counts).toMatchObject({ clean: 2, modified: 0 });
    },
  );

  it("writes the returned merged text when a stale revision is merged into a session", async () => {
    const { env, server, dir } = await setup();
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
    // The revision moved, and people started editing live before the CLI sent its local merge.
    server.editDoc("DOC-4", SESSION);
    server.docs.get("DOC-4")!.doc.live = true;
    server.failOnce.set(
      "docs.update",
      new Response(
        JSON.stringify({ error: { code: "CONFLICT", message: "Stale.", data: { currentRev: 2 } } }),
        { status: 409 },
      ),
    );
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(updates(env)).toHaveLength(2);
    expect(r.json.results[0].action).toBe("merged");
    expect(r.json.results[0]).not.toHaveProperty("bodyRev");
    for (const text of [read(dir, SEARCH), searchBase(dir)]) {
      expect(text).toContain("Index everything first.");
      expect(text).toContain("Ship it now.");
    }
  });

  it("keeps what was typed after a live merge when the next push follows the session", async () => {
    const { env, server, dir } = await setup();
    server.typeLive("DOC-4", "# Search\n\nIndex first.\n\nRank later.\n\nShip it.");
    // Someone types on, and the session materializes, before the CLI reads the document again.
    server.afterLiveMerge = (key) => {
      server.typeLive(
        key,
        "# Search\n\nIndex everything first.\n\nRank later.\n\nShip it.\n\nLate note.",
      );
      server.materialize(key);
      server.docs.get(key)!.doc.live = false;
    };
    write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
    expect((await env.rumik(["docs", "push", "docs", "--json"])).code).toBe(0);
    write(dir, SEARCH, read(dir, SEARCH).replace("Rank later.", "Rank by recency."));
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(0);
    const stored = JSON.stringify(server.docs.get("DOC-4")!.content);
    expect(stored).toContain("Rank by recency.");
    expect(stored).toContain("Late note.");
  });

  it.each([
    ["on the first send", false],
    ["after a local merge", true],
  ])(
    "leaves the file and base alone when an older server returns no merged text %s",
    async (_path, stale) => {
      const { env, server, dir } = await setup();
      server.omitMergedContent = true;
      write(dir, SEARCH, read(dir, SEARCH).replace("Index first.", "Index everything first."));
      if (stale) {
        server.editDoc("DOC-4", SESSION);
        server.docs.get("DOC-4")!.doc.live = true;
        server.failOnce.set(
          "docs.update",
          new Response(JSON.stringify({ error: { code: "CONFLICT", message: "Stale." } }), {
            status: 409,
          }),
        );
      } else server.typeLive("DOC-4", SESSION);
      const before = { file: read(dir, SEARCH), base: searchBase(dir), manifest: manifest(dir) };
      const r = await env.rumik(["docs", "push", "docs", "--json"]);
      expect(r.code).toBe(0);
      expect(r.json.results[0]).toMatchObject({
        action: "merged",
        note: expect.stringContaining("left as it is"),
      });
      expect(read(dir, SEARCH)).toBe(before.file);
      expect(searchBase(dir)).toBe(before.base);
      expect(manifest(dir)).toEqual(before.manifest);
    },
  );

  it("keeps going when one file is refused, and exits with that code", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    write(dir, SEARCH, read(dir, SEARCH).replace("Ship it.", "Ship it today."));
    env.server.failOnce.set(
      "docs.update",
      new Response(
        JSON.stringify({
          error: { code: "FORBIDDEN", message: "No edit access.", reason: "access" },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    );
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.results.map((x: { action: string }) => x.action)).toEqual(["failed", "updated"]);
    expect(r.json.results[0].error.code).toBe("FORBIDDEN");
    expect(manifest(dir).docs[0].baseBodyRev).toBe(1);
    expect(manifest(dir).docs[1].baseBodyRev).toBe(2);
  });

  it("stops at an authentication failure and says what was not attempted", async () => {
    const { env, dir } = await setup();
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    write(dir, SEARCH, read(dir, SEARCH).replace("Ship it.", "Ship it today."));
    env.server.failOnce.set(
      "docs.update",
      new Response(
        JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Key revoked." } }),
        {
          status: 401,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.results.map((x: { action: string }) => x.action)).toEqual(["failed", "skipped"]);
    expect(updates(env)).toHaveLength(1);
  });

  it("is listed in the help and the guide", async () => {
    const env = makeEnv();
    const help = await env.rumik(["docs", "--help"]);
    for (const word of ["docs checkout", "docs status", "docs push"])
      expect(help.out).toContain(word);
    const guide = await env.rumik(["guide"]);
    expect(guide.out).toContain("docs checkout");
    expect(guide.out).toContain("docs push");
  });
});

describe("docs checkout workspace", () => {
  const URL_A = "https://server-a.example";
  const URL_B = "https://server-b.example";
  const KEY_A = KEY;
  const KEY_B = `rmk_${"b".repeat(43)}`;

  const configFile = (home: string) => join(home, ".config", "rumik", "config.json");

  function writeProfiles(
    env: Env,
    profiles: Record<string, unknown>,
    defaultProfile?: string,
  ): void {
    mkdirSync(join(env.home, ".config", "rumik"), { recursive: true, mode: 0o700 });
    writeFileSync(
      configFile(env.home),
      `${JSON.stringify(
        { ...(defaultProfile === undefined ? {} : { default: defaultProfile }), profiles },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  }

  function writeLink(env: Env): void {
    mkdirSync(join(env.cwd, ".git"), { recursive: true });
    writeFileSync(
      join(env.cwd, "rumik.json"),
      `${JSON.stringify({ workspace: "server-a", workspaceId: "ws-a", team: "CORE" })}\n`,
    );
  }

  const PROFILES = {
    a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
    b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
  };

  function twoServers(options: { link?: boolean; defaultProfile?: string | null } = {}) {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE", "TEAM1"],
    });
    serverA.validKeys = new Set([KEY_A]);
    serverB.validKeys = new Set([KEY_B]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    const defaultProfile = options.defaultProfile === undefined ? "a" : options.defaultProfile;
    writeProfiles(env, PROFILES, defaultProfile ?? undefined);
    if (options.link === true) writeLink(env);
    return { env, serverA, serverB, dir: join(env.cwd, "docs") };
  }

  const reset = (...servers: FakeServer[]): void => {
    for (const server of servers) server.calls.length = 0;
  };

  function stripWorkspaceId(dir: string): void {
    const value = manifest(dir);
    delete value.workspaceId;
    write(dir, ".rumik-checkout.json", `${JSON.stringify(value, null, 2)}\n`);
  }

  function snapshot(root: string, prefix = ""): Record<string, string> {
    const files: Record<string, string> = {};
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) Object.assign(files, snapshot(root, rel));
      else files[rel] = readFileSync(join(root, rel), "utf8");
    }
    return files;
  }

  it("acceptance 7: a checkout of B pushes and refreshes on B whatever the default profile is", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    serverB.addDoc({ title: "Search design", markdown: "# Search\n\nIndex.\n\nRank later." });
    const created = await env.rumik([
      "docs",
      "checkout",
      "docs",
      "--workspace",
      "server-b",
      "--json",
    ]);
    expect(created.code).toBe(0);
    expect(manifest(dir).workspaceId).toBe("ws-b");
    reset(serverA, serverB);

    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    const pushed = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(pushed.code).toBe(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
    reset(serverA, serverB);

    serverB.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.");
    const refreshed = await env.rumik(["docs", "checkout", "docs", "--json"]);
    expect(refreshed.code).toBe(0);
    expect(serverB.callsTo("docs.list")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
    expect(read(dir, SEARCH)).toContain("Index first.");
  });

  it("acceptance 7: in a repository linked to A, a checkout of B stops unless --workspace server-b is given", async () => {
    const { env, serverA, serverB, dir } = twoServers({ link: true });
    serverB.addDoc({ title: "Search design", markdown: "# Search\n\nIndex.\n\nRank later." });
    const created = await env.rumik([
      "docs",
      "checkout",
      "docs",
      "--workspace",
      "server-b",
      "--json",
    ]);
    expect(created.code).toBe(0);
    expect(manifest(dir).workspaceId).toBe("ws-b");
    reset(serverA, serverB);

    const push = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(push.code).toBe(3);
    expect(push.json.error.reason).toBe("checkout_workspace");
    expect(push.json.error.hint).toEqual(expect.any(String));
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);

    const refresh = await env.rumik(["docs", "checkout", "docs", "--json"]);
    expect(refresh.code).toBe(3);
    expect(refresh.json.error.reason).toBe("checkout_workspace");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);

    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    const allowedPush = await env.rumik([
      "docs",
      "push",
      "docs",
      "--workspace",
      "server-b",
      "--json",
    ]);
    expect(allowedPush.code).toBe(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
    reset(serverA, serverB);

    serverB.editDoc("DOC-4", "# Search\n\nIndex first.\n\nRank later.");
    const allowedRefresh = await env.rumik([
      "docs",
      "checkout",
      "docs",
      "--workspace",
      "server-b",
      "--json",
    ]);
    expect(allowedRefresh.code).toBe(0);
    expect(serverB.callsTo("docs.list")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
  });

  it("acceptance 7: docs status stays local with no keys and no network", async () => {
    const { env, serverA, serverB } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a"]);
    rmSync(join(env.home, ".config"), { recursive: true, force: true });
    env.env.RUMIK_URL = "http://127.0.0.1:1";
    env.env.RUMIK_API_KEY = `rmk_${"z".repeat(43)}`;
    reset(serverA, serverB);
    const r = await env.rumik(["docs", "status", "docs", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.counts.clean).toBe(1);
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("new and empty checkouts save the workspace id", async () => {
    const { env, serverA, dir } = twoServers();
    serverA.docs.clear();
    const r = await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a", "--json"]);
    expect(r.code).toBe(0);
    expect(manifest(dir).workspaceId).toBe("ws-a");
    expect(manifest(dir).docs).toEqual([]);
  });

  it("names the workspace id a checkout folder needs when no stored profile matches", async () => {
    const { env, serverA, serverB } = twoServers();
    expect((await env.rumik(["docs", "checkout", "docs", "--workspace", "server-b"])).code).toBe(0);
    writeProfiles(env, { a: PROFILES.a }, "a");
    reset(serverA, serverB);
    const r = await env.rumik(["docs", "push", "docs", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.error.message).toContain("ws-b");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("old checkout of A pushed with --workspace server-b stops with checkout_workspace and B receives no write", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a"]);
    stripWorkspaceId(dir);
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    serverB.docs.get("DOC-3")!.doc.id = "doc-b-3";
    const before = snapshot(dir);
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--workspace", "server-b", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.error.reason).toBe("checkout_workspace");
    expect(r.json.error.hint).toEqual(expect.any(String));
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(0);
    expect(serverB.callsTo("docs.create")).toHaveLength(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it("old checkout refreshed with docs checkout against B changes no file and no manifest", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a"]);
    stripWorkspaceId(dir);
    serverB.docs.get("DOC-3")!.doc.id = "doc-b-3";
    serverB.editDoc("DOC-3", "# Login on B\n\nUse B.");
    const before = snapshot(dir);
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "checkout", "docs", "--workspace", "server-b", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.error.reason).toBe("checkout_workspace");
    expect(snapshot(dir)).toEqual(before);
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(0);
  });

  it("old checkout checks with --dry-run, refuses the wrong server and saves nothing", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a"]);
    stripWorkspaceId(dir);
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    serverB.docs.get("DOC-3")!.doc.id = "doc-b-3";
    const before = read(dir, ".rumik-checkout.json");
    reset(serverA, serverB);

    const wrong = await env.rumik([
      "docs",
      "push",
      "docs",
      "--workspace",
      "server-b",
      "--dry-run",
      "--json",
    ]);
    expect(wrong.code).toBe(3);
    expect(wrong.json.error.reason).toBe("checkout_workspace");
    expect(serverB.callsTo("docs.update")).toHaveLength(0);
    expect(read(dir, ".rumik-checkout.json")).toBe(before);

    const right = await env.rumik([
      "docs",
      "push",
      "docs",
      "--workspace",
      "server-a",
      "--dry-run",
      "--json",
    ]);
    expect(right.code).toBe(0);
    expect(right.json.results[0].action).toBe("would-update");
    expect(manifest(dir).workspaceId).toBeUndefined();
    expect(read(dir, ".rumik-checkout.json")).toBe(before);
    expect(serverA.callsTo("docs.update")).toHaveLength(0);
  });

  it("old checkout on the right server trusts the second document when the first was deleted and saves the id", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    serverA.addDoc({ title: "Search design", markdown: "# Search\n\nIndex." });
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-a"]);
    stripWorkspaceId(dir);
    expect(manifest(dir).docs.map((entry: { key: string }) => entry.key)).toEqual([
      "DOC-3",
      "DOC-4",
    ]);
    serverA.docs.delete("DOC-3");
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--workspace", "server-a", "--json"]);
    expect(r.code).toBe(0);
    expect(serverA.calls.filter((call) => call.route === "docs.get")).toHaveLength(2);
    expect(manifest(dir).workspaceId).toBe("ws-a");
    expect(serverB.calls).toHaveLength(0);
  });

  it("docs push --team TEAM1 with new files stops with team_elsewhere before any modified file is sent", async () => {
    const { env, serverA, serverB, dir } = twoServers({ link: true });
    await env.rumik(["docs", "checkout", "docs", "--team", "CORE", "--json"]);
    expect(manifest(dir).workspaceId).toBe("ws-a");
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    write(dir, "new.md", "# New\n");
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--team", "TEAM1", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("team_elsewhere");
    expect(r.json.error.candidates).toEqual([{ workspace: "server-b", teams: ["TEAM1"] }]);
    expect(serverA.callsTo("docs.update")).toHaveLength(0);
    expect(serverA.callsTo("docs.create")).toHaveLength(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(0);
    expect(serverB.callsTo("docs.create")).toHaveLength(0);
  });

  it("refuses --workspace when the resolved workspace is not the checkout's workspace", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "shared", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "shared", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    serverB.validKeys = new Set([KEY_B]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    writeProfiles(
      env,
      {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "shared" },
        b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "shared" },
      },
      "b",
    );
    expect((await env.rumik(["docs", "checkout", "docs", "--workspace", "ws-b"])).code).toBe(0);
    const dir = join(env.cwd, "docs");
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    const before = snapshot(dir);
    reset(serverA, serverB);

    const r = await env.rumik([
      "docs",
      "push",
      "docs",
      "--workspace",
      "shared",
      "--profile",
      "a",
      "--json",
    ]);
    expect(r.code).toBe(3);
    expect(r.json.error.reason).toBe("checkout_workspace");
    expect(serverA.callsTo("docs.update")).toHaveLength(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it("accepts the checkout's slug with an environment-only key", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-b"]);
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    rmSync(join(env.home, ".config"), { recursive: true, force: true });
    env.env.RUMIK_URL = URL_B;
    env.env.RUMIK_API_KEY = KEY_B;
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--workspace", "server-b", "--json"]);
    expect(r.code).toBe(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
  });

  it("accepts the checkout's slug with an unverified config", async () => {
    const { env, serverA, serverB, dir } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-b"]);
    write(dir, LOGIN, read(dir, LOGIN).replace("Use OAuth.", "Use passkeys."));
    writeProfiles(env, { b: { url: URL_B, apiKey: KEY_B } }, "b");
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--workspace", "server-b", "--json"]);
    expect(r.code).toBe(0);
    expect(serverB.callsTo("docs.update")).toHaveLength(1);
    expect(serverA.calls).toHaveLength(0);
  });

  it("uses the checkout as destination when --team has no value", async () => {
    const { env, serverA, serverB } = twoServers();
    await env.rumik(["docs", "checkout", "docs", "--workspace", "server-b"]);
    reset(serverA, serverB);

    const r = await env.rumik(["docs", "push", "docs", "--team", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.field).toBe("team");
    expect(r.json.error.options).toContain("TEAM1");
    expect(serverB.calls.length).toBeGreaterThan(0);
    expect(serverA.calls).toHaveLength(0);
  });
});
