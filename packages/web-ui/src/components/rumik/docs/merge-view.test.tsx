import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Block } from "@rumik/domain/docs";
import {
  DocMergeView,
  type DocMergeHunk,
  type DocMergeResolution,
  type DocMergeViewProps,
} from "./doc-merge-view";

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
  overrides: Partial<Omit<DocMergeViewProps, "resolutions" | "onResolve" | "onClearResolution">> & {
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

    // Deleted block starts collapsed as "Deleted by you" and expands on click.
    expect(screen.queryByText("Old line I deleted.")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /Deleted by you/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Old line I deleted.")).toBeInTheDocument();

    // No ProseMirror editor mounted per block.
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

    // Named group for the two cards.
    const group1 = screen.getByRole("group", { name: /conflict 1/i });
    expect(within(group1).getByText("Published version")).toBeInTheDocument();
    expect(within(group1).getByText("Your draft")).toBeInTheDocument();

    // Delete against edit shows "Delete this text", never an empty card.
    const group2 = screen.getByRole("group", { name: /conflict 2/i });
    expect(within(group2).getByText("Delete this text")).toBeInTheDocument();

    // Click "Your draft" on conflict 1.
    await user.click(within(group1).getByRole("button", { name: /Your draft/i }));
    expect(onResolveSpy).toHaveBeenCalledWith(0, { source: "mine", text: "Ship on March 15." });
    expect(status).toHaveTextContent("1 of 2 decided");
    expect(publish).toBeDisabled();

    // Focus moved to conflict 2 automatically.
    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    expect(conflict2).toHaveFocus();

    // Click "Keep both" on conflict 2.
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
    render(
      <div>
        <button type="button">Outside button</button>
        <StatefulMergeView onResolveSpy={onResolveSpy} onPublish={onPublish} />
      </div>,
    );

    // Keys do nothing when focus is outside the merge screen.
    const outside = screen.getByRole("button", { name: "Outside button" });
    outside.focus();
    fireEvent.keyDown(outside, { key: "1" });
    expect(onResolveSpy).not.toHaveBeenCalled();

    // Focus conflict 1, press J to jump to conflict 2, K to jump back to conflict 1.
    const conflict1 = screen.getByRole("region", { name: /Conflict 1/i });
    const conflict2 = screen.getByRole("region", { name: /Conflict 2/i });
    conflict1.focus();
    await user.keyboard("j");
    expect(conflict2).toHaveFocus();
    await user.keyboard("k");
    expect(conflict1).toHaveFocus();

    // Press 1 -> chooses Published version (theirs) and moves focus to conflict 2.
    await user.keyboard("1");
    expect(onResolveSpy).toHaveBeenLastCalledWith(0, {
      source: "theirs",
      text: "Ship on March 30.",
    });
    expect(conflict2).toHaveFocus();

    // Press E -> opens Write my own on conflict 2; keys 1/2/3/J/K/Cmd+Z must not fire while typing.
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

    // Ctrl+Z undoes the last choice (conflict 2) and focuses it.
    fireEvent.keyDown(document.activeElement!, { key: "z", ctrlKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 decided");
    expect(screen.getByRole("region", { name: /Conflict 2/i })).toHaveFocus();

    // Press 2 -> chooses mine on conflict 2.
    await user.keyboard("2");
    expect(onResolveSpy).toHaveBeenLastCalledWith(1, { source: "mine", text: "" });
    expect(screen.getByRole("status")).toHaveTextContent("2 of 2 decided");
  });

  it("suppresses keyboard shortcuts while a dialog or menu is open", async () => {
    const onResolveSpy = vi.fn();
    render(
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
  });

  it("allows changing a decided conflict and undoing via the visible Undo button", async () => {
    const user = userEvent.setup();
    render(<StatefulMergeView />);

    const group1 = screen.getByRole("group", { name: /conflict 1/i });
    await user.click(within(group1).getByRole("button", { name: /Published version/i }));
    expect(screen.getByText(/Kept published version/i)).toBeInTheDocument();

    // Change reopens conflict 1.
    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("status")).toHaveTextContent("0 of 2 decided");

    // Undo button restores the cleared choice.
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
});
