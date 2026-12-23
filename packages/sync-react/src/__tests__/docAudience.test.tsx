import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audienceCopy, useDocAudience } from "../index";
import type { DocAudience, DocGrantInput } from "../index";
import { NOW, harness, until } from "./rosterHarness";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

async function audience(
  seed: Parameters<typeof harness>[0],
  doc: { scopeKey: string },
  grants: readonly DocGrantInput[] | undefined,
) {
  const h = harness(seed);
  const view = renderHook(() => useDocAudience(doc, { grants }), { wrapper: h.wrapper });
  expect(view.result.current.state).toBe("syncing");
  await h.seedStore();
  await until(() => expect(view.result.current.state).toBe("ready"));
  return view.result.current as Extract<DocAudience, { state: "ready" }>;
}

const toWeb: DocGrantInput = { granteeTeamId: "T2", role: "view" };

describe("useDocAudience", () => {
  it("reads the scope of a ws doc and of Private", async () => {
    expect(await audience({}, { scopeKey: "ws" }, [])).toMatchObject({
      kind: "workspace",
      workspaceName: "Niway",
      team: null,
      sharingUnavailable: false,
    });
    expect(await audience({}, { scopeKey: "user:CS" }, [])).toMatchObject({
      kind: "private",
      team: null,
      sharingUnavailable: false,
    });
  });

  it("counts the team's active members", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, []);
    // CS, AR, LM, SP: the suspended and the removed are not counted.
    expect(value).toMatchObject({
      kind: "team",
      team: { key: "CORE", memberCount: 4 },
      sharedWith: [],
      sharingUnavailable: false,
    });
  });

  it("adds the grants of the doc, each with its role", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, [
      toWeb,
      { granteeTeamId: "T3", role: "edit" },
      { granteeTeamId: "T2", role: "edit", archivedAt: 1 },
    ]);
    expect(value.sharedWith).toEqual([
      { teamKey: "WEB", role: "view" },
      { teamKey: "OPS", role: "edit" },
    ]);
  });

  it("is the same line for a viewer in the source team and one in the grantee team", async () => {
    const source = await audience({ viewer: "CS", teams: ["T1"] }, { scopeKey: "team:T1" }, [
      toWeb,
    ]);
    const grantee = await audience({ viewer: "LM", teams: ["T2"] }, { scopeKey: "team:T1" }, [
      toWeb,
    ]);
    expect(grantee).toEqual(source);
    expect(source.sharedWith).toEqual([{ teamKey: "WEB", role: "view" }]);
  });

  it("offline gives the scope part and flags the sharing list as unavailable", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, undefined);
    expect(value.team).toEqual({ key: "CORE", memberCount: 4 });
    expect(value.sharedWith).toEqual([]);
    expect(value.sharingUnavailable).toBe(true);
  });
});

describe("audienceCopy", () => {
  const describeLine = () => ({ line: "Members of CORE (4) · admins can read" });

  it("returns null while syncing", () => {
    expect(audienceCopy({ state: "syncing" }, { online: true, describe: describeLine })).toBeNull();
  });

  it("omits the offline note when online or when sharing is available", () => {
    const ready: Extract<DocAudience, { state: "ready" }> = {
      state: "ready",
      kind: "team",
      workspaceName: "Niway",
      team: { key: "CORE", memberCount: 4 },
      sharedWith: [],
      sharingUnavailable: true,
    };
    expect(audienceCopy(ready, { online: true, describe: describeLine })).toEqual({
      line: "Members of CORE (4) · admins can read",
    });
    expect(
      audienceCopy(
        { ...ready, sharingUnavailable: false },
        { online: false, describe: describeLine },
      ),
    ).toEqual({
      line: "Members of CORE (4) · admins can read",
    });
  });

  it("adds the offline note for a team doc whose sharing list is unavailable offline", () => {
    const ready: Extract<DocAudience, { state: "ready" }> = {
      state: "ready",
      kind: "team",
      workspaceName: "Niway",
      team: { key: "CORE", memberCount: 4 },
      sharedWith: [],
      sharingUnavailable: true,
    };
    expect(audienceCopy(ready, { online: false, describe: describeLine })).toEqual({
      line: "Members of CORE (4) · admins can read",
      note: "The sharing list needs a connection.",
    });
  });
});
