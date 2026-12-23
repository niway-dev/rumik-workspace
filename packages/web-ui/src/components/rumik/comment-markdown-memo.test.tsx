import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ markdown: 0 }));

vi.mock("react-markdown", () => ({
  default: (props: { children?: unknown }) => {
    counts.markdown += 1;
    return <div data-testid="markdown">{String(props.children)}</div>;
  },
}));

import { CommentMarkdown } from "./comment-markdown";

const PEOPLE = [{ id: "m1", label: "Ana Ruiz" }];

describe("CommentMarkdown memoization", () => {
  it("does not re-render when the parent renders with the same body and people", () => {
    let bump = () => {};
    function Parent() {
      const [, setValue] = useState(0);
      bump = () => setValue((current) => current + 1);
      return <CommentMarkdown body="**hi** @Ana" people={PEOPLE} />;
    }
    counts.markdown = 0;
    render(<Parent />);
    expect(counts.markdown).toBe(1);
    act(() => bump());
    expect(counts.markdown).toBe(1);
  });
});
