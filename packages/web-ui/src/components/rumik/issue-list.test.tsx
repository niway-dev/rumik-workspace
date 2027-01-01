import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UI_COPY } from "../../lib/copy/ui-copy";
import { UiCopyProvider } from "../../lib/copy/context";
import { IssueList, type IssueListGroup } from "./issue-list";

type Item = { id: string; title: string; draft?: boolean };

const groups: IssueListGroup<Item>[] = [
  {
    key: "status:todo",
    label: "Todo",
    category: "unstarted",
    statusId: "todo",
    items: [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta", draft: true },
    ],
  },
  {
    key: "status:done",
    label: "Done",
    category: "completed",
    statusId: "done",
    items: [{ id: "c", title: "Gamma" }],
  },
  { key: "label:ux", label: "UX", items: [{ id: "d", title: "Delta" }] },
  { key: "status:empty", label: "Empty", statusId: "empty", items: [] },
];

const renderRow = (item: Item) => <p>{item.title}</p>;

describe("IssueList", () => {
  it("draws one section per group with its name, count and drafts", () => {
    render(<IssueList groups={groups} renderRow={renderRow} />);
    const todo = screen.getByRole("region", { name: "Todo" });
    expect(todo).toHaveTextContent("Todo");
    expect(todo).toHaveTextContent("1");
    expect(todo).not.toHaveTextContent("2");
    expect(todo).toHaveTextContent("+1 draft");
    expect(screen.getByText("Alpha")).toBeInTheDocument();
  });

  it("draws an empty status as a header with its + and nothing to open, and hides any other empty group", async () => {
    const onAdd = vi.fn();
    const empty = { key: "label:api", label: "API", items: [] };
    render(<IssueList groups={[...groups, empty]} renderRow={renderRow} onAdd={onAdd} />);
    expect(screen.getByRole("region", { name: "Empty" })).toHaveTextContent("Empty0");
    expect(screen.queryByRole("button", { name: /^Empty/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add issue to Empty" }));
    expect(onAdd).toHaveBeenCalledWith("empty");
    expect(screen.queryByRole("region", { name: "API" })).toBeNull();
  });

  it("keeps the + of an empty status that would start collapsed", () => {
    const done = { ...groups[1]!, items: [] };
    render(<IssueList groups={[groups[0]!, done]} renderRow={renderRow} onAdd={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add issue to Done" })).toBeInTheDocument();
  });

  it("collapses a section from its header and expands it again", async () => {
    render(<IssueList groups={groups} renderRow={renderRow} />);
    const header = screen.getByRole("button", { name: /^Todo/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Alpha")).toBeNull();
    // Done starts collapsed, so its rows are shown only after its header is opened.
    await userEvent.click(screen.getByRole("button", { name: /^Done/ }));
    expect(screen.getByText("Gamma")).toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
  });

  it("adds an issue to a status section with its +, and gives no + to a group that is no status", async () => {
    const onAdd = vi.fn();
    render(<IssueList groups={groups} renderRow={renderRow} onAdd={onAdd} />);
    // Done starts collapsed and has no +; it has one once its header is opened.
    await userEvent.click(screen.getByRole("button", { name: /^Done/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add issue to Done" }));
    expect(onAdd).toHaveBeenCalledWith("done");
    expect(screen.queryByRole("button", { name: "Add issue to UX" })).toBeNull();
  });

  it("offers no + at all when no onAdd is given", () => {
    render(<IssueList groups={groups} renderRow={renderRow} />);
    expect(screen.queryByRole("button", { name: /^Add issue to/ })).toBeNull();
  });

  it("shows the empty text when no group has an item", () => {
    render(
      <IssueList
        groups={[{ key: "status:x", label: "X", statusId: "x", items: [] }]}
        renderRow={renderRow}
        emptyText="No issues match these filters."
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("No issues match these filters.");
    expect(screen.queryByRole("region", { name: "X" })).toBeNull();
  });
});

describe("IssueList collapsed groups", () => {
  it("starts a completed group collapsed, and a click on its header expands it", async () => {
    render(<IssueList groups={groups} renderRow={renderRow} />);
    const done = screen.getByRole("button", { name: /^Done/ });
    expect(done).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Gamma")).toBeNull();
    await userEvent.click(done);
    expect(done).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Gamma")).toBeInTheDocument();
  });

  it("gives a collapsed group no +, and an expanded one the + alone", async () => {
    const onAdd = vi.fn();
    render(<IssueList groups={groups} renderRow={renderRow} onAdd={onAdd} />);
    expect(screen.queryByRole("button", { name: "Add issue to Done" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add issue to Todo" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Done/ }));
    expect(screen.getByRole("button", { name: "Add issue to Done" })).toBeInTheDocument();
  });
});

describe("IssueList group names", () => {
  const spanish = {
    ...UI_COPY,
    issues: {
      ...UI_COPY.issues,
      groups: { ...UI_COPY.issues.groups, unknownProject: "Proyecto desconocido" },
    },
  };
  const project = (id: string, missing?: true): IssueListGroup<Item> => ({
    key: `project:${id}`,
    label: "Unknown project",
    ...(missing ? { missing } : {}),
    items: [{ id, title: id }],
  });

  it("words the group of a project that is gone, and keeps a project a person named so", () => {
    render(
      <UiCopyProvider copy={spanish} locale="es">
        <IssueList groups={[project("gone", true), project("named")]} renderRow={renderRow} />
      </UiCopyProvider>,
    );
    expect(screen.getByRole("region", { name: "Proyecto desconocido" })).toHaveTextContent("gone");
    expect(screen.getByRole("region", { name: "Unknown project" })).toHaveTextContent("named");
  });
});
