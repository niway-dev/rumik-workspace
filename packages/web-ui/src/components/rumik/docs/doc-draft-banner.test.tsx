import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DocDraftBanner, UnpublishedNoAccessBanner } from "./doc-draft-banner";

describe("DocDraftBanner", () => {
  const baseProps = () => ({
    origin: "file" as const,
    state: "ready" as const,
    online: true,
    detail: "Edited in a file.",
    confirmMessage: "Discard this draft? The Markdown file on your computer keeps your text.",
    confirmLabel: "Discard draft",
    onPublish: vi.fn(),
    onReview: vi.fn(),
    onDiscard: vi.fn(),
    onConfirmDiscard: vi.fn(),
    onCancelDiscard: vi.fn(),
    onCopyText: vi.fn(),
  });

  it("shows Publish, See changes and Discard for a ready file draft", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(<DocDraftBanner {...props} />);
    expect(screen.getByText("You have unpublished changes in this document")).toBeInTheDocument();
    expect(screen.getByText("Edited in a file.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await user.click(screen.getByRole("button", { name: "See changes" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(props.onPublish).toHaveBeenCalledTimes(1);
    expect(props.onReview).toHaveBeenCalledTimes(1);
    expect(props.onDiscard).toHaveBeenCalledTimes(1);
  });

  it("asks for confirmation, moves focus into confirmation and back on Cancel", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    function BannerHarness() {
      const [confirming, setConfirming] = useState(false);
      return (
        <DocDraftBanner
          {...baseProps()}
          confirmingDiscard={confirming}
          onDiscard={() => setConfirming(true)}
          onConfirmDiscard={onConfirm}
          onCancelDiscard={() => setConfirming(false)}
        />
      );
    }

    render(<BannerHarness />);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(
      screen.getByText("Discard this draft? The Markdown file on your computer keeps your text."),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Discard" }));

    await user.click(screen.getByRole("button", { name: "Discard" }));
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("disables actions while syncing, merging or offline", () => {
    const { rerender } = render(
      <DocDraftBanner
        {...baseProps()}
        state="syncing"
        detail="Edited in a file. Your changes are still syncing."
      />,
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "See changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();

    rerender(
      <DocDraftBanner
        {...baseProps()}
        origin="offline"
        merging
        detail="Merging your offline edits…"
        confirmMessage="Discard your offline edits? Your unsaved changes on this device will be removed."
        confirmLabel="Discard my draft"
      />,
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "See changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();

    rerender(
      <DocDraftBanner
        {...baseProps()}
        origin="offline"
        merging
        confirmingDiscard
        detail="Merging your offline edits…"
        confirmMessage="Discard your offline edits? Your unsaved changes on this device will be removed."
        confirmLabel="Discard my draft"
      />,
    );
    expect(screen.getByRole("button", { name: "Discard my draft" })).toBeDisabled();

    rerender(
      <DocDraftBanner
        {...baseProps()}
        online={false}
        detail="Edited in a file. You're offline. Publishing or discarding needs a connection."
      />,
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "See changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  });

  it("offers Copy text and Discard when access was lost or the doc is archived", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    render(
      <DocDraftBanner
        {...props}
        state="noAccess"
        archived
        detail="This doc is archived, so these changes can't be published."
      />,
    );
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
