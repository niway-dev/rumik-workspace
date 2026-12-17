import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocAudience } from "../index";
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
  it("says everyone in the workspace for a ws doc, and only you for Private", async () => {
    expect(await audience({}, { scopeKey: "ws" }, [])).toMatchObject({
      kind: "workspace",
      line: "Everyone in Niway",
      sharingUnavailable: false,
    });
    expect(await audience({}, { scopeKey: "user:CS" }, [])).toMatchObject({
      kind: "private",
      line: "Only you",
      sharingUnavailable: false,
    });
  });

  it("counts the team's active members and says admins can read", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, []);
    expect(value).toMatchObject({ kind: "team", sharingUnavailable: false });
    // CS, AR, LM, SP: the suspended and the removed are not counted.
    expect(value.line).toBe("Members of CORE (4) · admins can read");
  });

  it("adds the grants of the doc, each with its role", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, [
      toWeb,
      { granteeTeamId: "T3", role: "edit" },
      { granteeTeamId: "T2", role: "edit", archivedAt: 1 },
    ]);
    expect(value.line).toBe(
      "Members of CORE (4) · admins can read · shared with WEB (view), OPS (edit)",
    );
    expect(value.parts).toHaveLength(3);
  });

  it("is the same line for a viewer in the source team and one in the grantee team", async () => {
    const source = await audience({ viewer: "CS", teams: ["T1"] }, { scopeKey: "team:T1" }, [
      toWeb,
    ]);
    const grantee = await audience({ viewer: "LM", teams: ["T2"] }, { scopeKey: "team:T1" }, [
      toWeb,
    ]);
    expect(grantee.line).toBe(source.line);
    expect(source.line).toBe("Members of CORE (4) · admins can read · shared with WEB (view)");
  });

  it("offline gives the scope part and flags the sharing list as unavailable", async () => {
    const value = await audience({}, { scopeKey: "team:T1" }, undefined);
    expect(value.line).toBe("Members of CORE (4) · admins can read");
    expect(value.sharingUnavailable).toBe(true);
  });
});
