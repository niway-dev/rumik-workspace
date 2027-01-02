import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv } from "./harness";

describe("docs list and get", () => {
  it("lists documents, optionally for a team", async () => {
    const env = makeEnv();
    const r = await env.rumik(["docs", "list", "--team", "CORE"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("DOC-3");
    expect(r.out).toContain("Login design");
    const json = await env.rumik(["docs", "list", "--json"]);
    expect(json.json.docs).toHaveLength(1);
    expect(json.json.nextCursor).toBeNull();
    const bad = await env.rumik(["docs", "list", "--team", "NOPE"]);
    expect(bad.code).toBe(2);
  });

  it("gets a document as Markdown, metadata or JSON", async () => {
    const env = makeEnv();
    const md = await env.rumik(["docs", "get", "DOC-3", "--md"]);
    expect(md.out).toContain("# Login");
    expect(md.out).toContain("Use OAuth.");
    const full = await env.rumik(["docs", "get", "doc-3"]);
    expect(full.out).toContain("DOC-3  Login design");
    expect(full.out).toContain("body rev 1");
    const json = await env.rumik(["docs", "get", "DOC-3", "--json"]);
    expect(json.json.markdown).toContain("Use OAuth.");
    expect(json.json.bodyRev).toBe(1);
    expect((await env.rumik(["docs", "get", "DOC-3", "--md", "--json"])).code).toBe(2);
    expect((await env.rumik(["docs", "get", "DOC-99"])).code).toBe(1);
    expect((await env.rumik(["docs", "get", "CORE-11"])).code).toBe(2);
  });
});

describe("publish mode", () => {
  it("is shown by docs list and docs get, and only for documents that have it", async () => {
    const env = makeEnv();
    for (const args of [["list"], ["get", "DOC-3"]]) {
      expect((await env.rumik(["docs", ...args])).out).not.toContain("publish mode");
    }
    env.server.docs.get("DOC-3")!.doc.editMode = "publish";
    for (const args of [["list"], ["get", "DOC-3"]]) {
      expect((await env.rumik(["docs", ...args])).out).toContain("publish mode");
    }
    const json = await env.rumik(["docs", "list", "--json"]);
    expect(json.json.docs[0].editMode).toBe("publish");
  });
});

describe("docs create", () => {
  it("creates from a file, strips frontmatter and uses its title", async () => {
    const env = makeEnv();
    writeFileSync(
      join(env.cwd, "design.md"),
      "---\ntitle: Search design\n---\n\n# Search\n\nIndex first.\n",
    );
    const r = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--file",
      "design.md",
      "--tags",
      "design,search",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ key: "DOC-4", draft: false });
    const sent = env.server.callsTo("docs.create")[0]!.body;
    expect(sent).toMatchObject({
      title: "Search design",
      teamKey: "CORE",
      tags: ["design", "search"],
    });
    const md = await env.rumik(["docs", "get", "DOC-4", "--md"]);
    expect(md.out).toContain("Index first.");
    expect(md.out).not.toContain("title:");
  });

  it("--spec-for links the document as the issue's spec", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "d.md"), "Body.\n");
    const r = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "Spec",
      "--file",
      "d.md",
      "--spec-for",
      "CORE-11",
      "--json",
    ]);
    expect(r.json).toMatchObject({ key: "DOC-4", specFor: "CORE-11", specLinked: true });
    expect(env.server.callsTo("issues.update")[0]!.body).toMatchObject({
      key: "CORE-11",
      patch: { specDocKey: "DOC-4" },
    });
    expect(env.server.issues.get("CORE-11")!.issue.specDocId).toBe("doc-4");
    const got = await env.rumik(["issues", "get", "CORE-11"]);
    expect(got.out).toContain("\nspec doc: DOC-4\n");
    const human = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "Spec 2",
      "--spec-for",
      "CORE-11",
    ]);
    expect(human.out).toContain("linked as the spec of CORE-11");
  });

  it("a private draft is not linked and says how to finish", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    const r = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "Spec",
      "--spec-for",
      "CORE-11",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ draft: true, specLinked: false });
    expect(r.err).toContain("rumik docs publish DOC-4 --team CORE");
    expect(server.callsTo("issues.update")).toHaveLength(0);
  });

  it("needs a title and a team", async () => {
    const env = makeEnv();
    const noTitle = await env.rumik(["docs", "create", "--team", "CORE"]);
    expect(noTitle.code).toBe(2);
    expect(noTitle.err).toContain("--title");
    const noTeam = await env.rumik(["docs", "create", "--title", "T"]);
    expect(noTeam.code).toBe(2);
    expect(noTeam.err).toContain("CORE");
  });

  it("refuses Markdown outside the editor's dialect with a line number", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "bad.md"), "Fine.\n\n<script>x</script>\n");
    const r = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--file",
      "bad.md",
    ]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/line 3/i);
    expect(env.server.callsTo("docs.create")).toHaveLength(0);
  });

  it("keeps the doc when linking fails and says how to retry", async () => {
    const env = makeEnv();
    const r = await env.rumik([
      "docs",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--spec-for",
      "CORE-999",
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("was created, but linking");
    expect(r.err).toContain("rumik issues update CORE-999 --spec DOC-4");
  });
});

describe("docs update and publish", () => {
  it("updates the title and replaces the body against the current revision", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "new.md"), "# Login v2\n\nPasskeys.\n");
    const r = await env.rumik([
      "docs",
      "update",
      "DOC-3",
      "--title",
      "Login v2",
      "--file",
      "new.md",
      "--json",
    ]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ key: "DOC-3", bodyRev: 2 });
    expect(r.err).toContain("No --base-rev");
    const sent = env.server.callsTo("docs.update")[0]!.body;
    expect(sent.patch).toEqual({ title: "Login v2" });
    expect(sent.body.baseBodyRev).toBe(1);
    const md = await env.rumik(["docs", "get", "DOC-3", "--md"]);
    expect(md.out).toContain("Passkeys.");
  });

  it("a stale --base-rev is a conflict (exit 4)", async () => {
    const env = makeEnv();
    writeFileSync(join(env.cwd, "new.md"), "x\n");
    const r = await env.rumik(["docs", "update", "DOC-3", "--file", "new.md", "--base-rev", "0"]);
    expect(r.code).toBe(4);
    expect(r.err).toContain("current revision 1");
  });

  it("needs something to change", async () => {
    const env = makeEnv();
    const r = await env.rumik(["docs", "update", "DOC-3"]);
    expect(r.code).toBe(2);
  });

  it("publishes a draft into a team and needs --team and the publish scope", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    await env.rumik(["docs", "create", "--team", "CORE", "--title", "Draft"]);
    expect((await env.rumik(["docs", "publish", "DOC-4", "--team", "CORE"])).code).toBe(3);
    server.scopes.push("publish");
    const r = await env.rumik(["docs", "publish", "DOC-4", "--team", "core", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.key).toBe("DOC-4");
    expect(server.callsTo("docs.publish")[1]!.body.teamKey).toBe("CORE");
    const missing = await env.rumik(["docs", "publish", "DOC-4"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("--team");
  });
});
