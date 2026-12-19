import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentHandoffDialog, type AgentHandoffLabels } from "./agent-handoff-dialog";
import { NoteDiff } from "./note-diff";

const labels: AgentHandoffLabels = {
  title: "Prepare agent handoff",
  description: "Copy this into your agent.",
  textLabel: "Prompt",
  copy: "Copy",
  copied: "Copied",
  close: "Close",
  keyLabel: "Ticket key",
  keyHint: "Paste the key after you create the ticket.",
  keyInvalid: "Use a key like RMK-12.",
  audioOption: "Include the local audio file",
};

describe("NoteDiff", () => {
  it("lists kept, removed and added lines with a name for each kind", () => {
    render(
      <NoteDiff
        label="Changes"
        kindLabels={{ add: "Added", remove: "Removed", same: "Kept" }}
        lines={[
          { kind: "same", text: "a" },
          { kind: "remove", text: "b" },
          { kind: "add", text: "c" },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-kind"))).toEqual(["same", "remove", "add"]);
    expect(items[1]).toHaveTextContent("Removed: b");
    expect(screen.getByRole("list", { name: "Changes" })).toBeInTheDocument();
  });

  it("keeps the kind names in the accessibility tree instead of hiding them", () => {
    render(
      <NoteDiff
        label="Changes"
        kindLabels={{ add: "Added", remove: "Removed", same: "Kept" }}
        lines={[{ kind: "add", text: "c" }]}
      />,
    );
    const name = screen.getByText("Added:");
    expect(name.closest("[hidden],[aria-hidden='true']")).toBeNull();
  });
});

describe("AgentHandoffDialog", () => {
  const setup = (extra: Partial<React.ComponentProps<typeof AgentHandoffDialog>> = {}) => {
    const onCopy = vi.fn(async () => {});
    const onTextChange = vi.fn();
    render(
      <AgentHandoffDialog
        open
        onOpenChange={() => {}}
        labels={labels}
        text="Work on ticket RMK-12."
        onTextChange={onTextChange}
        onCopy={onCopy}
        {...extra}
      />,
    );
    return { onCopy, onTextChange, user: userEvent.setup() };
  };

  it("shows the text that will be copied and copies exactly that, once", async () => {
    const { onCopy, user } = setup();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Work on ticket RMK-12.");
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(onCopy).toHaveBeenCalledExactlyOnceWith("Work on ticket RMK-12.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument());
  });

  it("offers the audio path behind a checkbox that starts off", async () => {
    const onCheckedChange = vi.fn();
    const { user } = setup({
      audioOption: { path: "/home/me/note.opus", checked: false, onCheckedChange },
    });
    const box = screen.getByRole("checkbox");
    expect(box).not.toBeChecked();
    expect(screen.getByText("/home/me/note.opus")).toBeInTheDocument();
    await user.click(box);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("has no audio checkbox when the note has no recording", () => {
    setup();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("blocks Copy while the typed key is not a key", async () => {
    const { onCopy, user } = setup({
      keyField: { value: "nope", onChange: () => {}, valid: false },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Use a key like RMK-12.");
    const copy = screen.getByRole("button", { name: "Copy" });
    expect(copy).toBeDisabled();
    await user.click(copy);
    expect(onCopy).not.toHaveBeenCalled();
  });

  it("does not claim it copied when the copy failed", async () => {
    const onCopy = vi.fn(async () => {
      throw new Error("denied");
    });
    const { user } = setup({ onCopy });
    await user.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Copied" })).not.toBeInTheDocument();
  });
});
