import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentComposer } from "./comment-composer";

const people = [
  { id: "m1", label: "Ana Ruiz" },
  { id: "m2", label: "Ben Diaz" },
];

/** A composer at the end of a scrolling panel that is seen from 0 to `panelBottom`. */
function Panel() {
  const [value, setValue] = useState("");
  return (
    <div data-testid="panel" style={{ overflowY: "auto" }}>
      <CommentComposer
        value={value}
        onChange={setValue}
        onSubmit={() => {}}
        ariaLabel="Comment"
        submitLabel="Send"
        submitDisabled={false}
        suggestions={{ person: people }}
      />
    </div>
  );
}

function layout(panelBottom: number) {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.getAttribute("data-testid") === "panel"
      ? new DOMRect(0, 0, 400, panelBottom)
      : new DOMRect(0, 300, 400, 100);
  });
}

afterEach(() => vi.restoreAllMocks());

describe("CommentComposer suggestions", () => {
  it.each([
    ["above the box when the panel has no room below", 420, "above"],
    ["below the box when the panel has room", 700, "below"],
  ])("opens the people list %s", async (_, panelBottom, placement) => {
    layout(panelBottom);
    render(<Panel />);
    await userEvent.type(screen.getByRole("textbox", { name: "Comment" }), "hi @a");
    expect(screen.getByRole("option", { name: "Ana Ruiz" })).toBeInTheDocument();
    expect(screen.getByRole("listbox")).toHaveAttribute("data-placement", placement);
  });
});
