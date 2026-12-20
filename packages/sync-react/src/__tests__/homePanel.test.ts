import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { readHomeCountsSnapshot } from "../index";

async function seeded(ready: string[] = ["ws", "user:M", "team:T"]) {
  const store = new MemoryLocalStore();
  const scopes = ["ws", "user:M", "team:T"];
  await store.setAccessState({ accessVersion: 1, scopes });
  const row = (table: string, id: string, scopeKey: string, data: Record<string, unknown>) => ({
    table,
    id,
    scopeKey,
    rev: 1,
    data: { id, ...data },
  });
  const issue = (id: string, data: Record<string, unknown>) =>
    row("issues", id, "team:T", { statusId: "s-open", ...data });
  await store.applyBatch({
    upserts: [
      row("teams", "T", "ws", { key: "WEB", name: "Web" }),
      row("statuses", "s-open", "team:T", { category: "started" }),
      row("statuses", "s-done", "team:T", { category: "completed" }),
      issue("i1", { assigneeMemberId: "M", createdBy: { kind: "member", id: "M" } }),
      issue("i2", { assigneeMemberId: "M", createdBy: { kind: "member", id: "N" } }),
      issue("i3", { assigneeMemberId: "M", statusId: "s-done" }),
      issue("i4", { assigneeMemberId: "N", createdBy: { kind: "member", id: "M" } }),
      issue("i5", { createdBy: { kind: "agent", id: "M" } }),
      issue("i6", { assigneeMemberId: "M", archivedAt: 1 }),
    ],
    deletes: [],
  });
  for (const scope of ready) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
  }
  return store;
}

describe("readHomeCountsSnapshot", () => {
  it("counts my open assigned issues and my open created issues across the team", async () => {
    expect(await readHomeCountsSnapshot(await seeded())).toEqual({ assigned: 2, created: 2 });
  });

  it("answers nothing while a team scope has no cursor, never a partial count", async () => {
    expect(await readHomeCountsSnapshot(await seeded(["ws", "user:M"]))).toBeUndefined();
  });
});
