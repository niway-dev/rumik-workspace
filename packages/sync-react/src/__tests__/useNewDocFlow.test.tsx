import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DocsExplorer } from "../index";
import { useNewDocFlow } from "../index";

const readyExplorer = (
  sections: Extract<DocsExplorer, { state: "ready" }>["sections"],
): DocsExplorer => ({
  state: "ready",
  complete: true,
  memberId: "m1",
  sections,
  teams: [{ id: "t1", key: "CORE", name: "Core" }],
  memberTeams: [{ id: "t1", key: "CORE", name: "Core" }],
  docs: [],
  folders: [],
  grants: [],
  teamNames: { t1: "Core" },
});

const defaultSections: Extract<DocsExplorer, { state: "ready" }>["sections"] = [
  { kind: "drafts", title: "Private", scopeKey: "user:m1", nodes: [] },
  { kind: "team", title: "CORE", teamName: "Core", scopeKey: "team:t1", nodes: [] },
  { kind: "workspace", title: "Workspace", scopeKey: "ws", nodes: [] },
];

describe("useNewDocFlow", () => {
  it("picks Private in workspace docs and the team section in team docs", () => {
    const explorer = readyExplorer(defaultSections);
    const base = {
      explorer,
      createDoc: vi.fn(async () => "d1"),
      onCreated: vi.fn(),
      onError: vi.fn(),
      markFocus: vi.fn(),
    };

    const ws = renderHook(() => useNewDocFlow(base));
    expect(ws.result.current.section?.scopeKey).toBe("user:m1");

    const teamById = renderHook(() => useNewDocFlow({ ...base, teamId: "t1" }));
    expect(teamById.result.current.section?.scopeKey).toBe("team:t1");

    const teamByBoth = renderHook(() => useNewDocFlow({ ...base, teamKey: "CORE", teamId: "t1" }));
    expect(teamByBoth.result.current.section?.scopeKey).toBe("team:t1");
  });

  it("waits when teamKey is set but teamId has not resolved yet, and fires a queued request once ready", async () => {
    const createDoc = vi.fn(async () => "doc-new");
    const onCreated = vi.fn();
    const markFocus = vi.fn();
    const onError = vi.fn();

    const explorer = readyExplorer(defaultSections);
    const { result, rerender } = renderHook(
      ({ teamId }: { teamId?: string }) =>
        useNewDocFlow({
          explorer,
          teamKey: "CORE",
          ...(teamId === undefined ? {} : { teamId }),
          createDoc,
          onCreated,
          onError,
          markFocus,
        }),
      { initialProps: { teamId: undefined as string | undefined } },
    );

    expect(result.current.section).toBeUndefined();

    act(() => {
      result.current.createHere();
    });
    expect(createDoc).not.toHaveBeenCalled();

    rerender({ teamId: "t1" });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.section?.scopeKey).toBe("team:t1");
    expect(createDoc).toHaveBeenCalledTimes(1);
    expect(createDoc).toHaveBeenCalledWith({ scopeKey: "team:t1" });
    expect(markFocus).toHaveBeenCalledWith("doc-new");
    expect(onCreated).toHaveBeenCalledWith("doc-new");
    expect(onError).not.toHaveBeenCalled();
  });

  it("ignores a second create call while the first is in flight and unlocks afterwards", async () => {
    let finishFirst!: (id: string) => void;
    const createDoc = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockResolvedValueOnce("doc-2");
    const onCreated = vi.fn();
    const markFocus = vi.fn();
    const onBeforeCreate = vi.fn();

    const { result } = renderHook(() =>
      useNewDocFlow({
        explorer: readyExplorer(defaultSections),
        createDoc,
        onCreated,
        onBeforeCreate,
        onError: vi.fn(),
        markFocus,
      }),
    );

    act(() => {
      result.current.createAt({ scopeKey: "ws" });
      result.current.createAt({ scopeKey: "ws", folderId: "f1" });
    });
    expect(createDoc).toHaveBeenCalledTimes(1);
    expect(onBeforeCreate).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishFirst("doc-1");
      await Promise.resolve();
    });
    expect(markFocus).toHaveBeenCalledWith("doc-1");
    expect(onCreated).toHaveBeenCalledWith("doc-1");

    await act(async () => {
      result.current.createAt({ scopeKey: "ws", folderId: "f1" });
      await Promise.resolve();
    });
    expect(createDoc).toHaveBeenCalledTimes(2);
    expect(createDoc).toHaveBeenLastCalledWith({ scopeKey: "ws", folderId: "f1" });
  });

  it("reports errors and releases the guard when createDoc fails", async () => {
    const failure = new Error("offline");
    const createDoc = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce("doc-ok");
    const onError = vi.fn();
    const onCreated = vi.fn();
    const markFocus = vi.fn();

    const { result } = renderHook(() =>
      useNewDocFlow({
        explorer: readyExplorer(defaultSections),
        createDoc,
        onCreated,
        onError,
        markFocus,
      }),
    );

    await act(async () => {
      result.current.createAt({ scopeKey: "user:m1" });
      await Promise.resolve();
    });

    expect(onError).toHaveBeenCalledWith(failure);
    expect(markFocus).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();

    await act(async () => {
      result.current.createAt({ scopeKey: "user:m1" });
      await Promise.resolve();
    });
    expect(createDoc).toHaveBeenCalledTimes(2);
    expect(onCreated).toHaveBeenCalledWith("doc-ok");
  });

  it("reports errors and releases the guard when onBeforeCreate throws", async () => {
    const failure = new Error("before failed");
    const onBeforeCreate = vi.fn().mockImplementationOnce(() => {
      throw failure;
    });
    const createDoc = vi.fn(async () => "doc-after");
    const onError = vi.fn();
    const onCreated = vi.fn();
    const markFocus = vi.fn();

    const { result } = renderHook(() =>
      useNewDocFlow({
        explorer: readyExplorer(defaultSections),
        createDoc,
        onBeforeCreate,
        onCreated,
        onError,
        markFocus,
      }),
    );

    await act(async () => {
      result.current.createAt({ scopeKey: "user:m1" });
      await Promise.resolve();
    });

    expect(onError).toHaveBeenCalledWith(failure);
    expect(createDoc).not.toHaveBeenCalled();

    await act(async () => {
      result.current.createAt({ scopeKey: "user:m1" });
      await Promise.resolve();
    });

    expect(createDoc).toHaveBeenCalledTimes(1);
    expect(markFocus).toHaveBeenCalledWith("doc-after");
    expect(onCreated).toHaveBeenCalledWith("doc-after");
  });
});
