import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SIDEBAR_WIDTH_STORAGE_KEY } from "../sidebar-width-preferences";
import {
  PANEL_LIMITS,
  PANEL_WIDTH_STORAGE_KEY,
  clampPanelWidth,
  getPanelWidth,
  resetPanelWidth,
  resetPanelWidthCache,
  setPanelWidth,
  usePanelWidth,
} from "./panel-width";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  resetPanelWidthCache();
});

describe("panel width limits", () => {
  it("is 272 by default and 220 to 480 when resized", () => {
    expect(PANEL_LIMITS).toEqual({ min: 220, max: 480, default: 272 });
  });

  it("keeps a width inside the limits and rounds it", () => {
    expect(clampPanelWidth(10)).toBe(220);
    expect(clampPanelWidth(9999)).toBe(480);
    expect(clampPanelWidth(300.4)).toBe(300);
  });

  it("uses the default for a value that is not a number", () => {
    expect(clampPanelWidth(Number.NaN)).toBe(272);
    expect(clampPanelWidth(Number.POSITIVE_INFINITY)).toBe(272);
  });
});

describe("panel width store", () => {
  it("defaults to 272 with nothing stored", () => {
    expect(getPanelWidth()).toBe(272);
  });

  it("stores a clamped width on this device and reads it back after a reload", () => {
    setPanelWidth(5000);
    expect(localStorage.getItem(PANEL_WIDTH_STORAGE_KEY)).toBe("480");
    resetPanelWidthCache();
    expect(getPanelWidth()).toBe(480);
  });

  it("ignores the old workspace and docs widths without an error", () => {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify({ workspace: 240, docs: 256 }));
    expect(getPanelWidth()).toBe(272);
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "not json");
    resetPanelWidthCache();
    expect(getPanelWidth()).toBe(272);
  });

  it("uses the default for a stored value that is not a number", () => {
    for (const raw of ["abc", "", "NaN", "{}", "null"]) {
      localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, raw);
      resetPanelWidthCache();
      expect(getPanelWidth()).toBe(272);
    }
  });

  it("clamps a stored value that is out of range", () => {
    localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "9000");
    expect(getPanelWidth()).toBe(480);
  });

  it("resets to the default width", () => {
    setPanelWidth(400);
    resetPanelWidth();
    expect(getPanelWidth()).toBe(272);
  });

  it("keeps the width for the session when storage refuses it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    setPanelWidth(300);
    expect(getPanelWidth()).toBe(300);
  });

  it("does not throw when storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(getPanelWidth()).toBe(272);
  });
});

describe("usePanelWidth", () => {
  function Probe() {
    return <span data-testid="width">{usePanelWidth()}</span>;
  }

  it("follows a drag at once and a second window through the storage event", () => {
    render(<Probe />);
    expect(screen.getByTestId("width").textContent).toBe("272");
    act(() => setPanelWidth(310));
    expect(screen.getByTestId("width").textContent).toBe("310");
    act(() => {
      localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, "350");
      window.dispatchEvent(new StorageEvent("storage", { key: PANEL_WIDTH_STORAGE_KEY }));
    });
    expect(screen.getByTestId("width").textContent).toBe("350");
  });
});
