import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DesktopPrivateDraftEntry } from "../private-draft-entry";

const draft = { name: "My draft", count: 2, teamId: "t1" };

describe("DesktopPrivateDraftEntry", () => {
  it("shows nothing without a draft", () => {
    const { container } = render(
      <DesktopPrivateDraftEntry
        draft={null}
        label="Private drafts"
        onOpen={vi.fn()}
        onAuxOpen={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the draft's team on a click and hands a middle click to the shell", () => {
    const onOpen = vi.fn();
    const onAuxOpen = vi.fn();
    render(
      <DesktopPrivateDraftEntry
        draft={draft}
        label="Private drafts"
        onOpen={onOpen}
        onAuxOpen={onAuxOpen}
      />,
    );
    const row = screen.getByRole("button", { name: /My draft/ });
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith("t1", expect.anything());
    fireEvent(row, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onAuxOpen).toHaveBeenCalledWith("t1", expect.anything());
  });
});
