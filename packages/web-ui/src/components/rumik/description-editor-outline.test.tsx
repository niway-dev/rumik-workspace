import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DescriptionEditorView } from "./description-editor-view";

beforeAll(() => {
  // ProseMirror resolves positions with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

afterEach(() => vi.restoreAllMocks());

const text = (value: string) => ({ type: "text", text: value });
const heading = (value?: string) =>
  value === undefined
    ? { type: "heading", attrs: { level: 2 } }
    : { type: "heading", attrs: { level: 2 }, content: [text(value)] };
const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });

// Four headings: Intro (0), Plans (1), an empty heading (2, never listed), Phases (3).
const BODY = {
  type: "doc",
  content: [
    heading("Intro"),
    paragraph("Some text."),
    heading("Plans"),
    paragraph("More text."),
    heading(),
    heading("Phases"),
    paragraph("The end."),
  ],
};

// The reader's page, in px: the scroll container is 400 px tall over 1000 px of content, and the
// headings sit at these document offsets. `scrollTop` moves them up.
const CLIENT_HEIGHT = 400;
const SCROLL_HEIGHT = 1000;
const OFFSETS = [10, 300, 500, 900];

describe("the outline's active section (DescriptionEditorView)", () => {
  it("follows the section being read while scrolling, and the last section at the bottom", async () => {
    const onActiveHeadingChange = vi.fn<(index: number | null) => void>();
    let scrollTop = 0;
    const { container } = render(
      <div data-testid="scroller" style={{ overflowY: "auto" }}>
        <DescriptionEditorView
          presentation="page"
          heading={null}
          ariaLabel="Doc body"
          body={{ rev: 1, content: BODY }}
          onSave={async () => ({ status: "saved", rev: 2 })}
          onReload={async () => undefined}
          onNotify={vi.fn()}
          onActiveHeadingChange={onActiveHeadingChange}
        />
      </div>,
    );
    const scroller = screen.getByTestId("scroller");
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, get: () => CLIENT_HEIGHT },
      scrollHeight: { configurable: true, get: () => SCROLL_HEIGHT },
      scrollTop: { configurable: true, get: () => scrollTop },
    });
    scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    await waitFor(() => expect(container.querySelectorAll("h2")).toHaveLength(4));
    const headings = [...container.querySelectorAll("h2")];
    headings.forEach((element, position) => {
      element.getBoundingClientRect = () => ({ top: OFFSETS[position]! - scrollTop }) as DOMRect;
    });
    const scrollTo = (value: number) => {
      scrollTop = value;
      fireEvent.scroll(scroller);
    };
    const active = () => onActiveHeadingChange.mock.calls.at(-1)?.[0];

    scrollTo(0);
    expect(active()).toBe(0);

    // Plans (offset 300) crosses the reading line (30% of 400 px) while the reader scrolls down.
    scrollTo(250);
    expect(active()).toBe(1);

    // Mid-way through Plans: its heading has left the top, and Phases is still below the line.
    scrollTo(400);
    expect(active()).toBe(1);

    // At the bottom the last section (Phases) is in view, although its heading sits below the line.
    scrollTo(SCROLL_HEIGHT - CLIENT_HEIGHT);
    expect(active()).toBe(3);
  });

  it("ignores a scroll of an element that does not hold the editor", async () => {
    const onActiveHeadingChange = vi.fn<(index: number | null) => void>();
    render(
      <div>
        <div data-testid="sidebar" style={{ overflowY: "auto" }} />
        <div data-testid="scroller" style={{ overflowY: "auto" }}>
          <DescriptionEditorView
            presentation="page"
            heading={null}
            ariaLabel="Doc body"
            body={{ rev: 1, content: BODY }}
            onSave={async () => ({ status: "saved", rev: 2 })}
            onReload={async () => undefined}
            onNotify={vi.fn()}
            onActiveHeadingChange={onActiveHeadingChange}
          />
        </div>
      </div>,
    );
    await waitFor(() => expect(onActiveHeadingChange).toHaveBeenCalled());
    const calls = onActiveHeadingChange.mock.calls.length;
    fireEvent.scroll(screen.getByTestId("sidebar"));
    expect(onActiveHeadingChange).toHaveBeenCalledTimes(calls);
  });
});
