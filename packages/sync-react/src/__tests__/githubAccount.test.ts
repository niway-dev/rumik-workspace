import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { readGitHubAccountSnapshot } from "../github-account";

const identity = (id: string, data: Record<string, unknown>): LocalRow => ({
  table: "externalIdentities",
  id,
  scopeKey: "ws",
  rev: 1,
  data: { id, provider: "github", ...data },
});

async function storeWith(options: {
  rows?: LocalRow[];
  scopes?: string[];
  ready?: string[];
}): Promise<MemoryLocalStore> {
  const store = new MemoryLocalStore();
  const scopes = options.scopes ?? ["ws", "user:M"];
  await store.setAccessState({ accessVersion: 1, scopes });
  await store.applyBatch({ upserts: options.rows ?? [], deletes: [] });
  for (const scope of options.ready ?? scopes) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
  return store;
}

describe("readGitHubAccountSnapshot (AC16)", () => {
  it("is not ready before the first access state", async () => {
    expect(await readGitHubAccountSnapshot(new MemoryLocalStore())).toEqual({
      ready: false,
      login: null,
    });
  });

  it("is not ready while the ws or user scope has no cursor, so an empty read never means 'not connected'", async () => {
    const store = await storeWith({ ready: ["ws"] });
    expect(await readGitHubAccountSnapshot(store)).toEqual({ ready: false, login: null });
  });

  it("returns the member's own login", async () => {
    const store = await storeWith({
      rows: [
        identity("i1", { memberId: "OTHER", login: "someone-else" }),
        identity("i2", { memberId: "M", login: "octocat" }),
      ],
    });
    expect(await readGitHubAccountSnapshot(store)).toEqual({ ready: true, login: "octocat" });
  });

  it("ignores an archived (disconnected) identity and other providers", async () => {
    const store = await storeWith({
      rows: [
        identity("i1", { memberId: "M", login: "old-login", archivedAt: 5 }),
        identity("i2", { memberId: "M", login: "gitlab-login", provider: "gitlab" }),
      ],
    });
    expect(await readGitHubAccountSnapshot(store)).toEqual({ ready: true, login: null });
  });
});
