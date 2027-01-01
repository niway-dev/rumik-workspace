import { describe, expect, it, vi } from "vitest";
import { TransportError, type LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  ISSUE_WRITE_REASON_COPY,
  createIssueWrites,
  type CreateIssueWritesInput,
  type IssueCreateValues,
} from "../issue-writes";

const WORKSPACE_ID = "w1";
const TEAM_ID = "t1";
const TEAM_SCOPE = "team:t1";
const OTHER_TEAM_ID = "t2";
const OTHER_SCOPE = "team:t2";

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
  rev = 1,
): LocalRow => ({ table, id, scopeKey, rev, data: { id, scopeKey, rev, ...data } });

const baseCreateValues = (overrides: Partial<IssueCreateValues> = {}): IssueCreateValues => ({
  operationId: "op-dialog-1",
  issueId: "i-new",
  title: "  Ship shared writes  ",
  statusId: "s-todo",
  priority: 2,
  assigneeMemberId: null,
  labelIds: ["l1"],
  projectId: null,
  sprintId: null,
  parentIssueId: null,
  descriptionJson: null,
  ...overrides,
});

function makeHarness(overrides: Partial<CreateIssueWritesInput> = {}) {
  const store = new MemoryLocalStore();
  const engine = { write: vi.fn<CreateIssueWritesInput["engine"]["write"]>(async () => {}) };
  const draft = {
    appendCreate: vi.fn<CreateIssueWritesInput["draft"]["appendCreate"]>(async () => {}),
    appendUpdate: vi.fn<CreateIssueWritesInput["draft"]["appendUpdate"]>(async () => {}),
  };
  const server = {
    moveIssue: vi.fn<CreateIssueWritesInput["server"]["moveIssue"]>(async () => ({})),
    takeIssue: vi.fn<CreateIssueWritesInput["server"]["takeIssue"]>(async () => ({
      taken: true as const,
    })),
  };
  const statusRows: LocalRow[] = [
    row("statuses", "s-todo", TEAM_SCOPE, { name: "Todo", category: "unstarted", position: 0 }),
    row("statuses", "s-done", TEAM_SCOPE, { name: "Done", category: "completed", position: 1 }),
    row("statuses", "s-cancel", TEAM_SCOPE, {
      name: "Canceled",
      category: "canceled",
      position: 2,
    }),
    row("statuses", "s-t2-done", OTHER_SCOPE, {
      name: "Done",
      category: "completed",
      position: 0,
    }),
    row("statuses", "s-archived", TEAM_SCOPE, {
      name: "Old Done",
      category: "completed",
      position: 3,
      archivedAt: 10,
    }),
  ];
  let idCounter = 0;
  const newId = vi.fn(() => `id-${++idCounter}`);
  const now = vi.fn(() => 1_700_000_000_000);

  const build = (extra: Partial<CreateIssueWritesInput> = {}) =>
    createIssueWrites({
      engine,
      store,
      draft,
      server,
      workspaceId: WORKSPACE_ID,
      teamId: TEAM_ID,
      scopeKey: TEAM_SCOPE,
      defaultStatusId: "s-todo",
      statusRows,
      memberId: "m1",
      newId,
      now,
      ...overrides,
      ...extra,
    });

  return { store, engine, draft, server, statusRows, newId, now, build };
}

describe("createIssueWrites", () => {
  describe("create (live)", () => {
    it("queues issues:createIssue with dialog operationId, next live sortKey, and optimistic row", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [
          row("issues", "i1", TEAM_SCOPE, { teamId: TEAM_ID, title: "First", sortKey: "a0" }),
          row("issues", "i2", TEAM_SCOPE, {
            teamId: TEAM_ID,
            title: "Archived",
            sortKey: "z9",
            archivedAt: 5,
          }),
        ],
        deletes: [],
      });
      const writes = h.build();
      const desc = JSON.stringify({ type: "doc", content: [] });

      const result = await writes.create(
        baseCreateValues({
          statusId: "s-done",
          assigneeMemberId: "m2",
          projectId: "p1",
          sprintId: "sp1",
          descriptionJson: desc,
        }),
      );

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).toHaveBeenCalledTimes(1);
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.fn).toBe("issues:createIssue");
      expect(call.scopeKey).toBe(TEAM_SCOPE);
      expect(call.operationId).toBe("op-dialog-1");
      expect(call.args).toMatchObject({
        workspaceId: WORKSPACE_ID,
        issueId: "i-new",
        teamId: TEAM_ID,
        title: "  Ship shared writes  ",
        statusId: "s-done",
        priority: 2,
        labelIds: ["l1"],
        assigneeMemberId: "m2",
        projectId: "p1",
        sprintId: "sp1",
        descriptionJson: desc,
        sortKey: call.optimistic!.data.sortKey,
      });
      expect(String(call.args.sortKey) > "a0").toBe(true);
      expect(String(call.args.sortKey) < "z9").toBe(true);
      expect(call.optimistic).toMatchObject({
        table: "issues",
        id: "i-new",
        scopeKey: TEAM_SCOPE,
        rev: 0,
        data: {
          id: "i-new",
          number: null,
          title: "Ship shared writes",
          statusId: "s-done",
          createdBy: { kind: "member", id: "m1" },
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
          completedAt: 1_700_000_000_000,
        },
      });
      expect(call.optimistic!.data).not.toHaveProperty("descriptionJson");
    });

    it("sends parentIssueId and keeps it on the optimistic row", async () => {
      const h = makeHarness();
      const writes = h.build();

      const result = await writes.create(baseCreateValues({ parentIssueId: "i-parent" }));

      expect(result).toEqual({ ok: true });
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.args).toMatchObject({ parentIssueId: "i-parent" });
      expect(call.optimistic!.data).toMatchObject({ parentIssueId: "i-parent" });
    });

    it("omits null optional fields from args and optimistic row", async () => {
      const h = makeHarness();
      const writes = h.build();

      const result = await writes.create(baseCreateValues());

      expect(result).toEqual({ ok: true });
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.args).not.toHaveProperty("assigneeMemberId");
      expect(call.args).not.toHaveProperty("projectId");
      expect(call.args).not.toHaveProperty("sprintId");
      expect(call.args).not.toHaveProperty("parentIssueId");
      expect(call.args).not.toHaveProperty("descriptionJson");
      expect(call.optimistic!.data).not.toHaveProperty("assigneeMemberId");
      expect(call.optimistic!.data).not.toHaveProperty("projectId");
      expect(call.optimistic!.data).not.toHaveProperty("sprintId");
      expect(call.optimistic!.data).not.toHaveProperty("parentIssueId");
      expect(call.optimistic!.data).not.toHaveProperty("descriptionJson");
    });

    it("allows empty memberId by default (desktop behavior)", async () => {
      const h = makeHarness({ memberId: "" });
      const writes = h.build();

      const result = await writes.create(baseCreateValues());

      expect(result).toEqual({ ok: true });
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.optimistic!.data.createdBy).toEqual({ kind: "member", id: "" });
    });

    it("refuses empty memberId when requireMemberId is true (web behavior)", async () => {
      const h = makeHarness({ memberId: "", requireMemberId: true });
      const writes = h.build();

      const result = await writes.create(baseCreateValues());

      expect(result).toEqual({ ok: false, reason: "no-member" });
      expect(h.engine.write).not.toHaveBeenCalled();
      expect(ISSUE_WRITE_REASON_COPY["no-member"]).toBe(
        "Still loading your account. Try again in a moment.",
      );
    });

    it("returns no-workspace when workspaceId is null", async () => {
      const h = makeHarness({ workspaceId: null });
      const writes = h.build();

      const result = await writes.create(baseCreateValues());

      expect(result).toEqual({ ok: false, reason: "no-workspace" });
      expect(h.engine.write).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when engine.write rejects", async () => {
      const h = makeHarness();
      const boom = new Error("disk full");
      h.engine.write.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.create(baseCreateValues());

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("createDraft", () => {
    it("routes through draft.appendCreate with patch omitting null optional fields", async () => {
      const h = makeHarness();
      const writes = h.build();

      const result = await writes.createDraft(
        baseCreateValues({
          projectId: "p1",
          parentIssueId: "i-parent",
          descriptionJson: '{"type":"doc"}',
        }),
      );

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).not.toHaveBeenCalled();
      expect(h.draft.appendCreate).toHaveBeenCalledWith({
        operationId: "op-dialog-1",
        issueId: "i-new",
        teamId: TEAM_ID,
        patch: {
          issueId: "i-new",
          teamId: TEAM_ID,
          title: "  Ship shared writes  ",
          statusId: "s-todo",
          priority: 2,
          labelIds: ["l1"],
          projectId: "p1",
          parentIssueId: "i-parent",
          descriptionJson: '{"type":"doc"}',
        },
      });
    });

    it("returns no-workspace when workspaceId is null", async () => {
      const h = makeHarness({ workspaceId: null });
      const writes = h.build();

      const result = await writes.createDraft(baseCreateValues());

      expect(result).toEqual({ ok: false, reason: "no-workspace" });
      expect(h.draft.appendCreate).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when draft.appendCreate rejects", async () => {
      const h = makeHarness();
      const boom = new Error("draft full");
      h.draft.appendCreate.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.createDraft(baseCreateValues());

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("update (live)", () => {
    it("queues issues:updateIssue using the issue's own scope and status categories", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [
          row(
            "issues",
            "i-other",
            OTHER_SCOPE,
            { teamId: OTHER_TEAM_ID, title: "Cross-team", statusId: "s-other-open", priority: 0 },
            4,
          ),
        ],
        deletes: [],
      });
      const writes = h.build();

      const result = await writes.update(
        { id: "i-other", teamId: OTHER_TEAM_ID },
        { statusId: "s-t2-done" },
      );

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).toHaveBeenCalledTimes(1);
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.fn).toBe("issues:updateIssue");
      expect(call.scopeKey).toBe(OTHER_SCOPE);
      expect(call.args).toEqual({
        workspaceId: WORKSPACE_ID,
        issueId: "i-other",
        patch: { statusId: "s-t2-done" },
      });
      expect(call.optimistic!.rev).toBe(4);
      expect(call.optimistic!.data).toMatchObject({
        statusId: "s-t2-done",
        completedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      });
    });

    it("ignores status rows from another scope and archived status rows", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [
          row("issues", "i1", TEAM_SCOPE, {
            teamId: TEAM_ID,
            title: "In team 1",
            statusId: "s-todo",
          }),
        ],
        deletes: [],
      });
      const writes = h.build();

      expect(await writes.update({ id: "i1", teamId: TEAM_ID }, { statusId: "s-t2-done" })).toEqual(
        { ok: true },
      );
      expect(
        await writes.update({ id: "i1", teamId: TEAM_ID }, { statusId: "s-archived" }),
      ).toEqual({ ok: true });

      const first = h.engine.write.mock.calls[0]![0];
      const second = h.engine.write.mock.calls[1]![0];
      expect(first.optimistic!.data).not.toHaveProperty("completedAt");
      expect(second.optimistic!.data).not.toHaveProperty("completedAt");
    });

    it("distinguishes no-workspace from missing-issue", async () => {
      const hNoWs = makeHarness({ workspaceId: null });
      const noWsWrites = hNoWs.build();
      expect(await noWsWrites.update({ id: "i1", teamId: TEAM_ID }, { priority: 1 })).toEqual({
        ok: false,
        reason: "no-workspace",
      });
      expect(hNoWs.engine.write).not.toHaveBeenCalled();

      const hMissing = makeHarness();
      const missingWrites = hMissing.build();
      expect(
        await missingWrites.update({ id: "i-gone", teamId: TEAM_ID }, { priority: 1 }),
      ).toEqual({ ok: false, reason: "missing-issue" });
      expect(hMissing.engine.write).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when engine.write rejects", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", TEAM_SCOPE, { teamId: TEAM_ID, title: "A" })],
        deletes: [],
      });
      const boom = new Error("write failed");
      h.engine.write.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.update({ id: "i1", teamId: TEAM_ID }, { title: "B" });

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("updateDraft", () => {
    it("routes through draft.appendUpdate with the stored row's rev and issue's teamId", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", OTHER_SCOPE, { teamId: OTHER_TEAM_ID, title: "A" }, 7)],
        deletes: [],
      });
      const writes = h.build();

      const result = await writes.updateDraft(
        { id: "i1", teamId: OTHER_TEAM_ID, unsynced: false },
        { title: "B" },
      );

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).not.toHaveBeenCalled();
      expect(h.draft.appendUpdate).toHaveBeenCalledWith({
        issueId: "i1",
        teamId: OTHER_TEAM_ID,
        baseRev: 7,
        patch: { title: "B" },
      });
    });

    it("refuses unsynced issues, missing workspace, and missing issue rows with distinct reasons", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i-draft", TEAM_SCOPE, { teamId: TEAM_ID, title: "Local" }, 0)],
        deletes: [],
      });
      const writes = h.build();

      expect(
        await writes.updateDraft(
          { id: "i-draft", teamId: TEAM_ID, unsynced: true },
          { title: "X" },
        ),
      ).toEqual({ ok: false, reason: "unsynced" });

      expect(
        await writes.updateDraft({ id: "i-missing", teamId: TEAM_ID }, { title: "X" }),
      ).toEqual({ ok: false, reason: "missing-issue" });

      const noWsWrites = h.build({ workspaceId: null });
      expect(
        await noWsWrites.updateDraft({ id: "i-draft", teamId: TEAM_ID }, { title: "X" }),
      ).toEqual({ ok: false, reason: "no-workspace" });
      expect(h.draft.appendUpdate).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when draft.appendUpdate rejects", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", TEAM_SCOPE, { teamId: TEAM_ID, title: "A" }, 1)],
        deletes: [],
      });
      const boom = new Error("no draft scope");
      h.draft.appendUpdate.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.updateDraft({ id: "i1", teamId: TEAM_ID }, { title: "B" });

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("archive", () => {
    it("queues issues:archiveIssue with optimistic archivedAt in the issue's own scope", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", OTHER_SCOPE, { teamId: OTHER_TEAM_ID, title: "Done" }, 3)],
        deletes: [],
      });
      const writes = h.build();

      const result = await writes.archive({ id: "i1", teamId: OTHER_TEAM_ID });

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).toHaveBeenCalledTimes(1);
      const call = h.engine.write.mock.calls[0]![0];
      expect(call.fn).toBe("issues:archiveIssue");
      expect(call.scopeKey).toBe(OTHER_SCOPE);
      expect(call.args).toEqual({ workspaceId: WORKSPACE_ID, issueId: "i1" });
      expect(call.optimistic!.rev).toBe(3);
      expect(call.optimistic!.data).toMatchObject({
        archivedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      });
    });

    it("returns distinct reasons for missing workspace and missing issue", async () => {
      const h = makeHarness();
      const writes = h.build();
      expect(await writes.archive({ id: "i-missing", teamId: TEAM_ID })).toEqual({
        ok: false,
        reason: "missing-issue",
      });

      const noWsWrites = h.build({ workspaceId: null });
      expect(await noWsWrites.archive({ id: "i1", teamId: TEAM_ID })).toEqual({
        ok: false,
        reason: "no-workspace",
      });
      expect(h.engine.write).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when engine.write rejects", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", TEAM_SCOPE, { teamId: TEAM_ID, title: "A" })],
        deletes: [],
      });
      const boom = new Error("disk full");
      h.engine.write.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.archive({ id: "i1", teamId: TEAM_ID });

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("move", () => {
    it("calls server.moveIssue with a minted operationId and never queues through the engine", async () => {
      const h = makeHarness();
      const writes = h.build();

      const result = await writes.move({ id: "i1", teamId: TEAM_ID }, OTHER_TEAM_ID);

      expect(result).toEqual({ ok: true });
      expect(h.engine.write).not.toHaveBeenCalled();
      expect(h.server.moveIssue).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        operationId: "id-1",
        issueId: "i1",
        toTeamId: OTHER_TEAM_ID,
      });
    });

    it("returns no-workspace when workspaceId is null", async () => {
      const h = makeHarness({ workspaceId: null });
      const writes = h.build();

      expect(await writes.move({ id: "i1", teamId: TEAM_ID }, OTHER_TEAM_ID)).toEqual({
        ok: false,
        reason: "no-workspace",
      });
      expect(h.server.moveIssue).not.toHaveBeenCalled();
    });

    it("returns failed with the original error when server.moveIssue rejects", async () => {
      const h = makeHarness();
      const boom = new Error("forbidden");
      h.server.moveIssue.mockRejectedValueOnce(boom);
      const writes = h.build();

      const result = await writes.move({ id: "i1", teamId: TEAM_ID }, OTHER_TEAM_ID);

      expect(result).toEqual({ ok: false, reason: "failed", error: boom });
      expect(result.ok === false && result.reason === "failed" && result.error).toBe(boom);
    });
  });

  describe("takeIssue", () => {
    it("calls server.takeIssue with a minted operationId and the sprint, never the outbox", async () => {
      const h = makeHarness();
      const writes = h.build();

      const result = await writes.takeIssue({ id: "i1", teamId: TEAM_ID }, "sp1");

      expect(result).toEqual({ kind: "taken" });
      expect(h.engine.write).not.toHaveBeenCalled();
      expect(h.server.takeIssue).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        operationId: "id-1",
        issueId: "i1",
        sprintId: "sp1",
      });
      expect(await h.store.listRows("issues")).toEqual([]);
    });

    it("omits sprintId when none is given and reports who has the issue when lost", async () => {
      const h = makeHarness();
      h.server.takeIssue.mockResolvedValueOnce({ taken: false, assigneeMemberId: "m2" });
      const writes = h.build();

      const result = await writes.takeIssue({ id: "i1", teamId: TEAM_ID });

      expect(result).toEqual({ kind: "lost", assigneeMemberId: "m2" });
      expect(h.server.takeIssue).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        operationId: "id-1",
        issueId: "i1",
      });
    });

    it("asks before calling the server and reports offline", async () => {
      const h = makeHarness({ isOnline: () => false });
      const writes = h.build();

      expect(await writes.takeIssue({ id: "i1", teamId: TEAM_ID }, null)).toEqual({
        kind: "offline",
      });
      expect(h.server.takeIssue).not.toHaveBeenCalled();
    });

    it("maps an OFFLINE transport error to offline and other failures to failed", async () => {
      const h = makeHarness();
      h.server.takeIssue.mockRejectedValueOnce(new TransportError("OFFLINE", "offline"));
      const offline = await h.build().takeIssue({ id: "i1", teamId: TEAM_ID });
      expect(offline).toEqual({ kind: "offline" });

      const boom = new Error("refused");
      h.server.takeIssue.mockRejectedValueOnce(boom);
      expect(await h.build().takeIssue({ id: "i1", teamId: TEAM_ID })).toEqual({
        kind: "failed",
        error: boom,
      });

      const noWorkspace = makeHarness({ workspaceId: null });
      expect(await noWorkspace.build().takeIssue({ id: "i1", teamId: TEAM_ID })).toMatchObject({
        kind: "failed",
      });
      expect(noWorkspace.server.takeIssue).not.toHaveBeenCalled();
    });
  });

  describe("result shape", () => {
    it("returns no error field for precondition refusals and preserves non-Error rejections in failed results", async () => {
      const h = makeHarness();
      await h.store.applyBatch({
        upserts: [row("issues", "i1", TEAM_SCOPE, { teamId: TEAM_ID, title: "A" })],
        deletes: [],
      });
      const writes = h.build();

      const missing = await writes.update({ id: "i-missing", teamId: TEAM_ID }, { priority: 1 });
      expect(missing).toEqual({ ok: false, reason: "missing-issue" });
      expect("error" in missing).toBe(false);

      const rawCause = { code: "CONFLICT", message: "stale" };
      h.engine.write.mockRejectedValueOnce(rawCause);
      const failed = await writes.update({ id: "i1", teamId: TEAM_ID }, { priority: 1 });
      expect(failed).toEqual({ ok: false, reason: "failed", error: rawCause });
      expect(failed.ok === false && failed.reason === "failed" && failed.error).toBe(rawCause);
    });
  });
});
