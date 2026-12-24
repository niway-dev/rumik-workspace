import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocSizeNotice } from "./doc-size-notice";
import type { DocEditModeControl } from "./doc-edit-mode-menu";
import { DocSplitDialog, type DocSplitDialogProps } from "./doc-split-dialog";
import { DocsHeaderBar } from "./docs-header-bar";

const section = (from: number, title: string, hasFile = false) => ({
  from,
  to: from + 1,
  heading: title,
  title,
  hasFile,
});

const dialog = (extra: Partial<DocSplitDialogProps> = {}) => {
  const onSplit = vi.fn();
  const onOpenChange = vi.fn();
  const props = {
    open: true,
    sections: [section(0, "Goals"), section(1, "Plan"), section(2, "Risks")],
    hasComments: false,
    shared: false,
    busy: false,
    onSplit,
    onOpenChange,
    ...extra,
  };
  const view = render(<DocSplitDialog {...props} />);
  return {
    onSplit,
    onOpenChange,
    update: (next: Partial<DocSplitDialogProps>) =>
      view.rerender(<DocSplitDialog {...props} {...next} />),
  };
};

const include = (title: string) =>
  screen.getByRole("checkbox", { name: new RegExp(`^Include section .*: ${title}$`) });
const confirm = () => screen.getByRole("button", { name: /^Split into \d+ documents?$/ });

describe("DocSplitDialog", () => {
  it("lists every section, checked and editable, and sends the chosen ones", async () => {
    const user = userEvent.setup();
    const { onSplit } = dialog();
    expect(screen.getByRole("dialog", { name: "Split into documents" })).toHaveTextContent(
      "The original keeps its introduction and links to each new document.",
    );
    expect(screen.queryByText(/Comments stay/)).not.toBeInTheDocument();
    for (const title of ["Goals", "Plan", "Risks"]) expect(include(title)).toBeChecked();

    await user.click(include("Plan"));
    const title = screen.getByRole("textbox", { name: "Title of new document 3" });
    await user.clear(title);
    await user.type(title, "Open risks");
    await user.click(confirm());
    expect(onSplit).toHaveBeenCalledWith([
      { from: 0, to: 1, heading: "Goals", title: "Goals" },
      { from: 2, to: 3, heading: "Risks", title: "Open risks" },
    ]);
  });

  it("says that other teams will not see the new documents of a shared doc", () => {
    const { update } = dialog();
    expect(screen.queryByText(/shared with/)).not.toBeInTheDocument();
    update({ shared: true });
    expect(
      screen.getByText("Teams this doc is shared with will not see the new documents."),
    ).toBeInTheDocument();
  });

  it("needs at least two sections", async () => {
    const user = userEvent.setup();
    dialog();
    await user.click(include("Plan"));
    await user.click(include("Risks"));
    expect(screen.getByText("Choose at least 2 sections.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Split into 1 document" })).toBeDisabled();
  });

  it("checks the first 25 and refuses a 26th", async () => {
    const user = userEvent.setup();
    dialog({ sections: Array.from({ length: 27 }, (_, i) => section(i, `Part ${i + 1}`)) });
    expect(confirm()).toHaveTextContent("Split into 25 documents");
    expect(include("Part 26")).not.toBeChecked();
    await user.click(include("Part 26"));
    expect(screen.getByText("Choose at most 25 sections.")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
  });

  it("names a section that holds a file and lets the rest go once it is unchecked", async () => {
    const user = userEvent.setup();
    dialog({ sections: [section(0, "Goals"), section(1, "Mockups", true), section(2, "Risks")] });
    expect(
      screen.getByText(
        "“Mockups” has an image or file, which cannot move to another doc yet. Uncheck it to split the rest.",
      ),
    ).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    await user.click(include("Mockups"));
    expect(screen.queryByText(/cannot move to another doc/)).not.toBeInTheDocument();
    expect(confirm()).toBeEnabled();
  });

  it("says comments stay on the original, and shows why it cannot split", () => {
    const { update } = dialog({ hasComments: true });
    expect(screen.getByText("Comments stay on the original.")).toBeInTheDocument();
    update({ sections: undefined, problem: "Publish or discard your unpublished changes first." });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Publish or discard your unpublished changes first.",
    );
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Split into \d/ })).not.toBeInTheDocument();
  });

  it("starts over when the list of sections changes", async () => {
    const user = userEvent.setup();
    const { update } = dialog();
    await user.click(include("Plan"));
    update({ sections: [section(0, "Goals"), section(1, "Plan"), section(2, "New")] });
    expect(include("Plan")).toBeChecked();
  });

  it("works from the keyboard and closes on Escape", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = dialog();
    include("Goals").focus();
    await user.keyboard(" ");
    expect(include("Goals")).not.toBeChecked();
    await user.keyboard("{Escape}");
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
  });
});

describe("Split into documents, where it is offered", () => {
  const header = (
    split: { disabledReason?: string; onSplit(): void },
    editMode?: DocEditModeControl,
  ) =>
    render(
      <DocsHeaderBar
        breadcrumb={["Workspace", "Docs"]}
        tab="editor"
        onTabChange={() => {}}
        inspectorOpen={false}
        onToggleInspector={() => {}}
        split={split}
        editMode={editMode}
      />,
    );
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    screen.getByRole("button", { name: "Document options" }).focus();
    await user.keyboard("{Enter}");
    return screen.findByRole("menu");
  };

  it("is in the document menu, also for a private doc", async () => {
    const onSplit = vi.fn();
    const user = userEvent.setup();
    header({ onSplit });
    await openMenu(user);
    expect(screen.queryByText("How edits are shared")).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /^Split into documents/ }));
    expect(onSplit).toHaveBeenCalled();
  });

  it("is disabled in the menu with its reason", async () => {
    const onSplit = vi.fn();
    const user = userEvent.setup();
    header({ onSplit, disabledReason: "This doc is archived." });
    expect(await openMenu(user)).toHaveTextContent("This doc is archived.");
    const item = screen.getByRole("menuitem", { name: /^Split into documents/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
  });

  it("says a reason shared with the sharing choice only once", async () => {
    const reason = "Only people with full access to this doc can change this.";
    const user = userEvent.setup();
    header(
      { onSplit: vi.fn(), disabledReason: reason },
      { mode: "live", onChange: vi.fn(), disabledReason: reason },
    );
    await openMenu(user);
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it("is a button in the size warning, and only there while there is a warning", async () => {
    const onSplit = vi.fn();
    const user = userEvent.setup();
    const near = { bodyBytes: 480_000, nearLimit: true, overLimit: false };
    const view = render(<DocSizeNotice size={near} split={{ onSplit }} />);
    await user.click(screen.getByRole("button", { name: "Split into documents" }));
    expect(onSplit).toHaveBeenCalled();

    view.rerender(<DocSizeNotice size={null} split={{ onSplit }} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    view.rerender(
      <DocSizeNotice
        size={null}
        serverOversized
        split={{ onSplit, disabledReason: "Changing this needs a connection." }}
      />,
    );
    expect(screen.getByRole("button", { name: "Split into documents" })).toBeDisabled();
    expect(screen.getByText("Changing this needs a connection.")).toBeInTheDocument();
  });
});
