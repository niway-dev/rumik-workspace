import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocTitleField } from "./doc-title-field";

afterEach(() => vi.restoreAllMocks());

const title = "Adopt Zustand as the renderer for the docs bank and every long title after it";

describe("DocTitleField", () => {
  it("is a textarea, so a long title can wrap instead of being clipped to one line", () => {
    render(
      <DocTitleField aria-label="Doc title" value={title} onChange={vi.fn()} onBlur={vi.fn()} />,
    );
    const field = screen.getByRole("textbox", { name: "Doc title" });
    expect(field.tagName).toBe("TEXTAREA");
    expect(field).toHaveValue(title);
  });

  it("grows to the height of its wrapped text", () => {
    // jsdom has no layout: a wrapped title reports the height it takes.
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(96);
    render(
      <DocTitleField aria-label="Doc title" value={title} onChange={vi.fn()} onBlur={vi.fn()} />,
    );
    expect(screen.getByRole("textbox", { name: "Doc title" })).toHaveStyle({ height: "96px" });
  });

  it("leaves the field on Enter without inserting a line break, so the blur saves", () => {
    const onBlur = vi.fn();
    render(
      <DocTitleField aria-label="Doc title" value="Plan" onChange={vi.fn()} onBlur={onBlur} />,
    );
    const field = screen.getByRole("textbox", { name: "Doc title" });
    field.focus();
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    field.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("forwards its ref to the textarea", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <DocTitleField
        ref={ref}
        aria-label="Doc title"
        value="Plan"
        onChange={vi.fn()}
        onBlur={vi.fn()}
      />,
    );
    expect(ref.current).toBe(screen.getByRole("textbox", { name: "Doc title" }));
  });

  it("reports each edit with the new text", () => {
    const onChange = vi.fn();
    render(<DocTitleField aria-label="Doc title" value="" onChange={onChange} onBlur={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Doc title" }), {
      target: { value: "Plan" },
    });
    expect(onChange).toHaveBeenCalledWith("Plan");
  });
});
