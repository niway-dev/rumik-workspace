import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocDraftBanner, UnpublishedNoAccessBanner } from "./doc-draft-banner";
import { OfflineConflictView } from "./offline-conflict-view";

describe("DocDraftBanner", () => {
  const baseProps = () => ({
    origin: "file" as const,
    state: "ready" as const,
    online: true,
    onPublish: vi.fn(),
    onReview: vi.fn(),
    onDiscard: vi.fn(),
    onConfirmDiscard: vi.fn(),
    onCancelDiscard: vi.fn(),
    onCopyText: vi.fn(),
  });

  it("shows Publish, Review and Discard for a ready file draft", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<DocDraftBanner {...props} />);
    expect(screen.getByText(/unpublished edits from your Markdown file/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(props.onPublish).toHaveBeenCalledTimes(1);
    expect(props.onReview).toHaveBeenCalledTimes(1);
    expect(props.onDiscard).toHaveBeenCalledTimes(1);
  });

  it("asks for confirmation with file-specific copy when confirmingDiscard is true", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = render(<DocDraftBanner {...props} confirmingDiscard />);
    expect(
      screen.getByText("Discard this draft? The Markdown file on your computer keeps your text."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onConfirmDiscard).toHaveBeenCalledTimes(1);
    expect(props.onCancelDiscard).toHaveBeenCalledTimes(1);

    rerender(<DocDraftBanner {...props} origin="app" confirmingDiscard />);
    expect(
      screen.getByText("Discard this draft? Your unpublished edits will be removed."),
    ).toBeInTheDocument();
  });

  it("disables actions while syncing or offline", () => {
    const { rerender } = render(<DocDraftBanner {...baseProps()} state="syncing" />);
    expect(screen.getByText(/still syncing/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Review" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();

    rerender(<DocDraftBanner {...baseProps()} online={false} />);
    expect(screen.getByText(/You're offline/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
  });

  it("offers Copy text and Discard when access was lost or the doc is archived", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<DocDraftBanner {...props} state="noAccess" archived />);
    expect(screen.getByText(/archived/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy text" }));
    expect(props.onCopyText).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(props.onDiscard).toHaveBeenCalledTimes(1);
  });
});

describe("UnpublishedNoAccessBanner", () => {
  it("lists inaccessible drafts with Copy text and confirmed Discard", async () => {
    const user = userEvent.setup();
    const onCopyText = vi.fn();
    const onDiscard = vi.fn();
    const onConfirmDiscard = vi.fn();
    const onCancelDiscard = vi.fn();
    const { rerender } = render(
      <UnpublishedNoAccessBanner
        items={[{ key: "cs1:d1", title: "Archived spec" }]}
        online
        onCopyText={onCopyText}
        onDiscard={onDiscard}
        onConfirmDiscard={onConfirmDiscard}
        onCancelDiscard={onCancelDiscard}
      />,
    );
    expect(screen.getByText("Archived spec")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy text" }));
    expect(onCopyText).toHaveBeenCalledWith("cs1:d1");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscard).toHaveBeenCalledWith("cs1:d1");

    rerender(
      <UnpublishedNoAccessBanner
        items={[{ key: "cs1:d1", title: "Archived spec" }]}
        online
        confirmingKey="cs1:d1"
        onCopyText={onCopyText}
        onDiscard={onDiscard}
        onConfirmDiscard={onConfirmDiscard}
        onCancelDiscard={onCancelDiscard}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onConfirmDiscard).toHaveBeenCalledTimes(1);
  });
});

describe("OfflineConflictView confirmDiscard", () => {
  it("asks before discarding, supports Cancel, and shows file-specific copy", async () => {
    const user = userEvent.setup();
    const onDiscardDraft = vi.fn();
    render(
      <OfflineConflictView
        hunks={[]}
        resolutions={{}}
        onResolve={vi.fn()}
        onClearResolution={vi.fn()}
        onPublish={vi.fn()}
        onDiscardDraft={onDiscardDraft}
        confirmDiscard
        discardLabel="Discard draft"
        discardConfirmMessage="Discard this draft? The Markdown file on your computer keeps your text."
      />,
    );

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onDiscardDraft).not.toHaveBeenCalled();
    expect(
      screen.getByText("Discard this draft? The Markdown file on your computer keeps your text."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(onDiscardDraft).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onDiscardDraft).toHaveBeenCalledTimes(1);
  });
});
