import { describe, expect, it } from "vitest";
import { TOOLS } from "../src/tools";
import { DOC, connect, fail } from "./harness";

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

describe("the tool list", () => {
  it("offers ten task-shaped tools with unique rumik_ names", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
    expect(tools).toHaveLength(10);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^rumik_[a-z_]+$/);
      expect(tool.description?.length ?? 0).toBeGreaterThan(30);
    }
  });

  it("marks the reading tools read-only", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    expect(readOnly.sort()).toEqual(
      [
        "rumik_context",
        "rumik_doc_get",
        "rumik_issue_activity",
        "rumik_issue_get",
        "rumik_issues_list",
      ].sort(),
    );
  });

  it("explains the ordering and the text filter accurately", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const list = tools.find((tool) => tool.name === "rumik_issues_list")!;
    expect(list.description).toContain("sort-key order");
    expect(list.description).not.toContain("newest first");
    const text = (list.inputSchema.properties as Record<string, { description?: string }>).text;
    expect(text?.description).toContain("title");
    expect(text?.description).toContain("key");
    expect(text?.description).not.toContain("description");
  });

  it("sends Rumik-Client: mcp on every call", async () => {
    const m = await connect();
    await m.call("rumik_context");
    expect(m.calls.length).toBeGreaterThan(0);
    for (const call of m.calls) expect(call.headers["rumik-client"]).toBe("mcp");
  });
});

describe("reading", () => {
  it("prints the context with the names an agent can use", async () => {
    const m = await connect();
    const r = await m.call("rumik_context");
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Teams: CORE (Core)");
    expect(r.text).toContain("In Progress (started)");
    expect(r.text).toContain("Labels: Bug");
  });

  it("lists issues with status names and a next cursor", async () => {
    const m = await connect();
    const r = await m.call("rumik_issues_list", { teamKey: "core", statusCategory: "started" });
    expect(r.text).toContain("**CORE-11** Fix login (Backlog, priority high)");
    expect(r.text).toContain("cursor `c2`");
    expect(m.callsTo("issues.list")[0]!.body).toMatchObject({
      teamKey: "CORE",
      statusCategory: "started",
    });
  });

  it("reads an issue with its Markdown description, comments and the revision a write needs", async () => {
    const m = await connect();
    const r = await m.call("rumik_issue_get", { key: "core-11" });
    expect(r.text).toContain("# CORE-11: Fix login");
    expect(r.text).toContain("- Status: Backlog");
    expect(r.text).toContain("- Labels: Bug");
    expect(r.text).toContain("Description revision: 5");
    expect(r.text).toContain("It crashes.");
    expect(r.text).toContain("Looks like the token.");
    expect(r.text).not.toContain('"type":"doc"');
  });

  it("reads a document as Markdown with its body revision", async () => {
    const m = await connect();
    const r = await m.call("rumik_doc_get", { key: "doc-3" });
    expect(r.text).toContain("# DOC-3: Login design");
    expect(r.text).toContain("Body revision: 4");
    expect(r.text).toContain("Use OAuth.");
    expect(r.text).not.toContain('"type":"doc"');
  });

  it("says when a document only changes when a person publishes", async () => {
    const live = await connect();
    expect((await live.call("rumik_doc_get", { key: "DOC-3" })).text).not.toContain("Publish mode");
    const m = await connect({
      "docs.get": () => ok({ ...DOC, doc: { ...DOC.doc, editMode: "publish" } }),
    });
    const r = await m.call("rumik_doc_get", { key: "DOC-3" });
    expect(r.text).toContain("- Publish mode: your body edits are saved as a proposal");
  });

  it("keeps the next cursor when an empty page has more issues after it", async () => {
    const m = await connect({
      "issues.list": () => ok({ issues: [], nextCursor: "c2" }),
    });
    const r = await m.call("rumik_issues_list", { teamKey: "CORE" });
    expect(r.text).toContain("cursor `c2`");
    expect(r.text).not.toBe("No issues match.");

    const last = await connect({
      "issues.list": () => ok({ issues: [], nextCursor: null }),
    });
    expect((await last.call("rumik_issues_list", { teamKey: "CORE" })).text).toBe(
      "No issues match.",
    );
  });

  it("prints the activity of an issue", async () => {
    const m = await connect({
      "issues.activity": () =>
        ok({
          activity: [
            {
              seq: 2,
              rev: 3,
              kind: "update",
              actor: { kind: "member", id: "m1", name: "Ana" },
              patch: { title: "Fix login" },
              createdAt: 1_700_000_000_000,
            },
          ],
          truncated: false,
        }),
    });
    const r = await m.call("rumik_issue_activity", { key: "CORE-11", sinceRev: 1 });
    expect(r.text).toContain("rev 3");
    expect(r.text).toContain("Ana updated");
    expect(m.callsTo("issues.activity")[0]!.body).toMatchObject({ key: "CORE-11", sinceRev: 1 });
  });
});

describe("reading linked documents", () => {
  it("shows them by key, the spec as the one to read first", async () => {
    const m = await connect({
      "issues.get": () =>
        ok({
          issue: {
            id: "i1",
            key: "CORE-11",
            number: 11,
            title: "Fix login",
            scopeKey: "team:t1",
            statusId: "s1",
            priority: 2,
            labelIds: [],
            rev: 3,
            specDocId: "doc-3",
            docIds: ["doc-4", "doc-5"],
          },
          docs: [
            { id: "doc-3", key: "DOC-3" },
            { id: "doc-4", key: "DOC-4" },
          ],
          lease: null,
          description: null,
          branchName: "core-11-fix-login",
        }),
    });
    const r = await m.call("rumik_issue_get", { key: "CORE-11" });
    expect(r.text).toContain("- Spec document (read it first): DOC-3");
    expect(r.text).toContain("- Linked documents (attachments): DOC-4, doc-5");
  });
});

describe("writing issues", () => {
  it("creates an issue from names and Markdown, linked to a spec by key", async () => {
    const m = await connect({
      "issues.create": () => ok({ draft: false, issueId: "i9", number: 12, key: "CORE-12" }),
    });
    const r = await m.call("rumik_issue_write", {
      teamKey: "core",
      title: "New thing",
      status: "in progress",
      priority: "urgent",
      labels: ["bug"],
      specDocKey: "doc-3",
      description: "# Plan\n\nDo it.",
    });
    expect(r.text).toBe("Created **CORE-12**.");
    const body = m.callsTo("issues.create")[0]!.body;
    expect(body).toMatchObject({
      teamKey: "CORE",
      title: "New thing",
      statusId: "s2",
      priority: 1,
      labelIds: ["l1"],
      specDocKey: "DOC-3",
    });
    expect(JSON.parse(body.descriptionJson).type).toBe("doc");
  });

  it("sends the other linked documents as docKeys, and [] unlinks them", async () => {
    const m = await connect({
      "issues.create": () => ok({ draft: false, issueId: "i9", number: 12, key: "CORE-12" }),
      "issues.update": () => ok({ rev: 4 }),
    });
    await m.call("rumik_issue_write", { teamKey: "CORE", title: "T", docKeys: ["doc-4"] });
    await m.call("rumik_issue_write", { key: "CORE-11", docKeys: [] });
    expect(m.callsTo("issues.create")[0]!.body.docKeys).toEqual(["DOC-4"]);
    expect(m.callsTo("issues.update")[0]!.body.patch).toEqual({ docKeys: [] });
  });

  it("reports an unreadable document key as an error result", async () => {
    const m = await connect({
      "issues.update": () => fail(404, "NOT_FOUND", "Document not found"),
    });
    const r = await m.call("rumik_issue_write", { key: "CORE-11", docKeys: ["DOC-99"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Document not found");
  });

  it("says a draft was parked when the key cannot publish", async () => {
    const m = await connect({
      "issues.create": () => ok({ draft: true, changesetId: "cs-1" }),
    });
    const r = await m.call("rumik_issue_write", { teamKey: "CORE", title: "Idea" });
    expect(r.text).toContain("private draft");
    expect(r.text).toContain("cs-1");
  });

  it("needs a team and a title to create", async () => {
    const m = await connect();
    const r = await m.call("rumik_issue_write", { title: "No team" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("needs teamKey");
  });

  it("updates fields, and refuses a description change without the revision it was read at", async () => {
    const m = await connect({ "issues.update": () => ok({ rev: 4, bodyRev: 6 }) });
    const noRev = await m.call("rumik_issue_write", { key: "CORE-11", description: "New text." });
    expect(noRev.isError).toBe(true);
    expect(noRev.text).toContain("descriptionBaseRev");
    expect(m.callsTo("issues.update")).toHaveLength(0);

    const done = await m.call("rumik_issue_write", {
      key: "CORE-11",
      title: "Fix the login crash",
      description: "New text.",
      descriptionBaseRev: 5,
    });
    expect(done.text).toBe("Updated **CORE-11** (revision 4, description revision 6).");
    const body = m.callsTo("issues.update")[0]!.body;
    expect(body.patch).toMatchObject({ title: "Fix the login crash" });
    expect(body.body).toMatchObject({ baseRev: 5 });
  });

  it("adds a comment and starts and releases a lease", async () => {
    const lease = { id: "L1", issueId: "i1", rev: 2, holder: { expiresAt: 1_700_000_000_000 } };
    const m = await connect({
      "comments.create": () => ok({ commentId: "c9" }),
      "issues.start": () =>
        ok({ issue: { key: "CORE-11", title: "Fix login" }, branchName: "core-11", lease }),
      "leases.release": () => ok({ lease: { ...lease, holder: null } }),
      "leases.renew": () => ok({ lease }),
    });
    const comment = await m.call("rumik_comment_add", { key: "CORE-11", body: "On it." });
    expect(comment.text).toContain("c9");
    const started = await m.call("rumik_issue_start", { key: "CORE-11", ttlMinutes: 30 });
    expect(started.text).toContain("Lease token: `");
    const token = m.callsTo("issues.start")[0]!.body.leaseToken as string;
    expect(started.text).toContain(token);
    const renewed = await m.call("rumik_lease", {
      action: "renew",
      key: "CORE-11",
      leaseToken: token,
    });
    expect(renewed.text).toContain("Renewed");
    const released = await m.call("rumik_lease", {
      action: "release",
      key: "CORE-11",
      leaseToken: token,
    });
    expect(released.text).toContain("Lease: none");
    expect(m.callsTo("leases.release")[0]!.body.leaseToken).toBe(token);
  });
});

describe("writing documents", () => {
  it("creates a document from Markdown", async () => {
    const m = await connect({
      "docs.create": () => ok({ draft: false, docId: "d", number: 5, key: "DOC-5", bodyRev: 1 }),
    });
    const r = await m.call("rumik_doc_write", {
      action: "create",
      title: "Spec",
      teamKey: "core",
      markdown: "# Spec\n\nText.",
      tags: ["auth"],
    });
    expect(r.text).toBe("Created **DOC-5**.");
    const body = m.callsTo("docs.create")[0]!.body;
    expect(body).toMatchObject({ title: "Spec", teamKey: "CORE", tags: ["auth"] });
    expect(body.body.content.type).toBe("doc");
  });

  it("updates a body over the revision it was read at", async () => {
    const m = await connect({ "docs.update": () => ok({ rev: 3, bodyRev: 5, merged: true }) });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "Use passkeys.",
      baseBodyRev: 4,
      baseMarkdown: "Use OAuth.",
    });
    expect(r.text).toContain("body revision 5");
    expect(r.text).toContain("merged into the live editing session");
    const body = m.callsTo("docs.update")[0]!.body;
    expect(body.body.baseBodyRev).toBe(4);
    expect(body.body.baseContent.type).toBe("doc");
  });

  it("refuses a body change without baseBodyRev", async () => {
    const m = await connect();
    const r = await m.call("rumik_doc_write", { action: "update", key: "DOC-3", markdown: "x" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("baseBodyRev");
  });

  it("reports a stale body with the current revision so the agent can read again", async () => {
    const m = await connect({
      "docs.update": () =>
        fail(409, "CONFLICT", "The body changed.", { reason: "stale", currentRev: 6 }),
    });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "x",
      baseBodyRev: 4,
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("**CONFLICT**");
    expect(r.text).toContain("Current revision: 6");
  });

  it("parks the change as a proposal when onConflict is propose and the body moved", async () => {
    const m = await connect({
      "docs.update": () =>
        fail(409, "CONFLICT", "The body changed.", { reason: "stale", currentRev: 6 }),
      "drafts.create": () => ok({ changesetId: "x", opCount: 1 }),
    });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "Use passkeys.",
      baseBodyRev: 4,
      baseMarkdown: "Use OAuth.",
      onConflict: "propose",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("as a proposal");
    expect(r.text).toContain("Offline 3-way merge");
    const op = m.callsTo("drafts.create")[0]!.body.op;
    expect(op).toMatchObject({
      opType: "update",
      targetKind: "doc",
      targetId: DOC.doc.id,
      targetScopeKey: DOC.doc.scopeKey,
      baseRev: 4,
    });
    expect(JSON.stringify(JSON.parse(op.patch.contentJson))).toContain("passkeys");
    expect(JSON.stringify(JSON.parse(op.patch.baseContentJson))).toContain("OAuth");
  });

  it("saves the edit as a proposal when the document needs a person to publish", async () => {
    const m = await connect({
      "docs.update": () =>
        fail(403, "FORBIDDEN", "This document needs a person to publish changes", {
          reason: "PUBLISH_MODE",
        }),
      "drafts.create": () => ok({ changesetId: "x", opCount: 1 }),
    });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "Use passkeys.",
      baseBodyRev: 4,
      title: "Sign in",
    });
    expect(r.isError).toBe(false);
    expect(r.text.split("\n")[0]).toBe(
      "This document needs a person to publish changes, so your edit was saved as a proposal.",
    );
    expect(r.text).toContain("nothing was written to the document");
    const [sent] = m.callsTo("drafts.create");
    expect(sent!.body.op.patch).toMatchObject({ title: "Sign in" });
    expect(sent!.body.op.patch.contentJson).toContain("passkeys");
  });

  it("leaves any other refusal as an error", async () => {
    const m = await connect({
      "docs.update": () => fail(403, "FORBIDDEN", "No write access to this document"),
    });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "x",
      baseBodyRev: 4,
      onConflict: "propose",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("**FORBIDDEN**");
    expect(m.callsTo("drafts.create")).toHaveLength(0);
  });

  it("parks a proposal without trying to write when propose is true", async () => {
    const m = await connect({ "drafts.create": () => ok({ changesetId: "x", opCount: 1 }) });
    const r = await m.call("rumik_doc_write", {
      action: "update",
      key: "DOC-3",
      markdown: "Use passkeys.",
      baseBodyRev: 4,
      propose: true,
    });
    expect(r.text).toContain("as a proposal");
    expect(m.callsTo("docs.update")).toHaveLength(0);
  });

  it("proposes against the body it just read, and a retried proposal lands in the same changeset", async () => {
    const m = await connect({ "drafts.create": () => ok({ changesetId: "x", opCount: 1 }) });
    const args = {
      action: "update",
      key: "DOC-3",
      markdown: "Use passkeys.",
      baseBodyRev: 4,
      propose: true,
    };
    await m.call("rumik_doc_write", args);
    await m.call("rumik_doc_write", args);
    const [first, second] = m.callsTo("drafts.create");
    // baseBodyRev 4 is the revision the doc is at, so the body read now is the base.
    expect(JSON.stringify(JSON.parse(first!.body.op.patch.baseContentJson))).toContain("OAuth");
    expect(first!.body.changesetId).toBe(second!.body.changesetId);
    expect(first!.body.operationId).toBe(second!.body.operationId);
    await m.call("rumik_doc_write", { ...args, markdown: "Use magic links." });
    expect(m.callsTo("drafts.create")[2]!.body.changesetId).not.toBe(first!.body.changesetId);
  });

  it("publishes a private document to a team", async () => {
    const m = await connect({ "docs.publish": () => ok({ rev: 7, otEpoch: 1 }) });
    const r = await m.call("rumik_doc_write", { action: "publish", key: "DOC-3", teamKey: "core" });
    expect(r.text).toBe("Published **DOC-3** to CORE (revision 7).");
  });
});

describe("failures", () => {
  it("lists the valid names for an unknown status", async () => {
    const m = await connect();
    const r = await m.call("rumik_issue_write", { teamKey: "CORE", title: "x", status: "Nope" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Valid values: Backlog, In Progress");
  });

  it("names unsupported Markdown by line", async () => {
    const m = await connect({ "docs.create": () => ok({}) });
    const r = await m.call("rumik_doc_write", {
      action: "create",
      title: "T",
      teamKey: "CORE",
      markdown: "ok\n\n<div>html</div>",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Unsupported Markdown at line");
  });

  it("returns a server error as a result, never as a protocol error", async () => {
    const m = await connect({ "issues.get": () => fail(404, "NOT_FOUND", "No such issue.") });
    const r = await m.call("rumik_issue_get", { key: "CORE-99" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("**NOT_FOUND**");
  });
});
