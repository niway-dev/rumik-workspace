import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  branchNameOf,
  copyIssueBranch,
  isCopyBranchShortcut,
  useAutoStartOnBranchCopy,
  type CopyBranchInput,
} from "../index";

const statuses = [
  { id: "backlog", category: "backlog", position: 0 },
  { id: "todo", category: "unstarted", position: 1 },
  { id: "doing", category: "started", position: 2 },
  { id: "done", category: "completed", position: 3 },
] as const;

function input(overrides: Partial<CopyBranchInput> = {}): CopyBranchInput {
  return {
    key: "RMK-12",
    title: "Sign in on desktop",
    labelNames: [],
    teamKey: "WEB",
    template: null,
    statusCategory: "backlog",
    statuses,
    autoStart: true,
    canWrite: true,
    start: vi.fn(async () => {}),
    ...overrides,
  };
}

let clipboard: string | null;
beforeEach(() => {
  clipboard = null;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboard = text;
      },
    },
  });
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("isCopyBranchShortcut", () => {
  const base = {
    code: "Period",
    key: ">",
    shiftKey: true,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
  };
  it("matches Cmd+Shift+. and Ctrl+Shift+.", () => {
    expect(isCopyBranchShortcut({ ...base, metaKey: true })).toBe(true);
    expect(isCopyBranchShortcut({ ...base, ctrlKey: true })).toBe(true);
    expect(isCopyBranchShortcut({ ...base, ctrlKey: true, code: "", key: "." })).toBe(true);
  });
  it("rejects a missing modifier, no shift, or alt", () => {
    expect(isCopyBranchShortcut(base)).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, shiftKey: false })).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, altKey: true })).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, code: "KeyA", key: "a" })).toBe(false);
  });
});

describe("branchNameOf", () => {
  it("uses the workspace template, the team key and the labels", () => {
    expect(branchNameOf(input())).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(branchNameOf(input({ labelNames: ["Bug"] }))).toBe("fix/rmk-12-sign-in-on-desktop");
    expect(branchNameOf(input({ template: "{team}/{KEY}-{slug}" }))).toBe(
      "web/RMK-12-sign-in-on-desktop",
    );
  });
  it("has no name for a draft issue", () => {
    expect(branchNameOf(input({ key: null }))).toBeNull();
  });
});

describe("copyIssueBranch", () => {
  it("copies the name and starts a backlog issue when the toggle is on and the caller can write", async () => {
    const start = vi.fn(async () => {});
    const result = await copyIssueBranch(input({ start }));
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(result).toEqual({ name: "feat/rmk-12-sign-in-on-desktop", started: true });
    expect(start).toHaveBeenCalledWith("doing");
  });

  it("starts an unstarted issue too", async () => {
    const start = vi.fn(async () => {});
    await copyIssueBranch(input({ statusCategory: "unstarted", start }));
    expect(start).toHaveBeenCalledWith("doing");
  });

  it.each(["started", "review", "completed", "canceled"] as const)(
    "never moves a %s issue",
    async (statusCategory) => {
      const start = vi.fn(async () => {});
      const result = await copyIssueBranch(input({ statusCategory, start }));
      expect(start).not.toHaveBeenCalled();
      expect(result.started).toBe(false);
      expect(clipboard).not.toBeNull();
    },
  );

  it("does not move the issue when the toggle is off", async () => {
    const start = vi.fn(async () => {});
    await copyIssueBranch(input({ autoStart: false, start }));
    expect(start).not.toHaveBeenCalled();
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
  });

  it("a read-only caller copies without error and without moving the issue", async () => {
    const start = vi.fn(async () => {});
    const result = await copyIssueBranch(input({ canWrite: false, start }));
    expect(start).not.toHaveBeenCalled();
    expect(result).toEqual({ name: "feat/rmk-12-sign-in-on-desktop", started: false });
  });

  it("keeps the copied name when the move fails and reports the error", async () => {
    const boom = new Error("offline");
    const result = await copyIssueBranch(
      input({
        start: async () => {
          throw boom;
        },
      }),
    );
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(result).toMatchObject({ started: false, startError: boom });
  });

  it("refuses a draft issue and copies nothing", async () => {
    await expect(copyIssueBranch(input({ key: null }))).rejects.toThrow(/draft/i);
    expect(clipboard).toBeNull();
  });

  it("falls back to the legacy copy when the async clipboard is refused", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    await copyIssueBranch(input({ autoStart: false }));
    expect(exec).toHaveBeenCalledWith("copy");
  });
});

describe("useAutoStartOnBranchCopy", () => {
  it("defaults to off, persists, and updates every reader", () => {
    const first = renderHook(() => useAutoStartOnBranchCopy());
    const second = renderHook(() => useAutoStartOnBranchCopy());
    expect(first.result.current[0]).toBe(false);
    act(() => first.result.current[1](true));
    expect(first.result.current[0]).toBe(true);
    expect(second.result.current[0]).toBe(true);
    expect(localStorage.getItem("rumik.autoStartOnBranchCopy")).toBe("true");
    act(() => second.result.current[1](false));
    expect(first.result.current[0]).toBe(false);
  });
});
