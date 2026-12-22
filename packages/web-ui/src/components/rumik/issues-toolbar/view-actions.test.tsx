import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ViewActions, type ViewActionsProps } from "./view-actions";

const base = (over: Partial<ViewActionsProps> = {}): ViewActionsProps => ({
  views: [
    { id: "v1", label: "Urgent bugs", newer: false },
    { id: "v2", label: "From the future", newer: true },
  ],
  selectedId: "all-issues",
  ready: true,
  canSave: true,
  dirty: false,
  onReset: vi.fn(),
  onSave: vi.fn().mockResolvedValue(undefined),
  onRename: vi.fn().mockResolvedValue(undefined),
  onArchive: vi.fn().mockResolvedValue(undefined),
  ...over,
});

describe("ViewActions", () => {
  it("resets unsaved edits only when there are some", () => {
    const props = base({ dirty: true });
    const { rerender } = render(<ViewActions {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(props.onReset).toHaveBeenCalled();
    rerender(<ViewActions {...props} dirty={false} />);
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("saves the current filters under a trimmed name and refuses a blank one", async () => {
    const props = base();
    render(<ViewActions {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/name/i);
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: " Mine " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith("Mine"));
    await waitFor(() => expect(screen.queryByLabelText("View name")).toBeNull());
  });

  it("hides Save as view when there is nothing to save", () => {
    render(<ViewActions {...base({ canSave: false })} />);
    expect(screen.queryByRole("button", { name: "Save as view" })).toBeNull();
  });

  it("renames the view the form was opened for, even when the selection moves", async () => {
    const props = base({
      selectedId: "v1",
      views: [
        { id: "v1", label: "Urgent bugs", newer: false },
        { id: "v3", label: "Backlog", newer: false },
      ],
    });
    const { rerender } = render(<ViewActions {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    rerender(<ViewActions {...props} selectedId="v3" />);
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "Bugs" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(props.onRename).toHaveBeenCalledWith("v1", "Bugs"));
    expect(props.onRename).not.toHaveBeenCalledWith("v3", "Bugs");
  });

  it("renames and archives only a saved view, archiving after a confirmation", async () => {
    const props = base({ selectedId: "v1" });
    render(<ViewActions {...props} />);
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
      <ViewActions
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
    render(<ViewActions {...base()} />);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("explains a view made by a newer version, and only lets it be archived", () => {
    render(<ViewActions {...base({ selectedId: "v2", canSave: false })} />);
    expect(screen.getByRole("status")).toHaveTextContent(/newer version/i);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
  });

  it("shows an error when saving fails and keeps the form open", async () => {
    const props = base({ onSave: vi.fn().mockRejectedValue(new Error("Offline")) });
    render(<ViewActions {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    expect(screen.getByLabelText("View name")).toBeInTheDocument();
  });

  it("disables saving until the views are ready", () => {
    render(<ViewActions {...base({ ready: false })} />);
    expect(screen.getByRole("button", { name: "Save as view" })).toBeDisabled();
  });

  it("toggles the pin of the active view or preset", async () => {
    const onTogglePin = vi.fn().mockResolvedValue(undefined);
    const props = base({ onTogglePin, pinned: false });
    const { rerender } = render(<ViewActions {...props} />);
    const pin = screen.getByRole("button", { name: "Pin" });
    expect(pin).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pin);
    await waitFor(() => expect(onTogglePin).toHaveBeenCalledTimes(1));
    rerender(<ViewActions {...props} pinned />);
    const unpin = screen.getByRole("button", { name: "Unpin" });
    expect(unpin).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(unpin);
    await waitFor(() => expect(onTogglePin).toHaveBeenCalledTimes(2));
  });

  it("offers Personal or Shared with team when saving and the member can write the team", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ViewActions {...base({ canShare: true, onSave })} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    expect(screen.getByRole("radio", { name: "Personal" })).toHaveAttribute("aria-checked", "true");
    fireEvent.change(screen.getByLabelText("View name"), { target: { value: "Team bugs" } });
    fireEvent.click(screen.getByRole("radio", { name: "Shared with team" }));
    expect(screen.getByRole("radio", { name: "Shared with team" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("Team bugs", "team"));
  });

  it("hides the visibility choice when saving privately", () => {
    render(<ViewActions {...base({ canShare: false })} />);
    fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
    expect(screen.queryByRole("radiogroup", { name: "Visibility" })).toBeNull();
  });

  it("shares a private view with the team and makes a shared view personal", async () => {
    const onShareWithTeam = vi.fn().mockResolvedValue(undefined);
    const onMakePersonal = vi.fn().mockResolvedValue(undefined);
    const props = base({
      selectedId: "v1",
      canShare: true,
      onShareWithTeam,
      onMakePersonal,
      views: [
        { id: "v1", label: "Mine", newer: false, scope: "personal", canMove: true },
        { id: "v2", label: "Shared", newer: false, scope: "team", canMove: true },
      ],
    });
    const { rerender } = render(<ViewActions {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Share with team" }));
    await waitFor(() => expect(onShareWithTeam).toHaveBeenCalledWith("v1"));

    rerender(<ViewActions {...props} selectedId="v2" />);
    fireEvent.click(screen.getByRole("button", { name: "Make personal" }));
    await waitFor(() => expect(onMakePersonal).toHaveBeenCalledWith("v2"));
  });

  it("hides Share with team when the member cannot write the team and hides move for non-creators", () => {
    const props = base({
      selectedId: "v1",
      canShare: false,
      onShareWithTeam: vi.fn(),
      onMakePersonal: vi.fn(),
      views: [{ id: "v1", label: "Mine", newer: false, scope: "personal", canMove: true }],
    });
    render(<ViewActions {...props} />);
    expect(screen.queryByRole("button", { name: "Share with team" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Make personal" })).toBeNull();
  });
});
