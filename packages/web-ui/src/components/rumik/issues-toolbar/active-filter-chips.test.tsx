import { render, screen, within } from "@testing-library/react";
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
});
