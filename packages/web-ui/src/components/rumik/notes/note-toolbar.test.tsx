import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EmptyNoteStart } from "./empty-note-start";
import { NoteToolbar } from "./note-toolbar";

describe("note toolbar", () => {
  it("starts a recording and converts or adds blocks", async () => {
    const onVoice = vi.fn();
    const onMeeting = vi.fn();
    const onCommand = vi.fn();
    render(<NoteToolbar capture={{ onVoice, onMeeting }} onCommand={onCommand} />);
    await userEvent.click(screen.getByRole("button", { name: "Voice" }));
    await userEvent.click(screen.getByRole("button", { name: "To-do" }));
    expect(onVoice).toHaveBeenCalled();
    expect(onCommand).toHaveBeenLastCalledWith("todo-list");

    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Meeting recording/ }));
    expect(onMeeting).toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /Quote/ }));
    expect(onCommand).toHaveBeenLastCalledWith("quote", { newBlock: true });
  });

  it("leaves out recording and Note AI where the host has neither", async () => {
    render(<NoteToolbar onCommand={() => {}} />);
    expect(screen.queryByRole("button", { name: "Voice" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Formalize" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await screen.findByRole("menuitem", { name: /Quote/ });
    expect(screen.queryByRole("menuitem", { name: /recording/ })).not.toBeInTheDocument();
  });
});

describe("empty note start", () => {
  it("offers both recordings only where the device can record", async () => {
    const onMeeting = vi.fn();
    const onWrite = vi.fn();
    const view = render(
      <EmptyNoteStart capture={{ onVoice: () => {}, onMeeting }} onWrite={onWrite} />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Record a meeting/ }));
    await userEvent.click(screen.getByRole("button", { name: "Start writing" }));
    expect(onMeeting).toHaveBeenCalled();
    expect(onWrite).toHaveBeenCalled();
    view.rerender(<EmptyNoteStart onWrite={onWrite} />);
    expect(screen.queryByRole("button", { name: /Record/ })).not.toBeInTheDocument();
  });
});
