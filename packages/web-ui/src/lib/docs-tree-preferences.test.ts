import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDocsTreePreferences } from "./docs-tree-preferences";

describe("useDocsTreePreferences", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("starts with every folder shown and docs by name, the order the explorer always had", () => {
    const { result } = renderHook(() => useDocsTreePreferences());
    expect(result.current.compact).toBe(false);
    expect(result.current.sort).toBe("name");
  });

  it("keeps both choices on the device", () => {
    const { result, unmount } = renderHook(() => useDocsTreePreferences());
    act(() => {
      result.current.setCompact(true);
      result.current.setSort("updated");
    });
    expect(result.current).toMatchObject({ compact: true, sort: "updated" });
    expect(localStorage.getItem("rumik.docs.compact")).toBe("1");
    expect(localStorage.getItem("rumik.docs.sort")).toBe("updated");
    unmount();
    expect(renderHook(() => useDocsTreePreferences()).result.current).toMatchObject({
      compact: true,
      sort: "updated",
    });
  });

  it("still applies a choice when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useDocsTreePreferences());
    act(() => result.current.setSort("updated"));
    expect(result.current.sort).toBe("updated");
  });
});
