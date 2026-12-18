import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ActiveFilterChips } from "./active-filter-chips";

describe("ActiveFilterChips", () => {
  it("renders the field's icon in the chip before the field name", () => {
    render(
      <ActiveFilterChips
        onChange={vi.fn()}
        groups={[
          {
            field: "assignee",
            label: "Assignee",
            options: [{ value: "me", label: "Me" }],
            selected: ["me"],
          },
        ]}
      />,
    );
    const chip = screen.getByRole("listitem");
    expect(within(chip).getByText("Assignee")).toBeInTheDocument();
    expect(chip.querySelector("svg.lucide-user")).not.toBeNull();
    expect(
      within(chip).getByRole("button", { name: "Remove Assignee filter" }),
    ).toBeInTheDocument();
  });

  it("renders no chip for a field with nothing selected", () => {
    const { container } = render(
      <ActiveFilterChips
        onChange={vi.fn()}
        groups={[{ field: "assignee", label: "Assignee", options: [], selected: [] }]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  const status = {
    field: "statusIds",
    label: "Status",
    options: [
      { value: "s1", label: "Todo", category: "unstarted" as const },
      { value: "s2", label: "In Progress", category: "started" as const },
      { value: "s3", label: "Done", category: "completed" as const },
    ],
    selected: ["s2"],
  };

  it("draws the selected value's glyph next to its name", () => {
    render(<ActiveFilterChips onChange={vi.fn()} groups={[status]} />);
    const value = screen.getByRole("button", { name: /Status: In Progress/ });
    expect(within(value).getByText("In Progress")).toBeInTheDocument();
    expect(value.querySelector("svg circle")).not.toBeNull();
  });

  it("opens the field's picker from the value, selected first, and adds a value", async () => {
    const onChange = vi.fn();
    render(<ActiveFilterChips onChange={onChange} groups={[status]} />);
    fireEvent.click(screen.getByRole("button", { name: /Status: In Progress/ }));
    const picker = await screen.findByRole("group", { name: "Status values" });
    const boxes = within(picker).getAllByRole("checkbox");
    expect(boxes.map((box) => box.textContent)).toEqual(["In Progress", "Todo", "Done"]);
    expect(boxes[0]).toHaveAttribute("aria-checked", "true");
    fireEvent.click(boxes[2]!);
    expect(onChange).toHaveBeenCalledWith("statusIds", ["s2", "s3"]);
  });

  it("narrows the picker to the values whose name matches the search", async () => {
    render(<ActiveFilterChips onChange={vi.fn()} groups={[status]} />);
    fireEvent.click(screen.getByRole("button", { name: /Status: In Progress/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Filter Status values" }), {
      target: { value: "do" },
    });
    const picker = screen.getByRole("group", { name: "Status values" });
    expect(
      within(picker)
        .getAllByRole("checkbox")
        .map((box) => box.textContent),
    ).toEqual(["Todo", "Done"]);
  });
  it("keeps the chip and its picker open when the last value is unchecked", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<ActiveFilterChips onChange={onChange} groups={[status]} />);
    fireEvent.click(screen.getByRole("button", { name: /Status: In Progress/ }));
    const picker = await screen.findByRole("group", { name: "Status values" });
    fireEvent.click(within(picker).getAllByRole("checkbox")[0]!);
    expect(onChange).toHaveBeenCalledWith("statusIds", []);
    rerender(<ActiveFilterChips onChange={onChange} groups={[{ ...status, selected: [] }]} />);
    expect(screen.getByRole("group", { name: "Status values" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Status: No values. Change values" }),
    ).toHaveTextContent("No values");
  });
});
