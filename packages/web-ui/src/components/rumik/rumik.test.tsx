import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SidebarItem } from "./sidebar-item";
import { SyncStatus } from "./sync-status";

describe("SidebarItem", () => {
  it("marks the current page", () => {
    render(<SidebarItem label="Issues" href="/issues" selected />);
    expect(screen.getByRole("link", { name: "Issues" })).toHaveAttribute("aria-current", "page");
  });

  it("hides a zero count", () => {
    render(<SidebarItem label="Inbox" href="/inbox" count={0} />);
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("renders through the render prop", () => {
    render(
      <SidebarItem
        label="Projects"
        href="/projects"
        selected
        render={<span data-testid="custom" role="link" />}
      />,
    );
    const el = screen.getByTestId("custom");
    expect(el.tagName).toBe("SPAN");
    expect(el).toHaveAttribute("aria-current", "page");
    expect(el).toHaveTextContent("Projects");
  });

  it("renders a button without href", () => {
    render(<SidebarItem label="Search" onClick={() => {}} />);
    const el = screen.getByRole("button", { name: "Search" });
    expect(el).toHaveAttribute("type", "button");
  });

  it("does not put type on a rendered anchor without href", () => {
    render(<SidebarItem label="Docs" render={<a data-testid="anchor" />} />);
    expect(screen.getByTestId("anchor")).not.toHaveAttribute("type");
  });
});

describe("SyncStatus", () => {
  it("announces its label", () => {
    render(<SyncStatus state="synced" label="Synced · r5 · 0 ms" />);
    expect(screen.getByRole("status")).toHaveTextContent("Synced · r5 · 0 ms");
  });
});
