import { projectAppearance } from "@rumik/domain/constants";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IssuePeek,
  IssuePeekActivity,
  IssuePeekProperties,
  IssuePeekTitle,
  type IssuePeekPropertiesProps,
} from "./issue-peek";
import { peekAssigneeOptions, peekEstimateOptions, peekProjectOptions } from "./peek-options";

afterEach(() => {
  cleanup();
});

describe("IssuePeekTitle", () => {
  it("saves the trimmed title on blur", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(() => true);
    render(<IssuePeekTitle identifier="RMK-11" title="Old" onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "  New title  ");
    await user.tab();
    expect(onCommit).toHaveBeenCalledWith("New title");
    expect(screen.getByText("RMK-11")).toBeInTheDocument();
  });

  it("puts the saved title back when the save is refused or fails", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(() => Promise.reject(new Error("offline")));
    render(<IssuePeekTitle identifier="RMK-11" title="Old" onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "Changed");
    await user.tab();
    await waitFor(() => expect(input).toHaveValue("Old"));
  });

  it("does not save an empty or unchanged title", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn(() => true);
    render(<IssuePeekTitle identifier="RMK-11" title="Same" onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.tab();
    expect(input).toHaveValue("Same");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("cancels the edit on the first Escape and lets a second one reach the peek", async () => {
    const user = userEvent.setup();
    const reached: boolean[] = [];
    const listen = (event: KeyboardEvent) => {
      if (event.key === "Escape") reached.push(event.defaultPrevented);
    };
    const onEscape = vi.fn();
    const { container } = render(
      <IssuePeek onEscape={onEscape}>
        <IssuePeekTitle identifier="RMK-11" title="Keep" onCommit={vi.fn()} />
      </IssuePeek>,
    );
    // Same node as the React root, as the web app does on `document`.
    container.addEventListener("keydown", listen);
    const input = screen.getByRole("textbox", { name: "Title" });
    await user.type(input, " edited");
    await user.keyboard("{Escape}");
    expect(input).toHaveValue("Keep");
    expect(onEscape).not.toHaveBeenCalled();
    expect(reached).toEqual([true]);
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("is read-only when the member cannot edit", () => {
    render(<IssuePeekTitle identifier="RMK-11" title="Fixed" readOnly onCommit={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveAttribute("readonly");
  });
});

describe("IssuePeek", () => {
  it("closes on Escape even with extra modifiers, as before", async () => {
    const user = userEvent.setup();
    const onEscape = vi.fn();
    render(
      <IssuePeek onEscape={onEscape}>
        <button type="button">Inside</button>
      </IssuePeek>,
    );
    await user.click(screen.getByRole("button", { name: "Inside" }));
    await user.keyboard("{Control>}{Escape}{/Control}");
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});

describe("IssuePeekProperties", () => {
  const statusOptions = [
    { value: "s1", label: "Todo" },
    { value: "s2", label: "Done" },
  ];
  const props = (over: Partial<IssuePeekPropertiesProps> = {}): IssuePeekPropertiesProps => ({
    status: { value: "s1", options: statusOptions, onChange: vi.fn() },
    priority: { value: "0", options: [{ value: "0", label: "No priority" }], onChange: vi.fn() },
    assignee: { value: "", options: [{ value: "", label: "Unassigned" }], onChange: vi.fn() },
    labels: { value: [], options: [], onChange: vi.fn() },
    project: { value: "", options: [{ value: "", label: "No project" }], onChange: vi.fn() },
    dates: { startDate: null, dueDate: null, onChange: vi.fn() },
    ...over,
  });

  it("shows a Sprint row only when the app passes one, and picks a sprint", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<IssuePeekProperties {...props()} />);
    expect(screen.queryByText("Sprint")).toBeNull();

    const onChange = vi.fn();
    const sprint = {
      value: "",
      options: [
        { value: "", label: "No sprint" },
        { value: "sp1", label: "Sprint 1" },
      ],
      onChange,
    };
    rerender(<IssuePeekProperties {...props({ sprint })} />);
    await user.click(screen.getByRole("combobox", { name: "Sprint: No sprint" }));
    await user.click(await screen.findByRole("option", { name: "Sprint 1" }));
    expect(onChange).toHaveBeenCalledWith("sp1");
  });

  it("picks a status and ignores a pick of the value already shown", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <IssuePeekProperties
        {...props({ status: { value: "s1", options: statusOptions, onChange } })}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "Status: Todo" }));
    await user.click(await screen.findByRole("option", { name: "Done" }));
    expect(onChange).toHaveBeenCalledWith("s2");

    rerender(
      <IssuePeekProperties
        {...props({ status: { value: "s1", options: statusOptions, onChange } })}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "Status: Todo" }));
    await user.click(await screen.findByRole("option", { name: "Todo" }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("shows the estimate row only when the app has estimates", () => {
    const { rerender } = render(<IssuePeekProperties {...props()} />);
    expect(screen.queryByText("Estimate")).not.toBeInTheDocument();
    rerender(
      <IssuePeekProperties
        {...props({
          estimate: { value: "", options: peekEstimateOptions(null), onChange: vi.fn() },
        })}
      />,
    );
    expect(screen.getByText("Estimate")).toBeInTheDocument();
  });

  it("disables every picker when read-only", () => {
    render(<IssuePeekProperties {...props({ readOnly: true })} />);
    expect(screen.getByRole("combobox", { name: "Status: Todo" })).toBeDisabled();
  });

  it("renders the lease slot inside the Assignee row", () => {
    render(<IssuePeekProperties {...props({ lease: <span>Agent holds it</span> })} />);
    expect(screen.getByText("Agent holds it")).toBeInTheDocument();
    expect(screen.getByText("renews on heartbeat")).toBeInTheDocument();
  });

  it("lists the properties in the design's order", () => {
    const { container } = render(
      <IssuePeekProperties
        {...props({
          labels: { value: [], options: [], onChange: vi.fn() },
          estimate: { value: "", options: peekEstimateOptions(null), onChange: vi.fn() },
          dates: { startDate: "2026-12-01", dueDate: null, onChange: vi.fn() },
        })}
      />,
    );
    const keys = Array.from(container.querySelectorAll("dt"))
      .map((term) => term.textContent?.trim() ?? "")
      .filter((text) => text !== "");
    expect(keys).toEqual([
      "Status",
      "Priority",
      "Project",
      "Assignee",
      "Labels",
      "Dates",
      "Estimate",
    ]);
  });

  it("shows only the lease chip in the Assignee row when nobody is assigned", () => {
    render(<IssuePeekProperties {...props({ lease: <span>Agent holds it</span> })} />);
    expect(screen.getByText("Agent holds it")).toBeInTheDocument();
    expect(screen.getByText("renews on heartbeat")).toBeInTheDocument();
    expect(screen.queryByText("Unassigned")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Assignee:/ })).not.toBeInTheDocument();
  });

  it("shows the human assignee and the lease together in the Assignee row", () => {
    render(
      <IssuePeekProperties
        {...props({
          assignee: {
            value: "m1",
            options: [
              { value: "", label: "Unassigned" },
              { value: "m1", label: "Ada" },
            ],
            onChange: vi.fn(),
          },
          lease: <span>Agent holds it</span>,
        })}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Assignee: Ada" })).toBeInTheDocument();
    expect(screen.getByText("Agent holds it")).toBeInTheDocument();
  });

  it("releases the lease from the Release button only when the app passes a handler", async () => {
    const user = userEvent.setup();
    const onReleaseLease = vi.fn();
    const { rerender } = render(
      <IssuePeekProperties {...props({ lease: <span>Agent holds it</span>, onReleaseLease })} />,
    );
    await user.click(screen.getByRole("button", { name: "Release" }));
    expect(onReleaseLease).toHaveBeenCalledTimes(1);

    rerender(<IssuePeekProperties {...props({ lease: <span>Agent holds it</span> })} />);
    expect(screen.queryByRole("button", { name: "Release" })).not.toBeInTheDocument();
  });

  it("hides the Dates row while no date is set, and offers Add dates instead", async () => {
    const user = userEvent.setup();
    render(<IssuePeekProperties {...props()} />);
    expect(screen.queryByText("Dates")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add dates" }));
    expect(screen.getByText("Dates")).toBeInTheDocument();
  });

  it("shows the Dates row when a date is set, and no Add dates action", () => {
    render(
      <IssuePeekProperties
        {...props({ dates: { startDate: "2026-12-01", dueDate: null, onChange: vi.fn() } })}
      />,
    );
    expect(screen.getByText("Dates")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add dates" })).not.toBeInTheDocument();
  });

  it("hides the Dates row and its action when read-only and no date is set", () => {
    render(<IssuePeekProperties {...props({ readOnly: true })} />);
    expect(screen.queryByText("Dates")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add dates" })).not.toBeInTheDocument();
  });
});

describe("IssuePeekActivity", () => {
  it("shows each change with its time", () => {
    render(
      <IssuePeekActivity
        rows={[{ id: "3", actor: "Ada", text: "changed status to Done", time: "14:05" }]}
      />,
    );
    expect(screen.getByText("Activity")).toBeInTheDocument();
    expect(screen.getByText("Ada changed status to Done")).toBeInTheDocument();
    expect(screen.getByText("14:05")).toBeInTheDocument();
  });

  it("shows a sentence with its own subject without an actor prefix", () => {
    render(
      <IssuePeekActivity
        rows={[
          {
            id: "4",
            text: 'Design stopped sharing "Runbook" with Dev, so it was removed from this issue.',
            time: "14:06",
          },
        ]}
      />,
    );
    expect(
      screen.getByText(
        'Design stopped sharing "Runbook" with Dev, so it was removed from this issue.',
      ),
    ).toBeInTheDocument();
  });
});

describe("peek option builders", () => {
  it("lists only active members, and names an assignee the list no longer has", () => {
    const options = peekAssigneeOptions(
      [
        { memberId: "m1", displayName: "Ada", status: "active" },
        { memberId: "m2", displayName: "Left", status: "removed" },
      ],
      "m9",
    );
    expect(options.map((option) => option.label)).toEqual(["Unassigned", "Ada", "Former member"]);
  });

  it("draws a project's icon in its color, and a cube for one with none", () => {
    const options = peekProjectOptions(
      [
        { id: "p1", name: "Core", icon: "rocket", color: "#ef4444" },
        { id: "p2", name: "Docs" },
      ],
      null,
    );
    const glyphs = render(<>{options.map((option) => option.icon)}</>).container;
    expect(glyphs.querySelector('[data-project-icon="rocket"]')).toHaveAttribute(
      "stroke",
      "#ef4444",
    );
    expect(glyphs.querySelector('[data-project-icon="cube"] path')).toHaveAttribute(
      "stroke",
      projectAppearance({ id: "p2" }).color,
    );
  });

  it("names an archived project the issue still points at", () => {
    const options = peekProjectOptions([{ id: "p1", name: "Core" }], "p9");
    expect(options.map((option) => option.label)).toEqual([
      "No project",
      "Core",
      "Archived project",
    ]);
  });

  it("keeps an off-scale estimate in sorted order", () => {
    expect(peekEstimateOptions(4).map((option) => option.value)).toEqual([
      "",
      "1",
      "2",
      "3",
      "4",
      "5",
      "8",
    ]);
  });
});
