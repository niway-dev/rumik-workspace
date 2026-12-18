import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  SIDEBAR_LIMITS,
  getSidebarWidth,
  resetSidebarWidthCache,
  setSidebarWidth,
} from "../../lib/sidebar-width-preferences";
import { RESIZE_STEP, RESIZE_STEP_LARGE, SidebarResizeHandle } from "./sidebar-resize-handle";

afterEach(() => {
  localStorage.clear();
  resetSidebarWidthCache();
});

const setup = () => {
  render(<SidebarResizeHandle id="docs" label="Resize docs explorer" />);
  return screen.getByRole("separator", { name: "Resize docs explorer" });
};

describe("SidebarResizeHandle", () => {
  it("is a focusable vertical separator that reports its range", () => {
    const handle = setup();
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe(String(SIDEBAR_LIMITS.docs.default));
    expect(handle.getAttribute("aria-valuemin")).toBe(String(SIDEBAR_LIMITS.docs.min));
    expect(handle.getAttribute("aria-valuemax")).toBe(String(SIDEBAR_LIMITS.docs.max));
  });

  it("resizes with the arrow keys, a larger step with Shift", () => {
    const handle = setup();
    const start = SIDEBAR_LIMITS.docs.default;
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(getSidebarWidth("docs")).toBe(start + RESIZE_STEP);
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(getSidebarWidth("docs")).toBe(start + RESIZE_STEP - RESIZE_STEP_LARGE);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(getSidebarWidth("docs")));
  });

  it("stops at the limits and jumps to them with Home and End", () => {
    const handle = setup();
    fireEvent.keyDown(handle, { key: "End" });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.max);
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.max);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.min);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.min);
  });

  it("resets the default width on a double click", () => {
    const handle = setup();
    act(() => setSidebarWidth("docs", 400));
    fireEvent.doubleClick(handle);
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.default);
  });

  it("follows a pointer drag, clamped, and stops after the pointer is released", () => {
    const handle = setup();
    const start = SIDEBAR_LIMITS.docs.default;
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 });
    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 140 }));
    });
    expect(getSidebarWidth("docs")).toBe(start + 40);
    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 9000 }));
    });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.max);
    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup"));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 0 }));
    });
    expect(getSidebarWidth("docs")).toBe(SIDEBAR_LIMITS.docs.max);
  });
});
