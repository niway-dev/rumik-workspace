import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";
import { Avatar } from "./avatar";
import { DraftBadge } from "./draft-badge";
import { DraftBar } from "./draft-bar";
import { functionName, typedText } from "./rejected-drawer";
import { IssueCard, UNSYNCED_TITLE } from "./issue-card";
import { IssueRow } from "./issue-row";
import { PriorityIcon } from "./priority-icon";
import { SidebarItem } from "./sidebar-item";
import { StatusGlyph } from "./status-glyph";
import { SyncStatus } from "./sync-status";

describe("AppShell", () => {
  it("renders the sidebar and the content, and `fill` only adds the height-of-parent styles", () => {
    const view = (fill?: boolean) =>
      render(
        <AppShell sidebar={<nav>side</nav>} fill={fill}>
          <p>content</p>
        </AppShell>,
      );
    const plain = view();
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("content");
    const plainClasses = (plain.container.firstElementChild as HTMLElement).className.split(" ");
    plain.unmount();

    const filled = view(true);
    const filledClasses = (filled.container.firstElementChild as HTMLElement).className.split(" ");
    // The viewport-height rule is replaced (same property), the others stay.
    expect(filledClasses.length).toBeGreaterThanOrEqual(plainClasses.length);
    expect(filledClasses.join(" ")).not.toBe(plainClasses.join(" "));
  });
});

describe("SidebarItem", () => {
  it("marks the current page", () => {
    render(<SidebarItem label="Issues" href="/issues" selected />);
    expect(screen.getByRole("link", { name: "Issues" })).toHaveAttribute("aria-current", "page");
  });

  it("hides a zero count", () => {
    render(<SidebarItem label="Inbox" href="/inbox" count={0} />);
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("renders through the render prop", () => {
    render(
      <SidebarItem
        label="Projects"
        href="/projects"
        selected
        render={<span data-testid="custom" role="link" />}
      />,
    );
    const el = screen.getByTestId("custom");
    expect(el.tagName).toBe("SPAN");
    expect(el).toHaveAttribute("aria-current", "page");
    expect(el).toHaveTextContent("Projects");
  });

  it("renders a button without href", () => {
    render(<SidebarItem label="Search" onClick={() => {}} />);
    const el = screen.getByRole("button", { name: "Search" });
    expect(el).toHaveAttribute("type", "button");
  });

  it("does not put type on a rendered anchor without href", () => {
    // oxlint-disable-next-line jsx-a11y/anchor-is-valid -- the case under test has no href.
    render(<SidebarItem label="Docs" render={<a data-testid="anchor" />} />);
    expect(screen.getByTestId("anchor")).not.toHaveAttribute("type");
  });
});

describe("SyncStatus", () => {
  it("announces its label", () => {
    render(<SyncStatus state="synced" label="Synced · r5 · 0 ms" />);
    expect(screen.getByRole("status")).toHaveTextContent("Synced · r5 · 0 ms");
  });
});

const issueProps = {
  title: "Rotate device keys",
  statusCategory: "started" as const,
  statusName: "In Progress",
  priority: 2 as const,
  labels: [{ name: "auth", color: "#7C9BEA" }],
  assigneeName: "Cris Sotomayor",
  onOpen: () => {},
};

describe("IssueCard", () => {
  it("shows DRAFT for unnumbered issues", () => {
    const { rerender } = render(<IssueCard {...issueProps} issueKey={null} draft />);
    expect(screen.getByText("DRAFT")).toBeInTheDocument();
    rerender(<IssueCard {...issueProps} issueKey="RMK-12" />);
    expect(screen.getByText("RMK-12")).toBeInTheDocument();
    expect(screen.queryByText("DRAFT")).not.toBeInTheDocument();
  });

  it("opens through its title button", () => {
    const onOpen = vi.fn();
    render(<IssueCard {...issueProps} issueKey="RMK-1" onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /Rotate device keys/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("marks a selected card and an edited one", () => {
    render(<IssueCard {...issueProps} issueKey="RMK-1" selected edited />);
    expect(screen.getByRole("button", { name: /Rotate device keys/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByText("Edited")).toBeInTheDocument();
  });
});

describe("IssueRow", () => {
  it("shows the key, the title and the assignee initials", () => {
    render(<IssueRow {...issueProps} issueKey="RMK-3" />);
    expect(screen.getByText("RMK-3")).toBeInTheDocument();
    expect(screen.getByText("Rotate device keys")).toBeInTheDocument();
    expect(screen.getByText("CS")).toBeInTheDocument();
  });

  it("shows DRAFT and the Draft badge for a draft create", () => {
    render(<IssueRow {...issueProps} issueKey={null} draft />);
    expect(screen.getByText("DRAFT")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
  });
});

describe("unsynced issues", () => {
  it("say they are not synced yet, stay openable and explain the wait, on the card and on the row", () => {
    const onOpen = vi.fn();
    const { unmount } = render(
      <IssueCard {...issueProps} issueKey={null} unsynced onOpen={onOpen} />,
    );
    expect(screen.getByText("Not synced yet")).toHaveAttribute("title", UNSYNCED_TITLE);
    fireEvent.click(screen.getByRole("button", { name: /Rotate device keys/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    unmount();
    render(<IssueRow {...issueProps} issueKey={null} unsynced onOpen={onOpen} />);
    expect(screen.getByText("Not synced yet")).toHaveAttribute("title", UNSYNCED_TITLE);
    expect(screen.getByRole("button", { name: "Rotate device keys" })).toBeEnabled();
  });

  it("a keyless issue that is not unsynced stays closed", () => {
    render(<IssueCard {...issueProps} issueKey={null} draft />);
    expect(screen.getByRole("button", { name: /Rotate device keys/ })).toBeDisabled();
    expect(screen.getByText("DRAFT")).not.toHaveAttribute("title");
  });
});

describe("StatusGlyph", () => {
  it("is labelled", () => {
    render(<StatusGlyph category="started" label="In Progress" />);
    expect(screen.getByLabelText("In Progress")).toBeInTheDocument();
  });

  it("draws the wedge paths", () => {
    const { container, rerender } = render(<StatusGlyph category="backlog" label="Backlog" />);
    expect(container.querySelector("circle")).toHaveAttribute("stroke-dasharray", "2 2.5");
    const paths = () =>
      Array.from(container.querySelectorAll("path")).map((p) => p.getAttribute("d"));
    expect(paths()).toEqual([]);

    rerender(<StatusGlyph category="unstarted" label="Spec Review" specReview />);
    expect(paths()).toContain("M7 7 V1.5 A5.5 5.5 0 0 1 12.5 7 Z");
    rerender(<StatusGlyph category="unstarted" label="Todo" />);
    expect(paths()).toEqual([]);
    expect(container.querySelector("circle")).not.toHaveAttribute("stroke-dasharray");
    rerender(<StatusGlyph category="started" label="In Progress" />);
    expect(paths()).toContain("M7 7 V1.5 A5.5 5.5 0 0 1 7 12.5 Z");
    rerender(<StatusGlyph category="review" label="In Review" />);
    expect(paths()).toContain("M7 7 V1.5 A5.5 5.5 0 1 1 1.5 7 Z");
    rerender(<StatusGlyph category="completed" label="Done" />);
    expect(paths()).toContain("M4.5 7.2 L6.3 9 L9.7 5");
    rerender(<StatusGlyph category="canceled" label="Canceled" />);
    expect(paths()).toContain("M4.8 4.8 L9.2 9.2 M9.2 4.8 L4.8 9.2");
  });
});

describe("PriorityIcon", () => {
  it("names each priority", () => {
    const { rerender } = render(<PriorityIcon priority={1} />);
    expect(screen.getByLabelText("Priority: Urgent")).toBeInTheDocument();
    rerender(<PriorityIcon priority={3} />);
    expect(screen.getByLabelText("Priority: Medium")).toBeInTheDocument();
  });

  it("maps 0 to 4", () => {
    const names = [0, 1, 2, 3, 4].map((priority) => {
      const { container, unmount } = render(
        <PriorityIcon priority={priority as 0 | 1 | 2 | 3 | 4} />,
      );
      const label = container.querySelector("[aria-label]")?.getAttribute("aria-label");
      unmount();
      return label;
    });
    expect(names).toEqual([
      "Priority: No priority",
      "Priority: Urgent",
      "Priority: High",
      "Priority: Medium",
      "Priority: Low",
    ]);
  });

  it("lights as many bars as the priority says", () => {
    const lit = (priority: 2 | 3 | 4) => {
      const { container, unmount } = render(<PriorityIcon priority={priority} />);
      const count = container.querySelectorAll("path[data-lit='true']").length;
      unmount();
      return count;
    };
    expect([lit(2), lit(3), lit(4)]).toEqual([3, 2, 1]);
  });

  it("draws the glyph bare, with no frame of its own", () => {
    const { container } = render(<PriorityIcon priority={2} />);
    expect(container.firstElementChild?.tagName.toLowerCase()).toBe("svg");
  });

  it("keeps its frame on a card and a list row, where the caller wraps it", () => {
    const card = render(<IssueCard {...issueProps} issueKey="RMK-1" />);
    const cardFrame = screen.getByLabelText("Priority: High").parentElement;
    expect(cardFrame).toBeInstanceOf(HTMLSpanElement);
    expect(cardFrame?.children).toHaveLength(1);
    card.unmount();

    render(<IssueRow {...issueProps} issueKey="RMK-3" />);
    const rowFrame = screen.getByLabelText("Priority: High").parentElement;
    expect(rowFrame).toBeInstanceOf(HTMLSpanElement);
    expect(rowFrame?.children).toHaveLength(1);
  });
});

describe("DraftBadge", () => {
  it("explains privacy", () => {
    render(<DraftBadge kind="draft" />);
    expect(screen.getByText("Draft")).toHaveAttribute(
      "title",
      "Only you can see this until you publish",
    );
  });

  it("says Edited for an edit", () => {
    render(<DraftBadge kind="edited" />);
    expect(screen.getByText("Edited")).toBeInTheDocument();
  });
});

describe("Avatar", () => {
  it("builds initials", () => {
    const { rerender } = render(<Avatar name="Cris Sotomayor" />);
    expect(screen.getByText("CS")).toBeInTheDocument();
    rerender(<Avatar name="mika" />);
    expect(screen.getByText("M")).toBeInTheDocument();
    rerender(<Avatar name="ana maria lopez" />);
    expect(screen.getByText("AM")).toBeInTheDocument();
    rerender(<Avatar name="  " />);
    expect(screen.getByText("?")).toBeInTheDocument();
    rerender(<Avatar name={null} />);
    expect(screen.getByLabelText("Unassigned")).toBeInTheDocument();
    expect(screen.queryByText("?")).not.toBeInTheDocument();
  });
});

describe("DraftBar", () => {
  const bar = (over: Partial<Parameters<typeof DraftBar>[0]> = {}) => (
    <DraftBar
      summary={{ text: "2 changes (1 new, 1 edited)", total: 2 }}
      busy={false}
      onDiscard={() => {}}
      onPublish={() => {}}
      {...over}
    />
  );

  it("shows the draft group only when the draft has ops, and no draft-mode switch", () => {
    const { rerender } = render(bar({ summary: null }));
    expect(screen.queryByRole("switch", { name: "Draft mode" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Private draft" })).not.toBeInTheDocument();
    rerender(bar());
    expect(screen.getByRole("group", { name: "Private draft" })).toHaveTextContent(
      "2 changes (1 new, 1 edited)",
    );
  });

  it("names the draft and puts the change count on Publish", () => {
    render(bar({ name: "Auth & sync refactor", summary: { text: "+1 new · 2 edited", total: 3 } }));
    const group = screen.getByRole("group", { name: "Private draft" });
    expect(group).toHaveTextContent("Auth & sync refactor");
    expect(group).toHaveTextContent("+1 new · 2 edited");
    expect(screen.getByRole("button", { name: "Publish 3" })).toBeEnabled();
  });

  it("disables Publish and Discard with the reason as their tooltip", () => {
    const onPublish = vi.fn();
    render(bar({ disabledReason: "You're offline.", onPublish }));
    for (const name of [/^Publish/, "Discard"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      expect(button.parentElement).toHaveAttribute("title", "You're offline.");
    }
    fireEvent.click(screen.getByRole("button", { name: /^Publish/ }));
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("shows the last result as an alert for an error and a status otherwise", () => {
    const { rerender } = render(bar({ message: { text: "Draft published", kind: "info" } }));
    expect(screen.getByRole("status")).toHaveTextContent("Draft published");
    rerender(bar({ message: { text: "This draft has no changes.", kind: "error" } }));
    expect(screen.getByRole("alert")).toHaveTextContent("This draft has no changes.");
  });
});

describe("rejected draft writes", () => {
  it("names the draft functions and reads the typed text from the op's patch", () => {
    expect(functionName("changesets:createChangeset")).toBe("Start private draft");
    expect(functionName("changesets:appendChangesetOp")).toBe("Add to private draft");
    expect(
      typedText({
        args: {
          op: { opType: "create", patch: { title: "Fix the importer", priority: 2 } },
        },
      }),
    ).toBe("title: Fix the importer\npriority: 2");
  });

  it("typedText gives a rejected create's description back as plain text", () => {
    const doc = JSON.stringify({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "open it" }] }],
            },
          ],
        },
      ],
    });
    expect(typedText({ args: { title: "Crash", descriptionJson: doc } })).toBe(
      "title: Crash\ndescription: Steps\nopen it",
    );
    expect(typedText({ args: { op: { patch: { title: "Crash", descriptionJson: doc } } } })).toBe(
      "title: Crash\ndescription: Steps\nopen it",
    );
    const long = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(2000) }] }],
    });
    expect(typedText({ args: { descriptionJson: long } }).length).toBeLessThan(700);
    expect(typedText({ args: { descriptionJson: "not json" } })).toBe("description: not json");
  });
});

describe("click and auxclick passthrough", () => {
  it("hands the mouse event to a card's onOpen and to its auxclick handler", () => {
    const onOpen = vi.fn();
    const onAuxClick = vi.fn();
    render(<IssueCard {...issueProps} issueKey="RMK-1" onOpen={onOpen} onAuxClick={onAuxClick} />);
    const title = screen.getByRole("button", { name: /Rotate device keys/ });
    fireEvent.click(title, { metaKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ metaKey: true });
    fireEvent(title, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onAuxClick).toHaveBeenCalledTimes(1);
    expect(onAuxClick.mock.calls[0]![0]).toMatchObject({ button: 1 });
  });

  it("hands the mouse event to a row's onOpen from the row and from its title, once each", () => {
    const onOpen = vi.fn();
    const onAuxClick = vi.fn();
    render(<IssueRow {...issueProps} issueKey="RMK-3" onOpen={onOpen} onAuxClick={onAuxClick} />);
    const title = screen.getByRole("button", { name: /Rotate device keys/ });
    fireEvent.click(title, { ctrlKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ ctrlKey: true });
    fireEvent(title, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onAuxClick).toHaveBeenCalledTimes(1);

    // A click on the row itself (here its key) reaches onOpen through the row's own handler.
    fireEvent.click(screen.getByText("RMK-3"), { metaKey: true });
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onOpen.mock.calls[1]![0]).toMatchObject({ metaKey: true });
  });

  it("keeps a zero-argument onOpen working", () => {
    const onOpen = vi.fn(() => {});
    render(<IssueRow {...issueProps} issueKey="RMK-3" onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /Rotate device keys/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("hands the mouse event to a sidebar item's onClick and auxclick", () => {
    const onClick = vi.fn();
    const onAuxClick = vi.fn();
    render(<SidebarItem label="Dev" onClick={onClick} onAuxClick={onAuxClick} />);
    const item = screen.getByRole("button", { name: "Dev" });
    fireEvent.click(item, { metaKey: true });
    expect(onClick.mock.calls[0]![0]).toMatchObject({ metaKey: true });
    fireEvent(item, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onAuxClick).toHaveBeenCalledTimes(1);
  });
});
