import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterMenu, type FilterMenuProps } from "./filter-menu";

const base = (over: Partial<FilterMenuProps> = {}): FilterMenuProps => ({
  groups: [
    {
      field: "priority",
      label: "Priority",
      options: [
        { value: "1", label: "Urgent" },
        { value: "2", label: "High" },
      ],
      selected: ["1"],
    },
    {
      field: "assignee",
      label: "Assignee",
      options: [{ value: "me", label: "Me" }],
      selected: [],
    },
  ],
  onChange: vi.fn(),
  onClear: vi.fn(),
  ...over,
});

const open = () => fireEvent.click(screen.getByRole("button", { name: "Filter" }));

describe("FilterMenu", () => {
  it("lists the fields in the popover and counts the values selected in each", () => {
    render(<FilterMenu {...base()} />);
    expect(screen.queryByRole("tab", { name: "Priority" })).toBeNull();
    open();
    expect(screen.getByRole("tab", { name: /Priority/ })).toHaveTextContent("1");
    expect(screen.getByRole("tab", { name: /Assignee/ })).not.toHaveTextContent(/\d/);
  });

  it("checks the selected options of the field it opens on", () => {
    render(<FilterMenu {...base()} />);
    open();
    expect(screen.getByRole("checkbox", { name: "Urgent" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("checkbox", { name: "High" })).toHaveAttribute("aria-checked", "false");
  });

  it("reports the whole new selection when an option is checked", () => {
    const props = base();
    render(<FilterMenu {...props} />);
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "High" }));
    expect(props.onChange).toHaveBeenCalledWith("priority", ["1", "2"]);
  });

  it("reports an empty selection when the last option is unchecked", () => {
    const props = base();
    render(<FilterMenu {...props} />);
    open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Urgent" }));
    expect(props.onChange).toHaveBeenCalledWith("priority", []);
  });

  it("moves to another field by hover and offers that field's options", () => {
    const props = base();
    render(<FilterMenu {...props} />);
    open();
    fireEvent.mouseEnter(screen.getByRole("tab", { name: /Assignee/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Me" }));
    expect(props.onChange).toHaveBeenCalledWith("assignee", ["me"]);
  });

  it("clears every filter at once, and offers it only when one is set", () => {
    const props = base();
    const { rerender } = render(<FilterMenu {...props} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(props.onClear).toHaveBeenCalled();
    rerender(
      <FilterMenu {...base({ groups: props.groups.map((g) => ({ ...g, selected: [] })) })} />,
    );
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("moves focus between options with the arrow keys", () => {
    render(<FilterMenu {...base()} />);
    open();
    const urgent = screen.getByRole("checkbox", { name: "Urgent" });
    urgent.focus();
    fireEvent.keyDown(urgent, { key: "ArrowDown" });
    expect(screen.getByRole("checkbox", { name: "High" })).toHaveFocus();
  });
});
