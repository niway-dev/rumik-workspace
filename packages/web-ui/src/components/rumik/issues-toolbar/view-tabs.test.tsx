import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ViewTabs, type ViewTabsProps } from "./view-tabs";

const base = (over: Partial<ViewTabsProps> = {}): ViewTabsProps => ({
  presets: [
    { id: "all-issues", label: "All issues" },
    { id: "needs-attention", label: "Needs attention" },
    { id: "my-active-work", label: "My active work" },
  ],
  views: [
    { id: "v1", label: "Urgent bugs", newer: false, scope: "personal" },
    { id: "v2", label: "Shared", newer: false, scope: "team", readOnly: true },
  ],
  counts: { "needs-attention": 9, "my-active-work": null },
  selectedId: "all-issues",
  onSelect: vi.fn(),
  onAdd: vi.fn(),
  ...over,
});

describe("ViewTabs", () => {
  it("lists presets, then saved views, and marks the selected tab", () => {
    render(<ViewTabs {...base()} />);
    const tabs = within(screen.getByRole("group", { name: "Views" }))
      .getAllByRole("button")
      .filter((tab) => tab.hasAttribute("aria-pressed"))
      .map((tab) => tab.textContent);
    expect(tabs[0]).toBe("All issues");
    expect(tabs).toHaveLength(5);
    expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("shows counts only where given, and distinguishes private from shared tabs", () => {
    render(<ViewTabs {...base()} />);
    expect(screen.getByRole("button", { name: /Needs attention/ })).toHaveTextContent("9");
    expect(screen.getByRole("button", { name: "All issues" })).not.toHaveTextContent(/\d/);
    expect(screen.getByRole("button", { name: /My active work/ })).toBeInTheDocument();
    expect(document.querySelectorAll("[data-private]")).toHaveLength(2);
    const shared = screen.getByRole("button", { name: "Shared" });
    expect(shared).toHaveAttribute("data-shared", "");
    expect(shared).toHaveAttribute("data-scope", "team");
    expect(shared).toHaveAttribute("title", "Shared (shared with team)");
    expect(screen.getByRole("button", { name: "Urgent bugs" })).toHaveAttribute(
      "data-scope",
      "personal",
    );
  });

  it("selects a tab by its id", () => {
    const props = base();
    render(<ViewTabs {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Urgent bugs" }));
    expect(props.onSelect).toHaveBeenCalledWith("v1");
  });

  it("forks a new view with the plus button", () => {
    const props = base();
    render(<ViewTabs {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "New view from the current filters" }));
    expect(props.onAdd).toHaveBeenCalled();
  });

  it("keeps every tab in one scroll track and pins + outside it", () => {
    const { container } = render(<ViewTabs {...base()} />);
    const track = container.querySelector("[data-view-tabs-track]");
    expect(track).not.toBeNull();
    const group = screen.getByRole("group", { name: "Views" });
    const tabs = within(group)
      .getAllByRole("button")
      .filter((tab) => tab.hasAttribute("aria-pressed"));
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) expect(track).toContainElement(tab);
    const add = screen.getByRole("button", { name: "New view from the current filters" });
    expect(track).not.toContainElement(add);
    expect(group).toContainElement(add);
  });

  it("scrolls the selected tab into view when the selection changes", () => {
    const scrollIntoView = vi.fn();
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    try {
      const props = base();
      const { rerender } = render(<ViewTabs {...props} selectedId="all-issues" />);
      scrollIntoView.mockClear();

      rerender(<ViewTabs {...props} selectedId="v2" />);

      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(
        screen.getByRole("button", { name: "Shared" }),
      );
    } finally {
      if (original === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      else Object.defineProperty(Element.prototype, "scrollIntoView", original);
    }
  });
});
