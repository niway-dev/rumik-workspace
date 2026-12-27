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
  peekProjectOptions,
  peekSprintOptions,
  peekStatusOptions,
} from "./issue-peek/peek-options";
import { shortcutKeysLabel } from "../../lib/shortcuts";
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
    project: {
      options: peekProjectOptions(
        [
          { id: "p1", name: "Launch" },
          { id: "p2", name: "Docs" },
        ],
        "p1",
      ),
      value: "p1",
      onChange: vi.fn(),
    },
    sprint: {
      options: peekSprintOptions(
        [
          { id: "sp1", label: "Sprint 14", open: true },
          { id: "sp2", label: "Sprint 13", open: false },
        ],
        "sp1",
      ),
      value: "sp1",
      onChange: vi.fn(),
    },
    dueDate: {
      dueDate: "2026-12-20",
      startDate: "2026-12-10",
      today: "2026-12-16",
      locale: "en-US",
      onChange: vi.fn(),
      onPickDate: vi.fn(),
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
  it("lists Status, Priority, Assignee, Labels, Project, Sprint and Due date in order", async () => {
    const user = userEvent.setup();
    renderMenu(properties());
    await user.click(screen.getByRole("button", { name: "Actions" }));
    await screen.findByRole("menuitem", { name: "Status" });
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent),
    ).toEqual(["StatusS", "PriorityP", "AssigneeA", "Labels", "Project", "Sprint", "Due date"]);
    expect(
      screen.getByRole("menuitem", { name: "Status" }).querySelector('svg[aria-label="Todo"]'),
    ).not.toBeNull();
  });

  it("shows S, P and A from the shortcut catalog on Status, Priority and Assignee only", () => {
    const entries = issuePropertyEntries(properties());
    const shortcutOf = (id: string) =>
      entries.find((entry) => entry.kind === "choice" && entry.id === id);
    expect(shortcutOf("status")).toMatchObject({
      shortcut: shortcutKeysLabel("setStatus", "web", "other"),
    });
    expect(shortcutOf("priority")).toMatchObject({
      shortcut: shortcutKeysLabel("setPriority", "web", "other"),
    });
    expect(shortcutOf("assignee")).toMatchObject({
      shortcut: shortcutKeysLabel("setAssignee", "web", "other"),
    });
    expect(entries.find((entry) => entry.id === "labels")).not.toHaveProperty("shortcut");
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
    expect(onChange).toHaveBeenLastCalledWith("l2", true, ["l2"]);
    expect(screen.getAllByRole("menu").length).toBeGreaterThan(0);
    fireEvent.click(bug);
    expect(onChange).toHaveBeenLastCalledWith("l1", true, ["l1", "l2"]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Docs" }));
    expect(onChange).toHaveBeenLastCalledWith("l2", false, ["l1"]);
  });

  it("reports the toggled label and the accumulated set from one callback", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderMenu(
      properties({
        labels: {
          options: peekLabelOptions([{ id: "l1", name: "Bug", color: "#e5484d" }]),
          value: [],
          onChange,
        },
      }),
    );
    await openSubmenu(user, "Labels");
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Bug" }));
    expect(onChange).toHaveBeenCalledWith("l1", true, ["l1"]);
  });

  it("marks the current project and sprint and clears them with No project and No sprint", async () => {
    const user = userEvent.setup();
    const project = { ...properties().project!, onChange: vi.fn() };
    const sprint = { ...properties().sprint!, onChange: vi.fn() };
    renderMenu(properties({ project, sprint }));

    await openSubmenu(user, "Project");
    expect(await screen.findByRole("menuitemradio", { name: "Launch" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "No project" }));
    expect(project.onChange).toHaveBeenCalledWith("");

    await openSubmenu(user, "Sprint");
    expect(await screen.findByRole("menuitemradio", { name: "Sprint 14" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "No sprint" }));
    expect(sprint.onChange).toHaveBeenCalledWith("");
  });

  it("runs the due date presets through calendarDropPatch and shows their day", async () => {
    const user = userEvent.setup();
    const dueDate = { ...properties().dueDate!, onChange: vi.fn() };
    renderMenu(properties({ dueDate }));
    await openSubmenu(user, "Due date");

    expect(await screen.findByRole("menuitem", { name: "Today" })).toHaveAccessibleDescription(
      "Wed 16",
    );
    expect(screen.getByRole("menuitem", { name: "Tomorrow" })).toHaveAccessibleDescription(
      "Thu 17",
    );
    expect(screen.getByRole("menuitem", { name: "Next week" })).toHaveAccessibleDescription(
      "Wed 23",
    );
    expect(screen.getByRole("menuitem", { name: "Remove due date" })).toBeVisible();
    fireEvent.click(screen.getByRole("menuitem", { name: "Today" }));
    expect(dueDate.onChange).toHaveBeenCalledWith({ dueDate: "2026-12-16" });
  });

  it("moves the start date with a due date that lands before it", async () => {
    const user = userEvent.setup();
    const dueDate = {
      ...properties().dueDate!,
      dueDate: "2026-12-20",
      startDate: "2026-12-18",
      onChange: vi.fn(),
    };
    renderMenu(properties({ dueDate }));
    await openSubmenu(user, "Due date");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Today" }));
    expect(dueDate.onChange).toHaveBeenCalledWith({
      dueDate: "2026-12-16",
      startDate: "2026-12-14",
    });
  });

  it("removes the due date, and opens Pick a date after the menu closed", async () => {
    const user = userEvent.setup();
    const dueDate = { ...properties().dueDate!, onChange: vi.fn(), onPickDate: vi.fn() };
    renderMenu(properties({ dueDate }));

    await openSubmenu(user, "Due date");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove due date" }));
    expect(dueDate.onChange).toHaveBeenCalledWith({ dueDate: null });

    await openSubmenu(user, "Due date");
    const pick = await screen.findByRole("menuitem", { name: "Pick a date" });
    fireEvent.click(pick);
    await vi.waitFor(() => expect(dueDate.onPickDate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("disables Remove due date while no due date is set", async () => {
    const user = userEvent.setup();
    const dueDate = { ...properties().dueDate!, dueDate: null, onChange: vi.fn() };
    renderMenu(properties({ dueDate }));
    await openSubmenu(user, "Due date");
    expect(await screen.findByRole("menuitem", { name: "Remove due date" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("disables every property with the reason as visible text, not a title", async () => {
    const user = userEvent.setup();
    const reason = "This card is only in your private draft. Publish the draft to edit it.";
    renderMenu(properties(), reason);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    await screen.findByRole("menuitem", { name: "Status" });
    for (const name of [
      "Status",
      "Priority",
      "Assignee",
      "Labels",
      "Project",
      "Sprint",
      "Due date",
    ]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).not.toHaveAttribute("title");
      expect(within(item).getByText(reason)).toBeVisible();
      expect(item).toHaveAccessibleDescription(reason);
    }
  });
});
