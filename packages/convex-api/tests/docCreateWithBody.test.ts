import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

const content = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const alice = as(s.alice);
  const bob = as(s.bob);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const create = (
    who: typeof alice,
    scopeKey: string,
    extra: Record<string, unknown> = {},
    docId = newLogicalId(),
  ) =>
    who.mutation(api.docs.createDocWithBody, {
      ...op(),
      bodyOperationId: newLogicalId(),
      docId,
      scopeKey,
      title: "Imported",
      content: content("hello"),
      ...extra,
    });
  return {
    ...x,
    alice,
    bob,
    op,
    create,
    draft: `user:${s.alice.memberId}`,
    team: `team:${s.teamA}`,
  };
}

describe("docs:createDocWithBody (the .md import write)", () => {
  it("creates the document and its first body revision in one call", async () => {
    const x = await setup();
    const created = await x.create(x.alice, x.draft, { tags: ["spec"], status: "in_review" });
    expect(created.key).toMatch(/^DOC-\d+$/);
    expect(created.bodyRev).toBe(1);
    const got = await x.alice.query(api.docs.getDoc, { ...x.w, docId: created.docId });
    expect(got).toMatchObject({ title: "Imported", tags: ["spec"], status: "in_review" });
    const body = await x.alice.query(api.bodies.getBody, {
      ...x.w,
      rootKind: "doc",
      rootId: created.docId,
    });
    expect(body).toMatchObject({ rev: 1, content: content("hello") });
  });

  it("a private draft is readable by its owner only", async () => {
    const x = await setup();
    const created = await x.create(x.alice, x.draft);
    expect(await x.bob.query(api.docs.getDoc, { ...x.w, docId: created.docId })).toBeNull();
  });

  it("creates in a team the member belongs to, and refuses a team they are not in", async () => {
    const x = await setup();
    const live = await x.create(x.alice, x.team);
    expect(live.bodyRev).toBe(1);
    await expect(x.create(x.alice, `team:${x.s.teamB}`)).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("leaves no empty document behind when the body is refused", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await expect(
      x.create(x.alice, x.draft, { content: "not a document" }, docId),
    ).rejects.toMatchObject(code("VALIDATION"));
    expect(await x.alice.query(api.docs.getDoc, { ...x.w, docId })).toBeNull();
  });

  it("refuses a body operation id equal to the create operation id", async () => {
    const x = await setup();
    const operationId = newLogicalId();
    await expect(
      x.create(x.alice, x.draft, { operationId, bodyOperationId: operationId }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("replays a retried call without a second document or a second revision", async () => {
    const x = await setup();
    const input = { operationId: newLogicalId(), bodyOperationId: newLogicalId() };
    const docId = newLogicalId();
    const first = await x.create(x.alice, x.draft, input, docId);
    const again = await x.create(x.alice, x.draft, input, docId);
    expect(again.docId).toBe(first.docId);
    expect(again.bodyRev).toBe(1);
  });

  it("creates in the workspace scope as an ordinary member", async () => {
    const x = await setup();
    const created = await x.create(x.bob, "ws");
    const got = await x.alice.query(api.docs.getDoc, { ...x.w, docId: created.docId });
    expect(got).toMatchObject({ title: "Imported" });
  });

  it("refuses another member's private draft and leaves no document", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await expect(x.create(x.bob, x.draft, {}, docId)).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await x.alice.query(api.docs.getDoc, { ...x.w, docId })).toBeNull();
  });

  it("refuses a folder that belongs to another scope", async () => {
    const x = await setup();
    const folderId = newLogicalId();
    await x.alice.mutation(api.docFolders.createDocFolder, {
      ...x.op(),
      folderId,
      scopeKey: x.draft,
      name: "Mine",
    });
    await expect(x.create(x.alice, x.team, { folderId })).rejects.toMatchObject(code("VALIDATION"));
  });
});
