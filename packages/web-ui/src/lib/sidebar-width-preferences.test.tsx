import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_LIMITS,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampSidebarWidth,
  getSidebarWidth,
  resetSidebarWidth,
  resetSidebarWidthCache,
  setSidebarWidth,
  useSidebarWidth,
} from "./sidebar-width-preferences";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  resetSidebarWidthCache();
});

describe("sidebar width clamp", () => {
  it("keeps a width inside each sidebar's limits", () => {
    const { min, max } = SIDEBAR_LIMITS.docs;
    expect(clampSidebarWidth("docs", 10)).toBe(min);
    expect(clampSidebarWidth("docs", 9999)).toBe(max);
    expect(clampSidebarWidth("docs", 300.4)).toBe(300);
    expect(clampSidebarWidth("workspace", 9999)).toBe(SIDEBAR_LIMITS.workspace.max);
  });

  it("uses the default for a value that is not a number", () => {
    expect(clampSidebarWidth("docs", Number.NaN)).toBe(SIDEBAR_LIMITS.docs.default);
  });
});

describe("sidebar width store", () => {
  it("defaults to each sidebar's default width", () => {
    expect(getSidebarWidth("workspace")).toBe(SIDEBAR_LIMITS.workspace.default);
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.default);
  });

  it("stores a clamped width per device and keeps the other sidebar", () => {
    setSidebarWidth("docs", 300);
    setSidebarWidth("workspace", 5000);
    expect(JSON.parse(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY) ?? "null")).toEqual({
      docs: 300,
      workspace: SIDEBAR_LIMITS.workspace.max,
    });
    resetSidebarWidthCache();
    expect(getSidebarWidth("docs")).toBe(300);
  });

  it("resets one sidebar to its default", () => {
    setSidebarWidth("docs", 400);
    resetSidebarWidth("docs");
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.default);
  });

  it("falls back per field when the stored value is wrong or not JSON", () => {
    localStorage.setItem(
      SIDEBAR_WIDTH_STORAGE_KEY,
      JSON.stringify({ docs: "wide", workspace: 9999 }),
    );
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.default);
    expect(getSidebarWidth("workspace")).toBe(SIDEBAR_LIMITS.workspace.max);
    resetSidebarWidthCache();
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "{not json");
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.default);
  });

  it("keeps the width for this page when storage refuses it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => setSidebarWidth("docs", 320)).not.toThrow();
    expect(getSidebarWidth("docs")).toBe(320);
  });

  it("re-renders a sidebar on change and follows another window's storage event", () => {
    function Probe() {
      return <span data-testid="w">{useSidebarWidth("docs")}</span>;
    }
    render(<Probe />);
    expect(screen.getByTestId("w").textContent).toBe("256");
    act(() => setSidebarWidth("docs", 310));
    expect(screen.getByTestId("w").textContent).toBe("310");
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify({ docs: 350 }));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: SIDEBAR_WIDTH_STORAGE_KEY }));
    });
    expect(screen.getByTestId("w").textContent).toBe("350");
  });
});
