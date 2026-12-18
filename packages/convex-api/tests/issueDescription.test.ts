import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

const code = (c: string, extra: Record<string, unknown> = {}) => ({ data: { code: c, ...extra } });

const paragraph = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** A document whose deepest node sits `depth` levels below the root (nested bullet lists). */
function nested(depth: number): unknown {
  let node: unknown = { type: "paragraph", content: [{ type: "text", text: "deep" }] };
  for (let i = 0; i < depth - 1; i += 1) {
    node = { type: i % 2 === 0 ? "listItem" : "bulletList", content: [node] };
  }
  return { type: "doc", content: [node] };
}

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const create = (extra: Record<string, unknown>, operationId = newLogicalId()) => {
    const issueId = newLogicalId();
    return {
      issueId,
      operationId,
      run: () =>
        alice.mutation(api.issues.createIssue, {
          ...w,
          operationId,
          issueId,
          teamId: s.teamA,
          title: "With a description",
          ...extra,
        }),
    };
  };
  const bodyOf = (issueId: string) =>
    alice.query(api.bodies.getBody, { ...w, rootKind: "issue", rootId: issueId });
  const allOps = () => t.run((ctx) => ctx.db.query("operations").collect());
  const issueCount = () => t.run(async (ctx) => (await ctx.db.query("issues").collect()).length);
  return { t, s, w, alice, create, bodyOf, allOps, issueCount };
}

describe("issue description at create (AC7)", () => {
  it("writes the issue and its body in one mutation and replays cleanly", async () => {
    const x = await setup();
    const doc = paragraph("Steps to reproduce");
    const made = x.create({ descriptionJson: JSON.stringify(doc) });
    const result = await made.run();
    expect(result.key).toBe("RMK-1");

    expect(await x.bodyOf(made.issueId)).toMatchObject({
      rootId: made.issueId,
      rev: 1,
      content: doc,
    });
    const ops = (await x.allOps()).filter((op) => op.rootId === made.issueId);
    expect(ops.map((op) => [op.kind, op.operationId])).toEqual([
      ["create", made.operationId],
      ["pointer", `${made.operationId}:body`],
    ]);
    // The body is not part of the create's patch: it rides the pointer.
    expect(ops[0]!.patch).not.toHaveProperty("descriptionJson");

    // The same operationId again: the first result, and nothing more is written.
    const before = (await x.allOps()).length;
    expect(await made.run()).toEqual(result);
    expect((await x.allOps()).length).toBe(before);
    expect((await x.bodyOf(made.issueId))!.rev).toBe(1);
  });

  it("an issue without a description has no body", async () => {
    const x = await setup();
    const made = x.create({});
    await made.run();
    expect(await x.bodyOf(made.issueId)).toBeNull();
  });

  it("refuses a description that is too large or not a document, and creates nothing", async () => {
    const x = await setup();
    const opsBefore = (await x.allOps()).length;
    const tooBig = JSON.stringify(paragraph("x".repeat(524_288)));
    for (const descriptionJson of [
      tooBig,
      "not json",
      JSON.stringify({ type: "paragraph" }),
      JSON.stringify([1, 2]),
      JSON.stringify("doc"),
    ]) {
      await expect(x.create({ descriptionJson }).run()).rejects.toMatchObject(
        code("VALIDATION", { field: "descriptionJson" }),
      );
    }
    expect(await x.issueCount()).toBe(0);
    expect((await x.allOps()).length).toBe(opsBefore);
  });

  it("stores a description nested 20 levels deep", async () => {
    const x = await setup();
    const doc = nested(20);
    const made = x.create({ descriptionJson: JSON.stringify(doc) });
    await made.run();
    expect((await x.bodyOf(made.issueId))!.content).toEqual(doc);
  });

  it("a description needs write access like the create itself", async () => {
    const x = await setup();
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    await expect(
      olivia.mutation(api.issues.createIssue, {
        ...x.w,
        operationId: newLogicalId(),
        issueId: newLogicalId(),
        teamId: newLogicalId(),
        title: "Nowhere",
        descriptionJson: JSON.stringify(paragraph("lost")),
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
    expect(await x.issueCount()).toBe(0);
  });
});

describe("issue description in a private draft (AC9)", () => {
  async function draftSetup() {
    const x = await setup();
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId,
      name: "A draft",
    });
    const append = (patch: Record<string, unknown>) => {
      const targetId = newLogicalId();
      return {
        targetId,
        run: () =>
          x.alice.mutation(api.changesets.appendChangesetOp, {
            ...x.w,
            operationId: newLogicalId(),
            changesetId,
            op: {
              opType: "create",
              targetKind: "issue",
              targetId,
              targetScopeKey: `team:${x.s.teamA}`,
              patch: { issueId: targetId, teamId: x.s.teamA, title: "Drafted", ...patch },
            } as never,
          }),
      };
    };
    const publish = () =>
      x.alice.mutation(api.changesets.publishChangeset, {
        ...x.w,
        operationId: newLogicalId(),
        changesetId,
      });
    return { ...x, append, publish };
  }

  it("publishing a draft create writes the body", async () => {
    const x = await draftSetup();
    const doc = paragraph("From a draft");
    const op = x.append({ descriptionJson: JSON.stringify(doc) });
    await op.run();
    await x.publish();
    expect(await x.bodyOf(op.targetId)).toMatchObject({ rev: 1, content: doc });
  });

  it("accepts a description of exactly 64 KiB and refuses one byte more", async () => {
    const x = await draftSetup();
    const wrapperLength = JSON.stringify(paragraph("")).length;
    const fits = JSON.stringify(paragraph("x".repeat(65_536 - wrapperLength)));
    expect(new TextEncoder().encode(fits).length).toBe(65_536);
    await x.append({ descriptionJson: fits }).run();

    await expect(
      x.append({ descriptionJson: JSON.stringify(paragraph("x".repeat(65_536))) }).run(),
    ).rejects.toMatchObject(code("VALIDATION", { field: "patch.descriptionJson" }));
    await expect(x.append({ descriptionJson: "not json" }).run()).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(
      x.append({ descriptionJson: JSON.stringify({ type: "paragraph" }) }).run(),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("refuses a description that holds an uploaded image or file, as a private draft", async () => {
    const x = await draftSetup();
    const body = (node: unknown) => ({ type: "doc", content: [node] });
    const image = {
      type: "paragraph",
      content: [{ type: "image", attrs: { src: "attachment:a" } }],
    };
    const file = { type: "fileBlock", attrs: { src: "attachment:b", name: "demo.mp4" } };
    for (const node of [image, file]) {
      await expect(
        x.append({ descriptionJson: JSON.stringify(body(node)) }).run(),
      ).rejects.toMatchObject(code("VALIDATION", { field: "patch.descriptionJson" }));
    }
    // A web image is not an upload: the draft keeps it.
    const web = {
      type: "paragraph",
      content: [{ type: "image", attrs: { src: "https://e.test/a.png" } }],
    };
    await x.append({ descriptionJson: JSON.stringify(body(web)) }).run();
  });

  it("an update op cannot carry a description", async () => {
    const x = await draftSetup();
    const issue = await x.alice.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: x.s.teamA,
      title: "Existing",
    });
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId,
      name: "Update",
    });
    await expect(
      x.alice.mutation(api.changesets.appendChangesetOp, {
        ...x.w,
        operationId: newLogicalId(),
        changesetId,
        op: {
          opType: "update",
          targetKind: "issue",
          targetId: issue.issueId,
          targetScopeKey: `team:${x.s.teamA}`,
          baseRev: 1,
          patch: { descriptionJson: JSON.stringify(paragraph("no")) },
        } as never,
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });
});
