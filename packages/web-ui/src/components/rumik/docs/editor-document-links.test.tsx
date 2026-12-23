import { describe, expect, it, vi } from "vitest";
import {
  buildDocumentLinkEntries,
  createDocumentLinksPort,
  DocumentCreationLedger,
  DocumentIntentChangedError,
  DocumentPositionMemory,
  planDocumentCreation,
  resolveGhostTitle,
  searchDocumentLinks,
  type CreateDocumentLinksPortOptions,
  type DocumentCreateRequest,
  type DocumentCreateResult,
  type DocumentLinkInput,
} from "./editor-document-links";

const labels: Record<string, string> = {
  ws: "Workspace",
  "team:core": "Core",
  "team:web": "Web",
  "user:me": "My draft",
};

function input(overrides: Partial<DocumentLinkInput> = {}): DocumentLinkInput {
  return {
    source: { docId: "src", scopeKey: "team:core", folderId: "f1" },
    docs: [
      { id: "src", number: 1, scopeKey: "team:core", title: "Source", updatedAt: 1 },
      { id: "a", number: 2, scopeKey: "team:core", folderId: "f1", title: "Runbook", updatedAt: 5 },
      { id: "b", number: 3, scopeKey: "team:web", title: "Runbook", updatedAt: 9 },
      { id: "c", number: 4, scopeKey: "ws", title: "Release plan", updatedAt: 7 },
      { id: "d", number: 5, scopeKey: "user:me", title: "Secret plan", updatedAt: 8 },
      { id: "x", number: 6, scopeKey: "ws", title: "Old runbook", archivedAt: 3 },
    ],
    grants: [],
    folders: [
      { id: "f0", scopeKey: "team:core", name: "Ops" },
      { id: "f1", scopeKey: "team:core", name: "Runbooks", parentFolderId: "f0" },
    ],
    teamIds: ["core", "web"],
    teamNames: { core: "Core", web: "Web", ops: "Ops team" },
    scopeLabel: (scopeKey) => labels[scopeKey] ?? "Team",
    ...overrides,
  };
}

describe("buildDocumentLinkEntries", () => {
  it("lists readable docs without the source, archived docs or private drafts of a shared source", () => {
    const keys = buildDocumentLinkEntries(input()).map((entry) => entry.key);
    expect(keys.sort()).toEqual(["DOC-2", "DOC-3", "DOC-4"]);
  });

  it("offers a private draft only from another private draft", () => {
    const fromDraft = input({ source: { docId: "src", scopeKey: "user:me" } });
    expect(buildDocumentLinkEntries(fromDraft).map((entry) => entry.key)).toContain("DOC-5");
  });

  it("marks same-title docs of different teams and tells them apart by scope and folder", () => {
    const [a, b] = ["DOC-2", "DOC-3"].map(
      (key) => buildDocumentLinkEntries(input()).find((entry) => entry.key === key)!,
    );
    expect(a).toMatchObject({
      duplicateTitle: true,
      scopeLabel: "Core",
      folderLabel: "Ops / Runbooks",
    });
    expect(b).toMatchObject({ duplicateTitle: true, scopeLabel: "Web" });
    expect(b!.folderLabel).toBeUndefined();
  });

  it("adds a granted doc once and drops it after the grant is revoked", () => {
    const grant = {
      docId: "g",
      granteeTeamId: "core",
      sourceTeamId: "ops",
      docNumber: 9,
      docTitle: "Ops handbook",
    };
    const shared = buildDocumentLinkEntries(input({ grants: [grant, grant] }));
    expect(shared.filter((entry) => entry.key === "DOC-9")).toEqual([
      expect.objectContaining({ shared: true, scopeLabel: "Shared from Ops team" }),
    ]);
    const revoked = buildDocumentLinkEntries(input({ grants: [{ ...grant, archivedAt: 1 }] }));
    expect(revoked.some((entry) => entry.key === "DOC-9")).toBe(false);
    const otherTeam = buildDocumentLinkEntries(
      input({ grants: [{ ...grant, granteeTeamId: "elsewhere" }] }),
    );
    expect(otherTeam.some((entry) => entry.key === "DOC-9")).toBe(false);
  });

  it("does not list a doc a renamed-away reader no longer holds", () => {
    const entries = buildDocumentLinkEntries(
      input({ docs: input().docs.filter((doc) => doc.id !== "b") }),
    );
    expect(entries.find((entry) => entry.key === "DOC-2")?.duplicateTitle).toBe(false);
  });
});

describe("searchDocumentLinks", () => {
  const entries = buildDocumentLinkEntries(input());

  it("lists the most recent docs for an empty query", () => {
    expect(searchDocumentLinks(entries, "").map((entry) => entry.key)).toEqual([
      "DOC-3",
      "DOC-4",
      "DOC-2",
    ]);
  });

  it("ranks exact before prefix before substring and prefers the source scope on a tie", () => {
    expect(
      searchDocumentLinks(entries, "runbook", { sourceScopeKey: "team:web" }).map((e) => e.key),
    ).toEqual(["DOC-3", "DOC-2"]);
    expect(
      searchDocumentLinks(entries, "runbook", { sourceScopeKey: "team:core" }).map((e) => e.key),
    ).toEqual(["DOC-2", "DOC-3"]);
    expect(searchDocumentLinks(entries, "plan").map((entry) => entry.key)).toEqual(["DOC-4"]);
  });

  it("matches accents, multiword queries and keys", () => {
    const accents = buildDocumentLinkEntries(
      input({ docs: [{ id: "q", number: 12, scopeKey: "ws", title: "Guía de lanzamiento" }] }),
    );
    expect(searchDocumentLinks(accents, "guia de lanz").map((entry) => entry.key)).toEqual([
      "DOC-12",
    ]);
    expect(searchDocumentLinks(accents, "doc-12")).toHaveLength(1);
    expect(searchDocumentLinks(accents, "12")).toHaveLength(1);
    expect(searchDocumentLinks(accents, "zzz")).toEqual([]);
  });

  it("is bounded", () => {
    const many = buildDocumentLinkEntries(
      input({
        docs: Array.from({ length: 50 }, (_, index) => ({
          id: `m${index}`,
          number: 100 + index,
          scopeKey: "ws",
          title: `Note ${index}`,
        })),
      }),
    );
    expect(searchDocumentLinks(many, "note")).toHaveLength(8);
  });
});

describe("resolveGhostTitle", () => {
  const entries = buildDocumentLinkEntries(input());

  it("finds one match, several, none and an invalid title", () => {
    expect(resolveGhostTitle(entries, "Release plan", "team:core")).toMatchObject({
      status: "unique",
    });
    expect(resolveGhostTitle(entries, "runbook", "team:web")).toMatchObject({
      status: "ambiguous",
      candidates: [{ key: "DOC-3" }, { key: "DOC-2" }],
    });
    expect(resolveGhostTitle(entries, "Nothing", "ws")).toEqual({ status: "missing" });
    expect(resolveGhostTitle(entries, "bad  title", "ws")).toEqual({ status: "invalid" });
  });

  it("never resolves a shared doc's ghost to a private draft", () => {
    expect(resolveGhostTitle(entries, "Secret plan", "team:core")).toEqual({ status: "missing" });
  });
});

describe("planDocumentCreation", () => {
  const entries = buildDocumentLinkEntries(input());
  const context = {
    source: { docId: "src", scopeKey: "team:core", folderId: "f1" },
    sourceScopeLabel: "Core",
    sourceFolderLabel: "Ops / Runbooks",
    draftScopeKey: "user:me",
    sourceScopeWritable: true,
    entries,
  };

  it("defaults to the source location, offers a private draft and lists exact matches", () => {
    const plan = planDocumentCreation("  Runbook ", context)!;
    expect(plan.title).toBe("Runbook");
    expect(plan.scopes.map((scope) => scope.scopeKey)).toEqual(["team:core", "user:me"]);
    expect(plan.scopes[0]).toMatchObject({ folderId: "f1", folderLabel: "Ops / Runbooks" });
    expect(plan.scopes[1]!.folderId).toBeUndefined();
    expect(plan.selected).toBe(0);
    expect(plan.existing.map((entry) => entry.key).sort()).toEqual(["DOC-2", "DOC-3"]);
  });

  it("falls back to a private draft when the source scope is not writable", () => {
    const plan = planDocumentCreation("New", { ...context, sourceScopeWritable: false })!;
    expect(plan.scopes.map((scope) => scope.scopeKey)).toEqual(["user:me"]);
  });

  it("refuses an empty or oversized title and a place with nowhere to write", () => {
    expect(planDocumentCreation("   ", context)).toBeNull();
    expect(planDocumentCreation("x".repeat(201), context)).toBeNull();
    expect(
      planDocumentCreation("New", {
        ...context,
        sourceScopeWritable: false,
        draftScopeKey: undefined,
      }),
    ).toBeNull();
  });
});

describe("DocumentCreationLedger", () => {
  const request: DocumentCreateRequest = {
    intentId: "intent",
    title: "Runbook",
    scopeKey: "team:core",
    folderId: "f1",
  };
  const result = (docId: string): DocumentCreateResult => ({
    docId,
    key: "DOC-20",
    title: "Runbook",
    scopeKey: "team:core",
  });
  const ledger = () => {
    let next = 0;
    return new DocumentCreationLedger(() => `id${++next}`);
  };

  it("forgets a released intent, so the same details make a new doc", async () => {
    const send = vi.fn(async (ids: { docId: string }) => result(ids.docId));
    const l = ledger();
    const first = await l.run(request, send);
    l.release("intent");
    const second = await l.run(request, send);
    expect(second.docId).not.toBe(first.docId);
  });

  it("does not release an intent whose answer has not arrived", async () => {
    const send = vi.fn(async (ids: { docId: string }) => result(ids.docId));
    const l = ledger();
    await expect(l.run(request, () => Promise.reject(new Error("lost")))).rejects.toThrow("lost");
    l.release("intent");
    expect((await l.run(request, send)).docId).toBe("id2");
  });

  it("expires an unanswered intent only for a caller that gives a retry window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const l = ledger();
      const seen: string[] = [];
      const lost = async (ids: { docId: string }): Promise<DocumentCreateResult> => {
        seen.push(ids.docId);
        throw new Error("network");
      };
      await expect(l.run(request, lost)).rejects.toThrow("network");
      vi.advanceTimersByTime(24 * 3_600_000);
      await expect(l.run(request, lost)).rejects.toThrow("network");
      expect(seen[1]).toBe(seen[0]);
      vi.advanceTimersByTime(1_001);
      await expect(l.run(request, lost, () => false, 1_000)).rejects.toThrow("network");
      expect(seen[2]).not.toBe(seen[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a double submit once", async () => {
    const send = vi.fn(async (ids: { docId: string }) => result(ids.docId));
    const l = ledger();
    const [first, second] = await Promise.all([l.run(request, send), l.run(request, send)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(l.created("intent")).toBe(first);
  });

  it("retries a lost response with the same ids and answers one target", async () => {
    const l = ledger();
    const seen: { operationId: string; docId: string }[] = [];
    const send = vi
      .fn()
      .mockImplementationOnce(async (ids) => {
        seen.push(ids);
        throw new Error("network");
      })
      .mockImplementationOnce(async (ids) => {
        seen.push(ids);
        return result(ids.docId);
      });
    await expect(l.run(request, send)).rejects.toThrow("network");
    expect(l.created("intent")).toBeUndefined();
    const created = await l.run(request, send);
    expect(seen[1]).toEqual(seen[0]);
    expect(created.docId).toBe(seen[0]!.docId);
    // A third submit after success is answered without another write.
    await l.run(request, send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("refuses changed details after an attempt that may have written", async () => {
    const l = ledger();
    const send = vi.fn().mockRejectedValue(new Error("network"));
    await expect(l.run(request, send)).rejects.toThrow("network");
    await expect(l.run({ ...request, title: "Other" }, send)).rejects.toBeInstanceOf(
      DocumentIntentChangedError,
    );
    await expect(l.run({ ...request, scopeKey: "user:me" }, send)).rejects.toBeInstanceOf(
      DocumentIntentChangedError,
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("allows a corrected request after a failure the server answered", async () => {
    const l = ledger();
    const ids: string[] = [];
    const send = vi.fn(async (sent: { docId: string }, req: DocumentCreateRequest) => {
      ids.push(sent.docId);
      if (req.title === "Bad") throw new Error("validation");
      return result(sent.docId);
    });
    await expect(l.run({ ...request, title: "Bad" }, send, () => true)).rejects.toThrow(
      "validation",
    );
    await l.run({ ...request, title: "Good" }, send, () => true);
    expect(new Set(ids).size).toBe(2);
  });

  it("keeps a created doc for recovery after discard", async () => {
    const l = ledger();
    await l.run(request, async (ids) => result(ids.docId));
    l.discard("intent");
    expect(l.created("intent")).toBeDefined();
  });

  it("forgets an intent that was never answered, so a retry starts with new ids", async () => {
    const l = ledger();
    const seen: string[] = [];
    const lost = async (ids: { docId: string }): Promise<DocumentCreateResult> => {
      seen.push(ids.docId);
      throw new Error("network");
    };
    await expect(l.run(request, lost)).rejects.toThrow("network");
    // Without a discard the retry reuses the same ids (the lost response may have written).
    await expect(l.run(request, lost)).rejects.toThrow("network");
    expect(seen[1]).toBe(seen[0]);
    l.discard("intent");
    await expect(l.run(request, lost)).rejects.toThrow("network");
    expect(seen[2]).not.toBe(seen[0]);
  });
});

describe("DocumentPositionMemory", () => {
  it("returns a remembered position once", () => {
    const memory = new DocumentPositionMemory();
    memory.remember("src", { selectionFrom: 4, selectionTo: 9, scrollTop: 120 });
    expect(memory.take("src")).toEqual({ selectionFrom: 4, selectionTo: 9, scrollTop: 120 });
    expect(memory.take("src")).toBeNull();
  });
});

describe("createDocumentLinksPort", () => {
  function port(overrides: Partial<CreateDocumentLinksPortOptions> = {}) {
    let next = 0;
    const newId = () => `id${++next}`;
    const openDoc = vi.fn();
    const notifyRecovery = vi.fn();
    const ledger = new DocumentCreationLedger(newId);
    const sendCreate = vi.fn(
      async (
        ids: { docId: string },
        req: DocumentCreateRequest,
      ): Promise<DocumentCreateResult> => ({
        docId: ids.docId,
        key: "DOC-30",
        title: req.title,
        scopeKey: req.scopeKey,
      }),
    );
    const built = createDocumentLinksPort({
      input: input(),
      ready: true,
      canWrite: true,
      sourceScopeWritable: true,
      draftScopeKey: "user:me",
      newId,
      createLinkedDoc: (request) => ledger.run(request, sendCreate),
      createdForIntent: (intentId) => ledger.created(intentId),
      openDoc,
      positions: new DocumentPositionMemory(),
      notifyRecovery,
      ...overrides,
    });
    return { port: built, openDoc, notifyRecovery, sendCreate };
  }

  it("searches only what the viewer can read, locally", () => {
    const { port: p } = port();
    expect(p.search("runbook").map((entry) => entry.key)).toEqual(["DOC-2", "DOC-3"]);
    expect(p.search("secret")).toEqual([]);
  });

  it("resolves a title typed in a doc of that title to the doc itself, not a missing twin", () => {
    const { port: p } = port({
      input: input({ source: { docId: "src", scopeKey: "team:core", folderId: "f1" } }),
    });
    expect(p.resolveTitle("Source")).toMatchObject({
      status: "unique",
      entry: { id: "src" },
    });
    expect(p.planCreation("Source")?.existing.map((entry) => entry.id)).toEqual(["src"]);
  });

  it("offers nothing and creates nothing until the replica is ready or when offline", async () => {
    const syncing = port({ ready: false }).port;
    expect(syncing.search("run")).toEqual([]);
    expect(syncing.resolveTitle("Runbook")).toEqual({ status: "unavailable" });
    expect(syncing.planCreation("Runbook")).toBeNull();
    const offline = port({ canWrite: false }).port;
    expect(offline.canInsert()).toBe(false);
    expect(offline.planCreation("Runbook")).toBeNull();
    await expect(
      offline.create({ intentId: "i", title: "Runbook", scopeKey: "ws" }),
    ).rejects.toThrow("cannot create");
  });

  it("creates once per intent and opens a target by key, remembering the position", async () => {
    const { port: p, openDoc, sendCreate } = port();
    const intentId = p.newIntentId();
    const request = { intentId, title: "Plan B", scopeKey: "team:core", folderId: "f1" };
    const [one, two] = await Promise.all([p.create(request), p.create(request)]);
    expect(two).toBe(one);
    expect(sendCreate).toHaveBeenCalledTimes(1);
    expect(p.created(intentId)).toBe(one);

    expect(p.open("DOC-3", { selectionFrom: 2, selectionTo: 2, scrollTop: 40 })).toBe(true);
    expect(openDoc).toHaveBeenCalledWith("b");
    expect(p.takePosition()).toEqual({ selectionFrom: 2, selectionTo: 2, scrollTop: 40 });
    expect(p.open("DOC-999")).toBe(false);
  });

  it("describes a readable key by title and an unreadable one without naming it", () => {
    const { port: p } = port();
    expect(p.describe("DOC-4")).toMatchObject({ state: "available", title: "Release plan" });
    expect(p.describe("DOC-6")).toEqual({ state: "unavailable" });
    expect(p.describe("DOC-404")).toEqual({ state: "unavailable" });
  });

  it("passes a failed insertion to the host with the created doc", async () => {
    const { port: p, notifyRecovery } = port();
    const created = await p.create({ intentId: "i", title: "Plan B", scopeKey: "ws" });
    p.recoverCreated(created, "The text changed.");
    expect(notifyRecovery).toHaveBeenCalledWith(created, "The text changed.");
  });
});
