import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterBar, type FilterBarProps } from "./filter-bar";

const base = (over: Partial<FilterBarProps> = {}): FilterBarProps => ({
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

describe("FilterBar (AC11)", () => {
  it("shows one control per field, with the number selected", () => {
    render(<FilterBar {...base()} />);
    expect(screen.getByText("Priority (1)")).toBeInTheDocument();
    expect(screen.getByText("Assignee")).toBeInTheDocument();
  });

  it("checks the selected options", () => {
    render(<FilterBar {...base()} />);
    expect(screen.getByRole("checkbox", { name: "Urgent" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "High" })).not.toBeChecked();
  });

  it("reports the whole new selection of a field when one option is checked", () => {
    const props = base();
    render(<FilterBar {...props} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "High" }));
    expect(props.onChange).toHaveBeenCalledWith("priority", ["1", "2"]);
  });

  it("reports an empty selection when the last option is unchecked", () => {
    const props = base();
    render(<FilterBar {...props} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Urgent" }));
    expect(props.onChange).toHaveBeenCalledWith("priority", []);
  });

  it("clears every filter at once, and only offers it when one is set", () => {
    const props = base();
    const { rerender } = render(<FilterBar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(props.onClear).toHaveBeenCalled();
    rerender(
      <FilterBar {...base({ groups: base().groups.map((g) => ({ ...g, selected: [] })) })} />,
    );
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});
