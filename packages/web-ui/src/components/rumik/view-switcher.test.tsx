import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ViewSwitcher, type ViewSwitcherProps } from "./view-switcher";

const base = (over: Partial<ViewSwitcherProps> = {}): ViewSwitcherProps => ({
  presets: [
    { id: "all-issues", label: "All issues" },
    { id: "active", label: "Active" },
  ],
  views: [
    { id: "v1", label: "Urgent bugs", newer: false },
    { id: "v2", label: "From the future", newer: true },
  ],
  selectedId: "all-issues",
  ready: true,
  canSave: true,
  onSelect: vi.fn(),
  onSave: vi.fn().mockResolvedValue(undefined),
  onRename: vi.fn().mockResolvedValue(undefined),
  onArchive: vi.fn().mockResolvedValue(undefined),
  ...over,
});

describe("ViewSwitcher (AC11)", () => {
  it("lists the presets, then the saved views, and marks the selected one", () => {
    render(<ViewSwitcher {...base()} />);
    const names = screen.getAllByRole("button", { pressed: undefined }).map((b) => b.textContent);
    expect(names.slice(0, 4)).toEqual(["All issues", "Active", "Urgent bugs", "From the future"]);
    expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("selects a view without saving anything", () => {
    const props = base();
    render(<ViewSwitcher {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Urgent bugs" }));
    expect(props.onSelect).toHaveBeenCalledWith("v1");
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("saves the current filters under a trimmed name and refuses a blank one", async () => {
    const props = base();
    render(<ViewSwitcher {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/name/i);
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: " Mine " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith("Mine"));
    expect(screen.queryByLabelText("View name")).toBeNull();
  });

  it("hides Save as view when there is nothing to save", () => {
    render(<ViewSwitcher {...base({ canSave: false })} />);
    expect(screen.queryByRole("button", { name: "Save as view" })).toBeNull();
  });

  it("renames and archives only a saved view, archiving after a confirmation", async () => {
    const props = base({ selectedId: "v1" });
    render(<ViewSwitcher {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "Bugs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(props.onRename).toHaveBeenCalledWith("v1", "Bugs"));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(props.onArchive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm archive" }));
    await waitFor(() => expect(props.onArchive).toHaveBeenCalledWith("v1"));
  });

  it("offers no rename or archive on a team's shared view", () => {
    render(
      <ViewSwitcher
        {...base({
          selectedId: "v1",
          views: [{ id: "v1", label: "Shared", newer: false, readOnly: true }],
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("offers no rename or archive on a preset", () => {
    render(<ViewSwitcher {...base()} />);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("explains a view made by a newer version, and only lets it be archived (AC6)", () => {
    render(<ViewSwitcher {...base({ selectedId: "v2", canSave: false })} />);
    expect(screen.getByRole("status")).toHaveTextContent(/newer version/i);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
  });

  it("shows an error when saving fails and keeps the form open", async () => {
    const props = base({ onSave: vi.fn().mockRejectedValue(new Error("Offline")) });
    render(<ViewSwitcher {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(screen.getByLabelText("View name")).toBeInTheDocument();
  });

  it("disables saving until the views are ready", () => {
    render(<ViewSwitcher {...base({ ready: false })} />);
    expect(screen.getByRole("button", { name: "Save as view" })).toBeDisabled();
  });
});
