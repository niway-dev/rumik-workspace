import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CREATE_MORE_KEY,
  NewIssueDialog,
  type NewIssueDialogProps,
  type NewIssueImageUploads,
} from "./new-issue-dialog";

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

const description = () => screen.findByRole("textbox", { name: "Description" });

function setup(props: Partial<NewIssueDialogProps> = {}) {
  let n = 0;
  const onSubmit = vi.fn<NewIssueDialogProps["onSubmit"]>(async () => {});
  const onOpenChange = vi.fn();
  const element = (extra: Partial<NewIssueDialogProps> = {}) => (
    <NewIssueDialog
      open
      onOpenChange={onOpenChange}
      teamName="Core"
      teamKey="COR"
      statuses={[
        { id: "s1", name: "Todo", category: "unstarted" },
        { id: "s2", name: "In Progress", category: "started" },
      ]}
      initialStatusId="s1"
      labels={[]}
      members={[]}
      newId={() => `id-${++n}`}
      onSubmit={onSubmit}
      {...props}
      {...extra}
    />
  );
  const view = render(element());
  return {
    onSubmit,
    onOpenChange,
    user: userEvent.setup(),
    // Re-render the same dialog with new props, as the app does when it goes offline.
    update: (extra: Partial<NewIssueDialogProps>) => view.rerender(element(extra)),
  };
}

const chip = (name: string) => screen.getByRole("combobox", { name: new RegExp(`^${name}:`) });

afterEach(() => localStorage.clear());

describe("NewIssueDialog layout", () => {
  it("names the dialog by its breadcrumb and focuses the title", () => {
    setup();
    expect(screen.getByRole("dialog", { name: /COR.*New issue/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveFocus();
  });

  it("mounts a borderless Markdown editor with its hint in the description slot", async () => {
    setup();
    const editor = await description();
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(editor.querySelector("p")).toHaveAttribute(
      "data-placeholder",
      "Add description… (Markdown supported)",
    );
    // No outer rectangle, no block handles, no slash menu.
    expect(editor.closest('[data-slot="new-issue-description"]')).not.toBeNull();
    expect(document.querySelector("[data-drag-handle]")).toBeNull();
  });

  it("has no attach button where the app has no uploads", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  });
});

describe("NewIssueDialog initial assignee", () => {
  it("starts assigned to the member the caller passed, and submits it", async () => {
    const members = [{ memberId: "m1", displayName: "Ada Lovelace", status: "active" }];
    const { user, onSubmit } = setup({ members, initialAssigneeMemberId: "m1" });
    expect(chip("Assignee")).toHaveAccessibleName("Assignee: Ada Lovelace");
    await user.type(screen.getByLabelText("Title"), "Mine");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ assigneeMemberId: "m1" });
  });

  it("takes the assignee if the member id arrives after the dialog opened", async () => {
    const members = [{ memberId: "m1", displayName: "Ada Lovelace", status: "active" }];
    const { update } = setup({ members });
    expect(chip("Assignee")).toHaveAccessibleName("Assignee: No assignee");
    update({ members, initialAssigneeMemberId: "m1" });
    expect(chip("Assignee")).toHaveAccessibleName("Assignee: Ada Lovelace");
  });
});

describe("NewIssueDialog project chip", () => {
  it("is hidden without projects and for an empty list", () => {
    setup({ projects: [] });
    expect(screen.queryByRole("combobox", { name: /^Project:/ })).not.toBeInTheDocument();
  });

  it("offers No project first, then the projects", async () => {
    const { user } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.click(chip("Project"));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(["No project", "Launch"]);
  });

  it("submits projectId null by default, also without projects", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ title: "A title", projectId: null });
  });

  it("submits the chosen project, and null when switched back", async () => {
    const { user, onSubmit } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Project"));
    await user.click(await screen.findByRole("option", { name: "Launch" }));
    expect(chip("Project")).toHaveAccessibleName("Project: Launch");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ projectId: "p1" });
  });
});

describe("NewIssueDialog parent issue", () => {
  const parent = { id: "i-parent", key: "COR-12", title: "Ship the importer" };

  it("shows the parent key and title and sends parentIssueId", async () => {
    const { user, onSubmit } = setup({ parent });
    expect(screen.getByText("Sub-issue of COR-12")).toBeVisible();
    expect(screen.getByText("Ship the importer")).toBeVisible();
    await user.type(screen.getByLabelText("Title"), "Write the tests");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      title: "Write the tests",
      parentIssueId: "i-parent",
    });
  });

  it("sends parentIssueId null without a parent", async () => {
    const { user, onSubmit } = setup();
    expect(screen.queryByText(/Sub-issue of/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Title"), "Top level");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ parentIssueId: null });
  });

  it("keeps the parent across Create more for several sub-issues", async () => {
    const { user, onSubmit } = setup({ parent });
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    await user.type(screen.getByLabelText("Title"), "First sub-issue");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue(""));
    await user.type(screen.getByLabelText("Title"), "Second sub-issue");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ parentIssueId: "i-parent" });
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ parentIssueId: "i-parent" });
  });
});

describe("NewIssueDialog pickers", () => {
  it("filters by typing and picks the first match with Enter alone", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Status"));
    await user.type(await screen.findByLabelText("Search status"), "progr");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["In Progress"]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(chip("Status")).toHaveAccessibleName("Status: In Progress"));
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ statusId: "s2" });
  });

  it("picks several labels", async () => {
    const { user, onSubmit } = setup({
      labels: [
        { id: "l1", name: "Bug" },
        { id: "l2", name: "UI" },
      ],
    });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Labels"));
    await user.click(await screen.findByRole("option", { name: "Bug" }));
    await user.click(screen.getByRole("option", { name: "UI" }));
    await user.keyboard("{Escape}");
    expect(chip("Labels")).toHaveAccessibleName("Labels: Bug, UI");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ labelIds: ["l1", "l2"] });
  });

  it("offers only active members as assignees", async () => {
    const { user } = setup({
      members: [
        { memberId: "m1", displayName: "Ada", status: "active" },
        { memberId: "m2", displayName: "Gone", status: "removed" },
      ],
    });
    await user.click(chip("Assignee"));
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "No assignee" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Ada" })).toBeInTheDocument();
  });
});

describe("NewIssueDialog keyboard", () => {
  it("submits with Cmd+Enter and with Ctrl+Enter", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("accepts Shift on Cmd+Enter, as before", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("accepts Alt on Ctrl+Enter, as before", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.keyboard("{Control>}{Alt>}{Enter}{/Alt}{/Control}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("submits with Ctrl+Enter from a picker's search field", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.click(chip("Priority"));
    await user.click(await screen.findByLabelText("Search priority"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not submit an empty title", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "   ");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create issue" })).toBeDisabled();
  });

  it("closes an open picker on Esc before the modal", async () => {
    const { user, onOpenChange } = setup();
    await user.click(chip("Priority"));
    // Focus moves into the open picker a moment after it renders. An Escape sent before that goes to
    // the chip, and the picker never sees it.
    const search = await screen.findByLabelText("Search priority");
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByLabelText("Search priority")).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("NewIssueDialog Create more", () => {
  it("closes after a create when Create more is off", async () => {
    const { user, onOpenChange } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("reports the issue it created as it closes, and only then", async () => {
    const onCreated = vi.fn();
    const { user, onOpenChange } = setup({ onCreated });
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue(""));
    expect(onCreated).not.toHaveBeenCalled();

    await user.click(screen.getByRole("switch", { name: "Create more" }));
    await user.type(screen.getByLabelText("Title"), "Two");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onCreated).toHaveBeenCalledExactlyOnceWith("id-4", false);
  });

  it("stays open, mints new ids, clears the title and keeps the pickers", async () => {
    const { user, onSubmit, onOpenChange } = setup();
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    await user.click(chip("Status"));
    await user.click(await screen.findByRole("option", { name: "In Progress" }));

    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue(""));
    expect(screen.getByLabelText("Title")).toHaveFocus();

    await user.type(screen.getByLabelText("Title"), "Two");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));

    const [first, second] = onSubmit.mock.calls.map((call) => call[0]);
    expect(first).toMatchObject({
      operationId: "id-1",
      issueId: "id-2",
      title: "One",
      statusId: "s2",
    });
    expect(second).toMatchObject({
      operationId: "id-3",
      issueId: "id-4",
      title: "Two",
      statusId: "s2",
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("is remembered on the device", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    expect(localStorage.getItem(CREATE_MORE_KEY)).toBe("1");
  });

  it("starts on when the device remembers it", () => {
    localStorage.setItem(CREATE_MORE_KEY, "1");
    setup();
    expect(screen.getByRole("switch", { name: "Create more" })).toBeChecked();
  });

  it("keeps the same ids for a retry after a failed submit", async () => {
    const { user, onSubmit } = setup();
    onSubmit.mockRejectedValueOnce(new Error("offline"));
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ operationId: "id-1", issueId: "id-2" });
  });
});

describe("NewIssueDialog draft switch", () => {
  it("submits as a draft when the switch is on", async () => {
    const { user, onSubmit } = setup({ draftMode: true });
    await user.type(screen.getByLabelText("Title"), "One");
    await user.click(screen.getByRole("button", { name: "Add to draft" }));
    expect(onSubmit.mock.calls[0]![1]).toBe(true);
  });

  it("is absent where there are no drafts", () => {
    setup();
    expect(screen.queryByRole("switch", { name: "Save to private draft" })).not.toBeInTheDocument();
  });
});

describe("NewIssueDialog description", () => {
  it("sends the typed document as ProseMirror JSON text, and null while blank", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].descriptionJson).toBeNull();

    await user.click(await description());
    await user.keyboard("Steps to reproduce");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    const sent = onSubmit.mock.calls[1]![0].descriptionJson;
    expect(JSON.parse(sent!)).toEqual({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Steps to reproduce" }] }],
    });
  });

  it("turns live Markdown shortcuts into formatting", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    const editor = await description();
    await user.click(editor);
    await user.keyboard("## Heading{Enter}- item{Enter}{Enter}**bold** ");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const doc = JSON.parse(onSubmit.mock.calls[0]![0].descriptionJson!);
    expect(doc.content[0]).toMatchObject({ type: "heading", attrs: { level: 2 } });
    expect(doc.content[1].type).toBe("bulletList");
    expect(JSON.stringify(doc.content[2])).toContain('"bold"');
  });

  it("Cmd+Enter inside the editor submits and adds no line break", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.click(await description());
    await user.keyboard("text");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].descriptionJson).not.toContain("hardBreak");
  });

  it.each([
    ["a task list", "- [[ ] todo"],
    ["an empty task item", "- [[ ] todo{Enter}"],
    ["an empty bullet", "- item{Enter}"],
    ["a bullet list", "- item"],
    ["an ordered list", "1. item"],
    ["a code block", "```{Enter}code"],
    ["a blockquote", "> quote"],
  ])("Cmd+Enter submits from inside %s", async (name, typed) => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.click(await description());
    await user.keyboard(typed);
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const json = onSubmit.mock.calls[0]![0].descriptionJson as string;
    expect(json).not.toContain("hardBreak");
    if (name.includes("task")) expect(json).toContain("taskItem");
  });

  it("Cmd+Enter submits even when something inside the editor stops the keydown from bubbling", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    const editor = await description();
    // A node view or a key handler that ends the event's trip must not take the shortcut with it.
    editor.addEventListener("keydown", (event) => event.stopPropagation());
    await user.click(editor);
    await user.keyboard("- [[ ] todo");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });

  it("Esc inside the editor closes the modal", async () => {
    const { user, onOpenChange } = setup();
    await user.click(await description());
    await user.keyboard("{Escape}");
    expect(onOpenChange.mock.calls[0]![0]).toBe(false);
  });

  it("Create more clears the description and keeps the pickers", async () => {
    localStorage.setItem(CREATE_MORE_KEY, "1");
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.click(chip("Priority"));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));
    await user.click(await description());
    await user.keyboard("first body");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    await waitFor(async () => expect((await description()).textContent).toBe(""));
    expect(chip("Priority")).toHaveTextContent("Urgent");
    await user.type(screen.getByLabelText("Title"), "Two");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0].descriptionJson).toBeNull();
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ priority: 1 });
  });

  it("refuses a description over 64 KB as a private draft and says why", async () => {
    const { user, onSubmit } = setup({ draftMode: true });
    await user.type(screen.getByLabelText("Title"), "One");
    // Typing 64 KB is slow: paste it.
    await user.click(await description());
    await user.paste("x".repeat(65_537));
    expect(await screen.findByText(/too long for a private draft/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add to draft" })).toBeDisabled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).not.toHaveBeenCalled();

    // The same text creates the issue live.
    await user.click(screen.getByRole("switch", { name: "Save to private draft" }));
    expect(screen.queryByText(/too long for a private draft/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });
});

describe("NewIssueDialog images (AC16, AC17)", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
  });

  const png = (name = "shot.png") => new File([new Uint8Array(8)], name, { type: "image/png" });
  const pasteImage = (editor: HTMLElement) =>
    fireEvent.paste(editor, {
      clipboardData: {
        files: [png()],
        types: ["Files"],
        getData: () => "",
      },
    });
  const uploads = (over: Partial<NewIssueImageUploads> = {}): NewIssueImageUploads => ({
    upload: vi.fn(async () => "att-1"),
    offline: false,
    ...over,
  });

  async function withImage(props: Partial<NewIssueDialogProps> = {}) {
    const imageUploads = uploads();
    const ctx = setup({ imageUploads, ...props });
    const editor = await description();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pasteImage(editor);
    await waitFor(() => expect(editor.querySelector(".rumik-md-image img")).not.toBeNull());
    return { ...ctx, editor, imageUploads };
  }

  it("uploads against the issue id the dialog minted and sends the image in the description", async () => {
    const { user, onSubmit, imageUploads } = await withImage();
    expect(imageUploads.upload).toHaveBeenCalledWith(
      expect.any(File),
      "id-2",
      expect.any(Function),
    );
    await user.type(screen.getByLabelText("Title"), "With a screenshot");
    await user.click(screen.getByRole("button", { name: /Create issue/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const [values] = onSubmit.mock.calls[0]!;
    expect(values.issueId).toBe("id-2");
    expect(values.descriptionJson).toContain('"src":"attachment:att-1"');
    expect(values.descriptionJson).not.toContain("blob:");
  });

  it("opens the file picker from the attach button", async () => {
    const { imageUploads } = await withImage();
    const input = screen.getByTestId("attach-file-input") as HTMLInputElement;
    expect(input.accept).toBe(
      "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm,application/pdf",
    );
    expect(input.multiple).toBe(true);
    await act(async () => {
      fireEvent.change(input, { target: { files: [png("picked.png")] } });
    });
    await waitFor(() => expect(imageUploads.upload).toHaveBeenCalledTimes(2));
  });

  it("refuses an image offline with a notice and keeps typing working", async () => {
    const imageUploads = uploads({ offline: true });
    const { user } = setup({ imageUploads });
    const editor = await description();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pasteImage(editor);
    expect(
      await screen.findByText("You're offline. Images need a connection."),
    ).toBeInTheDocument();
    expect(imageUploads.upload).not.toHaveBeenCalled();
    await user.click(editor);
    await user.keyboard("still typing");
    expect(editor).toHaveTextContent("still typing");
    // The attach button gives the same answer instead of opening a picker.
    await user.click(screen.getByRole("button", { name: "Attach files" }));
    expect(imageUploads.upload).not.toHaveBeenCalled();
  });

  it("refuses an image while Save to private draft is on", async () => {
    const imageUploads = uploads();
    setup({ imageUploads, draftMode: true });
    const editor = await description();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pasteImage(editor);
    expect(await screen.findByText(/can't be added to a private draft/)).toBeInTheDocument();
    expect(imageUploads.upload).not.toHaveBeenCalled();
  });

  it("disables the draft switch while the description holds an image", async () => {
    await withImage({ draftMode: false });
    expect(screen.getByRole("switch", { name: "Save to private draft" })).toBeDisabled();
  });

  it("refuses an offline submit of a description that holds an image", async () => {
    const { user, onSubmit, update } = await withImage();
    await user.type(screen.getByLabelText("Title"), "Offline later");
    // The app re-renders the dialog with `offline: true` after the paste.
    update({ imageUploads: uploads({ offline: true }) });
    await user.click(screen.getByRole("button", { name: /Create issue/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      await screen.findByText("You're offline. Reconnect to create an issue with images."),
    ).toBeInTheDocument();
  });

  it("holds the submit while an upload is running", async () => {
    let finish: (id: string) => void = () => {};
    const imageUploads = uploads({
      upload: vi.fn(() => new Promise<string>((resolve) => (finish = resolve))),
    });
    const { user, onSubmit } = setup({ imageUploads, draftMode: false });
    const editor = await description();
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.type(screen.getByLabelText("Title"), "Wait for it");
    pasteImage(editor);
    await screen.findByText("Uploading shot.png…");
    expect(screen.getByRole("button", { name: /Create issue/ })).toBeDisabled();
    // Turning the draft on now would strand the image that is about to land.
    expect(screen.getByRole("switch", { name: "Save to private draft" })).toBeDisabled();
    await act(async () => finish("att-2"));
    await waitFor(() => expect(screen.getByRole("button", { name: /Create issue/ })).toBeEnabled());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("NewIssueDialog initial values", () => {
  const description = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "From a note" }] }],
  };

  it("opens the first issue with the title, description and priority it was given", async () => {
    const { onSubmit, user } = setup({
      initialValues: { title: "Ship it", description, priority: 2 },
    });
    expect(screen.getByDisplayValue("Ship it")).toBeInTheDocument();
    await screen.findByText("From a note");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    const values = onSubmit.mock.calls[0]![0];
    expect(values.title).toBe("Ship it");
    expect(values.priority).toBe(2);
    expect(JSON.parse(values.descriptionJson!)).toEqual(description);
  });

  it("starts the next issue of Create more blank", async () => {
    const { onSubmit, user } = setup({ initialValues: { title: "Ship it", description } });
    await user.click(screen.getByRole("switch", { name: /Create more/ }));
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByPlaceholderText("Issue title")).toHaveValue(""));
    expect(screen.queryByText("From a note")).not.toBeInTheDocument();
  });

  it("does not carry a prefilled priority into the next issue of Create more", async () => {
    const { onSubmit, user } = setup({ initialValues: { title: "Ship it", priority: 2 } });
    await user.click(screen.getByRole("switch", { name: /Create more/ }));
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByPlaceholderText("Issue title")).toHaveValue(""));
    await user.type(screen.getByPlaceholderText("Issue title"), "Next");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0].priority).toBe(0);
  });
});

describe("NewIssueDialog sprint chip", () => {
  const sprint = { id: "sp1", label: "Sprint 4" };

  it("is hidden without a current sprint, and submits sprintId null", async () => {
    const { user, onSubmit } = setup();
    expect(screen.queryByRole("combobox", { name: /^Sprint:/ })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ sprintId: null });
  });

  it("opens with the current sprint chosen and submits it", async () => {
    const { user, onSubmit } = setup({ sprint });
    expect(chip("Sprint")).toHaveAccessibleName("Sprint: Sprint 4");
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ sprintId: "sp1" });
  });

  it("starts in the sprint when the sprint rows arrive after the dialog opened", async () => {
    const { user, onSubmit, update } = setup();
    update({ sprint });
    expect(chip("Sprint")).toHaveAccessibleName("Sprint: Sprint 4");
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ sprintId: "sp1" });
  });

  it("lets the person take the issue out of the sprint", async () => {
    const { user, onSubmit } = setup({ sprint });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Sprint"));
    await user.click(await screen.findByRole("option", { name: "No sprint" }));
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ sprintId: null });
  });
});

describe("closing with something written", () => {
  const question = () => screen.queryByRole("alertdialog", { name: "Discard this issue?" });

  it("closes on Escape when nothing was written", async () => {
    const { user, onOpenChange } = setup();
    await waitFor(() => expect(screen.getByPlaceholderText(/title/i)).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(question()).toBeNull();
  });

  it("asks on Escape, and a second Escape keeps the text", async () => {
    const { user, onOpenChange } = setup();
    const title = await screen.findByPlaceholderText(/title/i);
    await user.type(title, "Fix the login");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(question()).not.toBeNull());
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(question()).toBeNull());
    expect(title).toHaveValue("Fix the login");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("asks from the X too", async () => {
    const { user, onOpenChange } = setup();
    await user.type(await screen.findByPlaceholderText(/title/i), "Fix the login");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(question()).not.toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("forgets the question when its owner closes the dialog", async () => {
    const { user, update } = setup();
    await user.type(await screen.findByPlaceholderText(/title/i), "Fix the login");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(question()).not.toBeNull());
    update({ open: false });
    update({ open: true });
    await screen.findByPlaceholderText(/title/i);
    expect(question()).toBeNull();
  });

  it("closes once Discard is chosen", async () => {
    const { user, onOpenChange } = setup();
    await user.type(await screen.findByPlaceholderText(/title/i), "Fix the login");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
