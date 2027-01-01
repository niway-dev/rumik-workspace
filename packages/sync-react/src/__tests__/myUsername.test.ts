import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { readMyUsername } from "../my-username";

const member = (id: string, data: Record<string, unknown>): LocalRow => ({
  table: "members",
  id,
  scopeKey: "ws",
  rev: 1,
  data: { id, role: "member", status: "active", ...data },
});

async function storeWith(rows: LocalRow[]): Promise<MemoryLocalStore> {
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:M"] });
  await store.applyBatch({ upserts: rows, deletes: [], cursor: { scopeKey: "ws", seq: 1 } });
  return store;
}

describe("readMyUsername", () => {
  it("is not ready until the viewer's own row is on the device", async () => {
    expect((await readMyUsername(new MemoryLocalStore())).ready).toBe(false);
    const store = await storeWith([member("OTHER", { displayName: "Bo", username: "bo" })]);
    expect((await readMyUsername(store)).ready).toBe(false);
  });

  it("reads the viewer's own username, or suggests one from their name", async () => {
    const named = await storeWith([
      member("OTHER", { displayName: "Bo", username: "bo" }),
      member("M", { displayName: "José Núñez", username: "pepe" }),
    ]);
    expect(await readMyUsername(named)).toEqual({
      ready: true,
      username: "pepe",
      suggested: "jose.nunez",
    });
    const unnamed = await storeWith([member("M", { displayName: "José Núñez" })]);
    expect(await readMyUsername(unnamed)).toMatchObject({ ready: true, username: null });
  });
});
