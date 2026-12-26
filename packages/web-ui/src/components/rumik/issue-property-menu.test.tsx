import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  ISSUE_PROPERTY_COPY,
  issuePropertyEntries,
  type IssueProperties,
} from "./issue-property-menu";
import {
  peekAssigneeOptions,
  peekLabelOptions,
  peekPriorityOptions,
  peekStatusOptions,
} from "./issue-peek/peek-options";
import { RowMenuButton } from "./row-menu";

function properties(overrides: Partial<IssueProperties> = {}): IssueProperties {
  return {
    status: {
      options: peekStatusOptions([
        { id: "s1", name: "Todo", category: "unstarted" },
        { id: "s2", name: "In Progress", category: "started" },
      ]),
      value: "s1",
      onChange: vi.fn(),
    },
    priority: {
      options: peekPriorityOptions(),
      value: "2",
      onChange: vi.fn(),
    },
    assignee: {
      options: peekAssigneeOptions([{ memberId: "m1", displayName: "Ada Lovelace" }], "m1"),
      value: "m1",
      onChange: vi.fn(),
    },
    labels: {
      options: peekLabelOptions([
        { id: "l1", name: "Bug", color: "#e5484d" },
        { id: "l2", name: "Docs", color: "#3e63dd" },
      ]),
      value: ["l1"],
      onChange: vi.fn(),
    },
    ...overrides,
  };
}

function renderMenu(props: IssueProperties, block: string | null = null) {
  render(
    <RowMenuButton
      label="Actions"
      entries={() => issuePropertyEntries(props, ISSUE_PROPERTY_COPY, block)}
    />,
  );
}

async function openSubmenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Actions" }));
  const trigger = await screen.findByRole("menuitem", { name });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
}

describe("issue property menu builder", () => {
  it("lists Status, Priority, Assignee and Labels in order", async () => {
    const user = userEvent.setup();
    renderMenu(properties());
    await user.click(screen.getByRole("button", { name: "Actions" }));
    await screen.findByRole("menuitem", { name: "Status" });
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent),
    ).toEqual(["Status", "Priority", "Assignee", "Labels"]);
    expect(
      screen.getByRole("menuitem", { name: "Status" }).querySelector('svg[aria-label="Todo"]'),
    ).not.toBeNull();
  });

  it("marks the current choice, ignores picking it, and saves another", async () => {
    const user = userEvent.setup();
    const status = { ...properties().status!, onChange: vi.fn() };
    renderMenu(properties({ status }));
    await openSubmenu(user, "Status");
    expect(await screen.findByRole("menuitemradio", { name: "Todo" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "In Progress" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Todo" }));
    expect(status.onChange).not.toHaveBeenCalled();

    await openSubmenu(user, "Status");
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "In Progress" }));
    expect(status.onChange).toHaveBeenCalledWith("s2");
  });

  it("marks no option for a mixed choice and picks a value from it", async () => {
    const user = userEvent.setup();
    const priority = { ...properties().priority!, value: null, onChange: vi.fn() };
    renderMenu(properties({ priority }));
    await openSubmenu(user, "Priority");
    for (const name of ["No priority", "Urgent", "High", "Medium", "Low"]) {
      expect(await screen.findByRole("menuitemradio", { name })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    }
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Low" }));
    expect(priority.onChange).toHaveBeenCalledWith("4");
  });

  it("offers Unassigned and the people from the peek, and maps Unassigned to an empty value", async () => {
    const user = userEvent.setup();
    const assignee = { ...properties().assignee!, onChange: vi.fn() };
    renderMenu(properties({ assignee }));
    await openSubmenu(user, "Assignee");
    expect(await screen.findByRole("menuitemradio", { name: "Unassigned" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Ada Lovelace" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Unassigned" }));
    expect(assignee.onChange).toHaveBeenCalledWith("");
  });

  it("marks Unassigned as the current assignee and ignores picking it", async () => {
    const user = userEvent.setup();
    const assignee = {
      options: peekAssigneeOptions([{ memberId: "m1", displayName: "Ada Lovelace" }], null),
      value: "",
      onChange: vi.fn(),
    };
    renderMenu(properties({ assignee }));
    await openSubmenu(user, "Assignee");
    const unassigned = await screen.findByRole("menuitemradio", { name: "Unassigned" });
    expect(unassigned).toHaveAttribute("aria-checked", "true");
    fireEvent.click(unassigned);
    expect(assignee.onChange).not.toHaveBeenCalled();
  });

  it("keeps the Labels checks open, accumulates toggles, and turns mixed on", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderMenu(
      properties({
        labels: {
          options: [
            ...peekLabelOptions([
              { id: "l1", name: "Bug", color: "#e5484d" },
              { id: "l2", name: "Docs", color: "#3e63dd" },
              { id: "l3", name: "Perf", color: "#3e8a63" },
            ]),
          ].map((option) =>
            option.value === "l1" ? { ...option, state: "mixed" as const } : option,
          ),
          value: [],
          onChange,
        },
      }),
    );
    await openSubmenu(user, "Labels");
    const bug = await screen.findByRole("menuitemcheckbox", { name: "Bug" });
    const docs = screen.getByRole("menuitemcheckbox", { name: "Docs" });
    expect(bug).toHaveAttribute("aria-checked", "mixed");
    expect(bug.querySelector("svg.lucide-minus")).not.toBeNull();
    expect(docs).toHaveAttribute("aria-checked", "false");

    fireEvent.click(docs);
    expect(onChange).toHaveBeenLastCalledWith(["l2"]);
    expect(screen.getAllByRole("menu").length).toBeGreaterThan(0);
    fireEvent.click(bug);
    expect(onChange).toHaveBeenLastCalledWith(["l1", "l2"]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Docs" }));
    expect(onChange).toHaveBeenLastCalledWith(["l1"]);
  });

  it("uses a delta callback for bulk labels", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onToggle = vi.fn();
    renderMenu(
      properties({
        labels: {
          options: peekLabelOptions([{ id: "l1", name: "Bug", color: "#e5484d" }]),
          value: [],
          onChange,
          onToggle,
        },
      }),
    );
    await openSubmenu(user, "Labels");
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Bug" }));
    expect(onToggle).toHaveBeenCalledWith("l1", true, ["l1"]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables every property with the reason as visible text, not a title", async () => {
    const user = userEvent.setup();
    const reason = "This card is only in your private draft. Publish the draft to edit it.";
    renderMenu(properties(), reason);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    await screen.findByRole("menuitem", { name: "Status" });
    for (const name of ["Status", "Priority", "Assignee", "Labels"]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).not.toHaveAttribute("title");
      expect(within(item).getByText(reason)).toBeVisible();
      expect(item).toHaveAccessibleDescription(reason);
    }
  });
});
