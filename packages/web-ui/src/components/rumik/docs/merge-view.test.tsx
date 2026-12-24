import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Block } from "@rumik/domain/docs";
import {
  DocMergeView,
  type DocMergeHunk,
  type DocMergeLabels,
  type DocMergeResolution,
  type DocMergeViewProps,
} from "./doc-merge-view";

const DEFAULT_LABELS: DocMergeLabels = {
  mineTitle: "Your offline edits",
  theirsTitle: "Published version",
  autoMineLabel: "From you",
  autoTheirsLabel: "From your team",
  autoBothLabel: "Changed by both",
  deletedMineLabel: "Deleted by you",
  deletedTheirsLabel: "Deleted by your team",
  deletedBothLabel: "Deleted by both",
  reasonLabels: {
    "modify-modify": "Both of you edited this section",
    "delete-modify": "One side deleted what the other edited",
    "insert-insert": "Both of you added different text here",
    ambiguous: "Repeated blocks could not be matched automatically",
  },
  discardLabel: "Discard my draft",
  discardConfirmMessage:
    "Discard your offline edits? Your unsaved changes on this device will be removed.",
  intro: "You edited this offline while someone else saved it. Choose what stays, then publish.",
};

const p = (text: string): Block => ({ type: "paragraph", content: [{ type: "text", text }] });
const h = (level: number, text: string): Block => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});

const SAMPLE_HUNKS: DocMergeHunk[] = [
  {
    kind: "stable",
    key: "s0",
    origin: "unchanged",
    blocks: [h(2, "Overview"), p("Shared opening paragraph.")],
  },
  {
    kind: "stable",
    key: "s1",
    origin: "mine",
    blocks: [p("Added automatically from my draft.")],
  },
  {
    kind: "stable",
    key: "s2",
    origin: "theirs",
    blocks: [p("Added automatically by a teammate.")],
  },
  {
    kind: "stable",
    key: "s3",
    origin: "mine",
    blocks: [],
    deleted: [p("Old line I deleted.")],
  },
  {
    kind: "conflict",
    id: 0,
    reason: "modify-modify",
    base: "Ship on March 1.",
    mine: "Ship on March 15.",
    theirs: "Ship on March 30.",
    baseBlocks: [p("Ship on March 1.")],
    mineBlocks: [p("Ship on March 15.")],
    theirsBlocks: [p("Ship on March 30.")],
  },
  {
    kind: "conflict",
    id: 1,
    reason: "delete-modify",
    base: "Budget: 10",
    mine: "",
    theirs: "Budget: 12",
    baseBlocks: [p("Budget: 10")],
    mineBlocks: [],
    theirsBlocks: [p("Budget: 12")],
  },
];

function StatefulMergeView(
  overrides: Partial<
    Omit<DocMergeViewProps, "resolutions" | "onResolve" | "onClearResolution" | "labels">
  > & {
    labels?: Partial<DocMergeLabels>;
    initialResolutions?: Record<number, DocMergeResolution>;
    onResolveSpy?: (id: number, r: DocMergeResolution) => void;
    onClearSpy?: (id: number) => void;
  } = {},
) {
  const {
    initialResolutions = {},
    onResolveSpy,
    onClearSpy,
    hunks = SAMPLE_HUNKS,
    onPublish = vi.fn(),
    labels,
    ...rest
  } = overrides;
  const [resolutions, setResolutions] =
    useState<Record<number, DocMergeResolution>>(initialResolutions);
  return (
    <DocMergeView
      title="Q1 Plan"
      hunks={hunks}
      resolutions={resolutions}
      onResolve={(id, resolution) => {
        onResolveSpy?.(id, resolution);
        setResolutions((curr) => ({ ...curr, [id]: resolution }));
      }}
      onClearResolution={(id) => {
        onClearSpy?.(id);
        setResolutions((curr) => {
          const { [id]: _drop, ...next } = curr;
          return next;
        });
      }}
      onPublish={onPublish}
      labels={{ ...DEFAULT_LABELS, ...labels }}
      {...rest}
    />
  );
}

describe("DocMergeView", () => {
  it("renders the full document in reading form with margin labels for auto-merged text and collapsed deletions", async () => {
    const user = userEvent.setup();
    render(<StatefulMergeView />);

    expect(screen.getByText("Shared opening paragraph.")).toBeInTheDocument();
    expect(screen.getByText("Added automatically from my draft.")).toBeInTheDocument();
    expect(screen.getByText("Added automatically by a teammate.")).toBeInTheDocument();
    expect(screen.getByText("From you")).toBeInTheDocument();
    expect(screen.getByText("From your team")).toBeInTheDocument();

    expect(screen.queryByText("Old line I deleted.")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /Deleted by you/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Old line I deleted.")).toBeInTheDocument();

    expect(document.querySelectorAll(".ProseMirror")).toHaveLength(0);
  });

  it("shows named card groups, 'Delete this text' for deletions, and resolves via mouse only", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn();
    const onResolveSpy = vi.fn();
    render(
      <StatefulMergeView
        onPublish={onPublish}
        onResolveSpy={onResolveSpy}
        labels={{ mineTitle: "Your draft" }}
      />,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("0 of 2 decided");
    const publish = screen.getByRole("button", { name: "Publish" });
    expect(publish).toBeDisabled();

    const group1 = screen.getByRole("group", { name: /conflict 1/i });
    expect(within(group1).getByText("Published version")).toBeInTheDocument();
    expect(within(group1).getByText("Your draft")).toBeInTheDocument();

    const group2 = screen.getByRole("group", { name: /conflict 2/i });
    expect(within(group2).getByText("Delete this text")).toBeInTheDocument();

    await user.click(within(group1).getByRole("button", { name: "Keep your draft" }));
    expect(onResolveSpy).toHaveBeenCalledWith(0, { source: "mine", text: "Ship on March 15." });
    expect(status).toHaveTextContent("1 of 2 decided");
    expect(publish).toBeDisabled();

    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    expect(conflict2).toHaveFocus();

    await user.click(within(conflict2).getByRole("button", { name: /Keep both/i }));
    expect(onResolveSpy).toHaveBeenCalledWith(1, { source: "both", text: "" });
    expect(status).toHaveTextContent("2 of 2 decided");
    expect(publish).toBeEnabled();
    expect(publish).toHaveFocus();

    await user.click(publish);
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard-only navigation, picking, writing own text, undo, and stands down outside focus or inside inputs/dialogs", async () => {
    const user = userEvent.setup();
    const onResolveSpy = vi.fn();
    const onPublish = vi.fn();
    const { container } = render(
      <div>
        <button type="button">Outside button</button>
        <StatefulMergeView onResolveSpy={onResolveSpy} onPublish={onPublish} />
      </div>,
    );

    const outside = screen.getByRole("button", { name: "Outside button" });
    const mergeRoot = container.querySelector('[data-slot="doc-merge-view"]')!;
    outside.focus();
    fireEvent.keyDown(mergeRoot, { key: "1" });
    expect(onResolveSpy).not.toHaveBeenCalled();

    const conflict1 = screen.getByRole("region", { name: /Conflict 1/i });
    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    conflict1.focus();
    await user.keyboard("j");
    expect(conflict2).toHaveFocus();
    await user.keyboard("k");
    expect(conflict1).toHaveFocus();

    await user.keyboard("1");
    expect(onResolveSpy).toHaveBeenLastCalledWith(0, {
      source: "theirs",
      text: "Ship on March 30.",
    });
    expect(conflict2).toHaveFocus();

    await user.keyboard("e");
    const textarea = screen.getByRole("textbox", { name: /Write how this section should read/i });
    expect(textarea).toHaveFocus();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    await user.clear(textarea);
    await user.type(textarea, "Budget: 15 (agreed)");
    expect(onResolveSpy).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Use this text" }));
    expect(onResolveSpy).toHaveBeenLastCalledWith(1, {
      source: "edited",
      text: "Budget: 15 (agreed)",
    });
    expect(screen.getByRole("status")).toHaveTextContent("2 of 2 decided");

    fireEvent.keyDown(document.activeElement!, { key: "z", ctrlKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 decided");
    expect(screen.getByRole("region", { name: /Conflict 2/i })).toHaveFocus();

    await user.keyboard("2");
    expect(onResolveSpy).toHaveBeenLastCalledWith(1, { source: "mine", text: "" });
    expect(screen.getByRole("status")).toHaveTextContent("2 of 2 decided");
  });

  it("ignores the choice keys on a button outside the conflicts, so Publish keeps the last decision", async () => {
    const user = userEvent.setup();
    const onResolveSpy = vi.fn();
    render(<StatefulMergeView onResolveSpy={onResolveSpy} />);

    screen.getByRole("region", { name: /Conflict 1/i }).focus();
    await user.keyboard("2e");
    const textarea = screen.getByRole("textbox", { name: /Write how this section should read/i });
    await user.clear(textarea);
    await user.type(textarea, "Budget: 15");
    await user.click(screen.getByRole("button", { name: "Use this text" }));
    const publish = screen.getByRole("button", { name: "Publish" });
    expect(publish).toHaveFocus();
    expect(onResolveSpy).toHaveBeenCalledTimes(2);

    await user.keyboard("123e");
    expect(onResolveSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(publish).toHaveFocus();

    await user.keyboard("k");
    expect(screen.getByRole("region", { name: /Conflict 1/i })).toHaveFocus();
    await user.keyboard("1");
    expect(onResolveSpy).toHaveBeenLastCalledWith(0, {
      source: "theirs",
      text: "Ship on March 30.",
    });
  });

  it("suppresses keyboard shortcuts while a dialog or menu is open", () => {
    const onResolveSpy = vi.fn();
    const { unmount } = render(
      <div>
        <div role="dialog" aria-modal="true">
          Modal
        </div>
        <StatefulMergeView onResolveSpy={onResolveSpy} />
      </div>,
    );
    const conflict1 = screen.getByRole("region", { name: /Conflict 1/i });
    conflict1.focus();
    fireEvent.keyDown(conflict1, { key: "1" });
    expect(onResolveSpy).not.toHaveBeenCalled();
    unmount();

    const { container } = render(<StatefulMergeView onResolveSpy={onResolveSpy} />);
    const mergeRoot = container.querySelector('[data-slot="doc-merge-view"]')!;
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const menuItem = document.createElement("button");
    menuItem.setAttribute("role", "menuitem");
    menuItem.textContent = "Menu item";
    menu.appendChild(menuItem);
    mergeRoot.appendChild(menu);
    menuItem.focus();
    fireEvent.keyDown(menuItem, { key: "1" });
    expect(onResolveSpy).not.toHaveBeenCalled();
  });

  it("allows changing a decided conflict and undoing via the visible Undo button", async () => {
    const user = userEvent.setup();
    render(<StatefulMergeView />);

    const group1 = screen.getByRole("group", { name: /conflict 1/i });
    await user.click(within(group1).getByRole("button", { name: "Keep published version" }));
    expect(screen.getByText(/Kept published version/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("status")).toHaveTextContent("0 of 2 decided");

    await user.click(screen.getByRole("button", { name: /Undo/i }));
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 decided");
  });

  it("confirms discard inline for every source and keeps draft on Close", async () => {
    const user = userEvent.setup();
    const onDiscardDraft = vi.fn();
    const onClose = vi.fn();
    render(
      <StatefulMergeView
        onDiscardDraft={onDiscardDraft}
        onClose={onClose}
        labels={{
          discardLabel: "Discard draft",
          discardConfirmMessage:
            "Discard this draft? The Markdown file on your computer keeps your text.",
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDiscardDraft).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onDiscardDraft).not.toHaveBeenCalled();
    expect(
      screen.getByText("Discard this draft? The Markdown file on your computer keeps your text."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onDiscardDraft).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    const confirmRegion = screen.getByRole("region", { name: /Confirm discard/i });
    await user.click(within(confirmRegion).getByRole("button", { name: "Discard draft" }));
    expect(onDiscardDraft).toHaveBeenCalledTimes(1);
  });

  it("enables Publish immediately for a 0-conflict review (agent proposal)", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn();
    render(
      <StatefulMergeView
        hunks={[
          { kind: "stable", key: "s0", origin: "unchanged", blocks: [p("Existing")] },
          { kind: "stable", key: "s1", origin: "mine", blocks: [p("Proposed line")] },
        ]}
        onPublish={onPublish}
        labels={{ autoMineLabel: "From agent", intro: "An agent proposed this change." }}
      />,
    );
    expect(screen.getByText("An agent proposed this change.")).toBeInTheDocument();
    expect(screen.getByText("From agent")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/No conflicts/i);
    const publish = screen.getByRole("button", { name: "Publish" });
    expect(publish).toBeEnabled();
    await user.click(publish);
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it("stages a Desktop AI suggestion without applying or publishing until accepted", async () => {
    const user = userEvent.setup();
    const onRun = vi.fn();
    const onResolveSpy = vi.fn();
    const onPublish = vi.fn();
    render(
      <StatefulMergeView
        onResolveSpy={onResolveSpy}
        onPublish={onPublish}
        resolver={{
          label: "Resolve with Claude",
          onRun,
          proposals: {
            0: {
              status: "ready",
              summary: ["Mine moved date to March 15.", "Theirs moved date to March 30."],
              text: "Ship on March 22.",
            },
          },
        }}
      />,
    );

    const conflict1 = screen.getByRole("region", { name: /Conflict 1/i });
    await user.click(within(conflict1).getByRole("button", { name: "Resolve with Claude" }));
    expect(onRun).toHaveBeenCalledWith(0);
    expect(within(conflict1).getByText("Mine moved date to March 15.")).toBeInTheDocument();
    expect(onResolveSpy).not.toHaveBeenCalled();

    await user.click(within(conflict1).getByRole("button", { name: "Use this suggestion" }));
    expect(onResolveSpy).toHaveBeenCalledWith(0, { source: "ade", text: "Ship on March 22." });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("renders images and file blocks from resolved attachment URLs in both versions", () => {
    const imageBlock = (id: string, alt: string): Block => ({
      type: "paragraph",
      content: [{ type: "image", attrs: { src: `attachment:${id}`, alt } }],
    });
    const fileBlock = (id: string, name: string): Block => ({
      type: "fileBlock",
      attrs: { src: `attachment:${id}`, name },
    });
    render(
      <StatefulMergeView
        hunks={[
          {
            kind: "conflict",
            id: 0,
            reason: "modify-modify",
            base: "",
            mine: "![Mine pic](attachment:att-mine)",
            theirs: "![Theirs pic](attachment:att-theirs)",
            baseBlocks: [],
            mineBlocks: [imageBlock("att-mine", "Mine pic"), fileBlock("att-pdf", "spec.pdf")],
            theirsBlocks: [imageBlock("att-theirs", "Theirs pic")],
          },
        ]}
        attachments={{
          urls: {
            "att-mine": "https://files.test/mine.png",
            "att-theirs": "https://files.test/theirs.png",
            "att-pdf": "https://files.test/spec.pdf",
          },
          files: {
            "att-pdf": { contentType: "application/pdf", size: 2048, fileName: "spec.pdf" },
          },
          offline: false,
        }}
      />,
    );

    expect(screen.getByAltText("Mine pic")).toHaveAttribute("src", "https://files.test/mine.png");
    expect(screen.getByAltText("Theirs pic")).toHaveAttribute(
      "src",
      "https://files.test/theirs.png",
    );
    expect(screen.getByText("spec.pdf")).toBeInTheDocument();
    expect(screen.getByText("2 KB")).toBeInTheDocument();
  });

  it("does not choose a card when clicking a link, Download, video, or ending a text selection; its Keep button does", async () => {
    const user = userEvent.setup();
    const onResolveSpy = vi.fn();
    const linkPara: Block = {
      type: "paragraph",
      content: [
        { type: "text", text: "See " },
        {
          type: "text",
          text: "the spec",
          marks: [{ type: "link", attrs: { href: "https://example.com/spec" } }],
        },
      ],
    };
    const fileBlock: Block = {
      type: "fileBlock",
      attrs: { src: "attachment:att-pdf", name: "spec.pdf" },
    };
    const videoBlock: Block = {
      type: "fileBlock",
      attrs: { src: "attachment:att-vid", name: "demo.mp4" },
    };
    render(
      <StatefulMergeView
        onResolveSpy={onResolveSpy}
        hunks={[
          {
            kind: "conflict",
            id: 0,
            reason: "modify-modify",
            base: "",
            mine: "",
            theirs: "",
            baseBlocks: [],
            mineBlocks: [linkPara, fileBlock],
            theirsBlocks: [videoBlock],
          },
        ]}
        attachments={{
          urls: {
            "att-pdf": "https://files.test/spec.pdf",
            "att-vid": "https://files.test/demo.mp4",
          },
          files: {
            "att-pdf": { contentType: "application/pdf", size: 2048, fileName: "spec.pdf" },
            "att-vid": { contentType: "video/mp4", size: 4096, fileName: "demo.mp4" },
          },
          offline: false,
        }}
      />,
    );

    const group = screen.getByRole("group", { name: /conflict 1/i });
    const link = within(group).getByRole("link", { name: "the spec" });
    expect(link.closest("button")).toBeNull();
    fireEvent.click(link);
    fireEvent.click(within(group).getByRole("link", { name: "Download" }));
    const video = group.querySelector("video")!;
    expect(video).not.toBeNull();
    fireEvent.click(video);
    expect(onResolveSpy).not.toHaveBeenCalled();

    fireEvent.error(video);
    expect(within(group).getByText(/This video cannot be played here/i)).toBeInTheDocument();

    const spySelection = vi
      .spyOn(window, "getSelection")
      .mockReturnValue({ toString: () => "See " } as unknown as Selection);
    fireEvent.click(within(group).getByText("See"));
    expect(onResolveSpy).not.toHaveBeenCalled();
    spySelection.mockRestore();

    fireEvent.mouseDown(link);
    fireEvent.click(within(group).getByText("See"));
    expect(onResolveSpy).not.toHaveBeenCalled();

    await user.click(within(group).getByRole("button", { name: /Keep published version/i }));
    expect(onResolveSpy).toHaveBeenCalledWith(0, { source: "theirs", text: "" });
  });

  it("allows clicking plain text inside a choice card to pick that version", async () => {
    const user = userEvent.setup();
    const onResolveSpy = vi.fn();
    render(<StatefulMergeView onResolveSpy={onResolveSpy} />);
    const group1 = screen.getByRole("group", { name: /conflict 1/i });
    await user.click(within(group1).getByText("15."));
    expect(onResolveSpy).toHaveBeenCalledWith(0, { source: "mine", text: "Ship on March 15." });
  });

  it("ignores repeated keydown events for 1/2/3/E/undo while allowing J/K to repeat", () => {
    const onResolveSpy = vi.fn();
    render(<StatefulMergeView onResolveSpy={onResolveSpy} />);
    const conflict1 = screen.getByRole("region", { name: /Conflict 1/i });
    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    conflict1.focus();

    fireEvent.keyDown(conflict1, { key: "1", repeat: true });
    fireEvent.keyDown(conflict1, { key: "2", repeat: true });
    fireEvent.keyDown(conflict1, { key: "3", repeat: true });
    fireEvent.keyDown(conflict1, { key: "e", repeat: true });
    expect(onResolveSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(conflict1, { key: "j", repeat: true });
    expect(conflict2).toHaveFocus();
    fireEvent.keyDown(conflict2, { key: "k", repeat: true });
    expect(conflict1).toHaveFocus();

    fireEvent.keyDown(conflict1, { key: "1" });
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 decided");
    fireEvent.keyDown(document.activeElement!, { key: "z", ctrlKey: true, repeat: true });
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 decided");
  });

  it("disables all choice controls and keys while publishing is true", () => {
    const onResolveSpy = vi.fn();
    const onClearSpy = vi.fn();
    render(
      <StatefulMergeView
        publishing
        initialResolutions={{ 0: { source: "theirs", text: "Ship on March 30." } }}
        onResolveSpy={onResolveSpy}
        onClearSpy={onClearSpy}
        resolver={{
          label: "Resolve with Claude",
          onRun: vi.fn(),
          proposals: {
            1: { status: "ready", summary: ["A", "B"], text: "Merged" },
          },
        }}
      />,
    );

    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    expect(screen.getByRole("button", { name: "Change" })).toBeDisabled();
    expect(
      within(conflict2).getByRole("button", { name: /Keep published version/i }),
    ).toBeDisabled();
    expect(within(conflict2).getByRole("button", { name: /Keep both/i })).toBeDisabled();
    expect(within(conflict2).getByRole("button", { name: /Write my own/i })).toBeDisabled();
    expect(within(conflict2).getByRole("button", { name: "Resolve with Claude" })).toBeDisabled();
    expect(within(conflict2).getByRole("button", { name: "Use this suggestion" })).toBeDisabled();

    fireEvent.click(within(conflict2).getByText("Budget: 12"));
    conflict2.focus();
    fireEvent.keyDown(conflict2, { key: "1" });
    fireEvent.keyDown(conflict2, { key: "2" });
    fireEvent.keyDown(conflict2, { key: "3" });
    fireEvent.keyDown(conflict2, { key: "e" });
    expect(onResolveSpy).not.toHaveBeenCalled();
    expect(onClearSpy).not.toHaveBeenCalled();
  });

  it("shows a visible placeholder for unknown blocks and marks, and handles every schema node and mark", async () => {
    const { editorSchema } = await import("@rumik/markdown");
    const unknownBlock: Block = { type: "futureDiagram", attrs: { id: "d1" } };
    const unknownMarkBlock: Block = {
      type: "paragraph",
      content: [{ type: "text", text: "Tagged", marks: [{ type: "futureHighlight" }] }],
    };
    const { unmount } = render(
      <StatefulMergeView
        hunks={[
          {
            kind: "stable",
            key: "u0",
            origin: "unchanged",
            blocks: [unknownBlock, unknownMarkBlock],
          },
        ]}
      />,
    );
    expect(screen.getByText("Block that cannot be shown here")).toBeInTheDocument();
    expect(document.querySelector('[data-unknown-mark="futureHighlight"]')).not.toBeNull();
    unmount();

    const sampleForNode = (name: string): Block => {
      switch (name) {
        case "paragraph":
          return p("para");
        case "heading":
          return h(2, "head");
        case "bulletList":
        case "listItem":
          return { type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] };
        case "orderedList":
          return { type: "orderedList", content: [{ type: "listItem", content: [p("item")] }] };
        case "taskList":
        case "taskItem":
          return {
            type: "taskList",
            content: [{ type: "taskItem", attrs: { checked: true }, content: [p("todo")] }],
          };
        case "blockquote":
          return { type: "blockquote", content: [p("quote")] };
        case "callout":
          return { type: "callout", attrs: { kind: "note", title: "Tip" }, content: [p("note")] };
        case "codeBlock":
          return {
            type: "codeBlock",
            attrs: { language: "ts" },
            content: [{ type: "text", text: "x" }],
          };
        case "horizontalRule":
          return { type: "horizontalRule" };
        case "table":
        case "tableRow":
        case "tableHeader":
        case "tableCell":
          return {
            type: "table",
            content: [
              { type: "tableRow", content: [{ type: "tableHeader", content: [p("H")] }] },
              { type: "tableRow", content: [{ type: "tableCell", content: [p("C")] }] },
            ],
          };
        case "fileBlock":
          return { type: "fileBlock", attrs: { src: "attachment:a1", name: "a.pdf" } };
        case "recordingBlock":
          return { type: "recordingBlock", attrs: { title: "Rec", durationMs: 1000, lines: [] } };
        case "text":
          return p("text");
        case "hardBreak":
          return {
            type: "paragraph",
            content: [
              { type: "text", text: "a" },
              { type: "hardBreak" },
              { type: "text", text: "b" },
            ],
          };
        case "image":
          return {
            type: "paragraph",
            content: [{ type: "image", attrs: { src: "https://example.com/a.png", alt: "pic" } }],
          };
        case "wikiLink":
          return { type: "paragraph", content: [{ type: "wikiLink", attrs: { key: "DOC-1" } }] };
        default:
          return { type: name };
      }
    };

    const blocks = Object.keys(editorSchema.nodes)
      .filter((name) => name !== "doc")
      .map(sampleForNode);
    const markBlocks: Block[] = Object.keys(editorSchema.marks).map((markName) => ({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: `mark-${markName}`,
          marks: [
            markName === "link"
              ? { type: "link", attrs: { href: "https://example.com" } }
              : { type: markName },
          ],
        },
      ],
    }));

    const { container } = render(
      <StatefulMergeView
        hunks={[
          {
            kind: "stable",
            key: "schema",
            origin: "unchanged",
            blocks: [...blocks, ...markBlocks],
          },
        ]}
      />,
    );
    expect(
      container.querySelector("[data-unknown-block], [data-unknown-inline], [data-unknown-mark]"),
    ).toBeNull();
  });

  it("renders agent-specific conflict headings from labels.reasonLabels", () => {
    render(
      <StatefulMergeView
        labels={{
          mineTitle: "Agent proposal",
          theirsTitle: "Published version",
          autoMineLabel: "From agent",
          autoTheirsLabel: "From your team",
          autoBothLabel: "Changed by both",
          deletedMineLabel: "Deleted by agent",
          deletedTheirsLabel: "Deleted by your team",
          deletedBothLabel: "Deleted by both",
          reasonLabels: {
            "modify-modify": "The agent and your team edited this section",
            "delete-modify": "One side deleted what the other edited",
            "insert-insert": "The agent and your team added different text here",
            ambiguous: "Repeated blocks could not be matched automatically",
          },
          discardLabel: "Reject proposal",
          discardConfirmMessage: "Reject this proposal? The agent's changes will be discarded.",
          intro: "An agent proposed this change.",
        }}
      />,
    );
    expect(screen.getByText(/The agent and your team edited this section/)).toBeInTheDocument();
  });

  it("enforces link and image allow-lists and renders rich blocks and word highlights with size fallback", () => {
    const hugeA = Array.from({ length: 160 }, (_, idx) => `alpha${idx}`).join(" ");
    const hugeB = Array.from({ length: 160 }, (_, idx) => `beta${idx}`).join(" ");
    const richBlocks: Block[] = [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Bad link",
            marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
          },
          { type: "text", text: " " },
          {
            type: "text",
            text: "Good link",
            marks: [{ type: "link", attrs: { href: "https://example.com/ok" } }],
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "image",
            attrs: { src: "data:image/svg+xml;base64,PHN2Zz4=", alt: "Inline SVG" },
          },
          {
            type: "image",
            attrs: { src: "https://example.com/real.png", alt: "Web picture" },
          },
        ],
      },
      {
        type: "callout",
        attrs: { kind: "warning", title: "Heads up" },
        content: [p("Check the release date.")],
      },
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: true }, content: [p("Ship build")] },
          { type: "taskItem", attrs: { checked: false }, content: [p("Write notes")] },
        ],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableHeader", attrs: { colspan: 2 }, content: [p("Summary")] }],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [p("Owner")] },
              { type: "tableCell", content: [p("Alice")] },
            ],
          },
        ],
      },
      {
        type: "recordingBlock",
        attrs: {
          title: "Standup",
          durationMs: 65_000,
          lines: [{ timeMs: 12_000, speaker: "Sam", text: "Ready to ship." }],
        },
      },
      {
        type: "paragraph",
        content: [
          { type: "wikiLink", attrs: { key: "DOC-1", label: "Roadmap" } },
          { type: "text", text: " " },
          { type: "wikiLink", attrs: { key: "DOC-2", label: "Missing page", kind: "ghost" } },
        ],
      },
    ];

    const { container } = render(
      <StatefulMergeView
        hunks={[
          { kind: "stable", key: "rich", origin: "unchanged", blocks: richBlocks },
          {
            kind: "conflict",
            id: 0,
            reason: "modify-modify",
            base: "",
            mine: "Ship on March 15.",
            theirs: "Ship on March 30.",
            baseBlocks: [],
            mineBlocks: [p("Ship on March 15.")],
            theirsBlocks: [p("Ship on March 30.")],
          },
          {
            kind: "conflict",
            id: 1,
            reason: "modify-modify",
            base: "",
            mine: hugeA,
            theirs: hugeB,
            baseBlocks: [],
            mineBlocks: [p(hugeA)],
            theirsBlocks: [p(hugeB)],
          },
        ]}
      />,
    );

    expect(screen.getByText("Bad link").closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "Good link" })).toHaveAttribute(
      "href",
      "https://example.com/ok",
    );

    expect(screen.getByText("Inline SVG")).toBeInTheDocument();
    expect(screen.queryByAltText("Inline SVG")).toBeNull();
    expect(screen.getByAltText("Web picture")).toHaveAttribute(
      "src",
      "https://example.com/real.png",
    );

    const callout = container.querySelector('[data-callout="warning"]')!;
    expect(callout).not.toBeNull();
    expect(within(callout as HTMLElement).getByText("Heads up")).toBeInTheDocument();
    expect(within(callout as HTMLElement).getByText("Check the release date.")).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[0]).toBeDisabled();
    expect(checkboxes[1]).not.toBeChecked();

    expect(screen.getByRole("columnheader", { name: "Summary" })).toHaveAttribute("colspan", "2");
    expect(screen.getByRole("cell", { name: "Alice" })).toBeInTheDocument();

    expect(screen.getByText("Standup")).toBeInTheDocument();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    expect(screen.getByText("[00:12]")).toBeInTheDocument();
    expect(screen.getByText("Sam:")).toBeInTheDocument();
    expect(screen.getByText(/Ready to ship\./)).toBeInTheDocument();

    expect(container.querySelector('[data-wiki-link="DOC-1"]')).toHaveTextContent("Roadmap");
    expect(
      container.querySelector('[data-wiki-link="DOC-2"][data-kind="ghost"]'),
    ).toHaveTextContent("Missing page");

    const smallGroup = screen.getByRole("group", { name: /conflict 1/i });
    const marks = smallGroup.querySelectorAll("mark");
    expect(Array.from(marks).map((el) => el.textContent)).toEqual(["30.", "15."]);

    const hugeGroup = screen.getByRole("group", { name: /conflict 2/i });
    expect(hugeGroup.querySelectorAll("mark")).toHaveLength(0);
    expect(within(hugeGroup).getByText(hugeA)).toBeInTheDocument();
  });
});
