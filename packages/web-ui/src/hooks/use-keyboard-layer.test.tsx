import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { isPlainEnter, useKeyboardLayer } from "./use-keyboard-layer";

function Screen({ openerStays }: { openerStays: boolean }) {
  const [open, setOpen] = useState(false);
  const layer = useKeyboardLayer<HTMLDivElement>({
    open,
    onEscape: () => setOpen(false),
    returnFocus: () => document.querySelector<HTMLElement>("[data-fallback]"),
  });
  return (
    <>
      <button data-fallback="">Menu</button>
      {openerStays || !open ? <button onClick={() => setOpen(true)}>Open</button> : null}
      {open ? (
        <div {...layer} role="dialog" aria-label="Layer">
          <button>Inside</button>
        </div>
      ) : null}
    </>
  );
}

describe("where useKeyboardLayer returns focus", () => {
  it.each([
    ["the opener, while it is on screen", true, "Open"],
    ["the fallback, when the opener is gone", false, "Menu"],
  ])("goes to %s", async (_name, openerStays, target) => {
    const user = userEvent.setup();
    render(<Screen openerStays={openerStays} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: target })).toHaveFocus());
  });
});

describe("isPlainEnter", () => {
  const key = (over: Partial<KeyboardEvent> = {}) => ({
    key: "Enter",
    isComposing: false,
    keyCode: 13,
    ...over,
  });

  it("leaves the Enter that confirms a composition to the input", () => {
    expect(isPlainEnter(key())).toBe(true);
    expect(isPlainEnter(key({ isComposing: true }))).toBe(false);
    // WebKit: the composition has already ended.
    expect(isPlainEnter(key({ keyCode: 229 }))).toBe(false);
    expect(isPlainEnter({ key: "Enter", nativeEvent: key({ keyCode: 229 }) })).toBe(false);
  });
});
