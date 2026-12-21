import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DisplayMenu, type DisplayMenuProps } from "./display-menu";

const base = (over: Partial<DisplayMenuProps> = {}): DisplayMenuProps => ({
  groupBy: "status",
  orderBy: "manual",
  onChange: vi.fn(),
  ...over,
});

const open = () => fireEvent.click(screen.getByRole("button", { name: "Display" }));

describe("DisplayMenu", () => {
  it("edits grouping and ordering with radio controls, never a native select", () => {
    const props = base();
    const { container } = render(<DisplayMenu {...props} />);
    open();
    const grouping = within(screen.getByRole("radiogroup", { name: "Grouping" }));
    expect(grouping.getByRole("radio", { name: /^Status/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(grouping.getByRole("radio", { name: /^Priority/ }));
    expect(props.onChange).toHaveBeenCalledWith({ groupBy: "priority" });
    const ordering = within(screen.getByRole("radiogroup", { name: "Ordering" }));
    expect(ordering.getByRole("radio", { name: /^Manual/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(ordering.getByRole("radio", { name: /^Due date/ }));
    expect(props.onChange).toHaveBeenCalledWith({ orderBy: "dueDate" });
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector("[data-slot='native-select']")).toBeNull();
  });

  it("sets or clears the current team's default view", async () => {
    const onSetDefault = vi.fn().mockResolvedValue(undefined);
    const onClearDefault = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <DisplayMenu {...base({ isDefault: false, onSetDefault, onClearDefault })} />,
    );
    open();
    expect(screen.queryByRole("button", { name: "Clear default view" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set as default view" }));
    await waitFor(() => expect(onSetDefault).toHaveBeenCalledTimes(1));

    rerender(<DisplayMenu {...base({ isDefault: true, onSetDefault, onClearDefault })} />);
    expect(screen.getByRole("button", { name: "Clear default view" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear default view" }));
    await waitFor(() => expect(onClearDefault).toHaveBeenCalledTimes(1));
  });

  it("offers Save changes only when the draft can update an editable view", async () => {
    const onSaveChanges = vi.fn().mockResolvedValue(undefined);
    const props = base({ canSaveChanges: true, onSaveChanges });
    render(<DisplayMenu {...props} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSaveChanges).toHaveBeenCalledTimes(1));
  });

  it("hides save actions until the draft differs", () => {
    render(<DisplayMenu {...base()} />);
    open();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as new view" })).toBeNull();
  });

  it("saves as a new view with a name and visibility choice", async () => {
    const onSaveAsNew = vi.fn().mockResolvedValue(undefined);
    render(<DisplayMenu {...base({ canSaveAsNew: true, canShare: true, onSaveAsNew })} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Save as new view" }));
    fireEvent.change(screen.getByLabelText("New view name"), {
      target: { value: "Team urgent" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Shared with team" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaveAsNew).toHaveBeenCalledWith("Team urgent", "team"));
  });

  it("does not submit a second time when Enter is pressed while saving", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onSaveAsNew = vi.fn().mockReturnValue(pending);
    render(<DisplayMenu {...base({ canSaveAsNew: true, onSaveAsNew })} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Save as new view" }));
    const input = screen.getByLabelText("New view name");
    fireEvent.change(input, { target: { value: "Team urgent" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSaveAsNew).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await pending;
    });
  });
});
